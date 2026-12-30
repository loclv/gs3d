// Sizing the canvas.
//
// The drawing buffer must be the CSS box in device pixels: if it is not, the
// browser scales the frame and every edge goes soft on a high-density display.
// Both the boot path and the resize handler need that, so it lives here.

// Beyond 2x the extra pixels cost more than they show.
const MAX_DEVICE_PIXEL_RATIO = 2;

// The engine can ask for a different resolution scale through
// g3::set_pixel_ratio; syncEnginePixelRatio polls the wasm export
// `_g3_asset_pixel_ratio` once a frame and refits when it changes. Until the
// first poll the ratio is 1, the same as the engine's default.
let engineRatio = 1;

// The size the canvas wants, in physical pixels.
export function pixelSizeOf(canvas) {
  const scale = Number.isFinite(engineRatio) ? Math.min(Math.max(engineRatio, 0.05), 16) : 1;
  const dpr = Math.min(window.devicePixelRatio || 1, MAX_DEVICE_PIXEL_RATIO) * scale;
  return {
    width: Math.max(1, Math.round(canvas.clientWidth * dpr)),
    height: Math.max(1, Math.round(canvas.clientHeight * dpr)),
  };
}

// Resize the drawing buffer to fit its display. Returns the size it settled on.
export function fitToDisplay(canvas) {
  const { width, height } = pixelSizeOf(canvas);
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  return { width, height };
}

// Call once per frame, before the engine's frame call: when the engine's
// pixel-ratio request changed, refit the canvas and tell the backend its new
// size. Returns true on a refit.
export function syncEnginePixelRatio(engine, canvas) {
  if (!engine || !engine._g3_asset_pixel_ratio) return false;
  const ratio = engine._g3_asset_pixel_ratio();
  if (ratio === engineRatio) return false;
  engineRatio = ratio;
  const size = fitToDisplay(canvas);
  engine._g3_input_resize(size.width, size.height);
  return true;
}
