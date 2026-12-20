import * as esbuild from "esbuild";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.join(__dirname, "dist");
const staticDir = path.join(__dirname, "static");
const keyFile = path.join(staticDir, "extension-public-key.txt");

fs.mkdirSync(distDir, { recursive: true });
fs.mkdirSync(staticDir, { recursive: true });

/**
 * Derive Chrome's deterministic 32-char extension ID (a-p alphabet) from a base64 SPKI DER public key.
 */
function computeExtensionId(spkiBase64) {
  const der = Buffer.from(spkiBase64, "base64");
  const digest = crypto.createHash("sha256").update(der).digest();
  let id = "";
  for (let i = 0; i < 16; i++) {
    const byte = digest[i];
    id += String.fromCharCode(97 + ((byte >> 4) & 0x0f));
    id += String.fromCharCode(97 + (byte & 0x0f));
  }
  return id;
}

function getOrCreatePublicKeyBase64() {
  if (fs.existsSync(keyFile)) {
    const existing = fs.readFileSync(keyFile, "utf8").trim();
    if (existing.length > 0) return existing;
  }
  const { publicKey } = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "der" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const base64 = publicKey.toString("base64");
  fs.writeFileSync(keyFile, `${base64}\n`, "utf8");
  return base64;
}

const publicKeyBase64 = getOrCreatePublicKeyBase64();
const extensionId = computeExtensionId(publicKeyBase64);

const manifestTemplate = JSON.parse(
  fs.readFileSync(path.join(staticDir, "manifest.json"), "utf8")
);
manifestTemplate.key = publicKeyBase64;
fs.writeFileSync(
  path.join(distDir, "manifest.json"),
  JSON.stringify(manifestTemplate, null, 2) + "\n",
  "utf8"
);
fs.writeFileSync(path.join(distDir, "extension-id.txt"), `${extensionId}\n`, "utf8");

for (const file of ["popup.html", "popup.css"]) {
  fs.copyFileSync(path.join(staticDir, file), path.join(distDir, file));
}

await esbuild.build({
  entryPoints: [
    path.join(__dirname, "src/background.ts"),
    path.join(__dirname, "src/content.ts"),
    path.join(__dirname, "src/popup.ts"),
  ],
  outdir: distDir,
  bundle: true,
  format: "esm",
  target: "chrome120",
  sourcemap: true,
  logLevel: "info",
});

console.log(`Built extension -> ${distDir}`);
console.log(`Deterministic Extension ID: ${extensionId}`);
