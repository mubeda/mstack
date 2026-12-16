// Local text extraction for supported binary attachments (PDF, PNG, JPEG, TIFF, WebP).
// Runs external tools with argument arrays, no shell, timeouts, private 0700 scratch directories,
// and bounded page/size limits. Tool stderr and raw attachment filenames/content are never forwarded.
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const MAX_EXTRACT_BYTES = 50 * 1024 * 1024;
export const MAX_PDF_PAGES = 100;
export const MAX_OCR_PAGES = 20;
const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_BUFFER = 16 * 1024 * 1024;

export function detectBinaryType(bytes) {
  if (!bytes || bytes.length < 4) return null;
  if (bytes.length >= 5 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d) return 'pdf';
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return 'png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpeg';
  if ((bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0x00)
    || (bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0x00 && bytes[3] === 0x2a)) return 'tiff';
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'webp';
  return null;
}

const IMAGE_EXT = { png: 'png', jpeg: 'jpg', tiff: 'tif', webp: 'webp' };

function runTool(tool, args, { cwd, env, input, timeoutMs, maxBuffer }, refuse) {
  const r = spawnSync(tool, args, {
    cwd,
    env,
    input,
    shell: false,
    timeout: timeoutMs,
    maxBuffer,
    stdio: [input !== undefined ? 'pipe' : 'ignore', 'pipe', 'pipe'],
  });
  if (r.error) {
    if (r.error.code === 'ENOENT') refuse(`attachment withheld; required tool ${tool} is not installed`);
    if (r.error.code === 'ETIMEDOUT') refuse(`attachment withheld; ${tool} timed out`);
    refuse(`attachment withheld; ${tool} failed`);
  }
  if (r.signal === 'SIGTERM' || r.signal === 'SIGKILL') refuse(`attachment withheld; ${tool} timed out`);
  if (r.status !== 0) refuse(`attachment withheld; ${tool} failed`);
  return new TextDecoder('utf-8').decode(r.stdout || new Uint8Array());
}

function pageOrder(name) {
  const m = /-(\d+)\.png$/i.exec(name);
  return m ? Number(m[1]) : Number.MAX_SAFE_INTEGER;
}

function splitFormFeedPages(text) {
  if (!text.includes('\f')) return [text];
  const parts = text.split('\f');
  if (parts.length > 1 && parts[parts.length - 1] === '') parts.pop();
  return parts;
}

export function extractAttachment(bytes, _inputLabel, refuse, options = {}) {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBuffer = options.maxBuffer ?? DEFAULT_MAX_BUFFER;
  const maxBytes = options.maxBytes ?? MAX_EXTRACT_BYTES;
  const maxPdfPages = options.maxPdfPages ?? MAX_PDF_PAGES;
  const maxOcrPages = options.maxOcrPages ?? MAX_OCR_PAGES;
  const env = options.env ?? process.env;

  if (bytes.length > maxBytes) refuse('attachment withheld; file exceeds extraction size limit');
  const mediaType = detectBinaryType(bytes);
  if (!mediaType) refuse('attachment withheld; unsupported binary format');

  const dir = mkdtempSync(join(tmpdir(), 'mstack-anonymize-'));
  try {
    chmodSync(dir, 0o700);
    if (mediaType === 'pdf') {
      // Request one page past maxPdfPages to detect overflow without silent truncation or extra tools.
      const text = runTool(
        'pdftotext',
        ['-enc', 'UTF-8', '-f', '1', '-l', String(maxPdfPages + 1), '-', '-'],
        { cwd: dir, env, input: bytes, timeoutMs, maxBuffer },
        refuse,
      );
      const pdfPages = splitFormFeedPages(text);
      if (pdfPages.length > maxPdfPages) {
        refuse('attachment withheld; PDF exceeds extraction page limit');
      }
      if (text.trim() !== '') {
        const emptyPages = pdfPages.filter((p) => p.trim() === '').length;
        const partial = pdfPages.length > 1 && emptyPages > 0
          ? `${emptyPages} of ${pdfPages.length} pages had no text layer`
          : null;
        return { text, mediaType: 'pdf', method: 'pdftotext', partial };
      }

      const pdfPath = join(dir, 'input.pdf');
      const prefix = join(dir, 'page');
      writeFileSync(pdfPath, bytes, { mode: 0o600 });
      // Request one page past maxOcrPages to detect overflow before running OCR.
      runTool(
        'pdftoppm',
        ['-png', '-r', '150', '-f', '1', '-l', String(maxOcrPages + 1), pdfPath, prefix],
        { cwd: dir, env, timeoutMs, maxBuffer },
        refuse,
      );
      const pages = readdirSync(dir)
        .filter((f) => /^page-\d+\.png$/i.test(f))
        .sort((a, b) => pageOrder(a) - pageOrder(b));
      if (pages.length === 0) refuse('attachment withheld; pdftoppm produced no pages');
      if (pages.length > maxOcrPages) refuse('attachment withheld; PDF exceeds OCR page limit');

      const chunks = [];
      let emptyPages = 0;
      for (const page of pages) {
        const pageText = runTool(
          'tesseract',
          [join(dir, page), 'stdout'],
          { cwd: dir, env, timeoutMs, maxBuffer },
          refuse,
        );
        if (pageText.trim() !== '') chunks.push(pageText.trim());
        else emptyPages++;
      }
      const joined = chunks.join('\n\n');
      if (joined.trim() === '') refuse('attachment withheld; no text could be extracted');
      const partial = pages.length > 1 && emptyPages > 0
        ? `${emptyPages} of ${pages.length} pages had no extracted text`
        : null;
      return { text: `${joined}\n`, mediaType: 'pdf', method: 'pdftoppm+tesseract', partial };
    }

    const imgPath = join(dir, `input.${IMAGE_EXT[mediaType]}`);
    writeFileSync(imgPath, bytes, { mode: 0o600 });
    const ocrText = runTool(
      'tesseract',
      [imgPath, 'stdout'],
      { cwd: dir, env, timeoutMs, maxBuffer },
      refuse,
    );
    if (ocrText.trim() === '') refuse('attachment withheld; no text could be extracted');
    return { text: ocrText, mediaType, method: 'tesseract', partial: null };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
