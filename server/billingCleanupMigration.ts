import { db } from './db.ts';

export const BILLING_CLEANUP_MIGRATION_KEY = 'migration_billing_cleanup_v1';
export const BILLING_CLEANUP_V2_KEY = 'migration_billing_cleanup_v2';

function getMeta(key: string): string | null {
  const row = db.prepare('SELECT value FROM sync_meta WHERE key = ?').get(key) as { value: string } | undefined;
  return row ? row.value : null;
}

function setMeta(key: string, value: string): void {
  db.prepare('INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, ?)').run(key, value);
}

/**
 * One-time idempotent billing & accounting cleanup migrations:
 *
 * v1:
 * 1. Deletes erroneous invoice 2026-113 (if created on or before 2026-12-12) and releases its
 *    linked activities & expenses back to 'a_facturer', cleans accounting_entries & expertise_operations.
 * 2. Removes spurious 'recette' accounting_entries created at emission time for invoices that have
 *    NEVER been paid (status IN ('emis', 'brouillon') and paid_amount = 0), matching cash-basis accounting.
 * 3. Fixes typo payment_date '2028-06-09' -> '2026-06-09' on invoice 2026-040 (and its split_details).
 * 4. Removes 'analyse,' from unbilled 'Étude de documents, analyse, gestion du dossier' activities.
 *
 * v2:
 * 5. Reconciles invoice 2026-089 (TT club 4 727,11 € HT received 17/09/2026 + BAI RAIL 945,42 € TVA
 *    received 18/11/2026 = 5 672,53 € TTC -> status 'regle') and ensures its 2026-11 accounting entry exists.
 * 6. Generic auto-repair for any other 'regle_partiel' invoice whose paid_amount was overwritten by the
 *    previous non-cumulative payment endpoint (prior recettes + paid_amount ≈ net_payable).
 */
