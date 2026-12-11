import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import type { Invoice } from '../shared/types.ts';
import { formatClientAddressLines } from '../shared/addressFormat.ts';

/**
 * Pure TypeScript, zero-dependency vector PDF 1.4 generator for VP Expertise invoices & proformas.
 * Visually mirrors Valentine Pécheux's official Word layout (FILE 9411 / Facture 2026-112):
 * - A4 (595.28 x 841.89 pt)
 * - Left sidebar with embedded VP logo JPEG, teal rules (#006A8E), specialties, and contact details
 * - Main column (x = 191.4 .. 531.6 pt, width 340.2 pt)
 * - Harmonized typography, airy line heights, bordered totals & Net à payer boxes
 * - Full WinAnsi encoding for all French accented characters, Euro (€), typographic quotes & dashes
 */

const PAGE_W = 595.28;
const PAGE_H = 841.89;

// Color RGB tuples (0..1)
const TEAL: [number, number, number] = [0, 106 / 255, 142 / 255]; // #006A8E
const DARK: [number, number, number] = [64 / 255, 64 / 255, 64 / 255]; // #404040
const GRAY: [number, number, number] = [89 / 255, 89 / 255, 89 / 255]; // #595959
const BLACK_BOX: [number, number, number] = [38 / 255, 38 / 255, 38 / 255]; // #262626

// Unicode -> Windows-1252 (WinAnsiEncoding) mapping for characters > 0xFF
const UNICODE_TO_WINANSI: Record<number, number> = {
  0x20ac: 0x80, // €
  0x201a: 0x82, // ‚
  0x0192: 0x83, // ƒ
  0x201e: 0x84, // „
  0x2026: 0x85, // …
  0x2020: 0x86, // †
  0x2021: 0x87, // ‡
  0x02c6: 0x88, // ˆ
  0x2030: 0x89, // ‰
  0x0160: 0x8a, // Š
  0x2039: 0x8b, // ‹
  0x0152: 0x8c, // Œ
  0x017d: 0x8e, // Ž
  0x2018: 0x91, // ‘
  0x2019: 0x92, // ’
  0x201c: 0x93, // “
  0x201d: 0x94, // ”
  0x2022: 0x95, // •
  0x2013: 0x96, // –
  0x2014: 0x97, // —
  0x02dc: 0x98, // ˜
  0x2122: 0x99, // ™
  0x0161: 0x9a, // š
  0x203a: 0x9b, // ›
  0x0153: 0x9c, // œ
  0x017e: 0x9e, // ž
  0x0178: 0x9f, // Ÿ
  0x00a0: 0x20, // NBSP -> space
  0x202f: 0x20, // Narrow NBSP -> space
};

// Accurate standard Helvetica AFM character widths (in 1/1000 em) for WinAnsi text measurement
const HELV_WIDTHS: Record<number, number> = {
  32: 278, 33: 278, 34: 355, 35: 556, 36: 556, 37: 889, 38: 667, 39: 191,
  40: 333, 41: 333, 42: 389, 43: 584, 44: 278, 45: 333, 46: 278, 47: 278,
  48: 556, 49: 556, 50: 556, 51: 556, 52: 556, 53: 556, 54: 556, 55: 556,
  56: 556, 57: 556, 58: 278, 59: 278, 60: 584, 61: 584, 62: 584, 63: 556,
  64: 1015, 65: 667, 66: 667, 67: 722, 68: 722, 69: 667, 70: 611, 71: 778,
  72: 722, 73: 278, 74: 500, 75: 667, 76: 556, 77: 833, 78: 722, 79: 778,
  80: 667, 81: 778, 82: 722, 83: 667, 84: 611, 85: 722, 86: 667, 87: 944,
  88: 667, 89: 667, 90: 611, 91: 278, 92: 278, 93: 278, 94: 469, 95: 556,
  96: 333, 97: 556, 98: 556, 99: 500, 100: 556, 101: 556, 102: 278, 103: 556,
  104: 556, 105: 222, 106: 222, 107: 500, 108: 222, 109: 833, 110: 556, 111: 556,
  112: 556, 113: 556, 114: 333, 115: 500, 116: 278, 117: 556, 118: 500, 119: 722,
  120: 500, 121: 500, 122: 500, 123: 334, 124: 260, 125: 334, 126: 584,
  0x80: 556, // €
  0x85: 1000, // …
  0x8c: 1000, // Œ
  0x91: 222, 0x92: 222, 0x93: 333, 0x94: 333,
  0x95: 350, // •
  0x96: 556, // –
  0x97: 1000, // —
  0x9c: 944, // œ
  0xab: 556, 0xbb: 556, // « »
  0xb0: 400, // °
  0xc0: 667, 0xc1: 667, 0xc2: 667, 0xc4: 667, 0xc7: 722,
  0xc8: 667, 0xc9: 667, 0xca: 667, 0xcb: 667,
  0xcc: 278, 0xcd: 278, 0xce: 278, 0xcf: 278,
  0xd2: 778, 0xd3: 778, 0xd4: 778, 0xd6: 778,
  0xd9: 722, 0xda: 722, 0xdb: 722, 0xdc: 722,
  0xe0: 556, 0xe1: 556, 0xe2: 556, 0xe4: 556, 0xe7: 500,
  0xe8: 556, 0xe9: 556, 0xea: 556, 0xeb: 556,
  0xec: 222, 0xed: 222, 0xee: 222, 0xef: 222,
  0xf2: 556, 0xf3: 556, 0xf4: 556, 0xf6: 556,
  0xf9: 556, 0xfa: 556, 0xfb: 556, 0xfc: 556, 0xff: 500,
};

