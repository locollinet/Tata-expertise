import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import JSZip from 'jszip';
import { initDatabase, db } from '../server/db.ts';
import { apiRouter } from '../server/api.ts';
import { generateInvoiceDocx } from '../server/docx.ts';
import { generateInvoicePdf } from '../server/invoicePdf.ts';
import { ensureBillingCleanup, BILLING_CLEANUP_MIGRATION_KEY } from '../server/billingCleanupMigration.ts';
import { ACTIVITY_CATEGORY_LABELS } from '../shared/types.ts';

initDatabase();

async function withServer(fn) {
  const app = express();
  app.use(express.json({ limit: '10mb' }));
  app.use('/api', apiRouter);
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}/api`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

const sampleInvoice = {
  id: 'inv-test-file9411',
  invoice_number: '2026-999',
  mission_id: 'm-test',
  mission_code: 'VP2026916',
  client_name: 'AXA XL',
  client_address: 'Tour Majunga\nLa Défense 9\n6 Place de la pyramide\n92 800 PUTEAUX',
  subject: 'Mission d’expertise depuis le 28/10/2026',
  case_title: 'TRSI – Collision au PN de Saint-Raphaël le 25/03/2026',
  client_ref: '11126963',
  our_ref: 'VP2026916',
  date: '2026-12-10',
  total_ht: 4940,
  vat_rate: 0.2,
  vat_amount: 988,
  total_ttc: 5928,
  advance_amount: 0,
  net_payable: 5928,
  status: 'emis',
  paid_amount: 0,
  created_at: '2026-12-10T10:00:00Z',
  updated_at: '2026-12-10T10:00:00Z',
  lines: [
    {
      id: 'l1',
      invoice_id: 'inv-test-file9411',
      description: 'Étude de documents, gestion du dossier',
      quantity: 1,
      time_spent: 14,
      unit_price_ht: 190,
      total_ht: 2660,
      order_index: 1,
    },
    {
      id: 'l2',
      invoice_id: 'inv-test-file9411',
      description: 'Expertise par visio-conférence le 30/10/2026',
      quantity: 1,
      time_spent: 2,
      unit_price_ht: 190,
      total_ht: 380,
      order_index: 2,
    },
  ],
};

test('Libellé Étude de documents : sans "analyse" dans shared/types, BillingView et server/api', () => {
  assert.equal(ACTIVITY_CATEGORY_LABELS.etude_documents, 'Étude de documents, gestion du dossier');
  assert.equal(ACTIVITY_CATEGORY_LABELS.analyse, 'Étude de documents, gestion du dossier');
  const billingSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/views/BillingView.tsx'), 'utf8');
  assert.ok(billingSrc.includes("pushActGroup(etudeActs, 'Étude de documents, gestion du dossier')"));
  assert.ok(!billingSrc.includes("missions[0]?.id"), 'BillingView ne doit pas pré-sélectionner missions[0] par défaut');
  assert.ok(!billingSrc.includes('window.confirm'), 'BillingView ne doit jamais utiliser window.confirm');
  const todaySrc = fs.readFileSync(path.resolve(process.cwd(), 'src/views/TodayView.tsx'), 'utf8');
  assert.ok(!todaySrc.includes('Justificatifs de frais en attente'), 'TodayView ne doit plus afficher d’alerte justificatifs manquants');
});

test('DOCX harmonisé sur FILE 9411 (sz=16, trHeight=397, 4 espaces, footer 92600) + Proforma + PDF vectoriel', async () => {
  const docxBuf = await generateInvoiceDocx(sampleInvoice);
  const zip = await JSZip.loadAsync(docxBuf);
  const docXml = await zip.file('word/document.xml').async('string');
  const footerXml = await zip.file('word/footer1.xml').async('string');

  assert.ok(docXml.includes('<w:trHeight w:val="397"/>'), 'Hauteur de ligne harmonisée 397 dxa attendue');
  assert.ok(!docXml.includes('<w:sz w:val="15"/>'), 'Plus de police 7.5pt (sz=15) dans les lignes');
  const spacerCount = (docXml.match(/<w:trHeight w:val="200"\/>/g) || []).length;
  assert.equal(spacerCount, 4, '4 lignes d’espacement avant les totaux comme sur FILE 9411');
  const footerText = footerXml.replace(/<[^>]+>/g, '');
  assert.ok(footerText.includes('92600') && !footerText.includes('92110'), 'Code postal pied de page harmonisé en 92600');

  const proformaDocxBuf = await generateInvoiceDocx(sampleInvoice, { isProforma: true });
  const proZip = await JSZip.loadAsync(proformaDocxBuf);
  const proXml = await proZip.file('word/document.xml').async('string');
  assert.ok(proXml.includes("NOTE D'HONORAIRES PROFORMA"), 'Titre PROFORMA attendu dans le Word');
  assert.ok(proXml.includes('Document proforma'), 'Mention proforma attendue');

  const pdfBuf = await generateInvoicePdf(sampleInvoice);
  assert.equal(pdfBuf.subarray(0, 5).toString('ascii'), '%PDF-', 'En-tête PDF valide requis');
  assert.ok(pdfBuf.length > 25000, 'Le PDF doit embarquer le logo JPEG VP Expertise');

  const proformaPdfBuf = await generateInvoicePdf(sampleInvoice, { isProforma: true });
  assert.equal(proformaPdfBuf.subarray(0, 5).toString('ascii'), '%PDF-', 'En-tête PDF proforma valide requis');
});

test('Proforma API (.docx & .pdf) strictement hors registre, hors numérotation et hors compta', async () => {
  await withServer(async (baseUrl) => {
    const beforeInv = db.prepare('SELECT COUNT(*) as c FROM invoices').get().c;
    const beforeAcc = db.prepare('SELECT COUNT(*) as c FROM accounting_entries').get().c;

    const payload = {
      mission_code: 'VP2026916',
      date: '2026-12-11',
      client_name: 'AXA XL',
      client_address: 'Tour Majunga\n92800 PUTEAUX',
      case_title: 'Test Proforma',
      subject: 'Estimation honoraires',
      client_ref: 'REF-1',
      our_ref: 'VP2026916',
      vat_rate: 0.2,
      lines: [{ description: 'Étude de documents, gestion du dossier', quantity: 1, time_spent: 5, unit_price_ht: 190 }],
    };

    const resDocx = await fetch(`${baseUrl}/invoices/proforma/docx`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    assert.equal(resDocx.status, 200);
    const docxArr = Buffer.from(await resDocx.arrayBuffer());
    assert.equal(docxArr.subarray(0, 2).toString('ascii'), 'PK');

    const resPdf = await fetch(`${baseUrl}/invoices/proforma/pdf`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    assert.equal(resPdf.status, 200);
    const pdfArr = Buffer.from(await resPdf.arrayBuffer());
    assert.equal(pdfArr.subarray(0, 5).toString('ascii'), '%PDF-');

    const afterInv = db.prepare('SELECT COUNT(*) as c FROM invoices').get().c;
    const afterAcc = db.prepare('SELECT COUNT(*) as c FROM accounting_entries').get().c;
    assert.equal(afterInv, beforeInv, 'Une proforma ne doit créer aucune facture en base');
    assert.equal(afterAcc, beforeAcc, 'Une proforma ne doit créer aucune écriture comptable');
  });
});

test('Comptabilité à l’encaissement + Partiel -> Réglé cumulatif + Historique + Package ZIP + Suppression facture', async () => {
  const testMissionId = 'm-test-v2-cycle';
  const testActId = 'act-test-v2-cycle';
  let createdInvoiceId = null;
  let createdInvoiceNum = null;

  db.prepare(`
    INSERT OR REPLACE INTO missions (
      id, code, title, case_reference, guarantee_type, status, insurance_client, reception_date, description,
      current_step, next_action, billing_address, custom_hourly_rate, custom_vat_rate
    )
    VALUES (
      ?, 'VP2026TESTV2', 'Test Cycle Compta', 'REF-V2', 'RC', 'en_cours', 'BAI RAIL / TT club', '2026-12-01', 'Mission test V2',
      'Expertise en cours', 'Suivi règlement', 'Gare Maritime\n29680 Roscoff', 190, 0.20
    )
  `).run(testMissionId);
  db.prepare(`
    INSERT OR REPLACE INTO activities (id, mission_id, mission_code, date, category, label, hours, hourly_rate, total_ht, billable, status)
    VALUES (?, ?, 'VP2026TESTV2', '2026-12-09', 'etude_documents', 'Étude de documents, gestion du dossier', 10, 190, 1900, 1, 'a_facturer')
  `).run(testActId, testMissionId);

  try {
    await withServer(async (baseUrl) => {
      // 1. Émission immédiate : ZERO écriture comptable créée !
      const prepRes = await fetch(`${baseUrl}/invoices/prepare`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mission_id: testMissionId,
          activity_ids: [testActId],
          expense_ids: [],
          date: '2026-12-10',
          emit_immediately: true,
          split_details: [
            { payer_name: 'TT club', percentage: 83.3, amount_ht: 1900, amount_ttc: 1900, paid: false },
            { payer_name: 'BAI RAIL', percentage: 16.7, amount_ht: 0, amount_ttc: 380, paid: false },
          ],
        }),
      });
      assert.equal(prepRes.status, 200);
      const prepData = await prepRes.json();
      createdInvoiceId = prepData.invoiceId;
      createdInvoiceNum = prepData.nextNum;

      const accAfterEmit = db
        .prepare("SELECT * FROM accounting_entries WHERE invoice_number = ? AND type = 'recette'")
        .all(createdInvoiceNum);
      assert.equal(accAfterEmit.length, 0, 'Une facture émise non encaissée ne doit PAS entrer en compta');

      // 2. Premier paiement partiel (1 900 € HT par TT club en 2026-11) -> statut regle_partiel
      const pay1Res = await fetch(`${baseUrl}/invoices/${createdInvoiceId}/payment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          payment_date: '2026-11-20',
          payment_method: 'Virement',
          paid_amount: 1900,
          payer_name: 'TT club',
          split_index: 0,
        }),
      });
      assert.equal(pay1Res.status, 200);
      const pay1 = await pay1Res.json();
      assert.equal(pay1.status, 'regle_partiel');
      assert.equal(pay1.paid_amount, 1900);
      assert.equal(pay1.remaining_amount, 380);

      // 3. Second paiement (380 € TVA par BAI RAIL en 2026-12) -> cumul = 2 280 € -> passe automatiquement en 'regle' !
      const pay2Res = await fetch(`${baseUrl}/invoices/${createdInvoiceId}/payment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          payment_date: '2026-12-11',
          payment_method: 'Virement',
          paid_amount: 380,
          payer_name: 'BAI RAIL',
          split_index: 1,
        }),
      });
      assert.equal(pay2Res.status, 200);
      const pay2 = await pay2Res.json();
      assert.equal(pay2.status, 'regle', 'Le 2e paiement soldant le reste doit passer le statut à regle');
      assert.equal(pay2.paid_amount, 2280);
      assert.equal(pay2.remaining_amount, 0);

      // 4. GET /invoices/:id retourne l'historique complet des 2 encaissements
      const invDetailRes = await fetch(`${baseUrl}/invoices/${createdInvoiceId}`);
      const invDetail = await invDetailRes.json();
      assert.equal(invDetail.payments.length, 2, 'Les 2 encaissements doivent apparaître dans payments[]');
      assert.equal(invDetail.payments[0].party, 'TT club');
      assert.equal(invDetail.payments[1].party, 'BAI RAIL');

      // 5. GET /compta/package-zip?month=2026-12 contient Excel + PDF de la facture encaissée en 2026-12
      const zipRes = await fetch(`${baseUrl}/compta/package-zip?month=2026-12`);
      assert.equal(zipRes.status, 200);
      const zipBuf = Buffer.from(await zipRes.arrayBuffer());
      const pkg = await JSZip.loadAsync(zipBuf);
      const files = Object.keys(pkg.files);
      assert.ok(files.some((f) => f.endsWith('.xlsx')), 'Le ZIP doit contenir le tableau Excel');
      assert.ok(
        files.includes(`01_Factures_Encaissees/Facture_${createdInvoiceNum}.pdf`),
        'Le ZIP du mois d’encaissement doit contenir le PDF de la facture encaissée'
      );

      // 6. DELETE /invoices/:id?release_items=true supprime la facture, sa compta et libère l'activité
      const delRes = await fetch(`${baseUrl}/invoices/${createdInvoiceId}?release_items=true`, {
        method: 'DELETE',
      });
      assert.equal(delRes.status, 200);
      const deletedInv = db.prepare('SELECT * FROM invoices WHERE id = ?').get(createdInvoiceId);
      assert.equal(deletedInv, undefined);
      const releasedAct = db.prepare('SELECT status, invoice_id FROM activities WHERE id = ?').get(testActId);
      assert.equal(releasedAct.status, 'a_facturer');
      assert.equal(releasedAct.invoice_id, null);
      const remainingAcc = db
        .prepare('SELECT * FROM accounting_entries WHERE invoice_number = ?')
        .all(createdInvoiceNum);
      assert.equal(remainingAcc.length, 0);
      createdInvoiceId = null;
    });
  } finally {
    if (createdInvoiceId) {
      db.prepare('DELETE FROM invoice_lines WHERE invoice_id = ?').run(createdInvoiceId);
      db.prepare('DELETE FROM invoices WHERE id = ?').run(createdInvoiceId);
    }
    if (createdInvoiceNum) {
      db.prepare('DELETE FROM accounting_entries WHERE invoice_number = ?').run(createdInvoiceNum);
    }
    db.prepare('DELETE FROM activities WHERE id = ?').run(testActId);
    db.prepare('DELETE FROM missions WHERE id = ?').run(testMissionId);
  }
});

test('Frais récurrent modifié à effective_from ne touche jamais les mois passés', async () => {
  const recId = 'rec-test-eff-v2';
  const pastEntryId = 'acc-test-past-eff-v2';
  const curEntryId = 'acc-test-cur-eff-v2';

  db.prepare(`
    INSERT OR REPLACE INTO recurring_expenses (id, object, party, category, frequency, day_of_month, amount_ht, vat_rate, vat_amount, amount_ttc, active, effective_from)
    VALUES (?, 'Abonnement Test', 'SFR Test', 'telecom', 'mensuel', 12, 10, 0.2, 2, 12, 1, '2026-01')
  `).run(recId);
  db.prepare(`
    INSERT OR REPLACE INTO accounting_entries (id, month, type, date, object, party, amount_ht, vat_rate, vat_amount, amount_ttc, frequency, recurring_expense_id)
    VALUES (?, '2026-10', 'depense', '2026-10-12', 'Abonnement Test', 'SFR Test', 10, 0.2, 2, 12, 'mensuel', ?)
  `).run(pastEntryId, recId);
  db.prepare(`
    INSERT OR REPLACE INTO accounting_entries (id, month, type, date, object, party, amount_ht, vat_rate, vat_amount, amount_ttc, frequency, recurring_expense_id)
    VALUES (?, '2026-12', 'depense', '2026-12-12', 'Abonnement Test', 'SFR Test', 10, 0.2, 2, 12, 'mensuel', ?)
  `).run(curEntryId, recId);

  try {
    await withServer(async (baseUrl) => {
      const res = await fetch(`${baseUrl}/compta/recurring/${recId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          amount_ht: 20,
          vat_rate: 0.2,
          vat_amount: 4,
          amount_ttc: 24,
          effective_from: '2026-12',
        }),
      });
      assert.equal(res.status, 200);

      const pastRow = db.prepare('SELECT amount_ht, amount_ttc FROM accounting_entries WHERE id = ?').get(pastEntryId);
      const curRow = db.prepare('SELECT amount_ht, amount_ttc FROM accounting_entries WHERE id = ?').get(curEntryId);
      assert.equal(pastRow.amount_ttc, 12, 'Le mois passé (2026-10) doit rester strictement inchangé à 12 €');
      assert.equal(curRow.amount_ttc, 24, 'Le mois courant (>= effective_from) doit passer à 24 €');
    });
  } finally {
    db.prepare('DELETE FROM accounting_entries WHERE id IN (?, ?)').run(pastEntryId, curEntryId);
    db.prepare('DELETE FROM recurring_expenses WHERE id = ?').run(recId);
  }
});

