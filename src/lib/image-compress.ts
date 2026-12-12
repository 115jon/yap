/**
 * Shrinks a big photo or screenshot in the browser before it uploads: a JPEG
 * or PNG over 2 MB is re-encoded with its long side at most 2560 px, as WebP
 * where the browser can write it, else JPEG at quality 85. Chat shows at
 * most ~1280 px wide, so the extra pixels only cost upload time and storage.
 *
 * Left alone: GIFs, video and every other type, an animated PNG (decoding
 * would keep one frame), a PNG with transparency when only JPEG is
 * available, anything the browser cannot decode, and any result that is not
 * smaller than the original. A failure is never an upload failure: the
 * original goes up.
 */

export const COMPRESS_MIN_BYTES = 2 * 1024 * 1024;
export const COMPRESS_MAX_SIDE = 2560;
const COMPRESS_QUALITY = 0.85;

const COMPRESSIBLE_TYPES = new Set(["image/jpeg", "image/png"]);

export function isCompressibleImage(file: { type: string; size: number }) {
  return (
    COMPRESSIBLE_TYPES.has(file.type.toLowerCase()) &&
    file.size > COMPRESS_MIN_BYTES
  );
}

/** The size after scaling so the long side is at most `maxSide` (never up). */
export function fitWithin(
  width: number,
  height: number,
  maxSide: number = COMPRESS_MAX_SIDE,
): { width: number; height: number } {
  const longSide = Math.max(width, height);
  if (longSide <= maxSide) return { width, height };
  const scale = maxSide / longSide;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/** Whether PNG bytes carry an `acTL` chunk (an animated PNG) before the image data. */
export function isAnimatedPng(bytes: Uint8Array): boolean {
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  if (bytes.length < 8 || signature.some((value, i) => bytes[i] !== value)) {
    return false;
  }
  let offset = 8;
  while (offset + 8 <= bytes.length) {
    const length =
      ((bytes[offset] << 24) |
        (bytes[offset + 1] << 16) |
        (bytes[offset + 2] << 8) |
        bytes[offset + 3]) >>>
      0;
    const type = String.fromCharCode(
      bytes[offset + 4],
      bytes[offset + 5],
      bytes[offset + 6],
      bytes[offset + 7],
    );
    if (type === "acTL") return true;
    if (type === "IDAT" || type === "IEND") return false;
    offset += 12 + length;
  }
  return false;
}

/** The name with the extension of the new type. */
export function renamedFor(name: string, type: string): string {
  const extension = type === "image/webp" ? "webp" : "jpg";
  const dot = name.lastIndexOf(".");
  return `${dot > 0 ? name.slice(0, dot) : name}.${extension}`;
}

type Surface = OffscreenCanvas | HTMLCanvasElement;

function createSurface(width: number, height: number): Surface | null {
  if (typeof OffscreenCanvas !== "undefined") {
    return new OffscreenCanvas(width, height);
  }
  if (typeof document !== "undefined") {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    return canvas;
  }
  return null;
}

function encode(
  surface: Surface,
  type: string,
  quality: number,
): Promise<Blob | null> {
  if ("convertToBlob" in surface) {
    return surface.convertToBlob({ type, quality }).catch(() => null);
  }
  return new Promise((resolve) => surface.toBlob(resolve, type, quality));
}

function hasTransparency(surface: Surface): boolean {
  const context = surface.getContext("2d") as
    | CanvasRenderingContext2D
    | OffscreenCanvasRenderingContext2D
    | null;
  if (!context) return true;
  const { data } = context.getImageData(0, 0, surface.width, surface.height);
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] < 255) return true;
  }
  return false;
}

export async function compressImageForUpload(file: File): Promise<File> {
  if (!isCompressibleImage(file)) return file;
  if (typeof createImageBitmap !== "function") return file;

  try {
    if (file.type.toLowerCase() === "image/png") {
      const head = new Uint8Array(await file.slice(0, 4096).arrayBuffer());
      if (isAnimatedPng(head)) return file;
    }

    // `from-image` applies the EXIF rotation, which the new file drops.
    const bitmap = await createImageBitmap(file, {
      imageOrientation: "from-image",
    });
    try {
      const { width, height } = fitWithin(bitmap.width, bitmap.height);
      const surface = createSurface(width, height);
      const context = surface?.getContext("2d") as
        | CanvasRenderingContext2D
        | OffscreenCanvasRenderingContext2D
        | null
        | undefined;
      if (!surface || !context) return file;
      context.drawImage(bitmap, 0, 0, width, height);

      let blob = await encode(surface, "image/webp", COMPRESS_QUALITY);
      if (!blob || blob.type !== "image/webp") {
        // No WebP writer here (the browser fell back to PNG): JPEG, which
        // has no alpha, so a PNG that uses transparency stays as it is.
        if (
          file.type.toLowerCase() === "image/png" &&
          hasTransparency(surface)
        ) {
          return file;
        }
        blob = await encode(surface, "image/jpeg", COMPRESS_QUALITY);
        if (blob && blob.type !== "image/jpeg") return file;
      }
      if (!blob || blob.size >= file.size) return file;

      return new File([blob], renamedFor(file.name, blob.type), {
        type: blob.type,
        lastModified: file.lastModified,
      });
    } finally {
      bitmap.close();
    }
  } catch (error) {
    console.warn("Image compression skipped:", error);
    return file;
  }
}