function toWinAnsiByte(code: number): number {
  if (code in UNICODE_TO_WINANSI) return UNICODE_TO_WINANSI[code];
  if (code >= 0x20 && code <= 0xff) return code;
  return 0x20;
}

function encodePdfHexString(text: string): string {
  let hex = '<';
  for (let i = 0; i < text.length; i++) {
    const b = toWinAnsiByte(text.charCodeAt(i));
    hex += b.toString(16).padStart(2, '0');
  }
  return hex + '>';
}

function measureTextWidth(text: string, fontSize: number, bold = false): number {
  let sum = 0;
  for (let i = 0; i < text.length; i++) {
    const b = toWinAnsiByte(text.charCodeAt(i));
    sum += HELV_WIDTHS[b] ?? 556;
  }
  const factor = bold ? 1.015 : 1.0;
  return (sum / 1000) * fontSize * factor;
}

function wrapText(text: string, maxWidth: number, fontSize: number, bold = false): string[] {
  const cleaned = String(text || '').replace(/\r/g, '').trim();
  if (!cleaned) return [''];
  const paragraphs = cleaned.split('\n');
  const out: string[] = [];
  for (const para of paragraphs) {
    const words = para.split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      out.push('');
      continue;
    }
    let cur = words[0];
    for (let i = 1; i < words.length; i++) {
      const candidate = `${cur} ${words[i]}`;
      if (measureTextWidth(candidate, fontSize, bold) <= maxWidth) {
        cur = candidate;
      } else {
        out.push(cur);
        cur = words[i];
      }
    }
    out.push(cur);
  }
  return out;
}

function formatFrCurrency(amount: number): string {
  const fixed = (Number(amount) || 0).toFixed(2);
  const [intPart, decPart] = fixed.split('.');
  const formattedInt = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return `${formattedInt},${decPart} €`;
}

function formatFrNumber(num: number | null | undefined): string {
  if (num === null || num === undefined) return '';
  return String(Math.round(Number(num) * 100) / 100).replace('.', ',');
}

function getJpegDimensions(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) break;
    const marker = buf[i + 1];
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      const height = buf.readUInt16BE(i + 5);
      const width = buf.readUInt16BE(i + 7);
      return { width, height };
    }
    const len = buf.readUInt16BE(i + 2);
    if (len < 2) break;
    i += 2 + len;
  }
  return null;
}

type FontKey = 'F1' | 'F2' | 'F3'; // F1=Helvetica, F2=Helvetica-Bold, F3=Helvetica-Oblique

class PageCanvas {
  ops: string[] = [];

  private y(topY: number): number {
    return PAGE_H - topY;
  }

  private num(n: number): string {
    return Number(n.toFixed(2)).toString();
  }

  setFill(rgb: [number, number, number]) {
    this.ops.push(`${this.num(rgb[0])} ${this.num(rgb[1])} ${this.num(rgb[2])} rg`);
  }