export function ensureBillingCleanup(options?: { markMutation?: boolean }): {
  applied: boolean;
  deleted113: boolean;
  removedSpuriousRecettes: number;
  fixedDates: number;
  cleanedActivityLabels: number;
  repairedPartialInvoices: number;
} {
  const needV1 = getMeta(BILLING_CLEANUP_MIGRATION_KEY) !== '1';
  const needV2 = getMeta(BILLING_CLEANUP_V2_KEY) !== '1';

  if (!needV1 && !needV2) {
    return {
      applied: false,
      deleted113: false,
      removedSpuriousRecettes: 0,
      fixedDates: 0,
      cleanedActivityLabels: 0,
      repairedPartialInvoices: 0,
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
      repairedPartialInvoices: 0,
    };
  }

  let deleted113 = false;
  let removedSpuriousRecettes = 0;
  let fixedDates = 0;
  let cleanedActivityLabels = 0;
  let repairedPartialInvoices = 0;

  const tx = db.transaction(() => {
    if (needV1) {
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
    }

    if (needV2) {
      // 5. Settle invoice 2026-089 (TT club 4 727,11 € HT on 2026-09-17 + BAI RAIL 945,42 € TVA on 2026-11-18 = 5 672,53 € TTC)
      const inv089 = db
        .prepare("SELECT * FROM invoices WHERE invoice_number = '2026-089'")
        .get() as any;
      if (inv089 && Math.abs(Number(inv089.net_payable || 0) - 5672.53) <= 0.1) {
        const existingRecs089 = db
          .prepare("SELECT * FROM accounting_entries WHERE type = 'recette' AND invoice_number = '2026-089'")
          .all() as any[];

        const hasFirstPart = existingRecs089.some((r) => Math.abs(Number(r.amount_ttc || 0) - 4727.11) <= 0.5);
        if (!hasFirstPart) {
          db.prepare(`
            INSERT INTO accounting_entries (
              id, month, type, piece_number, date, invoice_number, mission_code, object, party,
              amount_ht, vat_rate, vat_amount, amount_ttc, comment
            ) VALUES (?, '2026-09', 'recette', 'R-089-1', '2026-09-17', '2026-089', ?, ?, 'TT club', 4727.11, 0, 0, 4727.11, 'Encaissement partiel HT (Virement)')
          `).run(
            'acc-pay-2026-089-ttclub',
            inv089.mission_code || 'VP2026BF03',
            `Note d'honoraires n° 2026-089`
          );
        }

        const hasSecondPart = existingRecs089.some(
          (r) => Math.abs(Number(r.amount_ttc || 0) - 945.42) <= 1.0 && String(r.date || '') >= '2026-11-01'
        );
        if (!hasSecondPart) {
          db.prepare(`
            INSERT INTO accounting_entries (
              id, month, type, piece_number, date, invoice_number, mission_code, object, party,
              amount_ht, vat_rate, vat_amount, amount_ttc, comment
            ) VALUES (?, '2026-11', 'recette', 'R-089-2', '2026-11-18', '2026-089', ?, ?, 'BAI RAIL', 0, 0.20, 945.42, 945.42, 'Solde TVA encaissé (Virement)')
          `).run(
            'acc-pay-2026-089-bairail',
            inv089.mission_code || 'VP2026BF03',
            `Note d'honoraires n° 2026-089`
          );
        }

        const settledSplits089 = [
          {
            payer_name: 'TT club',
            percentage: 83.3,
            amount_ht: 4727.11,
            amount_ttc: 4727.11,
            paid: true,
            paid_date: '2026-09-17',
          },
          {
            payer_name: 'BAI RAIL',
            percentage: 16.7,
            amount_ht: 0,
            amount_ttc: 945.42,
            paid: true,
            paid_date: '2026-11-18',
          },
        ];

        if (inv089.status !== 'regle' || Math.abs(Number(inv089.paid_amount || 0) - 5672.53) > 0.02) {
          db.prepare(`
            UPDATE invoices
            SET status = 'regle',
                paid_amount = 5672.53,
                payment_date = '2026-11-18',
                payment_method = COALESCE(NULLIF(payment_method, ''), 'Virement'),
                split_details = ?,
                updated_at = datetime('now')
            WHERE id = ?
          `).run(JSON.stringify(settledSplits089), inv089.id);
          repairedPartialInvoices += 1;
        }
      }

      // 6. Generic auto-repair for any OTHER regle_partiel invoice overwritten by the old non-cumulative payment endpoint
      const remainingPartials = db
        .prepare("SELECT * FROM invoices WHERE status = 'regle_partiel' AND invoice_number != '2026-089'")
        .all() as any[];

      for (const inv of remainingPartials) {
        const net = Math.round(Number(inv.net_payable || inv.total_ttc || 0) * 100) / 100;
        const storedPaid = Math.round(Number(inv.paid_amount || 0) * 100) / 100;
        if (net <= 0 || storedPaid <= 0 || storedPaid >= net - 0.02) continue;

        const priorRecs = db
          .prepare("SELECT * FROM accounting_entries WHERE type = 'recette' AND invoice_number = ? ORDER BY date ASC")
          .all(inv.invoice_number) as any[];
        if (priorRecs.length === 0) continue;

        const sumPrior = Math.round(priorRecs.reduce((s, r) => s + Number(r.amount_ttc || 0), 0) * 100) / 100;
        const maxPriorDate = String(priorRecs[priorRecs.length - 1]?.date || '');
        const invPayDate = String(inv.payment_date || '');

        // Detect overwrite pattern: payment_date is strictly newer than the last recorded recette,
        // and sumPrior + storedPaid settles the invoice within 1 € (covers rounding like 945 vs 945.42).
        if (invPayDate && maxPriorDate && invPayDate > maxPriorDate && Math.abs((sumPrior + storedPaid) - net) <= 1.0) {
          const exactBalance = Math.round((net - sumPrior) * 100) / 100;
          const vatRate = Number.isFinite(Number(inv.vat_rate)) ? Number(inv.vat_rate) : 0.20;
          const recHT = Math.round((exactBalance / (1 + vatRate)) * 100) / 100;
          const recVat = Math.round((exactBalance - recHT) * 100) / 100;
          const payMonth = invPayDate.slice(0, 7);

          db.prepare(`
            INSERT INTO accounting_entries (
              id, month, type, piece_number, date, invoice_number, mission_code, object, party,
              amount_ht, vat_rate, vat_amount, amount_ttc, comment
            ) VALUES (?, ?, 'recette', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(
            `acc-pay-${inv.invoice_number}-repaired`,
            payMonth,
            `R-${String(inv.invoice_number).split('-')[1] || inv.invoice_number}`,
            invPayDate,
            inv.invoice_number,
            inv.mission_code,
            `Note d'honoraires n° ${inv.invoice_number}`,
            inv.client_name,
            recHT,
            vatRate,
            recVat,
            exactBalance,
            `Solde encaissé (${inv.payment_method || 'Virement'})`
          );

          let updatedSplits: string | null = inv.split_details;
          if (inv.split_details) {
            try {
              const parsed = JSON.parse(inv.split_details);
              if (Array.isArray(parsed)) {
                updatedSplits = JSON.stringify(
                  parsed.map((sp: any) => ({ ...sp, paid: true, paid_date: sp.paid_date || invPayDate }))
                );
              }
            } catch {}
          }

          db.prepare(`
            UPDATE invoices
            SET status = 'regle',
                paid_amount = ?,
                split_details = ?,
                updated_at = datetime('now')
            WHERE id = ?
          `).run(net, updatedSplits, inv.id);
          repairedPartialInvoices += 1;
        }
      }

      setMeta(BILLING_CLEANUP_V2_KEY, '1');
    }

    if (options?.markMutation) {
      const prevCounter = Number(getMeta('mutation_counter') || '0');
      setMeta('mutation_counter', String(prevCounter + 1));
      setMeta('last_local_mutation_at', new Date().toISOString());
    }
  });

  tx();
  console.log(
    `[BillingCleanup] Applied: deleted113=${deleted113}, removedSpuriousRecettes=${removedSpuriousRecettes}, fixedDates=${fixedDates}, cleanedActivityLabels=${cleanedActivityLabels}, repairedPartialInvoices=${repairedPartialInvoices}`
  );
  return {
    applied: true,
    deleted113,
    removedSpuriousRecettes,
    fixedDates,
    cleanedActivityLabels,
    repairedPartialInvoices,
  };
}
