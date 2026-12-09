import fs from 'fs';
import path from 'path';
import { db } from './db.ts';

export const EXTERNAL_INVOICES_109_110_MIGRATION_KEY = 'migration_external_invoices_2026_109_110_v1';
export const EXTERNAL_INVOICE_111_MIGRATION_KEY = 'migration_external_invoice_2026_111_v1';

interface ExternalInvoiceLineSpec {
  id: string;
  description: string;
  quantity: number;
  time_spent: number | null;
  unit_price_ht: number;
  total_ht: number;
  order_index: number;
}

interface ExternalInvoiceSpec {
  id: string;
  invoice_number: string;
  mission_code: string;
  client_name: string;
  client_address: string;
  subject: string;
  case_title: string;
  client_ref: string;
  our_ref: string;
  date: string;
  total_ht: number;
  vat_rate: number;
  vat_amount: number;
  total_ttc: number;
  advance_amount: number;
  net_payable: number;
  status: 'emis';
  lines: ExternalInvoiceLineSpec[];
  pdfSourceRelPath: string;
  pdfDiskFilename: string;
  docId: string;
  docCaption: string;
  missionUpdate: {
    billing_address?: string;
    status?: string;
    current_step?: string;
    next_action?: string;
    operation: {
      targetLabel: string;
      expertise_date: string;
      report_date: string;
    };
  };
}

export const EXTERNAL_INVOICES_2026_109_110: ExternalInvoiceSpec[] = [
  {
    id: 'inv-2026-109',
    invoice_number: '2026-109',
    mission_code: 'VP2017209-1',
    client_name: 'AXA France',
    client_address: '203-205 rue Carnot, 94722 FONTENAY SOUS BOIS CEDEX',
    subject: 'Mission d’expertise depuis le 02/07/2023 – Clôture',
    case_title: 'TWA / MALET - Expertise DESPRES',
    client_ref: '3943926873',
    our_ref: 'VP2017209-1',
    date: '2026-11-26',
    total_ht: 1710,
    vat_rate: 0.2,
    vat_amount: 342,
    total_ttc: 2052,
    advance_amount: 0,
    net_payable: 2052,
    status: 'emis',
    lines: [
      {
        id: 'il-2026-109-1',
        description: 'Étude de documents, gestion du dossier',
        quantity: 1,
        time_spent: 9,
        unit_price_ht: 190,
        total_ht: 1710,
        order_index: 1,
      },
    ],
    pdfSourceRelPath: 'server/assets/Facture_2026-109.pdf',
    pdfDiskFilename: 'Facture_2026-109.pdf',
    docId: 'doc-facture-2026-109',
    docCaption: 'Note d’honoraires n° 2026-109 (Clôture) — 26/11/2026 — 1 710,00 € HT / 2 052,00 € TTC',
    missionUpdate: {
      billing_address: 'AXA France, 203-205 rue Carnot, 94722 FONTENAY SOUS BOIS CEDEX',
      status: 'cloture',
      current_step: 'Mission clôturée — Note d’honoraires finale n° 2026-109 émise le 26/11/2026.',
      next_action: 'Suivi règlement facture n° 2026-109 (2 052,00 € TTC).',
      operation: {
        targetLabel: 'Définitif',
        expertise_date: '',
        report_date: '2026-11-26',
      },
    },
  },
  {
    id: 'inv-2026-110',
    invoice_number: '2026-110',
    mission_code: 'VP2026138',
    client_name: 'Groupe SAVE',
    client_address: '81 quai Colbert, 76600 LE HAVRE',
    subject: "Mission d'expertise depuis le 21/08/2026 – Constatations le 16/10/2026",
    case_title: 'COMBIRAIL – Déraillement G1000 1610 à Bonneuil le 22/11/2025',
    client_ref: '2608001447',
    our_ref: 'VP2026138',
    date: '2026-11-30',
    total_ht: 4719,
    vat_rate: 0.2,
    vat_amount: 943.8,
    total_ttc: 5662.8,
    advance_amount: 0,
    net_payable: 5662.8,
    status: 'emis',
    lines: [
      {
        id: 'il-2026-110-1',
        description: 'Étude de documents, gestion du dossier',
        quantity: 1,
        time_spent: 15.5,
        unit_price_ht: 190,
        total_ht: 2945,
        order_index: 1,
      },
      {
        id: 'il-2026-110-2',
        description: 'Expertise',
        quantity: 1,
        time_spent: 2.5,
        unit_price_ht: 190,
        total_ht: 475,
        order_index: 2,
      },
      {
        id: 'il-2026-110-3',
        description: 'Déplacement Expert',
        quantity: 1,
        time_spent: 3.5,
        unit_price_ht: 135,
        total_ht: 472.5,
        order_index: 3,
      },
      {
        id: 'il-2026-110-4',
        description: 'Frais kilométriques',
        quantity: 70,
        time_spent: 1,
        unit_price_ht: 0.95,
        total_ht: 66.5,
        order_index: 4,
      },
      {
        id: 'il-2026-110-5',
        description: 'Rédaction Expert',
        quantity: 1,
        time_spent: 4,
        unit_price_ht: 190,
        total_ht: 760,
        order_index: 5,
      },
    ],
    pdfSourceRelPath: 'server/assets/Facture_2026-110.pdf',
    pdfDiskFilename: 'Facture_2026-110.pdf',
    docId: 'doc-facture-2026-110',
    docCaption: 'Note d’honoraires n° 2026-110 — 30/11/2026 — 4 719,00 € HT / 5 662,80 € TTC',
    missionUpdate: {
      billing_address: 'Groupe SAVE, 81 quai Colbert, 76600 LE HAVRE',
      current_step: 'Constatations réalisées le 16/10/2026 — Note d’honoraires n° 2026-110 émise le 30/11/2026.',
      operation: {
        targetLabel: '1',
        expertise_date: '2026-10-16',
        report_date: '2026-11-30',
      },
    },
  },
];

