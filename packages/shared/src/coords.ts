export interface ScreenshotScale {
  viewportWidth: number;
  viewportHeight: number;
  imageWidth: number;
  imageHeight: number;
  scaleX: number;
  scaleY: number;
  dpr: number;
  /** Offset when the last screenshot was a zoomed crop (in CSS viewport pixels). */
  originX: number;
  originY: number;
}

export interface Point {
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Compute target image dimensions preserving aspect ratio so the longest side
 * does not exceed maxDimension, never upscaling past CSS viewport size unless requested.
 */
export function computeScaledDimensions(
  viewportWidth: number,
  viewportHeight: number,
  maxDimension = 1366
): { imageWidth: number; imageHeight: number; scaleX: number; scaleY: number } {
  const safeW = Math.max(1, Math.round(viewportWidth));
  const safeH = Math.max(1, Math.round(viewportHeight));
  const longest = Math.max(safeW, safeH);
  const ratio = longest > maxDimension ? maxDimension / longest : 1;
  const imageWidth = Math.max(1, Math.round(safeW * ratio));
  const imageHeight = Math.max(1, Math.round(safeH * ratio));
  return {
    imageWidth,
    imageHeight,
    scaleX: safeW / imageWidth,
    scaleY: safeH / imageHeight,
  };
}

/**
 * Map coordinates from the most recent screenshot's image space back to CSS viewport pixels.
 */
export function imagePointToCss(point: [number, number], scale?: ScreenshotScale): Point {
  const [rawX, rawY] = point;
  if (!scale) {
    return { x: rawX, y: rawY };
  }
  const cssX = scale.originX + rawX * scale.scaleX;
  const cssY = scale.originY + rawY * scale.scaleY;
  return {
    x: clamp(cssX, 0, Math.max(0, scale.viewportWidth - 1)),
    y: clamp(cssY, 0, Math.max(0, scale.viewportHeight - 1)),
  };
}

/**
 * Convert a [x0, y0, x1, y1] region in screenshot space into a clamped CSS viewport rectangle.
 */
export function imageRegionToCssRect(
  region: [number, number, number, number],
  scale: ScreenshotScale
): Rect {
  const [rx0, ry0, rx1, ry1] = region;
  const p0 = imagePointToCss([Math.min(rx0, rx1), Math.min(ry0, ry1)], scale);
  const p1 = imagePointToCss([Math.max(rx0, rx1), Math.max(ry0, ry1)], scale);
  const width = Math.max(1, Math.round(p1.x - p0.x));
  const height = Math.max(1, Math.round(p1.y - p0.y));
  return {
    x: Math.round(p0.x),
    y: Math.round(p0.y),
    width: Math.min(width, Math.max(1, Math.round(scale.viewportWidth - p0.x))),
    height: Math.min(height, Math.max(1, Math.round(scale.viewportHeight - p0.y))),
  };
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}
