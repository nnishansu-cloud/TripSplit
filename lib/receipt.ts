const MAX_INPUT = 15_000_000;
const MAX_OUTPUT = 150_000;
const MAX_PIXELS = 50_000_000;

export async function decodeReceipt(file: File) {
  const url = URL.createObjectURL(file);
  const image = new Image();
  try {
    image.src = url;
    await image.decode();
    return { source: image, width: image.naturalWidth, height: image.naturalHeight, release: () => URL.revokeObjectURL(url) };
  } catch {
    URL.revokeObjectURL(url);
    const { heicTo, isHeic } = await import('heic-to/next');
    if (!await isHeic(file)) throw new Error('This receipt could not be decoded. Try saving it as a JPEG.');
    const bitmap = await heicTo({ blob: file, type: 'bitmap' }).catch(() => {
      throw new Error('This HEIC receipt could not be decoded. Export it as a JPEG and try again.');
    });
    return { source: bitmap, width: bitmap.width, height: bitmap.height, release: () => bitmap.close() };
  }
}

export async function compressReceipt(file: File): Promise<string> {
  const accepted = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'image/heic-sequence', 'image/heif-sequence'];
  if ((!accepted.includes(file.type) && !/\.(?:jpe?g|png|webp|hei[cf])$/i.test(file.name)) || file.size > MAX_INPUT) {
    throw new Error('Choose a HEIC, JPEG, PNG or WebP receipt up to 15 MB.');
  }
  const image = await decodeReceipt(file);
  try {
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d', { alpha: false });
    if (!context || !image.width || !image.height) throw new Error('Receipt compression is unavailable.');
    if (image.width * image.height > MAX_PIXELS) throw new Error('Crop the image to the receipt before uploading.');
    for (const maxSide of [2200, 1800, 1500, 1200, 950, 760, 640]) {
      const scale = Math.min(1, maxSide / Math.max(image.width, image.height));
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image.source, 0, 0, canvas.width, canvas.height);
      // For unusually noisy photos, reduce colour noise before sacrificing more resolution.
      if (maxSide === 640 && 'filter' in context) {
        context.filter = 'grayscale(1)';
        context.drawImage(image.source, 0, 0, canvas.width, canvas.height);
      }
      for (const quality of [0.9, 0.83, 0.74, 0.65, 0.55, 0.45]) {
        const data = canvas.toDataURL('image/jpeg', quality);
        const payload = data.slice(data.indexOf(',') + 1);
        if (payload.length > 0 && Math.ceil(payload.length * 0.75) <= MAX_OUTPUT) return data;
      }
    }
    throw new Error('The receipt is too detailed to compress. Crop it to the receipt and try again.');
  } finally {
    image.release();
  }
}
