import type Database from 'better-sqlite3';
import { db } from './db.ts';

export const CLEAN_BILLING_ADDRESSES_MIGRATION_KEY = 'migration_clean_billing_addresses_v1';

const GLUED_ADDRESS_REPLACEMENTS: ReadonlyArray<readonly [string, string]> = [
  [
    'BAI RAIL SASGare Maritime29680 Roscoff\u00a0VAT No. FR05918767443',
    'BAI RAIL SAS\nGare Maritime\n29680 Roscoff\nVAT No. FR05918767443',
  ],
  [
    'BAI RAIL SASGare Maritime29680 Roscoff VAT No. FR05918767443',
    'BAI RAIL SAS\nGare Maritime\n29680 Roscoff\nVAT No. FR05918767443',
  ],
  [
    'NOVATRANS, 10 rue VandrezanneTour Onyx - CS 9139775634 PARIS cedex 13',
    'NOVATRANS\n10 rue Vandrezanne\nTour Onyx - CS 91397\n75634 PARIS cedex 13',
  ],
  [
    'WAKAM, 120-122 rue Réaumur75002 PARIS',
    'WAKAM\n120-122 rue Réaumur\n75002 PARIS',
  ],
  [
    'APROPORTPort de Mâcon437 rue de la Grosne71000 Mâcon',
    'APROPORT\nPort de Mâcon\n437 rue de la Grosne\n71000 Mâcon',
  ],
  [
    'EUROPORTE France, Comptabilité fournisseursBP8002462101 CALAIS',
    'EUROPORTE France\nComptabilité fournisseurs\nBP80024\n62101 CALAIS',
  ],
  [
    'NAVILAND CARGO, 26,\u00a0quai Charles-Pasqua92300 Levallois-Perret',
    'NAVILAND CARGO\n26, quai Charles-Pasqua\n92300 Levallois-Perret',
  ],
  [
    'NAVILAND CARGO, 26, quai Charles-Pasqua92300 Levallois-Perret',
    'NAVILAND CARGO\n26, quai Charles-Pasqua\n92300 Levallois-Perret',
  ],
  [
    'AXA FranceSinistres RC Entreprise MatérielRégion Nord-EstTsa 9111169836 SAINT PRIEST Cedex 9',
    'AXA France\nSinistres RC Entreprise Matériel\nRégion Nord-Est\nTSA 91111\n69836 SAINT PRIEST Cedex 9',
  ],
  [
    'EUROPORTE France, 11 Parvis de RotterdamTour LillEuropeCS 30 00459 777 – Lille',
    'EUROPORTE France\n11 Parvis de Rotterdam\nTour LillEurope\nCS 30 004\n59777 Lille',
  ],
  [
    'AXA France IARD, 313 Terrasses de l’arche92727 NANTERRE Cedex',
    'AXA France IARD\n313 Terrasses de l’arche\n92727 NANTERRE Cedex',
  ],
  [
    "AXA France IARD, 313 Terrasses de l'arche92727 NANTERRE Cedex",
    "AXA France IARD\n313 Terrasses de l'arche\n92727 NANTERRE Cedex",
  ],
  [
    'MAAF Assurances, Chauray79036 NIORT Cedex 9',
    'MAAF Assurances\nChauray\n79036 NIORT Cedex 9',
  ],
];

function completeAxaXlMajungaAddress(raw: string): string | null {
  const value = String(raw || '').trim();
  if (!value) return null;
  const lower = value.toLowerCase();
  if (!lower.includes('tour majunga') || !lower.includes('6 place de la pyramide')) {
    return null;
  }
  if (/92\s?800|puteaux/i.test(value)) {
    return null;
  }
  return `${value.replace(/[,\s]+$/, '')}, 92800 PUTEAUX`;
}

function getMeta(targetDb: Database.Database, key: string): string | null {
  const row = targetDb.prepare('SELECT value FROM sync_meta WHERE key = ?').get(key) as
    | { value: string }
    | undefined;
  return row ? row.value : null;
}

function setMeta(targetDb: Database.Database, key: string, value: string): void {
  targetDb.prepare('INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, ?)').run(key, value);
}

