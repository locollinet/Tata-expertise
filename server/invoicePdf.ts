import fs from 'fs';
import path from 'path';
import { PDFDocument, PDFPage, PDFFont, PDFImage, StandardFonts, rgb } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import type { Invoice } from '../shared/types.ts';
import { formatClientAddressLines } from '../shared/addressFormat.ts';

/**
 * Vector PDF generator for VP Expertise invoices & proformas using pdf-lib + fontkit.
 * Embeds a geometric Century-Gothic-compatible OpenType font family (Regular, Bold, Italic)
 * so the PDF typography visually matches Valentine Pécheux's official Word (.docx) invoices
 * (Century Gothic, FILE 9411 / Facture 2026-111 / 2026-112):
 * - A4 (595.28 x 841.89 pt)
 * - Left sidebar with embedded VP logo JPEG, teal rules (#006A8E), specialties, and contact details
 * - Main column (x = 191.4 .. 531.6 pt, width 340.2 pt)
 * - Exact font width measurement & wrapping for all French accented characters, Euro (€), quotes & dashes
 */

const PAGE_W = 595.28;
const PAGE_H = 841.89;

// Exact VP Expertise color palette
const TEAL = rgb(0, 106 / 255, 142 / 255); // #006A8E
const DARK = rgb(64 / 255, 64 / 255, 64 / 255); // #404040
const GRAY = rgb(89 / 255, 89 / 255, 89 / 255); // #595959
const BLACK_BOX = rgb(38 / 255, 38 / 255, 38 / 255); // #262626

type ColorRgb = ReturnType<typeof rgb>;
type FontKey = 'F1' | 'F2' | 'F3'; // F1=Regular, F2=Bold, F3=Italic

interface FontPack {
  F1: PDFFont;
  F2: PDFFont;
  F3: PDFFont;
}

// Cache raw font & logo buffers in memory so PDF generation stays ultra-fast (<30ms)
let cachedFontBytes: { regular: Buffer; bold: Buffer; italic: Buffer } | null | undefined;
let cachedLogoBytes: Buffer | null | undefined;

function loadFontBytes(): { regular: Buffer; bold: Buffer; italic: Buffer } | null {
  if (cachedFontBytes !== undefined) return cachedFontBytes;
  const fontsDir = path.resolve(process.cwd(), 'server/assets/fonts');
  const regPath = path.join(fontsDir, 'CenturyGothicCompat-Regular.otf');
  const boldPath = path.join(fontsDir, 'CenturyGothicCompat-Bold.otf');
  const italPath = path.join(fontsDir, 'CenturyGothicCompat-Italic.otf');
  if (fs.existsSync(regPath) && fs.existsSync(boldPath) && fs.existsSync(italPath)) {
    cachedFontBytes = {
      regular: fs.readFileSync(regPath),
      bold: fs.readFileSync(boldPath),
      italic: fs.readFileSync(italPath),
    };
  } else {
    cachedFontBytes = null;
  }
  return cachedFontBytes;
}

function loadLogoBytes(): Buffer | null {
  if (cachedLogoBytes !== undefined) return cachedLogoBytes;
  const logoPath = path.resolve(process.cwd(), 'server/assets/logo.jpg');
  cachedLogoBytes = fs.existsSync(logoPath) ? fs.readFileSync(logoPath) : null;
  return cachedLogoBytes;
}

function sanitizePdfText(text: string): string {
  return String(text ?? '')
    .replace(/\r/g, '')
    .replace(/[\u00a0\u202f]/g, ' ');
}

function measureWidth(font: PDFFont, text: string, fontSize: number): number {
  const clean = sanitizePdfText(text);
  if (!clean) return 0;
  try {
    return font.widthOfTextAtSize(clean, fontSize);
  } catch {
    // Fallback if an exotic unicode symbol (e.g. emoji) isn't in the font glyph table
    const stripped = clean.replace(/[^\x20-\xFF€Œœ–—•’‘“”…°«»]/g, ' ');
    return font.widthOfTextAtSize(stripped, fontSize);
  }
}

function safeDrawString(font: PDFFont, text: string): string {
  const clean = sanitizePdfText(text);
  try {
    font.encodeText(clean);
    return clean;
  } catch {
    return clean.replace(/[^\x20-\xFF€Œœ–—•’‘“”…°«»]/g, ' ');
  }
}

