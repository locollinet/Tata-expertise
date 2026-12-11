// Types métier partagés pour l'application Rocco — VP Expertise

export type MissionStatus = 
  | 'en_cours' 
  | 'attente_pieces' 
  | 'reunion_planifiee' 
  | 'rapport_remis' 
  | 'accord_en_cours' 
  | 'cloture';

export type DossierVoletKey =
  | 'garde'          // 1. Page de garde (File Register)
  | 'contrats'       // 2. Contrats client / Assuré
  | 'constatations'  // 3. Constatations immédiates (Jour J, visites terrain, extractions techniques & enregistreurs)
  | 'contradictoire' // 4. Respect du contradictoire (Mises en cause, convocations, dires, LRAR)
  | 'prejudice'      // 5. Comptes du préjudice (Tableau de décompte + justificatifs liés)
  | 'rapports';      // 6. Rapports émis (Packages datés + PJ numérotées + projet de rapport)

export type GuaranteeType =
  | 'RC'
  | 'Dommages'
  | 'TRME'
  | 'EAD'
  | 'Autre';

export const GUARANTEE_TYPE_OPTIONS: GuaranteeType[] = [
  'RC',
  'Dommages',
  'TRME',
  'EAD',
  'Autre',
];

export function parseGuaranteeTypes(raw?: string | null): string[] {
  if (!raw || !String(raw).trim()) return ['RC'];
  const tokens = String(raw)
    .split(/\s*(?:\+|,|\/|;|\bet\b)\s*/i)
    .map((t) => t.trim())
    .filter(Boolean);
  const normalized: string[] = [];
  for (const tok of tokens) {
    const low = tok.toLowerCase();
    let canonical = tok;
    if (low === 'rc') canonical = 'RC';
    else if (low === 'dommage' || low === 'dommages') canonical = 'Dommages';
    else if (low === 'trme') canonical = 'TRME';
    else if (low === 'ead') canonical = 'EAD';
    else if (low === 'autre') canonical = 'Autre';
    if (!normalized.includes(canonical)) normalized.push(canonical);
  }
  return normalized.length > 0 ? normalized : ['RC'];
}

export function formatGuaranteeTypes(types: string[]): string {
  const cleaned = Array.from(
    new Set(types.map((t) => String(t || '').trim()).filter(Boolean))
  );
  return cleaned.length > 0 ? cleaned.join(' + ') : 'RC';
}

export interface ClientDirectoryEntry {
  id: string;
  name: string;
  billing_address: string;
  default_contact?: string;
  insurer_company?: string;
  updated_at?: string;
}

export interface AdverseParty {
  id?: string;
  party_name: string;    // Ex: SGP, VINCI...
  insurer_name?: string; // Compagnie tiers (ex: TRC, AXA, Allianz...)
  expert_firm?: string;  // Cabinet du confrère (ex: SARETEC, Polyexpert, Stelliant...)
  expert_name?: string;  // Nom du confrère (ex: Stefan LAWRUK)
  lawyer_name?: string;  // Avocat tiers éventuel
  reference?: string;    // Référence éventuelle de la partie adverse / confrère
}

export interface ExpertiseOperationRow {
  id: string;
  label: string;         // Ex: "1", "2", "3", "4", "5", "Définitif"
  expertise_date?: string; // Date d'opération d'expertise (ex: 2026-07-22)
  report_date?: string;    // Date d'émission du rapport (ex: 2026-07-28)
  quantum?: number | null; // Quantum évalué (ex: 838222.02)
  invoice_number?: string; // Numéro de facture liée (ex: 2026-071)
  invoice_amount_ht?: number | null; // Montant HT (ex: 5105.16)
  invoice_date?: string;   // Date de facture (ex: 2026-07-28)
}

export interface StakeEntry {
  id: string;
  date: string;          // YYYY-MM-DD
  amount: number;        // Montant estimatif du préjudice en €
  note?: string;         // Ex: "Estimation à l'ouverture", "Réévaluation après chiffrage contradictoire"
}

