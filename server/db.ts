import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs';

const dbPath = process.env.DB_PATH || path.resolve(process.cwd(), 'data/vp_expertise.db');
const dbDir = path.dirname(dbPath);

if (!fs.existsSync(dbDir)) {
  fs.mkdirSync(dbDir, { recursive: true });
}

export const db = new Database(dbPath);

// Enable WAL mode, busy timeout, and foreign keys for high reliability and concurrency
db.pragma('journal_mode = WAL');
db.pragma('busy_timeout = 5000');
db.pragma('foreign_keys = ON');

export function initDatabase() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS missions (
      id TEXT PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      title TEXT NOT NULL,
      case_reference TEXT NOT NULL,
      guarantee_type TEXT DEFAULT 'RC',
      status TEXT NOT NULL DEFAULT 'en_cours',
      insurance_client TEXT NOT NULL,
      client_contact TEXT,
      insurer_company TEXT,
      insured_party TEXT,
      insured_contact TEXT,
      insured_reference TEXT,
      broker_name TEXT,
      broker_reference TEXT,
      client_lawyer TEXT,
      third_parties TEXT,
      adverse_parties TEXT DEFAULT '[]',
      stake_amount REAL,
      initial_stake_amount REAL,
      stake_history TEXT DEFAULT '[]',
      court_reference TEXT,
      judicial_expert TEXT,
      incident_date TEXT,
      reception_date TEXT NOT NULL,
      description TEXT NOT NULL,
      preliminary_analysis TEXT DEFAULT '',
      pv_dommages_date TEXT DEFAULT '',
      expertise_operations TEXT DEFAULT '[]',
      current_step TEXT NOT NULL,
      next_action TEXT NOT NULL,
      next_deadline TEXT,
      billing_contact_name TEXT,
      billing_address TEXT,
      custom_hourly_rate REAL DEFAULT 190,
      custom_travel_rate REAL DEFAULT 135,
      custom_km_rate REAL DEFAULT 0.95,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS activities (
      id TEXT PRIMARY KEY,
      mission_id TEXT NOT NULL REFERENCES missions(id) ON DELETE CASCADE,
      mission_code TEXT NOT NULL,
      date TEXT NOT NULL,
      category TEXT NOT NULL,
      label TEXT NOT NULL,
      hours REAL NOT NULL,
      hourly_rate REAL NOT NULL,
      total_ht REAL NOT NULL,
      billable INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'a_facturer',
      invoice_id TEXT REFERENCES invoices(id) ON DELETE SET NULL,
      notes TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS expenses (
      id TEXT PRIMARY KEY,
      mission_id TEXT NOT NULL REFERENCES missions(id) ON DELETE CASCADE,
      mission_code TEXT NOT NULL,
      date TEXT NOT NULL,
      category TEXT NOT NULL,
      label TEXT NOT NULL,
      quantity REAL NOT NULL,
      unit_price REAL NOT NULL,
      total_ht REAL NOT NULL,
      vat_amount REAL NOT NULL DEFAULT 0,
      total_ttc REAL NOT NULL,
      receipt_filename TEXT,
      receipt_original_name TEXT,
      status TEXT NOT NULL DEFAULT 'a_facturer',
      invoice_id TEXT REFERENCES invoices(id) ON DELETE SET NULL,
      is_refacturable INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS invoices (
      id TEXT PRIMARY KEY,
      invoice_number TEXT UNIQUE NOT NULL,
      mission_id TEXT NOT NULL REFERENCES missions(id),
      mission_code TEXT NOT NULL,
      client_name TEXT NOT NULL,
      client_address TEXT NOT NULL,
      subject TEXT NOT NULL,
      case_title TEXT NOT NULL,
      client_ref TEXT NOT NULL,
      our_ref TEXT NOT NULL,
      date TEXT NOT NULL,
      total_ht REAL NOT NULL,
      vat_rate REAL NOT NULL DEFAULT 0.20,
      vat_amount REAL NOT NULL,
      total_ttc REAL NOT NULL,
      advance_amount REAL NOT NULL DEFAULT 0,
      net_payable REAL NOT NULL,
      status TEXT NOT NULL DEFAULT 'brouillon',
      payment_date TEXT,
      payment_method TEXT,
      paid_amount REAL NOT NULL DEFAULT 0,
      split_details TEXT,
      docx_path TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS invoice_lines (
      id TEXT PRIMARY KEY,
      invoice_id TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
      activity_id TEXT REFERENCES activities(id) ON DELETE SET NULL,
      expense_id TEXT REFERENCES expenses(id) ON DELETE SET NULL,
      description TEXT NOT NULL,
      quantity REAL NOT NULL,
      time_spent REAL,
      unit_price_ht REAL NOT NULL,
      total_ht REAL NOT NULL,
      order_index INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS credit_notes (
      id TEXT PRIMARY KEY,
      credit_number TEXT UNIQUE NOT NULL,
      original_invoice_id TEXT NOT NULL REFERENCES invoices(id),
      original_invoice_number TEXT NOT NULL,
      mission_id TEXT NOT NULL REFERENCES missions(id),
      mission_code TEXT NOT NULL,
      date TEXT NOT NULL,
      reason TEXT NOT NULL,
      total_ht REAL NOT NULL,
      vat_amount REAL NOT NULL,
      total_ttc REAL NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS attendees (
      id TEXT PRIMARY KEY,
      mission_id TEXT NOT NULL REFERENCES missions(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      organization TEXT NOT NULL,
      role TEXT NOT NULL,
      email TEXT,
      phone TEXT,
      present_on_site INTEGER NOT NULL DEFAULT 1,
      present_remote INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS photos (
      id TEXT PRIMARY KEY,
      mission_id TEXT NOT NULL REFERENCES missions(id) ON DELETE CASCADE,
      filename TEXT NOT NULL,
      original_name TEXT NOT NULL,
      caption TEXT NOT NULL,
      taken_at TEXT,
      order_index INTEGER NOT NULL DEFAULT 0,
      piece_number INTEGER,
      sub_section TEXT DEFAULT 'terrain',
      is_selected_for_report INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS documents (
      id TEXT PRIMARY KEY,
      mission_id TEXT NOT NULL REFERENCES missions(id) ON DELETE CASCADE,
      mission_code TEXT NOT NULL,
      piece_number INTEGER,
      section TEXT DEFAULT 'constatations',
      sub_section TEXT DEFAULT '',
      filename TEXT NOT NULL,
      original_name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      file_size INTEGER NOT NULL,
      category TEXT NOT NULL DEFAULT 'autre',
      caption TEXT NOT NULL DEFAULT '',
      is_selected_for_report INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS damage_lines (
      id TEXT PRIMARY KEY,
      mission_id TEXT NOT NULL REFERENCES missions(id) ON DELETE CASCADE,
      mission_code TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'Matériel roulant',
      label TEXT NOT NULL,
      claimed_amount REAL NOT NULL DEFAULT 0,
      retained_amount REAL NOT NULL DEFAULT 0,
      comment TEXT DEFAULT '',
      piece_numbers TEXT NOT NULL DEFAULT '[]',
      order_index INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS issued_reports (
      id TEXT PRIMARY KEY,
      mission_id TEXT NOT NULL REFERENCES missions(id) ON DELETE CASCADE,
      mission_code TEXT NOT NULL,
      report_type TEXT NOT NULL DEFAULT 'Rapport d''étape',
      title TEXT NOT NULL,
      sent_date TEXT NOT NULL,
      recipient TEXT NOT NULL,
      filename TEXT,
      original_name TEXT,
      attached_piece_numbers TEXT NOT NULL DEFAULT '[]',
      notes TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS report_drafts (
      id TEXT PRIMARY KEY,
      mission_id TEXT UNIQUE NOT NULL REFERENCES missions(id) ON DELETE CASCADE,
      mission_code TEXT NOT NULL,
      title TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1,
      section_facts TEXT NOT NULL DEFAULT '',
      section_observations TEXT NOT NULL DEFAULT '',
      section_analysis TEXT NOT NULL DEFAULT '',
      section_conclusions TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS communications (
      id TEXT PRIMARY KEY,
      mission_id TEXT NOT NULL REFERENCES missions(id) ON DELETE CASCADE,
      mission_code TEXT NOT NULL,
      direction TEXT NOT NULL DEFAULT 'in',
      sender TEXT NOT NULL,
      recipient TEXT NOT NULL,
      date TEXT NOT NULL,
      subject TEXT NOT NULL,
      body TEXT NOT NULL,
      importance TEXT NOT NULL DEFAULT 'normale',
      urgency TEXT NOT NULL DEFAULT 'normale',
      status TEXT NOT NULL DEFAULT 'a_traiter',
      next_action TEXT,
      draft_reply TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS travel_orders (
      id TEXT PRIMARY KEY,
      mission_id TEXT NOT NULL REFERENCES missions(id) ON DELETE CASCADE,
      mission_code TEXT NOT NULL,
      destination TEXT NOT NULL,
      start_date TEXT NOT NULL,
      end_date TEXT NOT NULL,
      train_info TEXT,
      hotel_info TEXT,
      notes TEXT,
      checklist TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'prevu',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS registered_mails (
      id TEXT PRIMARY KEY,
      mission_id TEXT NOT NULL REFERENCES missions(id) ON DELETE CASCADE,
      mission_code TEXT NOT NULL,
      recipient TEXT NOT NULL,
      subject TEXT NOT NULL,
      tracking_number TEXT,
      status TEXT NOT NULL DEFAULT 'a_preparer',
      sent_date TEXT,
      notes TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS accounting_entries (
      id TEXT PRIMARY KEY,
      month TEXT NOT NULL,
      type TEXT NOT NULL,
      piece_number TEXT,
      date TEXT NOT NULL,
      invoice_number TEXT,
      mission_code TEXT,
      object TEXT NOT NULL,
      party TEXT NOT NULL,
      amount_ht REAL NOT NULL,
      vat_rate REAL DEFAULT 0,
      vat_amount REAL NOT NULL DEFAULT 0,
      amount_ttc REAL NOT NULL,
      frequency TEXT DEFAULT 'ponctuel',
      recurring_expense_id TEXT,
      receipt_filename TEXT,
      receipt_original_name TEXT,
      comment TEXT
    );

    CREATE TABLE IF NOT EXISTS recurring_expenses (
      id TEXT PRIMARY KEY,
      object TEXT NOT NULL,
      party TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'autre',
      frequency TEXT NOT NULL DEFAULT 'mensuel',
      day_of_month INTEGER NOT NULL DEFAULT 5,
      amount_ht REAL NOT NULL,
      vat_rate REAL NOT NULL DEFAULT 0,
      vat_amount REAL NOT NULL DEFAULT 0,
      amount_ttc REAL NOT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      comment TEXT
    );

    CREATE TABLE IF NOT EXISTS client_directory (
      id TEXT PRIMARY KEY,
      name TEXT UNIQUE NOT NULL,
      billing_address TEXT DEFAULT '',
      default_contact TEXT DEFAULT '',
      insurer_company TEXT DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS field_notes (
      id TEXT PRIMARY KEY,
      mission_id TEXT,
      mission_code TEXT DEFAULT '',
      title TEXT NOT NULL,
      visit_date TEXT NOT NULL,
      location TEXT DEFAULT '',
      raw_text TEXT NOT NULL DEFAULT '',
      cleaned_text TEXT DEFAULT '',
      tags TEXT NOT NULL DEFAULT '[]',
      inbox_photos_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS mission_deadlines (
      id TEXT PRIMARY KEY,
      mission_id TEXT NOT NULL REFERENCES missions(id) ON DELETE CASCADE,
      mission_code TEXT NOT NULL,
      due_date TEXT NOT NULL,
      label TEXT NOT NULL,
      type TEXT NOT NULL DEFAULT 'autre',
      status TEXT NOT NULL DEFAULT 'a_venir',
      source TEXT DEFAULT 'manual',
      source_excerpt TEXT DEFAULT '',
      notes TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS knowledge_items (
      id TEXT PRIMARY KEY,
      category TEXT NOT NULL,
      title TEXT NOT NULL,
      tags TEXT NOT NULL DEFAULT '[]',
      content TEXT NOT NULL DEFAULT '',
      source_filename TEXT DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS sync_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);

  // Safe incremental schema migrations
  const alterStatements = [
    "ALTER TABLE report_drafts ADD COLUMN raw_field_notes TEXT DEFAULT ''",
    "ALTER TABLE missions ADD COLUMN custom_billing_threshold REAL DEFAULT 3500",
    "ALTER TABLE missions ADD COLUMN custom_vat_rate REAL DEFAULT 0.20",
    "ALTER TABLE missions ADD COLUMN guarantee_type TEXT DEFAULT 'RC'",
    "ALTER TABLE missions ADD COLUMN insurer_company TEXT",
    "ALTER TABLE missions ADD COLUMN insured_contact TEXT",
    "ALTER TABLE missions ADD COLUMN insured_reference TEXT",
    "ALTER TABLE missions ADD COLUMN broker_name TEXT",
    "ALTER TABLE missions ADD COLUMN broker_reference TEXT",
    "ALTER TABLE missions ADD COLUMN client_lawyer TEXT",
    "ALTER TABLE missions ADD COLUMN adverse_parties TEXT DEFAULT '[]'",
    "ALTER TABLE missions ADD COLUMN stake_amount REAL",
    "ALTER TABLE missions ADD COLUMN initial_stake_amount REAL",
    "ALTER TABLE missions ADD COLUMN stake_history TEXT DEFAULT '[]'",
    "ALTER TABLE missions ADD COLUMN judicial_expert TEXT",
    "ALTER TABLE missions ADD COLUMN preliminary_analysis TEXT DEFAULT ''",
    "ALTER TABLE missions ADD COLUMN pv_dommages_date TEXT DEFAULT ''",
    "ALTER TABLE missions ADD COLUMN expertise_operations TEXT DEFAULT '[]'",
    "ALTER TABLE expenses ADD COLUMN vat_rate REAL DEFAULT 0.20",
    "ALTER TABLE expenses ADD COLUMN receipt_original_name TEXT",
    "ALTER TABLE accounting_entries ADD COLUMN vat_rate REAL DEFAULT 0",
    "ALTER TABLE accounting_entries ADD COLUMN frequency TEXT DEFAULT 'ponctuel'",
    "ALTER TABLE accounting_entries ADD COLUMN recurring_expense_id TEXT",
    "ALTER TABLE accounting_entries ADD COLUMN receipt_filename TEXT",
    "ALTER TABLE accounting_entries ADD COLUMN receipt_original_name TEXT",
    "ALTER TABLE documents ADD COLUMN piece_number INTEGER",
    "ALTER TABLE documents ADD COLUMN section TEXT DEFAULT 'constatations'",
    "ALTER TABLE documents ADD COLUMN sub_section TEXT DEFAULT ''",
    "ALTER TABLE photos ADD COLUMN piece_number INTEGER",
    "ALTER TABLE photos ADD COLUMN sub_section TEXT DEFAULT 'terrain'",
    "ALTER TABLE missions ADD COLUMN is_judicial INTEGER DEFAULT 0",
    "ALTER TABLE missions ADD COLUMN co_signer TEXT DEFAULT ''",
    "ALTER TABLE documents ADD COLUMN document_group_id TEXT DEFAULT ''",
    "ALTER TABLE documents ADD COLUMN document_group_label TEXT DEFAULT ''",
    "ALTER TABLE documents ADD COLUMN source_origin TEXT DEFAULT ''",
    "ALTER TABLE attendees ADD COLUMN meeting_label TEXT DEFAULT ''",
    "ALTER TABLE attendees ADD COLUMN meeting_date TEXT DEFAULT ''",
    "ALTER TABLE missions ADD COLUMN assigned_to TEXT DEFAULT 'Valentine'",
    "ALTER TABLE missions ADD COLUMN memo_notes TEXT DEFAULT ''",
    "ALTER TABLE photos ADD COLUMN photo_group TEXT DEFAULT ''",
    "ALTER TABLE photos ADD COLUMN field_note_id TEXT DEFAULT ''",
    "ALTER TABLE recurring_expenses ADD COLUMN effective_from TEXT DEFAULT ''",
    "ALTER TABLE expenses ADD COLUMN actual_cost_ttc REAL",
    "ALTER TABLE expenses ADD COLUMN sncf_discount_applied INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE invoices ADD COLUMN updated_at TEXT",
  ];

  for (const stmt of alterStatements) {
    try {
      db.exec(stmt);
    } catch (_) {}
  }

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_invoices_mission_id ON invoices(mission_id);
    CREATE INDEX IF NOT EXISTS idx_invoices_number ON invoices(invoice_number);
    CREATE INDEX IF NOT EXISTS idx_invoice_lines_invoice_id ON invoice_lines(invoice_id);
    CREATE INDEX IF NOT EXISTS idx_activities_status_mission ON activities(status, mission_id);
    CREATE INDEX IF NOT EXISTS idx_activities_mission_id ON activities(mission_id);
    CREATE INDEX IF NOT EXISTS idx_activities_date ON activities(date);
    CREATE INDEX IF NOT EXISTS idx_activities_invoice_id ON activities(invoice_id);
    CREATE INDEX IF NOT EXISTS idx_expenses_status_mission ON expenses(status, mission_id);
    CREATE INDEX IF NOT EXISTS idx_expenses_mission_id ON expenses(mission_id);
    CREATE INDEX IF NOT EXISTS idx_expenses_invoice_id ON expenses(invoice_id);
    CREATE INDEX IF NOT EXISTS idx_accounting_month ON accounting_entries(month);
    CREATE INDEX IF NOT EXISTS idx_accounting_invoice_number ON accounting_entries(invoice_number);
    CREATE INDEX IF NOT EXISTS idx_field_notes_mission ON field_notes(mission_id);
    CREATE INDEX IF NOT EXISTS idx_deadlines_mission_date ON mission_deadlines(mission_id, due_date);
    CREATE INDEX IF NOT EXISTS idx_deadlines_status_date ON mission_deadlines(status, due_date);
    CREATE INDEX IF NOT EXISTS idx_knowledge_category ON knowledge_items(category);
  `);

  // Seed default recurring expenses from Valentine's Compta_2026.xlsx if empty
  const recCount = db.prepare('SELECT COUNT(*) as c FROM recurring_expenses').get() as { c: number };
  if (recCount.c === 0) {
    const insertRec = db.prepare(`
      INSERT INTO recurring_expenses (id, object, party, category, frequency, day_of_month, amount_ht, vat_rate, vat_amount, amount_ttc, active, comment)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
    `);
    const defaultRecurring = [
      ['rec-loyer', 'Loyer mensuel', 'Pecheux', 'loyer', 'mensuel', 1, 1050.00, 0, 0, 1050.00, 'Prélèvement mensuel cabinet'],
      ['rec-april', 'Assurance scooter', 'April', 'assurance', 'mensuel', 5, 50.63, 0, 0, 50.63, 'Exonéré de TVA'],
      ['rec-generali', 'Prélèvement mutuelle', 'GENERALI Vie', 'assurance', 'mensuel', 5, 390.85, 0, 0, 390.85, 'Selon courrier du 01/02/2026'],
      ['rec-urssaf', 'URSSAF', 'URSSAF IDF', 'charges_sociales', 'mensuel', 5, 11881.00, 0, 0, 11881.00, 'Sauf régularisation nov (12 001 €) et déc (11 884 €)'],
      ['rec-paybyphone', 'Abonnement stationnement', 'PayByPhone', 'transport', 'mensuel', 9, 38.00, 0, 0, 38.00, 'Forfait mensuel stationnement'],
      ['rec-adis-prev', 'Prélèvement prévoyance', 'ADIS', 'assurance', 'mensuel', 10, 532.20, 0, 0, 532.20, 'Contrat prévoyance Madelin'],
      ['rec-sfr-mob', 'Abonnement mobile', 'SFR', 'telecom', 'mensuel', 12, 9.16, 0.20, 1.83, 10.99, 'Forfait mobile pro (modifiable si hors-forfait étranger)'],
      ['rec-sfr-fixe', 'Abonnement fixe-internet', 'SFR', 'telecom', 'mensuel', 13, 16.66, 0.20, 3.33, 19.99, 'Fibre / Box cabinet'],
      ['rec-corgeco', 'Expert comptable', 'CORGECO', 'comptabilite', 'mensuel', 15, 169.01, 0.20, 33.80, 202.81, 'Honoraires cabinet comptable'],
      ['rec-urssaf-sal', 'Charges salarié', 'URSSAF IDF', 'charges_sociales', 'mensuel', 15, 113.00, 0, 0, 113.00, 'Cotisations sociales salarié'],
      ['rec-adis-ret', 'Prélèvement retraite complémentaire', 'ADIS', 'charges_sociales', 'mensuel', 20, 518.26, 0, 0, 518.26, 'Retraite complémentaire'],
      ['rec-icloud', 'Abonnement APPLE Cloud', 'APPLE', 'logiciel', 'mensuel', 24, 8.33, 0.20, 1.66, 9.99, 'Stockage iCloud Drive 2 To'],
      ['rec-paie', 'Prestation paye', 'fiche-paie.net', 'comptabilite', 'mensuel', 25, 9.90, 0.20, 1.98, 11.88, 'Édition bulletin de paie'],
    ];
    const tx = db.transaction(() => {
      for (const r of defaultRecurring) {
        insertRec.run(...r);
      }
    });
    tx();
  }

  // Seed default VP Expertise knowledge items (checklists, clauses, report guide) if empty
  const knCount = db.prepare('SELECT COUNT(*) as c FROM knowledge_items').get() as { c: number };
  if (knCount.c === 0) {
    const insertKn = db.prepare(`
      INSERT INTO knowledge_items (id, category, title, tags, content, source_filename, is_active)
      VALUES (?, ?, ?, ?, ?, '', 1)
    `);
    const defaultKnowledge = [
      [
        'kn-pb-essieux',
        'pense_bete',
        'Check-list Essieux, Bogies & Trains de roues',
        JSON.stringify(['essieu', 'bogie', 'roue', 'ferroviaire', 'déraillement']),
        [
          '• Relevé complet du n° UIC du véhicule / wagon et de la plaque constructeur.',
          '• Identification de l’essieu concerné (essieu 1..4, côté droit/gauche, sens de marche).',
          '• Mesure / relevé visuel du boudin, table de roulement (plats, écaillages, fissuration thermique) et côte d’écartement des faces internes.',
          '• État des boîtes d’essieu (traces de fuite de graisse, échauffement, décoloration, serrage), ressorts de suspension et amortisseurs.',
          '• Vérifier la date et le lieu de la dernière révision / reprofilage et demander le PV de contrôle géométrique.',
        ].join('\n'),
      ],
      [
        'kn-pb-chassis',
        'pense_bete',
        'Check-list Châssis, Attelage, Tampons & Marquages UIC',
        JSON.stringify(['châssis', 'longeron', 'tampon', 'attelage', 'UIC']),
        [
          '• Photographies d’ensemble 3/4 avant/arrière + plaque constructeur + cartouche UIC (tare, charge, Vmax, régime de freinage).',
          '• Contrôle visuel des longerons, traverses de tête et soudures d’angle (déformation, flambage, fissure fraîche vs corrosion ancienne).',
          '• État des tampons (course, enfoncement, faux-équerrage) et de l’attelage à vis / automatique.',
          '• Relevé des organes de frein (semelles, disques, distributeur, robinet d’isolement, timonerie).',
          '• Comparaison symétrique côté sain / côté endommagé avec témoin d’échelle ou réglet.',
        ].join('\n'),
      ],
      [
        'kn-pb-pieces',
        'pense_bete',
        'Pièces systématiques à réclamer (RC / Dommages / Judiciaire)',
        JSON.stringify(['pièces', 'contradictoire', 'ATESS', 'maintenance', 'devis']),
        [
          '• Enregistrements de conduite / données ATESS ou Teloc encadrant l’événement.',
          '• Carnet d’entretien, dernières fiches de visite périodique (VP / VG) et historique de reprofilage ou remplacement d’organes.',
          '• Constat contradictoire initial, avis de sinistre, plans de voie ou PV d’infrastructure.',
          '• Devis détaillés de remise en état distinguant strictement pièces, main-d’œuvre, manutention/acheminement et éventuelle vétusté ou maintenance courante.',
          '• Justificatifs d’immobilisation / perte d’exploitation si réclamée (contrats de location, taux d’utilisation).',
        ].join('\n'),
      ],
      [
        'kn-cl-reserve-prelim',
        'clause',
        'Réserve — Constatations préliminaires sans préjuger des responsabilités',
        JSON.stringify(['réserve', 'constatations', 'responsabilité']),
        'Les présentes constatations sont strictement factuelles et matérialisent l’état des matériels examiné lors des opérations d’expertise. Elles ne sauraient en aucun cas valoir prise de position sur les causes techniques définitives ni sur les responsabilités juridiques, lesquelles demeurent réservées jusqu’à communication de l’ensemble des pièces demandées.',
      ],
      [
        'kn-cl-demontage',
        'clause',
        'Réserve — Démontage contradictoire préalable aux conclusions techniques',
        JSON.stringify(['démontage', 'contradictoire', 'essieu', 'organe']),
        'L’examen visuel externe ne permettant pas d’accéder aux organes internes, toute conclusion technique définitive sur l’origine de l’avarie demeure subordonnée à la réalisation d’un démontage contradictoire en atelier, en présence de l’ensemble des parties convoquées et sous réserve de conservation intacte des pièces déposées.',
      ],
      [
        'kn-mod-charte',
        'modele_rapport',
        'Charte rédactionnelle VP Expertise (Constatations & Note technique)',
        JSON.stringify(['style', 'rapport', 'constatations', 'note_technique']),
        [
          '1. Ton sobre, neutre, précis et factuel d’ingénieure mécanicienne / experte ferroviaire.',
          '2. Toujours séparer : (a) Faits & Contexte (données mandant / date / lieu / matériel identifié), (b) Constatations matérielles directes avec renvois [Photo N] et [Pièce n°X], (c) Dires et déclarations des parties clairement attribués (« Selon l’assuré… »), (d) Points restant à vérifier / pièces manquantes.',
          '3. Ne jamais affirmer une cause non démontrée ni imputer une faute ou responsabilité sans élément contradictoire établi.',
          '4. Phrases courtes et structurées, vocabulaire ferroviaire exact (bogie, boîte d’essieu, boudin, table de roulement, longeron, traverse de tête, attelage, timonerie de frein).',
        ].join('\n'),
      ],
    ];
    const txKn = db.transaction(() => {
      for (const item of defaultKnowledge) {
        insertKn.run(...item);
      }
    });
    txKn();
  }
}
