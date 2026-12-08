import { db } from './db.ts';
import type { ActivityCategory } from '../shared/types.ts';

export const DEC_2026_EXCEL_MIGRATION_KEY = 'migration_dec2026_excel_v2';

export interface ExactActivitySpec {
  id: string;
  mission_code: string;
  date: string;
  category: ActivityCategory;
  hours: number;
  label: string;
  notes: string;
}

/**
 * Authoritative December 1-8, 2026 time entries verified cell-by-cell from
 * Valentine's Excel Pointage_2026.xlsx screenshots (columns MA 1/12 -> MH 8/12).
 *
 * Naming rule for mixed cells (prefix = nature, number = hours):
 *   - "Visio1 Rédac0,5"                -> 1h visio + 0.5h redaction
 *   - "prépa Eiffage 1 Rédac0,5"       -> 1h etude_documents ("Prépa Eiffage") + 0.5h redaction
 *   - "Visi1 Analyse1"                 -> 1h visio + 1h etude_documents ("Analyse")
 *   - "Réu1"                           -> 1h reunion_assureurs
 *   - "Rédac4"                         -> 4h redaction
 *   - "Trajet4"                        -> 4h deplacement
 *   - "Expertise5"                     -> 5h expertise
 *   - "Expertise6Trajet4 Anaalyse1,5"  -> 6h expertise + 4h deplacement + 1.5h etude_documents ("Analyse")
 *   - "1Réu1,25"                       -> 1h etude_documents + 1.25h reunion_assureurs
 *
 * Total: 36 entries, 50.75 hours across 12 dossiers.
 */
