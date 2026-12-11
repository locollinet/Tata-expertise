import ExcelJS from 'exceljs';
import type { AccountingEntry, Invoice } from '../shared/types.ts';

export async function generateMonthlyComptaWorkbook(
  monthLabel: string, // e.g. "Octobre 2026"
  entries: AccountingEntry[],
  invoices: Invoice[]
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'VP Expertise';
  workbook.created = new Date();

  // 1. Monthly VAT Sheet (e.g. "Octobre 2026")
  const sheet = workbook.addWorksheet(monthLabel, {
    views: [{ showGridLines: true }],
  });

  // Header banner
  sheet.mergeCells('G1:I1');
  sheet.getCell('G1').value = 'Dépenses';
  sheet.getCell('G1').alignment = { horizontal: 'center' };
  sheet.getCell('G1').font = { bold: true, color: { argb: 'FFFFFFFF' } };
  sheet.getCell('G1').fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FFBE123C' }, // Crimson for expenses
  };

  sheet.mergeCells('J1:L1');
  sheet.getCell('J1').value = 'Recettes';
  sheet.getCell('J1').alignment = { horizontal: 'center' };
  sheet.getCell('J1').font = { bold: true, color: { argb: 'FFFFFFFF' } };
  sheet.getCell('J1').fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FF0F3854' }, // Petrol blue for receipts
  };

  // Column headers in Row 2
  const headers = [
    'Pièce', 'Date', 'Facture', 'Dossier', 'Objet', 'Client / Fournisseur',
    'Montant HT', 'TVA', 'Montant TTC',
    'Montant HT', 'TVA', 'Montant TTC',
    'Justificatif',
    'Commentaires / Explications'
  ];

  const headerRow = sheet.getRow(2);
  headerRow.values = headers;
  headerRow.font = { bold: true };
  headerRow.eachCell((cell, colNumber) => {
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FFF1F5F9' },
    };
    cell.border = {
      top: { style: 'thin' },
      left: { style: 'thin' },
      bottom: { style: 'medium' },
      right: { style: 'thin' },
    };
    if (colNumber >= 7 && colNumber <= 12) {
      cell.alignment = { horizontal: 'right' };
    }
  });

  // Set column widths
  sheet.columns = [
    { width: 10 }, // Pièce
    { width: 12 }, // Date
    { width: 14 }, // Facture
    { width: 14 }, // Dossier
    { width: 32 }, // Objet
    { width: 26 }, // Client / Fournisseur
    { width: 14 }, // Dépense HT
    { width: 12 }, // Dépense TVA
    { width: 14 }, // Dépense TTC
    { width: 14 }, // Recette HT
    { width: 12 }, // Recette TVA
    { width: 14 }, // Recette TTC
    { width: 26 }, // Justificatif
    { width: 38 }, // Commentaires / Explications
  ];

  let rowIndex = 3;
  for (const entry of entries) {
    const row = sheet.getRow(rowIndex);
    const dateFormatted = entry.date.split('-').reverse().join('/');
    
    row.getCell(1).value = entry.piece_number || '';
    row.getCell(2).value = dateFormatted;
    row.getCell(3).value = entry.invoice_number || '';
    row.getCell(4).value = entry.mission_code || '';
    row.getCell(5).value = entry.object;
    row.getCell(6).value = entry.party;

    if (entry.type === 'depense') {
      row.getCell(7).value = entry.amount_ht;
      row.getCell(8).value = entry.vat_amount;
      row.getCell(9).value = entry.amount_ttc;
      row.getCell(7).numFmt = '#,##0.00 €';
      row.getCell(8).numFmt = '#,##0.00 €';
      row.getCell(9).numFmt = '#,##0.00 €';
    } else {
      row.getCell(10).value = entry.amount_ht;
      row.getCell(11).value = entry.vat_amount;
      row.getCell(12).value = entry.amount_ttc;
      row.getCell(10).numFmt = '#,##0.00 €';
      row.getCell(11).numFmt = '#,##0.00 €';
      row.getCell(12).numFmt = '#,##0.00 €';
    }

    row.getCell(13).value = entry.receipt_original_name || entry.receipt_filename || (entry.type === 'recette' && entry.invoice_number ? `Facture_${entry.invoice_number}.pdf` : '');
    row.getCell(14).value = entry.comment || '';
    rowIndex++;
  }

  // Total summary row
  const totalRow = sheet.getRow(rowIndex + 1);
  totalRow.getCell(6).value = 'TOTAUX DU MOIS';
  totalRow.getCell(6).font = { bold: true };
  totalRow.getCell(6).alignment = { horizontal: 'right' };

  const lastDataRow = Math.max(3, rowIndex - 1);
  if (entries.length > 0) {
    totalRow.getCell(7).value = { formula: `SUM(G3:G${lastDataRow})` };
    totalRow.getCell(8).value = { formula: `SUM(H3:H${lastDataRow})` };
    totalRow.getCell(9).value = { formula: `SUM(I3:I${lastDataRow})` };
    totalRow.getCell(10).value = { formula: `SUM(J3:J${lastDataRow})` };
    totalRow.getCell(11).value = { formula: `SUM(K3:K${lastDataRow})` };
    totalRow.getCell(12).value = { formula: `SUM(L3:L${lastDataRow})` };
  } else {
    [7, 8, 9, 10, 11, 12].forEach((c) => { totalRow.getCell(c).value = 0; });
  }

  [7, 8, 9, 10, 11, 12].forEach(col => {
    const c = totalRow.getCell(col);
    c.font = { bold: true };
    c.numFmt = '#,##0.00 €';
    c.border = { top: { style: 'thin' }, bottom: { style: 'double' } };
  });

  // 2. Factures encaissées Sheet (Suivi des encaissements - comptabilité de trésorerie)
  const facturesSheet = workbook.addWorksheet('Factures encaissées', {
    views: [{ showGridLines: true }],
  });

  facturesSheet.getRow(1).values = [
    'Date facture', 'Facture', 'Dossier', 'Client', 'Montant HT', 'TVA', 'Montant TTC', 'Montant encaissé', 'Statut', 'Mode paiement', 'Date crédit'
  ];
  facturesSheet.getRow(1).font = { bold: true };
  facturesSheet.getRow(1).eachCell((cell) => {
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FFF1F5F9' },
    };
    cell.border = { bottom: { style: 'medium' } };
  });

  facturesSheet.columns = [
    { width: 13 }, { width: 14 }, { width: 14 }, { width: 24 },
    { width: 14 }, { width: 12 }, { width: 14 }, { width: 16 }, { width: 14 }, { width: 16 }, { width: 14 }
  ];

  let fRowIndex = 2;
  for (const inv of invoices) {
    const row = facturesSheet.getRow(fRowIndex);
    row.getCell(1).value = inv.date ? inv.date.split('-').reverse().join('/') : '';
    row.getCell(2).value = inv.invoice_number;
    row.getCell(3).value = inv.mission_code;
    row.getCell(4).value = inv.client_name;
    row.getCell(5).value = inv.total_ht;
    row.getCell(6).value = inv.vat_amount;
    row.getCell(7).value = inv.total_ttc;
    row.getCell(8).value = inv.paid_amount ?? (inv.status === 'regle' ? inv.net_payable : 0);
    row.getCell(9).value = inv.status === 'regle' ? 'Encaissée' : inv.status === 'regle_partiel' ? 'Partielle' : inv.status;
    row.getCell(10).value = inv.payment_method || (inv.status === 'regle' ? 'Virement' : '');
    row.getCell(11).value = inv.payment_date ? inv.payment_date.split('-').reverse().join('/') : '';

    [5, 6, 7, 8].forEach(col => {
      row.getCell(col).numFmt = '#,##0.00 €';
    });
    fRowIndex++;
  }

  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(buffer);
}