export const EXTERNAL_INVOICE_2026_111: ExternalInvoiceSpec = {
  id: 'inv-2026-111',
  invoice_number: '2026-111',
  mission_code: 'VP2026E19',
  client_name: 'HELVETIA',
  client_address: '25 Quai Lamandé\n76600 LE HAVRE',
  subject: "Mission d'expertise depuis le 06/07/2026 - Réunion d'expertise à Pégomas le 19/11/2026",
  case_title: 'EUROPORTE - Incident moteur DE 18 5028-2249 le 13/04/2026',
  client_ref: '202602039356',
  our_ref: 'VP2026E19',
  date: '2026-12-08',
  total_ht: 10301.95,
  vat_rate: 0.2,
  vat_amount: 2060.39,
  total_ttc: 12362.34,
  advance_amount: 0,
  net_payable: 12362.34,
  status: 'emis',
  lines: [
    {
      id: 'il-2026-111-1',
      description: 'Étude de documents, analyse, gestion du dossier',
      quantity: 1,
      time_spent: 23.75,
      unit_price_ht: 190,
      total_ht: 4512.5,
      order_index: 1,
    },
    {
      id: 'il-2026-111-2',
      description: 'Expertise du 19/11/2026',
      quantity: 1,
      time_spent: 5.5,
      unit_price_ht: 190,
      total_ht: 1045,
      order_index: 2,
    },
    {
      id: 'il-2026-111-3',
      description: 'Réunions avec les assurés',
      quantity: 1,
      time_spent: 5,
      unit_price_ht: 190,
      total_ht: 950,
      order_index: 3,
    },
    {
      id: 'il-2026-111-4',
      description: 'Déplacement expert',
      quantity: 1,
      time_spent: 13.5,
      unit_price_ht: 135,
      total_ht: 1822.5,
      order_index: 4,
    },
    {
      id: 'il-2026-111-5',
      description: 'Frais de déplacement (train)',
      quantity: 1,
      time_spent: 1,
      unit_price_ht: 332,
      total_ht: 332,
      order_index: 5,
    },
    {
      id: 'il-2026-111-6',
      description: 'Repas',
      quantity: 1,
      time_spent: 1,
      unit_price_ht: 38.2,
      total_ht: 38.2,
      order_index: 6,
    },
    {
      id: 'il-2026-111-7',
      description: 'Hôtel',
      quantity: 1,
      time_spent: 1,
      unit_price_ht: 81.75,
      total_ht: 81.75,
      order_index: 7,
    },
    {
      id: 'il-2026-111-8',
      description: 'Rédaction Expert',
      quantity: 1,
      time_spent: 8,
      unit_price_ht: 190,
      total_ht: 1520,
      order_index: 8,
    },
  ],
  pdfSourceRelPath: 'server/assets/Facture_2026-111.pdf',
  pdfDiskFilename: 'Facture_2026-111.pdf',
  docId: 'doc-facture-2026-111',
  docCaption: 'Note d’honoraires n° 2026-111 — 08/12/2026 — 10 301,95 € HT / 12 362,34 € TTC',
  missionUpdate: {
    billing_address: '25 Quai Lamandé\n76600 LE HAVRE',
    current_step: "Réunion d'expertise à Pégomas le 19/11/2026 — Note d’honoraires n° 2026-111 émise le 08/12/2026.",
    operation: {
      targetLabel: '3',
      expertise_date: '2026-11-19',
      report_date: '2026-12-08',
    },
  },
};