export const DECEMBER_2026_EXACT_SNAPSHOT: ExactActivitySpec[] = [
  // Row 39 — 2023 235 (VP2023235 — Grue Potain)
  {
    id: 'act-xl2612-235-1203-1',
    mission_code: 'VP2023235',
    date: '2026-12-03',
    category: 'visio',
    hours: 1,
    label: 'Visioconférence / Réunion',
    notes: 'Pointage Excel 2026 (03/12 : Visio1 Rédac0,5)',
  },
  {
    id: 'act-xl2612-235-1203-2',
    mission_code: 'VP2023235',
    date: '2026-12-03',
    category: 'redaction',
    hours: 0.5,
    label: 'Rédaction rapport / courrier',
    notes: 'Pointage Excel 2026 (03/12 : Visio1 Rédac0,5)',
  },

  // Row 52 — 2024 E12 (2024E12 — EUROPORTE Casse moteur DE18 5029)
  {
    id: 'act-xl2612-2024e12-1202-1',
    mission_code: '2024E12',
    date: '2026-12-02',
    category: 'etude_documents',
    hours: 1.25,
    label: 'Étude de documents, analyse, gestion du dossier',
    notes: 'Pointage Excel 2026 (02/12 : 1,25)',
  },

  // Row 66 — 2024 433 (2024433 — EIFFAGE Relevage RM900)
  {
    id: 'act-xl2612-2024433-1203-1',
    mission_code: '2024433',
    date: '2026-12-03',
    category: 'etude_documents',
    hours: 1,
    label: 'Étude de documents, analyse, gestion du dossier',
    notes: 'Prépa Eiffage — Pointage Excel 2026 (03/12 : prépa Eiffage 1 Rédac0,5)',
  },
  {
    id: 'act-xl2612-2024433-1203-2',
    mission_code: '2024433',
    date: '2026-12-03',
    category: 'redaction',
    hours: 0.5,
    label: 'Rédaction rapport / courrier',
    notes: 'Pointage Excel 2026 (03/12 : prépa Eiffage 1 Rédac0,5)',
  },
  {
    id: 'act-xl2612-2024433-1207-1',
    mission_code: '2024433',
    date: '2026-12-07',
    category: 'etude_documents',
    hours: 0.25,
    label: 'Étude de documents, analyse, gestion du dossier',
    notes: 'Pointage Excel 2026 (07/12 : 0,25)',
  },
  {
    id: 'act-xl2612-2024433-1208-1',
    mission_code: '2024433',
    date: '2026-12-08',
    category: 'etude_documents',
    hours: 0.25,
    label: 'Étude de documents, analyse, gestion du dossier',
    notes: 'Pointage Excel 2026 (08/12 : 0,25)',
  },

  // Row 79 — 2025 209 (VP2025209 — AT2D c/ SNCF RESEAU)
  {
    id: 'act-xl2612-209-1201-1',
    mission_code: 'VP2025209',
    date: '2026-12-01',
    category: 'etude_documents',
    hours: 0.5,
    label: 'Étude de documents, analyse, gestion du dossier',
    notes: 'Prépa transfert dossier (Excel 01/12 : 0,5)',
  },
  {
    id: 'act-xl2612-209-1203-1',
    mission_code: 'VP2025209',
    date: '2026-12-03',
    category: 'etude_documents',
    hours: 0.5,
    label: 'Étude de documents, analyse, gestion du dossier',
    notes: 'Prépa transfert (Excel 03/12 : 0,5)',
  },

  // Row 116 — 2026 ER11 (VP2026ER11 — ERMEWA Dommage wagons Smmnps)
  {
    id: 'act-xl2612-er11-1201-1',
    mission_code: 'VP2026ER11',
    date: '2026-12-01',
    category: 'etude_documents',
    hours: 1.5,
    label: 'Étude de documents, analyse, gestion du dossier',
    notes: 'Pointage Excel 2026 (01/12 : 1,5)',
  },
  {
    id: 'act-xl2612-er11-1202-1',
    mission_code: 'VP2026ER11',
    date: '2026-12-02',
    category: 'etude_documents',
    hours: 0.5,
    label: 'Étude de documents, analyse, gestion du dossier',
    notes: 'Pointage Excel 2026 (02/12 : 0,5)',
  },

  // Row 121 — 2026 916 (VP2026916 — Transdev Collision PN Fréjus)
  {
    id: 'act-xl2612-916-1201-1',
    mission_code: 'VP2026916',
    date: '2026-12-01',
    category: 'visio',
    hours: 1,
    label: 'Visioconférence / Réunion',
    notes: 'Pointage Excel 2026 (01/12 : Visi1 Analyse1)',
  },
  {
    id: 'act-xl2612-916-1201-2',
    mission_code: 'VP2026916',
    date: '2026-12-01',
    category: 'etude_documents',
    hours: 1,
    label: 'Étude de documents, analyse, gestion du dossier',
    notes: 'Analyse — Pointage Excel 2026 (01/12 : Visi1 Analyse1)',
  },
  {
    id: 'act-xl2612-916-1204-1',
    mission_code: 'VP2026916',
    date: '2026-12-04',
    category: 'etude_documents',
    hours: 0.25,
    label: 'Étude de documents, analyse, gestion du dossier',
    notes: 'Pointage Excel 2026 (04/12 : 0,25)',
  },
  {
    id: 'act-xl2612-916-1207-1',
    mission_code: 'VP2026916',
    date: '2026-12-07',
    category: 'reunion_assureurs',
    hours: 1,
    label: 'Réunion avec les assureurs',
    notes: 'Réunion — Pointage Excel 2026 (07/12 : Réu1)',
  },

  // Row 124 — 2026 E19 (VP2026E19 — EUROPORTE Arrêt moteur en ligne DE18 5028-2249)
  {
    id: 'act-xl2612-e19-1201-1',
    mission_code: 'VP2026E19',
    date: '2026-12-01',
    category: 'etude_documents',
    hours: 1.75,
    label: 'Étude de documents, analyse, gestion du dossier',
    notes: 'Pointage Excel 2026 (01/12 : 1,75)',
  },
  {
    id: 'act-xl2612-e19-1205-1',
    mission_code: 'VP2026E19',
    date: '2026-12-05',
    category: 'redaction',
    hours: 4,
    label: 'Rédaction rapport / courrier',
    notes: 'Pointage Excel 2026 (05/12 : Rédac4)',
  },
  {
    id: 'act-xl2612-e19-1207-1',
    mission_code: 'VP2026E19',
    date: '2026-12-07',
    category: 'redaction',
    hours: 4,
    label: 'Rédaction rapport / courrier',
    notes: 'Pointage Excel 2026 (07/12 : Rédac4)',
  },

  // Row 125 — 2026 120 (VP2026120 — TFEF Collision au PN de Warcq)
  {
    id: 'act-xl2612-120-1204-1',
    mission_code: 'VP2026120',
    date: '2026-12-04',
    category: 'etude_documents',
    hours: 1,
    label: 'Étude de documents, analyse, gestion du dossier',
    notes: 'Pointage Excel 2026 (04/12 : 1)',
  },

  // Row 147 — 2026 142 (VP2026142 — COMBIRAIL Heurt arbre 27164)
  {
    id: 'act-xl2612-142-1202-1',
    mission_code: 'VP2026142',
    date: '2026-12-02',
    category: 'etude_documents',
    hours: 0.5,
    label: 'Étude de documents, analyse, gestion du dossier',
    notes: 'Pointage Excel 2026 (02/12 : 0,5)',
  },

  // Row 154 — 2026 649 (VP2026649 — ERMEWA déraillement en Croatie)
  {
    id: 'act-xl2612-649-1207-1',
    mission_code: 'VP2026649',
    date: '2026-12-07',
    category: 'etude_documents',
    hours: 0.75,
    label: 'Étude de documents, analyse, gestion du dossier',
    notes: 'Pointage Excel 2026 (07/12 : 0,75)',
  },

  // Row 155 — 2026 BF50 (VP2026BF50 — BAI Incident Valognes 25/10/2026)
  {
    id: 'act-xl2612-bf50-1201-1',
    mission_code: 'VP2026BF50',
    date: '2026-12-01',
    category: 'etude_documents',
    hours: 1,
    label: 'Étude de documents, analyse, gestion du dossier',
    notes: 'Pointage Excel 2026 (01/12 : 1)',
  },
  {
    id: 'act-xl2612-bf50-1202-1',
    mission_code: 'VP2026BF50',
    date: '2026-12-02',
    category: 'deplacement',
    hours: 4,
    label: 'Déplacement expert',
    notes: 'Pointage Excel 2026 (02/12 : Trajet4)',
  },
  {
    id: 'act-xl2612-bf50-1203-1',
    mission_code: 'VP2026BF50',
    date: '2026-12-03',
    category: 'expertise',
    hours: 5,
    label: 'Opérations d’expertise',
    notes: 'Jud à Cherbourg & Valognes (Excel 03/12 : Expertise5)',
  },
  {
    id: 'act-xl2612-bf50-1204-1',
    mission_code: 'VP2026BF50',
    date: '2026-12-04',
    category: 'expertise',
    hours: 6,
    label: 'Opérations d’expertise',
    notes: 'Pointage Excel 2026 (04/12 : Expertise6Trajet4 Anaalyse1,5)',
  },
  {
    id: 'act-xl2612-bf50-1204-2',
    mission_code: 'VP2026BF50',
    date: '2026-12-04',
    category: 'deplacement',
    hours: 4,
    label: 'Déplacement expert',
    notes: 'Pointage Excel 2026 (04/12 : Expertise6Trajet4 Anaalyse1,5)',
  },
  {
    id: 'act-xl2612-bf50-1204-3',
    mission_code: 'VP2026BF50',
    date: '2026-12-04',
    category: 'etude_documents',
    hours: 1.5,
    label: 'Étude de documents, analyse, gestion du dossier',
    notes: 'Analyse — Pointage Excel 2026 (04/12 : Expertise6Trajet4 Anaalyse1,5)',
  },
  {
    id: 'act-xl2612-bf50-1207-1',
    mission_code: 'VP2026BF50',
    date: '2026-12-07',
    category: 'etude_documents',
    hours: 0.5,
    label: 'Étude de documents, analyse, gestion du dossier',
    notes: 'Pointage Excel 2026 (07/12 : 0,5)',
  },
  {
    id: 'act-xl2612-bf50-1208-1',
    mission_code: 'VP2026BF50',
    date: '2026-12-08',
    category: 'etude_documents',
    hours: 1,
    label: 'Étude de documents, analyse, gestion du dossier',
    notes: 'Pointage Excel 2026 (08/12 : 1Réu1,25)',
  },
  {
    id: 'act-xl2612-bf50-1208-2',
    mission_code: 'VP2026BF50',
    date: '2026-12-08',
    category: 'reunion_assureurs',
    hours: 1.25,
    label: 'Réunion avec les assureurs',
    notes: 'Réunion — Pointage Excel 2026 (08/12 : 1Réu1,25)',
  },

  // Row 156 — 2026 851 (VP2026851 — ATIR RAIL Déraillement 17 wagons Schwedt)
  {
    id: 'act-xl2612-851-1201-1',
    mission_code: 'VP2026851',
    date: '2026-12-01',
    category: 'etude_documents',
    hours: 0.5,
    label: 'Étude de documents, analyse, gestion du dossier',
    notes: 'Pointage Excel 2026 (01/12 : 0,5)',
  },
  {
    id: 'act-xl2612-851-1202-1',
    mission_code: 'VP2026851',
    date: '2026-12-02',
    category: 'etude_documents',
    hours: 1,
    label: 'Étude de documents, analyse, gestion du dossier',
    notes: 'Pointage Excel 2026 (02/12 : 1)',
  },
  {
    id: 'act-xl2612-851-1204-1',
    mission_code: 'VP2026851',
    date: '2026-12-04',
    category: 'etude_documents',
    hours: 0.5,
    label: 'Étude de documents, analyse, gestion du dossier',
    notes: 'Pointage Excel 2026 (04/12 : 0,5)',
  },
  {
    id: 'act-xl2612-851-1205-1',
    mission_code: 'VP2026851',
    date: '2026-12-05',
    category: 'etude_documents',
    hours: 0.5,
    label: 'Étude de documents, analyse, gestion du dossier',
    notes: 'Pointage Excel 2026 (05/12 : 0,5)',
  },
  {
    id: 'act-xl2612-851-1206-1',
    mission_code: 'VP2026851',
    date: '2026-12-06',
    category: 'etude_documents',
    hours: 0.5,
    label: 'Étude de documents, analyse, gestion du dossier',
    notes: 'Pointage Excel 2026 (06/12 : 0,5)',
  },
  {
    id: 'act-xl2612-851-1207-1',
    mission_code: 'VP2026851',
    date: '2026-12-07',
    category: 'etude_documents',
    hours: 0.5,
    label: 'Étude de documents, analyse, gestion du dossier',
    notes: 'Pointage Excel 2026 (07/12 : 0,5)',
  },
];

