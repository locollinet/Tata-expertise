import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { initDatabase, db } from '../server/db.ts';
import { apiRouter } from '../server/api.ts';
import { buildRoccoCompactSnapshot } from '../server/roccoSnapshot.ts';

initDatabase();

const UPLOADS_DIR = path.resolve(process.cwd(), 'data', 'uploads');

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

function cleanupUpload(filename) {
  if (!filename) return;
  const full = path.resolve(UPLOADS_DIR, path.basename(filename));
  if (fs.existsSync(full)) {
    try {
      fs.unlinkSync(full);
    } catch {}
  }
}

test('E2E Dossier -> Pointages & Frais (split, SNCF -30%, justificatifs) -> Proforma -> Facturation (brouillon, émission, paiements partiels, encaissement) -> Compta mensuelle & Exports (Excel, ZIP) -> Avoir & Suppression -> Rocco', async () => {
  await withServer(async (baseUrl) => {
    const uniqueSuffix = String(Date.now()).slice(-6);
    const codeA = `E2E2027A${uniqueSuffix}`;
    const codeB = `E2E2027B${uniqueSuffix}`;
    const expOnlyCode = `E2E2027C${uniqueSuffix}`;
    const testMonthExpense = '2027-07';
    const testMonthPay1 = '2027-08';
    const testMonthPay2 = '2027-09';

    const createdMissionIds = [];
    const createdInvoiceIds = [];
    const createdInvoiceNumbers = [];
    const createdAccIds = [];
    const uploadedFiles = [];

    try {
      // ============================================================
      // 1. CRÉATION DE 3 DOSSIERS (A principal, B cible split, C frais seuls)
      // ============================================================
      const mARes = await fetch(`${baseUrl}/missions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: codeA,
          title: 'Collision wagon citerne E2E',
          insurance_client: 'AXA XL E2E',
          billing_address: 'Tour Majunga\n92800 PUTEAUX',
          insured_party: 'WAGONS FRET SAS',
          case_reference: 'REF-E2E-001',
          reception_date: '2027-07-01',
          custom_hourly_rate: 200,
          custom_travel_rate: 140,
          custom_km_rate: 0.75,
          custom_billing_threshold: 1000,
          custom_vat_rate: 0.20,
        }),
      });
      assert.equal(mARes.status, 200);
      const mA = await mARes.json();
      createdMissionIds.push(mA.id);

      const mBRes = await fetch(`${baseUrl}/missions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: codeB,
          title: 'Dossier jumeau split E2E',
          insurance_client: 'ALLIANZ E2E',
          billing_address: '1 Cours Michelet\n92800 PUTEAUX',
          case_reference: 'REF-E2E-002',
          reception_date: '2027-07-01',
          custom_hourly_rate: 190,
          custom_travel_rate: 135,
        }),
      });
      assert.equal(mBRes.status, 200);
      const mB = await mBRes.json();
      createdMissionIds.push(mB.id);

      const mCRes = await fetch(`${baseUrl}/missions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: expOnlyCode,
          title: 'Dossier frais seuls E2E',
          insurance_client: 'CHUBB E2E',
          case_reference: 'REF-E2E-003',
          reception_date: '2027-07-02',
        }),
      });
      assert.equal(mCRes.status, 200);
      const mC = await mCRes.json();
      createdMissionIds.push(mC.id);

      // ============================================================
      // 2. POINTAGES : VALIDATION, NON-FACTURABLE, ÉDITION, SPLIT 50/50
      // ============================================================
      const badHoursRes = await fetch(`${baseUrl}/activities`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mission_id: mA.id, date: '2027-07-03', category: 'expertise', hours: -2 }),
      });
      assert.equal(badHoursRes.status, 400, 'Des heures négatives doivent renvoyer 400');

      const badHoursNaN = await fetch(`${baseUrl}/activities`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mission_id: mA.id, date: '2027-07-03', category: 'expertise', hours: 'abc' }),
      });
      assert.equal(badHoursNaN.status, 400, 'Des heures NaN doivent renvoyer 400');

      // Non-billable activity must get status = 'non_facturable'
      const nonBillRes = await fetch(`${baseUrl}/activities`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mission_id: mA.id,
          date: '2027-07-03',
          category: 'etude_documents',
          label: 'Temps interne non facturable',
          hours: 1,
          billable: false,
        }),
      });
      assert.equal(nonBillRes.status, 200);
      const nonBill = await nonBillRes.json();
      assert.equal(nonBill.status, 'non_facturable');

      // Expertise 3h @ 200€ = 600€
      const act1Res = await fetch(`${baseUrl}/activities`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mission_id: mA.id,
          date: '2027-07-05',
          category: 'expertise',
          label: 'Expertise contradictoire sur site',
          hours: 3,
        }),
      });
      assert.equal(act1Res.status, 200);
      const act1 = await act1Res.json();
      assert.equal(act1.total_ht, 600);

      // Déplacement 4h @ 140€ = 560€ -> split 50/50 vers mB -> 2h sur mA (280€) + 2h sur mB (270€ @ 135€)
      const actDepRes = await fetch(`${baseUrl}/activities`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mission_id: mA.id,
          date: '2027-07-05',
          category: 'deplacement',
          label: 'Trajet AR Paris-Lyon',
          hours: 4,
        }),
      });
      assert.equal(actDepRes.status, 200);
      const actDep = await actDepRes.json();
      assert.equal(actDep.total_ht, 560);

      const splitActRes = await fetch(`${baseUrl}/activities/${actDep.id}/split`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target_mission_id: mB.id, keep_percent: 50 }),
      });
      assert.equal(splitActRes.status, 200);
      const splitAct = await splitActRes.json();
      const splitActOrig = db.prepare('SELECT hours, total_ht FROM activities WHERE id = ?').get(splitAct.original_id);
      const splitActCreated = db.prepare('SELECT hours, total_ht FROM activities WHERE id = ?').get(splitAct.created_id);
      assert.equal(splitActOrig.hours, 2);
      assert.equal(splitActOrig.total_ht, 280);
      assert.equal(splitActCreated.hours, 2);
      assert.equal(splitActCreated.total_ht, 270);

      // Edit act1 -> 4h @ 200€ = 800€
      const editActRes = await fetch(`${baseUrl}/activities/${act1.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ hours: 4 }),
      });
      assert.equal(editActRes.status, 200);
      const editedAct = await editActRes.json();
      assert.equal(editedAct.total_ht, 800);

      // ============================================================
      // 3. FRAIS : VALIDATION, KM, SNCF -30%, JUSTIFICATIF & SPLIT PARTAGÉ
      // ============================================================
      const badExpRes = await fetch(`${baseUrl}/expenses`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mission_id: mA.id, date: '2027-07-05', category: 'hotel', quantity: 1, unit_price: -50 }),
      });
      assert.equal(badExpRes.status, 400, 'Un frais négatif doit renvoyer 400');

      // 3a. KM (excluded from accounting_entries, billed to client: 100 km * 0.75 = 75€ HT)
      const kmRes = await fetch(`${baseUrl}/expenses`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mission_id: mA.id,
          date: '2027-07-05',
          category: 'km',
          label: 'Trajet voiture 100 km',
          quantity: 100,
          unit_price: 0.75,
          vat_rate: 0,
        }),
      });
      assert.equal(kmRes.status, 200);
      const kmExp = await kmRes.json();
      assert.equal(kmExp.total_ht, 75);
      const kmAcc = db.prepare('SELECT id FROM accounting_entries WHERE id = ?').get(`acc-${kmExp.id}`);
      assert.equal(kmAcc, undefined, 'Les indemnités km ne doivent pas créer de dépense bancaire en compta');

      // 3b. Train SNCF avec carte Liberté -30% : payé 70€ réel -> refacturé 100€ plein tarif (0% TVA)
      const trainRes = await fetch(`${baseUrl}/expenses`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mission_id: mA.id,
          date: '2027-07-06',
          category: 'train',
          label: 'TGV Paris-Lyon',
          quantity: 1,
          unit_price: 100,
          vat_rate: 0,
          sncf_discount_applied: true,
          actual_cost_ttc: 70,
        }),
      });
      assert.equal(trainRes.status, 200);
      const trainExp = await trainRes.json();
      assert.equal(trainExp.total_ht, 100);
      assert.equal(trainExp.actual_cost_ttc, 70);

      // Verify accounting_entries stores 70€ (actual cost), NOT 100€
      const trainAcc = db.prepare('SELECT * FROM accounting_entries WHERE id = ?').get(`acc-${trainExp.id}`);
      assert.ok(trainAcc, 'Le billet SNCF doit être synchronisé en compta');
      assert.equal(Number(trainAcc.amount_ttc), 70);
      assert.equal(Number(trainAcc.amount_ht), 70);

      // Attach receipt to train expense -> MUST sync immediately into accounting_entries!
      const receiptForm = new FormData();
      receiptForm.append('receipt', new Blob(['%PDF-1.4\nSNCF E2E'], { type: 'application/pdf' }), 'billet_sncf_e2e.pdf');
      const uploadReceiptRes = await fetch(`${baseUrl}/expenses/${trainExp.id}/receipt`, {
        method: 'POST',
        body: receiptForm,
      });
      assert.equal(uploadReceiptRes.status, 200);
      const uploadedReceipt = await uploadReceiptRes.json();
      uploadedFiles.push(uploadedReceipt.receipt_filename);

      const trainAccAfterReceipt = db.prepare('SELECT receipt_filename, receipt_original_name FROM accounting_entries WHERE id = ?').get(`acc-${trainExp.id}`);
      assert.equal(trainAccAfterReceipt.receipt_filename, uploadedReceipt.receipt_filename, 'Le justificatif doit être synchronisé sur accounting_entries');

      // 3c. Hotel expense on mC (expenses-only mission for Rocco check) + split test for shared receipt deletion safety
      const hotelForm = new FormData();
      hotelForm.append('mission_id', mC.id);
      hotelForm.append('date', '2027-07-08');
      hotelForm.append('category', 'hotel');
      hotelForm.append('label', 'Hôtel Ibis Lyon');
      hotelForm.append('quantity', '1');
      hotelForm.append('unit_price', '100');
      hotelForm.append('vat_rate', '0.10');
      hotelForm.append('receipt', new Blob(['%PDF-1.4\nHOTEL E2E'], { type: 'application/pdf' }), 'facture_hotel_e2e.pdf');
      const hotelRes = await fetch(`${baseUrl}/expenses`, { method: 'POST', body: hotelForm });
      assert.equal(hotelRes.status, 200);
      const hotelExp = await hotelRes.json();
      uploadedFiles.push(hotelExp.receipt_filename);

      // Split hotel 50/50 between mC and mB (both now share the same receipt file!)
      const splitExpRes = await fetch(`${baseUrl}/expenses/${hotelExp.id}/split`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target_mission_id: mB.id, keep_percent: 50 }),
      });
      assert.equal(splitExpRes.status, 200);
      const splitExp = await splitExpRes.json();

      // Remove receipt from the mB twin -> physical file MUST survive because mC still references it!
      const delTwinReceiptRes = await fetch(`${baseUrl}/expenses/${splitExp.created_id}/receipt`, { method: 'DELETE' });
      assert.equal(delTwinReceiptRes.status, 200);
      const delTwinReceipt = await delTwinReceiptRes.json();
      assert.equal(delTwinReceipt.receipt_still_used, true, 'receipt_still_used doit être true tant que le dossier jumeau utilise le fichier');
      assert.equal(
        fs.existsSync(path.resolve(UPLOADS_DIR, path.basename(hotelExp.receipt_filename))),
        true,
        'Le fichier physique partagé ne doit PAS être supprimé du disque'
      );

      // ============================================================
      // 4. PROFORMA (PDF & DOCX) : 0 MUTATION EN BASE / COMPTA
      // ============================================================
      const invCountBeforeProforma = db.prepare('SELECT COUNT(*) as c FROM invoices').get().c;
      const proformaPayload = {
        mission_id: mA.id,
        mission_code: codeA,
        date: '2027-07-10',
        client_name: 'AXA XL E2E',
        client_address: 'Tour Majunga\n92800 PUTEAUX',
        case_title: 'Collision wagon citerne E2E',
        subject: 'Mission d’expertise depuis le 01/07/2027',
        vat_rate: 0.20,
        lines: [{ description: 'Expertise', quantity: 1, time_spent: 4, unit_price_ht: 200, total_ht: 800 }],
      };
      const profPdf = await fetch(`${baseUrl}/invoices/proforma/pdf`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(proformaPayload),
      });
      assert.equal(profPdf.status, 200);
      const profPdfBuf = Buffer.from(await profPdf.arrayBuffer());
      assert.equal(profPdfBuf.subarray(0, 4).toString(), '%PDF');

      const profDocx = await fetch(`${baseUrl}/invoices/proforma/docx`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(proformaPayload),
      });
      assert.equal(profDocx.status, 200);
      const profDocxBuf = Buffer.from(await profDocx.arrayBuffer());
      assert.equal(profDocxBuf.subarray(0, 2).toString(), 'PK');
      assert.equal(db.prepare('SELECT COUNT(*) as c FROM invoices').get().c, invCountBeforeProforma, 'Une proforma ne doit créer aucune facture en base');

      // ============================================================
      // 5. FACTURATION : BROUILLON, DÉDUPLICATION, GARDE CROSS-MISSION, VERROUS, ÉMISSION
      // ============================================================
      // Cross-mission guard: trying to bill mB's activity on mA must fail with 400
      const crossMissionRes = await fetch(`${baseUrl}/invoices/prepare`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mission_id: mA.id,
          activity_ids: [splitAct.created_id],
          expense_ids: [],
          date: '2027-07-15',
        }),
      });
      assert.equal(crossMissionRes.status, 400, 'Impossible de facturer un pointage appartenant à un autre dossier');

      // Prepare draft on mA with intentional duplicate IDs (must deduplicate cleanly!)
      // Items on mA: act1 (800€) + actDep remaining (280€) + kmExp (75€) + trainExp (100€) = 1255€ HT -> 1506€ TTC (20%)
      const prepRes = await fetch(`${baseUrl}/invoices/prepare`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mission_id: mA.id,
          activity_ids: [act1.id, act1.id, actDep.id],
          expense_ids: [kmExp.id, trainExp.id, trainExp.id],
          date: '2027-07-15',
          group_by_category: true,
          emit_immediately: false,
        }),
      });
      assert.equal(prepRes.status, 200);
      const draftInv = await prepRes.json();
      createdInvoiceIds.push(draftInv.invoiceId);
      createdInvoiceNumbers.push(draftInv.nextNum);
      assert.equal(draftInv.status, 'brouillon');
      assert.equal(draftInv.totalHT, 1255);
      assert.equal(draftInv.vatAmount, 251);
      assert.equal(draftInv.totalTTC, 1506);

      // Reserved items cannot be edited or deleted
      const lockedEditAct = await fetch(`${baseUrl}/activities/${act1.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ hours: 5 }),
      });
      assert.equal(lockedEditAct.status, 400, 'Un pointage réservé dans un brouillon ne peut pas être modifié');

      // Payment & credit note on draft must be blocked (400)
      const payDraftRes = await fetch(`${baseUrl}/invoices/${draftInv.invoiceId}/payment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ payment_date: '2027-08-05', paid_amount: 500 }),
      });
      assert.equal(payDraftRes.status, 400, 'Impossible d’encaisser un brouillon');

      const cnDraftRes = await fetch(`${baseUrl}/credit-notes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ original_invoice_id: draftInv.invoiceId, reason: 'Test brouillon' }),
      });
      assert.equal(cnDraftRes.status, 400, 'Impossible de créer un avoir sur un brouillon');

      // Check Rocco snapshot while draft exists: draft MUST NOT count in billed CA, MUST appear in brouillons=
      const snapWithDraft = buildRoccoCompactSnapshot(db, '2027-08-01');
      assert.ok(snapWithDraft.includes('brouillons='), 'Le snapshot Rocco doit indiquer le nombre de brouillons');
      assert.ok(snapWithDraft.includes(`${expOnlyCode} |`), 'Le snapshot Rocco doit inclure les dossiers ayant uniquement des frais à facturer');
      const mALineInDraftSnap = snapWithDraft.split('\n').find((l) => l.startsWith(`${codeA} |`));
      assert.ok(mALineInDraftSnap, 'Le dossier mA doit figurer dans le portefeuille actif Rocco');
      // Column 10 (index 9) is facture_ht -> must still be 0 while invoice is only brouillon!
      assert.equal(mALineInDraftSnap.split(' | ')[9], '0', 'Un brouillon ne doit pas compter dans facture_ht de Rocco');

      // Emit draft invoice -> status becomes 'emis', re-emit blocked (400), 0 recette in cash-basis compta yet!
      const emitRes = await fetch(`${baseUrl}/invoices/${draftInv.invoiceId}/emit`, { method: 'POST' });
      assert.equal(emitRes.status, 200);

      const reEmitRes = await fetch(`${baseUrl}/invoices/${draftInv.invoiceId}/emit`, { method: 'POST' });
      assert.equal(reEmitRes.status, 400, 'Impossible de ré-émettre une facture déjà émise');

      const comptaBeforePay = db.prepare("SELECT * FROM accounting_entries WHERE invoice_number = ?").all(draftInv.nextNum);
      assert.equal(comptaBeforePay.length, 0, 'Comptabilité à l’encaissement : aucune recette créée à l’émission');

      // ============================================================
      // 6. PAIEMENTS PARTIELS CUMULÉS & ENCAISSEMENT COMPLET
      // ============================================================
      // Payment #1 (partial) in 2027-08: 606€
      const pay1Res = await fetch(`${baseUrl}/invoices/${draftInv.invoiceId}/payment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          payment_date: `${testMonthPay1}-10`,
          payment_method: 'Virement',
          paid_amount: 606,
          payer_name: 'CO-ASSUREUR A',
        }),
      });
      assert.equal(pay1Res.status, 200);
      const pay1 = await pay1Res.json();
      assert.equal(pay1.status, 'regle_partiel');
      assert.equal(pay1.paid_amount, 606);
      assert.equal(pay1.remaining_amount, 900);

      // Verify Rocco snapshot sees partial invoice with exact remaining balance (900€) and billed HT (1255€)
      const snapPartial = buildRoccoCompactSnapshot(db, '2027-08-15');
      assert.ok(snapPartial.includes(`${draftInv.nextNum}`), 'La facture partiellement encaissée doit apparaître dans les impayés Rocco');
      assert.ok(snapPartial.includes('Partielle (encaissé 606€ / reste 900€)'), 'Rocco doit voir le détail encaissé/reste des factures partielles');
      assert.ok(snapPartial.includes('SYNTHESE COMPTA MENSUELLE (3 DERNIERS MOIS'), 'Rocco doit inclure la synthèse compta mensuelle');

      // Payment #2 (final balance) in 2027-09: 900€ -> transitions to 'regle' (Encaissée)
      const pay2Res = await fetch(`${baseUrl}/invoices/${draftInv.invoiceId}/payment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          payment_date: `${testMonthPay2}-12`,
          payment_method: 'Virement',
          paid_amount: 900,
          payer_name: 'CO-ASSUREUR B',
        }),
      });
      assert.equal(pay2Res.status, 200);
      const pay2 = await pay2Res.json();
      assert.equal(pay2.status, 'regle');
      assert.equal(pay2.paid_amount, 1506);
      assert.equal(pay2.remaining_amount, 0);

      // Duplicate payment on fully paid invoice MUST be rejected (400)
      const dupPayRes = await fetch(`${baseUrl}/invoices/${draftInv.invoiceId}/payment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ payment_date: `${testMonthPay2}-15`, paid_amount: 100 }),
      });
      assert.equal(dupPayRes.status, 400, 'Un paiement supplémentaire sur une facture déjà encaissée doit être rejeté');

      // Verify Rocco uses "Encaissée" (never "Réglée" or raw "regle")
      const snapPaid = buildRoccoCompactSnapshot(db, '2027-09-15');
      const paidLine = snapPaid.split('\n').find((l) => l.startsWith(`${draftInv.nextNum} |`));
      assert.ok(paidLine && paidLine.includes('Encaissée'), 'Rocco doit afficher le statut Encaissée');
      assert.equal(/Réglée/i.test(snapPaid), false, 'Le snapshot Rocco ne doit jamais utiliser le terme Réglée');

      // ============================================================
      // 7. EXPORTS COMPTABLES MENSUELS (ENTRIES, EXCEL, PACKAGE ZIP, ALIGNEMENT ID)
      // ============================================================
      // 7a. Test POST /compta/entries with mission_code -> aligned acc-exp-... ID
      const manualComptaRes = await fetch(`${baseUrl}/compta/entries`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          month: testMonthExpense,
          type: 'depense',
          date: `${testMonthExpense}-20`,
          mission_code: codeA,
          object: 'Péage Autoroute A6',
          party: 'APRR',
          amount_ht: 20,
          vat_rate: 0.20,
          vat_amount: 4,
          amount_ttc: 24,
        }),
      });
      assert.equal(manualComptaRes.status, 200);
      const manualCompta = await manualComptaRes.json();
      createdAccIds.push(manualCompta.id);
      assert.ok(manualCompta.id.startsWith('acc-exp-'), 'Une dépense compta liée à un dossier doit utiliser un ID aligné acc-exp-...');

      // 7b. PUT /compta/entries/:id moving date to another month updates `month` automatically
      const moveMonthRes = await fetch(`${baseUrl}/compta/entries/${manualCompta.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ date: `${testMonthPay1}-02` }),
      });
      assert.equal(moveMonthRes.status, 200);
      const moveMonthJson = await moveMonthRes.json();
      assert.equal(moveMonthJson.month, testMonthPay1, 'Changer la date d’une écriture compta doit mettre à jour son mois');

      // 7c. GET /compta/entries for expense month (2027-07): verifies SNCF 70€ actual cost & receipt synced
      const entriesJulRes = await fetch(`${baseUrl}/compta/entries?month=${testMonthExpense}`);
      assert.equal(entriesJulRes.status, 200);
      const entriesJul = await entriesJulRes.json();
      const sncfEntry = entriesJul.entries.find((e) => e.id === `acc-${trainExp.id}`);
      assert.ok(sncfEntry, 'Le billet SNCF doit apparaître en compta 2027-07');
      assert.equal(Number(sncfEntry.amount_ttc), 70, 'La compta doit comptabiliser les 70€ réellement payés SNCF -30%');
      assert.equal(sncfEntry.receipt_filename, uploadedReceipt.receipt_filename);

      // 7d. GET /compta/export invalid month -> 400
      const badExportRes = await fetch(`${baseUrl}/compta/export?month=2027-13-invalid`);
      assert.equal(badExportRes.status, 400);

      // 7e. GET /compta/export valid Excel for 2027-08 (partial payment #1 = 606€ TTC)
      const excelRes = await fetch(`${baseUrl}/compta/export?month=${testMonthPay1}`);
      assert.equal(excelRes.status, 200);
      const excelBuf = Buffer.from(await excelRes.arrayBuffer());
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(excelBuf);
      assert.equal(wb.worksheets.length, 2, 'Le classeur Excel mensuel doit comporter 2 onglets');
      assert.ok(wb.worksheets[1].name.includes('Factures encaissées'), 'Le 2e onglet doit lister les factures encaissées');

      // 7f. GET /compta/package-zip for 2027-08 (has collected invoice PDF) and 2027-07 (has expense receipt PDF)
      const zipPayRes = await fetch(`${baseUrl}/compta/package-zip?month=${testMonthPay1}`);
      assert.equal(zipPayRes.status, 200);
      const zipPay = await JSZip.loadAsync(Buffer.from(await zipPayRes.arrayBuffer()));
      const zipPayFiles = Object.keys(zipPay.files);
      assert.ok(zipPayFiles.some((f) => f.endsWith('.xlsx')), 'Le package ZIP doit contenir le tableau Excel');
      assert.ok(zipPayFiles.some((f) => f.startsWith('01_Factures_Encaissees/Facture_') && f.includes(draftInv.nextNum)), 'Le package ZIP doit contenir le PDF de la facture encaissée ce mois-là');
      assert.ok(zipPayFiles.some((f) => f.startsWith('00_Synthese_Comptable_')), 'Le package ZIP doit contenir la synthèse texte');

      const zipExpRes = await fetch(`${baseUrl}/compta/package-zip?month=${testMonthExpense}`);
      assert.equal(zipExpRes.status, 200);
      const zipExp = await JSZip.loadAsync(Buffer.from(await zipExpRes.arrayBuffer()));
      const zipExpFiles = Object.keys(zipExp.files);
      assert.ok(
        zipExpFiles.some((f) => f.startsWith('02_Justificatifs_Frais/') && f.includes('billet_sncf_e2e.pdf')),
        'Le package ZIP de 2027-07 doit inclure le justificatif SNCF rattaché au frais dossier'
      );

      // ============================================================
      // 8. RAPPROCHEMENT BANCAIRE : VAT EXPLICIT PRESERVED & SYNC META
      // ============================================================
      const bankEntryRes = await fetch(`${baseUrl}/compta/entries-from-bank`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          month: testMonthPay1,
          date: `${testMonthPay1}-18`,
          object: 'Repas traiteur TVA 20%',
          party: 'Traiteur E2E',
          amount_ttc: 120,
          vat_rate: 0.20,
          category: 'repas',
          type: 'depense',
        }),
      });
      assert.equal(bankEntryRes.status, 200);
      const bankEntry = await bankEntryRes.json();
      createdAccIds.push(bankEntry.id);
      const bankRow = db.prepare('SELECT vat_rate, amount_ht, vat_amount FROM accounting_entries WHERE id = ?').get(bankEntry.id);
      assert.equal(Number(bankRow.vat_rate), 0.20, 'Un vat_rate explicite envoyé à entries-from-bank ne doit jamais être écrasé par la catégorie');
      assert.equal(Number(bankRow.amount_ht), 100);
      assert.equal(Number(bankRow.vat_amount), 20);

      // Verify bank_statement_% survives /sync/export-state
      const bsKey = `bank_statement_${testMonthPay1}`;
      db.prepare('INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, ?)').run(
        bsKey,
        JSON.stringify({ filename: 'test_bs.pdf', original_name: 'releve.pdf' })
      );
      const exportStateRes = await fetch(`${baseUrl}/sync/export-state`);
      assert.equal(exportStateRes.status, 200);
      const exportedState = await exportStateRes.json();
      assert.ok(
        (exportedState.sync_migrations || []).some((m) => m.key === bsKey),
        'Les relevés bancaires mensuels (bank_statement_YYYY-MM) doivent être inclus dans /sync/export-state'
      );
      db.prepare('DELETE FROM sync_meta WHERE key = ?').run(bsKey);

      // ============================================================
      // 9. AVOIR (GARDE DOUBLON + MOTIF) & SUPPRESSION FACTURE (LIBÉRATION)
      // ============================================================
      const cnEmptyReason = await fetch(`${baseUrl}/credit-notes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ original_invoice_id: draftInv.invoiceId, reason: '   ' }),
      });
      assert.equal(cnEmptyReason.status, 400, 'Un avoir sans motif doit renvoyer 400');

      const cnRes = await fetch(`${baseUrl}/credit-notes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          original_invoice_id: draftInv.invoiceId,
          reason: 'Rectification E2E',
          date: '2027-09-20',
        }),
      });
      assert.equal(cnRes.status, 200);
      const cn = await cnRes.json();
      assert.ok(cn.credit_number.startsWith('AV-2027-'), 'Le numéro d’avoir doit utiliser l’année de la date d’avoir');

      // Duplicate credit note on already cancelled invoice must fail (400)
      const cnDup = await fetch(`${baseUrl}/credit-notes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ original_invoice_id: draftInv.invoiceId, reason: 'Doublon' }),
      });
      assert.equal(cnDup.status, 400, 'Impossible de créer un second avoir sur une facture déjà annulée');

      // Delete invoice with release_items=true -> releases activities/expenses back to a_facturer & clears accounting_entries
      const delInvRes = await fetch(`${baseUrl}/invoices/${draftInv.invoiceId}?release_items=true`, { method: 'DELETE' });
      assert.equal(delInvRes.status, 200);
      const act1AfterDel = db.prepare('SELECT status, invoice_id FROM activities WHERE id = ?').get(act1.id);
      assert.equal(act1AfterDel.status, 'a_facturer');
      assert.equal(act1AfterDel.invoice_id, null);
      const recAfterDel = db.prepare('SELECT COUNT(*) as c FROM accounting_entries WHERE invoice_number = ?').get(draftInv.nextNum);
      assert.equal(recAfterDel.c, 0, 'La suppression de facture doit nettoyer ses recettes associées');

      // ============================================================
      // 10. ROCCO : CONNAISSANCE DES ÉVOLUTIONS RÉCENTES
      // ============================================================
      const capRes = await fetch(`${baseUrl}/assistant/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: 'Que sais-tu faire ?' }),
      });
      assert.equal(capRes.status, 200);
      const capJson = await capRes.json();
      assert.ok(capJson.reply.includes('SNCF -30 %'), 'Rocco doit connaître la carte SNCF -30 %');
      assert.ok(capJson.reply.includes('Proforma'), 'Rocco doit connaître la Proforma Word & PDF');
      assert.ok(capJson.reply.includes('Package Comptable'), 'Rocco doit connaître le Package Comptable ZIP');
      assert.ok(capJson.reply.includes('Encaissée'), 'Rocco doit utiliser le vocabulaire Encaissée');

      const bankHelpRes = await fetch(`${baseUrl}/assistant/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: 'Comment marche le rapprochement bancaire ?' }),
      });
      assert.equal(bankHelpRes.status, 200);
      const bankHelpJson = await bankHelpRes.json();
      assert.ok(bankHelpJson.reply.includes('échange/remboursement'), 'Rocco doit mentionner la détection des paires échange/remboursement');
      assert.ok(bankHelpJson.reply.includes('Package Comptable (.zip)'), 'Rocco doit mentionner le Package Comptable (.zip)');

      // Verify monthly package completeness question is NOT intercepted by static bank-reconciliation help
      const pkgStatusRes = await fetch(`${baseUrl}/assistant/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: `Mon package comptable de ${testMonthExpense} est-il complet ?` }),
      });
      const pkgStatusJson = await pkgStatusRes.json();
      assert.notEqual(
        pkgStatusJson.model,
        'Rocco (Rapprochement)',
        'Une question sur le statut du package comptable ne doit pas être court-circuitée par l’aide statique rapprochement'
      );

      // ============================================================
      // 11. ROCCO ZERO-NAVIGATION : FRAIS CABINET, SNCF -30%, AVION 0% TVA, ÉCHÉANCE & ENCAISSEMENT
      // ============================================================
      // 11a. Commit frais cabinet (CABINET -> accounting_entries sans mission_code)
      const cabExpRes = await fetch(`${baseUrl}/assistant/commit-action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action_type: 'expense',
          mission_id: 'CABINET',
          payload: {
            date: `${testMonthExpense}-22`,
            category: 'autre',
            label: 'Abonnement téléphone cabinet E2E',
            supplier: 'Orange Pro',
            amount_ht: 40,
            vat_rate: 0.2,
          },
        }),
      });
      assert.equal(cabExpRes.status, 200);
      const cabExpJson = await cabExpRes.json();
      assert.ok(cabExpJson.id, 'Le frais cabinet doit créer une écriture comptable');
      createdAccIds.push(cabExpJson.id);
      const cabRow = db.prepare('SELECT type, mission_code, amount_ttc, receipt_filename FROM accounting_entries WHERE id = ?').get(cabExpJson.id);
      assert.equal(cabRow.type, 'depense');
      assert.equal(cabRow.mission_code, null);
      assert.equal(Number(cabRow.amount_ttc), 48);

      // Verify Rocco snapshot flags missing receipt & counts sans_justif
      const snapWithMissing = buildRoccoCompactSnapshot(db, `${testMonthExpense}-28`);
      assert.ok(snapWithMissing.includes('sans_justif'), 'La synthèse compta Rocco doit exposer sans_justif');
      assert.ok(
        snapWithMissing.includes('Abonnement téléphone cabinet E2E') || snapWithMissing.includes('Orange Pro'),
        'Rocco doit lister les dépenses récentes sans justificatif'
      );

      // 11b. Commit mission_deadline via Rocco -> mission_deadlines + missions.next_deadline
      const dlRes = await fetch(`${baseUrl}/assistant/commit-action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action_type: 'mission_deadline',
          mission_id: mA.id,
          payload: {
            due_date: '2027-10-15',
            deadline_type: 'dire',
            label: 'Retour dire avocat adverse E2E',
            notes: 'Créé par Rocco',
          },
        }),
      });
      assert.equal(dlRes.status, 200);
      const dlRow = db.prepare('SELECT * FROM mission_deadlines WHERE mission_id = ?').get(mA.id);
      assert.ok(dlRow, 'L’échéance Rocco doit être insérée dans mission_deadlines');
      assert.equal(dlRow.due_date, '2027-10-15');
      const missionAAfterDl = db.prepare('SELECT next_deadline FROM missions WHERE id = ?').get(mA.id);
      assert.equal(missionAAfterDl.next_deadline, '2027-10-15', 'missions.next_deadline doit être synchronisé');

      // 11c. Draft visible in Rocco snapshot + invoice_payment via Rocco (partial then full by invoice_number)
      const roccoDraftRes = await fetch(`${baseUrl}/invoices/prepare`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mission_id: mA.id,
          date: `${testMonthPay1}-01`,
          client_name: 'AXA XL E2E',
          vat_rate: 0.2,
          activity_ids: [act1.id],
          expense_ids: [],
        }),
      });
      assert.equal(roccoDraftRes.status, 200);
      const roccoDraft = await roccoDraftRes.json();
      createdInvoiceIds.push(roccoDraft.invoiceId);
      createdInvoiceNumbers.push(roccoDraft.nextNum);

      const snapWithRoccoDraft = buildRoccoCompactSnapshot(db, `${testMonthPay1}-05`);
      assert.ok(snapWithRoccoDraft.includes('Brouillons en attente') && snapWithRoccoDraft.includes(roccoDraft.nextNum), 'Rocco doit voir les brouillons de facture en attente');

      const emitRoccoInv = await fetch(`${baseUrl}/invoices/${roccoDraft.invoiceId}/emit`, { method: 'POST' });
      assert.equal(emitRoccoInv.status, 200);
      const roccoInvTotal = Number(db.prepare('SELECT total_ttc FROM invoices WHERE id = ?').get(roccoDraft.invoiceId).total_ttc);
      const firstPart = Math.round((roccoInvTotal / 2) * 100) / 100;
      const restPart = Math.round((roccoInvTotal - firstPart) * 100) / 100;

      // Partial payment via Rocco commit-action
      const roccoPay1 = await fetch(`${baseUrl}/assistant/commit-action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action_type: 'invoice_payment',
          payload: {
            invoice_id: roccoDraft.invoiceId,
            paid_amount: firstPart,
            payment_date: `${testMonthPay1}-14`,
            payment_method: 'Virement',
            payer_name: 'AXA XL E2E',
          },
        }),
      });
      assert.equal(roccoPay1.status, 200);
      const roccoPay1Json = await roccoPay1.json();
      assert.equal(roccoPay1Json.status, 'regle_partiel');

      // Final balance via Rocco commit-action resolving by invoice_number only (+ lowercase payment_method normalized)
      const roccoPay2 = await fetch(`${baseUrl}/assistant/commit-action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action_type: 'invoice_payment',
          payload: {
            invoice_number: roccoDraft.nextNum,
            paid_amount: restPart,
            payment_date: `${testMonthPay1}-25`,
            payment_method: 'cheque',
          },
        }),
      });
      assert.equal(roccoPay2.status, 200);
      const roccoPay2Json = await roccoPay2.json();
      assert.equal(roccoPay2Json.status, 'regle');
      assert.equal(roccoPay2Json.remaining_amount, 0);
      const roccoInvFinalRow = db.prepare('SELECT payment_method FROM invoices WHERE id = ?').get(roccoDraft.invoiceId);
      assert.equal(roccoInvFinalRow.payment_method, 'Chèque', 'payment_method doit être normalisé (cheque -> Chèque)');

      // Stale invoice_id must NEVER pay the wrong invoice if invoice_number was edited to an unknown/different number
      const stalePayRes = await fetch(`${baseUrl}/assistant/commit-action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action_type: 'invoice_payment',
          payload: {
            invoice_id: roccoDraft.invoiceId,
            invoice_number: '2099-9999',
            paid_amount: 100,
            payment_date: `${testMonthPay1}-26`,
          },
        }),
      });
      assert.equal(stalePayRes.status, 404, 'Un invoice_number modifié introuvable ne doit jamais retomber sur un ancien invoice_id');

      // 11d. Rocco /assistant/ingest deterministic checks (SNCF -30%, avion 0% TVA, CABINET, deadline, reçu avec espace milliers)
      const ingestText = async (text) => {
        const fd = new FormData();
        fd.append('text', text);
        const r = await fetch(`${baseUrl}/assistant/ingest`, { method: 'POST', body: fd });
        assert.equal(r.status, 200);
        return r.json();
      };

      const sncfIngest = await ingestText(`Ajoute billet train SNCF 70 € avec carte SNCF -30% sur ${codeA}`);
      assert.equal(sncfIngest.action?.action_type, 'expense');
      assert.equal(sncfIngest.action?.payload?.sncf_discount_applied, true);
      assert.equal(Number(sncfIngest.action?.payload?.actual_cost_ttc), 70);
      assert.equal(Number(sncfIngest.action?.payload?.amount_ht), 100);
      assert.equal(Number(sncfIngest.action?.payload?.vat_rate), 0);

      const avionIngest = await ingestText(`Enregistre billet avion 180 € sur ${codeA}`);
      assert.equal(avionIngest.action?.action_type, 'expense');
      assert.equal(avionIngest.action?.payload?.category, 'avion');
      assert.equal(Number(avionIngest.action?.payload?.vat_rate), 0);

      const cabIngest = await ingestText('Ajoute un frais cabinet téléphone Orange 49 €');
      assert.equal(cabIngest.action?.action_type, 'expense');
      assert.equal(cabIngest.action?.matched_mission_id, 'CABINET');

      const dlIngest = await ingestText(`Ajoute une échéance au 2027-10-18 pour retour de dire sur ${codeA}`);
      assert.equal(dlIngest.action?.action_type, 'mission_deadline');
      assert.equal(dlIngest.action?.payload?.due_date, '2027-10-18');
      assert.equal(dlIngest.action?.matched_mission_id, mA.id);

      const dlFrIngest = await ingestText(`Ajoute une échéance au 15 mars 2027 sur ${codeA} : dépôt rapport final`);
      assert.equal(dlFrIngest.action?.action_type, 'mission_deadline');
      assert.equal(dlFrIngest.action?.payload?.due_date, '2027-03-15');
      assert.equal(dlFrIngest.action?.payload?.deadline_type, 'rapport');

      const payShortIngest = await ingestText(`Reçu 1 250 € sur ${roccoDraft.nextNum}`);
      assert.equal(payShortIngest.action?.action_type, 'invoice_payment');
      assert.equal(Number(payShortIngest.action?.payload?.paid_amount), 1250);
      assert.equal(payShortIngest.action?.payload?.invoice_number, roccoDraft.nextNum);
    } finally {
      // Strict cleanup of every single synthetic artifact so live DB & uploads stay spotless
      for (const invNum of createdInvoiceNumbers) {
        db.prepare('DELETE FROM accounting_entries WHERE invoice_number = ?').run(invNum);
      }
      for (const invId of createdInvoiceIds) {
        db.prepare('DELETE FROM invoice_lines WHERE invoice_id = ?').run(invId);
        db.prepare('DELETE FROM credit_notes WHERE original_invoice_id = ?').run(invId);
        db.prepare('DELETE FROM invoices WHERE id = ?').run(invId);
      }
      for (const accId of createdAccIds) {
        db.prepare('DELETE FROM accounting_entries WHERE id = ?').run(accId);
      }
      for (const mId of createdMissionIds) {
        const exps = db.prepare('SELECT id, receipt_filename FROM expenses WHERE mission_id = ?').all(mId);
        for (const ex of exps) {
          db.prepare('DELETE FROM accounting_entries WHERE id = ?').run(`acc-${ex.id}`);
          if (ex.receipt_filename) uploadedFiles.push(ex.receipt_filename);
        }
        db.prepare('DELETE FROM activities WHERE mission_id = ?').run(mId);
        db.prepare('DELETE FROM expenses WHERE mission_id = ?').run(mId);
        db.prepare('DELETE FROM mission_deadlines WHERE mission_id = ?').run(mId);
        db.prepare('DELETE FROM missions WHERE id = ?').run(mId);
      }
      db.prepare("DELETE FROM accounting_entries WHERE mission_code IN (?, ?, ?)").run(codeA, codeB, expOnlyCode);
      db.prepare("DELETE FROM accounting_entries WHERE month IN (?, ?, ?)").run(testMonthExpense, testMonthPay1, testMonthPay2);
      db.prepare("DELETE FROM client_directory WHERE name IN ('AXA XL E2E', 'ALLIANZ E2E', 'CHUBB E2E')").run();
      for (const fn of new Set(uploadedFiles)) {
        cleanupUpload(fn);
      }
    }
  });
});
