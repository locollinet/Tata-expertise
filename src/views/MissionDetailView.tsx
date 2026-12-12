import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  ArrowLeft, Clock, Receipt, FileText, Mail, Train, Plus, Trash2, Download,
  CheckCircle2, AlertCircle, Save, ExternalLink, Calendar, Copy, Check,
  FolderOpen, UploadCloud, Paperclip, FileSpreadsheet, Eye, ShieldCheck, Sliders, Camera,
  ChevronDown, Edit3, Archive, RotateCcw, Users, Scale, Calculator, Send, Sparkles, Package, Building2, TrendingUp, Shield, X, Search, Pencil, UserCheck
} from 'lucide-react';
import { api } from '../api.js';
import {
  ACTIVITY_CATEGORY_LABELS,
  EXPENSE_CATEGORY_LABELS,
  DossierVoletKey,
  AdverseParty,
  DamageLine,
  IssuedReport,
  MissionDocument,
  Mission,
  Activity,
  Expense,
  Invoice,
  ClientDirectoryEntry,
  GuaranteeType,
  GUARANTEE_TYPE_OPTIONS,
  parseGuaranteeTypes,
  formatGuaranteeTypes,
  ExpertiseOperationRow,
  DeliverableType,
} from '@shared/types.js';
import { MissionRatesSettings } from '../components/MissionRatesSettings.js';
import { EditInvoiceModal } from '../components/EditInvoiceModal.js';
import {
  syncFileToLocalMacFolder,
  syncComptaFileToMac,
  mirrorEvidenceToFirestore,
  VOLET_TO_MAC_FOLDER,
  getMacSubFolderForEvidence,
  isLocalSyncConnected,
  getLocalSyncFolderName,
  scanUntrackedMacFilesForMission,
  ensureMissionFolderOnMac,
  VALENTINE_FOLDERS,
  UntrackedMacFile,
} from '../utils/localFolderSync.js';
import { CloudFileAnchor, CloudMediaImg, useResolvedUploadUrl } from '../components/CloudFileLink.js';
import { uploadFileToCloudStorage, restoreMissingUploadsToServer } from '../utils/storageSync.js';
import {
  scheduleAutoSyncToFirestore,
  flushPendingSyncToFirestore,
  ensureServerHydratedBeforeWrite,
  observeServerSyncHeaders,
} from '../utils/firestoreSync.js';
import { compressPhotoForUpload } from '../utils/imageCompression.js';
import { SmartMemoDeadlinesCard } from '../components/SmartMemoDeadlinesCard.js';
import { FieldNotesPanel } from '../components/FieldNotesPanel.js';
import { ReportAIStudioPanel } from '../components/ReportAIStudioPanel.js';

interface MissionDetailViewProps {
  missionId: string;
  missions?: Mission[];
  initialMission?: any;
  initialVolet?: DossierVoletKey;
  sourceTab?: 'today' | 'missions' | 'pointages' | 'billing';
  onBack: () => void;
  onSwitchMission?: (newMissionCodeOrId: string, currentVolet?: DossierVoletKey) => void;
  onCacheMission?: (mission: any) => void;
  onOpenQuickAdd: (missionId: string, defaultTab?: 'activity' | 'expense' | 'photo') => void;
  onEditActivity?: (act: Activity) => void;
  onEditExpense?: (exp: Expense) => void;
  onPrepareBilling: (missionId: string) => void;
  onDataChanged?: () => void;
  onFlashLogHours?: (mission: Mission, hours: number) => void;
  flashingKey?: string | null;
}

const VOLETS_CONFIG: Array<{
  key: DossierVoletKey;
  num: string;
  label: string;
  macFolder: string;
}> = [
  { key: 'garde', num: '01', label: 'Fiche de présentation', macFolder: VALENTINE_FOLDERS.elements_mission },
  { key: 'contrats', num: '02', label: 'Éléments mission & Contrats', macFolder: `${VALENTINE_FOLDERS.elements_mission} / ${VALENTINE_FOLDERS.contrats}` },
  { key: 'constatations', num: '03', label: 'RCI-Photos & Opérations', macFolder: `${VALENTINE_FOLDERS.rci_photos} / ${VALENTINE_FOLDERS.operations}` },
  { key: 'contradictoire', num: '04', label: 'Contradictoire', macFolder: VALENTINE_FOLDERS.operations },
  { key: 'prejudice', num: '05', label: 'Préjudice', macFolder: VALENTINE_FOLDERS.prejudice },
  { key: 'rapports', num: '06', label: 'Mes Livrables (.docx)', macFolder: VALENTINE_FOLDERS.livrables },
];