/**
 * Migration idempotente exécutée au démarrage / après hydratation Firestore :
 * - Complète « 92800 PUTEAUX » sur les adresses AXA XL Tour Majunga incomplètes
 *   (dossiers, annuaire client et factures brouillon/émises).
 * - Nettoie les adresses collées lors de l'import Excel historique.
 */
export function ensureCleanBillingAddresses(options?: {
  markMutation?: boolean;
  database?: Database.Database;
}): {
  applied: boolean;
  updatedMissions: number;
  updatedDirectory: number;
  updatedInvoices: number;
} {
  const targetDb = options?.database ?? db;

  if (getMeta(targetDb, CLEAN_BILLING_ADDRESSES_MIGRATION_KEY) === '1') {
    return { applied: false, updatedMissions: 0, updatedDirectory: 0, updatedInvoices: 0 };
  }

  const missionsCount = (targetDb.prepare('SELECT COUNT(*) as c FROM missions').get() as { c: number }).c;
  if (missionsCount === 0) {
    return { applied: false, updatedMissions: 0, updatedDirectory: 0, updatedInvoices: 0 };
  }

  let updatedMissions = 0;
  let updatedDirectory = 0;
  let updatedInvoices = 0;

  const tx = targetDb.transaction(() => {
    const replacementMap = new Map<string, string>(GLUED_ADDRESS_REPLACEMENTS);

    const missions = targetDb
      .prepare("SELECT id, billing_address FROM missions WHERE billing_address IS NOT NULL AND trim(billing_address) != ''")
      .all() as Array<{ id: string; billing_address: string }>;
    const updateMissionStmt = targetDb.prepare(
      "UPDATE missions SET billing_address = ?, updated_at = datetime('now') WHERE id = ?"
    );
    for (const m of missions) {
      const nextAddr = replacementMap.get(m.billing_address) ?? completeAxaXlMajungaAddress(m.billing_address);
      if (nextAddr && nextAddr !== m.billing_address) {
        updateMissionStmt.run(nextAddr, m.id);
        updatedMissions++;
      }
    }

    const dirs = targetDb
      .prepare("SELECT id, billing_address FROM client_directory WHERE billing_address IS NOT NULL AND trim(billing_address) != ''")
      .all() as Array<{ id: string; billing_address: string }>;
    const updateDirStmt = targetDb.prepare(
      "UPDATE client_directory SET billing_address = ?, updated_at = datetime('now') WHERE id = ?"
    );
    for (const d of dirs) {
      const nextAddr = replacementMap.get(d.billing_address) ?? completeAxaXlMajungaAddress(d.billing_address);
      if (nextAddr && nextAddr !== d.billing_address) {
        updateDirStmt.run(nextAddr, d.id);
        updatedDirectory++;
      }
    }

    const invoices = targetDb
      .prepare("SELECT id, client_address FROM invoices WHERE status IN ('brouillon', 'emis') AND client_address IS NOT NULL AND trim(client_address) != ''")
      .all() as Array<{ id: string; client_address: string }>;
    const updateInvoiceStmt = targetDb.prepare(
      "UPDATE invoices SET client_address = ?, updated_at = datetime('now') WHERE id = ?"
    );
    for (const inv of invoices) {
      const nextAddr = replacementMap.get(inv.client_address) ?? completeAxaXlMajungaAddress(inv.client_address);
      if (nextAddr && nextAddr !== inv.client_address) {
        updateInvoiceStmt.run(nextAddr, inv.id);
        updatedInvoices++;
      }
    }

    setMeta(targetDb, CLEAN_BILLING_ADDRESSES_MIGRATION_KEY, '1');
    const totalUpdated = updatedMissions + updatedDirectory + updatedInvoices;
    if (options?.markMutation && totalUpdated > 0) {
      const prevCounter = Number(getMeta(targetDb, 'mutation_counter') || '0');
      setMeta(targetDb, 'mutation_counter', String(prevCounter + 1));
      setMeta(targetDb, 'last_local_mutation_at', new Date().toISOString());
    }
  });

  tx();
  if (updatedMissions + updatedDirectory + updatedInvoices > 0) {
    console.log(
      `[AddressCleanup] Normalized addresses (missions=${updatedMissions}, directory=${updatedDirectory}, invoices=${updatedInvoices}).`
    );
  }
  return { applied: true, updatedMissions, updatedDirectory, updatedInvoices };
}
