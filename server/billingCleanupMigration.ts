import { db } from './db.ts';

export const BILLING_CLEANUP_MIGRATION_KEY = 'migration_billing_cleanup_v1';

function getMeta(key: string): string | null {
  const row = db.prepare('SELECT value FROM sync_meta WHERE key = ?').get(key) as { value: string } | undefined;
  return row ? row.value : null;
}

function setMeta(key: string, value: string): void {
  db.prepare('INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, ?)').run(key, value);
}

/**
 * One-time idempotent billing & accounting cleanup migration:
 * 1. Deletes erroneous invoice 2026-113 (if created on or before 2026-12-12) and releases its
 *    linked activities & expenses back to 'a_facturer', cleans accounting_entries & expertise_operations.
 * 2. Removes spurious 'recette' accounting_entries created at emission time for invoices that have
 *    NEVER been paid (status IN ('emis', 'brouillon') and paid_amount = 0), matching cash-basis accounting.
 * 3. Fixes typo payment_date '2028-06-09' -> '2026-06-09' on invoice 2026-040 (and its split_details).
 * 4. Removes 'analyse,' from unbilled 'Étude de documents, analyse, gestion du dossier' activities.
 */
export function ensureBillingCleanup(options?: { markMutation?: boolean }): {
  applied: boolean;
  deleted113: boolean;
  removedSpuriousRecettes: number;
  fixedDates: number;
  cleanedActivityLabels: number;
} {
  if (getMeta(BILLING_CLEANUP_MIGRATION_KEY) === '1') {
    return {
      applied: false,
      deleted113: false,
      removedSpuriousRecettes: 0,
      fixedDates: 0,
      cleanedActivityLabels: 0,
    };
  }

  const missionsCount = (db.prepare('SELECT COUNT(*) as c FROM missions').get() as { c: number }).c;
  if (missionsCount === 0) {
    return {
      applied: false,
      deleted113: false,
      removedSpuriousRecettes: 0,
      fixedDates: 0,
      cleanedActivityLabels: 0,
    };
  }

  let deleted113 = false;
  let removedSpuriousRecettes = 0;
  let fixedDates = 0;
  let cleanedActivityLabels = 0;

  const tx = db.transaction(() => {
    // 1. Delete erroneous invoice 2026-113 if present (and from <= 2026-12-12 so a future re-issued 2026-113 is safe)
    const inv113 = db
      .prepare("SELECT * FROM invoices WHERE invoice_number = '2026-113'")
      .get() as any;
    if (inv113 && (!inv113.date || String(inv113.date) <= '2026-12-12')) {
      db.prepare("UPDATE activities SET status = 'a_facturer', invoice_id = NULL WHERE invoice_id = ?").run(inv113.id);
      db.prepare("UPDATE expenses SET status = 'a_facturer', invoice_id = NULL WHERE invoice_id = ?").run(inv113.id);
      db.prepare('DELETE FROM invoice_lines WHERE invoice_id = ?').run(inv113.id);
      db.prepare('DELETE FROM credit_notes WHERE original_invoice_id = ?').run(inv113.id);
      db.prepare('DELETE FROM accounting_entries WHERE invoice_number = ?').run(inv113.invoice_number);

      // Clean mission expertise_operations entry referencing 2026-113
      const mRow = db
        .prepare('SELECT id, expertise_operations FROM missions WHERE id = ?')
        .get(inv113.mission_id) as { id: string; expertise_operations: string } | undefined;
      if (mRow?.expertise_operations) {
        try {
          const ops = JSON.parse(mRow.expertise_operations);
          if (Array.isArray(ops)) {
            const updatedOps = ops.map((o: any) =>
              o && o.invoice_number === inv113.invoice_number
                ? { ...o, invoice_number: '', invoice_amount_ht: null, invoice_date: '' }
                : o
            );
            db.prepare('UPDATE missions SET expertise_operations = ? WHERE id = ?').run(
              JSON.stringify(updatedOps),
              mRow.id
            );
          }
        } catch {}
      }

      db.prepare('DELETE FROM invoices WHERE id = ?').run(inv113.id);
      deleted113 = true;
    }

    // 2. Remove spurious emission-time recette entries (id = 'acc-<invoice_number>') for UNPAID invoices
    const spuriousDel = db
      .prepare(`
        DELETE FROM accounting_entries
        WHERE type = 'recette'
          AND id LIKE 'acc-20%'
          AND invoice_number IN (
            SELECT invoice_number FROM invoices
            WHERE status IN ('emis', 'brouillon') AND COALESCE(paid_amount, 0) <= 0.01
          )
      `)
      .run();
    removedSpuriousRecettes = spuriousDel.changes;

    // 3. Fix typo year '2028-06-09' -> '2026-06-09' on invoice 2026-040
    const inv040 = db
      .prepare("SELECT id, payment_date, split_details FROM invoices WHERE invoice_number = '2026-040'")
      .get() as { id: string; payment_date: string | null; split_details: string | null } | undefined;
    if (inv040) {
      let changed = false;
      let newPayDate = inv040.payment_date;
      let newSplits = inv040.split_details;
      if (newPayDate === '2028-06-09') {
        newPayDate = '2026-06-09';
        changed = true;
      }
      if (newSplits && newSplits.includes('2028-06-09')) {
        newSplits = newSplits.replace(/2028-06-09/g, '2026-06-09');
        changed = true;
      }
      if (changed) {
        db.prepare('UPDATE invoices SET payment_date = ?, split_details = ? WHERE id = ?').run(
          newPayDate,
          newSplits,
          inv040.id
        );
        fixedDates += 1;
      }
    }

    // 4. Clean 'Étude de documents, analyse, gestion du dossier' -> 'Étude de documents, gestion du dossier' on unbilled activities
    const actUpd = db
      .prepare(`
        UPDATE activities
        SET label = 'Étude de documents, gestion du dossier'
        WHERE status = 'a_facturer'
          AND label = 'Étude de documents, analyse, gestion du dossier'
      `)
      .run();
    cleanedActivityLabels = actUpd.changes;

    setMeta(BILLING_CLEANUP_MIGRATION_KEY, '1');
    if (options?.markMutation) {
      const prevCounter = Number(getMeta('mutation_counter') || '0');
      setMeta('mutation_counter', String(prevCounter + 1));
      setMeta('last_local_mutation_at', new Date().toISOString());
    }
  });

  tx();
  console.log(
    `[BillingCleanup] Applied: deleted113=${deleted113}, removedSpuriousRecettes=${removedSpuriousRecettes}, fixedDates=${fixedDates}, cleanedActivityLabels=${cleanedActivityLabels}`
  );
  return {
    applied: true,
    deleted113,
    removedSpuriousRecettes,
    fixedDates,
    cleanedActivityLabels,
  };
}