export const MissionDetailView: React.FC<MissionDetailViewProps> = ({
  missionId,
  missions = [],
  initialMission,
  initialVolet,
  sourceTab = 'missions',
  onBack,
  onSwitchMission,
  onCacheMission,
  onOpenQuickAdd,
  onEditActivity,
  onEditExpense,
  onPrepareBilling,
  onDataChanged,
  onFlashLogHours,
  flashingKey,
}) => {
  const [mission, setMission] = useState<any>(initialMission || null);
  const [loading, setLoading] = useState(!initialMission || !initialMission.activities);

  // Switcher de dossier (adapté pour 150 dossiers avec loupe + liste cliquable + menu déroulant fiable)
  const [allMissionsList, setAllMissionsList] = useState<Mission[]>(missions);
  const [switcherSearch, setSwitcherSearch] = useState('');
  const [showSwitcherResults, setShowSwitcherResults] = useState(false);
  const [includeClosedInSwitcher, setIncludeClosedInSwitcher] = useState(false);

  // Mémoire des clients et adresses de facturation
  const [clientDirectory, setClientDirectory] = useState<ClientDirectoryEntry[]>([]);
  const [showEditClientSuggestions, setShowEditClientSuggestions] = useState(false);

  useEffect(() => {
    if (missions && missions.length > 0) {
      setAllMissionsList(missions);
    } else {
      api.getMissions().then((res) => {
        if (Array.isArray(res)) setAllMissionsList(res);
      }).catch(console.error);
    }
  }, [missions]);

  useEffect(() => {
    api.getClients()
      .then((res) => {
        if (Array.isArray(res)) setClientDirectory(res);
      })
      .catch(() => {});
  }, [missionId]);

  const mergedClients = useMemo(() => {
    const map = new Map<string, ClientDirectoryEntry>();
    for (const c of clientDirectory) {
      const name = (c.name || '').trim();
      if (!name) continue;
      map.set(name.toLowerCase(), c);
    }
    for (const m of allMissionsList || []) {
      const name = (m.insurance_client || '').trim();
      if (!name) continue;
      const key = name.toLowerCase();
      const existing = map.get(key);
      if (!existing) {
        map.set(key, {
          id: `mission-${m.id}`,
          name,
          billing_address: (m.billing_address || '').trim(),
          default_contact: (m.client_contact || m.insurer_contact || '').trim() || undefined,
          insurer_company: (m.insurer_company || '').trim() || undefined,
        });
      } else if (!existing.billing_address && m.billing_address?.trim()) {
        existing.billing_address = m.billing_address.trim();
      }
    }
    return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  }, [clientDirectory, allMissionsList]);

  // Menu déroulant complet (jamais filtré par switcherSearch pour que le select déclenche toujours onChange)
  const switcherDropdownMissions = useMemo(() => {
    return (allMissionsList || []).filter((m: any) => {
      if (!includeClosedInSwitcher && m.status === 'cloture' && m.id !== mission?.id && m.code !== mission?.code) {
        return false;
      }
      return true;
    });
  }, [allMissionsList, includeClosedInSwitcher, mission]);

  // Liste cliquable filtrée par la barre de recherche rapide
  const switcherSearchMatches = useMemo(() => {
    const q = switcherSearch.trim().toLowerCase();
    if (!q) return switcherDropdownMissions.slice(0, 15);
    return (allMissionsList || [])
      .filter((m: any) => {
        if (!includeClosedInSwitcher && m.status === 'cloture' && m.id !== mission?.id && m.code !== mission?.code) {
          return false;
        }
        const adv = (m.adverse_parties || [])
          .map((p: any) => `${p.party_name || ''} ${p.expert_firm || ''} ${p.expert_name || ''}`)
          .join(' ')
          .toLowerCase();
        const hay = `${m.code || ''} ${m.title || ''} ${m.case_reference || ''} ${m.insurance_client || ''} ${m.insured_party || ''} ${m.assigned_to || ''} ${adv}`.toLowerCase();
        return hay.includes(q);
      })
      .slice(0, 20);
  }, [allMissionsList, switcherDropdownMissions, switcherSearch, includeClosedInSwitcher, mission]);

  const handleSelectOtherMission = (targetIdOrCode: string) => {
    if (!targetIdOrCode) return;
    setSwitcherSearch('');
    setShowSwitcherResults(false);
    if (targetIdOrCode === mission?.id || targetIdOrCode === mission?.code) return;
    if (onSwitchMission) {
      onSwitchMission(targetIdOrCode, activeVolet);
    } else {
      const url = new URL(window.location.href);
      url.searchParams.set('tab', 'missions');
      url.searchParams.set('mission', targetIdOrCode);
      if (activeVolet) url.searchParams.set('volet', activeVolet);
      window.location.href = url.toString();
    }
  };

  const handleSwitcherKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (switcherSearchMatches.length > 0) {
        const preferred =
          switcherSearchMatches.find((m) => m.id !== mission?.id && m.code !== mission?.code) ||
          switcherSearchMatches[0];
        handleSelectOtherMission(preferred.code || preferred.id);
      }
    } else if (e.key === 'Escape') {
      setShowSwitcherResults(false);
    }
  };

  const [expandedMissionInvoiceId, setExpandedMissionInvoiceId] = useState<string | null>(null);
  const [confirmCancelInvoiceId, setConfirmCancelInvoiceId] = useState<string | null>(null);
  const [confirmDeleteActivityId, setConfirmDeleteActivityId] = useState<string | null>(null);
  const [confirmDeleteExpenseId, setConfirmDeleteExpenseId] = useState<string | null>(null);
  const [confirmDeleteDocId, setConfirmDeleteDocId] = useState<string | null>(null);
  const [invoiceActionBusyId, setInvoiceActionBusyId] = useState<string | null>(null);
  const [editingInvoice, setEditingInvoice] = useState<Invoice | null>(null);
  const rawSubtab = new URLSearchParams(window.location.search).get('subtab');
  const rawVolet = new URLSearchParams(window.location.search).get('volet');
  const resolveInitialVolet = (s: string | null): DossierVoletKey => {
    if (!s) return 'garde';
    if (['garde', 'contrats', 'constatations', 'contradictoire', 'prejudice', 'rapports'].includes(s)) {
      return s as DossierVoletKey;
    }
    if (s === 'evidences') return 'constatations';
    if (s === 'comms') return 'contradictoire';
    if (s === 'report') return 'rapports';
    return 'garde';
  };

  const [activeVolet, setActiveVolet] = useState<DossierVoletKey>(initialVolet || resolveInitialVolet(rawVolet || rawSubtab));

  useEffect(() => {
    if (initialVolet) {
      setActiveVolet(initialVolet);
    }
  }, [initialVolet]);

  const [previewDoc, setPreviewDoc] = useState<MissionDocument | null>(null);
  const previewDocUrl = useResolvedUploadUrl(previewDoc?.filename);
  const [reclassifyingDocId, setReclassifyingDocId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // Upload state
  const [uploadingDocs, setUploadingDocs] = useState(false);
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [docOptionalNote, setDocOptionalNote] = useState('');
  const [docGroupLabel, setDocGroupLabel] = useState('');
  const [docSourceOrigin, setDocSourceOrigin] = useState('');
  const [contratsFilter, setContratsFilter] = useState<'all' | 'elements_mission' | 'contrats'>('all');
  const [constatSubSection, setConstatSubSection] = useState<'rci_photos' | 'operations'>('rci_photos');
  const [judicialFilter, setJudicialFilter] = useState<'all' | 'nap' | 'pre_rapport' | 'dires'>('all');

  // Volet 1 (Page de garde — Synthesis Table)
  const [editingParties, setEditingParties] = useState(false);
  const editingPartiesRef = useRef(false);
  editingPartiesRef.current = editingParties;
  const [savingParties, setSavingParties] = useState(false);
  const [selectedGuaranteesEdit, setSelectedGuaranteesEdit] = useState<string[]>(() =>
    initialMission ? parseGuaranteeTypes(initialMission.guarantee_type) : ['RC']
  );
  const [assignedModeEdit, setAssignedModeEdit] = useState<'Valentine' | 'Collaborateur'>(() => {
    const a = String(initialMission?.assigned_to || 'Valentine').trim();
    return a && a.toLowerCase() !== 'valentine' ? 'Collaborateur' : 'Valentine';
  });
  const [collabNameEdit, setCollabNameEdit] = useState(() => {
    const a = String(initialMission?.assigned_to || '').trim();
    return a && a.toLowerCase() !== 'valentine' && a !== 'Collaborateur' ? a : '';
  });
  const [isJudicialEdit, setIsJudicialEdit] = useState(() =>
    Boolean(initialMission?.is_judicial || initialMission?.court_reference || initialMission?.judicial_expert)
  );
  const [coSignerEdit, setCoSignerEdit] = useState(() => initialMission?.co_signer || '');
  const [clientName, setClientName] = useState(() => initialMission?.insurance_client || '');
  const [clientRef, setClientRef] = useState(() => initialMission?.case_reference || '');
  const [clientContact, setClientContact] = useState(() => initialMission?.client_contact || initialMission?.insurer_contact || '');
  const [insurerCompany, setInsurerCompany] = useState(() => initialMission?.insurer_company || '');
  const [billingAddress, setBillingAddress] = useState(() => initialMission?.billing_address || initialMission?.resolved_billing_address || '');
  const [insuredParty, setInsuredParty] = useState(() => initialMission?.insured_party || '');
  const [insuredContact, setInsuredContact] = useState(() => initialMission?.insured_contact || '');
  const [insuredRef, setInsuredRef] = useState(() => initialMission?.insured_reference || '');
  const [brokerName, setBrokerName] = useState(() => initialMission?.broker_name || '');
  const [brokerRef, setBrokerRef] = useState(() => initialMission?.broker_reference || '');
  const [clientLawyer, setClientLawyer] = useState(() => initialMission?.client_lawyer || '');
  const [courtReferenceEdit, setCourtReferenceEdit] = useState(() => initialMission?.court_reference || '');
  const [judicialExpertEdit, setJudicialExpertEdit] = useState(() => initialMission?.judicial_expert || '');
  const [incidentDateEdit, setIncidentDateEdit] = useState(() => initialMission?.incident_date || '');
  const [receptionDateEdit, setReceptionDateEdit] = useState(() => initialMission?.reception_date || '');
  const [descriptionEdit, setDescriptionEdit] = useState(() => initialMission?.description || '');
  const [preliminaryAnalysisEdit, setPreliminaryAnalysisEdit] = useState(() => initialMission?.preliminary_analysis || '');
  const [pvDommagesDateEdit, setPvDommagesDateEdit] = useState(() => initialMission?.pv_dommages_date || '');
  const [expertiseOperationsEdit, setExpertiseOperationsEdit] = useState<ExpertiseOperationRow[]>(() =>
    Array.isArray(initialMission?.expertise_operations) && initialMission.expertise_operations.length > 0
      ? initialMission.expertise_operations
      : [
          { id: 'op-1', label: '1', expertise_date: '', report_date: '', quantum: initialMission?.stake_amount ?? null, invoice_number: '', invoice_amount_ht: null, invoice_date: '' },
          { id: 'op-2', label: '2', expertise_date: '', report_date: '', quantum: null, invoice_number: '', invoice_amount_ht: null, invoice_date: '' },
          { id: 'op-3', label: '3', expertise_date: '', report_date: '', quantum: null, invoice_number: '', invoice_amount_ht: null, invoice_date: '' },
          { id: 'op-def', label: 'Définitif', expertise_date: '', report_date: '', quantum: null, invoice_number: '', invoice_amount_ht: null, invoice_date: '' },
        ]
  );
  const [editingOperations, setEditingOperations] = useState(false);
  const editingOperationsRef = useRef(false);
  editingOperationsRef.current = editingOperations;
  const [missionCodeEdit, setMissionCodeEdit] = useState(() => initialMission?.code || '');
  const [missionTitleEdit, setMissionTitleEdit] = useState(() => initialMission?.title || '');
  const [adverseParties, setAdverseParties] = useState<AdverseParty[]>(() =>
    Array.isArray(initialMission?.adverse_parties) ? initialMission.adverse_parties : []
  );

  // Enjeu / Quantum
  const [showUpdateStake, setShowUpdateStake] = useState(false);
  const [newStakeAmount, setNewStakeAmount] = useState(() =>
    initialMission?.stake_amount ? String(initialMission.stake_amount) : ''
  );
  const [newStakeNote, setNewStakeNote] = useState('');

  // Pointage, Frais & Tarifs
  const [editingActId, setEditingActId] = useState<string | null>(null);
  const [editActHours, setEditActHours] = useState<string>('');
  const [editingExpId, setEditingExpId] = useState<string | null>(null);
  const [editExpLabel, setEditExpLabel] = useState<string>('');
  const [editExpQty, setEditExpQty] = useState<string>('');
  const [editExpUnit, setEditExpUnit] = useState<string>('');
  const [showRatesDrawer, setShowRatesDrawer] = useState(false);

  // Synchronisation Bidirectionnelle Finder Mac -> App (Détection des fichiers en écart)
  const [untrackedMacFiles, setUntrackedMacFiles] = useState<UntrackedMacFile[]>([]);
  const [untrackedTargetVolets, setUntrackedTargetVolets] = useState<Record<string, DossierVoletKey>>({});
  const [scanningMacFiles, setScanningMacFiles] = useState(false);
  const [importingMacFiles, setImportingMacFiles] = useState(false);

  // Volet 3 (Constatations)
  const [showAddAttendee, setShowAddAttendee] = useState(false);
  const [attName, setAttName] = useState('');
  const [attOrg, setAttOrg] = useState('');
  const [attRole, setAttRole] = useState('');
  const [attPresence, setAttPresence] = useState<'site' | 'visio'>('site');
  const [attEmail, setAttEmail] = useState('');
  const [showAttScanner, setShowAttScanner] = useState(false);
  const [attScanText, setAttScanText] = useState('');
  const [scanningAtt, setScanningAtt] = useState(false);
  const [parsedAttPreview, setParsedAttPreview] = useState<Array<{ name: string; role: string; organization: string; email?: string }>>([]);
  const [parsedAttMeetingLabel, setParsedAttMeetingLabel] = useState('');
  const [parsedAttMeetingDate, setParsedAttMeetingDate] = useState('');
  const [rawFieldNotes, setRawFieldNotes] = useState('');
  const [savingNotes, setSavingNotes] = useState(false);
  const [cleaningNotes, setCleaningNotes] = useState(false);
  const [copySuccess, setCopySuccess] = useState(false);

  // Volet 4 (Contradictoire)
  const [showAddComm, setShowAddComm] = useState(false);
  const [commSender, setCommSender] = useState('');
  const [commSubject, setCommSubject] = useState('');
  const [commBody, setCommBody] = useState('');
  const [commUrgency, setCommUrgency] = useState<'normale' | 'urgente'>('normale');

  // Suivi LRAR & Mises en cause
  const [showAddLRAR, setShowAddLRAR] = useState(false);
  const [lrarRecipient, setLrarRecipient] = useState('');
  const [lrarSubject, setLrarSubject] = useState('');
  const [lrarTracking, setLrarTracking] = useState('');
  const [lrarDate, setLrarDate] = useState(new Date().toISOString().slice(0, 10));
  const [lrarStatus, setLrarStatus] = useState<'a_preparer' | 'prepare' | 'expedie' | 'distribue'>('a_preparer');
  const [lrarNotes, setLrarNotes] = useState('');

  // Volet 5 (Comptes du préjudice)
  const [showAddDamageLine, setShowAddDamageLine] = useState(false);
  const [dmgCategory, setDmgCategory] = useState<'materiel' | 'exploitation' | 'frais_annexes' | 'autre'>('materiel');
  const [dmgLabel, setDmgLabel] = useState('');
  const [dmgClaimed, setDmgClaimed] = useState('');
  const [dmgRetained, setDmgRetained] = useState('');
  const [dmgNotes, setDmgNotes] = useState('');
  const [dmgSelectedPieces, setDmgSelectedPieces] = useState<number[]>([]);
  const [editingDamageId, setEditingDamageId] = useState<string | null>(null);

  // Volet 6 (Rapports émis)
  const [showAddIssuedReport, setShowAddIssuedReport] = useState(false);
  const [repType, setRepType] = useState<'preliminaire' | 'intermediaire' | 'final' | 'note_synthese'>('intermediaire');
  const [repTitle, setRepTitle] = useState('');
  const [repDate, setRepDate] = useState(new Date().toISOString().slice(0, 10));
  const [repRecipient, setRepRecipient] = useState('');
  const [repNotes, setRepNotes] = useState('');
  const [repSelectedPieces, setRepSelectedPieces] = useState<number[]>([]);
  const [repFile, setRepFile] = useState<File | null>(null);
  const [submittingReportPkg, setSubmittingReportPkg] = useState(false);
  const [showDraftEditor, setShowDraftEditor] = useState(false);

  const [reportFacts, setReportFacts] = useState('');
  const [reportObs, setReportObs] = useState('');
  const [reportAnalysis, setReportAnalysis] = useState('');
  const [reportConc, setReportConc] = useState('');

  // Studio Word Livrables (8 types fidèles aux templates VP Expertise)
  const [delivType, setDelivType] = useState<DeliverableType>('constatations');
  const [delivLoading, setDelivLoading] = useState(false);
  const [delivGenerating, setDelivGenerating] = useState(false);
  const [delivDate, setDelivDate] = useState(new Date().toISOString().slice(0, 10));
  const [delivRecipient, setDelivRecipient] = useState('');
  const [delivRecipientEmail, setDelivRecipientEmail] = useState('');
  const [delivCopyEmails, setDelivCopyEmails] = useState('');
  const [delivSubject, setDelivSubject] = useState('');
  const [delivPosture, setDelivPosture] = useState<'convoque' | 'convoquee' | 'spontanee'>('convoque');
  const [delivCaller, setDelivCaller] = useState('');
  const [delivMeetingDate, setDelivMeetingDate] = useState(new Date().toISOString().slice(0, 10));
  const [delivMeetingTime, setDelivMeetingTime] = useState('10h00');
  const [delivMeetingPlace, setDelivMeetingPlace] = useState('');
  const [delivIncludeEpi, setDelivIncludeEpi] = useState(true);
  const [delivIncludePhotos, setDelivIncludePhotos] = useState(true);
  const [delivIncludeDamages, setDelivIncludeDamages] = useState(true);
  const [delivCoSigner, setDelivCoSigner] = useState('');
  const [delivBodyText, setDelivBodyText] = useState('');
  const [delivFactsText, setDelivFactsText] = useState('');
  const [delivContextText, setDelivContextText] = useState('');
  const [delivObsText, setDelivObsText] = useState('');
  const [delivAnalysisText, setDelivAnalysisText] = useState('');
  const [delivPrejudiceText, setDelivPrejudiceText] = useState('');
  const [delivConclusionText, setDelivConclusionText] = useState('');
  const [showDelivAdvanced, setShowDelivAdvanced] = useState(false);

  const showToast = (message: string, type: 'success' | 'error' = 'success') => {
    setFeedback({ type, message });
    setTimeout(() => setFeedback(null), 3500);
  };

  const syncFormStateFromMission = (data: any) => {
    if (!data) return;
    setSelectedGuaranteesEdit(parseGuaranteeTypes(data.guarantee_type));
    const assigned = (data.assigned_to || 'Valentine').trim();
    if (assigned && assigned.toLowerCase() !== 'valentine') {
      setAssignedModeEdit('Collaborateur');
      setCollabNameEdit(assigned === 'Collaborateur' ? '' : assigned);
    } else {
      setAssignedModeEdit('Valentine');
      setCollabNameEdit('');
    }
    setClientName(data.insurance_client || '');
    setClientRef(data.case_reference || '');
    setClientContact(data.client_contact || data.insurer_contact || '');
    setInsurerCompany(data.insurer_company || '');
    setBillingAddress(data.billing_address || data.resolved_billing_address || '');
    setInsuredParty(data.insured_party || '');
    setInsuredContact(data.insured_contact || '');
    setInsuredRef(data.insured_reference || '');
    setBrokerName(data.broker_name || '');
    setBrokerRef(data.broker_reference || '');
    setClientLawyer(data.client_lawyer || '');
    setCourtReferenceEdit(data.court_reference || '');
    setJudicialExpertEdit(data.judicial_expert || '');
    setIsJudicialEdit(Boolean(data.is_judicial || data.court_reference || data.judicial_expert));
    setCoSignerEdit(data.co_signer || '');
    setDelivCoSigner(data.co_signer || '');
    setIncidentDateEdit(data.incident_date || '');
    setReceptionDateEdit(data.reception_date || '');
    setDescriptionEdit(data.description || data.summary || '');
    setPreliminaryAnalysisEdit(data.preliminary_analysis || '');
    setPvDommagesDateEdit(data.pv_dommages_date || '');
    const ops: ExpertiseOperationRow[] = Array.isArray(data.expertise_operations) && data.expertise_operations.length > 0
      ? data.expertise_operations
      : [
          { id: 'op-1', label: '1', expertise_date: '', report_date: '', quantum: data.stake_amount ?? null, invoice_number: '', invoice_amount_ht: null, invoice_date: '' },
          { id: 'op-2', label: '2', expertise_date: '', report_date: '', quantum: null, invoice_number: '', invoice_amount_ht: null, invoice_date: '' },
          { id: 'op-3', label: '3', expertise_date: '', report_date: '', quantum: null, invoice_number: '', invoice_amount_ht: null, invoice_date: '' },
          { id: 'op-def', label: 'Définitif', expertise_date: '', report_date: '', quantum: null, invoice_number: '', invoice_amount_ht: null, invoice_date: '' },
        ];
    setExpertiseOperationsEdit(ops);
    setMissionCodeEdit(data.code || '');
    setMissionTitleEdit(data.title || '');
    setAdverseParties(Array.isArray(data.adverse_parties) ? data.adverse_parties : []);
    setNewStakeAmount(data.stake_amount ? String(data.stake_amount) : '');
    if (data.report_draft) {
      setReportFacts(data.report_draft.section_facts || '');
      setReportObs(data.report_draft.section_observations || '');
      setReportAnalysis(data.report_draft.section_analysis || '');
      setReportConc(data.report_draft.section_conclusions || '');
      setRawFieldNotes(data.report_draft.raw_field_notes || '');
    }
  };

  const runFinderDiffScan = async (missionData: any) => {
    if (!missionData?.code || !isLocalSyncConnected()) return;
    setScanningMacFiles(true);
    try {
      const existingNames = [
        ...(missionData.documents || []).map((d: any) => d.original_name),
        ...(missionData.photos || []).map((p: any) => p.original_name),
        ...(missionData.issued_reports || []).map((r: any) => r.original_name).filter(Boolean),
      ];
      const found = await scanUntrackedMacFilesForMission(missionData.code, existingNames);
      setUntrackedMacFiles(found);
      const mapVolets: Record<string, DossierVoletKey> = {};
      for (const f of found) {
        mapVolets[f.id] = f.inferredSection;
      }
      setUntrackedTargetVolets(mapVolets);
    } catch {
      // Ignore scan error
    } finally {
      setScanningMacFiles(false);
    }
  };

  const openPartiesEditor = () => {
    if (mission) {
      syncFormStateFromMission(mission);
    }
    setEditingParties(true);
  };

  const togglePartiesEditor = () => {
    if (editingParties) {
      setEditingParties(false);
    } else {
      openPartiesEditor();
    }
  };

  const toggleOperationsEditor = () => {
    if (editingOperations) {
      setEditingOperations(false);
    } else {
      if (mission) {
        syncFormStateFromMission(mission);
      }
      setEditingOperations(true);
    }
  };

  const loadData = async (overrideId?: string, forceSyncForm = false) => {
    try {
      const targetId = overrideId || missionId || mission?.id;
      if (!targetId) return;
      const data = await api.getMission(targetId);
      setMission(data);
      onCacheMission?.(data);
      if (forceSyncForm || (!editingPartiesRef.current && !editingOperationsRef.current)) {
        syncFormStateFromMission(data);
      }
      runFinderDiffScan(data);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const isSwitchingDossier = Boolean(mission && mission.id !== missionId && mission.code !== missionId);
    if (isSwitchingDossier) {
      editingPartiesRef.current = false;
      editingOperationsRef.current = false;
      setEditingParties(false);
      setEditingOperations(false);
    }
    if (initialMission) {
      if (!mission || isSwitchingDossier) {
        setMission(initialMission);
      }
      if (isSwitchingDossier || (!editingPartiesRef.current && !editingOperationsRef.current)) {
        syncFormStateFromMission(initialMission);
      }
      setLoading(!initialMission.activities);
    }
    loadData(missionId, isSwitchingDossier);

    const handleRefreshEvent = () => {
      loadData();
    };
    window.addEventListener('vp-mission-data-updated', handleRefreshEvent);
    window.addEventListener('vp-local-sync-changed', handleRefreshEvent);
    return () => {
      window.removeEventListener('vp-mission-data-updated', handleRefreshEvent);
      window.removeEventListener('vp-local-sync-changed', handleRefreshEvent);
    };
  }, [missionId]);

  useEffect(() => {
    if (!mission && initialMission) {
      setMission(initialMission);
      if (!editingPartiesRef.current && !editingOperationsRef.current) {
        syncFormStateFromMission(initialMission);
      }
      setLoading(!initialMission.activities);
    }
  }, [initialMission]);

  useEffect(() => {
    if (activeVolet === 'rapports' && mission?.id && !delivSubject && !delivLoading) {
      loadDeliverableDefaults(delivType);
    }
  }, [activeVolet, mission?.id]);

  if (!mission) {
    return (
      <div className="flex items-center justify-center min-h-[400px]">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-[#0f3854]"></div>
      </div>
    );
  }

  const allDocuments: MissionDocument[] = mission.documents || [];
  const allPhotos: any[] = mission.photos || [];
  const damageLines: DamageLine[] = mission.damage_lines || [];
  const issuedReports: IssuedReport[] = mission.issued_reports || [];
  const missionInvoices: any[] = mission.invoices || [];
  const draftInvoices = missionInvoices.filter((inv: any) => inv.status === 'brouillon');
  const invoiceNumberById: Record<string, string> = {};
  for (const inv of missionInvoices) {
    if (inv?.id && inv?.invoice_number) {
      invoiceNumberById[inv.id] = inv.invoice_number;
    }
  }
  const hasReservedActivities = (mission.activities || []).some(
    (a: any) => a.status === 'reserve' || a.status === 'brouillon_facture'
  );
  const hasReservedExpenses = (mission.expenses || []).some(
    (e: any) => e.status === 'reserve' || e.status === 'brouillon_facture'
  );

  // Filter documents by volet
  const docsContrats = allDocuments.filter((d) => d.section === 'contrats' || ['contrat', 'contrat_client'].includes(d.category));
  const docsConstatations = allDocuments.filter(
    (d) => d.section === 'constatations' || (!d.section && ['photo_terrain', 'constatation_jour_j', 'extraction_technique', 'emargement_pv', 'autre'].includes(d.category))
  );
  const docsContradictoire = allDocuments.filter(
    (d) => d.section === 'contradictoire' || ['courrier_adverse', 'procedure_dires'].includes(d.category)
  );
  const docsPrejudice = allDocuments.filter(
    (d) => d.section === 'prejudice' || (!d.section && ['devis_facture', 'justificatif_prejudice', 'rapport_technique'].includes(d.category))
  );
  const docsRapports = allDocuments.filter((d) => d.section === 'rapports' || d.category === 'rapport_emis');

  const voletCounts: Record<DossierVoletKey, number> = {
    garde: (mission.activities?.length || 0) + (mission.expenses?.length || 0) + (missionInvoices.length || 0),
    contrats: docsContrats.length,
    constatations: docsConstatations.length + allPhotos.length,
    contradictoire: docsContradictoire.length + (mission.communications?.length || 0) + (mission.registered_mails?.length || 0),
    prejudice: damageLines.length + docsPrejudice.length,
    rapports: issuedReports.length + docsRapports.length,
  };

  const handleImportUntrackedMacFiles = async (itemsToImport: UntrackedMacFile[]) => {
    if (!itemsToImport || itemsToImport.length === 0) return;
    setImportingMacFiles(true);
    try {
      // Group files by target volet + groupLabel/subSection so Finder subfolders map faithfully (NAP / Dires / Pré-rapport / RCI)
      const groups: Record<string, { volet: string; items: UntrackedMacFile[] }> = {};
      for (const item of itemsToImport) {
        const targetVolet = untrackedTargetVolets[item.id] || item.inferredSection || 'constatations';
        const gKey = `${targetVolet}::${item.inferredSubSection || ''}::${item.inferredGroupLabel || ''}`;
        if (!groups[gKey]) groups[gKey] = { volet: targetVolet, items: [] };
        groups[gKey].items.push(item);
      }

      const categoryMap: Record<string, string> = {
        garde: 'autre',
        contrats: 'contrat_client',
        constatations: 'note_technique',
        contradictoire: 'procedure_dires',
        prejudice: 'justificatif_prejudice',
        rapports: 'rapport_emis',
      };

      let totalImported = 0;
      for (const grp of Object.values(groups)) {
        const first = grp.items[0];
        const formData = new FormData();
        formData.append('section', grp.volet === 'garde' ? 'constatations' : grp.volet);
        formData.append('category', first.inferredCategory || categoryMap[grp.volet] || 'autre');
        if (first.inferredSubSection) formData.append('sub_section', first.inferredSubSection);
        if (first.inferredGroupLabel && grp.items.length > 1) {
          formData.append('document_group_label', `${first.inferredGroupLabel} (${grp.items.length} fichiers)`);
        }
        for (const item of grp.items) {
          formData.append('files', item.file);
        }
        await ensureServerHydratedBeforeWrite();
        const res = await fetch(`/api/missions/${mission.id}/documents`, {
          method: 'POST',
          body: formData,
        });
        observeServerSyncHeaders(res.headers);
        if (res.ok) {
          const result = await res.json();
          const createdDocs: MissionDocument[] = result.documents || [];
          for (let i = 0; i < grp.items.length; i++) {
            const macItem = grp.items[i];
            const created = createdDocs[i];
            if (created?.filename) {
              const cloudUrl = await uploadFileToCloudStorage(created.filename, macItem.file, {
                originalName: macItem.fileName,
                missionCode: mission.code,
              });
              await mirrorEvidenceToFirestore({
                missionId: mission.id,
                missionCode: mission.code,
                file: macItem.file,
                title: macItem.cleanName || macItem.fileName,
                caption: macItem.cleanName || macItem.fileName,
                type: macItem.file.type.startsWith('image/') ? 'photo' : 'document',
                pieceNumber: created.piece_number,
                section: (grp.volet === 'garde' ? 'constatations' : grp.volet) as DossierVoletKey,
                serverFilename: created.filename,
                cloudFileUrl: cloudUrl,
                isSelectedForReport: false,
              });
            }
          }
          totalImported += grp.items.length;
        }
      }

      if (totalImported > 0) {
        scheduleAutoSyncToFirestore();
      }
      showToast(`${totalImported} fichier(s) du Finder Mac importé(s), numéroté(s) et sauvegardé(s) dans le Cloud !`);
      await loadData();
    } catch (err: any) {
      showToast(err.message || "Erreur lors de l'import depuis le Finder Mac", 'error');
    } finally {
      setImportingMacFiles(false);
    }
  };

  const handleUploadFilesToVolet = async (
    files: FileList | File[],
    targetVolet: DossierVoletKey,
    subSec?: string
  ) => {
    if (!files || files.length === 0) return;
    setUploadingDocs(true);
    try {
      const sectionMap: Record<DossierVoletKey, string> = {
        garde: 'contrats',
        contrats: 'contrats',
        constatations: 'constatations',
        contradictoire: 'contradictoire',
        prejudice: 'prejudice',
        rapports: 'rapports',
      };
      const categoryMap: Record<DossierVoletKey, string> = {
        garde: 'autre',
        contrats: 'contrat',
        constatations: 'photo_terrain',
        contradictoire: 'courrier_adverse',
        prejudice: 'devis_facture',
        rapports: 'rapport_technique',
      };

      const catOverride =
        subSec === 'nap'
          ? 'judicial_nap'
          : subSec === 'pre_rapport'
            ? 'judicial_pre_rapport'
            : subSec === 'dires'
              ? 'judicial_dire'
              : categoryMap[targetVolet];

      const formData = new FormData();
      formData.append('section', sectionMap[targetVolet]);
      formData.append('category', catOverride);
      if (subSec) formData.append('sub_section', subSec);
      if (docOptionalNote.trim()) formData.append('caption', docOptionalNote.trim());
      if (docGroupLabel.trim()) formData.append('document_group_label', docGroupLabel.trim());
      if (docSourceOrigin.trim()) formData.append('source_origin', docSourceOrigin.trim());

      const preparedFiles: File[] = [];
      for (let i = 0; i < files.length; i++) {
        const rawF = files[i];
        const isImg = rawF.type.startsWith('image/') || /\.(jpe?g|png|webp|heic)$/i.test(rawF.name);
        const f = isImg ? await compressPhotoForUpload(rawF) : rawF;
        preparedFiles.push(f);
        formData.append('files', f, f.name);
      }

      await ensureServerHydratedBeforeWrite();
      const res = await fetch(`/api/missions/${mission.id}/documents`, {
        method: 'POST',
        body: formData,
      });
      observeServerSyncHeaders(res.headers);
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error || 'Erreur lors du dépôt des pièces');
      }
      const result = await res.json();
      const createdDocs: MissionDocument[] = result.documents || [];

      const defaultVoletFolder = VOLET_TO_MAC_FOLDER[targetVolet] || VALENTINE_FOLDERS.rci_photos;
      for (let i = 0; i < preparedFiles.length; i++) {
        const f = preparedFiles[i];
        const created = createdDocs[i];
        const pieceNum = created?.piece_number;
        const prefix = pieceNum ? `Piece_${String(pieceNum).padStart(2, '0')}_` : '';
        const macFileName = `${prefix}${f.name}`;
        const cloudUrl = created?.filename
          ? await uploadFileToCloudStorage(created.filename, f, {
              originalName: f.name,
              missionCode: mission.code,
            })
          : null;
        const targetSub = getMacSubFolderForEvidence({
          category: catOverride,
          section: targetVolet,
          subSection: subSec,
          documentGroupLabel: docGroupLabel.trim(),
          mimeType: f.type,
          fileName: f.name,
        });
        await syncFileToLocalMacFolder({
          missionCode: mission.code,
          subFolder: targetSub,
          fileName: macFileName,
          data: f,
          nativeOnly: true,
        });
        await mirrorEvidenceToFirestore({
          missionId: mission.id,
          missionCode: mission.code,
          file: f,
          title: docOptionalNote.trim() || f.name,
          caption: docOptionalNote.trim() || f.name,
          type: f.type.startsWith('image/') ? 'photo' : 'document',
          pieceNumber: pieceNum,
          section: targetVolet,
          serverFilename: created?.filename,
          cloudFileUrl: cloudUrl,
          isSelectedForReport: false,
        });
      }
      scheduleAutoSyncToFirestore();

      setDocOptionalNote('');
      setDocGroupLabel('');
      setDocSourceOrigin('');
      const count = files.length;
      showToast(`${count} document${count > 1 ? 's' : ''} numéroté${count > 1 ? 's' : ''} et classé${count > 1 ? 's' : ''} dans ${defaultVoletFolder}`);
      loadData();
    } catch (err: any) {
      showToast(err.message, 'error');
    } finally {
      setUploadingDocs(false);
    }
  };

  const handleSavePartiesAndRefs = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedCode = missionCodeEdit.trim();
    if (!trimmedCode) {
      showToast('La référence interne (Code VP) est obligatoire.', 'error');
      return;
    }
    setSavingParties(true);
    try {
      const cleanedParties = adverseParties.filter(
        (p) =>
          p.party_name.trim() ||
          (p.insurer_name && p.insurer_name.trim()) ||
          (p.expert_firm && p.expert_firm.trim()) ||
          (p.expert_name && p.expert_name.trim())
      );
      await api.updateMission(mission.id, {
        code: trimmedCode,
        title: missionTitleEdit.trim(),
        guarantee_type: formatGuaranteeTypes(selectedGuaranteesEdit),
        assigned_to: assignedModeEdit === 'Valentine' ? 'Valentine' : collabNameEdit.trim() || 'Collaborateur',
        insurance_client: clientName.trim(),
        case_reference: clientRef.trim(),
        client_contact: clientContact.trim(),
        insurer_company: insurerCompany.trim(),
        insurer_contact: clientContact.trim(),
        billing_address: billingAddress.trim(),
        insured_party: insuredParty.trim(),
        insured_contact: insuredContact.trim(),
        insured_reference: insuredRef.trim(),
        broker_name: brokerName.trim(),
        broker_reference: brokerRef.trim(),
        client_lawyer: clientLawyer.trim(),
        court_reference: courtReferenceEdit.trim(),
        judicial_expert: judicialExpertEdit.trim(),
        is_judicial: isJudicialEdit || Boolean(courtReferenceEdit.trim() || judicialExpertEdit.trim()),
        co_signer: coSignerEdit.trim(),
        incident_date: incidentDateEdit,
        reception_date: receptionDateEdit,
        description: descriptionEdit.trim(),
        preliminary_analysis: preliminaryAnalysisEdit.trim(),
        pv_dommages_date: pvDommagesDateEdit.trim(),
        expertise_operations: expertiseOperationsEdit,
        adverse_parties: cleanedParties,
      });
      void ensureMissionFolderOnMac(
        trimmedCode,
        isJudicialEdit || Boolean(courtReferenceEdit.trim() || judicialExpertEdit.trim())
      );
      await loadData(mission.id, true);
      onDataChanged?.();
      void flushPendingSyncToFirestore();
      setEditingParties(false);
      showToast('Fiche de présentation enregistrée.');
    } catch (err: any) {
      showToast(err.message, 'error');
    } finally {
      setSavingParties(false);
    }
  };

  const handleSaveOperationsTable = async (e?: React.FormEvent) => {
    e?.preventDefault();
    try {
      await api.updateMission(mission.id, {
        pv_dommages_date: pvDommagesDateEdit.trim(),
        expertise_operations: expertiseOperationsEdit,
        preliminary_analysis: preliminaryAnalysisEdit.trim(),
      });
      setEditingOperations(false);
      showToast('Tableau des opérations d’expertise et commentaires enregistrés.');
      loadData(mission.id, true);
    } catch (err: any) {
      showToast(err.message, 'error');
    }
  };

  const handleSaveExpenseEdit = async (expId: string) => {
    const qty = parseFloat(editExpQty.replace(',', '.'));
    const unit = parseFloat(editExpUnit.replace(',', '.'));
    if (isNaN(qty) || qty <= 0 || isNaN(unit) || unit < 0) return;
    try {
      await api.updateExpense(expId, {
        ...(editExpLabel.trim() ? { label: editExpLabel.trim() } : {}),
        quantity: qty,
        unit_price: unit,
      });
      setEditingExpId(null);
      showToast('Frais mis à jour.');
      loadData();
      onDataChanged?.();
    } catch (err: any) {
      showToast(err.message, 'error');
    }
  };

  const handleDeleteExpense = async (expId: string) => {
    try {
      await api.deleteExpense(expId);
      setConfirmDeleteExpenseId(null);
      showToast('Frais supprimé.');
      loadData();
      onDataChanged?.();
    } catch (err: any) {
      showToast(err.message, 'error');
    }
  };

  const handleDeleteActivity = async (actId: string) => {
    try {
      await api.deleteActivity(actId);
      setConfirmDeleteActivityId(null);
      showToast('Pointage supprimé.');
      loadData();
      onDataChanged?.();
    } catch (err: any) {
      showToast(err.message, 'error');
    }
  };

  const handleUpdateStake = async (e: React.FormEvent) => {
    e.preventDefault();
    const num = parseFloat(newStakeAmount.replace(/\s/g, '').replace(',', '.'));
    if (isNaN(num) || num < 0) return;
    try {
      await api.updateMission(mission.id, {
        stake_amount: num,
        stake_note: newStakeNote.trim() || 'Actualisation de l’enjeu',
      });
      setShowUpdateStake(false);
      setNewStakeNote('');
      showToast(`Enjeu actualisé : ${num.toLocaleString('fr-FR')} € HT`);
      loadData();
    } catch (err: any) {
      showToast(err.message, 'error');
    }
  };

  const handleSaveActivityHours = async (actId: string) => {
    const numHours = parseFloat(editActHours.replace(',', '.'));
    if (isNaN(numHours) || numHours <= 0) return;
    try {
      await api.updateActivity(actId, { hours: numHours });
      setEditingActId(null);
      showToast('Heures mises à jour.');
      loadData();
      onDataChanged?.();
    } catch (err: any) {
      showToast(err.message, 'error');
    }
  };

  const handleToggleMissionStatus = async () => {
    try {
      const nextStatus = mission.status === 'cloture' ? 'en_cours' : 'cloture';
      await api.updateMission(mission.id, { status: nextStatus });
      showToast(nextStatus === 'cloture' ? 'Dossier archivé.' : 'Dossier remis en cours.');
      loadData();
    } catch (err: any) {
      showToast(err.message, 'error');
    }
  };

  const handleDownloadInvoiceDocx = async (inv: any) => {
    try {
      const res = await fetch(`/api/invoices/${inv.id}/docx`);
      if (!res.ok) throw new Error('Erreur lors de la génération Word');
      const blob = await res.blob();
      const fileName = `Facture_${inv.invoice_number}.docx`;

      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 2000);

      await syncFileToLocalMacFolder({
        missionCode: mission.code,
        subFolder: VALENTINE_FOLDERS.honoraires,
        fileName,
        data: blob,
        nativeOnly: true,
      });
      await syncComptaFileToMac({
        month: (inv.date || '').slice(0, 7),
        subFolder: 'Factures_emises',
        fileName,
        data: blob,
        nativeOnly: true,
      });
    } catch (err: any) {
      showToast(err.message, 'error');
    }
  };

  const handleDownloadInvoicePdf = async (inv: any) => {
    try {
      const res = await fetch(`/api/invoices/${inv.id}/pdf`);
      if (!res.ok) throw new Error('Erreur lors de la génération PDF');
      const blob = await res.blob();
      const fileName = `Facture_${inv.invoice_number}.pdf`;

      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 2000);

      await syncFileToLocalMacFolder({
        missionCode: mission.code,
        subFolder: VALENTINE_FOLDERS.honoraires,
        fileName,
        data: blob,
        nativeOnly: true,
      });
    } catch (err: any) {
      showToast(err.message, 'error');
    }
  };

  const handleSaveEditedInvoice = async (payload: {
    id: string;
    client_name: string;
    client_address: string;
    case_title?: string;
    subject: string;
    client_ref?: string;
    our_ref?: string;
    date?: string;
    advance_amount?: number;
    lines?: any[];
  }) => {
    try {
      const updateBody: Record<string, any> = {
        client_name: payload.client_name,
        client_address: payload.client_address,
        subject: payload.subject,
      };
      if (payload.case_title !== undefined) updateBody.case_title = payload.case_title;
      if (payload.client_ref !== undefined) updateBody.client_ref = payload.client_ref;
      if (payload.our_ref !== undefined) updateBody.our_ref = payload.our_ref;
      if (payload.date !== undefined) updateBody.date = payload.date;
      if (payload.advance_amount !== undefined) updateBody.advance_amount = payload.advance_amount;
      if (payload.lines !== undefined) updateBody.lines = payload.lines;

      const res = await api.updateInvoice(payload.id, updateBody);
      setEditingInvoice(null);
      showToast(`${res.message} (Net à payer : ${res.netPayable.toFixed(2).replace('.', ',')} € TTC)`);
      window.dispatchEvent(new CustomEvent('vp-mission-data-updated'));
      await loadData();
      onDataChanged?.();
      void flushPendingSyncToFirestore();
    } catch (err: any) {
      showToast(err?.message || 'Erreur lors de la modification de la facture.', 'error');
    }
  };

  const handleCancelDraftInvoice = async (inv: any) => {
    setInvoiceActionBusyId(inv.id);
    try {
      await api.cancelInvoice(inv.id);
      setConfirmCancelInvoiceId(null);
      showToast(`Brouillon ${inv.invoice_number} supprimé : vos pointages et frais sont de nouveau modifiables et supprimables.`);
      window.dispatchEvent(new CustomEvent('vp-mission-data-updated'));
      await loadData();
      onDataChanged?.();
      void flushPendingSyncToFirestore();
    } catch (err: any) {
      showToast(err?.message || 'Erreur lors de la suppression du brouillon.', 'error');
    } finally {
      setInvoiceActionBusyId(null);
    }
  };

  const handleEmitDraftInvoice = async (inv: any) => {
    setInvoiceActionBusyId(inv.id);
    try {
      await api.emitInvoice(inv.id);
      setConfirmCancelInvoiceId(null);
      showToast(`Facture ${inv.invoice_number} émise ! Téléchargement de Facture_${inv.invoice_number}.docx lancé.`);
      window.dispatchEvent(new CustomEvent('vp-mission-data-updated'));
      await loadData();
      onDataChanged?.();
      void flushPendingSyncToFirestore();
      await handleDownloadInvoiceDocx(inv);
    } catch (err: any) {
      showToast(err?.message || "Erreur lors de l'émission de la facture.", 'error');
    } finally {
      setInvoiceActionBusyId(null);
    }
  };

  const handleSaveDamageLine = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!dmgLabel.trim()) return;
    const claimed = parseFloat(dmgClaimed.replace(/\s/g, '').replace(',', '.')) || 0;
    const retained =
      dmgRetained.trim() !== ''
        ? parseFloat(dmgRetained.replace(/\s/g, '').replace(',', '.'))
        : claimed;
    try {
      if (editingDamageId) {
        await api.updateDamageLine(editingDamageId, {
          category: dmgCategory,
          label: dmgLabel.trim(),
          claimed_amount: claimed,
          retained_amount: retained,
          claimed_amount_ht: claimed,
          retained_amount_ht: retained,
          piece_numbers: dmgSelectedPieces,
          comment: dmgNotes.trim() || undefined,
          notes: dmgNotes.trim() || undefined,
        });
        showToast('Ligne de préjudice mise à jour.');
      } else {
        await api.addDamageLine(mission.id, {
          category: dmgCategory,
          label: dmgLabel.trim(),
          claimed_amount: claimed,
          retained_amount: retained,
          claimed_amount_ht: claimed,
          retained_amount_ht: retained,
          piece_numbers: dmgSelectedPieces,
          comment: dmgNotes.trim() || undefined,
          notes: dmgNotes.trim() || undefined,
        });
        showToast('Poste de préjudice ajouté.');
      }
      setShowAddDamageLine(false);
      setEditingDamageId(null);
      setDmgLabel('');
      setDmgClaimed('');
      setDmgRetained('');
      setDmgNotes('');
      setDmgSelectedPieces([]);
      loadData();
    } catch (err: any) {
      showToast(err.message, 'error');
    }
  };

  const handleCreateIssuedReport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!repTitle.trim()) return;
    setSubmittingReportPkg(true);
    try {
      const formData = new FormData();
      formData.append('report_type', repType);
      formData.append('title', repTitle.trim());
      formData.append('issued_date', repDate);
      formData.append('sent_date', repDate);
      formData.append('recipient', repRecipient.trim() || mission.insurance_client);
      formData.append('attached_piece_numbers', JSON.stringify(repSelectedPieces));
      if (repNotes.trim()) formData.append('notes', repNotes.trim());
      if (repFile) formData.append('file', repFile);

      await api.addIssuedReport(mission.id, formData);

      if (repFile) {
        await syncFileToLocalMacFolder({
          missionCode: mission.code,
          subFolder: VALENTINE_FOLDERS.livrables,
          fileName: `${repDate}_${repFile.name}`,
          data: repFile,
          nativeOnly: true,
        });
      }

      setShowAddIssuedReport(false);
      setRepTitle('');
      setRepNotes('');
      setRepSelectedPieces([]);
      setRepFile(null);
      showToast('Rapport diffusé archivé.');
      loadData();
    } catch (err: any) {
      showToast(err.message, 'error');
    } finally {
      setSubmittingReportPkg(false);
    }
  };

  const handleSaveReportDraft = async () => {
    setSavingNotes(true);
    try {
      await api.saveReportDraft(mission.id, {
        section_facts: reportFacts,
        section_observations: reportObs,
        section_analysis: reportAnalysis,
        section_conclusions: reportConc,
        raw_field_notes: rawFieldNotes,
      });
      showToast('Notes et trame sauvegardées.');
      loadData();
    } catch (err: any) {
      showToast(err.message, 'error');
    } finally {
      setSavingNotes(false);
    }
  };

  const loadDeliverableDefaults = async (typeToLoad: DeliverableType, postureToLoad?: 'convoque' | 'convoquee' | 'spontanee') => {
    if (!mission?.id) return;
    setDelivType(typeToLoad);
    setDelivLoading(true);
    try {
      const prev = await api.getDeliverablePreview(mission.id, typeToLoad, delivDate, postureToLoad || delivPosture);
      setDelivSubject(prev.subject || '');
      setDelivRecipient(prev.recipient_name || '');
      setDelivRecipientEmail(prev.recipient_email || '');
      setDelivCopyEmails(prev.copy_emails || '');
      setDelivBodyText(prev.body_text || '');
      setDelivFactsText(prev.facts_text || '');
      setDelivContextText(prev.context_text || '');
      setDelivObsText(prev.observations_text || '');
      setDelivAnalysisText(prev.analysis_text || '');
      setDelivPrejudiceText(prev.prejudice_text || '');
      setDelivConclusionText(prev.conclusion_text || '');
      if (prev.co_signer) setDelivCoSigner(prev.co_signer);
    } catch (err: any) {
      showToast(err.message || 'Impossible de pré-remplir le modèle', 'error');
    } finally {
      setDelivLoading(false);
    }
  };

  const openDeliverableStudio = async (typeToLoad: DeliverableType) => {
    setActiveVolet('rapports');
    await loadDeliverableDefaults(typeToLoad);
  };

  const triggerDownloadWithCloudRestore = async (
    url: string,
    downloadName: string,
    filenames: Array<string | null | undefined>
  ) => {
    try {
      await restoreMissingUploadsToServer(filenames);
    } catch {
      // Proceed even if offline
    }
    const a = document.createElement('a');
    a.href = url;
    a.download = downloadName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  const handleGenerateDeliverableDocx = async (archiveAsIssued: boolean) => {
    if (!mission?.id) return;
    setDelivGenerating(true);
    try {
      if (delivIncludePhotos && allPhotos.length > 0) {
        await restoreMissingUploadsToServer(
          allPhotos.filter((p: any) => p.is_selected_for_report).map((p: any) => p.filename)
        );
      }
      const { blob, fileName } = await api.generateDeliverableDocx(mission.id, {
        deliverable_type: delivType,
        doc_date: delivDate,
        recipient_name: delivRecipient,
        recipient_email: delivRecipientEmail,
        copy_emails: delivCopyEmails,
        subject: delivSubject,
        convocation_posture: delivPosture,
        convocation_caller: delivCaller,
        meeting_date: delivMeetingDate,
        meeting_time: delivMeetingTime,
        meeting_place: delivMeetingPlace,
        include_epi: delivIncludeEpi,
        include_photos: delivIncludePhotos,
        include_damage_table: delivIncludeDamages,
        co_signer: delivCoSigner,
        body_text: delivBodyText,
        facts_text: delivFactsText,
        context_text: delivContextText,
        observations_text: delivObsText,
        analysis_text: delivAnalysisText,
        prejudice_text: delivPrejudiceText,
        conclusion_text: delivConclusionText,
        archive_as_issued: archiveAsIssued,
      });

      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 2500);

      await syncFileToLocalMacFolder({
        missionCode: mission.code,
        subFolder: delivType === 'mise_en_cause' || delivType === 'convocation' || delivType === 'mec_convocation' || delivType === 'courrier_position'
          ? VALENTINE_FOLDERS.operations
          : VALENTINE_FOLDERS.livrables,
        fileName,
        data: blob,
        nativeOnly: true,
      });

      showToast(archiveAsIssued ? `Word « ${fileName} » généré, téléchargé et archivé !` : `Word « ${fileName} » prêt et téléchargé !`);
      if (archiveAsIssued) loadData();
    } catch (err: any) {
      showToast(err.message || 'Erreur lors de la génération du fichier Word', 'error');
    } finally {
      setDelivGenerating(false);
    }
  };

  const handleCleanRawNotes = async () => {
    if (!rawFieldNotes.trim()) {
      showToast('Saisissez d’abord vos notes brutes de terrain.', 'error');
      return;
    }
    setCleaningNotes(true);
    try {
      const res = await api.cleanFieldNotes(mission.id, rawFieldNotes);
      setReportObs((prev) => (prev ? `${prev}\n\n${res.cleaned_observations}` : res.cleaned_observations));
      setDelivObsText(res.cleaned_observations);
      await api.saveReportDraft(mission.id, {
        section_facts: reportFacts,
        section_observations: res.cleaned_observations,
        section_analysis: reportAnalysis,
        section_conclusions: reportConc,
        raw_field_notes: rawFieldNotes,
      });
      showToast('Notes remises au propre et prêtes pour vos Constatations Word !');
      loadData();
    } catch (err: any) {
      showToast(err.message || 'Erreur de remise au propre', 'error');
    } finally {
      setCleaningNotes(false);
    }
  };

  const handleScanAttendanceSheet = async (file?: File | null) => {
    if (!file && !attScanText.trim()) return;
    setScanningAtt(true);
    try {
      const res = await api.parseAttendanceSheet(mission.id, file || null, attScanText);
      setParsedAttPreview(res.attendees || []);
      if (res.meeting_label) setParsedAttMeetingLabel(res.meeting_label);
      if (res.meeting_date) setParsedAttMeetingDate(res.meeting_date);
      if ((res.attendees || []).length === 0) {
        showToast(res.note || 'Aucun participant reconnu — complétez ou collez une liste.', 'error');
      } else {
        showToast(`${res.attendees.length} participant(s) lu(s) ! Vérifiez puis cliquez sur Confirmer.`);
      }
    } catch (err: any) {
      showToast(err.message || 'Erreur d’analyse de la feuille d’émargement', 'error');
    } finally {
      setScanningAtt(false);
    }
  };

  const handleConfirmScannedAttendees = async () => {
    const valid = parsedAttPreview.filter((a) => a.name.trim());
    if (valid.length === 0) return;
    try {
      await api.addAttendeesBatch(mission.id, valid, parsedAttMeetingLabel, parsedAttMeetingDate);
      setParsedAttPreview([]);
      setAttScanText('');
      setShowAttScanner(false);
      showToast(`${valid.length} participant(s) ajouté(s) au tableau d’émargement !`);
      loadData();
    } catch (err: any) {
      showToast(err.message, 'error');
    }
  };

  const handleCopyAttendees = () => {
    const attendees: any[] = mission.attendees || [];
    if (attendees.length === 0) {
      showToast('Aucun participant à copier.', 'error');
      return;
    }
    const onSite = attendees.filter((a: any) => a.present_on_site || a.presence_type === 'site');
    const remote = attendees.filter((a: any) => !a.present_on_site && (a.present_remote || a.presence_type === 'visio'));
    const other = attendees.filter((a: any) => !a.present_on_site && !a.present_remote && a.presence_type !== 'site' && a.presence_type !== 'visio');

    let text = `FEUILLE D'ÉMARGEMENT — DOSSIER ${mission.code} (${mission.title})\n`;
    text += `Date d'export : ${new Date().toLocaleDateString('fr-FR')}\n\n`;

    if (onSite.length > 0) {
      text += `PRÉSENTS SUR SITE (${onSite.length}) :\n`;
      onSite.forEach((a: any) => {
        text += `• ${a.name} (${a.organization || 'Non précisé'})${a.role ? ` — ${a.role}` : ''}${a.email ? ` [${a.email}]` : ''}\n`;
      });
      text += '\n';
    }

    if (remote.length > 0) {
      text += `PRÉSENTS EN VISIOCONFÉRENCE (${remote.length}) :\n`;
      remote.forEach((a: any) => {
        text += `• ${a.name} (${a.organization || 'Non précisé'})${a.role ? ` — ${a.role}` : ''}${a.email ? ` [${a.email}]` : ''}\n`;
      });
      text += '\n';
    }

    if (other.length > 0) {
      text += `AUTRES PARTICIPANTS (${other.length}) :\n`;
      other.forEach((a: any) => {
        text += `• ${a.name} (${a.organization || 'Non précisé'})${a.role ? ` — ${a.role}` : ''}\n`;
      });
    }

    navigator.clipboard.writeText(text);
    setCopySuccess(true);
    showToast('Feuille d\'émargement copiée dans le presse-papier !');
    setTimeout(() => setCopySuccess(false), 3000);
  };

  const handleCreateLRAR = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!lrarRecipient.trim() || !lrarSubject.trim()) {
      showToast('Destinataire et objet requis', 'error');
      return;
    }
    try {
      await api.addLRAR({
        mission_id: mission.id,
        recipient: lrarRecipient.trim(),
        subject: lrarSubject.trim(),
        tracking_number: lrarTracking.trim() || undefined,
        status: lrarStatus,
        sent_date: lrarDate || new Date().toISOString().slice(0, 10),
        notes: lrarNotes.trim() || undefined,
      });
      setLrarRecipient('');
      setLrarSubject('');
      setLrarTracking('');
      setLrarNotes('');
      setShowAddLRAR(false);
      showToast('Courrier recommandé enregistré.');
      loadData();
    } catch (err: any) {
      showToast(err.message || 'Erreur lors de l\'enregistrement', 'error');
    }
  };

  // KPIs
  const totalUnbilledHT = mission.total_unbilled_ht || 0;
  const unbilledHours = mission.unbilled_hours || 0;
  const totalBilledHT = mission.total_billed_ht || 0;
  const stakeAmount = mission.stake_amount || 0;
  const stakeHistory = Array.isArray(mission.stake_history) ? mission.stake_history : [];
  const nextInvoiceSubjectDate = (mission.last_invoice_date || mission.reception_date || '')
    .split('-')
    .reverse()
    .join('/');

  const totalClaimedHT = damageLines.reduce((acc, l) => acc + (Number(l.claimed_amount_ht ?? l.claimed_amount ?? 0)), 0);
  const totalRetainedHT = damageLines.reduce((acc, l) => acc + (Number(l.retained_amount_ht ?? l.retained_amount ?? 0)), 0);

  const currentVoletMeta = VOLETS_CONFIG.find((v) => v.key === activeVolet) || VOLETS_CONFIG[0];

  // Table des pièces avec prévisualisation immédiate, regroupement de lots et reclassement en 1 clic
  const renderPieceTable = (docs: MissionDocument[], emptyText: string) => {
    if (docs.length === 0) {
      return (
        <div className="py-8 px-4 text-center bg-slate-50/60 rounded-xl border border-dashed border-slate-200 text-xs text-slate-400">
          {emptyText}
        </div>
      );
    }
    // Sort so grouped lots (e.g. Dire + N annexes) always stay contiguous in display
    const orderedDocs = [...docs].sort((a, b) => {
      const ga = a.document_group_label || '';
      const gb = b.document_group_label || '';
      if (ga !== gb && (ga || gb)) {
        if (!ga) return 1;
        if (!gb) return -1;
        return ga.localeCompare(gb);
      }
      return (a.piece_number || 9999) - (b.piece_number || 9999);
    });
    const groupCounts: Record<string, number> = {};
    for (const d of orderedDocs) {
      if (d.document_group_label) {
        groupCounts[d.document_group_label] = (groupCounts[d.document_group_label] || 0) + 1;
      }
    }

    return (
      <div className="border border-slate-200/90 rounded-xl overflow-hidden bg-white shadow-2xs">
        <table className="w-full text-left text-xs border-collapse">
          <thead>
            <tr className="bg-slate-50/70 border-b border-slate-200 text-slate-500 font-medium">
              <th className="py-2.5 px-3.5 w-24">N° Pièce</th>
              <th className="py-2.5 px-3.5">Fichier</th>
              <th className="py-2.5 px-3.5">Note</th>
              <th className="py-2.5 px-3.5 w-24">Date</th>
              <th className="py-2.5 px-3.5 w-44">Reclasser vers</th>
              <th className="py-2.5 px-3.5 text-right w-28">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {orderedDocs.map((doc, idx) => {
              const currentSection = doc.section || activeVolet;
              const prevGroup = idx > 0 ? orderedDocs[idx - 1].document_group_label : '';
              const showGroupHeader = Boolean(doc.document_group_label && doc.document_group_label !== prevGroup);
              return (
                <React.Fragment key={doc.id}>
                  {showGroupHeader && (
                    <tr className="bg-indigo-50/70 border-y border-indigo-200/80">
                      <td colSpan={6} className="py-1.5 px-3.5 text-[11px] font-bold text-indigo-950">
                        📦 Lot groupé : {doc.document_group_label} ({groupCounts[doc.document_group_label!]} pièce{groupCounts[doc.document_group_label!] > 1 ? 's' : ''})
                      </td>
                    </tr>
                  )}
                  <tr className={`hover:bg-slate-50/80 transition-colors ${doc.document_group_label ? 'bg-indigo-50/10' : ''}`}>
                  <td className="py-2.5 px-3.5">
                    <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-bold bg-[#0f3854]/10 text-[#0f3854] font-mono">
                      Pièce {doc.piece_number || '—'}
                    </span>
                  </td>
                  <td className="py-2.5 px-3.5 font-semibold text-slate-900">
                    <button
                      type="button"
                      onClick={() => setPreviewDoc(doc)}
                      className="hover:text-[#0f3854] hover:underline inline-flex items-center space-x-1.5 text-left cursor-pointer"
                      title="Cliquer pour prévisualiser immédiatement le document"
                    >
                      <Paperclip className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      <span>{doc.original_name}</span>
                    </button>
                  </td>
                  <td className="py-2.5 px-3.5 text-slate-600">
                    <div className="space-y-0.5">
                      {doc.document_group_label && (
                        <span className="inline-block px-1.5 py-0.5 mr-1 rounded bg-indigo-50 text-indigo-800 border border-indigo-200 text-[10px] font-bold">
                          📦 {doc.document_group_label}
                        </span>
                      )}
                      {doc.source_origin && (
                        <span className="inline-block px-1.5 py-0.5 mr-1 rounded bg-slate-100 text-slate-700 text-[10px] font-semibold">
                          {doc.source_origin}
                        </span>
                      )}
                      {doc.sub_section === 'nap' && (
                        <span className="inline-block px-1.5 py-0.5 mr-1 rounded bg-purple-50 text-purple-800 border border-purple-200 text-[10px] font-bold">
                          ⚖️ NAP
                        </span>
                      )}
                      {doc.sub_section === 'pre_rapport' && (
                        <span className="inline-block px-1.5 py-0.5 mr-1 rounded bg-purple-50 text-purple-800 border border-purple-200 text-[10px] font-bold">
                          ⚖️ Rapport-Pré-rapport
                        </span>
                      )}
                      {doc.caption && doc.caption !== doc.original_name
                        ? <span>{doc.caption}</span>
                        : (!doc.document_group_label && !doc.source_origin ? <span className="text-slate-300">—</span> : null)}
                    </div>
                  </td>
                  <td className="py-2.5 px-3.5 text-slate-500 whitespace-nowrap">
                    {(doc.created_at || '').slice(0, 10).split('-').reverse().join('/')}
                  </td>
                  <td className="py-2.5 px-3.5">
                    <select
                      value={currentSection}
                      disabled={reclassifyingDocId === doc.id}
                      onChange={async (e) => {
                        const newSection = e.target.value as DossierVoletKey;
                        if (newSection !== currentSection) {
                          setReclassifyingDocId(doc.id);
                          try {
                            await api.updateDocument(doc.id, { section: newSection });
                            const voletLabels: Record<string, string> = {
                              contrats: 'Volet 02 (Éléments mission & Contrats)',
                              constatations: 'Volet 03 (RCI-Photos & Opérations)',
                              contradictoire: 'Volet 04 (Contradictoire)',
                              prejudice: 'Volet 05 (Préjudice)',
                              rapports: 'Volet 06 (Mes Livrables)',
                            };
                            showToast(`Pièce ${doc.piece_number || ''} reclassée dans ${voletLabels[newSection] || newSection}`);
                            await loadData();
                          } catch (err: any) {
                            showToast("Erreur lors du déplacement de la pièce", 'error');
                          } finally {
                            setReclassifyingDocId(null);
                          }
                        }
                      }}
                      className="text-[11px] font-medium text-slate-700 bg-white border border-slate-200 rounded-lg py-1 px-2 hover:border-[#0f3854] focus:ring-1 focus:ring-[#0f3854] transition-all cursor-pointer"
                      title="Changer le volet de classement sans supprimer le fichier"
                    >
                      <option value="contrats">📁 02. Éléments mission &amp; Contrats</option>
                      <option value="constatations">📁 03. RCI-Photos &amp; Opérations</option>
                      <option value="contradictoire">📁 04. Contradictoire</option>
                      <option value="prejudice">📁 05. Préjudice</option>
                      <option value="rapports">📁 06. Mes Livrables</option>
                    </select>
                  </td>
                  <td className="py-2.5 px-3.5 text-right whitespace-nowrap space-x-2">
                    <button
                      type="button"
                      onClick={() => setPreviewDoc(doc)}
                      className="inline-flex items-center space-x-1 text-[#0f3854] hover:underline font-semibold"
                      title="Prévisualiser sans télécharger"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      <span>Aperçu</span>
                    </button>
                    <CloudFileAnchor
                      filename={doc.filename}
                      target="_blank"
                      rel="noreferrer"
                      className="text-slate-500 hover:text-slate-800 font-medium inline-flex items-center space-x-1"
                      title="Ouvrir dans un nouvel onglet"
                    >
                      <ExternalLink className="w-3 h-3" />
                    </CloudFileAnchor>
                    {confirmDeleteDocId === doc.id ? (
                      <span className="inline-flex items-center gap-1 bg-rose-50 border border-rose-200 rounded px-1.5 py-0.5">
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              await api.deleteMissionDocument(doc.id);
                              setConfirmDeleteDocId(null);
                              showToast('Pièce retirée.');
                              loadData();
                            } catch (err: any) {
                              showToast(err?.message || 'Erreur lors de la suppression.', 'error');
                            }
                          }}
                          className="px-1.5 py-0.5 bg-rose-600 hover:bg-rose-700 text-white rounded text-[10px] font-bold cursor-pointer"
                        >
                          Retirer
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteDocId(null)}
                          className="px-1.5 py-0.5 bg-white hover:bg-slate-100 text-slate-600 rounded text-[10px] font-semibold cursor-pointer"
                        >
                          Non
                        </button>
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteDocId(doc.id)}
                        className="text-slate-400 hover:text-rose-600 p-0.5 rounded transition-colors cursor-pointer"
                        title="Supprimer la pièce"
                      >
                        <Trash2 className="w-3.5 h-3.5 inline" />
                      </button>
                    )}
                  </td>
                </tr>
                </React.Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    );
  };

  // Dropzone épurée
  const renderVoletDropzone = (voletKey: DossierVoletKey, helperText: string, subSec?: string) => {
    return (
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setIsDraggingOver(true);
        }}
        onDragLeave={() => setIsDraggingOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setIsDraggingOver(false);
          if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
            handleUploadFilesToVolet(e.dataTransfer.files, voletKey, subSec);
          }
        }}
        className={`p-4 rounded-xl border-2 border-dashed transition-all ${
          isDraggingOver
            ? 'border-[#0f3854] bg-sky-50/50'
            : 'border-slate-300/80 bg-slate-50/40 hover:bg-slate-50/80 hover:border-slate-400'
        }`}
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center space-x-3">
            <div className="w-9 h-9 rounded-lg bg-white border border-slate-200 text-[#0f3854] flex items-center justify-center shrink-0 shadow-2xs">
              <UploadCloud className="w-4 h-4" />
            </div>
            <div>
              <p className="text-xs font-bold text-slate-800">
                Glisser-déposer des pièces ({helperText})
              </p>
              <p className="text-[11px] text-slate-400 mt-0.5">
                Numérotation automatique (prochaine : Pièce n°{(allDocuments.length || 0) + 1}) • Sans légende obligatoire
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <input
              type="text"
              value={docOptionalNote}
              onChange={(e) => setDocOptionalNote(e.target.value)}
              placeholder="Note facultative..."
              className="text-xs rounded-lg border-slate-300 bg-white px-2.5 py-1.5 border w-32 sm:w-40 focus:border-[#0f3854]"
            />
            {voletKey === 'contradictoire' && (
              <input
                type="text"
                value={docGroupLabel}
                onChange={(e) => setDocGroupLabel(e.target.value)}
                placeholder="Lot (ex: Dires de partie 1)"
                className="text-xs rounded-lg border-indigo-200 bg-indigo-50/40 px-2.5 py-1.5 border w-36 sm:w-44 focus:border-[#0f3854]"
                title="Regroupe un Dire et ses annexes dans le tableau et le sous-dossier Finder"
              />
            )}
            <label className="px-3 py-1.5 bg-[#0f3854] hover:bg-[#16496d] text-white rounded-lg text-xs font-semibold cursor-pointer inline-flex items-center space-x-1.5 shadow-2xs transition-colors">
              <Plus className="w-3.5 h-3.5" />
              <span>{uploadingDocs ? 'Dépôt...' : 'Parcourir'}</span>
              <input
                type="file"
                multiple
                className="hidden"
                onChange={(e) => {
                  if (e.target.files && e.target.files.length > 0) {
                    handleUploadFilesToVolet(e.target.files, voletKey, subSec);
                    e.target.value = '';
                  }
                }}
              />
            </label>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-5 max-w-7xl mx-auto pb-12">
      {/* Toast Feedback */}
      {feedback && (
        <div
          className={`fixed bottom-5 right-5 z-50 px-4 py-2.5 rounded-xl shadow-lg border text-xs font-semibold flex items-center space-x-2 animate-in fade-in ${
            feedback.type === 'success'
              ? 'bg-slate-900 text-white border-slate-800'
              : 'bg-rose-900 text-white border-rose-800'
          }`}
        >
          {feedback.type === 'success' ? (
            <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
          ) : (
            <AlertCircle className="w-3.5 h-3.5 text-rose-300 shrink-0" />
          )}
          <span>{feedback.message}</span>
        </div>
      )}

      {/* BANDEAU DE NAVIGATION & COMMUTATEUR RAPIDE DE DOSSIER (Pour 150 dossiers) */}
      <div className="bg-white rounded-2xl border border-slate-200/90 shadow-2xs p-3 sm:p-3.5 flex flex-col gap-2.5">
        {/* Ligne 1 : Bouton Retour + Loupe de recherche + Menu déroulant + Inclure clos */}
        <div className="flex flex-col md:flex-row md:items-center gap-2.5 w-full min-w-0">
          <div className="flex items-center justify-between md:justify-start gap-2.5 shrink-0">
            <button
              type="button"
              onClick={onBack}
              className="inline-flex items-center space-x-1.5 text-xs font-semibold text-slate-700 hover:text-slate-900 bg-slate-50 hover:bg-slate-100 px-3 py-2 rounded-xl border border-slate-200 shadow-2xs transition-colors shrink-0 cursor-pointer"
              title="Revenir au registre des dossiers"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span className="whitespace-nowrap">
                {sourceTab === 'today'
                  ? "Aujourd'hui"
                  : sourceTab === 'pointages'
                  ? 'Pointages'
                  : sourceTab === 'billing'
                  ? 'Factures'
                  : 'Dossiers'}
              </span>
            </button>

            <label
              className="md:hidden inline-flex items-center space-x-1.5 text-xs text-slate-600 hover:text-slate-900 cursor-pointer select-none shrink-0 px-1 py-1 whitespace-nowrap"
              title="Cocher pour afficher également les dossiers d'expertise clos / archivés"
            >
              <input
                type="checkbox"
                checked={includeClosedInSwitcher}
                onChange={(e) => setIncludeClosedInSwitcher(e.target.checked)}
                className="rounded border-slate-300 text-[#0f3854] focus:ring-[#0f3854] w-3.5 h-3.5"
              />
              <span>Inclure clos</span>
            </label>
          </div>

          <div className="h-5 w-px bg-slate-200 hidden md:block shrink-0" />

          {/* Sélecteur unique de dossier (champ recherchable unifié) */}
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 flex-1 min-w-0">
            <div className="relative flex-1 min-w-0">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={
                  showSwitcherResults
                    ? switcherSearch
                    : mission
                    ? `${mission.code} — ${mission.title.length > 48 ? `${mission.title.slice(0, 48)}…` : mission.title}${mission.insurance_client ? ` (${mission.insurance_client})` : ''}`
                    : switcherSearch
                }
                onFocus={() => {
                  setShowSwitcherResults(true);
                  setSwitcherSearch('');
                }}
                onBlur={() => setTimeout(() => setShowSwitcherResults(false), 160)}
                onChange={(e) => {
                  setSwitcherSearch(e.target.value);
                  setShowSwitcherResults(true);
                }}
                onKeyDown={handleSwitcherKeyDown}
                placeholder="Changer de dossier (tapez n° ex: 728, Alstom, client)..."
                className="w-full text-xs rounded-xl border-slate-200 pl-8 pr-8 py-2 bg-slate-50/80 border focus:bg-white focus:border-[#0f3854] focus:ring-1 focus:ring-[#0f3854] shadow-2xs transition-all font-bold text-slate-900 placeholder:font-normal placeholder:text-slate-400 truncate"
              />
              <ChevronDown className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />

              {showSwitcherResults && (
                <div className="absolute left-0 right-0 top-full mt-1.5 bg-white border border-slate-200 rounded-xl shadow-xl z-40 max-h-72 overflow-y-auto divide-y divide-slate-100">
                  {switcherSearchMatches.length === 0 ? (
                    <div className="p-3 text-xs text-slate-500 text-center">
                      Aucun dossier ne correspond à « {switcherSearch} »
                    </div>
                  ) : (
                    switcherSearchMatches.slice(0, 25).map((m) => {
                      const isCurrent = m.id === mission?.id || m.code === mission?.code;
                      return (
                        <button
                          key={m.id}
                          type="button"
                          onMouseDown={(e) => {
                            e.preventDefault();
                            handleSelectOtherMission(m.code || m.id);
                          }}
                          className={`w-full text-left px-3 py-2 text-xs hover:bg-sky-50 transition-colors cursor-pointer flex items-start justify-between gap-2 ${
                            isCurrent ? 'bg-sky-50/70 text-[#0f3854]' : 'text-slate-800'
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="flex items-center space-x-1.5">
                              <span className="font-mono font-extrabold text-[#0f3854]">{m.code}</span>
                              {m.status === 'cloture' && (
                                <span className="text-[10px] font-bold px-1 py-0.5 rounded bg-slate-200 text-slate-600">
                                  CLOS
                                </span>
                              )}
                              {isCurrent && (
                                <span className="text-[10px] font-bold px-1 py-0.5 rounded bg-sky-100 text-sky-800">
                                  Actuel
                                </span>
                              )}
                            </div>
                            <span className="block truncate font-medium text-slate-700">{m.title}</span>
                          </div>
                          <span className="text-[11px] font-semibold text-slate-500 shrink-0">
                            {m.insurance_client}
                          </span>
                        </button>
                      );
                    })
                  )}
                </div>
              )}
            </div>

            {/* Filtre pour inclure les dossiers clos si souhaité (Desktop / Tablet) */}
            <label
              className="hidden md:inline-flex items-center space-x-1.5 text-xs text-slate-600 hover:text-slate-900 cursor-pointer select-none shrink-0 px-1.5 py-1 whitespace-nowrap"
              title="Cocher pour afficher également les dossiers d'expertise clos / archivés"
            >
              <input
                type="checkbox"
                checked={includeClosedInSwitcher}
                onChange={(e) => setIncludeClosedInSwitcher(e.target.checked)}
                className="rounded border-slate-300 text-[#0f3854] focus:ring-[#0f3854] w-3.5 h-3.5"
              />
              <span>Inclure clos</span>
            </label>
          </div>
        </div>

        {/* Ligne 2 : Finder Mac + Export + Scanner écarts + Bouton Archiver / Réouvrir */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2.5 border-t border-slate-100 text-xs">
          <div className="inline-flex items-center space-x-1.5 px-2.5 py-1.5 rounded-xl bg-slate-100/90 text-slate-600 text-[11px] border border-slate-200/60 shadow-2xs min-w-0 max-w-full">
            <FolderOpen className="w-3.5 h-3.5 text-[#0f3854] shrink-0" />
            <span className="hidden sm:inline shrink-0">Finder Mac :</span>
            <strong className="font-mono text-slate-800 truncate">
              {mission.code}/{activeVolet === 'garde' ? `${VALENTINE_FOLDERS.elements_mission} & ${VALENTINE_FOLDERS.honoraires}` : currentVoletMeta.macFolder}
            </strong>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() =>
                triggerDownloadWithCloudRestore(
                  `/api/missions/${mission.id}/export-zip`,
                  `${mission.code}_Finder_VP_Expertise.zip`,
                  [
                    ...allDocuments.map((d) => d.filename),
                    ...allPhotos.map((p: any) => p.filename),
                    ...issuedReports.map((r) => r.filename),
                  ]
                )
              }
              className="inline-flex items-center space-x-1 px-2.5 py-1.5 rounded-xl bg-white text-slate-700 text-[11px] font-semibold border border-slate-200 hover:bg-slate-50 transition-colors shadow-2xs cursor-pointer"
              title="Télécharger l'arborescence Finder complète de ce dossier (6 sous-dossiers classés) au format ZIP"
            >
              <Download className="w-3.5 h-3.5 text-[#0f3854]" />
              <span>Export Finder (.zip)</span>
            </button>

            <button
              type="button"
              onClick={() => runFinderDiffScan(mission)}
              disabled={scanningMacFiles}
              className="inline-flex items-center space-x-1 px-2.5 py-1.5 rounded-xl text-[11px] font-semibold bg-sky-50 hover:bg-sky-100 text-[#0f3854] border border-sky-200 transition-colors shadow-2xs cursor-pointer"
              title="Scanner le dossier Finder sur votre Mac pour détecter les nouveaux fichiers déposés manuellement et les importer dans l'application"
            >
              <RotateCcw className={`w-3 h-3 text-[#0f3854] ${scanningMacFiles ? 'animate-spin' : ''}`} />
              <span>{scanningMacFiles ? 'Scan Finder...' : 'Scanner Finder Mac'}</span>
              {untrackedMacFiles.length > 0 && (
                <span className="ml-1 px-1.5 py-0.5 leading-none rounded-full bg-amber-500 text-white text-[10px] font-extrabold">
                  {untrackedMacFiles.length}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={handleToggleMissionStatus}
              className={`inline-flex items-center space-x-1 px-3 py-1.5 rounded-xl text-[11px] font-semibold border transition-colors shadow-2xs cursor-pointer ${
                mission.status === 'cloture'
                  ? 'bg-amber-50 text-amber-800 border-amber-300 hover:bg-amber-100'
                  : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
              }`}
              title={mission.status === 'cloture' ? 'Réouvrir ce dossier en cours d\'instruction' : 'Archiver ce dossier'}
            >
              {mission.status === 'cloture' ? (
                <>
                  <RotateCcw className="w-3 h-3 text-amber-700" />
                  <span>Réouvrir</span>
                </>
              ) : (
                <>
                  <Archive className="w-3 h-3 text-slate-500" />
                  <span>Archiver</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>

      {/* BANDEAU D'ÉCART FINDER MAC -> APPLICATION (Détection automatique des fichiers déposés dans le Finder) */}
      {untrackedMacFiles.length > 0 && (
        <div className="bg-amber-50/90 border border-amber-300 rounded-2xl p-4 shadow-xs space-y-3 text-xs">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex items-start space-x-2.5">
              <FolderOpen className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <div>
                <span className="font-bold text-amber-950 block">
                  {untrackedMacFiles.length} fichier(s) détecté(s) dans votre Finder Mac non encore intégré(s) dans l'application
                </span>
                <span className="text-[11px] text-amber-800">
                  Vous avez déposé ces documents directement dans les sous-dossiers Mac de <strong>{mission.code}</strong>. Voulez-vous les intégrer au dossier ?
                </span>
              </div>
            </div>
            <div className="flex items-center space-x-2 shrink-0">
              <button
                type="button"
                disabled={importingMacFiles}
                onClick={() => handleImportUntrackedMacFiles(untrackedMacFiles)}
                className="px-3.5 py-1.5 bg-[#0f3854] hover:bg-[#16496d] disabled:opacity-50 text-white rounded-xl font-bold text-xs shadow-2xs cursor-pointer"
              >
                {importingMacFiles ? 'Import en cours...' : `Tout intégrer (${untrackedMacFiles.length})`}
              </button>
              <button
                type="button"
                onClick={() => setUntrackedMacFiles([])}
                className="px-2.5 py-1.5 bg-white hover:bg-amber-100 text-amber-900 border border-amber-300 rounded-xl font-semibold text-[11px] cursor-pointer"
              >
                Masquer
              </button>
            </div>
          </div>

          <div className="divide-y divide-amber-200/70 bg-white rounded-xl border border-amber-200 overflow-hidden">
            {untrackedMacFiles.map((uf, idx) => (
              <div key={`${uf.subFolder}-${uf.fileName}-${idx}`} className="p-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="flex items-center space-x-2 min-w-0">
                  <FileText className="w-3.5 h-3.5 text-[#0f3854] shrink-0" />
                  <span className="font-bold text-slate-900 truncate">{uf.fileName}</span>
                  <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-600 font-mono text-[10px] shrink-0">
                    Finder : {uf.subFolder}
                  </span>
                  {uf.inferredGroupLabel && (
                    <span className="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-800 border border-indigo-200 text-[10px] font-bold shrink-0">
                      📦 Lot : {uf.inferredGroupLabel}
                    </span>
                  )}
                  <span className="text-[10px] text-slate-400 shrink-0">
                    ({Math.max(1, Math.round(uf.size / 1024))} Ko)
                  </span>
                </div>
                <div className="flex items-center space-x-2 shrink-0">
                  <span className="text-[11px] text-slate-500">Classer dans :</span>
                  <select
                    value={untrackedTargetVolets[uf.id] || uf.inferredSection}
                    onChange={(e) => {
                      setUntrackedTargetVolets((prev) => ({
                        ...prev,
                        [uf.id]: e.target.value as DossierVoletKey,
                      }));
                    }}
                    className="text-[11px] rounded-lg border border-slate-300 py-1 px-2 bg-slate-50 font-semibold text-slate-800"
                  >
                    {VOLETS_CONFIG.map((v) => (
                      <option key={v.key} value={v.key}>
                        {v.num}. {v.label}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={importingMacFiles}
                    onClick={() => handleImportUntrackedMacFiles([uf])}
                    className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg font-bold text-[11px] cursor-pointer"
                  >
                    Intégrer
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* EN-TÊTE ÉLÉGANT DU DOSSIER */}
      <div className="bg-white rounded-2xl border border-slate-200/90 shadow-2xs p-5 sm:p-6">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-2 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="px-2.5 py-0.5 rounded-md text-xs font-extrabold bg-[#0f3854] text-white font-mono">
                {mission.code}
              </span>
              {parseGuaranteeTypes(mission.guarantee_type).map((g) => (
                <span
                  key={g}
                  className="px-2.5 py-0.5 rounded-md text-xs font-extrabold bg-amber-100 text-amber-900 border border-amber-300"
                >
                  {g}
                </span>
              ))}
              <span
                className={`inline-flex items-center space-x-1 px-2 py-0.5 rounded-md text-xs font-bold border ${
                  (mission.assigned_to || 'Valentine').toLowerCase() === 'valentine'
                    ? 'bg-sky-50 text-[#0f3854] border-sky-200'
                    : 'bg-indigo-50 text-indigo-800 border-indigo-200'
                }`}
              >
                <UserCheck className="w-3 h-3" />
                <span>Suivi : {mission.assigned_to || 'Valentine'}</span>
              </span>
              {(mission.is_judicial || mission.court_reference || mission.judicial_expert) && (
                <span className="px-2 py-0.5 rounded-md text-xs font-extrabold bg-purple-100 text-purple-900 border border-purple-300">
                  ⚖️ Judiciaire
                </span>
              )}
              <span className="text-xs font-bold text-slate-700 bg-slate-100 px-2 py-0.5 rounded">
                Donneur d'ordre : {mission.insurance_client}
              </span>
              {mission.case_reference && (
                <span className="text-xs text-slate-500 font-mono">
                  (Réf. Cie : {mission.case_reference})
                </span>
              )}
              <span className="text-xs text-slate-600">
                • Assuré : <strong className="text-slate-800">{mission.insured_party}</strong>
                {mission.insured_contact ? ` (${mission.insured_contact})` : ''}
              </span>
            </div>
            <h1 className="text-lg sm:text-xl font-bold text-slate-900 tracking-tight">
              {mission.title}
            </h1>
          </div>

          {/* Actions Rapides priorisées par cas d'usage */}
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => openDeliverableStudio(allPhotos.length > 0 || rawFieldNotes.trim() ? 'constatations' : 'mise_en_cause')}
              className="px-3.5 py-2 bg-sky-50 hover:bg-sky-100 text-[#0f3854] border border-sky-300 rounded-xl text-xs font-bold flex items-center space-x-1.5 transition-colors cursor-pointer shadow-2xs"
              title="Préparer directement un courrier ou un rapport Word pré-rempli depuis ce dossier"
            >
              <FileText className="w-4 h-4 text-[#0f3854]" />
              <span>Préparer un Word</span>
            </button>

            <div className="inline-flex items-center rounded-xl border border-slate-200 bg-slate-100/80 p-0.5 gap-0.5">
              <button
                type="button"
                onClick={() => onOpenQuickAdd(mission.id, 'activity')}
                className="px-2.5 py-1.5 bg-white hover:bg-slate-50 text-slate-800 rounded-lg text-xs font-semibold flex items-center space-x-1.5 transition-colors cursor-pointer shadow-2xs"
                title="Ouvrir la fiche complète de pointage sur ce dossier"
              >
                <Clock className="w-3.5 h-3.5 text-[#0f3854]" />
                <span>Pointer</span>
              </button>
              {onFlashLogHours && mission.status !== 'cloture' && (
                <>
                  <button
                    type="button"
                    disabled={flashingKey === `${mission.id}:0.5`}
                    onClick={() => onFlashLogHours(mission, 0.5)}
                    className="px-2 py-1.5 rounded-lg text-xs font-bold font-mono tabular-nums text-[#0f3854] hover:bg-[#0f3854] hover:text-white transition-colors cursor-pointer disabled:opacity-50"
                    title="Pointer +30 min en 1 clic aujourd'hui (Étude / Gestion)"
                  >
                    {flashingKey === `${mission.id}:0.5` ? '…' : '+30m'}
                  </button>
                  <button
                    type="button"
                    disabled={flashingKey === `${mission.id}:1`}
                    onClick={() => onFlashLogHours(mission, 1)}
                    className="px-2 py-1.5 rounded-lg text-xs font-bold font-mono tabular-nums text-[#0f3854] hover:bg-[#0f3854] hover:text-white transition-colors cursor-pointer disabled:opacity-50"
                    title="Pointer +1 h en 1 clic aujourd'hui (Étude / Gestion)"
                  >
                    {flashingKey === `${mission.id}:1` ? '…' : '+1h'}
                  </button>
                </>
              )}
            </div>

            <button
              type="button"
              onClick={() => onOpenQuickAdd(mission.id, 'expense')}
              className="px-3 py-2 bg-emerald-50 hover:bg-emerald-100 text-emerald-900 border border-emerald-200 rounded-xl text-xs font-semibold flex items-center space-x-1.5 transition-colors cursor-pointer"
            >
              <Plus className="w-4 h-4 text-emerald-700" />
              <span>+ Frais / Débours ({mission.expenses?.length || 0})</span>
            </button>

            <button
              type="button"
              onClick={() => onPrepareBilling(mission.id)}
              className="px-4 py-2 bg-[#0f3854] hover:bg-[#16496d] text-white rounded-xl text-xs font-bold shadow-xs flex items-center space-x-1.5 transition-colors cursor-pointer"
            >
              <Receipt className="w-4 h-4 text-sky-200" />
              <span>Facturer ({totalUnbilledHT.toFixed(0)} € HT)</span>
            </button>
          </div>
        </div>
      </div>

      {/* DISPOSITION PRINCIPALE : NAVIGATION 6 VOLETS + CONTENU */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* SIDEBAR DES 6 VOLETS (Design sobre et épuré) */}
        <aside className="lg:col-span-3 bg-white rounded-2xl border border-slate-200/90 shadow-2xs p-2 space-y-1 lg:sticky lg:top-20">
          <div className="px-3 py-2 text-[10px] font-extrabold uppercase tracking-wider text-slate-400">
            Structure du dossier
          </div>

          {VOLETS_CONFIG.map((v) => {
            const isActive = activeVolet === v.key;
            const count = voletCounts[v.key];
            return (
              <button
                key={v.key}
                type="button"
                onClick={() => setActiveVolet(v.key)}
                className={`w-full text-left px-3 py-2.5 rounded-xl transition-all flex items-center justify-between cursor-pointer ${
                  isActive
                    ? 'bg-[#0f3854] text-white font-bold shadow-xs'
                    : 'hover:bg-slate-50 text-slate-700 font-medium'
                }`}
              >
                <div className="flex items-center space-x-2.5 min-w-0">
                  <span
                    className={`font-mono text-xs font-extrabold ${
                      isActive ? 'text-sky-200' : 'text-slate-400'
                    }`}
                  >
                    {v.num}
                  </span>
                  <span className="text-xs truncate">{v.label}</span>
                </div>
                {count > 0 && (
                  <span
                    className={`px-1.5 py-0.2 rounded-full text-[10px] font-bold ${
                      isActive ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-500'
                    }`}
                  >
                    {count}
                  </span>
                )}
              </button>
            );
          })}
        </aside>

        {/* CONTENU DU VOLET ACTIF */}
        <section className="lg:col-span-9 space-y-5">
          {/* =====================================================================
              VOLET 1 : 01. PAGE DE GARDE
             ===================================================================== */}
          {activeVolet === 'garde' && (
            <div className="space-y-5">
              {/* 3 KPIS EN TÊTE (ENJEU · FACTURÉ · EN COURS) */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                {/* Enjeu estimé */}
                <div className="bg-white p-4 rounded-2xl border border-slate-200/90 shadow-2xs flex flex-col justify-between">
                  <div className="flex items-center justify-between text-xs text-slate-500 mb-1">
                    <span className="font-semibold text-slate-600">Enjeu estimé</span>
                    <button
                      type="button"
                      onClick={() => setShowUpdateStake(!showUpdateStake)}
                      className="text-[#0f3854] hover:underline font-semibold text-[11px]"
                    >
                      {showUpdateStake ? 'Fermer' : 'Actualiser'}
                    </button>
                  </div>
                  <div>
                    <span className="text-xl sm:text-2xl font-extrabold text-slate-900">
                      {stakeAmount > 0 ? `${stakeAmount.toLocaleString('fr-FR')} €` : 'Non chiffré'}
                    </span>
                    <span className="text-[10px] text-slate-400 font-semibold ml-1">HT</span>
                  </div>
                  {stakeHistory.length > 0 ? (
                    <span className="text-[10px] text-slate-400 mt-1 block truncate">
                      Dernière maj : {stakeHistory[stakeHistory.length - 1].note || 'Estimé'}
                    </span>
                  ) : (
                    <span className="text-[10px] text-slate-400 mt-1 block">Préjudice global estimé</span>
                  )}
                </div>

                {/* Déjà facturé */}
                <div
                  onClick={() => {
                    const el = document.getElementById('dossier-invoices-section');
                    if (el) el.scrollIntoView({ behavior: 'smooth' });
                  }}
                  className="bg-white p-4 rounded-2xl border border-slate-200/90 shadow-2xs flex flex-col justify-between hover:border-[#0f3854]/40 hover:shadow-xs transition-all cursor-pointer group"
                  title="Cliquer pour voir l'historique complet des factures de ce dossier"
                >
                  <div className="flex items-center justify-between text-xs text-slate-500 mb-1">
                    <span className="font-semibold text-slate-600">Déjà facturé</span>
                    <span className="text-[11px] text-[#0f3854] font-semibold group-hover:underline">
                      {missionInvoices.length} fact. ↓
                    </span>
                  </div>
                  <div>
                    <span className="text-xl sm:text-2xl font-extrabold text-[#0f3854]">
                      {totalBilledHT.toLocaleString('fr-FR', { minimumFractionDigits: 2 })} €
                    </span>
                    <span className="text-[10px] text-slate-400 font-semibold ml-1">HT</span>
                  </div>
                  <span className="text-[10px] text-emerald-700 font-semibold mt-1 block">
                    {stakeAmount > 0
                      ? `${((totalBilledHT / stakeAmount) * 100).toFixed(1)}% de l'enjeu • Voir les factures ↓`
                      : 'Historique des factures ↓'}
                  </span>
                </div>

                {/* En cours non facturé */}
                <div className="bg-white p-4 rounded-2xl border border-slate-200/90 shadow-2xs flex flex-col justify-between">
                  <div className="flex items-center justify-between text-xs text-slate-500 mb-1">
                    <span className="font-semibold text-slate-600">En cours non facturé</span>
                    <span className="text-[11px] text-slate-400">{unbilledHours.toFixed(1).replace('.', ',')} h</span>
                  </div>
                  <div>
                    <span className="text-xl sm:text-2xl font-extrabold text-slate-900">
                      {totalUnbilledHT.toLocaleString('fr-FR', { minimumFractionDigits: 2 })} €
                    </span>
                    <span className="text-[10px] text-slate-400 font-semibold ml-1">HT</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => onPrepareBilling(mission.id)}
                    className="text-[11px] text-[#0f3854] hover:underline font-bold text-left mt-1 block"
                  >
                    Générer la facture →
                  </button>
                </div>
              </div>

              {/* BANDEAU VISIBLE EN HAUT DU DOSSIER SI UN BROUILLON DE FACTURE EST EN COURS */}
              {draftInvoices.length > 0 && (
                <div className="bg-amber-50/95 border-2 border-amber-300 rounded-2xl p-4 space-y-2.5 text-xs">
                  <div className="flex items-start gap-2">
                    <Receipt className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                    <div>
                      <span className="font-extrabold text-amber-950 uppercase tracking-wide">
                        Facture en préparation (brouillon) sur {mission.code}
                      </span>
                      <p className="text-[11px] text-amber-900 mt-0.5">
                        Ce brouillon n&apos;est pas encore validé en comptabilité. Vous pouvez télécharger le Word, corriger l&apos;adresse ou les lignes, puis cliquer sur <strong>Valider &amp; Émettre</strong>.
                      </p>
                    </div>
                  </div>
                  <div className="space-y-2">
                    {draftInvoices.map((draftInv: any) => (
                      <div
                        key={draftInv.id}
                        className="bg-white rounded-xl border border-amber-200 p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
                      >
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono font-extrabold text-[#0f3854]">
                              N° {draftInv.invoice_number}
                            </span>
                            <span className="font-bold text-slate-900">
                              {Number(draftInv.net_payable ?? draftInv.total_ttc ?? 0).toFixed(2).replace('.', ',')} € TTC
                            </span>
                            <span className="text-[11px] text-slate-500">
                              ({Number(draftInv.total_ht || 0).toFixed(2).replace('.', ',')} € HT)
                            </span>
                          </div>
                          {draftInv.client_address && (
                            <p className="text-[11px] text-slate-500 truncate mt-0.5">
                              Destinataire : {draftInv.client_name} — {String(draftInv.client_address).replace(/\n+/g, ', ')}
                            </p>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleDownloadInvoiceDocx(draftInv)}
                            className="inline-flex items-center space-x-1 px-2.5 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-lg text-[11px] font-semibold cursor-pointer"
                          >
                            <Download className="w-3.5 h-3.5" />
                            <span>Word (.docx)</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingInvoice(draftInv)}
                            className="inline-flex items-center space-x-1 px-2.5 py-1.5 bg-sky-50 hover:bg-sky-100 text-[#0f3854] border border-sky-200 rounded-lg text-[11px] font-semibold cursor-pointer"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                            <span>Modifier</span>
                          </button>
                          <button
                            type="button"
                            disabled={invoiceActionBusyId === draftInv.id}
                            onClick={() => handleEmitDraftInvoice(draftInv)}
                            className="inline-flex items-center space-x-1 px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-[11px] font-bold cursor-pointer disabled:opacity-50"
                          >
                            <Check className="w-3.5 h-3.5" />
                            <span>Valider &amp; Émettre</span>
                          </button>
                          {confirmCancelInvoiceId === draftInv.id ? (
                            <span className="inline-flex items-center gap-1 bg-rose-50 border border-rose-200 rounded-lg px-2 py-1">
                              <button
                                type="button"
                                disabled={invoiceActionBusyId === draftInv.id}
                                onClick={() => handleCancelDraftInvoice(draftInv)}
                                className="px-2 py-0.5 bg-rose-600 hover:bg-rose-700 text-white rounded text-[10px] font-bold cursor-pointer"
                              >
                                Confirmer
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmCancelInvoiceId(null)}
                                className="px-1.5 py-0.5 bg-white text-slate-600 rounded text-[10px] font-semibold cursor-pointer"
                              >
                                Non
                              </button>
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmCancelInvoiceId(draftInv.id)}
                              className="inline-flex items-center space-x-1 px-2.5 py-1.5 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 rounded-lg text-[11px] font-semibold cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span>Annuler brouillon</span>
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Formulaire actualisation de l'enjeu (pliable) */}
              {showUpdateStake && (
                <form
                  onSubmit={handleUpdateStake}
                  className="p-4 bg-white rounded-2xl border border-slate-200 shadow-2xs space-y-3 text-xs"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-slate-900">Actualiser l'enjeu estimé du dossier</span>
                    <button type="button" onClick={() => setShowUpdateStake(false)} className="text-slate-400 hover:text-slate-600 text-xs">×</button>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-slate-600 mb-1 font-medium">Nouvel enjeu (€ HT) *</label>
                      <input
                        type="text"
                        value={newStakeAmount}
                        onChange={(e) => setNewStakeAmount(e.target.value)}
                        placeholder="ex: 450000"
                        required
                        className="w-full rounded-lg border-slate-300 p-2 border bg-slate-50 font-bold"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-600 mb-1 font-medium">Motif ou étape</label>
                      <input
                        type="text"
                        value={newStakeNote}
                        onChange={(e) => setNewStakeNote(e.target.value)}
                        placeholder="ex: Réception devis Alstom"
                        className="w-full rounded-lg border-slate-300 p-2 border bg-slate-50"
                      />
                    </div>
                  </div>
                  <div className="flex justify-end space-x-2">
                    <button
                      type="button"
                      onClick={() => setShowUpdateStake(false)}
                      className="px-3 py-1.5 border border-slate-300 rounded-lg text-slate-600"
                    >
                      Annuler
                    </button>
                    <button type="submit" className="px-4 py-1.5 bg-[#0f3854] text-white rounded-lg font-semibold">
                      Enregistrer
                    </button>
                  </div>
                </form>
              )}

              {/* PENSE-BÊTE INTELLIGENT & ÉCHÉANCIER DU DOSSIER */}
              <SmartMemoDeadlinesCard
                mission={mission}
                onDataChanged={async () => {
                  await loadData();
                  onDataChanged?.();
                }}
              />

              {/* FICHE DE GARDE COMPLÈTE — SYNTHESIS TABLE (Fidèle à Expertise File Register_2026) */}
              <div className="bg-white rounded-2xl border border-slate-200/90 shadow-2xs p-5 space-y-4">
                <div className="flex items-center justify-between pb-3 border-b border-slate-100">
                  <div className="flex items-center space-x-2">
                    <Building2 className="w-4 h-4 text-[#0f3854]" />
                    <h2 className="text-sm font-bold text-slate-900 uppercase tracking-wide">
                      Synthesis Table — Références, Garantie, Parties & Confrères
                    </h2>
                  </div>
                  <button
                    type="button"
                    onClick={togglePartiesEditor}
                    className="px-3 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-xs font-bold text-[#0f3854] transition-colors cursor-pointer"
                  >
                    {editingParties ? 'Fermer l’édition' : '✎ Modifier la fiche de garde'}
                  </button>
                </div>

                {editingParties ? (
                  <form onSubmit={handleSavePartiesAndRefs} className="space-y-4 text-xs bg-slate-50/60 p-4 rounded-xl border border-slate-200">
                    {/* Ligne 1 : Référence Interne, Référence Compagnie, Réception, Date sinistre */}
                    <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                      <div>
                        <label className="block font-bold text-slate-700 mb-1">Réf. Interne (Code VP) *</label>
                        <input
                          type="text"
                          value={missionCodeEdit}
                          onChange={(e) => setMissionCodeEdit(e.target.value)}
                          required
                          className="w-full rounded-lg border-slate-300 p-2 border bg-white font-mono font-bold text-[#0f3854]"
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-slate-700 mb-1">Réf. Compagnie (V/Réf.)</label>
                        <input
                          type="text"
                          value={clientRef}
                          onChange={(e) => setClientRef(e.target.value)}
                          placeholder="ex: 11161461"
                          className="w-full rounded-lg border-slate-300 p-2 border bg-white font-mono"
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-slate-700 mb-1">Réception mission</label>
                        <input
                          type="date"
                          value={receptionDateEdit}
                          onChange={(e) => setReceptionDateEdit(e.target.value)}
                          className="w-full rounded-lg border-slate-300 p-2 border bg-white"
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-slate-700 mb-1">Date du sinistre</label>
                        <input
                          type="date"
                          value={incidentDateEdit}
                          onChange={(e) => setIncidentDateEdit(e.target.value)}
                          className="w-full rounded-lg border-slate-300 p-2 border bg-white"
                        />
                      </div>
                    </div>

                    {/* Ligne 1 bis : Garanties (multi-sélection) + Suivi du dossier (Moi / Collaborateur) */}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t border-slate-200">
                      <div>
                        <label className="block font-bold text-amber-900 mb-1">
                          Garantie(s) / Nature * <span className="font-normal text-slate-500">(multi-choix possible)</span>
                        </label>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {GUARANTEE_TYPE_OPTIONS.map((g) => {
                            const active = selectedGuaranteesEdit.includes(g);
                            return (
                              <button
                                key={g}
                                type="button"
                                onClick={() => {
                                  setSelectedGuaranteesEdit((prev) => {
                                    if (prev.includes(g)) {
                                      return prev.length === 1 ? prev : prev.filter((item) => item !== g);
                                    }
                                    const next = [...prev, g];
                                    return GUARANTEE_TYPE_OPTIONS.filter((opt) => next.includes(opt));
                                  });
                                }}
                                className={`inline-flex items-center space-x-1 px-2.5 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                                  active
                                    ? 'bg-[#0f3854] text-white shadow-2xs'
                                    : 'bg-white text-slate-600 border border-slate-300 hover:bg-slate-100'
                                }`}
                              >
                                {active && <Check className="w-3 h-3" />}
                                <span>{g}</span>
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <div>
                        <label className="block font-bold text-slate-700 mb-1">Dossier suivi par</label>
                        <div className="flex flex-wrap items-center gap-2">
                          <div className="inline-flex rounded-lg border border-slate-300 bg-white p-0.5">
                            <button
                              type="button"
                              onClick={() => setAssignedModeEdit('Valentine')}
                              className={`px-3 py-1 rounded-md text-xs font-bold transition-colors cursor-pointer ${
                                assignedModeEdit === 'Valentine'
                                  ? 'bg-[#0f3854] text-white'
                                  : 'text-slate-600 hover:bg-slate-100'
                              }`}
                            >
                              Moi (Valentine)
                            </button>
                            <button
                              type="button"
                              onClick={() => setAssignedModeEdit('Collaborateur')}
                              className={`px-3 py-1 rounded-md text-xs font-bold transition-colors cursor-pointer ${
                                assignedModeEdit === 'Collaborateur'
                                  ? 'bg-indigo-700 text-white'
                                  : 'text-slate-600 hover:bg-slate-100'
                              }`}
                            >
                              Mon collaborateur
                            </button>
                          </div>
                          {assignedModeEdit === 'Collaborateur' && (
                            <input
                              type="text"
                              value={collabNameEdit}
                              onChange={(e) => setCollabNameEdit(e.target.value)}
                              placeholder="Nom du collaborateur (opt.)"
                              className="flex-1 min-w-[160px] rounded-lg border-indigo-300 p-1.5 border bg-white text-xs font-medium"
                            />
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Ligne 2 : Tribunal, Expert Judiciaire, Mode Judiciaire & Co-signataire */}
                    <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 pt-2 border-t border-slate-200 items-end">
                      <div>
                        <label className="block font-medium text-slate-700 mb-1">Tribunal (si judiciaire / référé)</label>
                        <input
                          type="text"
                          value={courtReferenceEdit}
                          onChange={(e) => setCourtReferenceEdit(e.target.value)}
                          placeholder="ex: TJ de Nanterre (RG 26/01420) ou -"
                          className="w-full rounded-lg border-slate-300 p-2 border bg-white"
                        />
                      </div>
                      <div>
                        <label className="block font-medium text-slate-700 mb-1">Expert Judiciaire désigné</label>
                        <input
                          type="text"
                          value={judicialExpertEdit}
                          onChange={(e) => setJudicialExpertEdit(e.target.value)}
                          placeholder="ex: M. Jean-Paul Moreau ou -"
                          className="w-full rounded-lg border-slate-300 p-2 border bg-white"
                        />
                      </div>
                      <div>
                        <label className="block font-medium text-slate-700 mb-1">Co-signataire éventuel</label>
                        <input
                          type="text"
                          value={coSignerEdit}
                          onChange={(e) => setCoSignerEdit(e.target.value)}
                          placeholder="ex: Alexandre Popineau (facultatif)"
                          className="w-full rounded-lg border-slate-300 p-2 border bg-white"
                        />
                      </div>
                      <label className="flex items-center space-x-2 p-2 rounded-lg border border-purple-200 bg-purple-50/70 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={isJudicialEdit}
                          onChange={(e) => setIsJudicialEdit(e.target.checked)}
                          className="rounded text-purple-700"
                        />
                        <span className="font-bold text-purple-950 text-xs">⚖️ Dossier en Judiciaire (NAP, Pré-rapport, Dires)</span>
                      </label>
                    </div>

                    {/* Ligne 3 : Donneur d'ordre, Interlocuteur, Compagnie, Courtier */}
                    <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 pt-2 border-t border-slate-200">
                      <div className="relative">
                        <label className="block font-bold text-[#0f3854] mb-1">Donneur d'ordre (Facturé) *</label>
                        <input
                          type="text"
                          value={clientName}
                          onFocus={() => setShowEditClientSuggestions(true)}
                          onBlur={() => setTimeout(() => setShowEditClientSuggestions(false), 160)}
                          onChange={(e) => {
                            const val = e.target.value;
                            setClientName(val);
                            setShowEditClientSuggestions(true);
                            const exact = mergedClients.find((c) => c.name.toLowerCase() === val.trim().toLowerCase());
                            if (exact?.billing_address && !billingAddress.trim()) {
                              setBillingAddress(exact.billing_address);
                            }
                          }}
                          required
                          autoComplete="off"
                          placeholder="ex: AXA XL"
                          className="w-full rounded-lg border-slate-300 p-2 border bg-white font-bold"
                        />
                        {showEditClientSuggestions && mergedClients.length > 0 && (
                          <div className="absolute left-0 right-0 top-full mt-1 bg-white border border-slate-200 rounded-xl shadow-lg z-30 max-h-48 overflow-y-auto divide-y divide-slate-100">
                            {mergedClients
                              .filter(
                                (c) =>
                                  !clientName.trim() ||
                                  c.name.toLowerCase().includes(clientName.trim().toLowerCase()) ||
                                  (c.billing_address || '').toLowerCase().includes(clientName.trim().toLowerCase())
                              )
                              .slice(0, 8)
                              .map((entry) => (
                                <button
                                  key={entry.id || entry.name}
                                  type="button"
                                  onMouseDown={(e) => {
                                    e.preventDefault();
                                    setClientName(entry.name);
                                    if (entry.billing_address) setBillingAddress(entry.billing_address);
                                    if (!clientContact.trim() && entry.default_contact) setClientContact(entry.default_contact);
                                    if (!insurerCompany.trim() && entry.insurer_company) setInsurerCompany(entry.insurer_company);
                                    setShowEditClientSuggestions(false);
                                  }}
                                  className="w-full text-left px-2.5 py-1.5 hover:bg-sky-50 cursor-pointer"
                                >
                                  <span className="font-bold text-slate-900 block">{entry.name}</span>
                                  {entry.billing_address && (
                                    <span className="text-[10px] text-slate-500 block truncate">
                                      {entry.billing_address}
                                    </span>
                                  )}
                                </button>
                              ))}
                          </div>
                        )}
                      </div>
                      <div>
                        <label className="block font-medium text-slate-700 mb-1">Interlocuteur Donneur d'ordre</label>
                        <input
                          type="text"
                          value={clientContact}
                          onChange={(e) => setClientContact(e.target.value)}
                          placeholder="ex: Yannick DELAUNAY"
                          className="w-full rounded-lg border-slate-300 p-2 border bg-white"
                        />
                      </div>
                      <div>
                        <label className="block font-medium text-slate-700 mb-1">Compagnie (si distincte)</label>
                        <input
                          type="text"
                          value={insurerCompany}
                          onChange={(e) => setInsurerCompany(e.target.value)}
                          placeholder="ex: AXA France IARD / Lloyd's"
                          className="w-full rounded-lg border-slate-300 p-2 border bg-white"
                        />
                      </div>
                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <label className="font-medium text-slate-700">Courtier</label>
                          <button
                            type="button"
                            onClick={() => setBrokerName('N/A')}
                            className="text-[10px] font-bold text-slate-500 hover:text-[#0f3854]"
                          >
                            N/A
                          </button>
                        </div>
                        <input
                          type="text"
                          value={brokerName}
                          onChange={(e) => setBrokerName(e.target.value)}
                          placeholder="ex: Marsh / Willis ou N/A"
                          className="w-full rounded-lg border-slate-300 p-2 border bg-white"
                        />
                      </div>
                    </div>

                    {/* Ligne 4 : Assuré, Interlocuteur Assuré, Avocat, Adresse facturation */}
                    <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 pt-2 border-t border-slate-200">
                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <label className="font-bold text-slate-700">Assuré *</label>
                          <div className="space-x-1">
                            <button
                              type="button"
                              onClick={() => setInsuredParty(clientName)}
                              className="text-[10px] font-bold text-[#0f3854] hover:underline"
                            >
                              = Client
                            </button>
                            <button
                              type="button"
                              onClick={() => setInsuredParty('N/A')}
                              className="text-[10px] font-bold text-slate-400 hover:text-slate-700"
                            >
                              N/A
                            </button>
                          </div>
                        </div>
                        <input
                          type="text"
                          value={insuredParty}
                          onChange={(e) => setInsuredParty(e.target.value)}
                          required
                          placeholder="ex: ALSTOM"
                          className="w-full rounded-lg border-slate-300 p-2 border bg-white font-bold"
                        />
                      </div>
                      <div>
                        <label className="block font-medium text-slate-700 mb-1">Interlocuteur Assuré</label>
                        <input
                          type="text"
                          value={insuredContact}
                          onChange={(e) => setInsuredContact(e.target.value)}
                          placeholder="ex: GARNIER / I DELTOMBE MOREIRA"
                          className="w-full rounded-lg border-slate-300 p-2 border bg-white"
                        />
                      </div>
                      <div>
                        <label className="block font-medium text-slate-700 mb-1">Avocat (Client / Assuré)</label>
                        <input
                          type="text"
                          value={clientLawyer}
                          onChange={(e) => setClientLawyer(e.target.value)}
                          placeholder="ex: Me Durand"
                          className="w-full rounded-lg border-slate-300 p-2 border bg-white"
                        />
                      </div>
                      <div>
                        <label className="block font-medium text-slate-700 mb-1">
                          Adresse facturation Client <span className="text-[10px] text-slate-400 font-normal">(1 ligne par élément)</span>
                        </label>
                        <textarea
                          rows={3}
                          value={billingAddress}
                          onChange={(e) => setBillingAddress(e.target.value)}
                          placeholder={"25 Quai Lamandé\n76600 LE HAVRE"}
                          className="w-full rounded-lg border-slate-300 p-2 border bg-white leading-snug"
                        />
                      </div>
                    </div>

                    {/* Ligne 5 : Sujet, Briève description & Analyse préliminaire */}
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-slate-200">
                      <div>
                        <label className="block font-bold text-slate-700 mb-1">Sujet (Intitulé du dossier) *</label>
                        <input
                          type="text"
                          value={missionTitleEdit}
                          onChange={(e) => setMissionTitleEdit(e.target.value)}
                          required
                          className="w-full rounded-lg border-slate-300 p-2 border bg-white font-semibold"
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-slate-700 mb-1">Briève description du sinistre</label>
                        <textarea
                          rows={2}
                          value={descriptionEdit}
                          onChange={(e) => setDescriptionEdit(e.target.value)}
                          placeholder="Dommages constatés, contexte technique..."
                          className="w-full rounded-lg border-slate-300 p-2 border bg-white"
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-amber-900 mb-1">Analyse préliminaire / Commentaires</label>
                        <textarea
                          rows={2}
                          value={preliminaryAnalysisEdit}
                          onChange={(e) => setPreliminaryAnalysisEdit(e.target.value)}
                          placeholder="Vérifications de garanties, réserves, points de vigilance..."
                          className="w-full rounded-lg border-amber-300 p-2 border bg-amber-50/40"
                        />
                      </div>
                    </div>

                    {/* Ligne 6 : Tiers / Compagnie tiers / Expert tiers / Avocat tiers */}
                    <div className="pt-3 border-t border-slate-200 space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="font-bold text-slate-800">
                          Tiers, Compagnie tiers, Expert tiers & Avocat tiers ({adverseParties.length})
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setAdverseParties([
                              ...adverseParties,
                              {
                                id: `adv-${Date.now()}-${adverseParties.length + 1}`,
                                party_name: '',
                                insurer_name: '',
                                expert_firm: '',
                                expert_name: '',
                                lawyer_name: '',
                              },
                            ])
                          }
                          className="px-2.5 py-1 bg-white border border-slate-300 rounded-lg text-[11px] font-semibold text-[#0f3854] hover:bg-slate-50"
                        >
                          + Ajouter un Tiers
                        </button>
                      </div>

                      {adverseParties.map((ap, idx) => (
                        <div key={idx} className="grid grid-cols-1 sm:grid-cols-5 gap-2 bg-white p-2.5 rounded-lg border border-slate-200">
                          <input
                            type="text"
                            placeholder="Tiers (ex: SGP, VINCI)"
                            value={ap.party_name || ''}
                            onChange={(e) => {
                              const next = [...adverseParties];
                              next[idx] = { ...next[idx], party_name: e.target.value };
                              setAdverseParties(next);
                            }}
                            className="rounded border-slate-300 p-1.5 border text-xs font-bold"
                          />
                          <input
                            type="text"
                            placeholder="Compagnie tiers (ex: TRC, Allianz)"
                            value={ap.insurer_name || ''}
                            onChange={(e) => {
                              const next = [...adverseParties];
                              next[idx] = { ...next[idx], insurer_name: e.target.value };
                              setAdverseParties(next);
                            }}
                            className="rounded border-slate-300 p-1.5 border text-xs"
                          />
                          <input
                            type="text"
                            placeholder="Expert tiers (ex: Stefan LAWRUK)"
                            value={ap.expert_name || ''}
                            onChange={(e) => {
                              const next = [...adverseParties];
                              next[idx] = { ...next[idx], expert_name: e.target.value };
                              setAdverseParties(next);
                            }}
                            className="rounded border-slate-300 p-1.5 border text-xs font-semibold text-[#0f3854]"
                          />
                          <input
                            type="text"
                            placeholder="Cabinet expert (ex: SARETEC)"
                            value={ap.expert_firm || ''}
                            onChange={(e) => {
                              const next = [...adverseParties];
                              next[idx] = { ...next[idx], expert_firm: e.target.value };
                              setAdverseParties(next);
                            }}
                            className="rounded border-slate-300 p-1.5 border text-xs"
                          />
                          <div className="flex items-center space-x-1">
                            <input
                              type="text"
                              placeholder="Avocat tiers"
                              value={ap.lawyer_name || ''}
                              onChange={(e) => {
                                const next = [...adverseParties];
                                next[idx] = { ...next[idx], lawyer_name: e.target.value };
                                setAdverseParties(next);
                              }}
                              className="flex-1 rounded border-slate-300 p-1.5 border text-xs"
                            />
                            <button
                              type="button"
                              onClick={() => setAdverseParties(adverseParties.filter((_, i) => i !== idx))}
                              className="p-1 text-slate-400 hover:text-rose-600"
                              title="Supprimer ce tiers"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>

                    <div className="flex justify-end space-x-2 pt-2">
                      <button
                        type="button"
                        onClick={() => setEditingParties(false)}
                        className="px-3 py-1.5 border border-slate-300 rounded-lg text-slate-600 bg-white"
                      >
                        Annuler
                      </button>
                      <button
                        type="submit"
                        disabled={savingParties}
                        className="px-4 py-1.5 bg-[#0f3854] text-white rounded-lg font-semibold disabled:opacity-60 cursor-pointer"
                      >
                        {savingParties ? 'Enregistrement...' : 'Enregistrer la Synthesis Table'}
                      </button>
                    </div>
                  </form>
                ) : (
                  <div className="space-y-4 text-xs">
                    {/* Bandeau supérieur : Référence Interne | Compagnie | Garantie | Réception | Date sinistre | Tribunal | Expert */}
                    <div className="grid grid-cols-2 sm:grid-cols-7 gap-2 bg-slate-50/90 p-3 rounded-xl border border-slate-200/90">
                      <div>
                        <span className="text-[10px] font-bold uppercase text-slate-400 block">Réf. Interne</span>
                        <span className="font-mono font-extrabold text-[#0f3854] text-xs">{mission.code}</span>
                      </div>
                      <div>
                        <span className="text-[10px] font-bold uppercase text-slate-400 block">Réf. Compagnie</span>
                        <span className="font-mono font-bold text-slate-800">{mission.case_reference || '—'}</span>
                      </div>
                      <div>
                        <span className="text-[10px] font-bold uppercase text-amber-700 block">Garantie(s)</span>
                        <div className="flex flex-wrap gap-1 mt-0.5">
                          {parseGuaranteeTypes(mission.guarantee_type).map((g) => (
                            <span
                              key={g}
                              className="inline-block px-2 py-0.5 rounded bg-amber-100 text-amber-950 font-extrabold text-[11px] border border-amber-300"
                            >
                              {g}
                            </span>
                          ))}
                        </div>
                      </div>
                      <div>
                        <span className="text-[10px] font-bold uppercase text-slate-400 block">Réception mission</span>
                        <span className="font-bold text-slate-900 bg-amber-50 px-1.5 py-0.5 rounded border border-amber-200/80 inline-block">
                          {(mission.reception_date || '').split('-').reverse().join('/') || '—'}
                        </span>
                      </div>
                      <div>
                        <span className="text-[10px] font-bold uppercase text-slate-400 block">Date du sinistre</span>
                        <span className="font-semibold text-slate-800">
                          {(mission.incident_date || '').split('-').reverse().join('/') || '—'}
                        </span>
                      </div>
                      <div>
                        <span className="text-[10px] font-bold uppercase text-slate-400 block">Tribunal</span>
                        <span className="font-medium text-slate-700 truncate block" title={mission.court_reference || '-'}>
                          {mission.court_reference || '-'}
                        </span>
                      </div>
                      <div>
                        <span className="text-[10px] font-bold uppercase text-slate-400 block">Expert Judiciaire</span>
                        <span className="font-medium text-slate-700 truncate block" title={mission.judicial_expert || '-'}>
                          {mission.judicial_expert || '-'}
                        </span>
                      </div>
                    </div>

                    {/* Grille 3 colonnes : Donneur d'ordre / Assuré & Courtier / Tiers & Confrères */}
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                      {/* Donneur d'ordre & Compagnie */}
                      <div className="p-3.5 rounded-xl bg-slate-50/70 border border-slate-200/80 space-y-1.5">
                        <span className="text-[10px] font-bold uppercase tracking-wider text-[#0f3854]">
                          Donneur d'ordre & Compagnie
                        </span>
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="text-slate-500">Donneur d'ordre :</span>
                          <strong className="text-sm font-bold text-slate-900 text-right">{mission.insurance_client}</strong>
                        </div>
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="text-slate-500">Interlocuteur :</span>
                          <span className="font-semibold text-[#0f3854] text-right">{mission.client_contact || mission.insurer_contact || '—'}</span>
                        </div>
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="text-slate-500">Compagnie :</span>
                          <span className="font-medium text-slate-800 text-right">{mission.insurer_company || '—'}</span>
                        </div>
                        <div className="flex items-baseline justify-between gap-2 pt-1 border-t border-slate-200/60">
                          <span className="text-slate-500">Courtier :</span>
                          <span className="font-medium text-slate-700 text-right">
                            {mission.broker_name || '—'}
                            {mission.broker_reference ? ` (${mission.broker_reference})` : ''}
                          </span>
                        </div>
                        <div className="pt-1.5 border-t border-slate-200/60 space-y-0.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-slate-500">Adresse facturation :</span>
                            <button
                              type="button"
                              onClick={openPartiesEditor}
                              className="text-[10px] font-bold text-[#0f3854] hover:underline cursor-pointer"
                            >
                              ✎ Modifier
                            </button>
                          </div>
                          {mission.billing_address ? (
                            <p className="text-[11px] text-slate-800 whitespace-pre-line font-medium leading-snug bg-white/80 rounded-lg px-2 py-1.5 border border-slate-200/70">
                              {mission.billing_address}
                            </p>
                          ) : (
                            <p className="text-[11px] text-amber-700 italic">
                              Non renseignée (cliquez sur Modifier pour la définir)
                            </p>
                          )}
                        </div>
                      </div>

                      {/* Assuré & Avocat */}
                      <div className="p-3.5 rounded-xl bg-slate-50/70 border border-slate-200/80 space-y-1.5">
                        <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                          Assuré & Conseil
                        </span>
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="text-slate-500">Assuré :</span>
                          <strong className="text-sm font-bold text-slate-900 text-right">{mission.insured_party || '—'}</strong>
                        </div>
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="text-slate-500">Interlocuteur :</span>
                          <span className="font-semibold text-[#0f3854] text-right">{mission.insured_contact || '—'}</span>
                        </div>
                        {mission.insured_reference && (
                          <div className="flex items-baseline justify-between gap-2">
                            <span className="text-slate-500">Réf. Assuré :</span>
                            <span className="font-mono text-slate-700">{mission.insured_reference}</span>
                          </div>
                        )}
                        <div className="flex items-baseline justify-between gap-2 pt-1 border-t border-slate-200/60">
                          <span className="text-slate-500">Avocat :</span>
                          <span className="font-medium text-slate-700 text-right">{mission.client_lawyer || '—'}</span>
                        </div>
                      </div>

                      {/* Tiers, Compagnie tiers, Expert tiers, Avocat tiers */}
                      {(() => {
                        const displayAdverse: AdverseParty[] = Array.isArray(mission.adverse_parties)
                          ? mission.adverse_parties
                          : adverseParties;
                        return (
                      <div className="p-3.5 rounded-xl bg-slate-50/70 border border-slate-200/80 space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                            Tiers & Confrères ({displayAdverse.length})
                          </span>
                          <button
                            type="button"
                            onClick={openPartiesEditor}
                            className="text-[11px] font-semibold text-[#0f3854] hover:underline cursor-pointer"
                          >
                            + Gérer les tiers
                          </button>
                        </div>
                        {displayAdverse.length === 0 ? (
                          <p className="text-slate-400 italic">Aucun tiers renseigné.</p>
                        ) : (
                          <div className="space-y-2 divide-y divide-slate-200/60">
                            {displayAdverse.map((ap, i) => (
                              <div key={i} className={i > 0 ? 'pt-1.5 space-y-0.5' : 'space-y-0.5'}>
                                <div className="flex items-center justify-between">
                                  <span className="font-bold text-slate-900">Tiers {i + 1} : {ap.party_name}</span>
                                  {ap.insurer_name && (
                                    <span className="px-1.5 py-0.2 rounded bg-sky-50 text-[#0f3854] border border-sky-200 font-bold text-[10px]">
                                      Cie : {ap.insurer_name}
                                    </span>
                                  )}
                                </div>
                                {(ap.expert_name || ap.expert_firm) && (
                                  <p className="text-[#0f3854] font-medium text-[11px]">
                                    Expert tiers : {ap.expert_name || '—'} {ap.expert_firm ? `(${ap.expert_firm})` : ''}
                                  </p>
                                )}
                                {ap.lawyer_name && (
                                  <p className="text-slate-500 text-[11px]">Avocat tiers : {ap.lawyer_name}</p>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                        );
                      })()}
                    </div>

                    {/* Briève description & Analyse préliminaire */}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
                      <div className="p-3 rounded-xl bg-slate-50/70 border border-slate-200/80">
                        <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block mb-1">
                          Briève description du sinistre
                        </span>
                        <p className="text-slate-800 whitespace-pre-line font-medium">
                          {mission.summary || mission.description || 'Aucune description renseignée.'}
                        </p>
                      </div>
                      <div className="p-3 rounded-xl bg-amber-50/50 border border-amber-200/80">
                        <span className="text-[10px] font-bold uppercase tracking-wider text-amber-800 block mb-1">
                          Analyse préliminaire / Notes de cadrage
                        </span>
                        <p className="text-slate-800 whitespace-pre-line">
                          {mission.preliminary_analysis || 'Aucune note d’analyse préliminaire.'}
                        </p>
                      </div>
                    </div>
                  </div>
                )}

                {/* TABLEAU DE BORD : OPÉRATIONS D'EXPERTISE | RAPPORTS | QUANTUM | FACTURES + PV DOMMAGES */}
                <div className="pt-4 border-t border-slate-200 space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div>
                      <h3 className="text-xs font-extrabold uppercase tracking-wider text-[#0f3854]">
                        Suivi chronologique : Opérations d'expertise · Rapports · Quantum · Factures
                      </h3>
                      <p className="text-[11px] text-slate-500">
                        Exactement comme dans votre tableau Excel (Synthesis Table) : suivez vos réunions, dates de rapports, quantum et factures associées.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={toggleOperationsEditor}
                      className="px-3 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-xs font-bold text-[#0f3854] self-start sm:self-auto cursor-pointer"
                    >
                      {editingOperations ? 'Fermer' : '✎ Mettre à jour le tableau / PV Dommages'}
                    </button>
                  </div>

                  {editingOperations ? (
                    <form onSubmit={handleSaveOperationsTable} className="space-y-3 bg-slate-50 p-3.5 rounded-xl border border-slate-200 text-xs">
                      <div className="overflow-x-auto">
                        <table className="w-full text-xs border-collapse bg-white rounded-lg overflow-hidden border border-slate-200">
                          <thead>
                            <tr className="bg-slate-100 text-slate-700 border-b border-slate-200">
                              <th className="py-2 px-2 text-center w-20">Étape</th>
                              <th className="py-2 px-2 text-left">Date Opération d'expertise</th>
                              <th className="py-2 px-2 text-left">Date Rapport émis</th>
                              <th className="py-2 px-2 text-right">Quantum (€)</th>
                              <th className="py-2 px-2 text-left">N° Facture</th>
                              <th className="py-2 px-2 text-right">Montant Facture (€)</th>
                              <th className="py-2 px-2 text-left">Date Facture</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {expertiseOperationsEdit.map((row, idx) => (
                              <tr key={row.id || row.label || idx}>
                                <td className="p-1.5 text-center font-bold text-slate-800 bg-slate-50">{row.label}</td>
                                <td className="p-1.5">
                                  <input
                                    type="text"
                                    placeholder="JJ/MM/AAAA"
                                    value={row.expertise_date || ''}
                                    onChange={(e) => {
                                      const next = [...expertiseOperationsEdit];
                                      next[idx] = { ...next[idx], expertise_date: e.target.value };
                                      setExpertiseOperationsEdit(next);
                                    }}
                                    className="w-full border border-slate-200 rounded px-2 py-1 bg-amber-50/40 font-medium"
                                  />
                                </td>
                                <td className="p-1.5">
                                  <input
                                    type="text"
                                    placeholder="JJ/MM/AAAA"
                                    value={row.report_date || ''}
                                    onChange={(e) => {
                                      const next = [...expertiseOperationsEdit];
                                      next[idx] = { ...next[idx], report_date: e.target.value };
                                      setExpertiseOperationsEdit(next);
                                    }}
                                    className="w-full border border-slate-200 rounded px-2 py-1 bg-amber-50/40 font-medium"
                                  />
                                </td>
                                <td className="p-1.5">
                                  <input
                                    type="text"
                                    placeholder="ex: 838222.02"
                                    value={row.quantum !== undefined && row.quantum !== null ? String(row.quantum) : ''}
                                    onChange={(e) => {
                                      const val = e.target.value;
                                      const next = [...expertiseOperationsEdit];
                                      next[idx] = {
                                        ...next[idx],
                                        quantum: val.trim() === '' ? null : parseFloat(val.replace(',', '.')) || 0,
                                      };
                                      setExpertiseOperationsEdit(next);
                                    }}
                                    className="w-full border border-slate-200 rounded px-2 py-1 text-right font-mono"
                                  />
                                </td>
                                <td className="p-1.5">
                                  <input
                                    type="text"
                                    placeholder="ex: 2026-071"
                                    value={row.invoice_number || ''}
                                    onChange={(e) => {
                                      const next = [...expertiseOperationsEdit];
                                      next[idx] = { ...next[idx], invoice_number: e.target.value };
                                      setExpertiseOperationsEdit(next);
                                    }}
                                    className="w-full border border-slate-200 rounded px-2 py-1 font-mono font-bold text-[#0f3854]"
                                  />
                                </td>
                                <td className="p-1.5">
                                  <input
                                    type="text"
                                    placeholder="ex: 5105.16"
                                    value={row.invoice_amount_ht !== undefined && row.invoice_amount_ht !== null ? String(row.invoice_amount_ht) : ''}
                                    onChange={(e) => {
                                      const val = e.target.value;
                                      const next = [...expertiseOperationsEdit];
                                      next[idx] = {
                                        ...next[idx],
                                        invoice_amount_ht: val.trim() === '' ? null : parseFloat(val.replace(',', '.')) || 0,
                                      };
                                      setExpertiseOperationsEdit(next);
                                    }}
                                    className="w-full border border-slate-200 rounded px-2 py-1 text-right font-semibold"
                                  />
                                </td>
                                <td className="p-1.5">
                                  <input
                                    type="text"
                                    placeholder="JJ/MM/AAAA"
                                    value={row.invoice_date || ''}
                                    onChange={(e) => {
                                      const next = [...expertiseOperationsEdit];
                                      next[idx] = { ...next[idx], invoice_date: e.target.value };
                                      setExpertiseOperationsEdit(next);
                                    }}
                                    className="w-full border border-slate-200 rounded px-2 py-1"
                                  />
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>

                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2">
                        <div className="flex items-center space-x-2">
                          <label className="font-bold text-slate-800">PV Dommages (Date ou statut) :</label>
                          <input
                            type="text"
                            placeholder="ex: 15/11/2026 ou XX/XX/2026"
                            value={pvDommagesDateEdit}
                            onChange={(e) => setPvDommagesDateEdit(e.target.value)}
                            className="border border-amber-300 bg-amber-50 rounded-lg px-2.5 py-1 font-bold text-slate-900"
                          />
                        </div>
                        <div className="flex items-center space-x-2">
                          <button
                            type="button"
                            onClick={() => setEditingOperations(false)}
                            className="px-3 py-1.5 border border-slate-300 rounded-lg bg-white text-slate-600"
                          >
                            Annuler
                          </button>
                          <button
                            type="submit"
                            className="px-4 py-1.5 bg-[#0f3854] text-white rounded-lg font-bold"
                          >
                            Enregistrer le suivi
                          </button>
                        </div>
                      </div>
                    </form>
                  ) : (
                    <div className="space-y-2">
                      <div className="border border-slate-200 rounded-xl overflow-hidden overflow-x-auto">
                        <table className="w-full text-xs border-collapse">
                          <thead>
                            <tr className="bg-slate-100/90 border-b border-slate-200 text-slate-700">
                              <th className="py-2 px-3 text-center font-bold w-24">Opérations d'expertise</th>
                              <th className="py-2 px-3 text-center font-bold">Date réunion / expertise</th>
                              <th className="py-2 px-3 text-center font-bold">Rapports</th>
                              <th className="py-2 px-3 text-right font-bold">Quantum</th>
                              <th className="py-2 px-3 text-center font-bold">N° Facture</th>
                              <th className="py-2 px-3 text-right font-bold">Montant Facture</th>
                              <th className="py-2 px-3 text-center font-bold">Date Facture</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {expertiseOperationsEdit.map((row, idx) => {
                              const hasData =
                                row.expertise_date ||
                                row.report_date ||
                                (row.quantum !== null && row.quantum !== undefined) ||
                                row.invoice_number;
                              const isDefinitif = row.label === 'Définitif';
                              return (
                                <tr
                                  key={row.id || row.label || idx}
                                  className={`${isDefinitif ? 'bg-amber-50/60 font-semibold' : hasData ? 'bg-white' : 'bg-slate-50/30 text-slate-400'}`}
                                >
                                  <td className="py-2 px-3 text-center font-bold text-slate-800 border-r border-slate-100">
                                    {row.label}
                                  </td>
                                  <td className="py-2 px-3 text-center font-semibold text-[#0f3854] bg-amber-50/30">
                                    {row.expertise_date || '—'}
                                  </td>
                                  <td className="py-2 px-3 text-center font-semibold text-[#0f3854] bg-amber-50/30">
                                    {row.report_date || '—'}
                                  </td>
                                  <td className="py-2 px-3 text-right font-mono font-bold text-slate-900">
                                    {row.quantum !== null && row.quantum !== undefined
                                      ? `${Number(row.quantum).toLocaleString('fr-FR', { minimumFractionDigits: 2 })} €`
                                      : '—'}
                                  </td>
                                  <td className="py-2 px-3 text-center font-mono font-bold text-[#0f3854] bg-amber-50/30">
                                    {row.invoice_number || '—'}
                                  </td>
                                  <td className="py-2 px-3 text-right font-bold text-slate-900 bg-amber-50/30">
                                    {row.invoice_amount_ht !== null && row.invoice_amount_ht !== undefined
                                      ? `${Number(row.invoice_amount_ht).toLocaleString('fr-FR', { minimumFractionDigits: 2 })} €`
                                      : '—'}
                                  </td>
                                  <td className="py-2 px-3 text-center text-slate-700 bg-amber-50/30">
                                    {row.invoice_date || '—'}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>

                      <div className="flex items-center justify-between px-3 py-2 rounded-xl bg-amber-50/70 border border-amber-200/80 text-xs">
                        <span className="font-bold text-slate-800">PV Dommages :</span>
                        <span className="font-mono font-bold text-amber-950">
                          {mission.pv_dommages_date || pvDommagesDateEdit || 'Non renseigné'}
                        </span>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* POINTAGE DU DOSSIER (TEMPS) & FRAIS / DÉBOURS DU DOSSIER (CÔTE À CÔTE) */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                {/* 1. POINTAGE DU TEMPS */}
                <div className="bg-white rounded-2xl border border-slate-200/90 shadow-2xs p-5 space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center space-x-2">
                      <Clock className="w-4 h-4 text-[#0f3854]" />
                      <h3 className="text-sm font-bold text-slate-900">
                        Pointage du temps ({mission.activities?.length || 0} lignes)
                      </h3>
                    </div>
                    <div className="flex items-center space-x-2">
                      <button
                        type="button"
                        onClick={() => setShowRatesDrawer(!showRatesDrawer)}
                        className="text-xs text-slate-500 hover:text-slate-800 px-2 py-0.5 rounded bg-slate-100"
                        title="Modifier les tarifs horaires et kilométriques de ce dossier"
                      >
                        {mission.custom_hourly_rate || 190} €/h
                      </button>
                      <button
                        type="button"
                        onClick={() => onOpenQuickAdd(mission.id, 'activity')}
                        className="px-2.5 py-1 rounded-lg bg-[#0f3854] text-white text-xs font-bold hover:bg-[#16496d] cursor-pointer"
                      >
                        + Pointer du temps
                      </button>
                    </div>
                  </div>

                  {showRatesDrawer && (
                    <div className="p-3 bg-slate-50 rounded-xl border border-slate-200">
                      <MissionRatesSettings mission={mission} onUpdated={loadData} />
                    </div>
                  )}

                  {hasReservedActivities && (
                    <div className="p-3 bg-amber-50/90 border border-amber-200 rounded-xl text-[11px] text-amber-900 space-y-2">
                      <div className="flex items-start gap-2">
                        <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                        <p className="leading-relaxed">
                          Les lignes marquées <strong>« Brouillon »</strong> ne sont pas perdues : elles sont simplement incluses dans{' '}
                          {draftInvoices.length > 0 ? (
                            <>
                              le brouillon de facture{' '}
                              <strong className="font-mono">{draftInvoices.map((d: any) => d.invoice_number).join(', ')}</strong>
                            </>
                          ) : (
                            'un brouillon de facture'
                          )}{' '}
                          en attente. Supprimez ce brouillon pour retrouver les icônes <em>Modifier / Supprimer</em> sur vos pointages.
                        </p>
                      </div>
                      {draftInvoices.length > 0 && (
                        <div className="flex flex-wrap items-center gap-2 pl-6">
                          {draftInvoices.map((draftInv: any) =>
                            confirmCancelInvoiceId === draftInv.id ? (
                              <div key={draftInv.id} className="inline-flex items-center gap-1.5 bg-white px-2 py-1 rounded-lg border border-rose-200">
                                <span className="text-[11px] font-semibold text-rose-700">
                                  Annuler {draftInv.invoice_number} et libérer les pointages ?
                                </span>
                                <button
                                  type="button"
                                  disabled={invoiceActionBusyId === draftInv.id}
                                  onClick={() => handleCancelDraftInvoice(draftInv)}
                                  className="px-2 py-0.5 bg-rose-600 hover:bg-rose-700 text-white rounded text-[10px] font-bold cursor-pointer disabled:opacity-50"
                                >
                                  {invoiceActionBusyId === draftInv.id ? 'Suppression…' : 'Oui, annuler'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmCancelInvoiceId(null)}
                                  className="px-2 py-0.5 bg-slate-100 hover:bg-slate-200 text-slate-600 rounded text-[10px] font-semibold cursor-pointer"
                                >
                                  Non
                                </button>
                              </div>
                            ) : (
                              <div key={draftInv.id} className="flex flex-wrap items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => handleDownloadInvoiceDocx(draftInv)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 bg-white hover:bg-slate-100 text-slate-800 border border-amber-300 rounded-lg text-[11px] font-semibold transition-colors cursor-pointer"
                                >
                                  <Download className="w-3 h-3" />
                                  <span>Word (.docx)</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setEditingInvoice(draftInv)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 bg-white hover:bg-sky-50 text-[#0f3854] border border-amber-300 rounded-lg text-[11px] font-bold transition-colors cursor-pointer"
                                >
                                  <Edit3 className="w-3 h-3" />
                                  <span>Modifier {draftInv.invoice_number}</span>
                                </button>
                                <button
                                  type="button"
                                  disabled={invoiceActionBusyId === draftInv.id}
                                  onClick={() => handleEmitDraftInvoice(draftInv)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-[11px] font-bold transition-colors cursor-pointer disabled:opacity-50"
                                >
                                  <Check className="w-3 h-3" />
                                  <span>Valider &amp; Émettre</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmCancelInvoiceId(draftInv.id)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 bg-white hover:bg-rose-50 text-rose-700 border border-amber-300 hover:border-rose-300 rounded-lg text-[11px] font-bold transition-colors cursor-pointer"
                                >
                                  <Trash2 className="w-3 h-3" />
                                  <span>Annuler brouillon</span>
                                </button>
                              </div>
                            )
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {(mission.activities || []).length === 0 ? (
                    <p className="py-6 text-center text-xs text-slate-400 bg-slate-50/50 rounded-xl">
                      Aucun temps pointé sur ce dossier.
                    </p>
                  ) : (
                    <div className="divide-y divide-slate-100 border border-slate-200/80 rounded-xl overflow-hidden text-xs max-h-72 overflow-y-auto">
                      {(mission.activities || []).map((act: any) => {
                        const isReservedAct = act.status === 'reserve' || act.status === 'brouillon_facture';
                        const isEditableAct = act.status !== 'facture' && !isReservedAct;
                        const linkedInvNum = act.invoice_id ? invoiceNumberById[act.invoice_id] : undefined;
                        return (
                        <div key={act.id} className="p-2.5 flex items-center justify-between hover:bg-slate-50 gap-2">
                          <div className="min-w-0">
                            <span className="font-semibold text-slate-900 block truncate">
                              {ACTIVITY_CATEGORY_LABELS[act.category as keyof typeof ACTIVITY_CATEGORY_LABELS] || act.label}
                            </span>
                            <span className="text-[11px] text-slate-400 block truncate">
                              {(act.date || '').split('-').reverse().join('/')}
                              {act.notes ? ` • ${act.notes}` : ''}
                            </span>
                          </div>
                          <div className="text-right flex items-center space-x-2 shrink-0">
                            {editingActId === act.id ? (
                              <div className="flex items-center space-x-1">
                                <input
                                  type="text"
                                  value={editActHours}
                                  onChange={(e) => setEditActHours(e.target.value)}
                                  className="w-12 border border-[#0f3854] rounded px-1 py-0.5 text-right font-bold"
                                />
                                <button
                                  type="button"
                                  onClick={() => handleSaveActivityHours(act.id)}
                                  className="px-1.5 py-0.5 bg-[#0f3854] text-white rounded text-[10px]"
                                >
                                  OK
                                </button>
                              </div>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  disabled={!isEditableAct && !isReservedAct}
                                  onClick={() => {
                                    if (isReservedAct) {
                                      document.getElementById('dossier-invoices-section')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                                      return;
                                    }
                                    if (!isEditableAct) return;
                                    setEditingActId(act.id);
                                    setEditActHours(String(act.hours));
                                  }}
                                  className={`text-right ${isEditableAct || isReservedAct ? 'hover:underline cursor-pointer' : 'cursor-default'}`}
                                  title={
                                    isEditableAct
                                      ? 'Cliquer pour ajuster les heures'
                                      : isReservedAct
                                      ? `Inclus dans le brouillon de facture ${linkedInvNum || ''}. Supprimez ce brouillon ci-dessous pour modifier ou supprimer ce pointage.`
                                      : undefined
                                  }
                                >
                                  <span className="font-bold text-slate-900 block">
                                    {Number(act.total_ht).toFixed(2).replace('.', ',')} € HT
                                  </span>
                                  <span
                                    className={`text-[10px] font-semibold ${
                                      act.status === 'facture'
                                        ? 'text-emerald-700'
                                        : isReservedAct
                                        ? 'text-amber-700'
                                        : act.status === 'non_facturable'
                                        ? 'text-slate-500'
                                        : 'text-[#0f3854]'
                                    }`}
                                  >
                                    {act.hours}h •{' '}
                                    {act.status === 'facture'
                                      ? 'Facturé'
                                      : isReservedAct
                                      ? linkedInvNum
                                        ? `Brouillon ${linkedInvNum}`
                                        : 'Facture brouillon'
                                      : act.status === 'non_facturable'
                                      ? 'Non facturable'
                                      : 'À facturer'}
                                  </span>
                                </button>
                                {isEditableAct && (
                                  <div className="flex items-center space-x-0.5">
                                    {onEditActivity && (
                                      <button
                                        type="button"
                                        onClick={() => onEditActivity(act)}
                                        className="text-slate-400 hover:text-[#0f3854] p-1 cursor-pointer"
                                        title="Modifier ce pointage (dossier, date, prestation, durée, notes)"
                                      >
                                        <Pencil className="w-3.5 h-3.5" />
                                      </button>
                                    )}
                                    {confirmDeleteActivityId === act.id ? (
                                      <span className="inline-flex items-center gap-1 bg-rose-50 border border-rose-200 rounded px-1.5 py-0.5">
                                        <button
                                          type="button"
                                          onClick={() => handleDeleteActivity(act.id)}
                                          className="px-1.5 py-0.5 bg-rose-600 hover:bg-rose-700 text-white rounded text-[10px] font-bold cursor-pointer"
                                        >
                                          Supprimer
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => setConfirmDeleteActivityId(null)}
                                          className="px-1.5 py-0.5 bg-white hover:bg-slate-100 text-slate-600 rounded text-[10px] font-semibold cursor-pointer"
                                        >
                                          Non
                                        </button>
                                      </span>
                                    ) : (
                                      <button
                                        type="button"
                                        onClick={() => setConfirmDeleteActivityId(act.id)}
                                        className="text-slate-300 hover:text-rose-600 p-1 cursor-pointer"
                                        title="Supprimer ce pointage"
                                      >
                                        <Trash2 className="w-3.5 h-3.5" />
                                      </button>
                                    )}
                                  </div>
                                )}
                              </>
                            )}
                          </div>
                        </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* 2. FRAIS & DÉBOURS DU DOSSIER (Tous les frais rattachés au dossier : à facturer, en brouillon, facturés) */}
                <div className="bg-white rounded-2xl border border-slate-200/90 shadow-2xs p-5 space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center space-x-2">
                      <Receipt className="w-4 h-4 text-emerald-700" />
                      <div>
                        <h3 className="text-sm font-bold text-slate-900">
                          Frais & Débours du dossier ({mission.expenses?.length || 0})
                        </h3>
                      </div>
                    </div>
                    <div className="flex items-center space-x-2">
                      <span className="text-[11px] font-bold text-emerald-800 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200">
                        Total :{' '}
                        {((mission.expenses || []).reduce((s: number, e: any) => s + Number(e.total_ht || 0), 0))
                          .toFixed(2)
                          .replace('.', ',')}{' '}
                        € HT
                      </span>
                      <button
                        type="button"
                        onClick={() => onOpenQuickAdd(mission.id, 'expense')}
                        className="px-2.5 py-1 rounded-lg bg-emerald-700 text-white text-xs font-bold hover:bg-emerald-800 cursor-pointer"
                      >
                        + Ajouter un frais / km
                      </button>
                    </div>
                  </div>

                  {hasReservedExpenses && (
                    <div className="p-2.5 bg-amber-50/90 border border-amber-200 rounded-xl text-[11px] text-amber-900 flex items-center justify-between gap-2">
                      <span>
                        Certains frais sont inclus dans un <strong>brouillon de facture</strong>. Supprimez le brouillon ci-dessous pour les modifier ou supprimer.
                      </span>
                    </div>
                  )}

                  {(mission.expenses || []).length === 0 ? (
                    <div className="py-6 text-center text-xs text-slate-400 bg-slate-50/50 rounded-xl space-y-1.5">
                      <p>Aucun frais ou déplacement enregistré sur ce dossier.</p>
                      <button
                        type="button"
                        onClick={() => onOpenQuickAdd(mission.id, 'expense')}
                        className="text-emerald-700 font-bold hover:underline"
                      >
                        + Saisir un billet de train, hôtel, repas, péage ou km →
                      </button>
                    </div>
                  ) : (
                    <div className="divide-y divide-slate-100 border border-slate-200/80 rounded-xl overflow-hidden text-xs max-h-72 overflow-y-auto">
                      {(mission.expenses || []).map((exp: any) => (
                        <div key={exp.id} className="p-2.5 flex items-center justify-between hover:bg-slate-50 gap-2">
                          {editingExpId === exp.id ? (
                            <div className="flex flex-wrap items-center gap-1.5 w-full">
                              <input
                                type="text"
                                value={editExpLabel}
                                onChange={(e) => setEditExpLabel(e.target.value)}
                                className="flex-1 min-w-[140px] border border-slate-300 rounded px-2 py-1 text-xs font-semibold"
                              />
                              <input
                                type="text"
                                value={editExpQty}
                                onChange={(e) => setEditExpQty(e.target.value)}
                                placeholder="Qté"
                                className="w-14 border border-slate-300 rounded px-1.5 py-1 text-center text-xs"
                              />
                              <input
                                type="text"
                                value={editExpUnit}
                                onChange={(e) => setEditExpUnit(e.target.value)}
                                placeholder="PU HT"
                                className="w-20 border border-slate-300 rounded px-1.5 py-1 text-right text-xs font-bold"
                              />
                              <button
                                type="button"
                                onClick={() => handleSaveExpenseEdit(exp.id)}
                                className="px-2 py-1 bg-emerald-700 text-white rounded text-[10px] font-bold"
                              >
                                OK
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditingExpId(null)}
                                className="px-1.5 py-1 bg-slate-100 text-slate-600 rounded text-[10px]"
                              >
                                ×
                              </button>
                            </div>
                          ) : (
                            <>
                              <div className="min-w-0">
                                <div className="flex items-center space-x-1.5 flex-wrap gap-y-0.5">
                                  <span className="font-semibold text-slate-900 truncate">{exp.label}</span>
                                  {Boolean(exp.sncf_discount_applied) && (
                                    <span
                                      className="px-1.5 py-0.2 rounded bg-indigo-50 border border-indigo-200 text-indigo-800 text-[9px] font-bold shrink-0"
                                      title={
                                        exp.actual_cost_ttc
                                          ? `Carte SNCF -30% appliquée (÷ 0,7) — Montant réellement payé en compta : ${Number(exp.actual_cost_ttc).toFixed(2).replace('.', ',')} €`
                                          : 'Carte SNCF -30% appliquée (facturé plein tarif ÷ 0,7)'
                                      }
                                    >
                                      SNCF ÷0,7
                                    </span>
                                  )}
                                  {exp.category !== 'km' && (
                                    <span
                                      className="px-1.5 py-0.2 rounded bg-slate-100 text-slate-600 text-[9px] font-bold shrink-0"
                                      title="Ce débours est automatiquement synchronisé dans votre Livre Comptable (Frais liés aux dossiers)"
                                    >
                                      Sync Compta
                                    </span>
                                  )}
                                  {(exp.receipt_filename || exp.receipt_path) && (
                                    <CloudFileAnchor
                                      filename={exp.receipt_filename || exp.receipt_path}
                                      target="_blank"
                                      rel="noreferrer"
                                      className="text-[#0f3854] hover:underline text-[10px] font-bold shrink-0"
                                      title="Voir le justificatif joint"
                                    >
                                      [Justif]
                                    </CloudFileAnchor>
                                  )}
                                </div>
                                <span className="text-[11px] text-slate-400 block">
                                  {(exp.date || '').split('-').reverse().join('/')} •{' '}
                                  {EXPENSE_CATEGORY_LABELS[exp.category as keyof typeof EXPENSE_CATEGORY_LABELS] || exp.category} •{' '}
                                  {exp.quantity} × {Number(exp.unit_price).toFixed(2).replace('.', ',')} € HT
                                  {exp.vat_amount > 0 ? ` (TVA ${Number(exp.vat_amount).toFixed(2).replace('.', ',')} €)` : ''}
                                  {Boolean(exp.sncf_discount_applied) && exp.actual_cost_ttc
                                    ? ` · Payé ${Number(exp.actual_cost_ttc).toFixed(2).replace('.', ',')} €`
                                    : ''}
                                </span>
                              </div>

                              <div className="text-right flex items-center space-x-1.5 shrink-0">
                                <button
                                  type="button"
                                  disabled={exp.status !== 'a_facturer'}
                                  onClick={() => {
                                    if (exp.status !== 'a_facturer') return;
                                    if (onEditExpense) {
                                      onEditExpense(exp);
                                    } else {
                                      setEditingExpId(exp.id);
                                      setEditExpLabel(exp.label);
                                      setEditExpQty(String(exp.quantity));
                                      setEditExpUnit(String(exp.unit_price));
                                    }
                                  }}
                                  className={`text-right ${exp.status === 'a_facturer' ? 'hover:underline cursor-pointer' : 'cursor-default'}`}
                                  title={exp.status === 'a_facturer' ? 'Cliquer pour modifier ce frais (date, montant, catégorie, SNCF, 50/50)' : undefined}
                                >
                                  <span className="font-bold text-slate-900 block">
                                    {Number(exp.total_ht).toFixed(2).replace('.', ',')} € HT
                                  </span>
                                  <span
                                    className={`text-[10px] font-semibold ${
                                      exp.status === 'facture'
                                        ? 'text-emerald-700'
                                        : (exp.status === 'reserve' || exp.status === 'brouillon_facture')
                                        ? 'text-amber-700'
                                        : 'text-[#0f3854]'
                                    }`}
                                  >
                                    {exp.status === 'facture'
                                      ? 'Facturé'
                                      : (exp.status === 'reserve' || exp.status === 'brouillon_facture')
                                      ? (exp.invoice_id && invoiceNumberById[exp.invoice_id]
                                        ? `Brouillon ${invoiceNumberById[exp.invoice_id]}`
                                        : 'Facture brouillon')
                                      : 'À facturer'}
                                  </span>
                                </button>
                                {exp.status === 'a_facturer' && (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        if (onEditExpense) {
                                          onEditExpense(exp);
                                        } else {
                                          setEditingExpId(exp.id);
                                          setEditExpLabel(exp.label);
                                          setEditExpQty(String(exp.quantity));
                                          setEditExpUnit(String(exp.unit_price));
                                        }
                                      }}
                                      className="text-slate-400 hover:text-[#0f3854] hover:bg-slate-100 rounded p-1 cursor-pointer"
                                      title="Modifier ce frais (date, dossier, catégorie, montant, SNCF, répartition 50/50)"
                                    >
                                      <Pencil className="w-3.5 h-3.5" />
                                    </button>
                                    {confirmDeleteExpenseId === exp.id ? (
                                      <span className="inline-flex items-center gap-1 bg-rose-50 border border-rose-200 rounded px-1.5 py-0.5">
                                        <button
                                          type="button"
                                          onClick={() => handleDeleteExpense(exp.id)}
                                          className="px-1.5 py-0.5 bg-rose-600 hover:bg-rose-700 text-white rounded text-[10px] font-bold cursor-pointer"
                                        >
                                          Supprimer
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => setConfirmDeleteExpenseId(null)}
                                          className="px-1.5 py-0.5 bg-white hover:bg-slate-100 text-slate-600 rounded text-[10px] font-semibold cursor-pointer"
                                        >
                                          Non
                                        </button>
                                      </span>
                                    ) : (
                                      <button
                                        type="button"
                                        onClick={() => setConfirmDeleteExpenseId(exp.id)}
                                        className="text-slate-300 hover:text-rose-600 p-1 cursor-pointer"
                                        title="Supprimer ce frais"
                                      >
                                        <Trash2 className="w-3.5 h-3.5" />
                                      </button>
                                    )}
                                  </>
                                )}
                              </div>
                            </>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* FACTURES DU DOSSIER (Section dédiée avec historique complet) */}
              <div id="dossier-invoices-section" className="bg-white rounded-2xl border border-slate-200/90 shadow-2xs p-5 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-100">
                  <div>
                    <div className="flex items-center space-x-2">
                      <Receipt className="w-4 h-4 text-[#0f3854]" />
                      <h3 className="text-sm font-bold text-slate-900 uppercase tracking-wide">
                        Historique des factures de ce dossier ({missionInvoices.length})
                      </h3>
                    </div>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Toutes les notes d'honoraires émises sur {mission.code} (classées dans Finder sous <code className="font-mono text-slate-700">Factures Honoraires</code>).
                    </p>
                  </div>

                  <div className="flex items-center space-x-2 self-start sm:self-auto">
                    <span className="text-xs font-bold text-[#0f3854] bg-sky-50 px-2.5 py-1 rounded-lg border border-sky-100">
                      Total facturé : {totalBilledHT.toLocaleString('fr-FR', { minimumFractionDigits: 2 })} € HT
                    </span>
                    <button
                      type="button"
                      onClick={() => onPrepareBilling(mission.id)}
                      className="px-3 py-1.5 bg-[#0f3854] hover:bg-[#16496d] text-white rounded-lg text-xs font-bold shadow-2xs transition-colors"
                    >
                      + Émettre une note d'honoraires →
                    </button>
                  </div>
                </div>

                {missionInvoices.length === 0 ? (
                  <div className="py-8 text-center text-xs text-slate-400 bg-slate-50/50 rounded-xl space-y-2">
                    <p>Aucune note d'honoraires émise pour le moment sur ce dossier.</p>
                    <button
                      type="button"
                      onClick={() => onPrepareBilling(mission.id)}
                      className="text-[#0f3854] font-bold hover:underline"
                    >
                      Générer la première facture pour {mission.code} →
                    </button>
                  </div>
                ) : (
                  <div className="border border-slate-200 rounded-xl overflow-hidden">
                    <table className="w-full text-left text-xs border-collapse">
                      <thead>
                        <tr className="bg-slate-50 border-b border-slate-200 text-slate-500">
                          <th className="py-2.5 px-3 font-semibold">Numéro Global</th>
                          <th className="py-2.5 px-3 font-semibold">Émission / Règlement</th>
                          <th className="py-2.5 px-3 font-semibold">Objet / Pointage associé</th>
                          <th className="py-2.5 px-3 font-semibold text-right">Montant HT</th>
                          <th className="py-2.5 px-3 font-semibold text-right">Net à payer TTC</th>
                          <th className="py-2.5 px-3 font-semibold text-center">Statut</th>
                          <th className="py-2.5 px-3 font-semibold text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {missionInvoices.map((inv: any) => {
                          const net = inv.net_payable ?? inv.total_ttc ?? 0;
                          const timePart = inv.created_at && inv.created_at.includes('T')
                            ? inv.created_at.split('T')[1]?.slice(0, 5)
                            : null;
                          const lines = Array.isArray(inv.lines) ? inv.lines : [];
                          const splits = Array.isArray(inv.split_details) ? inv.split_details : [];
                          const isExpanded = expandedMissionInvoiceId === inv.id;
                          return (
                            <React.Fragment key={inv.id}>
                              <tr className="hover:bg-slate-50">
                                <td className="py-2.5 px-3 font-bold text-[#0f3854] font-mono">
                                  <div>{inv.invoice_number}</div>
                                  {lines.length > 0 && (
                                    <button
                                      type="button"
                                      onClick={() => setExpandedMissionInvoiceId(isExpanded ? null : inv.id)}
                                      className="text-[10px] font-sans font-semibold text-sky-700 hover:underline mt-0.5 cursor-pointer"
                                    >
                                      {isExpanded ? 'Masquer pointage' : `Pointage (${lines.length})`}
                                    </button>
                                  )}
                                </td>
                                <td className="py-2.5 px-3 text-slate-600 whitespace-nowrap">
                                  <div>
                                    {inv.status === 'brouillon' ? 'Préparée : ' : 'Émise : '}
                                    <strong>{(inv.date || '').split('-').reverse().join('/')}</strong>
                                    {timePart && <span className="text-[10px] text-slate-400 ml-1">({timePart})</span>}
                                  </div>
                                  {inv.payment_date && (
                                    <div className="text-[10px] text-emerald-700 font-medium mt-0.5">
                                      Encaissée : {String(inv.payment_date).split('-').reverse().join('/')}
                                    </div>
                                  )}
                                </td>
                                <td className="py-2.5 px-3 text-slate-700 max-w-xs">
                                  <div className="truncate">{inv.subject || `Mission d'expertise`}</div>
                                  {splits.length > 0 && (
                                    <div className="flex flex-wrap gap-1 mt-1">
                                      {splits.map((sp: any, sIdx: number) => (
                                        <span
                                          key={sIdx}
                                          className={`text-[10px] px-1.5 py-0.5 rounded border ${
                                            sp.paid
                                              ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                              : 'bg-amber-50 text-amber-800 border-amber-200'
                                          }`}
                                        >
                                          {sp.payer_name} ({sp.percentage}%){sp.paid_date ? ` · ${String(sp.paid_date).split('-').reverse().join('/')}` : ' · En attente'}
                                        </span>
                                      ))}
                                    </div>
                                  )}
                                </td>
                                <td className="py-2.5 px-3 text-right font-semibold text-slate-800">
                                  {Number(inv.total_ht || 0).toFixed(2).replace('.', ',')} €
                                </td>
                                <td className="py-2.5 px-3 text-right font-bold text-slate-900">
                                  {Number(net).toFixed(2).replace('.', ',')} €
                                </td>
                                <td className="py-2.5 px-3 text-center">
                                  <span
                                    className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                      inv.status === 'regle'
                                        ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                        : inv.status === 'regle_partiel'
                                        ? 'bg-amber-50 text-amber-800 border border-amber-200'
                                        : inv.status === 'brouillon'
                                        ? 'bg-amber-50 text-amber-800 border border-amber-200'
                                        : inv.status === 'annule'
                                        ? 'bg-rose-50 text-rose-700 border border-rose-200'
                                        : 'bg-sky-50 text-sky-800 border border-sky-200'
                                    }`}
                                  >
                                    {inv.status === 'regle'
                                      ? 'Encaissée'
                                      : inv.status === 'regle_partiel'
                                      ? `Partielle (${Number(inv.paid_amount || 0).toFixed(0)}/${Number(net).toFixed(0)} €)`
                                      : inv.status === 'brouillon'
                                      ? 'Brouillon'
                                      : inv.status === 'annule'
                                      ? 'Avoir'
                                      : 'Émise'}
                                  </span>
                                </td>
                                <td className="py-2.5 px-3 text-right whitespace-nowrap">
                                  <div className="inline-flex items-center justify-end gap-1.5 flex-wrap">
                                    <button
                                      type="button"
                                      onClick={() => handleDownloadInvoiceDocx(inv)}
                                      className="inline-flex items-center space-x-1 px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded text-[11px] font-semibold transition-colors cursor-pointer"
                                    >
                                      <Download className="w-3 h-3 text-slate-500" />
                                      <span>.docx</span>
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => handleDownloadInvoicePdf(inv)}
                                      title="Télécharger la facture en PDF"
                                      className="inline-flex items-center space-x-1 px-2.5 py-1 bg-rose-50 hover:bg-rose-100 text-rose-800 border border-rose-200/80 rounded text-[11px] font-semibold transition-colors cursor-pointer"
                                    >
                                      <FileText className="w-3 h-3 text-rose-700" />
                                      <span>.pdf</span>
                                    </button>
                                    {inv.status !== 'annule' && (
                                      <button
                                        type="button"
                                        onClick={() => setEditingInvoice(inv)}
                                        title="Modifier l'adresse client, l'objet ou les lignes de cette facture"
                                        className="inline-flex items-center space-x-1 px-2.5 py-1 bg-sky-50 hover:bg-sky-100 text-[#0f3854] rounded text-[11px] font-semibold transition-colors cursor-pointer"
                                      >
                                        <Edit3 className="w-3 h-3" />
                                        <span>Modifier</span>
                                      </button>
                                    )}
                                    {inv.status === 'brouillon' && (
                                      <>
                                        <button
                                          type="button"
                                          disabled={invoiceActionBusyId === inv.id}
                                          onClick={() => handleEmitDraftInvoice(inv)}
                                          title="Finaliser et émettre cette note d'honoraires"
                                          className="inline-flex items-center space-x-1 px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded text-[11px] font-semibold transition-colors cursor-pointer disabled:opacity-50"
                                        >
                                          <Check className="w-3 h-3" />
                                          <span>Émettre</span>
                                        </button>
                                        {confirmCancelInvoiceId === inv.id ? (
                                          <div className="inline-flex items-center gap-1 bg-rose-50 border border-rose-200 rounded px-1.5 py-0.5">
                                            <button
                                              type="button"
                                              disabled={invoiceActionBusyId === inv.id}
                                              onClick={() => handleCancelDraftInvoice(inv)}
                                              className="px-2 py-0.5 bg-rose-600 hover:bg-rose-700 text-white rounded text-[10px] font-bold cursor-pointer disabled:opacity-50"
                                            >
                                              {invoiceActionBusyId === inv.id ? '…' : 'Confirmer'}
                                            </button>
                                            <button
                                              type="button"
                                              onClick={() => setConfirmCancelInvoiceId(null)}
                                              className="px-1.5 py-0.5 bg-white hover:bg-slate-100 text-slate-600 rounded text-[10px] font-semibold cursor-pointer"
                                            >
                                              Non
                                            </button>
                                          </div>
                                        ) : (
                                          <button
                                            type="button"
                                            onClick={() => setConfirmCancelInvoiceId(inv.id)}
                                            title="Supprimer ce brouillon et libérer les pointages/frais inclus (aucun pointage n'est supprimé)"
                                            className="inline-flex items-center space-x-1 px-2.5 py-1 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 rounded text-[11px] font-semibold transition-colors cursor-pointer"
                                          >
                                            <Trash2 className="w-3 h-3" />
                                            <span>Supprimer brouillon</span>
                                          </button>
                                        )}
                                      </>
                                    )}
                                  </div>
                                </td>
                              </tr>
                              {isExpanded && lines.length > 0 && (
                                <tr className="bg-slate-50/80">
                                  <td colSpan={7} className="px-4 py-2.5">
                                    <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                                      Détail du pointage facturé ({inv.invoice_number})
                                    </div>
                                    <div className="grid grid-cols-12 gap-2 text-[11px] font-semibold text-slate-500 border-b border-slate-200 pb-1">
                                      <div className="col-span-6">Objet / Prestation</div>
                                      <div className="col-span-1 text-right">Qté</div>
                                      <div className="col-span-1 text-right">Tps</div>
                                      <div className="col-span-2 text-right">PU HT</div>
                                      <div className="col-span-2 text-right">Total HT</div>
                                    </div>
                                    {lines.map((ln: any, lIdx: number) => (
                                      <div key={ln.id || lIdx} className="grid grid-cols-12 gap-2 text-[11px] text-slate-700 py-1 border-b border-slate-100 last:border-b-0">
                                        <div className="col-span-6">{ln.description}</div>
                                        <div className="col-span-1 text-right font-mono">{ln.quantity}</div>
                                        <div className="col-span-1 text-right font-mono">{ln.time_spent ?? 1}</div>
                                        <div className="col-span-2 text-right font-mono">{Number(ln.unit_price_ht || 0).toFixed(2).replace('.', ',')} €</div>
                                        <div className="col-span-2 text-right font-bold font-mono">{Number(ln.total_ht || 0).toFixed(2).replace('.', ',')} €</div>
                                      </div>
                                    ))}
                                  </td>
                                </tr>
                              )}
                            </React.Fragment>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}

                <div className="flex flex-col sm:flex-row sm:items-center justify-between text-[11px] text-slate-500 pt-2 border-t border-slate-100">
                  <span>
                    Prochaine note : objet pré-rempli à partir du{' '}
                    <strong className="text-slate-700">{nextInvoiceSubjectDate}</strong>
                  </span>
                  <span className="font-semibold text-slate-600">
                    Compteur en cours non facturé : {unbilledHours.toFixed(1).replace('.', ',')} h ({totalUnbilledHT.toFixed(2).replace('.', ',')} € HT)
                  </span>
                </div>
              </div>
            </div>
          )}

          {/* =====================================================================
              VOLET 2 : 02. ÉLÉMENTS DE LA MISSION & CONTRATS
             ===================================================================== */}
          {activeVolet === 'contrats' && (
            <div className="bg-white rounded-2xl border border-slate-200/90 shadow-2xs p-6 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-bold text-slate-900">
                    Éléments de la mission & Contrats
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Lettre/ordre de mission, pièces transmises au départ, polices d'assurance, conditions générales et conventions.
                  </p>
                </div>
                <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-xl text-xs">
                  {[
                    { id: 'all', label: 'Tout' },
                    { id: 'elements_mission', label: 'Éléments de la mission' },
                    { id: 'contrats', label: 'Contrats' },
                  ].map((cf) => (
                    <button
                      key={cf.id}
                      type="button"
                      onClick={() => setContratsFilter(cf.id as any)}
                      className={`px-2.5 py-1 rounded-lg font-medium transition-all cursor-pointer ${
                        contratsFilter === cf.id
                          ? 'bg-white text-[#0f3854] font-bold shadow-2xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {cf.label}
                    </button>
                  ))}
                </div>
              </div>

              {renderVoletDropzone(
                'contrats',
                contratsFilter === 'elements_mission'
                  ? 'Éléments de la mission'
                  : contratsFilter === 'contrats'
                    ? 'Contrats, polices, conventions'
                    : 'Éléments de la mission ou Contrats',
                contratsFilter === 'all' ? undefined : contratsFilter
              )}
              {renderPieceTable(
                contratsFilter === 'all'
                  ? docsContrats
                  : docsContrats.filter((d) =>
                      contratsFilter === 'elements_mission'
                        ? d.sub_section === 'elements_mission'
                        : d.sub_section !== 'elements_mission'
                    ),
                'Aucun document déposé dans cette rubrique.'
              )}
            </div>
          )}

          {/* =====================================================================
              VOLET 3 : 03. RCI-PHOTOS & OPÉRATIONS D'EXPERTISE
             ===================================================================== */}
          {activeVolet === 'constatations' && (
            <div className="space-y-5">
              {/* CARNET DE VISITES TERRAIN + MULTI-PHOTOS + VISION IA */}
              <FieldNotesPanel
                mission={mission}
                onDataChanged={async () => {
                  await loadData();
                  onDataChanged?.();
                }}
              />

              <div className="bg-white rounded-2xl border border-slate-200/90 shadow-2xs p-6 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h2 className="text-base font-bold text-slate-900">
                      RCI-Photos & Opérations d'expertise
                    </h2>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Photos terrain en vrac (sans légende obligatoire), RCI, extractions techniques et relevés d'opérations.
                    </p>
                  </div>

                  <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-xl text-xs">
                    {[
                      { id: 'rci_photos', label: 'RCI-Photos' },
                      { id: 'operations', label: "Opérations d'expertise" },
                    ].map((st) => (
                      <button
                        key={st.id}
                        type="button"
                        onClick={() => setConstatSubSection(st.id as any)}
                        className={`px-2.5 py-1 rounded-lg font-medium transition-all cursor-pointer ${
                          constatSubSection === st.id
                            ? 'bg-white text-[#0f3854] font-bold shadow-2xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {st.label}
                      </button>
                    ))}
                  </div>
                </div>

                {renderVoletDropzone(
                  'constatations',
                  constatSubSection === 'rci_photos' ? 'RCI-Photos (vrac ou sélection)' : "Opérations d'expertise & relevés",
                  constatSubSection
                )}
                {renderPieceTable(docsConstatations, 'Aucun document de constatation déposé.')}

                {/* Galerie Photos avec toggle 1-clic pour la grille 2 colonnes Word */}
                {allPhotos.length > 0 && (
                  <div className="pt-3 border-t border-slate-100 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center space-x-2">
                        <span className="text-xs font-bold text-slate-800">
                          Photos terrain ({allPhotos.length})
                        </span>
                        <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200 text-[11px] font-bold">
                          ✓ {allPhotos.filter((p: any) => p.is_selected_for_report).length} incluse(s) au Word
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => openDeliverableStudio('constatations')}
                        className="px-2.5 py-1 rounded-lg bg-[#0f3854]/10 hover:bg-[#0f3854]/20 text-[#0f3854] text-[11px] font-bold cursor-pointer"
                      >
                        → Préparer Constatations Word
                      </button>
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                      {allPhotos.map((ph: any) => {
                        const included = Boolean(ph.is_selected_for_report);
                        return (
                          <div
                            key={ph.id}
                            className={`border rounded-xl overflow-hidden p-1.5 space-y-1.5 text-xs transition-all ${
                              included ? 'border-emerald-300 bg-emerald-50/30' : 'border-slate-200 bg-slate-50 opacity-70'
                            }`}
                          >
                            <div className="relative">
                              <CloudFileAnchor filename={ph.filename} target="_blank" rel="noreferrer">
                                <CloudMediaImg
                                  filename={ph.filename}
                                  alt={ph.caption || 'Photo terrain'}
                                  className="w-full h-24 object-cover rounded-lg"
                                />
                              </CloudFileAnchor>
                              <button
                                type="button"
                                onClick={async () => {
                                  await api.updatePhoto(ph.id, { is_selected_for_report: !included });
                                  loadData();
                                }}
                                className={`absolute top-1.5 right-1.5 px-2 py-0.5 rounded-full text-[10px] font-bold shadow cursor-pointer ${
                                  included
                                    ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                                    : 'bg-slate-800/80 text-white hover:bg-slate-900'
                                }`}
                                title={included ? 'Cliquer pour retirer du Word' : 'Cliquer pour inclure dans le Word'}
                              >
                                {included ? '✓ Word' : '+ Inclure'}
                              </button>
                            </div>
                            <div className="flex items-center justify-between px-1 gap-1">
                              <span className="text-[11px] text-slate-600 truncate">
                                {ph.caption || <span className="italic text-slate-400">Sans légende</span>}
                              </span>
                              <button
                                type="button"
                                onClick={async () => {
                                  await api.deletePhoto(ph.id);
                                  loadData();
                                }}
                                className="text-slate-400 hover:text-rose-600 shrink-0"
                                title="Supprimer cette photo"
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              {/* Participants & Notes terrain */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="bg-white rounded-2xl border border-slate-200/90 shadow-2xs p-5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm font-bold text-slate-900 flex items-center space-x-1.5">
                      <Users className="w-4 h-4 text-[#0f3854]" />
                      <span>Participants & Émargement ({mission.attendees?.length || 0})</span>
                    </h3>
                    <div className="flex items-center space-x-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setShowAttScanner(!showAttScanner);
                          setShowAddAttendee(false);
                        }}
                        className="inline-flex items-center space-x-1 text-xs font-bold text-amber-900 bg-amber-50 hover:bg-amber-100 border border-amber-200 px-2 py-1 rounded-lg transition-colors cursor-pointer"
                        title="Importer une photo de feuille d'émargement pour remplir le tableau automatiquement"
                      >
                        <Camera className="w-3 h-3" />
                        <span>Scanner émargement</span>
                      </button>
                      <button
                        type="button"
                        onClick={handleCopyAttendees}
                        className="inline-flex items-center space-x-1 text-xs font-semibold text-slate-600 hover:text-slate-900 bg-slate-100 hover:bg-slate-200 px-2 py-1 rounded-lg transition-colors cursor-pointer"
                        title="Copier la feuille d'émargement complète formatée pour le rapport ou vos emails"
                      >
                        {copySuccess ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                        <span>{copySuccess ? 'Copié !' : 'Copier'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setShowAddAttendee(!showAddAttendee);
                          setShowAttScanner(false);
                        }}
                        className="text-xs font-bold text-[#0f3854] hover:underline cursor-pointer pl-1"
                      >
                        {showAddAttendee ? 'Fermer' : '+ Ajouter'}
                      </button>
                    </div>
                  </div>

                  {showAttScanner && (
                    <div className="p-3 bg-amber-50/70 rounded-xl border border-amber-200 space-y-2.5 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-bold text-amber-950">📷 Importer une feuille d'émargement (photo, PDF ou liste)</span>
                        <label className="px-2.5 py-1 bg-[#0f3854] hover:bg-[#16496d] text-white rounded-lg font-bold cursor-pointer text-[11px]">
                          {scanningAtt ? 'Lecture en cours...' : 'Choisir photo / PDF'}
                          <input
                            type="file"
                            accept="image/*,.pdf"
                            className="hidden"
                            onChange={(e) => {
                              const f = e.target.files?.[0];
                              if (f) handleScanAttendanceSheet(f);
                              e.target.value = '';
                            }}
                          />
                        </label>
                      </div>
                      <div className="flex gap-2">
                        <textarea
                          rows={2}
                          value={attScanText}
                          onChange={(e) => setAttScanText(e.target.value)}
                          placeholder="Ou collez une liste brute (ex: Jean Dupont ; Expert assurances ; SARETEC)"
                          className="flex-1 rounded-lg border border-amber-200 bg-white p-1.5 text-[11px]"
                        />
                        <button
                          type="button"
                          disabled={scanningAtt || !attScanText.trim()}
                          onClick={() => handleScanAttendanceSheet(null)}
                          className="px-2.5 py-1 bg-white border border-amber-300 hover:bg-amber-100 rounded-lg font-bold text-amber-950 shrink-0 disabled:opacity-40"
                        >
                          Lire le texte
                        </button>
                      </div>
                      {parsedAttPreview.length > 0 && (
                        <div className="space-y-2 bg-white p-2.5 rounded-lg border border-amber-200">
                          <div className="text-[11px] font-bold text-slate-700">
                            Aperçu du tableau Word (Nom | Qualité | Partie représentée) :
                          </div>
                          {parsedAttPreview.map((row, idx) => (
                            <div key={idx} className="grid grid-cols-3 gap-1.5">
                              <input
                                type="text"
                                value={row.name}
                                onChange={(e) => {
                                  const next = [...parsedAttPreview];
                                  next[idx] = { ...next[idx], name: e.target.value };
                                  setParsedAttPreview(next);
                                }}
                                placeholder="Nom"
                                className="rounded border border-slate-200 px-1.5 py-1 text-[11px] font-semibold"
                              />
                              <input
                                type="text"
                                value={row.role}
                                onChange={(e) => {
                                  const next = [...parsedAttPreview];
                                  next[idx] = { ...next[idx], role: e.target.value };
                                  setParsedAttPreview(next);
                                }}
                                placeholder="Qualité"
                                className="rounded border border-slate-200 px-1.5 py-1 text-[11px]"
                              />
                              <input
                                type="text"
                                value={row.organization}
                                onChange={(e) => {
                                  const next = [...parsedAttPreview];
                                  next[idx] = { ...next[idx], organization: e.target.value };
                                  setParsedAttPreview(next);
                                }}
                                placeholder="Partie représentée"
                                className="rounded border border-slate-200 px-1.5 py-1 text-[11px]"
                              />
                            </div>
                          ))}
                          <div className="flex justify-end gap-2 pt-1">
                            <button
                              type="button"
                              onClick={() => setParsedAttPreview([])}
                              className="px-2 py-1 text-slate-500 hover:text-slate-700"
                            >
                              Annuler
                            </button>
                            <button
                              type="button"
                              onClick={handleConfirmScannedAttendees}
                              className="px-3 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg font-bold"
                            >
                              ✓ Ajouter ces {parsedAttPreview.length} participants
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {showAddAttendee && (
                    <form
                      onSubmit={async (e) => {
                        e.preventDefault();
                        if (!attName.trim()) return;
                        await api.addAttendee(mission.id, {
                          name: attName.trim(),
                          organization: attOrg.trim(),
                          role: attRole.trim(),
                          email: attEmail.trim() || undefined,
                          present_on_site: attPresence === 'site',
                          present_remote: attPresence === 'visio',
                          presence_type: attPresence,
                        });
                        setAttName('');
                        setAttOrg('');
                        setAttRole('');
                        setAttEmail('');
                        setShowAddAttendee(false);
                        showToast('Participant ajouté.');
                        loadData();
                      }}
                      className="p-3 bg-slate-50 rounded-xl border border-slate-200 space-y-2.5 text-xs"
                    >
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <input
                          type="text"
                          placeholder="Nom & Prénom *"
                          value={attName}
                          onChange={(e) => setAttName(e.target.value)}
                          required
                          className="rounded-lg border-slate-300 p-1.5 border bg-white font-medium"
                        />
                        <input
                          type="text"
                          placeholder="Société / Organisme (ex: Saretec, SNCF...)"
                          value={attOrg}
                          onChange={(e) => setAttOrg(e.target.value)}
                          className="rounded-lg border-slate-300 p-1.5 border bg-white"
                        />
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <input
                          type="text"
                          placeholder="Rôle (ex: Confrère adverse, Avocat, Conducteur...)"
                          value={attRole}
                          onChange={(e) => setAttRole(e.target.value)}
                          className="rounded-lg border-slate-300 p-1.5 border bg-white"
                        />
                        <input
                          type="email"
                          placeholder="Email (facultatif)"
                          value={attEmail}
                          onChange={(e) => setAttEmail(e.target.value)}
                          className="rounded-lg border-slate-300 p-1.5 border bg-white"
                        />
                      </div>

                      <div className="flex items-center justify-between pt-1">
                        <div className="flex items-center space-x-1">
                          <span className="text-[11px] text-slate-500 font-semibold mr-1">Présence :</span>
                          <button
                            type="button"
                            onClick={() => setAttPresence('site')}
                            className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition-all ${
                              attPresence === 'site'
                                ? 'bg-emerald-600 text-white shadow-2xs'
                                : 'bg-slate-200 text-slate-700 hover:bg-slate-300'
                            }`}
                          >
                            📍 Sur site
                          </button>
                          <button
                            type="button"
                            onClick={() => setAttPresence('visio')}
                            className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition-all ${
                              attPresence === 'visio'
                                ? 'bg-sky-600 text-white shadow-2xs'
                                : 'bg-slate-200 text-slate-700 hover:bg-slate-300'
                            }`}
                          >
                            💻 En visio
                          </button>
                        </div>

                        <div className="flex items-center space-x-1.5">
                          <button
                            type="button"
                            onClick={() => setShowAddAttendee(false)}
                            className="px-2.5 py-1 border border-slate-300 rounded-md bg-white text-slate-600 hover:bg-slate-100"
                          >
                            Annuler
                          </button>
                          <button type="submit" className="px-3 py-1 bg-[#0f3854] text-white rounded-md font-semibold hover:bg-[#16496d]">
                            Ajouter
                          </button>
                        </div>
                      </div>
                    </form>
                  )}

                  <div className="divide-y divide-slate-100 text-xs">
                    {(mission.attendees || []).length === 0 ? (
                      <p className="py-3 text-center text-slate-400 italic">Aucun participant saisi pour cette réunion.</p>
                    ) : (
                      (mission.attendees || []).map((att: any) => (
                        <div key={att.id} className="py-2 flex items-center justify-between gap-2">
                          <div className="min-w-0 flex items-center space-x-2">
                            <span
                              className={`px-1.5 py-0.5 rounded text-[10px] font-bold shrink-0 ${
                                att.present_on_site || att.presence_type === 'site'
                                  ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                  : 'bg-sky-50 text-sky-700 border border-sky-200'
                              }`}
                            >
                              {att.present_on_site || att.presence_type === 'site' ? '📍 Sur site' : '💻 En visio'}
                            </span>
                            <div className="truncate">
                              <span className="text-slate-900 font-bold">{att.name}</span>
                              {att.organization && (
                                <span className="text-slate-500 font-medium"> ({att.organization})</span>
                              )}
                              {att.role && (
                                <span className="text-slate-400 text-[11px] block sm:inline sm:ml-1">
                                  — {att.role}
                                </span>
                              )}
                              {att.email && (
                                <span className="text-[10px] text-slate-400 block font-mono">
                                  {att.email}
                                </span>
                              )}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={async () => {
                              await api.deleteAttendee(att.id);
                              loadData();
                            }}
                            className="text-slate-400 hover:text-rose-600 p-1 shrink-0"
                            title="Supprimer ce participant"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ))
                    )}
                  </div>
                </div>

                {/* Notes terrain */}
                <div className="bg-white rounded-2xl border border-slate-200/90 shadow-2xs p-5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm font-bold text-slate-900">Notes de visite terrain</h3>
                    <div className="flex items-center space-x-1.5">
                      <button
                        type="button"
                        onClick={handleCleanRawNotes}
                        disabled={cleaningNotes || !rawFieldNotes.trim()}
                        className="px-2.5 py-1 bg-sky-50 hover:bg-sky-100 text-[#0f3854] border border-sky-200 rounded-lg text-xs font-bold disabled:opacity-40 cursor-pointer"
                        title="Remet au propre vos notes brutes ou dictées sans inventer aucune cause"
                      >
                        {cleaningNotes ? 'Mise au propre...' : '✨ Remettre au propre'}
                      </button>
                      <button
                        type="button"
                        onClick={handleSaveReportDraft}
                        disabled={savingNotes}
                        className="px-3 py-1 bg-[#0f3854] text-white rounded-lg text-xs font-semibold"
                      >
                        {savingNotes ? '...' : 'Enregistrer'}
                      </button>
                    </div>
                  </div>
                  <textarea
                    rows={4}
                    value={rawFieldNotes}
                    onChange={(e) => setRawFieldNotes(e.target.value)}
                    placeholder="Notes dictées ou en vrac : relevés de cotes, numéros de série, observations matérielles..."
                    className="w-full text-xs rounded-xl border-slate-200 p-2.5 border bg-slate-50 focus:bg-white"
                  />
                  {reportObs && (
                    <div className="p-2.5 rounded-xl bg-emerald-50/50 border border-emerald-200/70 text-[11px] text-slate-700 space-y-1">
                      <div className="flex items-center justify-between font-bold text-emerald-900">
                        <span>✓ Observations prêtes pour Constatations Word :</span>
                        <button
                          type="button"
                          onClick={() => openDeliverableStudio('constatations')}
                          className="text-[#0f3854] hover:underline cursor-pointer"
                        >
                          Ouvrir dans Word →
                        </button>
                      </div>
                      <p className="whitespace-pre-line line-clamp-4">{reportObs}</p>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* =====================================================================
              VOLET 4 : 04. CONTRADICTOIRE
             ===================================================================== */}
          {/* =====================================================================
              VOLET 4 : 04. CONTRADICTOIRE
             ===================================================================== */}
          {activeVolet === 'contradictoire' && (
            <div className="space-y-5">
              {/* Raccourcis préparation Courriers Word VP Expertise */}
              <div className="bg-sky-50/70 border border-sky-200 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h3 className="text-xs font-bold text-[#0f3854]">
                    Courriers contradictoires pré-remplis (Modèle Word + Signature Valentine)
                  </h3>
                  <p className="text-[11px] text-slate-600 mt-0.5">
                    Les références et parties de votre Fiche de présentation sont reprises automatiquement sans double saisie.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => openDeliverableStudio('mise_en_cause')}
                    className="px-3 py-1.5 bg-white hover:bg-sky-100 text-[#0f3854] border border-sky-300 rounded-xl text-xs font-bold shadow-2xs cursor-pointer"
                  >
                    + Mise en cause (.docx)
                  </button>
                  <button
                    type="button"
                    onClick={() => openDeliverableStudio('convocation')}
                    className="px-3 py-1.5 bg-[#0f3854] hover:bg-[#16496d] text-white rounded-xl text-xs font-bold shadow-2xs cursor-pointer"
                  >
                    + Convocation (.docx)
                  </button>
                  <button
                    type="button"
                    onClick={() => openDeliverableStudio('courrier_position')}
                    className="px-3 py-1.5 bg-white hover:bg-sky-100 text-slate-700 border border-slate-300 rounded-xl text-xs font-semibold shadow-2xs cursor-pointer"
                  >
                    + Courrier de position
                  </button>
                </div>
              </div>

              {/* 1. DIRES, CONVOCATIONS & ÉCHANGES CONTRADICTOIRES */}
              <div className="bg-white rounded-2xl border border-slate-200/90 shadow-2xs p-6 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h2 className="text-base font-bold text-slate-900 flex items-center space-x-2">
                      <Mail className="w-4 h-4 text-[#0f3854]" />
                      <span>Dires, Convocations & Échanges contradictoires ({(mission.communications || []).length})</span>
                    </h2>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Consignez les dires de vos confrères, convocations officielles et courriers d'avocats.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowAddComm(!showAddComm)}
                    className="px-3.5 py-1.5 bg-[#0f3854] text-white rounded-lg text-xs font-semibold cursor-pointer hover:bg-[#16496d] transition-colors"
                  >
                    {showAddComm ? 'Fermer' : '+ Noter un dire / échange'}
                  </button>
                </div>

                {showAddComm && (
                  <form
                    onSubmit={async (e) => {
                      e.preventDefault();
                      if (!commSubject.trim()) return;
                      await api.addCommunication(mission.id, {
                        sender: commSender.trim() || 'Confrère',
                        subject: commSubject.trim(),
                        body: commBody.trim() || commSubject.trim(),
                        body_Summary: commBody.trim() || commSubject.trim(),
                        urgency: commUrgency,
                      });
                      setCommSender('');
                      setCommSubject('');
                      setCommBody('');
                      setCommUrgency('normale');
                      setShowAddComm(false);
                      showToast('Échange contradictoire enregistré.');
                      loadData();
                    }}
                    className="p-4 bg-slate-50 rounded-xl border border-slate-200 space-y-3 text-xs"
                  >
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <input
                        type="text"
                        placeholder="Émetteur / Confrère (ex: Saretec - M. Pechereau) *"
                        value={commSender}
                        onChange={(e) => setCommSender(e.target.value)}
                        required
                        className="rounded-lg border-slate-300 p-2 border bg-white"
                      />
                      <input
                        type="text"
                        placeholder="Objet (ex: Dire n°2 sur le rapport préliminaire) *"
                        value={commSubject}
                        onChange={(e) => setCommSubject(e.target.value)}
                        required
                        className="sm:col-span-2 rounded-lg border-slate-300 p-2 border bg-white font-semibold"
                      />
                    </div>
                    <textarea
                      rows={2}
                      placeholder="Synthèse du dire, argument contradictoire soulevé ou délai imposé..."
                      value={commBody}
                      onChange={(e) => setCommBody(e.target.value)}
                      className="w-full rounded-lg border-slate-300 p-2 border bg-white"
                    />
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-1">
                      <div className="flex items-center space-x-2">
                        <span className="text-[11px] text-slate-500 font-medium">Degré d'urgence :</span>
                        <select
                          value={commUrgency}
                          onChange={(e: any) => setCommUrgency(e.target.value)}
                          className="rounded-md border-slate-300 p-1 border bg-white text-xs font-semibold"
                        >
                          <option value="normale">Normal (délai standard)</option>
                          <option value="urgente">🔥 Urgent (délai butoir proche)</option>
                        </select>
                      </div>

                      <div className="flex items-center space-x-2">
                        <button
                          type="button"
                          onClick={() => setShowAddComm(false)}
                          className="px-3 py-1.5 border border-slate-300 rounded-lg bg-white text-slate-600 hover:bg-slate-100"
                        >
                          Annuler
                        </button>
                        <button type="submit" className="px-4 py-1.5 bg-[#0f3854] text-white rounded-lg font-semibold hover:bg-[#16496d]">
                          Enregistrer
                        </button>
                      </div>
                    </div>
                  </form>
                )}

                {/* Liste des échanges contradictoires */}
                <div className="divide-y divide-slate-100 border border-slate-200/80 rounded-xl overflow-hidden bg-slate-50/30 text-xs">
                  {(mission.communications || []).length === 0 ? (
                    <p className="py-6 text-center text-slate-400 italic">
                      Aucun dire, convocation ou échange contradictoire noté sur ce dossier.
                    </p>
                  ) : (
                    (mission.communications || []).map((comm: any) => {
                      const isReplied = comm.status === 'repondu' || comm.status === 'traite';
                      const isUrgent = comm.urgency === 'urgente';
                      return (
                        <div key={comm.id} className="p-3.5 bg-white hover:bg-slate-50/80 transition-colors flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span
                                className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                  isReplied
                                    ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                    : 'bg-amber-50 text-amber-800 border border-amber-200'
                                }`}
                              >
                                {isReplied ? '✓ Répondu' : '⏳ En attente de réponse'}
                              </span>
                              {isUrgent && (
                                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-50 text-rose-700 border border-rose-200">
                                  🔥 Urgent
                                </span>
                              )}
                              <span className="text-[11px] font-mono text-slate-400">
                                {(comm.date || comm.created_at || '').slice(0, 10).split('-').reverse().join('/')}
                              </span>
                              <span className="text-slate-400">•</span>
                              <span className="font-bold text-[#0f3854]">{comm.sender}</span>
                            </div>

                            <h4 className="font-bold text-slate-900 text-xs sm:text-sm">
                              {comm.subject}
                            </h4>

                            {comm.body && comm.body !== comm.subject && (
                              <p className="text-slate-600 text-[11px] leading-relaxed">
                                {comm.body}
                              </p>
                            )}
                          </div>

                          <div className="shrink-0 flex items-center space-x-2 pt-2 sm:pt-0">
                            <button
                              type="button"
                              onClick={async () => {
                                await api.toggleCommunicationReplied(comm.id, !isReplied);
                                loadData();
                              }}
                              className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors ${
                                isReplied
                                  ? 'border-slate-200 text-slate-600 hover:bg-slate-100'
                                  : 'border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 font-bold'
                              }`}
                            >
                              {isReplied ? 'Rouvrir' : 'Marquer comme répondu'}
                            </button>
                            <button
                              type="button"
                              onClick={async () => {
                                await api.deleteCommunication(comm.id);
                                loadData();
                              }}
                              className="text-slate-400 hover:text-rose-600 p-1"
                              title="Supprimer cet échange"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>

              {/* 2. SUIVI DES RECOMMANDÉS (LRAR) & MISES EN CAUSE */}
              <div className="bg-white rounded-2xl border border-slate-200/90 shadow-2xs p-6 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h2 className="text-base font-bold text-slate-900 flex items-center space-x-2">
                      <Send className="w-4 h-4 text-[#0f3854]" />
                      <span>Suivi des Recommandés (LRAR) & Mises en cause ({(mission.registered_mails || []).length})</span>
                    </h2>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Traçabilité des lettres recommandées avec accusé de réception adressées aux confrères et parties adverses.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowAddLRAR(!showAddLRAR)}
                    className="px-3.5 py-1.5 bg-[#0f3854] text-white rounded-lg text-xs font-semibold cursor-pointer hover:bg-[#16496d] transition-colors"
                  >
                    {showAddLRAR ? 'Fermer' : '+ Préparer un recommandé'}
                  </button>
                </div>

                {showAddLRAR && (
                  <form onSubmit={handleCreateLRAR} className="p-4 bg-slate-50 rounded-xl border border-slate-200 space-y-3 text-xs">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block font-semibold text-slate-700 mb-1">Destinataire (Confrère ou Partie adverse) *</label>
                        <input
                          type="text"
                          placeholder="ex: Cabinet Saretec — M. Pechereau"
                          value={lrarRecipient}
                          onChange={(e) => setLrarRecipient(e.target.value)}
                          required
                          className="w-full rounded-lg border-slate-300 p-2 border bg-white font-medium"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-700 mb-1">Objet du recommandé *</label>
                        <input
                          type="text"
                          placeholder="ex: Convocation avec sommation à réunion d'expertise"
                          value={lrarSubject}
                          onChange={(e) => setLrarSubject(e.target.value)}
                          required
                          className="w-full rounded-lg border-slate-300 p-2 border bg-white font-semibold"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="block font-semibold text-slate-700 mb-1">N° Suivi La Poste (13 caractères)</label>
                        <input
                          type="text"
                          placeholder="ex: 1A 123 456 7890 1"
                          value={lrarTracking}
                          onChange={(e) => setLrarTracking(e.target.value)}
                          className="w-full rounded-lg border-slate-300 p-2 border bg-white font-mono"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-700 mb-1">Date d'envoi</label>
                        <input
                          type="date"
                          value={lrarDate}
                          onChange={(e) => setLrarDate(e.target.value)}
                          className="w-full rounded-lg border-slate-300 p-2 border bg-white"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-700 mb-1">Statut d'expédition</label>
                        <select
                          value={lrarStatus}
                          onChange={(e: any) => setLrarStatus(e.target.value)}
                          className="w-full rounded-lg border-slate-300 p-2 border bg-white font-semibold"
                        >
                          <option value="a_preparer">✉ À préparer</option>
                          <option value="prepare">Prêt à l'envoi</option>
                          <option value="expedie">✈ Expédié</option>
                          <option value="distribue">✓ Distribué / AR Reçu</option>
                        </select>
                      </div>
                    </div>

                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Observations / Numéro de pli</label>
                      <input
                        type="text"
                        placeholder="ex: LRAR avec avis de réception contenant convocation du 12 mai"
                        value={lrarNotes}
                        onChange={(e) => setLrarNotes(e.target.value)}
                        className="w-full rounded-lg border-slate-300 p-2 border bg-white"
                      />
                    </div>

                    <div className="flex justify-end space-x-2 pt-1">
                      <button
                        type="button"
                        onClick={() => setShowAddLRAR(false)}
                        className="px-3 py-1.5 border border-slate-300 rounded-lg bg-white text-slate-600 hover:bg-slate-100"
                      >
                        Annuler
                      </button>
                      <button type="submit" className="px-4 py-1.5 bg-[#0f3854] text-white rounded-lg font-semibold hover:bg-[#16496d]">
                        Enregistrer le recommandé
                      </button>
                    </div>
                  </form>
                )}

                {/* Tableau de suivi des LRAR */}
                <div className="border border-slate-200/90 rounded-xl overflow-hidden bg-white shadow-2xs">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead>
                      <tr className="bg-slate-50/70 border-b border-slate-200 text-slate-500 font-medium">
                        <th className="py-2.5 px-3.5">N° Suivi La Poste</th>
                        <th className="py-2.5 px-3.5">Destinataire & Objet</th>
                        <th className="py-2.5 px-3.5 w-28">Date d'envoi</th>
                        <th className="py-2.5 px-3.5 w-32 text-center">Statut</th>
                        <th className="py-2.5 px-3.5 text-right w-24">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {(mission.registered_mails || []).length === 0 ? (
                        <tr>
                          <td colSpan={5} className="py-6 text-center text-slate-400 italic">
                            Aucun courrier recommandé enregistré pour ce dossier.
                          </td>
                        </tr>
                      ) : (
                        (mission.registered_mails || []).map((mail: any) => {
                          const trackingClean = (mail.tracking_number || '').replace(/\s+/g, '');
                          return (
                            <tr key={mail.id} className="hover:bg-slate-50/80 transition-colors">
                              <td className="py-2.5 px-3.5 font-mono">
                                {trackingClean ? (
                                  <a
                                    href={`https://www.laposte.fr/outils/suivre-vos-envois?code=${encodeURIComponent(trackingClean)}`}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="font-bold text-[#0f3854] hover:underline inline-flex items-center space-x-1"
                                    title="Suivre en direct sur laposte.fr"
                                  >
                                    <span>{mail.tracking_number}</span>
                                    <ExternalLink className="w-3 h-3 text-slate-400" />
                                  </a>
                                ) : (
                                  <span className="text-slate-400 italic">Sans N° de suivi</span>
                                )}
                              </td>
                              <td className="py-2.5 px-3.5">
                                <span className="font-bold text-slate-900 block">{mail.recipient}</span>
                                <span className="text-slate-600 text-[11px]">{mail.subject}</span>
                                {mail.notes && <span className="text-slate-400 text-[10px] block">{mail.notes}</span>}
                              </td>
                              <td className="py-2.5 px-3.5 text-slate-500 whitespace-nowrap">
                                {(mail.sent_date || mail.created_at || '').slice(0, 10).split('-').reverse().join('/')}
                              </td>
                              <td className="py-2.5 px-3.5 text-center">
                                <span
                                  className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                    mail.status === 'distribue'
                                      ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                      : mail.status === 'expedie'
                                      ? 'bg-sky-50 text-sky-700 border border-sky-200'
                                      : 'bg-amber-50 text-amber-800 border border-amber-200'
                                  }`}
                                >
                                  {mail.status === 'distribue'
                                    ? '✓ AR Reçu'
                                    : mail.status === 'expedie'
                                    ? '✈ Expédié'
                                    : '✉ À préparer'}
                                </span>
                              </td>
                              <td className="py-2.5 px-3.5 text-right whitespace-nowrap space-x-1.5">
                                {mail.status === 'a_preparer' && (
                                  <button
                                    type="button"
                                    onClick={async () => {
                                      await api.updateLRAR(mail.id, { status: 'expedie' });
                                      loadData();
                                    }}
                                    className="text-[11px] text-[#0f3854] hover:underline font-semibold"
                                  >
                                    Expédier
                                  </button>
                                )}
                                {mail.status === 'expedie' && (
                                  <button
                                    type="button"
                                    onClick={async () => {
                                      await api.updateLRAR(mail.id, { status: 'distribue' });
                                      loadData();
                                    }}
                                    className="text-[11px] text-emerald-700 hover:underline font-semibold"
                                  >
                                    AR reçu
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={async () => {
                                    await api.deleteLRAR(mail.id);
                                    showToast('Courrier recommandé retiré.');
                                    loadData();
                                  }}
                                  className="text-slate-400 hover:text-rose-600 p-1"
                                  title="Supprimer ce suivi LRAR"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* 3. PIÈCES TRANSMISES & DIRES OFFICIELS (+ COMPARTIMENTS JUDICIAIRES) */}
              <div className="bg-white rounded-2xl border border-slate-200/90 shadow-2xs p-6 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h2 className="text-base font-bold text-slate-900">
                      Pièces du contradictoire, Dires & Annexes ({docsContradictoire.length})
                    </h2>
                    <p className="text-xs text-slate-500 mt-0.5">
                      {mission.is_judicial || mission.court_reference || mission.judicial_expert
                        ? 'Dossier Judiciaire actif : filtrez ou déposez directement dans NAP, Rapport-Pré-rapport ou Dires de partie 1, 2, 3...'
                        : 'Mises en cause, convocations, dires + annexes groupées et accusés de réception LRAR.'}
                    </p>
                  </div>
                  {mission.is_judicial || mission.court_reference || mission.judicial_expert ? (
                    <div className="flex flex-wrap items-center gap-1.5 bg-purple-50 border border-purple-200 p-1 rounded-xl text-xs">
                      {[
                        { id: 'all', label: 'Tout' },
                        { id: 'nap', label: '⚖️ NAP' },
                        { id: 'pre_rapport', label: '⚖️ Rapport-Pré-rapport' },
                        { id: 'dires', label: '⚖️ Dires de partie' },
                      ].map((jf) => (
                        <button
                          key={jf.id}
                          type="button"
                          onClick={() => setJudicialFilter(jf.id as any)}
                          className={`px-2.5 py-1 rounded-lg font-medium transition-all cursor-pointer ${
                            judicialFilter === jf.id
                              ? 'bg-white text-purple-950 font-bold shadow-2xs'
                              : 'text-purple-800 hover:text-purple-950'
                          }`}
                        >
                          {jf.label}
                        </button>
                      ))}
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={async () => {
                        await api.updateMission(mission.id, { is_judicial: true });
                        await ensureMissionFolderOnMac(mission.code, true);
                        showToast('Mode Procédure Judiciaire activé (NAP, Rapport-Pré-rapport, Dires de partie).');
                        loadData();
                      }}
                      className="px-3 py-1.5 rounded-xl border border-purple-200 bg-purple-50/70 hover:bg-purple-100 text-purple-900 text-xs font-semibold shrink-0 cursor-pointer"
                      title="Activer et créer les sous-dossiers judiciaires (NAP, Rapport-Pré-rapport, Dires de partie)"
                    >
                      ⚖️ Passer en Judiciaire
                    </button>
                  )}
                </div>

                {renderVoletDropzone(
                  judicialFilter === 'pre_rapport' ? 'rapports' : 'contradictoire',
                  judicialFilter === 'nap'
                    ? 'NAP (Notes aux parties)'
                    : judicialFilter === 'pre_rapport'
                      ? 'Rapport-Pré-rapport judiciaire'
                      : judicialFilter === 'dires'
                        ? 'Dires de partie 1, 2, 3... (+ annexes)'
                        : "Opérations d'expertise, convocations, dires, LRAR",
                  judicialFilter === 'all' ? undefined : judicialFilter
                )}
                {renderPieceTable(
                  judicialFilter === 'all'
                    ? docsContradictoire
                    : judicialFilter === 'pre_rapport'
                      ? allDocuments.filter((d) => d.sub_section === 'pre_rapport' || d.category === 'judicial_pre_rapport')
                      : docsContradictoire.filter((d) =>
                          judicialFilter === 'nap'
                            ? d.sub_section === 'nap' || d.category === 'judicial_nap'
                            : d.sub_section === 'dires' || d.category === 'judicial_dire' || d.category === 'procedure_dires'
                        ),
                  'Aucune pièce déposée dans ce compartiment.'
                )}
              </div>
            </div>
          )}

          {/* =====================================================================
              VOLET 5 : 05. COMPTES DU PRÉJUDICE
             ===================================================================== */}
          {activeVolet === 'prejudice' && (
            <div className="bg-white rounded-2xl border border-slate-200/90 shadow-2xs p-6 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-bold text-slate-900">
                    Préjudice (Chiffrage & Justificatifs)
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Comptes du préjudice contradictoire (réclamé / retenu) et pièces déposées dans le sous-dossier Préjudice.
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  {totalRetainedHT > 0 && totalRetainedHT !== stakeAmount && (
                    <button
                      type="button"
                      onClick={async () => {
                        await api.updateMission(mission.id, {
                          stake_amount: totalRetainedHT,
                          stake_note: 'Aligné sur les Comptes du préjudice',
                        });
                        showToast(`Enjeu mis à jour : ${totalRetainedHT.toLocaleString('fr-FR')} €`);
                        loadData();
                      }}
                      className="px-3 py-1.5 bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-200 rounded-lg text-xs font-semibold cursor-pointer"
                    >
                      Reporter comme Enjeu ({totalRetainedHT.toLocaleString('fr-FR')} €)
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setEditingDamageId(null);
                      setDmgLabel('');
                      setDmgClaimed('');
                      setDmgRetained('');
                      setDmgNotes('');
                      setDmgSelectedPieces([]);
                      setShowAddDamageLine(!showAddDamageLine);
                    }}
                    className="px-3.5 py-1.5 bg-[#0f3854] text-white rounded-lg text-xs font-bold cursor-pointer"
                  >
                    + Ajouter un poste
                  </button>
                </div>
              </div>

              {showAddDamageLine && (
                <form onSubmit={handleSaveDamageLine} className="p-4 bg-slate-50 rounded-xl border border-slate-200 space-y-3 text-xs">
                  <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Catégorie</label>
                      <select
                        value={dmgCategory}
                        onChange={(e: any) => setDmgCategory(e.target.value)}
                        className="w-full rounded-lg border-slate-300 p-2 border bg-white font-semibold"
                      >
                        <option value="materiel">Dommages matériels</option>
                        <option value="exploitation">Pertes d'exploitation</option>
                        <option value="frais_annexes">Frais annexes</option>
                        <option value="autre">Autre</option>
                      </select>
                    </div>
                    <div className="sm:col-span-3">
                      <label className="block font-semibold text-slate-700 mb-1">Désignation du poste *</label>
                      <input
                        type="text"
                        value={dmgLabel}
                        onChange={(e) => setDmgLabel(e.target.value)}
                        placeholder="ex: Remplacement essieux et remise en état bogie"
                        required
                        className="w-full rounded-lg border-slate-300 p-2 border bg-white font-semibold"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Montant réclamé (€ HT) *</label>
                      <input
                        type="text"
                        value={dmgClaimed}
                        onChange={(e) => setDmgClaimed(e.target.value)}
                        placeholder="0.00"
                        required
                        className="w-full rounded-lg border-slate-300 p-2 border bg-white font-bold"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Montant retenu (€ HT)</label>
                      <input
                        type="text"
                        value={dmgRetained}
                        onChange={(e) => setDmgRetained(e.target.value)}
                        placeholder="Identique au réclamé si vide"
                        className="w-full rounded-lg border-slate-300 p-2 border bg-white font-bold text-[#0f3854]"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Observation / Vétusté</label>
                      <input
                        type="text"
                        value={dmgNotes}
                        onChange={(e) => setDmgNotes(e.target.value)}
                        placeholder="ex: Abattement vétusté 10%"
                        className="w-full rounded-lg border-slate-300 p-2 border bg-white"
                      />
                    </div>
                  </div>

                  {allDocuments.length > 0 && (
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">
                        Pièces liées :
                      </label>
                      <div className="flex flex-wrap gap-1.5">
                        {allDocuments.map((d) => {
                          const pNum = d.piece_number || 0;
                          if (!pNum) return null;
                          const active = dmgSelectedPieces.includes(pNum);
                          return (
                            <button
                              key={d.id}
                              type="button"
                              onClick={() =>
                                setDmgSelectedPieces((prev) =>
                                  prev.includes(pNum) ? prev.filter((x) => x !== pNum) : [...prev, pNum]
                                )
                              }
                              className={`px-2 py-0.5 rounded text-[11px] font-semibold border ${
                                active
                                  ? 'bg-[#0f3854] text-white border-[#0f3854]'
                                  : 'bg-white text-slate-600 border-slate-300 hover:bg-slate-100'
                              }`}
                            >
                              Pièce {pNum}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  <div className="flex justify-end space-x-2">
                    <button
                      type="button"
                      onClick={() => setShowAddDamageLine(false)}
                      className="px-3 py-1.5 border border-slate-300 rounded-lg bg-white"
                    >
                      Annuler
                    </button>
                    <button type="submit" className="px-4 py-1.5 bg-[#0f3854] text-white rounded-lg font-semibold">
                      Enregistrer
                    </button>
                  </div>
                </form>
              )}

              {/* Tableau de Chiffrage */}
              <div className="border border-slate-200/90 rounded-xl overflow-hidden shadow-2xs">
                <table className="w-full text-left text-xs border-collapse">
                  <thead>
                    <tr className="bg-slate-50/70 border-b border-slate-200 text-slate-500 font-medium">
                      <th className="py-2.5 px-3.5">Poste</th>
                      <th className="py-2.5 px-3.5">Catégorie</th>
                      <th className="py-2.5 px-3.5 text-right">Réclamé HT</th>
                      <th className="py-2.5 px-3.5 text-right text-[#0f3854]">Retenu Expert HT</th>
                      <th className="py-2.5 px-3.5">Pièces liées</th>
                      <th className="py-2.5 px-3.5 text-right w-16">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {damageLines.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="py-8 text-center text-slate-400">
                          Aucun poste de préjudice saisi.
                        </td>
                      </tr>
                    ) : (
                      damageLines.map((line) => (
                        <tr key={line.id} className="hover:bg-slate-50">
                          <td className="py-2.5 px-3.5">
                            <span className="font-bold text-slate-900 block">{line.label}</span>
                            {(line.notes || line.comment) && (
                              <span className="text-[11px] text-slate-500">{line.notes || line.comment}</span>
                            )}
                          </td>
                          <td className="py-2.5 px-3.5 text-slate-500 capitalize">{line.category.replace('_', ' ')}</td>
                          <td className="py-2.5 px-3.5 text-right font-medium text-slate-700">
                            {Number(line.claimed_amount_ht ?? line.claimed_amount ?? 0).toLocaleString('fr-FR', { minimumFractionDigits: 2 })} €
                          </td>
                          <td className="py-2.5 px-3.5 text-right font-extrabold text-[#0f3854]">
                            {Number(line.retained_amount_ht ?? line.retained_amount ?? 0).toLocaleString('fr-FR', { minimumFractionDigits: 2 })} €
                          </td>
                          <td className="py-2.5 px-3.5">
                            <div className="flex flex-wrap gap-1">
                              {(line.piece_numbers || []).map((num) => (
                                <span
                                  key={num}
                                  className="px-1.5 py-0.2 rounded bg-sky-50 text-[#0f3854] font-mono text-[10px] font-bold"
                                >
                                  P.{num}
                                </span>
                              ))}
                            </div>
                          </td>
                          <td className="py-2.5 px-3.5 text-right whitespace-nowrap space-x-1">
                            <button
                              type="button"
                              onClick={() => {
                                setEditingDamageId(line.id);
                                setDmgCategory(line.category as any);
                                setDmgLabel(line.label);
                                setDmgClaimed(String(line.claimed_amount_ht ?? line.claimed_amount ?? ''));
                                setDmgRetained(String(line.retained_amount_ht ?? line.retained_amount ?? ''));
                                setDmgNotes(line.notes || line.comment || '');
                                setDmgSelectedPieces(line.piece_numbers || []);
                                setShowAddDamageLine(true);
                              }}
                              className="text-slate-400 hover:text-slate-700 p-1"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={async () => {
                                await api.deleteDamageLine(line.id);
                                loadData();
                              }}
                              className="text-slate-400 hover:text-rose-600 p-1"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                  {damageLines.length > 0 && (
                    <tfoot>
                      <tr className="bg-slate-50/80 border-t-2 border-slate-200 font-extrabold text-xs">
                        <td colSpan={2} className="py-3 px-3.5 text-slate-800">TOTAL</td>
                        <td className="py-3 px-3.5 text-right text-slate-700">
                          {totalClaimedHT.toLocaleString('fr-FR', { minimumFractionDigits: 2 })} €
                        </td>
                        <td className="py-3 px-3.5 text-right text-[#0f3854] text-sm">
                          {totalRetainedHT.toLocaleString('fr-FR', { minimumFractionDigits: 2 })} €
                        </td>
                        <td colSpan={2}></td>
                      </tr>
                    </tfoot>
                  )}
                </table>
              </div>

              {renderVoletDropzone('prejudice', 'Devis, factures, justificatifs de chiffrage')}
              {renderPieceTable(docsPrejudice, 'Aucun devis ou facture déposé.')}
            </div>
          )}

          {/* =====================================================================
              VOLET 6 : 06. RAPPORTS ÉMIS
             ===================================================================== */}
          {activeVolet === 'rapports' && (
            <div className="space-y-5">
              {/* STUDIO IA DE CO-RÉDACTION VP EXPERTISE */}
              <ReportAIStudioPanel
                mission={mission}
                activeDeliverableType={delivType}
                onApplyToWordStudio={async (draft) => {
                  setDelivType(draft.deliverable_type);
                  setReportFacts(draft.section_facts);
                  setReportObs(draft.section_observations);
                  setReportAnalysis(draft.section_analysis);
                  setReportConc(draft.section_conclusions);
                  if (!delivSubject) {
                    await loadDeliverableDefaults(draft.deliverable_type);
                  }
                  setDelivFactsText(draft.section_facts);
                  setDelivObsText(draft.section_observations);
                  setDelivAnalysisText(draft.section_analysis);
                  setDelivConclusionText(draft.section_conclusions);
                  showToast('Brouillon IA injecté dans le Studio Word ci-dessous !');
                }}
                onDataChanged={async () => {
                  await loadData();
                  onDataChanged?.();
                }}
              />

              {/* CARTE 1 : PRÉPARER UN COURRIER OU RAPPORT WORD (.docx) PRÊT POUR MICROSOFT WORD */}
              <div className="bg-white rounded-2xl border border-[#0f3854]/20 shadow-2xs p-6 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h2 className="text-base font-bold text-slate-900 flex items-center space-x-2">
                      <FileText className="w-4 h-4 text-[#0f3854]" />
                      <span>Préparer un courrier ou rapport Word (.docx)</span>
                    </h2>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Vos modèles officiels VP Expertise (Chartes Courrier & Rapport + Signature), pré-remplis depuis la Fiche de présentation. Vous finalisez librement dans Word ensuite.
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={delivGenerating}
                      onClick={() => handleGenerateDeliverableDocx(false)}
                      className="px-3.5 py-2 bg-[#0f3854] hover:bg-[#16496d] text-white rounded-xl text-xs font-bold inline-flex items-center space-x-1.5 shadow-2xs disabled:opacity-50 cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>{delivGenerating ? 'Génération...' : 'Télécharger Word (.docx)'}</span>
                    </button>
                    <button
                      type="button"
                      disabled={delivGenerating}
                      onClick={() => handleGenerateDeliverableDocx(true)}
                      className="px-3 py-2 bg-emerald-700 hover:bg-emerald-800 text-white rounded-xl text-xs font-bold inline-flex items-center space-x-1.5 shadow-2xs disabled:opacity-50 cursor-pointer"
                      title="Télécharge le Word ET l'archive automatiquement dans Rapports & Courriers"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>Télécharger + Archiver</span>
                    </button>
                  </div>
                </div>

                {/* Checklist d'aide intelligente : tout ce qui va être injecté automatiquement */}
                <div className="flex flex-wrap items-center gap-2 text-[11px]">
                  <span className="px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-800 border border-emerald-200 font-semibold">
                    ✓ Fiche de présentation prête ({mission.code})
                  </span>
                  {(mission.attendees || []).length > 0 ? (
                    <span className="px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-800 border border-emerald-200 font-semibold">
                      ✓ {(mission.attendees || []).length} présent(s) (tableau 3 cols)
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setActiveVolet('constatations')}
                      className="px-2.5 py-1 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-200 font-semibold cursor-pointer"
                    >
                      ⚠ 0 présent — Scanner l'émargement →
                    </button>
                  )}
                  {allPhotos.filter((p: any) => p.is_selected_for_report).length > 0 ? (
                    <span className="px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-800 border border-emerald-200 font-semibold">
                      ✓ {allPhotos.filter((p: any) => p.is_selected_for_report).length} photo(s) en grille 2 cols
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setActiveVolet('constatations')}
                      className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 font-medium cursor-pointer"
                    >
                      + Choisir des photos (Volet 03) →
                    </button>
                  )}
                </div>

                {/* Sélecteur priorisé par étape réelle du dossier */}
                <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 text-xs bg-slate-50 p-3 rounded-xl border border-slate-200/80">
                  <div className="space-y-1.5">
                    <span className="font-bold text-slate-500 uppercase text-[10px] tracking-wider">1. Ouvrir & Convoquer</span>
                    <div className="flex flex-wrap gap-1.5">
                      {([
                        { id: 'mise_en_cause', label: 'Mise en cause' },
                        { id: 'convocation', label: 'Convocation' },
                        { id: 'mec_convocation', label: 'MEC + Convocation' },
                      ] as const).map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => loadDeliverableDefaults(item.id)}
                          className={`px-2.5 py-1.5 rounded-lg font-bold border transition-all cursor-pointer ${
                            delivType === item.id
                              ? 'bg-[#0f3854] text-white border-[#0f3854]'
                              : 'bg-white text-slate-700 border-slate-200 hover:border-[#0f3854]'
                          }`}
                        >
                          {item.label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <span className="font-bold text-[#0f3854] uppercase text-[10px] tracking-wider">2. Après visite & Suivi</span>
                    <div className="flex flex-wrap gap-1.5">
                      {([
                        { id: 'constatations', label: 'Constatations' },
                        { id: 'note_situation', label: 'Note de situation' },
                        { id: 'courrier_position', label: 'Courrier de position' },
                      ] as const).map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => loadDeliverableDefaults(item.id)}
                          className={`px-2.5 py-1.5 rounded-lg font-bold border transition-all cursor-pointer ${
                            delivType === item.id
                              ? 'bg-[#0f3854] text-white border-[#0f3854]'
                              : 'bg-white text-slate-700 border-slate-200 hover:border-[#0f3854]'
                          }`}
                        >
                          {item.label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <span className="font-bold text-slate-500 uppercase text-[10px] tracking-wider">3. Clôture / Sur pièces</span>
                    <div className="flex flex-wrap gap-1.5">
                      {([
                        { id: 'rapport_ead', label: 'Rapport d’EAD (Sur pièces)' },
                        { id: 'note_technique', label: 'Note technique' },
                      ] as const).map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => loadDeliverableDefaults(item.id)}
                          className={`px-2.5 py-1.5 rounded-lg font-bold border transition-all cursor-pointer ${
                            delivType === item.id
                              ? 'bg-[#0f3854] text-white border-[#0f3854]'
                              : 'bg-white text-slate-700 border-slate-200 hover:border-[#0f3854]'
                          }`}
                        >
                          {item.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Champs adaptés selon Courrier vs Rapport */}
                {(['mise_en_cause', 'convocation', 'mec_convocation', 'courrier_position'] as string[]).includes(delivType) ? (
                  <div className="space-y-3 text-xs">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="block font-semibold text-slate-700 mb-1">Objet du courrier</label>
                        <input
                          type="text"
                          value={delivSubject}
                          onChange={(e) => setDelivSubject(e.target.value)}
                          className="w-full rounded-lg border-slate-300 p-2 border bg-white font-semibold"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-700 mb-1">Date du courrier</label>
                        <input
                          type="date"
                          value={delivDate}
                          onChange={(e) => setDelivDate(e.target.value)}
                          className="w-full rounded-lg border-slate-300 p-2 border bg-white"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-700 mb-1">Email destinataire</label>
                        <input
                          type="email"
                          value={delivRecipientEmail}
                          onChange={(e) => setDelivRecipientEmail(e.target.value)}
                          placeholder="ex: corinne.berthelier@reseau.sncf.fr"
                          className="w-full rounded-lg border-slate-300 p-2 border bg-white"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block font-semibold text-slate-700 mb-1">Destinataire (bloc adresse)</label>
                        <textarea
                          rows={3}
                          value={delivRecipient}
                          onChange={(e) => setDelivRecipient(e.target.value)}
                          className="w-full rounded-lg border-slate-300 p-2 border bg-slate-50 focus:bg-white"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-700 mb-1">Copie : (emails séparés par ligne)</label>
                        <textarea
                          rows={3}
                          value={delivCopyEmails}
                          onChange={(e) => setDelivCopyEmails(e.target.value)}
                          placeholder="emails en copie..."
                          className="w-full rounded-lg border-slate-300 p-2 border bg-slate-50 focus:bg-white"
                        />
                      </div>
                    </div>

                    {(delivType === 'convocation' || delivType === 'mec_convocation') && (
                      <div className="p-3 rounded-xl bg-amber-50/70 border border-amber-200 grid grid-cols-1 sm:grid-cols-4 gap-2.5 items-end">
                        <div>
                          <label className="block font-bold text-amber-950 mb-1">Date réunion</label>
                          <input
                            type="date"
                            value={delivMeetingDate}
                            onChange={(e) => setDelivMeetingDate(e.target.value)}
                            className="w-full rounded-lg border-amber-200 p-1.5 border bg-white"
                          />
                        </div>
                        <div>
                          <label className="block font-bold text-amber-950 mb-1">Heure</label>
                          <input
                            type="text"
                            value={delivMeetingTime}
                            onChange={(e) => setDelivMeetingTime(e.target.value)}
                            placeholder="10h00"
                            className="w-full rounded-lg border-amber-200 p-1.5 border bg-white"
                          />
                        </div>
                        <div>
                          <label className="block font-bold text-amber-950 mb-1">Lieu / Adresse</label>
                          <input
                            type="text"
                            value={delivMeetingPlace}
                            onChange={(e) => setDelivMeetingPlace(e.target.value)}
                            placeholder="Ateliers / Adresse complète"
                            className="w-full rounded-lg border-amber-200 p-1.5 border bg-white"
                          />
                        </div>
                        <label className="flex items-center space-x-2 py-1.5 px-2 bg-white rounded-lg border border-amber-200 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={delivIncludeEpi}
                            onChange={(e) => setDelivIncludeEpi(e.target.checked)}
                          />
                          <span className="font-semibold text-amber-950">Rappel EPI (casque, gilet...)</span>
                        </label>
                      </div>
                    )}

                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <label className="font-semibold text-slate-700">Corps du courrier (pré-rempli — modifiable avant Word)</label>
                        <button
                          type="button"
                          onClick={() => loadDeliverableDefaults(delivType)}
                          className="text-[11px] text-[#0f3854] hover:underline font-semibold"
                        >
                          ↻ Recharger le texte type
                        </button>
                      </div>
                      <textarea
                        rows={7}
                        value={delivBodyText}
                        onChange={(e) => setDelivBodyText(e.target.value)}
                        className="w-full rounded-xl border-slate-300 p-2.5 border bg-slate-50 focus:bg-white leading-relaxed"
                      />
                    </div>
                  </div>
                ) : (
                  <div className="space-y-3 text-xs">
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-end">
                      <div>
                        <label className="block font-semibold text-slate-700 mb-1">Date du document</label>
                        <input
                          type="date"
                          value={delivDate}
                          onChange={(e) => setDelivDate(e.target.value)}
                          className="w-full rounded-lg border-slate-300 p-2 border bg-white"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-700 mb-1">Posture de convocation</label>
                        <select
                          value={delivPosture}
                          onChange={(e) => {
                            const p = e.target.value as any;
                            setDelivPosture(p);
                            loadDeliverableDefaults(delivType, p);
                          }}
                          className="w-full rounded-lg border-slate-300 p-2 border bg-white font-semibold"
                        >
                          <option value="convoque">À notre initiative (Je convoque)</option>
                          <option value="convoquee">Sur convocation de...</option>
                          <option value="spontanee">Présence spontanée</option>
                        </select>
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-700 mb-1">Lieu / Site des constatations</label>
                        <input
                          type="text"
                          value={delivMeetingPlace}
                          onChange={(e) => setDelivMeetingPlace(e.target.value)}
                          placeholder="Site / Ville / Adresse"
                          className="w-full rounded-lg border-slate-300 p-2 border bg-white"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-700 mb-1">
                          {delivPosture === 'convoquee' ? 'Convoquée par' : 'Co-signataire (facultatif)'}
                        </label>
                        {delivPosture === 'convoquee' ? (
                          <input
                            type="text"
                            value={delivCaller}
                            onChange={(e) => setDelivCaller(e.target.value)}
                            placeholder="ex: VERALLIA / Confrère"
                            className="w-full rounded-lg border-amber-300 p-2 border bg-amber-50/40"
                          />
                        ) : (
                          <input
                            type="text"
                            value={delivCoSigner}
                            onChange={(e) => setDelivCoSigner(e.target.value)}
                            placeholder="ex: Alexandre Popineau"
                            className="w-full rounded-lg border-slate-300 p-2 border bg-white"
                          />
                        )}
                      </div>
                    </div>

                    {delivPosture === 'convoquee' && (
                      <div className="max-w-xs">
                        <label className="block font-semibold text-slate-700 mb-1">Co-signataire (facultatif)</label>
                        <input
                          type="text"
                          value={delivCoSigner}
                          onChange={(e) => setDelivCoSigner(e.target.value)}
                          placeholder="ex: Alexandre Popineau"
                          className="w-full rounded-lg border-slate-300 p-2 border bg-white"
                        />
                      </div>
                    )}

                    {/* Options grille photos 2 cols + tableau préjudice */}
                    <div className="flex flex-wrap items-center gap-3 p-2.5 rounded-xl bg-emerald-50/60 border border-emerald-200">
                      <label className="flex items-center space-x-2 cursor-pointer font-semibold text-emerald-950">
                        <input
                          type="checkbox"
                          checked={delivIncludePhotos}
                          onChange={(e) => setDelivIncludePhotos(e.target.checked)}
                        />
                        <span>
                          Inclure la grille 2 colonnes des photos cochées ({allPhotos.filter((p: any) => p.is_selected_for_report).length} / {allPhotos.length})
                        </span>
                      </label>
                      <label className="flex items-center space-x-2 cursor-pointer font-semibold text-emerald-950">
                        <input
                          type="checkbox"
                          checked={delivIncludeDamages}
                          onChange={(e) => setDelivIncludeDamages(e.target.checked)}
                        />
                        <span>
                          Inclure le tableau Comptes du préjudice ({damageLines.length} lignes)
                        </span>
                      </label>
                      <span className="text-[11px] text-slate-600 ml-auto">
                        Tableau Présents (3 cols) : <strong>{(mission.attendees || []).length}</strong> participant(s)
                      </span>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      <div>
                        <label className="block font-semibold text-slate-700 mb-1">1. Circonstances / Faits (pré-rempli Fiche de présentation)</label>
                        <textarea
                          rows={3}
                          value={delivFactsText}
                          onChange={(e) => setDelivFactsText(e.target.value)}
                          className="w-full rounded-lg border-slate-200 p-2 border bg-slate-50 focus:bg-white"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-700 mb-1">2. Constatations matérielles (vos notes nettoyées)</label>
                        <textarea
                          rows={3}
                          value={delivObsText}
                          onChange={(e) => setDelivObsText(e.target.value)}
                          className="w-full rounded-lg border-slate-200 p-2 border bg-slate-50 focus:bg-white"
                        />
                      </div>
                    </div>

                    <div>
                      <button
                        type="button"
                        onClick={() => setShowDelivAdvanced(!showDelivAdvanced)}
                        className="text-[11px] font-semibold text-[#0f3854] hover:underline cursor-pointer"
                      >
                        {showDelivAdvanced ? '▾ Masquer Analyse / Préjudice / Conclusion' : '▸ Ajuster Analyse / Préjudice / Conclusion avant export (facultatif)'}
                      </button>
                      {showDelivAdvanced && (
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mt-2 pt-2 border-t border-slate-100">
                          <div>
                            <label className="block font-semibold text-slate-700 mb-1">Analyse / Discussion (à compléter librement dans Word)</label>
                            <textarea
                              rows={3}
                              value={delivAnalysisText}
                              onChange={(e) => setDelivAnalysisText(e.target.value)}
                              className="w-full rounded-lg border-slate-200 p-2 border bg-slate-50 focus:bg-white"
                            />
                          </div>
                          <div>
                            <label className="block font-semibold text-slate-700 mb-1">Conclusion</label>
                            <textarea
                              rows={3}
                              value={delivConclusionText}
                              onChange={(e) => setDelivConclusionText(e.target.value)}
                              className="w-full rounded-lg border-slate-200 p-2 border bg-slate-50 focus:bg-white"
                            />
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                )}

                <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center justify-end gap-2">
                  <button
                    type="button"
                    disabled={delivGenerating}
                    onClick={() => handleGenerateDeliverableDocx(false)}
                    className="px-4 py-2 bg-[#0f3854] hover:bg-[#16496d] text-white rounded-xl text-xs font-bold inline-flex items-center space-x-1.5 shadow-2xs disabled:opacity-50 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>{delivGenerating ? 'Génération...' : 'Télécharger Word (.docx)'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={delivGenerating}
                    onClick={() => handleGenerateDeliverableDocx(true)}
                    className="px-3.5 py-2 bg-emerald-700 hover:bg-emerald-800 text-white rounded-xl text-xs font-bold inline-flex items-center space-x-1.5 shadow-2xs disabled:opacity-50 cursor-pointer"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>Télécharger + Archiver</span>
                  </button>
                </div>
              </div>

              {/* CARTE 2 : ARCHIVE DES RAPPORTS DIFFUSÉS & PACKAGES AVOCATS (.ZIP) */}
              <div className="bg-white rounded-2xl border border-slate-200/90 shadow-2xs p-6 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-bold text-slate-900">
                    Rapports diffusés & Packages Avocats (.zip)
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Téléchargez en 1 clic le rapport et ses pièces jointes numérotées, même des années plus tard.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowDraftEditor(!showDraftEditor)}
                    className="px-3 py-1.5 border border-slate-200 text-slate-700 hover:bg-slate-50 rounded-lg text-xs font-semibold"
                  >
                    {showDraftEditor ? 'Masquer notes détaillées' : 'Éditer analyse & conclusions'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowAddIssuedReport(!showAddIssuedReport)}
                    className="px-3.5 py-1.5 bg-[#0f3854] text-white rounded-lg text-xs font-bold"
                  >
                    + Archiver un rapport
                  </button>
                </div>
              </div>

              {showAddIssuedReport && (
                <form
                  onSubmit={handleCreateIssuedReport}
                  className="p-4 bg-slate-50 rounded-xl border border-slate-200 space-y-3 text-xs"
                >
                  <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Type *</label>
                      <select
                        value={repType}
                        onChange={(e: any) => setRepType(e.target.value)}
                        className="w-full rounded-lg border-slate-300 p-2 border bg-white font-semibold"
                      >
                        <option value="preliminaire">Préliminaire</option>
                        <option value="intermediaire">D'étape / Intermédiaire</option>
                        <option value="final">Définitif / Clôture</option>
                        <option value="note_synthese">Note technique</option>
                      </select>
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block font-semibold text-slate-700 mb-1">Titre du rapport *</label>
                      <input
                        type="text"
                        value={repTitle}
                        onChange={(e) => setRepTitle(e.target.value)}
                        placeholder="ex: Rapport d'étape suite à la visite contradictoire"
                        required
                        className="w-full rounded-lg border-slate-300 p-2 border bg-white font-semibold"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Date d'envoi *</label>
                      <input
                        type="date"
                        value={repDate}
                        onChange={(e) => setRepDate(e.target.value)}
                        required
                        className="w-full rounded-lg border-slate-300 p-2 border bg-white"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Destinataires</label>
                      <input
                        type="text"
                        value={repRecipient}
                        onChange={(e) => setRepRecipient(e.target.value)}
                        placeholder={`ex: ${mission.insurance_client}`}
                        className="w-full rounded-lg border-slate-300 p-2 border bg-white"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Fichier (Word ou PDF)</label>
                      <input
                        type="file"
                        accept=".pdf,.doc,.docx"
                        onChange={(e) => setRepFile(e.target.files ? e.target.files[0] : null)}
                        className="w-full text-xs text-slate-600 file:mr-2 file:py-1 file:px-2.5 file:rounded-md file:border-0 file:text-xs file:font-semibold file:bg-white file:text-[#0f3854]"
                      />
                    </div>
                  </div>

                  {allDocuments.length > 0 && (
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">
                        Cocher les Pièces jointes à ce package :
                      </label>
                      <div className="flex flex-wrap gap-1.5">
                        {allDocuments.map((d) => {
                          const pNum = d.piece_number || 0;
                          if (!pNum) return null;
                          const selected = repSelectedPieces.includes(pNum);
                          return (
                            <button
                              key={d.id}
                              type="button"
                              onClick={() =>
                                setRepSelectedPieces((prev) =>
                                  prev.includes(pNum) ? prev.filter((x) => x !== pNum) : [...prev, pNum]
                                )
                              }
                              className={`px-2 py-0.5 rounded text-[11px] font-semibold border ${
                                selected
                                  ? 'bg-[#0f3854] text-white border-[#0f3854]'
                                  : 'bg-white text-slate-600 border-slate-300 hover:bg-slate-100'
                              }`}
                            >
                              Pièce {pNum}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  <div className="flex justify-end space-x-2">
                    <button
                      type="button"
                      onClick={() => setShowAddIssuedReport(false)}
                      className="px-3 py-1.5 border border-slate-300 rounded-lg bg-white"
                    >
                      Annuler
                    </button>
                    <button
                      type="submit"
                      disabled={submittingReportPkg}
                      className="px-4 py-1.5 bg-[#0f3854] text-white rounded-lg font-semibold"
                    >
                      {submittingReportPkg ? '...' : 'Archiver'}
                    </button>
                  </div>
                </form>
              )}

              {issuedReports.length === 0 ? (
                <p className="py-8 text-center text-xs text-slate-400 bg-slate-50/50 rounded-xl">
                  Aucun rapport diffusé archivé.
                </p>
              ) : (
                <div className="space-y-3">
                  {issuedReports.map((rep) => (
                    <div
                      key={rep.id}
                      className="p-4 rounded-xl border border-slate-200/90 bg-slate-50/40 hover:bg-white transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-2xs"
                    >
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="px-2 py-0.2 rounded text-[10px] font-bold uppercase bg-[#0f3854]/10 text-[#0f3854]">
                            {rep.report_type}
                          </span>
                          <span className="text-xs text-slate-500 font-mono">
                            Envoyé le {((rep.sent_date || rep.issued_date || '')).split('-').reverse().join('/')}
                          </span>
                          {rep.recipient && (
                            <span className="text-xs text-slate-500">• {rep.recipient}</span>
                          )}
                        </div>
                        <h3 className="text-sm font-bold text-slate-900">{rep.title}</h3>
                        <div className="flex flex-wrap items-center gap-1 pt-0.5">
                          {(rep.attached_piece_numbers || []).map((num) => (
                            <span
                              key={num}
                              className="px-1.5 py-0.2 rounded bg-white border border-slate-200 text-[10px] font-bold text-[#0f3854]"
                            >
                              P.{num}
                            </span>
                          ))}
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() =>
                            triggerDownloadWithCloudRestore(
                              `/api/issued-reports/${rep.id}/package-zip`,
                              `${mission.code}_Package_Rapport.zip`,
                              [
                                rep.filename,
                                ...allDocuments
                                  .filter((d) => !rep.attached_piece_numbers?.length || (d.piece_number && rep.attached_piece_numbers.includes(d.piece_number)))
                                  .map((d) => d.filename),
                              ]
                            )
                          }
                          className="px-3 py-1.5 bg-[#0f3854] hover:bg-[#16496d] text-white rounded-lg text-xs font-bold inline-flex items-center space-x-1.5 shadow-2xs cursor-pointer"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>Package Avocat (.zip)</span>
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            await api.deleteIssuedReport(rep.id);
                            loadData();
                          }}
                          className="p-1.5 text-slate-400 hover:text-rose-600"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Trame de rapport Word */}
              {showDraftEditor && (
                <div className="pt-4 border-t border-slate-200 space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-bold text-slate-900">Trame de rapport Word</h3>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={handleSaveReportDraft}
                        className="px-3 py-1.5 bg-slate-800 text-white rounded-lg text-xs font-semibold"
                      >
                        Sauvegarder
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          triggerDownloadWithCloudRestore(
                            `/api/missions/${mission.id}/report-docx`,
                            `Projet_Rapport_${mission.code}.docx`,
                            allPhotos.filter((p: any) => p.is_selected_for_report).map((p: any) => p.filename)
                          )
                        }
                        className="px-3 py-1.5 bg-[#0f3854] text-white rounded-lg text-xs font-bold inline-flex items-center space-x-1 cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>Télécharger Word (.docx)</span>
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">1. Faits & Contexte</label>
                      <textarea
                        rows={3}
                        value={reportFacts}
                        onChange={(e) => setReportFacts(e.target.value)}
                        className="w-full rounded-lg border-slate-200 p-2 border bg-slate-50 focus:bg-white"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">2. Constatations</label>
                      <textarea
                        rows={3}
                        value={reportObs}
                        onChange={(e) => setReportObs(e.target.value)}
                        className="w-full rounded-lg border-slate-200 p-2 border bg-slate-50 focus:bg-white"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">3. Analyse & Causes</label>
                      <textarea
                        rows={3}
                        value={reportAnalysis}
                        onChange={(e) => setReportAnalysis(e.target.value)}
                        className="w-full rounded-lg border-slate-200 p-2 border bg-slate-50 focus:bg-white"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">4. Chiffrage & Conclusions</label>
                      <textarea
                        rows={3}
                        value={reportConc}
                        onChange={(e) => setReportConc(e.target.value)}
                        className="w-full rounded-lg border-slate-200 p-2 border bg-slate-50 focus:bg-white"
                      />
                    </div>
                  </div>
                </div>
              )}
              </div>
            </div>
          )}
        </section>
      </div>

      {/* Modal de prévisualisation immédiate de document (sans téléchargement parasite) */}
      {previewDoc && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-3 sm:p-6 overflow-y-auto">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-4xl w-full flex flex-col max-h-[92vh] overflow-hidden">
            {/* Header modal */}
            <div className="p-4 border-b border-slate-200 flex items-center justify-between bg-slate-50/80">
              <div className="flex items-center space-x-2.5 min-w-0 pr-3">
                <span className="font-mono text-xs font-bold text-[#0f3854] bg-[#0f3854]/10 px-2.5 py-1 rounded-lg">
                  Pièce {previewDoc.piece_number || '—'}
                </span>
                <div className="min-w-0">
                  <h3 className="text-sm font-bold text-slate-900 truncate">
                    {previewDoc.original_name}
                  </h3>
                  {previewDoc.caption && (
                    <p className="text-xs text-slate-500 truncate">{previewDoc.caption}</p>
                  )}
                </div>
              </div>
              <div className="flex items-center space-x-2 shrink-0">
                <a
                  href={previewDocUrl || `/uploads/${previewDoc.filename}`}
                  target="_blank"
                  rel="noreferrer"
                  className="px-2.5 py-1 bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 rounded-lg text-xs font-semibold inline-flex items-center space-x-1 transition-colors"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Nouvel onglet</span>
                </a>
                <a
                  href={previewDocUrl || `/uploads/${previewDoc.filename}`}
                  download={previewDoc.original_name}
                  className="px-2.5 py-1 bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 rounded-lg text-xs font-semibold inline-flex items-center space-x-1 transition-colors"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Télécharger</span>
                </a>
                <button
                  type="button"
                  onClick={() => setPreviewDoc(null)}
                  className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg hover:bg-slate-100 transition-colors"
                  title="Fermer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* Viewer content */}
            <div className="flex-1 p-2 sm:p-4 bg-slate-100/60 overflow-auto flex items-center justify-center min-h-[400px]">
              {previewDoc.mime_type?.startsWith('image/') || /\.(jpe?g|png|webp|gif)$/i.test(previewDoc.filename) ? (
                <img
                  src={previewDocUrl || `/uploads/${previewDoc.filename}`}
                  alt={previewDoc.original_name}
                  className="max-h-[75vh] w-auto max-w-full object-contain rounded-lg shadow-sm border border-slate-200 bg-white"
                />
              ) : previewDoc.mime_type === 'application/pdf' || /\.pdf$/i.test(previewDoc.filename) ? (
                <iframe
                  src={previewDocUrl || `/uploads/${previewDoc.filename}`}
                  title={previewDoc.original_name}
                  className="w-full h-[75vh] rounded-lg border border-slate-200 bg-white"
                />
              ) : (
                <div className="text-center p-8 bg-white rounded-xl border border-slate-200 space-y-3">
                  <FileText className="w-12 h-12 text-[#0f3854] mx-auto opacity-70" />
                  <p className="text-xs text-slate-600">
                    Ce format de fichier ({previewDoc.original_name.split('.').pop()?.toUpperCase()}) n'est pas visualisable directement dans le navigateur.
                  </p>
                  <a
                    href={previewDocUrl || `/uploads/${previewDoc.filename}`}
                    download={previewDoc.original_name}
                    className="inline-flex items-center space-x-1.5 px-4 py-2 bg-[#0f3854] text-white rounded-lg text-xs font-semibold"
                  >
                    <Download className="w-4 h-4" />
                    <span>Télécharger pour l'ouvrir sur votre Mac</span>
                  </a>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Modal d'édition directe d'une facture (adresse client, objet, lignes) */}
      <EditInvoiceModal
        invoice={editingInvoice}
        onClose={() => setEditingInvoice(null)}
        onSave={handleSaveEditedInvoice}
      />
    </div>
  );
};
