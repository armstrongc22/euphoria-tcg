/**
 * Browser-side upload helpers. The Worker re-validates type (magic bytes),
 * size and admin rights; these checks only fail fast with clearer messages.
 */
import { api } from "../api";
import type { MediaAsset } from "../types";
import { effectiveImageType, validateImageFile, type AssetKind } from "./adminLogic";

export interface ImageSize {
  width: number;
  height: number;
}

/** Reads pixel dimensions locally (createImageBitmap, falling back to <img>). */
export async function readImageSize(file: Blob): Promise<ImageSize | null> {
  if (typeof createImageBitmap === "function") {
    try {
      const bmp = await createImageBitmap(file);
      const size = { width: bmp.width, height: bmp.height };
      bmp.close?.();
      if (size.width > 0 && size.height > 0) return size;
    } catch {
      /* fall through to <img> (e.g. AVIF on older engines) */
    }
  }
  if (typeof Image === "undefined" || typeof URL === "undefined" || !URL.createObjectURL) return null;
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    const done = (v: ImageSize | null) => {
      URL.revokeObjectURL(url);
      resolve(v);
    };
    img.onload = () =>
      done(img.naturalWidth > 0 && img.naturalHeight > 0 ? { width: img.naturalWidth, height: img.naturalHeight } : null);
    img.onerror = () => done(null);
    img.src = url;
  });
}

/** The file with a usable Content-Type (some systems report "" for AVIF/WebP). */
export function withImageType(file: File): Blob {
  const type = effectiveImageType(file);
  return file.type === type ? file : file.slice(0, file.size, type);
}

/** Validates, measures and uploads one image. Throws with a readable message. */
export async function uploadImage(
  file: File,
  kind: AssetKind,
  known?: ImageSize | null,
): Promise<MediaAsset> {
  const invalid = validateImageFile(file, kind);
  if (invalid) throw new Error(invalid);
  const size = known === undefined ? await readImageSize(file) : known;
  const { asset } = await api.uploadAsset(withImageType(file), {
    kind,
    filename: file.name.slice(0, 255),
    width: size?.width,
    height: size?.height,
  });
  return asset;
}

export const IMAGE_ACCEPT = "image/webp,image/jpeg,image/png,image/avif,.webp,.jpg,.jpeg,.png,.avif";