  setStroke(rgb: [number, number, number]) {
    this.ops.push(`${this.num(rgb[0])} ${this.num(rgb[1])} ${this.num(rgb[2])} RG`);
  }

  line(x1: number, topY1: number, x2: number, topY2: number, width = 0.6, rgb = GRAY) {
    this.ops.push(
      `q ${this.num(width)} w ${this.num(rgb[0])} ${this.num(rgb[1])} ${this.num(rgb[2])} RG ` +
      `${this.num(x1)} ${this.num(this.y(topY1))} m ${this.num(x2)} ${this.num(this.y(topY2))} l S Q`
    );
  }

  rectStroke(x: number, topY: number, w: number, h: number, lineWidth = 0.6, rgb = GRAY) {
    const bottomPdfY = PAGE_H - (topY + h);
    this.ops.push(
      `q ${this.num(lineWidth)} w ${this.num(rgb[0])} ${this.num(rgb[1])} ${this.num(rgb[2])} RG ` +
      `${this.num(x)} ${this.num(bottomPdfY)} ${this.num(w)} ${this.num(h)} re S Q`
    );
  }

  text(
    str: string,
    x: number,
    topBaselineY: number,
    size: number,
    font: FontKey = 'F1',
    rgb: [number, number, number] = DARK,
    align: 'left' | 'right' | 'center' = 'left'
  ) {
    const clean = String(str ?? '');
    if (!clean) return;
    let drawX = x;
    const isBold = font === 'F2';
    if (align === 'right') {
      drawX = x - measureTextWidth(clean, size, isBold);
    } else if (align === 'center') {
      drawX = x - measureTextWidth(clean, size, isBold) / 2;
    }
    this.ops.push(
      `BT /${font} ${this.num(size)} Tf ${this.num(rgb[0])} ${this.num(rgb[1])} ${this.num(rgb[2])} rg ` +
      `1 0 0 1 ${this.num(drawX)} ${this.num(this.y(topBaselineY))} Tm ${encodePdfHexString(clean)} Tj ET`
    );
  }

  image(name: string, x: number, topY: number, w: number, h: number) {
    const bottomPdfY = PAGE_H - (topY + h);
    this.ops.push(`q ${this.num(w)} 0 0 ${this.num(h)} ${this.num(x)} ${this.num(bottomPdfY)} cm /${name} Do Q`);
  }

  toBuffer(): Buffer {
    return Buffer.from(this.ops.join('\n'), 'ascii');
  }
}

function drawVPLetterhead(page: PageCanvas, hasLogo: boolean) {
  const sidebarLeft = 30;
  const sidebarRight = 160;

  // Logo top-left matching official Word header (drawn before horizontal teal rule so white padding never clips rule)
  if (hasLogo) {
    page.image('Im1', 54, 18, 88, 93.3);
  } else {
    page.text('VP', 98, 70, 34, 'F1', TEAL, 'center');
    page.text('expertise', 98, 90, 14, 'F1', TEAL, 'center');
  }

  // First horizontal teal rule under logo
  page.line(sidebarLeft, 113, sidebarRight, 113, 0.75, TEAL);

  // Specialties block (right-aligned in sidebar)
  const specialties = [
    'EXPERTISE TECHNIQUE',
    'ÉVALUATION DE PRÉJUDICE',
    'CLAIM MANAGEMENT',
    '•',
    'INGÉNIERIE MÉCANIQUE',
    'MATÉRIELS FERROVIAIRES',
    'ENGINS ET MACHINES',
  ];
  let sy = 141;
  for (const s of specialties) {
    page.text(s, sidebarRight, sy, s === '•' ? 8.5 : 6.2, 'F2', TEAL, 'right');
    sy += s === '•' ? 11.5 : 11.2;
  }

  // Second horizontal teal rule
  page.line(sidebarLeft, 224, sidebarRight, 224, 0.75, TEAL);

  // Contact details (aligned with AFFAIRE block at ~255pt)
  let cy = 256;
  page.text('Valentine Pécheux', sidebarRight, cy, 8.5, 'F1', TEAL, 'right');
  cy += 12.5;
  page.text('32, rue de Prony', sidebarRight, cy, 8.5, 'F1', TEAL, 'right');
  cy += 12.5;
  page.text('92600 Asnières-sur-Seine', sidebarRight, cy, 8.5, 'F1', TEAL, 'right');
  cy += 22;
  page.text('+33 6 38 73 68 88', sidebarRight, cy, 8.2, 'F1', TEAL, 'right');
  cy += 12;
  const email = 'contact@vpexpertise.com';
  page.text(email, sidebarRight, cy, 8.2, 'F1', TEAL, 'right');
  const emailW = measureTextWidth(email, 8.2, false);
  page.line(sidebarRight - emailW, cy + 1.5, sidebarRight, cy + 1.5, 0.45, TEAL);
  cy += 24;
  page.text('www.vpexpertise.com', sidebarRight, cy, 8.5, 'F2', TEAL, 'right');

  // Bottom footer teal rule & legal line
  const footerLineY = PAGE_H - 52;
  page.line(191.4, footerLineY, 531.6, footerLineY, 0.75, TEAL);
  page.text(
    'EI Valentine Pécheux | N° SIREN : 830 473 195 | S. soc. : 32, rue de Prony - 92600 Asnières-sur-Seine | N° TVA : FR11830473195',
    191.4,
    footerLineY + 12,
    6.4,
    'F1',
    TEAL,
    'left'
  );
}

