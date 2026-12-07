import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import Database from 'better-sqlite3';
import { initDatabase } from '../server/db.ts';
import { buildRoccoCompactSnapshot, MAX_ROCCO_SNAPSHOT_CHARS } from '../server/roccoSnapshot.ts';
import {
  formatRoccoGeminiError,
  getGeminiStatusCode,
  pickPrimaryGeminiError,
} from '../server/api.ts';

initDatabase();

test('buildRoccoCompactSnapshot sur base VP Expertise : < 90 KB, complet et zéro fuite @', () => {
  const dbPath = path.resolve(process.cwd(), 'data/vp_expertise.db');
  const db = new Database(dbPath, { readonly: true });
  try {
    const snap = buildRoccoCompactSnapshot(db, '2026-12-07');
    assert.ok(snap.length > 5_000, 'Le snapshot doit contenir les données métier réelles');
    assert.ok(
      snap.length <= MAX_ROCCO_SNAPSHOT_CHARS,
      `Snapshot trop volumineux: ${snap.length} > ${MAX_ROCCO_SNAPSHOT_CHARS}`
    );
    assert.equal(snap.includes('@'), false, 'Aucune adresse @ ne doit fuiter dans le snapshot');
    assert.ok(snap.includes('# BASE METIER TEMPS REEL VP EXPERTISE'));
    assert.ok(snap.includes('## BILAN CA & COMPTA PAR ANNEE'));
    assert.ok(snap.includes('## PORTFEUILLE MISSIONS ACTIVES COMPLET'));
    assert.ok(snap.includes('## RESUME MISSIONS CLOTUREES'));
    assert.ok(snap.includes('## SYNTHESE POINTAGES NON FACTURES PAR DOSSIER'));
    assert.ok(snap.includes('## FACTURES IMPAYEES & 20 DERNIERES FACTURES'));
    assert.ok(snap.includes('## ECHEANCES, DEPLACEMENTS & FRAIS RECENTS'));
    assert.ok(snap.includes('## POINTAGES RECENTS'));
  } finally {
    db.close();
  }
});

test('buildRoccoCompactSnapshot : anonymise @ / IBAN et respecte le plafond 90 KB avec beaucoup de pointages', () => {
  const mem = new Database(':memory:');
  mem.exec(`
    CREATE TABLE missions (
      id TEXT PRIMARY KEY, code TEXT, title TEXT, insurance_client TEXT, insured_party TEXT,
      guarantee_type TEXT, assigned_to TEXT, reception_date TEXT, created_at TEXT, status TEXT,
      is_judicial INTEGER, custom_billing_threshold REAL, next_deadline TEXT, next_action TEXT,
      court_reference TEXT
    );
    CREATE TABLE activities (
      id TEXT PRIMARY KEY, mission_id TEXT, mission_code TEXT, date TEXT, category TEXT,
      label TEXT, hours REAL, total_ht REAL, billable INTEGER, status TEXT, created_at TEXT
    );
    CREATE TABLE expenses (
      id TEXT PRIMARY KEY, mission_id TEXT, mission_code TEXT, date TEXT, category TEXT,
      label TEXT, total_ht REAL, total_ttc REAL, status TEXT, is_refacturable INTEGER, created_at TEXT
    );
    CREATE TABLE invoices (
      id TEXT PRIMARY KEY, invoice_number TEXT, mission_id TEXT, mission_code TEXT,
      client_name TEXT, date TEXT, total_ht REAL, total_ttc REAL, status TEXT, payment_date TEXT
    );
    CREATE TABLE credit_notes (id TEXT PRIMARY KEY, total_ht REAL);
    CREATE TABLE accounting_entries (id TEXT PRIMARY KEY, month TEXT, type TEXT, amount_ht REAL, vat_amount REAL);
    CREATE TABLE travel_orders (id TEXT PRIMARY KEY, mission_code TEXT, destination TEXT, start_date TEXT, end_date TEXT, status TEXT, notes TEXT);
  `);

  mem.prepare(`
    INSERT INTO missions VALUES (
      'm1', 'VP2026TEST', 'Incident contact@client.fr sur FR76 3000 6000 0112 3456 7890 189',
      'AXA test@axa.fr', 'SNCF @depot', 'RC', 'Valentine', '2026-11-01', '2026-11-01T10:00:00Z',
      'en_cours', 0, 3500, '2026-12-20', 'Relancer expert@adverse.com', ''
    )
  `).run();

  const insAct = mem.prepare(`
    INSERT INTO activities VALUES (?, 'm1', 'VP2026TEST', '2026-12-01', 'expertise', ?, 1.5, 285, 1, 'a_facturer', '2026-12-01T10:00:00Z')
  `);
  for (let i = 0; i < 200; i++) {
    insAct.run(`a-${i}`, `Analyse technique lot #${i} pour mail@exemple.org`, );
  }

  const snap = buildRoccoCompactSnapshot(mem, '2026-12-07');
  mem.close();

  assert.equal(snap.includes('@'), false, 'Aucun @ ne doit subsister après sanitisation');
  assert.equal(snap.includes('FR76 3000'), false, 'Aucun IBAN ne doit subsister après sanitisation');
  assert.ok(snap.length <= MAX_ROCCO_SNAPSHOT_CHARS);
});

