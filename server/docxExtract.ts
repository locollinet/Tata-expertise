import JSZip from 'jszip';

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const MAX_EXTRACTED_CHARS = 120_000;

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : '';
    });
}

function xmlPartToReadableText(xml: string): string {
  if (!xml) return '';
  let out = xml
    // Table cells separated cleanly (avoid trailing paragraph newline before </w:tc>)
    .replace(/<\/w:p>\s*(?=<\/w:tc>)/g, '')
    .replace(/<\/w:tc>\s*<w:tc\b[^>]*>/g, ' | ')
    // Paragraph & table row boundaries
    .replace(/<\/w:tr>/g, '\n')
    .replace(/<\/w:p>/g, '\n')
    // Tabs and line breaks
    .replace(/<w:tab\b[^>]*\/>/g, '\t')
    .replace(/<w:br\b[^>]*\/>/g, '\n')
    .replace(/<w:cr\b[^>]*\/>/g, '\n')
    // Strip all remaining XML tags
    .replace(/<[^>]+>/g, '');

  out = decodeXmlEntities(out)
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return out;
}

/**
 * Checks whether a buffer/filename/MIME looks like a Word .docx (OOXML ZIP archive).
 */
export function isDocxBuffer(buf: Buffer, filename = '', mime = ''): boolean {
  const lowerName = String(filename || '').toLowerCase();
  const lowerMime = String(mime || '').toLowerCase();
  const isZipSig = buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;
  if (lowerName.endsWith('.docx') || lowerMime.includes('wordprocessingml')) {
    return isZipSig;
  }
  return false;
}

/**
 * Extracts readable structured text (headers, body paragraphs, tables, footers) from a .docx buffer.
 */
export async function extractTextFromDocxBuffer(buf: Buffer): Promise<string> {
  const zip = await JSZip.loadAsync(buf);
  const allNames = Object.keys(zip.files);

  const headerNames = allNames.filter((n) => /^word\/header\d*\.xml$/i.test(n)).sort();
  const footerNames = allNames.filter((n) => /^word\/footer\d*\.xml$/i.test(n)).sort();
  const bodyNames = [
    ...(zip.file('word/document.xml') ? ['word/document.xml'] : []),
    ...(zip.file('word/footnotes.xml') ? ['word/footnotes.xml'] : []),
    ...(zip.file('word/comments.xml') ? ['word/comments.xml'] : []),
  ];

  const orderedParts = [...headerNames, ...bodyNames, ...footerNames];
  if (orderedParts.length === 0) {
    return '';
  }

  const sections: string[] = [];
  for (const partName of orderedParts) {
    const file = zip.file(partName);
    if (!file) continue;
    const xml = await file.async('string');
    const txt = xmlPartToReadableText(xml);
    if (txt) sections.push(txt);
  }

  const combined = sections.join('\n\n').trim();
  if (combined.length > MAX_EXTRACTED_CHARS) {
    return `${combined.slice(0, MAX_EXTRACTED_CHARS)}\n\n[... contenu tronqué à ${MAX_EXTRACTED_CHARS} caractères ...]`;
  }
  return combined;
}

function isPlainTextCandidate(buf: Buffer, filename = '', mime = ''): boolean {
  const lowerName = String(filename || '').toLowerCase();
  const lowerMime = String(mime || '').toLowerCase();
  if (
    lowerMime.startsWith('text/') ||
    lowerMime === 'application/json' ||
    lowerMime === 'application/xml' ||
    /\.(txt|csv|md|markdown|json|xml|html?|eml|log|tsv|rtf)$/i.test(lowerName)
  ) {
    return true;
  }
  // Heuristic: check first 2KB for NUL bytes (binary indicator)
  const sample = buf.subarray(0, Math.min(buf.length, 2048));
  for (let i = 0; i < sample.length; i++) {
    if (sample[i] === 0) return false;
  }
  return true;
}

/**
 * Extracts readable text from .docx or plain-text files without ever sending raw ZIP/binary to the LLM.
 */
export async function extractReadableDocumentText(
  buf: Buffer,
  filename = '',
  mime = ''
): Promise<{ kind: 'docx' | 'text' | 'binary'; text: string }> {
  const lowerName = String(filename || '').toLowerCase();
  const lowerMime = String(mime || '').toLowerCase();

  if (isDocxBuffer(buf, filename, mime)) {
    try {
      const text = await extractTextFromDocxBuffer(buf);
      return { kind: 'docx', text };
    } catch {
      return { kind: 'binary', text: '' };
    }
  }

  // ZIP archives that aren't .docx (e.g. .xlsx/.pptx or raw zip) or .doc legacy binary
  const isZipSig = buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b;
  if (isZipSig && lowerMime !== DOCX_MIME) {
    try {
      const zip = await JSZip.loadAsync(buf);
      if (zip.file('word/document.xml')) {
        const text = await extractTextFromDocxBuffer(buf);
        return { kind: 'docx', text };
      }
    } catch {
      // fall through to binary
    }
    return { kind: 'binary', text: '' };
  }

  if (lowerName.endsWith('.doc') || lowerMime === 'application/msword') {
    return { kind: 'binary', text: '' };
  }

  if (isPlainTextCandidate(buf, filename, mime)) {
    const raw = buf.toString('utf-8').replace(/\u0000/g, '').trim();
    const clipped = raw.length > MAX_EXTRACTED_CHARS
      ? `${raw.slice(0, MAX_EXTRACTED_CHARS)}\n\n[... contenu tronqué à ${MAX_EXTRACTED_CHARS} caractères ...]`
      : raw;
    return { kind: 'text', text: clipped };
  }

  return { kind: 'binary', text: '' };
}
