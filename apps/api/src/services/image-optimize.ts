import sharp from "sharp";

export type OptimizeUploadOptions = {
  /** Max pixels on longest side. */
  maxSidePx?: number;
  /** JPEG quality 1-100. */
  jpegQuality?: number;
  /** Background for flattening transparency. */
  background?: { r: number; g: number; b: number };
  /** Soft target for encoded JPEG size; quality steps down if exceeded. */
  targetMaxBytes?: number;
};

export type OptimizedImage = {
  buffer: Buffer;
  ext: ".jpg";
  contentType: "image/jpeg";
  width: number;
  height: number;
  bytes: number;
};

export async function optimizeUploadImage(input: Buffer, opts: OptimizeUploadOptions = {}): Promise<OptimizedImage> {
  const maxSidePx = opts.maxSidePx ?? 1600;
  const jpegQuality = opts.jpegQuality ?? 86;
  const background = opts.background ?? { r: 255, g: 255, b: 255 };
  const targetMaxBytes = opts.targetMaxBytes ?? 1_200_000;
  const minQuality = 78;

  async function encode(quality: number): Promise<OptimizedImage> {
    const buffer = await sharp(input, { failOnError: false })
      .rotate()
      .resize({
        width: maxSidePx,
        height: maxSidePx,
        fit: "inside",
        withoutEnlargement: true,
      })
      .flatten({ background })
      .jpeg({
        quality,
        mozjpeg: true,
        progressive: true,
        chromaSubsampling: quality >= 85 ? "4:4:4" : "4:2:0",
      })
      .toBuffer();

    const outMeta = await sharp(buffer).metadata();
    return {
      buffer,
      ext: ".jpg",
      contentType: "image/jpeg",
      width: outMeta.width ?? 0,
      height: outMeta.height ?? 0,
      bytes: buffer.length,
    };
  }

  let quality = jpegQuality;
  let result = await encode(quality);
  while (result.bytes > targetMaxBytes && quality > minQuality) {
    quality -= 5;
    result = await encode(quality);
  }

  return result;
}

