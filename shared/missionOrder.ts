/**
 * Chronological ordering of VP Expertise mission codes (oldest -> newest),
 * matching the exact naming convention of Valentine's Excel Pointage file:
 *   [VP|SD]<YYYY><CLIENT_PREFIX><SEQ_2_DIGITS>[-<ALT_CODE>][A/B]
 *
 * Examples (2026):
 *   VP2026G02   -> year 2026, seq 02
 *   VP2026BF03  -> year 2026, seq 03
 *   VP2026104   -> year 2026, seq 04
 *   VP2026ER11  -> year 2026, seq 11
 *   VP20261413  -> year 2026, seq 13
 *   VP2026916   -> year 2026, seq 16
 *   VP2026E19   -> year 2026, seq 19
 *   VP2026142   -> year 2026, seq 42
 *   VP20262043  -> year 2026, seq 43
 *   VP2026649   -> year 2026, seq 49
 *   VP2026BF50  -> year 2026, seq 50
 *   VP2026851   -> year 2026, seq 51
 */

export interface MissionCodeSortKey {
  year: number;
  sequence: number;
  subIndex: number;
  normalized: string;
}

export function parseMissionCodeSortKey(rawCode?: string | null): MissionCodeSortKey {
  const normalized = (rawCode || '').trim().toUpperCase();
  if (!normalized) {
    return { year: 9999, sequence: 9999, subIndex: 0, normalized: '' };
  }

  // Standard pattern: optional 2-letter prefix (VP, SD, etc.), 4-digit year, then remainder
  const standardMatch = /^(?:[A-Z]{2})?(20\d{2})(.+)$/.exec(normalized);
  if (standardMatch) {
    const year = parseInt(standardMatch[1], 10);
    const tail = standardMatch[2].trim();

    // Primary segment before "-", "(" or space (e.g. "613-915" -> "613", "209-2" -> "209", "204(2)" -> "204")
    const primary = tail.split(/[-\s(]/)[0] || '';
    const digitsMatch = /(\d+)[A-Z]*$/.exec(primary);
    const sequence = digitsMatch
      ? parseInt(digitsMatch[1].slice(-2), 10)
      : 9999;

    // Optional sub-index for splits like "-1", "-2", "(2)"
    let subIndex = 0;
    const subMatch = /[-(\s](\d+)\)?$/.exec(tail);
    if (subMatch) {
      subIndex = parseInt(subMatch[1], 10);
    }

    return { year, sequence, subIndex, normalized };
  }

  // Fallback for archive codes containing a 4-digit year (e.g. "ARCHIVE-2017")
  const archiveYearMatch = /(20\d{2})/.exec(normalized);
  if (archiveYearMatch) {
    return {
      year: parseInt(archiveYearMatch[1], 10),
      sequence: 0,
      subIndex: 0,
      normalized,
    };
  }

  // Non-year codes (e.g. "Devis DB", "Formation Helvetia") placed after numbered dossiers
  return { year: 9999, sequence: 9999, subIndex: 0, normalized };
}

/**
 * Compares two mission codes from oldest to newest (Excel Pointage order).
 */
export function compareMissionCodesChrono(codeA?: string | null, codeB?: string | null): number {
  const a = parseMissionCodeSortKey(codeA);
  const b = parseMissionCodeSortKey(codeB);

  if (a.year !== b.year) return a.year - b.year;
  if (a.sequence !== b.sequence) return a.sequence - b.sequence;
  if (a.subIndex !== b.subIndex) return a.subIndex - b.subIndex;
  return a.normalized.localeCompare(b.normalized, 'fr', { numeric: true });
}