export interface DamageLine {
  id: string;
  mission_id: string;
  mission_code: string;
  category: string;        // Ex: Matériel roulant, Infrastructure, Perte d'exploitation, Frais de secours, Autre
  label: string;           // Poste / Désignation
  claimed_amount: number;  // Montant réclamé (€ HT)
  claimed_amount_ht?: number; // Alias
  retained_amount: number; // Montant retenu par Valentine (€ HT)
  retained_amount_ht?: number; // Alias
  comment?: string;        // Observation / analyse (ex: réfaction maintenance courante)
  notes?: string;          // Alias
  piece_numbers: number[]; // Numéros de pièces jointes liées (ex: [4, 12])
  order_index: number;
  created_at: string;
}

export interface IssuedReport {
  id: string;
  mission_id: string;
  mission_code: string;
  report_type: string;     // Ex: Rapport préliminaire, Rapport d'étape, Rapport définitif, Note technique
  title: string;           // Ex: Rapport du 12 juillet 2026
  sent_date: string;       // YYYY-MM-DD
  issued_date?: string;    // Alias
  recipient: string;       // Mandant / Destinataire
  filename?: string | null;
  original_name?: string | null;
  attached_piece_numbers: number[]; // Liste des pièces numérotées envoyées dans ce package
  notes?: string;
  created_at: string;
}

export interface Mission {
  id: string;
  code: string; // N/Réf. Ex: VP2026922
  title: string; // Ex: ALSTOM - SGP Ligne 18...
  case_reference: string; // Réf. Client / Compagnie (V/Réf.) Ex: 11161461
  guarantee_type?: GuaranteeType | string; // Garantie / Type de mission : RC | Dommages | TRME | EAD | Autre
  status: MissionStatus;
  insurance_client: string; // Donneur d'ordre / Client (facturé) Ex: AXA XL
  client_contact?: string; // Interlocuteur donneur d'ordre Ex: Yannick DELAUNAY
  insurer_company?: string; // Compagnie (si distincte du donneur d'ordre)
  insurer_contact?: string; // Interlocuteur compagnie / assureur (alias)
  insured_party?: string; // Assuré Ex: ALSTOM (ou "= Client" / "N/A")
  insured_contact?: string; // Interlocuteur assuré Ex: GARNIER / I DELTOMBE MOREIRA
  insured_reference?: string; // Réf. Assuré
  broker_name?: string; // Courtier (ou "N/A")
  broker_reference?: string; // Réf. Courtier
  client_lawyer?: string; // Avocat (du client / assuré)
  third_parties?: string; // Texte libre historique (rétrocompatibilité)
  adverse_parties?: AdverseParty[]; // Parties adverses structurées avec compagnie tiers, confrères, avocat tiers
  stake_amount?: number | null; // Enjeu / Quantum actuel du dossier (€)
  initial_stake_amount?: number | null; // Enjeu initial (€)
  stake_history?: StakeEntry[]; // Historique de l'évolution de l'enjeu
  court_reference?: string; // Tribunal Ex: Tribunal Judiciaire de Nanterre
  judicial_expert?: string; // Expert judiciaire désigné (si expertise judiciaire)
  is_judicial?: boolean; // Mode dossier judiciaire (débloque NAP, Pré-rapport, Dires de partie 1..N)
  co_signer?: string; // Co-signataire éventuel (ex: Alexandre Popineau)
  assigned_to?: string; // Qui suit le dossier : 'Valentine' | 'Collaborateur' | nom personnalisé
  incident_date?: string;
  reception_date: string;
  description: string; // Briève description
  preliminary_analysis?: string; // Analyse préliminaire / Commentaires (Synthesis Table)
  pv_dommages_date?: string; // Date PV Dommages (Synthesis Table)
  expertise_operations?: ExpertiseOperationRow[]; // Tableau Opérations d'expertise / Rapports / Quantum / Factures
  current_step: string;
  next_action: string;
  next_deadline?: string;
  billing_contact_name?: string;
  billing_address?: string;
  custom_hourly_rate?: number; // Défaut: 190 €/h
  custom_travel_rate?: number; // Défaut: 135 €/h
  custom_km_rate?: number; // Défaut: 0.95 €/km
  custom_billing_threshold?: number; // Défaut: 3500 €
  custom_vat_rate?: number; // Défaut: 0.20
  unbilled_hours?: number;
  unbilled_expenses?: number;
  total_unbilled_ht?: number;
  total_billed_ht?: number;
  invoices_count?: number;
  last_invoice_date?: string | null;
  last_invoice_number?: string | null;
  activities?: Activity[];
  expenses?: Expense[];
  attendees?: Attendee[];
  communications?: Communication[];
  registered_mails?: RegisteredMail[];
  travels?: TravelOrder[];
  damage_lines?: DamageLine[];
  issued_reports?: IssuedReport[];
  documents?: MissionDocument[];
  photos?: Photo[];
  report_draft?: ReportDraft;
  memo_notes?: string;
  field_notes?: FieldNote[];
  deadlines?: MissionDeadline[];
  created_at: string;
  updated_at: string;
}