function getMeta(key: string): string | null {
  const row = db.prepare('SELECT value FROM sync_meta WHERE key = ?').get(key) as { value: string } | undefined;
  return row ? row.value : null;
}

function setMeta(key: string, value: string): void {
  db.prepare('INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, ?)').run(key, value);
}

/**
 * Ensures the bundled original PDF copies of external invoices (2026-109, 2026-110, 2026-111)
 * are present in data/uploads even after a fresh Cloud Run cold start.
 */
export function ensureExternalInvoicePdfFiles(): Map<string, number> {
  const uploadsDir = process.env.UPLOADS_DIR || path.resolve(process.cwd(), 'data/uploads');
  if (!fs.existsSync(uploadsDir)) {
    fs.mkdirSync(uploadsDir, { recursive: true });
  }
  const sizes = new Map<string, number>();
  for (const spec of [...EXTERNAL_INVOICES_2026_109_110, EXTERNAL_INVOICE_2026_111]) {
    const srcPath = path.resolve(process.cwd(), spec.pdfSourceRelPath);
    const destPath = path.join(uploadsDir, spec.pdfDiskFilename);
    try {
      if (!fs.existsSync(destPath) && fs.existsSync(srcPath)) {
        fs.copyFileSync(srcPath, destPath);
      }
      if (fs.existsSync(destPath)) {
        sizes.set(spec.pdfDiskFilename, fs.statSync(destPath).size);
      }
    } catch (err) {
      console.warn(`[ExternalInvoices] Could not ensure PDF ${spec.pdfDiskFilename}:`, err);
    }
  }
  return sizes;
}

/**
 * One-time, idempotent integration of external invoices 2026-109 (VP2017209-1)
 * and 2026-110 (VP2026138), updating invoices, invoice_lines, missions
 * (billing_address, expertise_operations, clôture status for VP2017209-1),
 * documents (original PDFs), and any pre-invoice unbilled activities/expenses.
 */