function buildPdfDocument(pages: PageCanvas[], logoBuf: Buffer | null, logoDim: { width: number; height: number } | null): Buffer {
  // Objects:
  // 1: Catalog
  // 2: Pages
  // 3: Font F1 (Helvetica)
  // 4: Font F2 (Helvetica-Bold)
  // 5: Font F3 (Helvetica-Oblique)
  // 6: Optional Image XObject Im1 (JPEG)
  // Then pairs of (Page, ContentStream) for each page
  const objects: Buffer[] = [];
  const addObj = (content: string | Buffer) => {
    objects.push(typeof content === 'string' ? Buffer.from(content, 'ascii') : content);
    return objects.length;
  };

  // Reserve slots 1..5
  addObj(''); // 1: Catalog (filled later)
  addObj(''); // 2: Pages (filled later)
  addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'); // 3
  addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>'); // 4
  addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Oblique /Encoding /WinAnsiEncoding >>'); // 5

  let logoObjId: number | null = null;
  if (logoBuf && logoDim) {
    const header = Buffer.from(
      `<< /Type /XObject /Subtype /Image /Width ${logoDim.width} /Height ${logoDim.height} ` +
      `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${logoBuf.length} >>\nstream\n`,
      'ascii'
    );
    const footer = Buffer.from('\nendstream', 'ascii');
    logoObjId = addObj(Buffer.concat([header, logoBuf, footer]));
  }

  const pageObjIds: number[] = [];
  for (const page of pages) {
    const rawStream = page.toBuffer();
    const compressed = zlib.deflateSync(rawStream);
    const streamHeader = Buffer.from(
      `<< /Length ${compressed.length} /Filter /FlateDecode >>\nstream\n`,
      'ascii'
    );
    const streamFooter = Buffer.from('\nendstream', 'ascii');
    const contentObjId = addObj(Buffer.concat([streamHeader, compressed, streamFooter]));

    const xObjectDict = logoObjId ? `/XObject << /Im1 ${logoObjId} 0 R >>` : '';
    const pageObjId = addObj(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] ` +
      `/Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R >> ${xObjectDict} >> ` +
      `/Contents ${contentObjId} 0 R >>`
    );
    pageObjIds.push(pageObjId);
  }

  objects[0] = Buffer.from('<< /Type /Catalog /Pages 2 0 R >>', 'ascii');
  objects[1] = Buffer.from(
    `<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageObjIds.length} >>`,
    'ascii'
  );

  // Assemble PDF with accurate byte offsets for xref
  const chunks: Buffer[] = [];
  let offset = 0;
  const push = (b: Buffer) => {
    chunks.push(b);
    offset += b.length;
  };

  push(Buffer.from('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n', 'binary'));
  const offsets: number[] = [0];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(offset);
    push(Buffer.from(`${i + 1} 0 obj\n`, 'ascii'));
    push(objects[i]);
    push(Buffer.from('\nendobj\n', 'ascii'));
  }

  const xrefOffset = offset;
  const xrefLines = [`xref`, `0 ${objects.length + 1}`, `0000000000 65535 f `];
  for (let i = 1; i <= objects.length; i++) {
    xrefLines.push(`${String(offsets[i]).padStart(10, '0')} 00000 n `);
  }
  xrefLines.push(
    `trailer`,
    `<< /Size ${objects.length + 1} /Root 1 0 R >>`,
    `startxref`,
    String(xrefOffset),
    `%%EOF\n`
  );
  push(Buffer.from(xrefLines.join('\n'), 'ascii'));

  return Buffer.concat(chunks);
}

export async function generateInvoicePdf(
  invoice: Invoice,
  options?: { isProforma?: boolean }
): Promise<Buffer> {
  const isProforma = Boolean(options?.isProforma);
  const logoPath = path.resolve(process.cwd(), 'server/assets/logo.jpg');
  const logoBuf = fs.existsSync(logoPath) ? fs.readFileSync(logoPath) : null;
  const logoDim = logoBuf ? getJpegDimensions(logoBuf) : null;
  const hasLogo = Boolean(logoBuf && logoDim);

  const pages: PageCanvas[] = [];
  const createPage = () => {
    const p = new PageCanvas();
    drawVPLetterhead(p, hasLogo);
    pages.push(p);
    return p;
  };

  let page = createPage();

  const LEFT = 191.4; // 6.75 cm (3828 dxa)
  const RIGHT = 531.6; // 18.75 cm (11906 - 1274 dxa)
  const CONTENT_W = RIGHT - LEFT; // 340.2 pt (12.0 cm)

  const formattedDate = invoice.date && invoice.date.includes('-')
    ? invoice.date.split('-').reverse().join('/')
    : (invoice.date || '');

  // 1. Top DATE & NOTE D'HONORAIRES row
  const headerY = 108;
  page.text('DATE : ', LEFT + 4, headerY, 9, 'F2', TEAL, 'left');
  const dateLabelW = measureTextWidth('DATE : ', 9, true);
  page.text(formattedDate, LEFT + 4 + dateLabelW, headerY, 9, 'F1', DARK, 'left');

  const titleX = LEFT + 183;
  if (isProforma) {
    page.text("NOTE D'HONORAIRES PROFORMA", titleX, headerY, 9, 'F2', TEAL, 'left');
  } else {
    const prefix = "NOTE D'HONORAIRES N° ";
    page.text(prefix, titleX, headerY, 9, 'F2', TEAL, 'left');
    const prefixW = measureTextWidth(prefix, 9, true);
    page.text(String(invoice.invoice_number || ''), titleX + prefixW, headerY, 9, 'F1', DARK, 'left');
  }

  // 2. Client Address Block (right-indented matching Word template)
  const clientLines = formatClientAddressLines(invoice.client_name, invoice.client_address || '');
  let clientY = 148;
  const clientX = LEFT + 184;
  for (const cl of clientLines.slice(0, 6)) {
    const wrapped = wrapText(cl, PAGE_W - 36 - clientX, 9.8, false);
    for (const wLine of wrapped) {
      page.text(wLine, clientX, clientY, 9.8, 'F1', DARK, 'left');
      clientY += 15;
    }
  }

  // 3. Metadata Block (AFFAIRE, OBJET, V/RÉF., N/RÉF.) aligned with Valentine Pécheux on sidebar
  let metaY = Math.max(256, clientY + 26);
  const metaValX = LEFT + 50;
  const metaValW = RIGHT - metaValX;
  const metaRows: Array<[string, string]> = [
    ['AFFAIRE :', invoice.case_title || ''],
    ['OBJET :', invoice.subject || ''],
    ['V/RÉF. :', invoice.client_ref || ''],
    ['N/RÉF. :', invoice.our_ref || invoice.mission_code || ''],
  ];
  for (const [label, val] of metaRows) {
    page.text(label, LEFT, metaY, 9, 'F2', TEAL, 'left');
    const wrapped = wrapText(val, metaValW, 9, false);
    for (let i = 0; i < wrapped.length; i++) {
      page.text(wrapped[i], metaValX, metaY + i * 12.5, 9, 'F1', DARK, 'left');
    }
    metaY += Math.max(1, wrapped.length) * 12.5 + 4.5;
  }

  // 4. Table of Honoraires & Frais (exact columns matching Word FILE 9411)
  const COL_OBJET = 191.2;
  const COL_QTE = 22.0;
  const COL_TPS = 24.0;
  const COL_PU = 51.5;
  const COL_MT = 51.5;
  const X_OBJET = LEFT;
  const X_QTE_C = X_OBJET + COL_OBJET + COL_QTE / 2;
  const X_TPS_C = X_OBJET + COL_OBJET + COL_QTE + COL_TPS / 2;
  const X_PU_R = X_OBJET + COL_OBJET + COL_QTE + COL_TPS + COL_PU - 2;
  const X_MT_R = RIGHT - 2;

  const drawTableHeader = (p: PageCanvas, topY: number): number => {
    p.text('Objet', X_OBJET + 1, topY, 8, 'F2', GRAY, 'left');
    p.text('Qté', X_QTE_C, topY, 8, 'F2', GRAY, 'center');
    p.text('Tps', X_TPS_C, topY, 8, 'F2', GRAY, 'center');
    p.text('Prix Unit. HT', X_PU_R, topY, 8, 'F2', GRAY, 'right');
    p.text('Mt HT', X_MT_R, topY, 8, 'F2', GRAY, 'right');
    p.line(LEFT, topY + 4, RIGHT, topY + 4, 0.75, GRAY);
    return topY + 19;
  };

  let curY = Math.max(352, metaY + 24);
  curY = drawTableHeader(page, curY);

  const lines = invoice.lines || [];
  const rowStep = lines.length >= 13 ? 15.5 : 20.0; // 20 pt = 400 dxa matching FILE 9411!
  const itemFontSz = 8; // 8 pt harmonized with headers & totals
  const maxBodyY = PAGE_H - 82;

  for (const line of lines) {
    const isKmSwapped =
      (line.description || '').toLowerCase().includes('kilom') &&
      Number(line.quantity) > 1 &&
      (line.time_spent === 1 || line.time_spent === null || line.time_spent === undefined);
    const qtyVal = isKmSwapped ? 1 : line.quantity;
    const tpsVal = isKmSwapped ? line.quantity : line.time_spent;
    const tpsText = tpsVal !== null && tpsVal !== undefined ? formatFrNumber(tpsVal) : '';

    const descLines = wrapText(line.description || '', COL_OBJET - 6, itemFontSz, false);
    const blockH = Math.max(rowStep, descLines.length * 11 + 8);

    if (curY + blockH > maxBodyY) {
      page = createPage();
      curY = drawTableHeader(page, 118);
    }

    for (let i = 0; i < descLines.length; i++) {
      page.text(descLines[i], X_OBJET + 1, curY + i * 11, itemFontSz, 'F1', GRAY, 'left');
    }
    page.text(formatFrNumber(qtyVal), X_QTE_C, curY, itemFontSz, 'F1', GRAY, 'center');
    page.text(tpsText, X_TPS_C, curY, itemFontSz, 'F1', GRAY, 'center');
    page.text(formatFrCurrency(line.unit_price_ht), X_PU_R, curY, itemFontSz, 'F1', GRAY, 'right');
    page.text(formatFrCurrency(line.total_ht), X_MT_R, curY, itemFontSz, 'F1', GRAY, 'right');

    curY += blockH;
  }

  // 5. Totals Box + IBAN/BIC + Net à payer (ensure it stays together on the same page)
  const spacerGap = lines.length >= 12 ? 20 : 38;
  const totalsBlockHeight = 135;
  if (curY + spacerGap + totalsBlockHeight > maxBodyY) {
    page = createPage();
    curY = 120;
  } else {
    curY += spacerGap;
  }

  const boxX = X_OBJET + COL_OBJET + COL_QTE + COL_TPS; // ~428.6
  const boxW = COL_PU + COL_MT; // 103.0
  const boxTop = curY - 10;
  const boxRowH = 12.2;
  const boxH = boxRowH * 4 + 4;

  // Outer frame for Total HT / TVA / TTC / Acompte
  page.rectStroke(boxX, boxTop, boxW, boxH, 0.65, GRAY);

  const advanceDisplay =
    invoice.advance_amount && invoice.advance_amount > 0
      ? formatFrCurrency(invoice.advance_amount)
      : '';

  const totRows: Array<[string, string]> = [
    ['Total HT', formatFrCurrency(invoice.total_ht)],
    ['Total TVA', formatFrCurrency(invoice.vat_amount)],
    ['Total TTC', formatFrCurrency(invoice.total_ttc)],
    ['Acompte', advanceDisplay],
  ];

  for (let i = 0; i < totRows.length; i++) {
    const ry = boxTop + 10.5 + i * boxRowH;
    page.text(totRows[i][0], boxX + 3, ry, 8, 'F1', GRAY, 'left');
    page.text(totRows[i][1], RIGHT - 3, ry, 8, 'F1', GRAY, 'right');
  }

  // IBAN & Code BIC left of Totals box (aligned with TVA & TTC rows, matching FILE 9411)
  page.text('IBAN : FR76 4061 8804 8500 0403 9019 162', LEFT + 1, boxTop + 10.5 + boxRowH, 8, 'F1', GRAY, 'left');
  page.text('Code BIC : BOUS FRPP XXX', LEFT + 1, boxTop + 10.5 + boxRowH * 2, 8, 'F1', GRAY, 'left');

  // Net à payer bold bordered box
  const netTop = boxTop + boxH + 9;
  const netH = 16;
  page.rectStroke(boxX, netTop, boxW, netH, 1.3, BLACK_BOX);
  page.text('Net à payer', boxX + 3, netTop + 11, 8, 'F2', BLACK_BOX, 'left');
  page.text(formatFrCurrency(invoice.net_payable), RIGHT - 3, netTop + 11, 8, 'F2', BLACK_BOX, 'right');

  let afterY = netTop + netH + 16;

  // Optional VAT exemption (article 262 ter I CGI)
  const isVatExempt =
    Math.abs(Number(invoice.vat_rate ?? 0.2)) < 0.0001 &&
    Math.abs(Number(invoice.vat_amount ?? 0)) < 0.01;
  if (isVatExempt) {
    page.text('Exonération TVA article 262 ter I du CGI', LEFT, afterY, 8, 'F3', GRAY, 'left');
    afterY += 14;
  }

  // Optional Proforma notice
  if (isProforma) {
    page.text(
      'Document proforma — estimatif non comptabilisé, ne vaut pas facture définitive.',
      LEFT,
      afterY,
      8,
      'F3',
      GRAY,
      'left'
    );
    afterY += 14;
  }

  // Optional Co-insurance split details
  try {
    const splitData = typeof invoice.split_details === 'string'
      ? JSON.parse(invoice.split_details || '[]')
      : (invoice.split_details || []);
    if (Array.isArray(splitData) && splitData.length > 0) {
      if (afterY + 18 + splitData.length * 13 > maxBodyY) {
        page = createPage();
        afterY = 120;
      }
      page.text('RÉPARTITION CO-ASSURANCE :', LEFT, afterY, 8, 'F2', TEAL, 'left');
      afterY += 13;
      for (const s of splitData) {
        const pct = s.percentage ? `${s.percentage} %` : '';
        const name = s.name || s.payer_name || s.client_name || 'Co-assureur';
        const ht = s.amount_ht
          ? formatFrCurrency(s.amount_ht)
          : (s.percentage ? formatFrCurrency((invoice.total_ht * Number(s.percentage)) / 100) : '');
        const ttcVal = s.net_payable ?? s.amount_ttc;
        const ttc = ttcVal !== undefined && ttcVal !== null
          ? formatFrCurrency(ttcVal)
          : (s.percentage ? formatFrCurrency((invoice.net_payable * Number(s.percentage)) / 100) : '');
        const ref = s.ref ? ` (Réf: ${s.ref})` : '';
        const lineStr = `• ${name}${ref} [${pct}] : ${ht} HT — Net à payer TTC : ${ttc}`;
        for (const wl of wrapText(lineStr, CONTENT_W, 8, false)) {
          page.text(wl, LEFT, afterY, 8, 'F1', GRAY, 'left');
          afterY += 11.5;
        }
      }
      afterY += 6;
    }
  } catch {}

  // Closing italic teal formula
  const merciY = Math.min(maxBodyY - 12, afterY + 26);
  page.text('Merci de votre confiance !', LEFT, merciY, 10, 'F3', TEAL, 'left');

  return buildPdfDocument(pages, logoBuf, logoDim);
}
