const MAX_INPUT = 15_000_000;
const MAX_OUTPUT = 250_000;

export async function compressReceipt(file: File): Promise<string> {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > MAX_INPUT) {
    throw new Error('Choose a JPEG, PNG or WebP receipt up to 15 MB.');
  }
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    try { await image.decode(); }
    catch { throw new Error('This receipt could not be opened. Try saving it as a JPEG.'); }
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d', { alpha: false });
    if (!context || !image.naturalWidth || !image.naturalHeight) throw new Error('Receipt compression is unavailable.');
    for (const maxSide of [1800, 1400, 1100, 850]) {
      const scale = Math.min(1, maxSide / Math.max(image.naturalWidth, image.naturalHeight));
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      for (const quality of [0.86, 0.73, 0.6]) {
        const data = canvas.toDataURL('image/jpeg', quality);
        const payload = data.slice(data.indexOf(',') + 1);
        if (payload.length > 0 && Math.ceil(payload.length * 0.75) <= MAX_OUTPUT) return data;
      }
    }
    throw new Error('The receipt is too detailed to compress. Crop it to the receipt and try again.');
  } finally {
    URL.revokeObjectURL(url);
  }
}
