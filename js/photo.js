import { PHOTO_JPEG_QUALITY, PHOTO_MAX_DIMENSION } from './config.js';
import { getValidAccessToken } from './auth.js';

const objectUrlCache = new Map();

/**
 * Downscales and compresses an image File/Blob to a standard JPEG Blob.
 */
export async function compressImageToJpeg(file) {
  const bitmap = await createImageBitmap(file);
  let { width, height } = bitmap;

  if (width > PHOTO_MAX_DIMENSION || height > PHOTO_MAX_DIMENSION) {
    if (width >= height) {
      height = Math.round((height * PHOTO_MAX_DIMENSION) / width);
      width = PHOTO_MAX_DIMENSION;
    } else {
      width = Math.round((width * PHOTO_MAX_DIMENSION) / height);
      height = PHOTO_MAX_DIMENSION;
    }
  }

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();

  return await new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error('Failed to encode JPEG image.'));
          return;
        }
        resolve(blob);
      },
      'image/jpeg',
      PHOTO_JPEG_QUALITY
    );
  });
}

/**
 * Fetches a Drive image using the user's OAuth Bearer token and returns a cached Object URL.
 */
export async function getAuthenticatedPhotoUrl(driveFileId) {
  if (objectUrlCache.has(driveFileId)) {
    return objectUrlCache.get(driveFileId);
  }
  const token = await getValidAccessToken();
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(driveFileId)}?alt=media`,
    {
      headers: { Authorization: `Bearer ${token}` }
    }
  );
  if (!res.ok) {
    throw new Error(`Unable to load photo (${res.status})`);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  objectUrlCache.set(driveFileId, url);
  return url;
}

export function evictCachedPhotoUrl(driveFileId) {
  const existing = objectUrlCache.get(driveFileId);
  if (existing) {
    URL.revokeObjectURL(existing);
    objectUrlCache.delete(driveFileId);
  }
}
