// Image compression & resizing utility for high-resolution mobile field photography (max 2560px JPEG).

export const MAX_PHOTO_EDGE_PX = 2560;
export const PHOTO_JPEG_QUALITY = 0.88;

export interface ProcessedImageResult {
  blob: Blob;
  mimeType: string;
  width: number;
  height: number;
  size: number;
}

const isSupportedImageFile = (file: File): boolean => {
  if (file.type && file.type.startsWith('image/')) return true;
  const lowerName = file.name.toLowerCase();
  return /\.(jpe?g|png|webp|heic|heif|bmp|gif|avif)$/i.test(lowerName);
};

const loadViaHtmlImage = (file: File): Promise<{ element: HTMLImageElement; width: number; height: number; cleanup: () => void }> => {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      resolve({
        element: img,
        width: img.naturalWidth || img.width,
        height: img.naturalHeight || img.height,
        cleanup: () => URL.revokeObjectURL(objectUrl),
      });
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('Görsel dosyası çözümlenemedi.'));
    };
    img.src = objectUrl;
  });
};

export const processPointPhotoFile = async (file: File): Promise<ProcessedImageResult> => {
  if (!isSupportedImageFile(file)) {
    throw new Error('Lütfen geçerli bir fotoğraf dosyası seçin.');
  }

  let sourceWidth = 0;
  let sourceHeight = 0;
  let drawSource: CanvasImageSource | null = null;
  let cleanupSource = () => {};

  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
      sourceWidth = bitmap.width;
      sourceHeight = bitmap.height;
      drawSource = bitmap;
      cleanupSource = () => bitmap.close();
    } catch {
      const fallback = await loadViaHtmlImage(file);
      sourceWidth = fallback.width;
      sourceHeight = fallback.height;
      drawSource = fallback.element;
      cleanupSource = fallback.cleanup;
    }
  } else {
    const fallback = await loadViaHtmlImage(file);
    sourceWidth = fallback.width;
    sourceHeight = fallback.height;
    drawSource = fallback.element;
    cleanupSource = fallback.cleanup;
  }

  try {
    if (!drawSource || sourceWidth <= 0 || sourceHeight <= 0) {
      throw new Error('Fotoğraf boyutları okunamadı.');
    }

    const longEdge = Math.max(sourceWidth, sourceHeight);
    const scale = longEdge > MAX_PHOTO_EDGE_PX ? MAX_PHOTO_EDGE_PX / longEdge : 1;
    const targetWidth = Math.max(1, Math.round(sourceWidth * scale));
    const targetHeight = Math.max(1, Math.round(sourceHeight * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetWidth;
    canvas.height = targetHeight;

    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Tarayıcı görsel işleme motorunu başlatamadı.');
    }

    // White background ensures transparent PNGs convert cleanly to JPEG
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, targetWidth, targetHeight);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(drawSource, 0, 0, targetWidth, targetHeight);

    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (result) => {
          if (result) {
            resolve(result);
          } else {
            reject(new Error('Fotoğraf JPEG formatına dönüştürülemedi.'));
          }
        },
        'image/jpeg',
        PHOTO_JPEG_QUALITY
      );
    });

    canvas.width = 0;
    canvas.height = 0;

    return {
      blob,
      mimeType: 'image/jpeg',
      width: targetWidth,
      height: targetHeight,
      size: blob.size,
    };
  } finally {
    cleanupSource();
  }
};

export const formatFileSize = (bytes: number): string => {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};
