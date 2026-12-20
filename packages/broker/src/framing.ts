import type { Readable, Writable } from "node:stream";

const MAX_NATIVE_MESSAGE_BYTES = 64 * 1024 * 1024;

export function encodeNativeMessage(payload: unknown): Buffer {
  const json = Buffer.from(JSON.stringify(payload), "utf8");
  const header = Buffer.allocUnsafe(4);
  header.writeUInt32LE(json.length, 0);
  return Buffer.concat([header, json]);
}

export function writeNativeMessage(stream: Writable, payload: unknown): boolean {
  return stream.write(encodeNativeMessage(payload));
}

/**
 * Stateful Chrome Native Messaging frame decoder (4-byte LE uint32 length + UTF-8 JSON).
 */
export class NativeMessageReader {
  private buffer: Buffer = Buffer.alloc(0);

  constructor(
    private readonly onMessage: (msg: unknown) => void,
    private readonly onError?: (err: Error) => void
  ) {}

  attach(stream: Readable): void {
    stream.on("data", (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      this.push(buf);
    });
  }

  push(chunk: Buffer): void {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);

    while (this.buffer.length >= 4) {
      const length = this.buffer.readUInt32LE(0);
      if (length > MAX_NATIVE_MESSAGE_BYTES) {
        const err = new Error(`Native message frame too large: ${length} bytes`);
        this.buffer = Buffer.alloc(0);
        this.onError?.(err);
        return;
      }
      if (this.buffer.length < 4 + length) {
        return;
      }
      const slice = this.buffer.subarray(4, 4 + length);
      this.buffer = this.buffer.subarray(4 + length);
      try {
        const parsed = JSON.parse(slice.toString("utf8"));
        this.onMessage(parsed);
      } catch (err) {
        this.onError?.(err instanceof Error ? err : new Error(String(err)));
      }
    }
  }
}