export function ensureExternalInvoices2026109And110(options?: {
  markMutation?: boolean;
}): {
  applied: boolean;
  insertedInvoices: number;
} {
  const pdfSizes = ensureExternalInvoicePdfFiles();

  if (getMeta(EXTERNAL_INVOICES_109_110_MIGRATION_KEY) === '1') {
    return { applied: false, insertedInvoices: 0 };
  }

  const missionsCount = (db.prepare('SELECT COUNT(*) as c FROM missions').get() as { c: number }).c;
  if (missionsCount === 0) {
    return { applied: false, insertedInvoices: 0 };
  }

  let insertedInvoices = 0;

  const tx = db.transaction(() => {
    for (const spec of EXTERNAL_INVOICES_2026_109_110) {
      const mission = db
        .prepare('SELECT * FROM missions WHERE UPPER(code) = UPPER(?)')
        .get(spec.mission_code) as any;
      if (!mission) {
        console.warn(`[ExternalInvoices] Mission ${spec.mission_code} not found, skipping ${spec.invoice_number}`);
        continue;
      }

      // 1. Upsert invoice (never duplicate if already created with same invoice_number)
      const existingInv = db
        .prepare('SELECT id FROM invoices WHERE invoice_number = ? OR id = ?')
        .get(spec.invoice_number, spec.id) as { id: string } | undefined;

      const invoiceId = existingInv?.id || spec.id;

      if (!existingInv) {
        db.prepare(`
          INSERT INTO invoices (
            id, invoice_number, mission_id, mission_code, client_name, client_address,
            subject, case_title, client_ref, our_ref, date, total_ht, vat_rate, vat_amount,
            total_ttc, advance_amount, net_payable, status, payment_date, payment_method,
            paid_amount, split_details
          ) VALUES (
            ?, ?, ?, ?, ?, ?,
            ?, ?, ?, ?, ?, ?, ?, ?,
            ?, ?, ?, ?, NULL, NULL,
            0, NULL
          )
        `).run(
          invoiceId,
          spec.invoice_number,
          mission.id,
          mission.code,
          spec.client_name,
          spec.client_address,
          spec.subject,
          spec.case_title,
          spec.client_ref,
          spec.our_ref,
          spec.date,
          spec.total_ht,
          spec.vat_rate,
          spec.vat_amount,
          spec.total_ttc,
          spec.advance_amount,
          spec.net_payable,
          spec.status
        );
        insertedInvoices += 1;

        // 2. Insert exact invoice lines from the PDF
        const insertLine = db.prepare(`
          INSERT OR REPLACE INTO invoice_lines (
            id, invoice_id, activity_id, expense_id, description, quantity, time_spent,
            unit_price_ht, total_ht, order_index
          ) VALUES (?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?)
        `);
        for (const ln of spec.lines) {
          insertLine.run(
            ln.id,
            invoiceId,
            ln.description,
            ln.quantity,
            ln.time_spent,
            ln.unit_price_ht,
            ln.total_ht,
            ln.order_index
          );
        }
      }

      // 3. Mark any pre-existing unbilled activities & expenses on this mission up to the invoice date as billed
      db.prepare(`
        UPDATE activities
        SET status = 'facture', invoice_id = ?
        WHERE mission_id = ? AND status = 'a_facturer' AND invoice_id IS NULL AND date <= ?
      `).run(invoiceId, mission.id, spec.date);

      db.prepare(`
        UPDATE expenses
        SET status = 'facture', invoice_id = ?
        WHERE mission_id = ? AND status = 'a_facturer' AND invoice_id IS NULL AND date <= ?
      `).run(invoiceId, mission.id, spec.date);

      // 4. Sync mission synthesis table (expertise_operations) + billing address + step/status
      let ops: any[] = [];
      try {
        ops = JSON.parse(mission.expertise_operations || '[]');
        if (!Array.isArray(ops)) ops = [];
      } catch {
        ops = [];
      }

      const existingOpIdx = ops.findIndex((o: any) => o && o.invoice_number === spec.invoice_number);
      if (existingOpIdx >= 0) {
        ops[existingOpIdx] = {
          ...ops[existingOpIdx],
          expertise_date: ops[existingOpIdx].expertise_date || spec.missionUpdate.operation.expertise_date,
          report_date: ops[existingOpIdx].report_date || spec.missionUpdate.operation.report_date,
          invoice_number: spec.invoice_number,
          invoice_amount_ht: spec.total_ttc,
          invoice_date: spec.date,
        };
      } else if (spec.missionUpdate.operation.targetLabel === 'Définitif') {
        const defIdx = ops.findIndex((o: any) => o && o.label === 'Définitif');
        if (defIdx >= 0 && !ops[defIdx].invoice_number) {
          ops[defIdx] = {
            ...ops[defIdx],
            expertise_date: ops[defIdx].expertise_date || spec.missionUpdate.operation.expertise_date,
            report_date: spec.missionUpdate.operation.report_date,
            invoice_number: spec.invoice_number,
            invoice_amount_ht: spec.total_ttc,
            invoice_date: spec.date,
          };
        } else {
          ops.push({
            id: 'op-definitif',
            label: 'Définitif',
            expertise_date: spec.missionUpdate.operation.expertise_date,
            report_date: spec.missionUpdate.operation.report_date,
            quantum: mission.stake_amount ?? null,
            invoice_number: spec.invoice_number,
            invoice_amount_ht: spec.total_ttc,
            invoice_date: spec.date,
          });
        }
      } else {
        const emptySlotIdx = ops.findIndex((o: any) => o && !o.invoice_number && o.label !== 'Définitif');
        if (emptySlotIdx >= 0) {
          ops[emptySlotIdx] = {
            ...ops[emptySlotIdx],
            expertise_date: ops[emptySlotIdx].expertise_date || spec.missionUpdate.operation.expertise_date,
            report_date: ops[emptySlotIdx].report_date || spec.missionUpdate.operation.report_date,
            invoice_number: spec.invoice_number,
            invoice_amount_ht: spec.total_ttc,
            invoice_date: spec.date,
          };
        } else {
          ops.push({
            id: `op-${spec.invoice_number}`,
            label: spec.missionUpdate.operation.targetLabel,
            expertise_date: spec.missionUpdate.operation.expertise_date,
            report_date: spec.missionUpdate.operation.report_date,
            quantum: mission.stake_amount ?? null,
            invoice_number: spec.invoice_number,
            invoice_amount_ht: spec.total_ttc,
            invoice_date: spec.date,
          });
        }
      }

      const nextBillingAddress =
        mission.billing_address && String(mission.billing_address).trim()
          ? mission.billing_address
          : spec.missionUpdate.billing_address || '';

      const nextStatus = spec.missionUpdate.status || mission.status;
      const isGenericStep =
        !mission.current_step ||
        mission.current_step === "Opérations d'expertise en cours.";
      const nextStep =
        spec.missionUpdate.current_step && (isGenericStep || spec.missionUpdate.status === 'cloture')
          ? spec.missionUpdate.current_step
          : mission.current_step;
      const nextAction =
        spec.missionUpdate.next_action && spec.missionUpdate.status === 'cloture'
          ? spec.missionUpdate.next_action
          : mission.next_action;

      db.prepare(`
        UPDATE missions
        SET billing_address = ?,
            expertise_operations = ?,
            status = ?,
            current_step = ?,
            next_action = ?,
            updated_at = datetime('now')
        WHERE id = ?
      `).run(
        nextBillingAddress,
        JSON.stringify(ops),
        nextStatus,
        nextStep,
        nextAction,
        mission.id
      );

      // 5. Attach original PDF to mission documents (if not already attached)
      const existingDoc = db
        .prepare('SELECT id FROM documents WHERE id = ? OR (mission_id = ? AND original_name = ?)')
        .get(spec.docId, mission.id, spec.pdfDiskFilename);
      if (!existingDoc) {
        const fileSize = pdfSizes.get(spec.pdfDiskFilename) || 0;
        db.prepare(`
          INSERT INTO documents (
            id, mission_id, mission_code, piece_number, section, sub_section,
            filename, original_name, mime_type, file_size, category, caption,
            is_selected_for_report, source_origin
          ) VALUES (?, ?, ?, NULL, 'rapports', '', ?, ?, 'application/pdf', ?, 'facture_emise', ?, 0, 'facture_externe')
        `).run(
          spec.docId,
          mission.id,
          mission.code,
          spec.pdfDiskFilename,
          spec.pdfDiskFilename,
          fileSize,
          spec.docCaption
        );
      }
    }

    setMeta(EXTERNAL_INVOICES_109_110_MIGRATION_KEY, '1');
    if (options?.markMutation) {
      const prevCounter = Number(getMeta('mutation_counter') || '0');
      setMeta('mutation_counter', String(prevCounter + 1));
      setMeta('last_local_mutation_at', new Date().toISOString());
    }
  });

  tx();
  console.log(
    `[ExternalInvoices] Integrated external invoices 2026-109 & 2026-110 (inserted ${insertedInvoices} new invoice(s)).`
  );

  return { applied: true, insertedInvoices };
}

