import sharp from "sharp";
import heicDecode from "heic-decode";

const MIME_TYPES = {
  "image/jpeg": "jpeg",
  "image/png": "png",
  "image/webp": "webp",
  "image/heic": "heic",
  "image/heif": "heif",
};

export function detectImageType({ filename, mimeType, bytes }) {
  const mime = typeof mimeType === "string" ? mimeType.split(";", 1)[0].trim().toLowerCase() : "";
  if (MIME_TYPES[mime]) return MIME_TYPES[mime];

  const input = bytes instanceof Uint8Array ? bytes : new Uint8Array();
  if (input.length >= 3 && input[0] === 0xff && input[1] === 0xd8 && input[2] === 0xff) return "jpeg";
  if (input.length >= 8 && Buffer.from(input.subarray(0, 8)).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "png";
  if (input.length >= 12 && Buffer.from(input.subarray(0, 4)).toString() === "RIFF" && Buffer.from(input.subarray(8, 12)).toString() === "WEBP") return "webp";

  if (!mime || mime === "application/octet-stream" || mime === "image/*") {
    const extension = typeof filename === "string" ? /\.(heic|heif)$/i.exec(filename)?.[1]?.toLowerCase() : null;
    if (extension) return extension;
  }
  throw new Error("Unsupported image type. Upload JPEG, PNG, WebP, HEIC, or HEIF.");
}

export async function normalizeUploadedImage({ bytes, filename, mimeType }) {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) throw new Error("Image is empty or corrupt.");
  const sourceType = detectImageType({ filename, mimeType, bytes });
  const input = Buffer.from(bytes);

  const encode = (source) => source
    .rotate()
    .resize({ width: 2048, height: 2048, fit: "inside", withoutEnlargement: true })
    .toColourspace("srgb")
    .webp({ quality: 90 })
    .toBuffer({ resolveWithObject: true });

  try {
    const { data, info } = await encode(sharp(input));
    return { bytes: data, mimeType: "image/webp", width: info.width, height: info.height, sourceType };
  } catch (sharpError) {
    if (sourceType !== "heic" && sourceType !== "heif") {
      throw new Error(`Cannot decode ${sourceType.toUpperCase()} image: ${sharpError.message}`, { cause: sharpError });
    }
  }

  try {
    const { data, width, height } = await heicDecode({ buffer: input });
    const { data: normalized, info } = await encode(sharp(Buffer.from(data), { raw: { width, height, channels: 4 } }));
    return { bytes: normalized, mimeType: "image/webp", width: info.width, height: info.height, sourceType };
  } catch (error) {
    throw new Error(`Cannot decode ${sourceType.toUpperCase()} image: ${error.message}`, { cause: error });
  }
}

export async function cropNormalizedImage(bytes, box) {
  if (!Array.isArray(box) || box.length !== 4 || !box.every((value) => Number.isInteger(value) && value >= 0 && value <= 1000) || box[0] >= box[2] || box[1] >= box[3]) {
    throw new Error("Invalid normalized image bounding box.");
  }
  const { width, height, format } = await sharp(bytes).metadata();
  if (format !== "webp" || !width || !height) throw new Error("Crop input must be a normalized WebP image.");
  const left = Math.min(width - 1, Math.floor(box[1] * width / 1000));
  const top = Math.min(height - 1, Math.floor(box[0] * height / 1000));
  const right = Math.max(left + 1, Math.min(width, Math.ceil(box[3] * width / 1000)));
  const bottom = Math.max(top + 1, Math.min(height, Math.ceil(box[2] * height / 1000)));
  return sharp(bytes).extract({ left, top, width: right - left, height: bottom - top }).webp({ quality: 90 }).toBuffer();
}
