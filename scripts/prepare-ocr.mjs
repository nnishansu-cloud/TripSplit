import { copyFile, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
const require = createRequire(import.meta.url);
const pkg = name => dirname(require.resolve(name + '/package.json'));
const assets = {
  'worker.min.js': join(pkg('tesseract.js'), 'dist/worker.min.js'),
  'tesseract-core-lstm.wasm.js': join(pkg('tesseract.js-core'), 'tesseract-core-lstm.wasm.js'),
  'eng.traineddata.gz': join(pkg('@tesseract.js-data/eng'), '4.0.0_best_int/eng.traineddata.gz'),
  'pdf.worker.min.mjs': join(pkg('pdfjs-dist'), 'build/pdf.worker.min.mjs')
};
await mkdir('public/ocr/v1', { recursive: true });
await Promise.all(Object.entries(assets).map(([name, source]) => copyFile(source, 'public/ocr/v1/' + name)));