test('pickPrimaryGeminiError : priorité stricte 401/403 > 429 > 504 > 503 > 500', () => {
  const err401 = Object.assign(new Error('API_KEY_INVALID'), { status: 401 });
  const err429 = Object.assign(new Error('RESOURCE_EXHAUSTED quota exceeded. Please retry in 34.2s'), { status: 429 });
  const err504 = new Error('Timeout Gemini gemini-4-hydrogen (> 25000ms)');
  const err503 = Object.assign(new Error('This model is currently experiencing high demand (UNAVAILABLE)'), { status: 503 });
  const err500 = new Error('Unexpected failure');

  // 429 on primary must NOT be masked by 503 on fallback
  assert.equal(pickPrimaryGeminiError([err429, err503]), err429);
  assert.equal(pickPrimaryGeminiError([err503, err429]), err429);

  // 401 beats 429
  assert.equal(pickPrimaryGeminiError([err429, err401]), err401);
  // 504 beats 503 and 500
  assert.equal(pickPrimaryGeminiError([err500, err503, err504]), err504);
  // 503 beats 500
  assert.equal(pickPrimaryGeminiError([err500, err503]), err503);
});

test('formatRoccoGeminiError : extraction délai retry et distinction quota journalier vs RPM', () => {
  const rpmErr = Object.assign(new Error('429 RESOURCE_EXHAUSTED: Rate limit. Please retry in 34.2s'), { status: 429 });
  const rpmFmt = formatRoccoGeminiError(rpmErr);
  assert.equal(rpmFmt.status, 429);
  assert.equal(rpmFmt.retryable, true);
  assert.ok(rpmFmt.message.includes('35 s'), `Délai attendu dans le message: ${rpmFmt.message}`);

  const dailyErr = Object.assign(new Error('429 RESOURCE_EXHAUSTED: GenerateRequestsPerDayPerProject quota exceeded'), { status: 429 });
  const dailyFmt = formatRoccoGeminiError(dailyErr);
  assert.equal(dailyFmt.status, 429);
  assert.equal(dailyFmt.retryable, false);
  assert.ok(/journalier/i.test(dailyFmt.message));

  const timeoutFmt = formatRoccoGeminiError(new Error('Timeout Gemini gemini-4-hydrogen (> 25000ms)'));
  assert.equal(timeoutFmt.status, 504);
  assert.equal(timeoutFmt.retryable, true);

  const highDemandFmt = formatRoccoGeminiError({ status: 503, message: 'UNAVAILABLE: high demand' });
  assert.equal(highDemandFmt.status, 503);
  assert.equal(highDemandFmt.retryable, true);
  assert.equal(getGeminiStatusCode({ status: 503 }), 503);
});