/**
 * One-time, idempotent integration of the final sent invoice 2026-111 (VP2026E19 — HELVETIA / EUROPORTE).
 * Promotes the existing draft (if present, e.g. inv-eddb526f) to 'emis' with the exact final AFFAIRE / OBJET
 * and address from Facture_2026-111.pdf, marks all linked activities & expenses as 'facture', creates the
 * December 2026 accounting entry, syncs the mission synthesis table (slot 3), and attaches the final PDF.
 */
export function ensureExternalInvoice2026111(options?: {
  markMutation?: boolean;
}): {
  applied: boolean;
  insertedInvoices: number;
} {
  const pdfSizes = ensureExternalInvoicePdfFiles();

  if (getMeta(EXTERNAL_INVOICE_111_MIGRATION_KEY) === '1') {
    return { applied: false, insertedInvoices: 0 };
  }

  const missionsCount = (db.prepare('SELECT COUNT(*) as c FROM missions').get() as { c: number }).c;
  if (missionsCount === 0) {
    return { applied: false, insertedInvoices: 0 };
  }

  const spec = EXTERNAL_INVOICE_2026_111;
  const mission = db
    .prepare('SELECT * FROM missions WHERE UPPER(code) = UPPER(?)')
    .get(spec.mission_code) as any;
  if (!mission) {
    console.warn(`[ExternalInvoices] Mission ${spec.mission_code} not found, skipping ${spec.invoice_number}`);
    return { applied: false, insertedInvoices: 0 };
  }

  let insertedInvoices = 0;

  const tx = db.transaction(() => {
    // 1. Find existing 2026-111 invoice (draft inv-eddb526f or existing record) and promote/update it cleanly
    const existingInv = db
      .prepare('SELECT * FROM invoices WHERE invoice_number = ? OR id = ?')
      .get(spec.invoice_number, spec.id) as any;

    const invoiceId = existingInv?.id || spec.id;

    if (existingInv) {
      const nextStatus =
        existingInv.status === 'regle' || existingInv.status === 'regle_partiel'
          ? existingInv.status
          : 'emis';

      db.prepare(`
        UPDATE invoices SET
          client_name = ?,
          client_address = ?,
          subject = ?,
          case_title = ?,
          client_ref = ?,
          our_ref = ?,
          date = ?,
          total_ht = ?,
          vat_rate = ?,
          vat_amount = ?,
          total_ttc = ?,
          advance_amount = ?,
          net_payable = ?,
          status = ?,
          updated_at = datetime('now')
        WHERE id = ?
      `).run(
        spec.client_name,
        spec.client_address,
        spec.subject,
        spec.case_title,
        spec.client_ref,
        spec.our_ref,
        spec.date,
        spec.total_ht,
        spec.vat_rate,
        spec.vat_amount,
        spec.total_ttc,
        spec.advance_amount,
        spec.net_payable,
        nextStatus,
        invoiceId
      );

      // Ensure all 8 exact lines exist if missing
      const existingLineCount = (
        db.prepare('SELECT COUNT(*) as c FROM invoice_lines WHERE invoice_id = ?').get(invoiceId) as { c: number }
      ).c;
      if (existingLineCount === 0) {
        const insertLine = db.prepare(`
          INSERT OR REPLACE INTO invoice_lines (
            id, invoice_id, activity_id, expense_id, description, quantity, time_spent,
            unit_price_ht, total_ht, order_index
          ) VALUES (?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?)
        `);
        for (const ln of spec.lines) {
          insertLine.run(
            ln.id,
            invoiceId,
            ln.description,
            ln.quantity,
            ln.time_spent,
            ln.unit_price_ht,
            ln.total_ht,
            ln.order_index
          );
        }
      }
    } else {
      db.prepare(`
        INSERT INTO invoices (
          id, invoice_number, mission_id, mission_code, client_name, client_address,
          subject, case_title, client_ref, our_ref, date, total_ht, vat_rate, vat_amount,
          total_ttc, advance_amount, net_payable, status, payment_date, payment_method,
          paid_amount, split_details
        ) VALUES (
          ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?, NULL, NULL,
          0, NULL
        )
      `).run(
        invoiceId,
        spec.invoice_number,
        mission.id,
        mission.code,
        spec.client_name,
        spec.client_address,
        spec.subject,
        spec.case_title,
        spec.client_ref,
        spec.our_ref,
        spec.date,
        spec.total_ht,
        spec.vat_rate,
        spec.vat_amount,
        spec.total_ttc,
        spec.advance_amount,
        spec.net_payable,
        spec.status
      );
      insertedInvoices = 1;

      const insertLine = db.prepare(`
        INSERT OR REPLACE INTO invoice_lines (
          id, invoice_id, activity_id, expense_id, description, quantity, time_spent,
          unit_price_ht, total_ht, order_index
        ) VALUES (?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?)
      `);
      for (const ln of spec.lines) {
        insertLine.run(
          ln.id,
          invoiceId,
          ln.description,
          ln.quantity,
          ln.time_spent,
          ln.unit_price_ht,
          ln.total_ht,
          ln.order_index
        );
      }
    }

    // 2. Move all reserved activities & expenses linked to this invoice (and any pre-invoice unbilled items on VP2026E19) to 'facture'
    db.prepare(`
      UPDATE activities
      SET status = 'facture', invoice_id = ?
      WHERE invoice_id = ?
         OR (mission_id = ? AND status IN ('a_facturer', 'reserve') AND date <= ?)
    `).run(invoiceId, invoiceId, mission.id, spec.date);

    db.prepare(`
      UPDATE expenses
      SET status = 'facture', invoice_id = ?
      WHERE invoice_id = ?
         OR (mission_id = ? AND status IN ('a_facturer', 'reserve') AND date <= ?)
    `).run(invoiceId, invoiceId, mission.id, spec.date);

    // 3. Upsert December 2026 accounting entry (exact same schema as POST /invoices/:id/emit)
    const month = spec.date.slice(0, 7);
    db.prepare(`
      INSERT OR REPLACE INTO accounting_entries (
        id, month, type, piece_number, date, invoice_number, mission_code, object, party,
        amount_ht, vat_amount, amount_ttc, comment
      ) VALUES (?, ?, 'recette', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      `acc-${spec.invoice_number}`,
      month,
      `R-${spec.invoice_number.split('-')[1] || spec.invoice_number}`,
      spec.date,
      spec.invoice_number,
      mission.code,
      `Note d'honoraires n° ${spec.invoice_number}`,
      spec.client_name,
      spec.total_ht,
      spec.vat_amount,
      spec.total_ttc,
      spec.subject
    );

    // 4. Sync mission synthesis table (slot 3), clean multi-line billing_address, and current_step
    let ops: any[] = [];
    try {
      ops = JSON.parse(mission.expertise_operations || '[]');
      if (!Array.isArray(ops)) ops = [];
    } catch {
      ops = [];
    }

    const existingOpIdx = ops.findIndex((o: any) => o && o.invoice_number === spec.invoice_number);
    if (existingOpIdx >= 0) {
      ops[existingOpIdx] = {
        ...ops[existingOpIdx],
        expertise_date: ops[existingOpIdx].expertise_date || spec.missionUpdate.operation.expertise_date,
        report_date: ops[existingOpIdx].report_date || spec.missionUpdate.operation.report_date,
        invoice_number: spec.invoice_number,
        invoice_amount_ht: spec.total_ttc,
        invoice_date: spec.date,
      };
    } else {
      const emptySlotIdx = ops.findIndex((o: any) => o && !o.invoice_number && o.label !== 'Définitif');
      if (emptySlotIdx >= 0) {
        ops[emptySlotIdx] = {
          ...ops[emptySlotIdx],
          expertise_date: ops[emptySlotIdx].expertise_date || spec.missionUpdate.operation.expertise_date,
          report_date: ops[emptySlotIdx].report_date || spec.missionUpdate.operation.report_date,
          invoice_number: spec.invoice_number,
          invoice_amount_ht: spec.total_ttc,
          invoice_date: spec.date,
        };
      } else {
        ops.push({
          id: `op-${spec.invoice_number}`,
          label: spec.missionUpdate.operation.targetLabel,
          expertise_date: spec.missionUpdate.operation.expertise_date,
          report_date: spec.missionUpdate.operation.report_date,
          quantum: mission.stake_amount ?? null,
          invoice_number: spec.invoice_number,
          invoice_amount_ht: spec.total_ttc,
          invoice_date: spec.date,
        });
      }
    }

    const isGenericStep =
      !mission.current_step ||
      mission.current_step === "Opérations d'expertise en cours.";
    const nextStep =
      spec.missionUpdate.current_step && isGenericStep
        ? spec.missionUpdate.current_step
        : mission.current_step;

    db.prepare(`
      UPDATE missions
      SET billing_address = ?,
          expertise_operations = ?,
          current_step = ?,
          updated_at = datetime('now')
      WHERE id = ?
    `).run(
      spec.missionUpdate.billing_address || mission.billing_address || '',
      JSON.stringify(ops),
      nextStep,
      mission.id
    );

    // 5. Attach final sent PDF to mission documents (without duplicating)
    const existingDoc = db
      .prepare('SELECT id FROM documents WHERE id = ? OR (mission_id = ? AND original_name = ?)')
      .get(spec.docId, mission.id, spec.pdfDiskFilename);
    if (!existingDoc) {
      const fileSize = pdfSizes.get(spec.pdfDiskFilename) || 0;
      db.prepare(`
        INSERT INTO documents (
          id, mission_id, mission_code, piece_number, section, sub_section,
          filename, original_name, mime_type, file_size, category, caption,
          is_selected_for_report, source_origin
        ) VALUES (?, ?, ?, NULL, 'rapports', '', ?, ?, 'application/pdf', ?, 'facture_emise', ?, 0, 'facture_externe')
      `).run(
        spec.docId,
        mission.id,
        mission.code,
        spec.pdfDiskFilename,
        spec.pdfDiskFilename,
        fileSize,
        spec.docCaption
      );
    }

    setMeta(EXTERNAL_INVOICE_111_MIGRATION_KEY, '1');
    if (options?.markMutation) {
      const prevCounter = Number(getMeta('mutation_counter') || '0');
      setMeta('mutation_counter', String(prevCounter + 1));
      setMeta('last_local_mutation_at', new Date().toISOString());
    }
  });

  tx();
  console.log(`[ExternalInvoices] Integrated final sent invoice 2026-111 (VP2026E19).`);
  return { applied: true, insertedInvoices };
}

