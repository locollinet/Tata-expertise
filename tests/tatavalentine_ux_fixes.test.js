import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

import { QUICK_HOURS_PRESETS } from '../shared/hoursPresets.ts';
import { formatClientAddressLines, hasMissingPostalCode } from '../shared/addressFormat.ts';
import { isInvoiceOverdue4Months } from '../shared/invoiceUtils.ts';
import {
  ensureCleanBillingAddresses,
  CLEAN_BILLING_ADDRESSES_MIGRATION_KEY,
} from '../server/addressCleanupMigration.ts';

test('QUICK_HOURS_PRESETS contient exactement les 8 durées standard (15m à 2h) et est importé dans les 4 vues', () => {
  assert.deepEqual(
    QUICK_HOURS_PRESETS.map((p) => [p.label, p.val]),
    [
      ['15m', '0.25'],
      ['30m', '0.5'],
      ['3/4h', '0.75'],
      ['1h', '1'],
      ['1,25h', '1.25'],
      ['1,5h', '1.5'],
      ['1,75h', '1.75'],
      ['2h', '2'],
    ]
  );

  const files = [
    'src/components/QuickAddModal.tsx',
    'src/components/WeeklyTimesheetGrid.tsx',
    'src/components/MonthlyAnnualTimesheetGrid.tsx',
    'src/views/PointagesView.tsx',
  ];
  for (const rel of files) {
    const src = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
    assert.ok(src.includes('QUICK_HOURS_PRESETS'), `${rel} doit importer QUICK_HOURS_PRESETS`);
    assert.ok(!/const QUICK_HOURS\s*=/.test(src), `${rel} ne doit plus définir QUICK_HOURS localement`);
    assert.ok(!src.includes("['0.5', '1', '1.5', '2']"), `${rel} ne doit plus contenir ['0.5', '1', '1.5', '2']`);
  }
});

test('formatClientAddressLines et hasMissingPostalCode gèrent espaces insécables et adresses collées', () => {
  assert.deepEqual(
    formatClientAddressLines('AXA XL', 'Tour Majunga, La Défense 9, 6 Place de la pyramide, 92\u00a0800 PUTEAUX'),
    ['AXA XL', 'Tour Majunga', 'La Défense 9', '6 Place de la pyramide', '92 800 PUTEAUX']
  );

  assert.deepEqual(
    formatClientAddressLines('NOVATRANS', 'NOVATRANS, 10 rue VandrezanneTour Onyx - CS 9139775634 PARIS cedex 13'),
    ['NOVATRANS', '10 rue VandrezanneTour Onyx - CS 91397', '75634 PARIS cedex 13']
  );

  assert.deepEqual(
    formatClientAddressLines('EUROPORTE France', 'EUROPORTE France, Comptabilité fournisseursBP8002462101 CALAIS'),
    ['EUROPORTE France', 'Comptabilité fournisseursBP80024', '62101 CALAIS']
  );

  assert.deepEqual(
    formatClientAddressLines(
      'AXA France',
      'AXA FranceSinistres RC Entreprise MatérielRégion Nord-EstTsa 9111169836 SAINT PRIEST Cedex 9'
    ),
    ['AXA France', 'AXA FranceSinistres RC Entreprise MatérielRégion Nord-EstTsa 91111', '69836 SAINT PRIEST Cedex 9']
  );

  assert.deepEqual(
    formatClientAddressLines(
      'EUROPORTE France',
      'EUROPORTE France, 11 Parvis de RotterdamTour LillEuropeCS 30 00459 777 – Lille'
    ),
    ['EUROPORTE France', '11 Parvis de RotterdamTour LillEuropeCS 30 004', '59 777 – Lille']
  );

  assert.deepEqual(
    formatClientAddressLines('BRITTANY FERRIES', 'BRITTANY FERRIES, Port du Bloscon, CS 60 072, 29688 Roscoff Cedex'),
    ['BRITTANY FERRIES', 'Port du Bloscon', 'CS 60 072', '29688 Roscoff Cedex']
  );

  assert.deepEqual(
    formatClientAddressLines('WAKAM', 'WAKAM, 120-122 rue Réaumur75002 PARIS'),
    ['WAKAM', '120-122 rue Réaumur', '75002 PARIS']
  );

  assert.equal(hasMissingPostalCode('AXA XL, Tour Majunga, La Défense 9, 6 Place de la pyramide'), true);
  assert.equal(hasMissingPostalCode(''), false);
  assert.equal(hasMissingPostalCode('20 RUE EUGENE RUPPERT, L-2453 LUXEMBOURG'), false);
  assert.equal(hasMissingPostalCode('Tour Majunga, 92\u00a0800 PUTEAUX'), false);
  assert.equal(hasMissingPostalCode('120-122 rue Réaumur75002 PARIS'), false);
});