export const PHOTO_GROUP_PRESETS = [
  'Vue générale',
  'Plaque constructeur',
  'Châssis',
  'Essieux / Bogie',
  'Freinage / Attelage',
  'Détail avarie',
  'Environnement / Voie',
  'Autre',
] as const;

export interface InboxPhotoRef {
  id: string;
  filename: string;
  original_name: string;
  caption: string;
  photo_group?: string;
  taken_at?: string;
}

export interface FieldNote {
  id: string;
  mission_id: string | null;
  mission_code: string;
  title: string;
  visit_date: string;
  location?: string;
  raw_text: string;
  cleaned_text?: string;
  tags: string[];
  inbox_photos?: InboxPhotoRef[];
  photos?: Photo[];
  created_at: string;
  updated_at: string;
}

export type DeadlineType =
  | 'deplacement'
  | 'reunion'
  | 'dire'
  | 'rapport'
  | 'relance_pieces'
  | 'facturation'
  | 'autre';

export type DeadlineStatus = 'a_venir' | 'fait' | 'annule';

export interface MissionDeadline {
  id: string;
  mission_id: string;
  mission_code: string;
  due_date: string;
  label: string;
  type: DeadlineType;
  status: DeadlineStatus;
  source?: 'manual' | 'memo_ai' | 'field_note_ai' | 'travel';
  source_excerpt?: string;
  notes?: string;
  created_at: string;
  updated_at?: string;
}

export type KnowledgeCategory = 'pense_bete' | 'clause' | 'modele_rapport';