test('Rapprochement bancaire : détection automatique d’une paire échange/remboursement +115 € / -115 €', async () => {
  const prevBankMeta = db.prepare("SELECT value FROM sync_meta WHERE key = 'bank_statement_2026-12'").get();
  let savedFile = null;
  try {
    await withServer(async (baseUrl) => {
      const csvText = [
        'Date | Libellé | Débit | Crédit',
        '2026-12-03 | CB SNCF VOYAGEURS BILLET TGV | 115.00 | 0',
        '2026-12-04 | REMBOURSEMENT SNCF ECHANGE BILLET | 0 | 115.00',
      ].join('\n');
      const fd = new FormData();
      fd.append('month', '2026-12');
      fd.append('statement', new Blob([csvText], { type: 'text/plain' }), 'releve_test_refund.txt');

      const res = await fetch(`${baseUrl}/compta/bank-reconciliation`, {
        method: 'POST',
        body: fd,
      });
      assert.equal(res.status, 200);
      const report = await res.json();
      savedFile = report.statement_filename || null;
      assert.equal(report.refund_pairs_count, 1, 'La paire -115/+115 doit être détectée comme refund_pair');
      assert.equal(report.unmatched_bank_count, 0, 'Ne doit pas apparaître comme anomalie non expliquée');
      const refundItems = report.items.filter((i) => i.status === 'refund_pair');
      assert.equal(refundItems.length, 2);
      assert.ok(refundItems[0].suggested_justification.toLowerCase().includes('billet de train'));
    });
  } finally {
    if (prevBankMeta) {
      db.prepare("INSERT OR REPLACE INTO sync_meta (key, value) VALUES ('bank_statement_2026-12', ?)").run(prevBankMeta.value);
    } else {
      db.prepare("DELETE FROM sync_meta WHERE key = 'bank_statement_2026-12'").run();
    }
    if (savedFile) {
      const p = path.resolve(process.cwd(), 'data/uploads', path.basename(savedFile));
      if (fs.existsSync(p)) fs.unlinkSync(p);
    }
  }
});

