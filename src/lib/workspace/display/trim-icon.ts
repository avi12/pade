// An icon often carries transparent padding that would draw it smaller than the
// row's box. Cut it to the square around what is visible, at no more than the
// box's own device pixels.

const CHANNELS = 4;
const ALPHA_CHANNEL = 3;
/** The size a vector picture, which has no pixels of its own, is measured at. */
const VECTOR_RASTER_PIXELS = 256;
/** The largest side a picture is measured at. */
const MAXIMUM_RASTER_PIXELS = 512;
const VECTOR_PREFIX = "data:image/svg+xml";

interface Size {
  width: number;
  height: number;
}

interface Bounds extends Size {
  left: number;
  top: number;
}

/** The smallest rectangle holding every pixel that is not fully transparent,
 *  or `undefined` when all of them are. `pixels` is RGBA. */
export function opaqueBounds({ pixels, width, height }: Size & { pixels: Uint8ClampedArray }) {
  let left = width;
  let top = height;
  let right = -1;
  let bottom = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const alpha = pixels[(y * width + x) * CHANNELS + ALPHA_CHANNEL];
      if (alpha === 0) {
        continue;
      }

      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x);
      bottom = Math.max(bottom, y);
    }
  }

  if (right < 0) {
    return undefined;
  }

  return {
    left,
    top,
    width: right - left + 1,
    height: bottom - top + 1
  };
}

/** The square centred on `bounds`; it may reach past the picture, where there
 *  is nothing to draw. */
export function squareAround({ left, top, width, height }: Bounds) {
  const side = Math.max(width, height);
  return {
    left: left - (side - width) / 2,
    top: top - (side - height) / 2,
    side
  };
}

/** The size to measure a picture at: a vector one scaled up, a huge one down. */
export function rasterSize({ width, height, isVector }: Size & { isVector: boolean }) {
  const longest = Math.max(width, height);
  if (longest === 0) {
    return {
      width: VECTOR_RASTER_PIXELS,
      height: VECTOR_RASTER_PIXELS
    };
  }

  const target = isVector ? VECTOR_RASTER_PIXELS : Math.min(longest, MAXIMUM_RASTER_PIXELS);
  const scale = target / longest;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale))
  };
}

function canvasOf({ width, height }: Size) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) {
    throw new Error("no 2d canvas");
  }

  context.imageSmoothingQuality = "high";
  return {
    canvas,
    context
  };
}

async function croppedDataUrl({ dataUrl, boxPixels }: { dataUrl: string; boxPixels: number }) {
  const image = new Image();
  image.src = dataUrl;
  await image.decode();
  const size = rasterSize({
    width: image.naturalWidth,
    height: image.naturalHeight,
    isVector: dataUrl.startsWith(VECTOR_PREFIX)
  });
  const measured = canvasOf(size);
  measured.context.drawImage(image, 0, 0, size.width, size.height);
  const bounds = opaqueBounds({
    pixels: measured.context.getImageData(0, 0, size.width, size.height).data,
    ...size
  });
  if (!bounds) {
    return dataUrl;
  }

  const square = squareAround(bounds);
  const side = Math.max(1, Math.round(Math.min(square.side, boxPixels)));
  const scale = side / square.side;
  const cropped = canvasOf({
    width: side,
    height: side
  });
  cropped.context.drawImage(
    measured.canvas,
    -square.left * scale,
    -square.top * scale,
    size.width * scale,
    size.height * scale
  );
  return cropped.canvas.toDataURL("image/png");
}

/** `dataUrl` without its transparent margins; the picture as it is when the
 *  webview can't measure it. */
export async function trimIcon(request: { dataUrl: string; boxPixels: number }) {
  try {
    return await croppedDataUrl(request);
  } catch (error) {
    console.warn("pade: could not trim a project icon, showing it whole", error);
    return request.dataUrl;
  }
}