test('ensureCleanBillingAddresses complète AXA XL, nettoie les adresses collées et reste idempotente', () => {
  const memDb = new Database(':memory:');
  memDb.exec(`
    CREATE TABLE missions (
      id TEXT PRIMARY KEY,
      billing_address TEXT,
      updated_at TEXT
    );
    CREATE TABLE client_directory (
      id TEXT PRIMARY KEY,
      billing_address TEXT,
      updated_at TEXT
    );
    CREATE TABLE invoices (
      id TEXT PRIMARY KEY,
      client_address TEXT,
      status TEXT,
      updated_at TEXT
    );
    CREATE TABLE sync_meta (
      key TEXT PRIMARY KEY,
      value TEXT
    );
  `);

  memDb
    .prepare('INSERT INTO missions (id, billing_address) VALUES (?, ?), (?, ?), (?, ?)')
    .run(
      'm1',
      'AXA XL, Tour Majunga, La Défense 9, 6 Place de la pyramide',
      'm2',
      'WAKAM, 120-122 rue Réaumur75002 PARIS',
      'm3',
      'NOVATRANS, 10 rue VandrezanneTour Onyx - CS 9139775634 PARIS cedex 13'
    );
  memDb
    .prepare('INSERT INTO client_directory (id, billing_address) VALUES (?, ?)')
    .run('c1', 'AXA XL, Tour Majunga, La Défense 9, 6 Place de la pyramide');
  memDb
    .prepare('INSERT INTO invoices (id, client_address, status) VALUES (?, ?, ?), (?, ?, ?)')
    .run(
      'inv-open',
      'AXA XL, Tour Majunga, La Défense 9, 6 Place de la pyramide',
      'emis',
      'inv-paid',
      'AXA XL, Tour Majunga, La Défense 9, 6 Place de la pyramide',
      'regle'
    );

  const firstRun = ensureCleanBillingAddresses({ markMutation: true, database: memDb });
  assert.equal(firstRun.applied, true);
  assert.equal(firstRun.updatedMissions, 3);
  assert.equal(firstRun.updatedDirectory, 1);
  assert.equal(firstRun.updatedInvoices, 1);

  const m1 = memDb.prepare('SELECT billing_address FROM missions WHERE id = ?').get('m1');
  assert.equal(m1.billing_address, 'AXA XL, Tour Majunga, La Défense 9, 6 Place de la pyramide, 92800 PUTEAUX');
  const m2 = memDb.prepare('SELECT billing_address FROM missions WHERE id = ?').get('m2');
  assert.equal(m2.billing_address, 'WAKAM\n120-122 rue Réaumur\n75002 PARIS');
  const invPaid = memDb.prepare('SELECT client_address FROM invoices WHERE id = ?').get('inv-paid');
  assert.equal(invPaid.client_address, 'AXA XL, Tour Majunga, La Défense 9, 6 Place de la pyramide');

  const sentinel = memDb.prepare('SELECT value FROM sync_meta WHERE key = ?').get(CLEAN_BILLING_ADDRESSES_MIGRATION_KEY);
  assert.equal(sentinel.value, '1');

  const secondRun = ensureCleanBillingAddresses({ markMutation: true, database: memDb });
  assert.equal(secondRun.applied, false);
  assert.equal(secondRun.updatedMissions, 0);
  memDb.close();
});

test('Tous les appels syncComptaFileToMac dans les vues/modales passent nativeOnly: true', () => {
  const files = [
    'src/components/QuickAddModal.tsx',
    'src/views/ComptaView.tsx',
    'src/views/TodayView.tsx',
    'src/components/AIAssistantDrawer.tsx',
    'src/views/BillingView.tsx',
    'src/views/MissionDetailView.tsx',
  ];

  for (const rel of files) {
    const src = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
    const matches = [...src.matchAll(/syncComptaFileToMac\(\{([\s\S]*?)\}\)/g)];
    for (const m of matches) {
      assert.ok(
        m[1].includes('nativeOnly: true'),
        `${rel} contient un appel syncComptaFileToMac sans nativeOnly: true`
      );
    }
  }
});

test('isInvoiceOverdue4Months gère statuts et seuils calendaires exactement', () => {
  const ref = new Date('2026-12-11T10:00:00Z');
  assert.equal(isInvoiceOverdue4Months({ status: 'emis', date: '2026-08-11' }, ref), true);
  assert.equal(isInvoiceOverdue4Months({ status: 'regle_partiel', date: '2026-07-28' }, ref), true);
  assert.equal(isInvoiceOverdue4Months({ status: 'emis', date: '2026-08-12' }, ref), false);
  assert.equal(isInvoiceOverdue4Months({ status: 'regle', date: '2022-08-12' }, ref), false);
  assert.equal(isInvoiceOverdue4Months({ status: 'brouillon', date: '2025-01-01' }, ref), false);
  assert.equal(isInvoiceOverdue4Months({ status: 'annule', date: '2025-01-01' }, ref), false);
});
