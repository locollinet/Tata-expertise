export const MAX_ROCCO_SNAPSHOT_CHARS = 90_000;

function sanitizeField(val: unknown, maxLen = 80): string {
  if (val === null || val === undefined) return '';
  let str = String(val)
    // Redact any email addresses or stray '@'
    .replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, '[email]')
    .replace(/@/g, '[at]')
    // Redact IBAN-like patterns (e.g. FR76 ....)
    .replace(/\b[A-Z]{2}\d{2}(?:[\s-]?[A-Z0-9]{4}){3,7}(?:[\s-]?[A-Z0-9]{1,4})?\b/g, '[iban]')
    .replace(/[\r\n\t|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (maxLen > 0 && str.length > maxLen) {
    str = `${str.slice(0, maxLen - 1)}…`;
  }
  return str;
}

function fmtNum(n: unknown, decimals = 2): string {
  const num = Number(n || 0);
  if (!Number.isFinite(num)) return '0';
  const factor = 10 ** decimals;
  const rounded = Math.round(num * factor) / factor;
  return rounded.toFixed(decimals).replace(/\.00$/, '');
}

function daysBetweenIso(fromIso: string | null | undefined, toIso: string): string {
  if (!fromIso || !/^\d{4}-\d{2}-\d{2}/.test(fromIso)) return 'N/A';
  const t1 = Date.parse(`${fromIso.slice(0, 10)}T00:00:00Z`);
  const t2 = Date.parse(`${toIso.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(t1) || !Number.isFinite(t2)) return 'N/A';
  const diff = Math.floor((t2 - t1) / 86_400_000);
  return diff >= 0 ? String(diff) : '0';
}

function formatNatureCompact(r: any): string {
  const segs: string[] = [];
  if (Number(r.expertise_hours) > 0) segs.push(`${fmtNum(r.expertise_hours)}h Exp`);
  if (Number(r.travel_hours) > 0) segs.push(`${fmtNum(r.travel_hours)}h Trajet`);
  if (Number(r.visio_hours) > 0) segs.push(`${fmtNum(r.visio_hours)}h Visio`);
  if (Number(r.assure_hours) > 0) segs.push(`${fmtNum(r.assure_hours)}h Assuré`);
  if (Number(r.redaction_hours) > 0) segs.push(`${fmtNum(r.redaction_hours)}h Rédac`);
  if (Number(r.etude_hours) > 0) segs.push(`${fmtNum(r.etude_hours)}h Étude`);
  return segs.join(' / ') || '-';
}

export function buildRoccoCompactSnapshot(db: any, todayIso: string): string {
  const statusRows = db
    .prepare('SELECT status, COUNT(*) as c FROM missions GROUP BY status')
    .all() as Array<{ status: string; c: number }>;
  let totalMissions = 0;
  let closedMissions = 0;
  for (const r of statusRows) {
    totalMissions += Number(r.c || 0);
    if (r.status === 'cloture') closedMissions += Number(r.c || 0);
  }
  const activeMissions = totalMissions - closedMissions;
  const missionCols = new Set(
    (db.prepare('PRAGMA table_info(missions)').all() as Array<{ name: string }>).map((c) => c.name)
  );
  const judicialExpr = missionCols.has('is_judicial')
    ? "is_judicial = 1 OR (court_reference IS NOT NULL AND court_reference != '')"
    : "(court_reference IS NOT NULL AND court_reference != '')";
  const thresholdExpr = missionCols.has('custom_billing_threshold')
    ? 'COALESCE(m.custom_billing_threshold, 3500)'
    : '3500';
  const assignedSelect = missionCols.has('assigned_to') ? 'm.assigned_to' : "'Valentine' as assigned_to";
  const isJudicialSelect = missionCols.has('is_judicial') ? 'm.is_judicial' : '0 as is_judicial';

  const judicialCount = (
    db.prepare(`SELECT COUNT(*) as c FROM missions WHERE ${judicialExpr}`).get() as { c: number }
  ).c;
  const totalActivitiesCount = (
    db.prepare('SELECT COUNT(*) as c FROM activities').get() as { c: number }
  ).c;

  const creditNotesStats = db
    .prepare('SELECT COUNT(*) as c, ROUND(COALESCE(SUM(total_ht), 0), 2) as total_ht FROM credit_notes')
    .get() as { c: number; total_ht: number };

  const invoiceCols = new Set(
    (db.prepare('PRAGMA table_info(invoices)').all() as Array<{ name: string }>).map((c) => c.name)
  );
  const accCols = new Set(
    (db.prepare('PRAGMA table_info(accounting_entries)').all() as Array<{ name: string }>).map((c) => c.name)
  );
  const remainingExpr = (alias = '') => {
    const p = alias ? `${alias}.` : '';
    const netExpr = invoiceCols.has('net_payable') ? `COALESCE(${p}net_payable, ${p}total_ttc)` : `${p}total_ttc`;
    const paidExpr = invoiceCols.has('paid_amount') ? `COALESCE(${p}paid_amount, 0)` : '0';
    return `MAX(0, ${netExpr} - ${paidExpr})`;
  };
  const paidSelect = (alias = '') => (invoiceCols.has('paid_amount') ? `${alias ? `${alias}.` : ''}paid_amount` : '0 as paid_amount');
  const netSelect = (alias = '') => (invoiceCols.has('net_payable') ? `${alias ? `${alias}.` : ''}net_payable` : `${alias ? `${alias}.` : ''}total_ttc as net_payable`);

  // 1. CA & Compta par année (hors brouillons et annulées)
  const draftsCount = (
    db.prepare("SELECT COUNT(*) as c FROM invoices WHERE status = 'brouillon'").get() as { c: number }
  ).c;

  const invoicesByYear = db
    .prepare(`
      SELECT SUBSTR(date, 1, 4) as year,
             COUNT(*) as inv_count,
             ROUND(COALESCE(SUM(total_ht), 0), 2) as total_ht,
             SUM(CASE WHEN status IN ('emis', 'regle_partiel') THEN 1 ELSE 0 END) as unpaid_count,
             ROUND(COALESCE(SUM(CASE WHEN status IN ('emis', 'regle_partiel') THEN ${remainingExpr()} ELSE 0 END), 0), 2) as unpaid_ttc
      FROM invoices
      WHERE status NOT IN ('annule', 'brouillon') AND date IS NOT NULL AND LENGTH(date) >= 4
      GROUP BY year
      ORDER BY year ASC
    `)
    .all() as any[];

  const accountingByYear = db
    .prepare(`
      SELECT SUBSTR(month, 1, 4) as year,
             COUNT(*) as entries_count,
             ROUND(COALESCE(SUM(CASE WHEN type = 'recette' THEN amount_ht ELSE 0 END), 0), 2) as recettes_ht,
             ROUND(COALESCE(SUM(CASE WHEN type = 'depense' THEN amount_ht ELSE 0 END), 0), 2) as depenses_ht,
             ROUND(COALESCE(SUM(CASE WHEN type = 'recette' THEN vat_amount ELSE -vat_amount END), 0), 2) as tva_nette
      FROM accounting_entries
      WHERE month IS NOT NULL AND LENGTH(month) >= 4
      GROUP BY year
      ORDER BY year ASC
    `)
    .all() as any[];

  const yearSet = new Set<string>();
  const invYearMap = new Map<string, any>();
  const accYearMap = new Map<string, any>();
  for (const r of invoicesByYear) {
    if (r.year) {
      yearSet.add(r.year);
      invYearMap.set(r.year, r);
    }
  }
  for (const r of accountingByYear) {
    if (r.year) {
      yearSet.add(r.year);
      accYearMap.set(r.year, r);
    }
  }
  const sortedYears = Array.from(yearSet).sort();
  const totalInvoicesAll = invoicesByYear.reduce((s, r) => s + Number(r.inv_count || 0), 0);

  const topClientsAll = db
    .prepare(`
      SELECT COALESCE(NULLIF(NULLIF(TRIM(i.client_name), ''), 'Client'), NULLIF(TRIM(m.insurance_client), ''), 'Non renseigné') as client,
             COUNT(DISTINCT i.mission_id) as dossiers_count,
             COUNT(*) as inv_count,
             ROUND(COALESCE(SUM(i.total_ht), 0), 2) as total_ht
      FROM invoices i
      LEFT JOIN missions m ON i.mission_id = m.id
      WHERE i.status NOT IN ('annule', 'brouillon')
      GROUP BY client
      ORDER BY total_ht DESC
      LIMIT 15
    `)
    .all() as any[];

  // Calcul des factures en retard > 4 mois (hors brouillons & annulées)
  const cutoffDateObj = new Date(`${todayIso.slice(0, 10)}T00:00:00Z`);
  cutoffDateObj.setUTCMonth(cutoffDateObj.getUTCMonth() - 4);
  const overdueCutoffIso = cutoffDateObj.toISOString().slice(0, 10);
  const overdue4mStats = db
    .prepare(`
      SELECT COUNT(*) as c,
             ROUND(COALESCE(SUM(${remainingExpr()}), 0), 2) as remaining_ttc
      FROM invoices
      WHERE status IN ('emis', 'regle_partiel') AND date IS NOT NULL AND date <= ?
    `)
    .get(overdueCutoffIso) as { c: number; remaining_ttc: number };

  const headerLines = [
    `# BASE METIER TEMPS REEL VP EXPERTISE (Valentine Pecheux)`,
    `date_jour=${todayIso} | dossiers_total=${totalMissions} | actifs=${activeMissions} | clotures=${closedMissions} | judiciaires=${judicialCount} | factures_emises=${totalInvoicesAll} | brouillons=${draftsCount} | retards_plus_4m=${overdue4mStats.c} (${fmtNum(overdue4mStats.remaining_ttc)}€) | avoirs=${creditNotesStats.c} (${fmtNum(creditNotesStats.total_ht)}€ HT) | pointages_total=${totalActivitiesCount}`,
  ];

  // Synthèse compta mensuelle (3 derniers mois — comptabilité à l'encaissement)
  const accTtcExpr = accCols.has('amount_ttc') ? 'amount_ttc' : '(COALESCE(amount_ht, 0) + COALESCE(vat_amount, 0))';
  const accInvCountExpr = accCols.has('invoice_number')
    ? "COUNT(DISTINCT CASE WHEN type = 'recette' AND invoice_number IS NOT NULL AND invoice_number != '' THEN invoice_number END)"
    : '0';
  const accJustifCountExpr = accCols.has('receipt_filename')
    ? "SUM(CASE WHEN type = 'depense' AND receipt_filename IS NOT NULL AND receipt_filename != '' THEN 1 ELSE 0 END)"
    : '0';

  const currentMonthIso = todayIso.slice(0, 7);
  const recentComptaMonths = db
    .prepare(`
      SELECT month,
             ROUND(COALESCE(SUM(CASE WHEN type = 'recette' THEN ${accTtcExpr} ELSE 0 END), 0), 2) as recettes_ttc,
             ROUND(COALESCE(SUM(CASE WHEN type = 'depense' THEN ${accTtcExpr} ELSE 0 END), 0), 2) as depenses_ttc,
             ROUND(COALESCE(SUM(CASE WHEN type = 'recette' THEN vat_amount ELSE -vat_amount END), 0), 2) as tva_nette,
             ${accInvCountExpr} as factures_encaissees,
             SUM(CASE WHEN type = 'depense' THEN 1 ELSE 0 END) as depenses_nb,
             ${accJustifCountExpr} as justifs_joints
      FROM accounting_entries
      WHERE month IS NOT NULL AND LENGTH(month) = 7 AND month <= ?
      GROUP BY month
      ORDER BY month DESC
      LIMIT 3
    `)
    .all(currentMonthIso) as any[];

  const missingOrderPrefix = accCols.has('recurring_expense_id')
    ? 'CASE WHEN recurring_expense_id IS NULL THEN 0 ELSE 1 END, '
    : '';
  const missingReceiptEntries = accCols.has('receipt_filename')
    ? (db
        .prepare(`
          SELECT month, date, mission_code, party, object, ${accTtcExpr} as amount_ttc
          FROM accounting_entries
          WHERE type = 'depense'
            AND (receipt_filename IS NULL OR TRIM(receipt_filename) = '')
            AND month IS NOT NULL AND LENGTH(month) = 7 AND month <= ?
          ORDER BY ${missingOrderPrefix}month DESC, date DESC
          LIMIT 15
        `)
        .all(currentMonthIso) as any[])
    : [];

  const hasSyncMetaTable = (
    db.prepare("SELECT COUNT(*) as c FROM sqlite_master WHERE type = 'table' AND name = 'sync_meta'").get() as { c: number }
  ).c > 0;
  const bankStatementMonths = new Set<string>();
  if (hasSyncMetaTable) {
    const bsRows = db.prepare("SELECT key FROM sync_meta WHERE key LIKE 'bank_statement_%'").all() as Array<{ key: string }>;
    for (const r of bsRows) {
      bankStatementMonths.add(r.key.replace('bank_statement_', ''));
    }
  }

  const caComptaLines = [
    `## BILAN CA & COMPTA PAR ANNEE`,
    `annee | nb_factures | ca_ht | impayes_nb | impayes_solde_ttc | recettes_compta_ht | depenses_compta_ht | tva_nette`,
    ...sortedYears.map((yr) => {
      const iv = invYearMap.get(yr);
      const ac = accYearMap.get(yr);
      return `${yr} | ${iv?.inv_count || 0} | ${fmtNum(iv?.total_ht)} | ${iv?.unpaid_count || 0} | ${fmtNum(iv?.unpaid_ttc)} | ${fmtNum(ac?.recettes_ht)} | ${fmtNum(ac?.depenses_ht)} | ${fmtNum(ac?.tva_nette)}`;
    }),
    `Top 15 mandants (CA HT cumulé): ${
      topClientsAll.map((c) => `${sanitizeField(c.client, 36)}=${fmtNum(c.total_ht)}€(${c.inv_count}f/${c.dossiers_count}d)`).join(' ; ') || 'Aucun'
    }`,
    `## SYNTHESE COMPTA MENSUELLE (3 DERNIERS MOIS — A L'ENCAISSEMENT)`,
    `mois | recettes_ttc | depenses_ttc | tva_nette | factures_encaissees | depenses_nb | justifs_joints | sans_justif | releve_bancaire`,
    ...(recentComptaMonths.length > 0
      ? recentComptaMonths.map((cm) => {
          const depNb = Number(cm.depenses_nb || 0);
          const justifs = Number(cm.justifs_joints || 0);
          const missing = Math.max(0, depNb - justifs);
          return `${cm.month} | ${fmtNum(cm.recettes_ttc)} | ${fmtNum(cm.depenses_ttc)} | ${fmtNum(cm.tva_nette)} | ${cm.factures_encaissees || 0} | ${depNb} | ${justifs} | ${missing} | ${bankStatementMonths.has(cm.month) ? 'oui' : 'non'}`;
        })
      : ['Aucune écriture']),
    ...(missingReceiptEntries.length > 0
      ? [
          `Dépenses récentes sans justificatif (${missingReceiptEntries.length} affichées): ${missingReceiptEntries
            .map(
              (mr) =>
                `${mr.date} [${mr.mission_code ? sanitizeField(mr.mission_code, 16) : 'Cabinet'}] ${sanitizeField(mr.party || mr.object, 28)} (${fmtNum(mr.amount_ttc)}€ TTC)`
            )
            .join(' ; ')}`,
        ]
      : []),
  ];

  // 2. Portefeuille missions actives complet (100% des non-clôturées)
  const activeMissionsRows = db
    .prepare(`
      SELECT m.id, m.code, m.title, m.insurance_client, m.insured_party, m.guarantee_type,
             ${assignedSelect}, m.reception_date, m.created_at, m.status, ${isJudicialSelect},
             ${thresholdExpr} as billing_threshold,
             m.next_deadline, m.next_action,
             COALESCE(inv.billed_ht, 0) as billed_ht,
             COALESCE(act.unbilled_hours, 0) as unbilled_hours,
             COALESCE(act.unbilled_act_ht, 0) as unbilled_act_ht,
             COALESCE(exp.unbilled_exp_ht, 0) as unbilled_exp_ht,
             act_all.last_activity_date
      FROM missions m
      LEFT JOIN (
        SELECT mission_id, ROUND(SUM(total_ht), 2) as billed_ht
        FROM invoices WHERE status NOT IN ('annule', 'brouillon') GROUP BY mission_id
      ) inv ON inv.mission_id = m.id
      LEFT JOIN (
        SELECT mission_id, ROUND(SUM(hours), 2) as unbilled_hours, ROUND(SUM(total_ht), 2) as unbilled_act_ht
        FROM activities WHERE status = 'a_facturer' AND billable = 1 GROUP BY mission_id
      ) act ON act.mission_id = m.id
      LEFT JOIN (
        SELECT mission_id, ROUND(SUM(total_ht), 2) as unbilled_exp_ht
        FROM expenses WHERE status = 'a_facturer' AND is_refacturable = 1 GROUP BY mission_id
      ) exp ON exp.mission_id = m.id
      LEFT JOIN (
        SELECT mission_id, MAX(date) as last_activity_date
        FROM activities GROUP BY mission_id
      ) act_all ON act_all.mission_id = m.id
      WHERE m.status != 'cloture'
      ORDER BY m.reception_date DESC, m.code DESC
    `)
    .all() as any[];

  const activeMissionsLines = [
    `## PORTFEUILLE MISSIONS ACTIVES COMPLET (${activeMissionsRows.length} dossiers)`,
    `code | titre | mandant | assure | garantie | suivi_par | reception | creation | statut | facture_ht | a_facturer_ht | heures_nf | seuil | prochain_delai | prochaine_action | dernier_pointage | jours_inactif`,
    ...activeMissionsRows.map((m) => {
      const toBillHt = Math.round((Number(m.unbilled_act_ht || 0) + Number(m.unbilled_exp_ht || 0)) * 100) / 100;
      const threshold = Number(m.billing_threshold || 3500);
      const palierStr = toBillHt >= threshold ? `${fmtNum(threshold, 0)}(ATTEINT)` : fmtNum(threshold, 0);
      const refDate = m.last_activity_date || m.reception_date || String(m.created_at || '').slice(0, 10);
      const inactiveDays = daysBetweenIso(refDate, todayIso);
      const statusTag = m.is_judicial ? `${m.status}/jud` : m.status;
      return [
        sanitizeField(m.code, 20),
        sanitizeField(m.title, 48),
        sanitizeField(m.insurance_client || '-', 28),
        sanitizeField(m.insured_party || '-', 28),
        sanitizeField(m.guarantee_type || 'RC', 16),
        sanitizeField(m.assigned_to || 'Valentine', 18),
        sanitizeField(m.reception_date || '-', 12),
        sanitizeField(String(m.created_at || '').slice(0, 10) || '-', 12),
        sanitizeField(statusTag, 18),
        fmtNum(m.billed_ht),
        fmtNum(toBillHt),
        fmtNum(m.unbilled_hours),
        palierStr,
        sanitizeField(m.next_deadline || '-', 12),
        sanitizeField(m.next_action || '-', 40),
        sanitizeField(m.last_activity_date || '-', 12),
        inactiveDays,
      ].join(' | ');
    }),
  ];

  // 3. Résumé missions clôturées (par année + mandants principaux + recent closed sample)
  const closedByYear = db
    .prepare(`
      SELECT COALESCE(NULLIF(SUBSTR(m.reception_date, 1, 4), ''), 'N/A') as year,
             COUNT(DISTINCT m.id) as nb_clotures,
             ROUND(COALESCE(SUM(inv.billed_ht), 0), 2) as ca_ht
      FROM missions m
      LEFT JOIN (
        SELECT mission_id, SUM(total_ht) as billed_ht
        FROM invoices WHERE status NOT IN ('annule', 'brouillon') GROUP BY mission_id
      ) inv ON inv.mission_id = m.id
      WHERE m.status = 'cloture'
      GROUP BY year
      ORDER BY year ASC
    `)
    .all() as any[];

  const closedByClient = db
    .prepare(`
      SELECT COALESCE(NULLIF(TRIM(m.insurance_client), ''), 'Non renseigné') as mandant,
             COUNT(DISTINCT m.id) as nb_clotures,
             ROUND(COALESCE(SUM(inv.billed_ht), 0), 2) as ca_ht
      FROM missions m
      LEFT JOIN (
        SELECT mission_id, SUM(total_ht) as billed_ht
        FROM invoices WHERE status NOT IN ('annule', 'brouillon') GROUP BY mission_id
      ) inv ON inv.mission_id = m.id
      WHERE m.status = 'cloture'
      GROUP BY mandant
      ORDER BY nb_clotures DESC, ca_ht DESC
      LIMIT 15
    `)
    .all() as any[];

  const recentClosedRows = db
    .prepare(`
      SELECT m.code, m.title, m.insurance_client, m.insured_party, m.reception_date,
             ROUND(COALESCE(inv.billed_ht, 0), 2) as billed_ht
      FROM missions m
      LEFT JOIN (
        SELECT mission_id, SUM(total_ht) as billed_ht
        FROM invoices WHERE status NOT IN ('annule', 'brouillon') GROUP BY mission_id
      ) inv ON inv.mission_id = m.id
      WHERE m.status = 'cloture'
      ORDER BY m.reception_date DESC, m.code DESC
      LIMIT 40
    `)
    .all() as any[];

  const closedSummaryBaseLines = [
    `## RESUME MISSIONS CLOTUREES (${closedMissions} dossiers)`,
    `Par année: ${closedByYear.map((r) => `${r.year}:${r.nb_clotures}d(${fmtNum(r.ca_ht)}€)`).join(' | ') || 'Aucun'}`,
    `Mandants principaux: ${closedByClient.map((r) => `${sanitizeField(r.mandant, 28)}:${r.nb_clotures}d(${fmtNum(r.ca_ht)}€)`).join(' ; ') || 'Aucun'}`,
  ];

  // 4. Synthèse pointages non facturés par dossier
  const unbilledActivitiesRows = db
    .prepare(`
      SELECT a.mission_id,
             a.mission_code,
             ${thresholdExpr} as billing_threshold,
             COUNT(*) as lines_count,
             ROUND(SUM(a.hours), 2) as total_hours,
             ROUND(SUM(CASE WHEN a.category = 'expertise' THEN a.hours ELSE 0 END), 2) as expertise_hours,
             ROUND(SUM(CASE WHEN a.category = 'deplacement' THEN a.hours ELSE 0 END), 2) as travel_hours,
             ROUND(SUM(CASE WHEN a.category IN ('visio', 'reunion_assureurs') THEN a.hours ELSE 0 END), 2) as visio_hours,
             ROUND(SUM(CASE WHEN a.category = 'reunion_assure' THEN a.hours ELSE 0 END), 2) as assure_hours,
             ROUND(SUM(CASE WHEN a.category = 'redaction' THEN a.hours ELSE 0 END), 2) as redaction_hours,
             ROUND(SUM(CASE WHEN a.category NOT IN ('expertise', 'deplacement', 'visio', 'reunion_assureurs', 'reunion_assure', 'redaction') THEN a.hours ELSE 0 END), 2) as etude_hours,
             ROUND(SUM(a.total_ht), 2) as total_ht,
             MAX(a.date) as last_date
      FROM activities a
      LEFT JOIN missions m ON a.mission_id = m.id
      WHERE a.status = 'a_facturer' AND a.billable = 1
      GROUP BY a.mission_id, a.mission_code
      ORDER BY last_date DESC, total_ht DESC
    `)
    .all() as any[];

  const unbilledExpRows = db
    .prepare(`
      SELECT e.mission_id, e.mission_code, ${thresholdExpr} as billing_threshold,
             ROUND(SUM(e.total_ht), 2) as exp_ht, MAX(e.date) as last_exp_date
      FROM expenses e
      LEFT JOIN missions m ON e.mission_id = m.id
      WHERE e.status = 'a_facturer' AND e.is_refacturable = 1
      GROUP BY e.mission_id, e.mission_code
    `)
    .all() as any[];
  const unbilledExpMap = new Map<string, any>();
  for (const er of unbilledExpRows) {
    if (er.mission_code && Number(er.exp_ht) > 0) {
      unbilledExpMap.set(er.mission_code, er);
    }
  }

  const unbilledCombinedRows: any[] = [...unbilledActivitiesRows];
  const seenUnbilledCodes = new Set(unbilledActivitiesRows.map((r) => r.mission_code));
  for (const [code, er] of unbilledExpMap.entries()) {
    if (!seenUnbilledCodes.has(code)) {
      unbilledCombinedRows.push({
        mission_id: er.mission_id,
        mission_code: code,
        billing_threshold: er.billing_threshold || 3500,
        lines_count: 0,
        total_hours: 0,
        expertise_hours: 0,
        travel_hours: 0,
        visio_hours: 0,
        assure_hours: 0,
        redaction_hours: 0,
        etude_hours: 0,
        total_ht: 0,
        last_date: er.last_exp_date || '-',
      });
    }
  }

  let totalUnbilledHoursSum = 0;
  let totalUnbilledActHtSum = 0;
  let totalUnbilledExpHtSum = 0;

  const unbilledLines = [
    `## SYNTHESE POINTAGES NON FACTURES PAR DOSSIER (${unbilledCombinedRows.length} dossiers)`,
    `code | dernier_pointage | heures_nf | detail_nature | honoraires_ht | frais_nf_ht | total_ht | palier`,
    ...unbilledCombinedRows.map((r) => {
      const expHt = Number(unbilledExpMap.get(r.mission_code)?.exp_ht || 0);
      const actHt = Number(r.total_ht || 0);
      const totHt = Math.round((actHt + expHt) * 100) / 100;
      const threshold = Number(r.billing_threshold || 3500);
      totalUnbilledHoursSum += Number(r.total_hours || 0);
      totalUnbilledActHtSum += actHt;
      totalUnbilledExpHtSum += expHt;
      const palier = totHt >= threshold ? `${fmtNum(threshold, 0)}(ATTEINT)` : fmtNum(threshold, 0);
      return `${sanitizeField(r.mission_code, 20)} | ${sanitizeField(r.last_date || '-', 12)} | ${fmtNum(r.total_hours)} | ${formatNatureCompact(r)} | ${fmtNum(actHt)} | ${fmtNum(expHt)} | ${fmtNum(totHt)} | ${palier}`;
    }),
    `TOTAL_NF | - | ${fmtNum(totalUnbilledHoursSum)} | - | ${fmtNum(totalUnbilledActHtSum)} | ${fmtNum(totalUnbilledExpHtSum)} | ${fmtNum(totalUnbilledActHtSum + totalUnbilledExpHtSum)} | -`,
  ];

  // 5. Factures impayées (émises + partielles) & 20 dernières factures
  const formatInvoiceStatusFr = (st: string) =>
    st === 'regle'
      ? 'Encaissée'
      : st === 'regle_partiel'
      ? 'Partielle'
      : st === 'emis'
      ? 'Émise'
      : st === 'brouillon'
      ? 'Brouillon'
      : st === 'annule'
      ? 'Annulée'
      : st;

  const unpaidInvoices = db
    .prepare(`
      SELECT i.invoice_number, i.mission_code,
             COALESCE(NULLIF(NULLIF(TRIM(i.client_name), ''), 'Client'), m.insurance_client, i.client_name) as client,
             i.date, i.total_ht, i.total_ttc, ${netSelect('i')}, ${paidSelect('i')}, i.status,
             ROUND(${remainingExpr('i')}, 2) as remaining_ttc
      FROM invoices i
      LEFT JOIN missions m ON i.mission_id = m.id
      WHERE i.status IN ('emis', 'regle_partiel')
      ORDER BY i.date DESC, remaining_ttc DESC
      LIMIT 40
    `)
    .all() as any[];

  const latestInvoices = db
    .prepare(`
      SELECT i.invoice_number, i.mission_code,
             COALESCE(NULLIF(NULLIF(TRIM(i.client_name), ''), 'Client'), m.insurance_client, i.client_name) as client,
             i.date, i.total_ht, i.total_ttc, ${paidSelect('i')}, ${netSelect('i')}, i.status, i.payment_date
      FROM invoices i
      LEFT JOIN missions m ON i.mission_id = m.id
      ORDER BY i.date DESC, SUBSTR(i.invoice_number, 1, 4) DESC, CAST(SUBSTR(i.invoice_number, 6) AS INTEGER) DESC
      LIMIT 20
    `)
    .all() as any[];

  const draftInvoices = db
    .prepare(`
      SELECT i.invoice_number, i.mission_code,
             COALESCE(NULLIF(NULLIF(TRIM(i.client_name), ''), 'Client'), m.insurance_client, i.client_name) as client,
             i.date, i.total_ht, i.total_ttc
      FROM invoices i
      LEFT JOIN missions m ON i.mission_id = m.id
      WHERE i.status = 'brouillon'
      ORDER BY i.date DESC, i.invoice_number DESC
      LIMIT 15
    `)
    .all() as any[];

  const invoicesLines = [
    `## FACTURES IMPAYEES & 20 DERNIERES FACTURES`,
    ...(draftInvoices.length > 0
      ? [
          `Brouillons en attente d'émission (${draftInvoices.length}): ${draftInvoices
            .map(
              (d) =>
                `${sanitizeField(d.invoice_number, 16)} [${sanitizeField(d.mission_code, 18)}] ${sanitizeField(d.client, 26)} (${d.date}, ${fmtNum(d.total_ht)}€ HT)`
            )
            .join(' ; ')}`,
        ]
      : []),
    `Impayées (${unpaidInvoices.length} affichées — dont ${overdue4mStats.c} en retard > 4 mois):`,
    ...(unpaidInvoices.length > 0
      ? unpaidInvoices.map((i) => {
          const partialTag =
            i.status === 'regle_partiel'
              ? ` | Partielle (encaissé ${fmtNum(i.paid_amount)}€ / reste ${fmtNum(i.remaining_ttc)}€)`
              : '';
          const overdueTag = i.date && i.date <= overdueCutoffIso ? ' [>4 MOIS]' : '';
          return `${sanitizeField(i.invoice_number, 16)} | ${sanitizeField(i.mission_code, 20)} | ${sanitizeField(i.client, 30)} | ${i.date} | ${fmtNum(i.total_ht)} HT | ${fmtNum(i.remaining_ttc)} TTC restant${partialTag}${overdueTag}`;
        })
      : ['Aucune']),
    `20 dernières factures:`,
    ...latestInvoices.map(
      (i) => `${sanitizeField(i.invoice_number, 16)} | ${sanitizeField(i.mission_code, 20)} | ${sanitizeField(i.client, 30)} | ${i.date} | ${fmtNum(i.total_ht)} HT | ${formatInvoiceStatusFr(i.status)}${i.payment_date ? `(${i.payment_date})` : ''}`
    ),
  ];

  // 6. Échéances, déplacements & frais récents
  const deadlinesRows = db
    .prepare(`
      SELECT code, next_deadline, next_action, insurance_client
      FROM missions
      WHERE status != 'cloture' AND next_deadline IS NOT NULL AND next_deadline != ''
      ORDER BY next_deadline ASC
      LIMIT 25
    `)
    .all() as any[];

  const travelRows = db
    .prepare(`
      SELECT mission_code, destination, start_date, end_date, status, notes
      FROM travel_orders
      WHERE status IN ('prevu', 'confirme')
      ORDER BY start_date ASC
      LIMIT 15
    `)
    .all() as any[];

  const expenseRows = db
    .prepare(`
      SELECT date, mission_code, category, label, total_ht, total_ttc, status
      FROM expenses
      ORDER BY date DESC, created_at DESC, id DESC
      LIMIT 25
    `)
    .all() as any[];

  const existingTables = new Set(
    (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map((t) => t.name)
  );

  const structuredDeadlines = existingTables.has('mission_deadlines')
    ? (db
        .prepare(`
          SELECT due_date, mission_code, type, label
          FROM mission_deadlines
          WHERE status = 'a_venir' AND due_date != ''
          ORDER BY due_date ASC
          LIMIT 30
        `)
        .all() as any[])
    : [];

  const knowledgeItemsRows = existingTables.has('knowledge_items')
    ? (db
        .prepare(`
          SELECT category, title, tags, content
          FROM knowledge_items
          WHERE is_active = 1
          ORDER BY category ASC, title ASC
          LIMIT 25
        `)
        .all() as any[])
    : [];

  const opsLines = [
    `## ECHEANCES, DEPLACEMENTS & FRAIS RECENTS`,
    `Échéances (${deadlinesRows.length}): ${
      deadlinesRows.map((d) => `${d.next_deadline} [${sanitizeField(d.code, 18)}] ${sanitizeField(d.next_action, 45)}`).join(' ; ') || 'Aucune'
    }`,
    `Échéancier détaillé multi-dossiers (${structuredDeadlines.length}): ${
      structuredDeadlines.map((d) => `${d.due_date} [${sanitizeField(d.mission_code, 18)}] (${d.type}) ${sanitizeField(d.label, 50)}`).join(' ; ') || 'Aucune'
    }`,
    `Déplacements prévus (${travelRows.length}): ${
      travelRows.map((t) => `${t.start_date} [${sanitizeField(t.mission_code, 18)}] ${sanitizeField(t.destination, 30)}`).join(' ; ') || 'Aucun'
    }`,
    `Frais récents (${expenseRows.length}): ${
      expenseRows.map((e) => `${e.date} [${sanitizeField(e.mission_code, 18)}] ${sanitizeField(e.category, 16)}: ${sanitizeField(e.label, 35)} (${fmtNum(e.total_ht)}€ HT, ${e.status})`).join(' ; ') || 'Aucun'
    }`,
  ];

  const knowledgeLines = [
    `## BIBLIOTHEQUE METIER VP EXPERTISE (${knowledgeItemsRows.length} fiches actives)`,
    ...(knowledgeItemsRows.length > 0
      ? knowledgeItemsRows.map(
          (k) => `- [${k.category}] ${sanitizeField(k.title, 70)} : ${sanitizeField(k.content, 260)}`
        )
      : ['Aucune fiche']),
  ];

  // 7. Pointages récents avec fenêtre glissante 150 -> 80 -> 40 -> 0
  const recentActivities150 = db
    .prepare(`
      SELECT date, mission_code, category, label, hours, total_ht, status
      FROM activities
      ORDER BY date DESC, created_at DESC, id DESC
      LIMIT 150
    `)
    .all() as any[];

  const formatActivitiesBlock = (limit: number): string[] => {
    const slice = recentActivities150.slice(0, limit);
    if (slice.length === 0) {
      return [`## POINTAGES RECENTS (0 affichés sur ${totalActivitiesCount} au total)`];
    }
    return [
      `## POINTAGES RECENTS (${slice.length} derniers sur ${totalActivitiesCount} au total — ne pas sommer pour un total mensuel)`,
      `date | code | categorie | libelle | heures | ht | statut`,
      ...slice.map(
        (a) => `${a.date} | ${sanitizeField(a.mission_code, 20)} | ${sanitizeField(a.category, 18)} | ${sanitizeField(a.label, 52)} | ${fmtNum(a.hours)} | ${fmtNum(a.total_ht)} | ${a.status}`
      ),
    ];
  };

  const closedRecentSection = (limit: number): string[] => {
    if (limit <= 0 || recentClosedRows.length === 0) return [];
    return [
      `Derniers dossiers clôturés (${Math.min(limit, recentClosedRows.length)}):`,
      ...recentClosedRows.slice(0, limit).map(
        (m) => `${sanitizeField(m.code, 20)} | ${sanitizeField(m.title, 42)} | ${sanitizeField(m.insurance_client || '-', 24)} | ${m.reception_date || '-'} | ${fmtNum(m.billed_ht)} HT`
      ),
    ];
  };

  const assemble = (actLimit: number, closedSampleLimit: number): string => {
    const sections = [
      headerLines.join('\n'),
      caComptaLines.join('\n'),
      activeMissionsLines.join('\n'),
      [...closedSummaryBaseLines, ...closedRecentSection(closedSampleLimit)].join('\n'),
      unbilledLines.join('\n'),
      invoicesLines.join('\n'),
      opsLines.join('\n'),
      knowledgeLines.join('\n'),
      formatActivitiesBlock(actLimit).join('\n'),
    ];
    return sections.join('\n\n');
  };

  const windows: Array<[number, number]> = [
    [150, 40],
    [80, 40],
    [40, 20],
    [0, 10],
    [0, 0],
  ];

  for (const [actLim, closedLim] of windows) {
    const candidate = assemble(actLim, closedLim);
    if (candidate.length <= MAX_ROCCO_SNAPSHOT_CHARS) {
      return candidate;
    }
  }

  // Ultimate guard if even without recent activities/closed sample an unusually large active list exceeds cap
  return assemble(0, 0).slice(0, MAX_ROCCO_SNAPSHOT_CHARS);
}