function getMeta(key: string): string | null {
  const row = db.prepare('SELECT value FROM sync_meta WHERE key = ?').get(key) as { value: string } | undefined;
  return row ? row.value : null;
}

function setMeta(key: string, value: string): void {
  db.prepare('INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, ?)').run(key, value);
}

/**
 * One-time, idempotent reconciliation that makes December 1-8, 2026 activities
 * match Valentine's exact Pointage_2026.xlsx screenshots.
 *
 * Guarded by `sync_meta[migration_dec2026_excel_v2] = '1'` (which is also persisted
 * in Firestore's operational chunk) so once applied & synced to Firestore, any future
 * edits by Valentine on December 1-8 are never overwritten.
 */
export function ensureDecember2026ExactSnapshot(options?: {
  markMutation?: boolean;
}): {
  applied: boolean;
  deletedCount: number;
  insertedCount: number;
} {
  if (getMeta(DEC_2026_EXCEL_MIGRATION_KEY) === '1') {
    return { applied: false, deletedCount: 0, insertedCount: 0 };
  }

  const missions = db
    .prepare('SELECT id, code, custom_hourly_rate, custom_travel_rate FROM missions')
    .all() as Array<{
    id: string;
    code: string;
    custom_hourly_rate: number | null;
    custom_travel_rate: number | null;
  }>;

  // Do not run on a completely empty cold-started DB before Firestore hydration
  if (missions.length === 0) {
    return { applied: false, deletedCount: 0, insertedCount: 0 };
  }

  const missionsByCode = new Map<string, (typeof missions)[number]>();
  for (const m of missions) {
    missionsByCode.set(String(m.code).toUpperCase(), m);
  }

  const insertStmt = db.prepare(`
    INSERT INTO activities (
      id, mission_id, mission_code, date, category, label, hours, hourly_rate, total_ht,
      billable, status, invoice_id, notes
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'a_facturer', NULL, ?)
  `);

  let deletedCount = 0;
  let insertedCount = 0;

  const tx = db.transaction(() => {
    // Remove all unbilled December 1-8, 2026 entries so bogus/duplicate rows (e.g. E19 Dec 5 1h,
    // E19 Dec 8 5h, BF50 Dec 7 8h) are cleanly replaced by the exact Excel screenshot entries.
    const delInfo = db
      .prepare(
        "DELETE FROM activities WHERE date >= '2026-12-01' AND date <= '2026-12-08' AND status = 'a_facturer' AND invoice_id IS NULL"
      )
      .run();
    deletedCount = delInfo.changes;

    for (const spec of DECEMBER_2026_EXACT_SNAPSHOT) {
      const mission = missionsByCode.get(spec.mission_code.toUpperCase());
      if (!mission) continue;

      const rate =
        spec.category === 'deplacement'
          ? Number(mission.custom_travel_rate || 135)
          : Number(mission.custom_hourly_rate || 190);
      const totalHT = Math.round(spec.hours * rate * 100) / 100;

      insertStmt.run(
        spec.id,
        mission.id,
        mission.code,
        spec.date,
        spec.category,
        spec.label,
        spec.hours,
        rate,
        totalHT,
        spec.notes
      );
      insertedCount += 1;
    }

    setMeta(DEC_2026_EXCEL_MIGRATION_KEY, '1');
    if (options?.markMutation) {
      const prevCounter = Number(getMeta('mutation_counter') || '0');
      setMeta('mutation_counter', String(prevCounter + 1));
      setMeta('last_local_mutation_at', new Date().toISOString());
    }
  });

  tx();
  console.log(
    `[DecemberReconcile] Applied exact Excel Dec 1-8 snapshot: removed ${deletedCount} old rows, inserted ${insertedCount} verified rows.`
  );

  return { applied: true, deletedCount, insertedCount };
}
