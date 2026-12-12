import { decodeReceipt } from './receipt';
import { extractReceipt } from './receipt-parser';
import type { Currency } from './model';

const root = '/ocr/v1';
const MAX_PAGES = 5;
const MAX_PIXELS = 3_200_000;
function raster(width: number, height: number) {
  const ratio = Math.min(1, 2400 / Math.max(width, height), Math.sqrt(MAX_PIXELS / (width * height)));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * ratio));
  canvas.height = Math.max(1, Math.round(height * ratio));
  return { canvas, ratio };
}

export async function recogniseReceipt(file: File, currency: Currency, progress: (text: string) => void, signal: AbortSignal) {
  if (file.size > 15_000_000) throw new Error('Choose a receipt up to 15 MB.');
  const pdfFile = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
  if (!pdfFile && !/^image\//.test(file.type) && !/\.(?:heic|heif|jpe?g|png|webp)$/i.test(file.name)) {
    throw new Error('Choose a HEIC, JPEG, PNG, WebP or PDF receipt.');
  }
  const encoded = new Uint8Array(await file.arrayBuffer());
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', encoded));
  const fingerprint = Array.from(hash, value => value.toString(16).padStart(2, '0')).join('');
  progress('Loading private OCR resources…');
  const { createWorker, PSM } = await import('tesseract.js');
  signal.throwIfAborted();
  const worker = await createWorker('eng', 1, {
    workerPath: root + '/worker.min.js',
    corePath: root + '/tesseract-core-lstm.wasm.js',
    langPath: root, workerBlobURL: false,
    logger: message => {
      if (!signal.aborted && message.status === 'recognizing text') progress('Reading receipt… ' + Math.round(message.progress * 100) + '%');
    }
  });
  const cancel = () => void worker.terminate().catch(() => {});
  signal.addEventListener('abort', cancel, { once: true });
  const text: string[] = [];
  const confidence: number[] = [];
  const signalWait = new Promise<never>((_, reject) => {
    signal.addEventListener('abort', () => reject(new DOMException('Scan stopped.', 'AbortError')), { once: true });
  });
  void signalWait.catch(() => {});
  let preview: string | undefined;
  async function scan(canvas: HTMLCanvasElement) {
    try {
      signal.throwIfAborted();
      if (!preview) preview = exportPreview(canvas);
      const result = await Promise.race([worker.recognize(canvas), signalWait]);
      text.push(result.data.text);
      confidence.push(result.data.confidence);
    } finally {
      canvas.width = 0; canvas.height = 0;
    }
  }

  try {
    signal.throwIfAborted();
    if (pdfFile) {
      const pdf = await import('pdfjs-dist');
      pdf.GlobalWorkerOptions.workerSrc = root + '/pdf.worker.min.mjs';
      const loading = pdf.getDocument({ data: encoded, useSystemFonts: true,
        useWasm: false, stopAtErrors: true, enableXfa: false });
      try {
        const doc = await loading.promise;
        if (doc.numPages > MAX_PAGES) throw new Error('Scan up to five PDF pages at a time.');
        for (let number = 1; number <= doc.numPages; number++) {
          signal.throwIfAborted();
          progress(`Preparing PDF page ${number} of ${doc.numPages}…`);
          const page = await doc.getPage(number);
          try {
            const size = page.getViewport({ scale: 2.7 });
            const { canvas, ratio } = raster(size.width, size.height);
            const context = canvas.getContext('2d');
            if (!context) throw new Error('Unable to render this PDF.');
            await page.render({ canvas, canvasContext: context, viewport: page.getViewport({ scale: 2.7 * ratio }) }).promise;
            await scan(canvas);
          } finally { page.cleanup(); }
        }
      } finally { await loading.destroy(); }
    } else {
      const decoded = await decodeReceipt(file);
      try {
        if (decoded.width * decoded.height > 50_000_000) throw new Error('Crop the image to the receipt before scanning.');
        const { canvas } = raster(decoded.width, decoded.height);
        const context = canvas.getContext('2d', { alpha: false });
        if (!context) throw new Error('Unable to read this image.');
        context.fillStyle = '#fff'; context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(decoded.source, 0, 0, canvas.width, canvas.height);
        await worker.setParameters({ tessedit_pageseg_mode: PSM.AUTO });
        await scan(canvas);
      } finally { decoded.release(); }
    }
    const score = Math.round(confidence.reduce((a, b) => a + b, 0) / Math.max(1, confidence.length));
    const extraction = extractReceipt(text.join('\n'), currency, score);
    return { ...extraction, fingerprint, preview, peakPixels: MAX_PIXELS };
  } finally {
    signal.removeEventListener('abort', cancel);
    await worker.terminate().catch(() => {});
  }
}

function exportPreview(source: HTMLCanvasElement) {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { alpha: false });
  if (!context) return;
  try {
    for (const side of [1700, 1250, 850, 640]) {
      const ratio = Math.min(1, side / Math.max(source.width, source.height));
      canvas.width = Math.max(1, Math.round(source.width * ratio));
      canvas.height = Math.max(1, Math.round(source.height * ratio));
      context.drawImage(source, 0, 0, canvas.width, canvas.height);
      for (const quality of [0.85, 0.68, 0.48]) {
        const image = canvas.toDataURL('image/jpeg', quality);
        if (image.split(',')[1].length * 0.75 <= 150_000) return image;
      }
    }
  } finally { canvas.width = 0; canvas.height = 0; }
}
