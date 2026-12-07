/**
 * Compresses a browser image File client-side before upload so 10-15 field photos
 * on 4G stay lightweight (~150-350 KB each instead of 5-10 MB) and keep .docx exports fast.
 */
export async function compressPhotoForUpload(
  file: File,
  opts: { maxDim?: number; quality?: number } = {}
): Promise<File> {
  const maxDim = opts.maxDim ?? 1600;
  const quality = opts.quality ?? 0.82;

  if (!file || typeof document === 'undefined') return file;
  const isImage = file.type.startsWith('image/') || /\.(jpe?g|png|webp|heic)$/i.test(file.name);
  if (!isImage) return file;
  // Already tiny (< 220 KB) -> keep as-is
  if (file.size > 0 && file.size <= 220 * 1024 && /\.(jpe?g|png)$/i.test(file.name)) {
    return file;
  }

  try {
    let sourceWidth = 0;
    let sourceHeight = 0;
    let drawSource: CanvasImageSource | null = null;
    let cleanupBitmap: (() => void) | null = null;

    if (typeof createImageBitmap === 'function') {
      const bitmap = await createImageBitmap(file);
      sourceWidth = bitmap.width;
      sourceHeight = bitmap.height;
      drawSource = bitmap;
      cleanupBitmap = () => bitmap.close();
    } else {
      const objectUrl = URL.createObjectURL(file);
      try {
        const img = await new Promise<HTMLImageElement>((resolve, reject) => {
          const el = new Image();
          el.onload = () => resolve(el);
          el.onerror = () => reject(new Error('Image load failed'));
          el.src = objectUrl;
        });
        sourceWidth = img.naturalWidth || img.width;
        sourceHeight = img.naturalHeight || img.height;
        drawSource = img;
      } finally {
        URL.revokeObjectURL(objectUrl);
      }
    }

    if (!drawSource || sourceWidth <= 0 || sourceHeight <= 0) {
      cleanupBitmap?.();
      return file;
    }

    const scale = Math.min(1, maxDim / Math.max(sourceWidth, sourceHeight));
    const targetWidth = Math.max(1, Math.round(sourceWidth * scale));
    const targetHeight = Math.max(1, Math.round(sourceHeight * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetWidth;
    canvas.height = targetHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      cleanupBitmap?.();
      return file;
    }

    ctx.drawImage(drawSource, 0, 0, targetWidth, targetHeight);
    cleanupBitmap?.();

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', quality)
    );

    if (!blob || blob.size === 0) return file;
    // If compression somehow grew a small PNG/JPEG, keep original
    if (blob.size >= file.size && /\.(jpe?g|png)$/i.test(file.name)) {
      return file;
    }

    const baseName = file.name.replace(/\.[^.]+$/, '') || 'photo';
    return new File([blob], `${baseName}.jpg`, {
      type: 'image/jpeg',
      lastModified: file.lastModified || Date.now(),
    });
  } catch {
    return file;
  }
}