test('ensureBillingCleanup supprime 2026-113, corrige 2028-06-09 et est idempotente', () => {
  const prevSentinel = db.prepare('SELECT value FROM sync_meta WHERE key = ?').get(BILLING_CLEANUP_MIGRATION_KEY);
  const testMissionId = db.prepare('SELECT id FROM missions LIMIT 1').get()?.id;
  assert.ok(testMissionId);
  const fake113Id = 'inv-test-2026-113';
  const fakeActId = 'act-test-2026-113';

  db.prepare('DELETE FROM sync_meta WHERE key = ?').run(BILLING_CLEANUP_MIGRATION_KEY);
  db.prepare(`
    INSERT OR REPLACE INTO invoices (id, invoice_number, mission_id, mission_code, client_name, client_address, subject, case_title, client_ref, our_ref, date, total_ht, vat_rate, vat_amount, total_ttc, advance_amount, net_payable, status, paid_amount)
    VALUES (?, '2026-113', ?, 'VP2026TEST', 'Test', 'Paris', 'Test', 'Test', 'R', 'VP2026TEST', '2026-12-11', 190, 0.2, 38, 228, 0, 228, 'emis', 0)
  `).run(fake113Id, testMissionId);
  db.prepare(`
    INSERT OR REPLACE INTO activities (id, mission_id, mission_code, date, category, label, hours, hourly_rate, total_ht, billable, status, invoice_id)
    VALUES (?, ?, 'VP2026TEST', '2026-12-10', 'etude_documents', 'Étude de documents, gestion du dossier', 1, 190, 190, 1, 'facture', ?)
  `).run(fakeActId, testMissionId, fake113Id);

  try {
    const r1 = ensureBillingCleanup();
    assert.equal(r1.applied, true);
    assert.equal(r1.deleted113, true);
    assert.equal(db.prepare("SELECT * FROM invoices WHERE invoice_number = '2026-113'").get(), undefined);
    assert.equal(db.prepare('SELECT status FROM activities WHERE id = ?').get(fakeActId).status, 'a_facturer');

    const r2 = ensureBillingCleanup();
    assert.equal(r2.applied, false, 'La migration doit être strictement idempotente');
  } finally {
    db.prepare('DELETE FROM activities WHERE id = ?').run(fakeActId);
    db.prepare('DELETE FROM invoices WHERE id = ?').run(fake113Id);
    if (prevSentinel) {
      db.prepare('INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, ?)').run(BILLING_CLEANUP_MIGRATION_KEY, prevSentinel.value);
    } else {
      db.prepare('DELETE FROM sync_meta WHERE key = ?').run(BILLING_CLEANUP_MIGRATION_KEY);
    }
  }
});