export interface KnowledgeItem {
  id: string;
  category: KnowledgeCategory;
  title: string;
  tags: string[];
  content: string;
  source_filename?: string;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface EvidenceItem {
  id: string;
  mission_id: string;
  mission_code: string;
  title: string;
  type: 'photo' | 'document' | 'constat';
  file_url?: string;
  filename: string;
  file_size?: number;
  mime_type?: string;
  caption?: string;
  taken_at?: string;
  order_index?: number;
  piece_number?: number;
  section?: DossierVoletKey;
  is_selected_for_report?: boolean;
  created_by?: string;
  created_at: string;
}

export type ActivityCategory = 
  | 'etude_documents'
  | 'expertise'
  | 'reunion_assureurs'
  | 'reunion_assure'
  | 'redaction'
  | 'deplacement'
  // Compatibilité rétroactive
  | 'analyse'
  | 'visio'
  | 'reunion'
  | 'echanges_tel';

export const ACTIVITY_CATEGORY_LABELS: Record<ActivityCategory, string> = {
  etude_documents: 'Étude de documents, gestion du dossier',
  expertise: 'Expertise',
  reunion_assureurs: 'Réunion avec les assureurs',
  reunion_assure: 'Réunion avec l’assuré',
  redaction: 'Rédaction Expert',
  deplacement: 'Déplacement expert',
  // Alias de rétrocompatibilité
  analyse: 'Étude de documents, gestion du dossier',
  visio: 'Réunion avec les assureurs',
  reunion: 'Expertise',
  echanges_tel: 'Étude de documents, gestion du dossier',
};

export type ActivityStatus = 
  | 'a_facturer'
  | 'brouillon_facture'
  | 'reserve'
  | 'facture'
  | 'non_facturable';

export interface Activity {
  id: string;
  mission_id: string;
  mission_code: string;
  date: string; // YYYY-MM-DD
  category: ActivityCategory;
  label: string;
  hours: number;
  hourly_rate: number;
  total_ht: number;
  billable: boolean;
  status: ActivityStatus;
  invoice_id?: string | null;
  notes?: string | null;
  created_at: string;
}

export type ExpenseCategory = 
  | 'train'
  | 'avion'
  | 'transport'
  | 'km'
  | 'peage'
  | 'location_voiture'
  | 'repas'
  | 'hotel'
  | 'parking'
  | 'taxi'
  | 'autre'
  // Compatibilité rétroactive
  | 'peage_parking';

export const EXPENSE_CATEGORY_LABELS: Record<ExpenseCategory, string> = {
  train: 'Frais de déplacement (train)',
  avion: 'Frais de déplacement (avion)',
  transport: 'Transport (métro, tram, train, avion)',
  km: 'Frais kilométriques',
  peage: 'Péage',
  location_voiture: 'Voiture de location',
  repas: 'Repas',
  hotel: 'Hôtel',
  parking: 'Parking',
  taxi: 'Taxi',
  autre: 'Autre frais',
  peage_parking: 'Parking / Péage',
};

export type ExpenseStatus = 
  | 'a_facturer'
  | 'reserve'
  | 'facture'
  | 'refuse';

export interface Expense {
  id: string;
  mission_id: string;
  mission_code: string;
  date: string; // YYYY-MM-DD
  category: ExpenseCategory;
  label: string;
  quantity: number;
  unit_price: number;
  total_ht: number;
  vat_rate?: number;
  vat_amount: number;
  total_ttc: number;
  actual_cost_ttc?: number | null;
  sncf_discount_applied?: boolean;
  receipt_filename?: string | null;
  receipt_original_name?: string | null;
  status: ExpenseStatus;
  invoice_id?: string | null;
  is_refacturable: boolean;
  created_at: string;
}

export type InvoiceStatus = 
  | 'brouillon'
  | 'emis'
  | 'regle_partiel'
  | 'regle'
  | 'annule';

export interface InvoiceLine {
  id: string;
  invoice_id: string;
  activity_id?: string | null;
  expense_id?: string | null;
  description: string;
  quantity: number;
  time_spent?: number | null;
  unit_price_ht: number;
  total_ht: number;
  order_index: number;
}

export interface InvoicePayerSplit {
  payer_name?: string;
  name?: string;
  ref?: string;
  percentage: number;
  amount_ht: number;
  amount_ttc?: number;
  net_payable?: number;
  paid?: boolean;
  paid_date?: string | null;
}

export interface Invoice {
  id: string;
  invoice_number: string; // Ex: 2026-097
  mission_id: string;
  mission_code: string;
  client_name: string;
  client_address: string;
  subject: string;
  case_title: string;
  client_ref: string;
  our_ref: string;
  date: string; // YYYY-MM-DD
  total_ht: number;
  vat_rate: number; // 0.20
  vat_amount: number;
  total_ttc: number;
  advance_amount: number;
  net_payable: number;
  status: InvoiceStatus;
  payment_date?: string | null;
  payment_method?: string | null;
  paid_amount: number;
  split_details?: InvoicePayerSplit[] | null;
  payments?: InvoicePaymentRecord[];
  lines?: InvoiceLine[];
  client_email?: string | null;
  docx_path?: string | null;
  created_at: string;
  updated_at: string;
}

export interface CreditNote {
  id: string;
  credit_number: string; // Ex: AV-2026-001
  original_invoice_id: string;
  original_invoice_number: string;
  mission_id: string;
  mission_code: string;
  date: string;
  reason: string;
  total_ht: number;
  vat_amount: number;
  total_ttc: number;
  created_at: string;
}

export interface Attendee {
  id: string;
  mission_id: string;
  name: string;
  organization: string;
  role: string;
  email?: string;
  phone?: string;
  present_on_site: boolean;
  present_remote: boolean;
  presence_type?: 'site' | 'visio';
  meeting_label?: string; // Ex: "Constatations du 29/10/2026"
  meeting_date?: string; // YYYY-MM-DD ou JJ/MM/AAAA
}

export interface Photo {
  id: string;
  mission_id: string;
  filename: string;
  original_name: string;
  caption: string;
  taken_at?: string;
  order_index: number;
  piece_number?: number;
  sub_section?: 'jour_j' | 'terrain' | 'extractions';
  photo_group?: string;
  field_note_id?: string | null;
  is_selected_for_report: boolean;
  created_at: string;
}

export type DocumentCategory = 
  | 'contrat_client'
  | 'contrat'
  | 'constatation_jour_j'
  | 'photo_terrain'
  | 'extraction_technique'
  | 'emargement_pv'
  | 'note_technique'
  | 'procedure_dires'
  | 'judicial_nap'
  | 'judicial_pre_rapport'
  | 'judicial_dire'
  | 'courrier_adverse'
  | 'justificatif_prejudice'
  | 'devis_facture'
  | 'rapport_emis'
  | 'rapport_technique'
  | 'capture_ecran'
  | 'justificatif_frais'
  | 'autre';

export interface MissionDocument {
  id: string;
  mission_id: string;
  mission_code: string;
  piece_number?: number;
  section?: DossierVoletKey;
  sub_section?: string;
  filename: string;
  original_name: string;
  mime_type: string;
  file_size: number;
  category: DocumentCategory;
  caption: string;
  document_group_id?: string; // Regrouper Dire + N annexes
  document_group_label?: string; // Ex: "Dire Partie 1 du 12/10 + 4 annexes"
  source_origin?: string; // Ex: "Assuré", "Partie adverse", "Atelier"
  is_selected_for_report: boolean;
  created_at: string;
}

export interface ReportDraft {
  id: string;
  mission_id: string;
  mission_code: string;
  title: string;
  version: number;
  section_facts: string;
  section_observations: string;
  section_analysis: string; // Analyse technique experte
  section_conclusions: string;
  raw_field_notes?: string; // Notes brutes de terrain Apple Notes
  attendees?: Attendee[];
  selected_photos?: Photo[];
  created_at: string;
  updated_at: string;
}

export interface Communication {
  id: string;
  mission_id: string;
  mission_code: string;
  direction: 'in' | 'out';
  sender: string;
  recipient: string;
  date: string;
  subject: string;
  body: string;
  body_Summary?: string;
  importance: 'haute' | 'normale' | 'basse';
  urgency: 'urgente' | 'normale';
  status: 'a_traiter' | 'en_cours' | 'repondu' | 'archive';
  next_action?: string;
  draft_reply?: string;
  created_at: string;
}

export interface TravelChecklistItem {
  id: string;
  label: string;
  done: boolean;
}

export interface TravelOrder {
  id: string;
  mission_id: string;
  mission_code: string;
  destination: string;
  start_date: string;
  end_date: string;
  train_info?: string;
  hotel_info?: string;
  notes?: string;
  checklist: TravelChecklistItem[];
  status: 'prevu' | 'confirme' | 'effectue' | 'annule';
  created_at: string;
}

export interface RegisteredMail {
  id: string;
  mission_id: string;
  mission_code: string;
  recipient: string;
  subject: string;
  tracking_number?: string;
  status: 'a_preparer' | 'prepare' | 'expedie' | 'distribue';
  sent_date?: string;
  notes?: string;
  created_at: string;
}

export type RecurringFrequency = 'ponctuel' | 'mensuel' | 'trimestriel' | 'annuel';

export interface InvoicePaymentRecord {
  id: string;
  date: string;
  party: string;
  amount_ht: number;
  vat_amount: number;
  amount_ttc: number;
  comment?: string;
}

export interface RecurringExpense {
  id: string;
  object: string; // Ex: Abonnement mobile, Loyer mensuel, URSSAF, Expert comptable
  party: string; // Ex: SFR, Pecheux, URSSAF IDF, CORGECO
  category: string; // Ex: telecom, loyer, charges_sociales, assurance, comptabilite, logiciel, transport, autre
  frequency: RecurringFrequency;
  day_of_month: number; // 1..28
  amount_ht: number;
  vat_rate: number; // 0, 0.055, 0.10, 0.20
  vat_amount: number;
  amount_ttc: number;
  active: boolean;
  effective_from?: string; // YYYY-MM : mois d'application de la dernière modification (ne touche jamais le passé)
  comment?: string;
}

export interface AccountingEntry {
  id: string;
  month: string; // YYYY-MM
  type: 'depense' | 'recette';
  piece_number?: string;
  date: string;
  invoice_number?: string;
  mission_code?: string;
  object: string;
  party: string;
  amount_ht: number;
  vat_rate?: number;
  vat_amount: number;
  amount_ttc: number;
  frequency?: RecurringFrequency;
  recurring_expense_id?: string | null;
  receipt_filename?: string | null;
  receipt_original_name?: string | null;
  comment?: string;
}

export interface BankStatementItem {
  id: string;
  date: string; // YYYY-MM-DD
  raw_label: string;
  amount: number; // Positif (montant absolu)
  type: 'credit' | 'debit';
  status: 'matched' | 'unmatched_bank' | 'unmatched_book' | 'refund_pair' | 'refund_validated';
  matched_entity_type?: 'invoice' | 'accounting_entry' | 'expense';
  matched_entity_id?: string;
  matched_entity_label?: string;
  suggested_category?: ExpenseCategory | string;
  confidence?: number;
  pair_id?: string;
  paired_item_id?: string;
  paired_label?: string;
  paired_date?: string;
  suggested_justification?: string;
  justification?: string;
}

export interface BankReconciliationReport {
  id: string;
  month: string; // YYYY-MM
  filename: string;
  generated_at: string;
  total_bank_credits: number;
  total_bank_debits: number;
  total_book_credits: number;
  total_book_debits: number;
  discrepancy: number;
  is_balanced: boolean;
  matched_count: number;
  unmatched_bank_count: number;
  unmatched_book_count: number;
  refund_pairs_count?: number;
  statement_filename?: string;
  items: BankStatementItem[];
  unmatched_book_items: Array<{
    id: string;
    type: 'recette' | 'depense';
    label: string;
    amount: number;
    date: string;
    invoice_number?: string;
    mission_code?: string;
  }>;
  summary_message: string;
}

export interface MissingReceiptExpense {
  id: string;
  mission_id: string;
  mission_code: string;
  mission_title: string;
  date: string;
  category: string;
  label: string;
  total_ttc: number;
  total_ht: number;
  is_refacturable: boolean;
}

export interface DashboardUnpaidInvoice {
  id: string;
  invoice_number: string;
  mission_id: string;
  mission_code: string;
  client_name: string;
  date: string;
  total_ht: number;
  total_ttc: number;
  net_payable: number;
  paid_amount: number;
  remaining_ttc: number;
  days_since_issued: number;
  status: 'emis' | 'regle_partiel';
}

export interface DashboardDormantMission {
  id: string;
  code: string;
  title: string;
  insurance_client: string;
  status: MissionStatus;
  last_movement_date: string;
  days_inactive: number;
  unbilled_ht: number;
}

export interface DashboardSummary {
  urgent_actions: Array<{
    id: string;
    mission_code: string;
    mission_title: string;
    label: string;
    deadline?: string;
    type: 'rappel_facturation' | 'echeance' | 'email_urgent' | 'rapport_a_finaliser' | 'deplacement';
  }>;
  total_unbilled_ht: number;
  missions_over_threshold_count: number;
  unbilled_hours_total: number;
  pending_emails_count: number;
  active_missions_count: number;
  monthly_revenue_ht: number;
  latest_invoices: Invoice[];
  upcoming_travels: TravelOrder[];
  missing_receipts?: MissingReceiptExpense[];
  unpaid_invoices?: DashboardUnpaidInvoice[];
  unpaid_invoices_count?: number;
  unpaid_total_ttc?: number;
  dormant_missions?: DashboardDormantMission[];
  dormant_missions_count?: number;
  upcoming_deadlines?: Array<MissionDeadline & { mission_title: string; insurance_client: string; days_until: number }>;
  post_travel_billing_reminders?: Array<{
    id: string;
    mission_id: string;
    mission_code: string;
    mission_title: string;
    due_date: string;
    label: string;
    unbilled_ht: number;
  }>;
  inbox_field_notes_count?: number;
}

export type DeliverableType =
  | 'mise_en_cause'
  | 'convocation'
  | 'mec_convocation'
  | 'courrier_position'
  | 'constatations'
  | 'note_situation'
  | 'note_technique'
  | 'rapport_ead';

export interface DeliverableRequestPayload {
  deliverable_type: DeliverableType;
  doc_date?: string;
  recipient_name?: string;
  recipient_address?: string;
  recipient_email?: string;
  copy_emails?: string;
  subject?: string;
  convocation_posture?: 'convoque' | 'convoquee' | 'spontanee';
  convocation_caller?: string;
  meeting_date?: string;
  meeting_time?: string;
  meeting_place?: string;
  meeting_address?: string;
  include_epi?: boolean;
  include_photos?: boolean;
  include_damage_table?: boolean;
  co_signer?: string;
  body_text?: string;
  facts_text?: string;
  context_text?: string;
  observations_text?: string;
  analysis_text?: string;
  prejudice_text?: string;
  conclusion_text?: string;
  attendee_filter_meeting?: string;
  archive_as_issued?: boolean;
}