function wrapText(text: string, maxWidth: number, font: PDFFont, fontSize: number): string[] {
  const cleaned = sanitizePdfText(text).trim();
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
      if (measureWidth(font, candidate, fontSize) <= maxWidth) {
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

class PageCanvas {
  private page: PDFPage;
  private fonts: FontPack;

  constructor(page: PDFPage, fonts: FontPack) {
    this.page = page;
    this.fonts = fonts;
  }

  private toPdfY(topY: number): number {
    return PAGE_H - topY;
  }

  line(x1: number, topY1: number, x2: number, topY2: number, width = 0.6, color: ColorRgb = GRAY) {
    this.page.drawLine({
      start: { x: x1, y: this.toPdfY(topY1) },
      end: { x: x2, y: this.toPdfY(topY2) },
      thickness: width,
      color,
    });
  }

  rectStroke(x: number, topY: number, w: number, h: number, lineWidth = 0.6, color: ColorRgb = GRAY) {
    this.page.drawRectangle({
      x,
      y: PAGE_H - (topY + h),
      width: w,
      height: h,
      borderWidth: lineWidth,
      borderColor: color,
    });
  }

  text(
    str: string,
    x: number,
    topBaselineY: number,
    size: number,
    fontKey: FontKey = 'F1',
    color: ColorRgb = DARK,
    align: 'left' | 'right' | 'center' = 'left'
  ) {
    const font = this.fonts[fontKey];
    const safe = safeDrawString(font, str);
    if (!safe) return;
    let drawX = x;
    if (align === 'right') {
      drawX = x - measureWidth(font, safe, size);
    } else if (align === 'center') {
      drawX = x - measureWidth(font, safe, size) / 2;
    }
    this.page.drawText(safe, {
      x: drawX,
      y: this.toPdfY(topBaselineY),
      size,
      font,
      color,
    });
  }

  image(img: PDFImage, x: number, topY: number, w: number, h: number) {
    this.page.drawImage(img, {
      x,
      y: PAGE_H - (topY + h),
      width: w,
      height: h,
    });
  }
}

function drawVPLetterhead(page: PageCanvas, fonts: FontPack, logoImg: PDFImage | null) {
  const sidebarLeft = 30;
  const sidebarRight = 160;

  // Logo top-left matching official Word header (drawn before horizontal teal rule so white padding never clips rule)
  if (logoImg) {
    page.image(logoImg, 54, 18, 88, 93.3);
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
  const emailW = measureWidth(fonts.F1, email, 8.2);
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
    6.1,
    'F1',
    TEAL,
    'left'
  );
}

export async function generateInvoicePdf(
  invoice: Invoice,
  options?: { isProforma?: boolean }
): Promise<Buffer> {
  const isProforma = Boolean(options?.isProforma);

  const pdfDoc = await PDFDocument.create();
  pdfDoc.registerFontkit(fontkit);

  const fontBytes = loadFontBytes();
  let fonts: FontPack;
  if (fontBytes) {
    // Embed full compact OpenType geometric font (Century Gothic compatible) for 100% reliability on macOS Preview, iOS & Acrobat
    const [f1, f2, f3] = await Promise.all([
      pdfDoc.embedFont(fontBytes.regular, { subset: false }),
      pdfDoc.embedFont(fontBytes.bold, { subset: false }),
      pdfDoc.embedFont(fontBytes.italic, { subset: false }),
    ]);
    fonts = { F1: f1, F2: f2, F3: f3 };
  } else {
    const [f1, f2, f3] = await Promise.all([
      pdfDoc.embedFont(StandardFonts.Helvetica),
      pdfDoc.embedFont(StandardFonts.HelveticaBold),
      pdfDoc.embedFont(StandardFonts.HelveticaOblique),
    ]);
    fonts = { F1: f1, F2: f2, F3: f3 };
  }

  const logoBytes = loadLogoBytes();
  const logoImg = logoBytes ? await pdfDoc.embedJpg(logoBytes) : null;

  const createPage = (): PageCanvas => {
    const pdfPage = pdfDoc.addPage([PAGE_W, PAGE_H]);
    const canvas = new PageCanvas(pdfPage, fonts);
    drawVPLetterhead(canvas, fonts, logoImg);
    return canvas;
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
  const dateLabelW = measureWidth(fonts.F2, 'DATE : ', 9);
  page.text(formattedDate, LEFT + 4 + dateLabelW, headerY, 9, 'F1', DARK, 'left');

  const titleX = LEFT + 178;
  if (isProforma) {
    page.text("NOTE D'HONORAIRES PROFORMA", titleX, headerY, 9, 'F2', TEAL, 'left');
  } else {
    const prefix = "NOTE D'HONORAIRES N° ";
    page.text(prefix, titleX, headerY, 9, 'F2', TEAL, 'left');
    const prefixW = measureWidth(fonts.F2, prefix, 9);
    page.text(String(invoice.invoice_number || ''), titleX + prefixW, headerY, 9, 'F1', DARK, 'left');
  }

  // 2. Client Address Block (right-indented matching Word template)
  const clientLines = formatClientAddressLines(invoice.client_name, invoice.client_address || '');
  let clientY = 148;
  const clientX = LEFT + 178;
  for (const cl of clientLines.slice(0, 6)) {
    const wrapped = wrapText(cl, PAGE_W - 34 - clientX, fonts.F1, 9.5);
    for (const wLine of wrapped) {
      page.text(wLine, clientX, clientY, 9.5, 'F1', DARK, 'left');
      clientY += 14.5;
    }
  }

  // 3. Metadata Block (AFFAIRE, OBJET, V/RÉF., N/RÉF.) aligned with Valentine Pécheux on sidebar
  let metaY = Math.max(256, clientY + 26);
  const metaValX = LEFT + 52;
  const metaValW = RIGHT - metaValX;
  const metaRows: Array<[string, string]> = [
    ['AFFAIRE :', invoice.case_title || ''],
    ['OBJET :', invoice.subject || ''],
    ['V/RÉF. :', invoice.client_ref || ''],
    ['N/RÉF. :', invoice.our_ref || invoice.mission_code || ''],
  ];
  for (const [label, val] of metaRows) {
    page.text(label, LEFT, metaY, 9, 'F2', TEAL, 'left');
    const wrapped = wrapText(val, metaValW, fonts.F1, 9);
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

    const descLines = wrapText(line.description || '', COL_OBJET - 6, fonts.F1, itemFontSz);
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
        for (const wl of wrapText(lineStr, CONTENT_W, fonts.F1, 8)) {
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

  const pdfBytes = await pdfDoc.save();
  return Buffer.from(pdfBytes);
}
