import type { TFile, Vault } from "obsidian";

// Shared by gallery, embed and banner resolution, ZIP export and cloud upload.
const mediaTypes = new Map(Object.entries({
  png: "image/png", apng: "image/apng", jpg: "image/jpeg", jpeg: "image/jpeg",
  jfif: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml",
  bmp: "image/bmp", avif: "image/avif", ico: "image/x-icon", heic: "image/heic",
  mp4: "video/mp4", webm: "video/webm", mov: "video/quicktime", m4v: "video/x-m4v", ogv: "video/ogg",
}));

export function mediaMime(extension: string): string | undefined {
  return mediaTypes.get(extension.toLowerCase());
}

// Check the actual TFile again immediately before reading, regardless of export name.
export async function readMedia(vault: Vault, file: TFile) {
  const mime = mediaMime(file.extension);
  if (!mime) throw new Error(`Unsupported media type: ${file.extension}`);
  return { mime, data: await vault.readBinary(file) };
}
