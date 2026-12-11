/**
 * Détermine si une facture en attente (émise ou partiellement réglée)
 * a été émise il y a 4 mois calendaires ou plus.
 */
export function isInvoiceOverdue4Months(
  inv: { status?: string | null; date?: string | null },
  refDate: Date = new Date()
): boolean {
  if (inv.status !== 'emis' && inv.status !== 'regle_partiel') return false;
  const rawDate = String(inv.date || '').trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(rawDate)) return false;

  const targetYear = refDate.getFullYear();
  const targetMonth = refDate.getMonth() - 4;
  const lastDayOfTargetMonth = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  const clampedDay = Math.min(refDate.getDate(), lastDayOfTargetMonth);
  const cutoffIso = new Date(Date.UTC(targetYear, targetMonth, clampedDay)).toISOString().slice(0, 10);
  return rawDate <= cutoffIso;
}
