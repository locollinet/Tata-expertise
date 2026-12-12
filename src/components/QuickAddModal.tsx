import React, { useState, useMemo, useEffect, useRef } from 'react';
import {
  X,
  Clock,
  Receipt,
  Check,
  AlertCircle,
  Camera,
  Users,
  Search,
  Archive,
  Pencil,
  ChevronDown,
  Plus,
  Copy,
  Trash2,
  Paperclip,
  Car,
  Layers,
  GitFork,
  Ticket,
} from 'lucide-react';
import { Mission, Activity, Expense, ACTIVITY_CATEGORY_LABELS, ActivityCategory } from '@shared/types.js';
import { QUICK_HOURS_PRESETS } from '@shared/hoursPresets.js';
import { api } from '../api.js';
import { syncFileToLocalMacFolder, syncComptaFileToMac, mirrorEvidenceToFirestore } from '../utils/localFolderSync.js';
import { uploadFileToCloudStorage } from '../utils/storageSync.js';
import { compressPhotoForUpload } from '../utils/imageCompression.js';
import {
  scheduleAutoSyncToFirestore,
  flushPendingSyncToFirestore,
  ensureServerHydratedBeforeWrite,
  observeServerSyncHeaders,
} from '../utils/firestoreSync.js';

interface QuickAddModalProps {
  isOpen: boolean;
  onClose: () => void;
  missions: Mission[];
  recentMissionIds?: string[];
  onSuccess: () => void;
  defaultMissionId?: string;
  defaultTab?: 'activity' | 'expense' | 'photo';
  editingActivity?: Activity | null;
  editingExpense?: Expense | null;
}

type ExpenseCategoryKey =
  | 'km'
  | 'train'
  | 'avion'
  | 'transport'
  | 'peage'
  | 'parking'
  | 'repas'
  | 'hotel'
  | 'taxi'
  | 'location_voiture'
  | 'autre';

interface BatchEntryRow {
  id: string;
  kind: 'activity' | 'expense';
  missionId: string;
  date: string;
  // Activity fields
  category: ActivityCategory;
  hours: string;
  notes: string;
  // Expense fields
  expCategory: ExpenseCategoryKey;
  expLabel: string;
  expQty: string;
  expUnitPrice: string;
  expVatRate: number;
  sncfCardApplied: boolean;
  sncfPaidAmount: string;
  receiptFile: File | null;
}

function getTodayLocalIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function makeRowId(): string {
  return `row-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

function parseFrNumber(raw: string): number {
  const n = parseFloat(String(raw || '').replace(/\s+/g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : 0;
}

function formatEur(val: number): string {
  return `${val.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
}

function formatHoursFr(val: number): string {
  const rounded = Math.round(val * 100) / 100;
  return rounded.toString().replace('.', ',');
}

const ACTIVITY_QUICK_CHIPS: Array<{ value: ActivityCategory; shortLabel: string; hint?: string }> = [
  { value: 'etude_documents', shortLabel: 'Étude / Gestion' },
  { value: 'expertise', shortLabel: 'Expertise' },
  { value: 'redaction', shortLabel: 'Rédaction' },
  { value: 'reunion_assureurs', shortLabel: 'Réunion assureurs' },
  { value: 'reunion_assure', shortLabel: 'Réunion assuré' },
  { value: 'deplacement', shortLabel: 'Déplacement', hint: 'taux trajet' },
];

const EXPENSE_DEFAULTS: Record<
  ExpenseCategoryKey,
  { label: string; vatRate: number; defaultUnitPrice?: string }
> = {
  km: { label: 'Frais kilométriques', vatRate: 0 },
  train: { label: 'Frais de déplacement (train)', vatRate: 0 },
  avion: { label: 'Frais de déplacement (avion)', vatRate: 0 },
  transport: { label: 'Frais de transport', vatRate: 0 },
  peage: { label: 'Péage', vatRate: 0.2 },
  parking: { label: 'Parking', vatRate: 0.2 },
  location_voiture: { label: 'Voiture de location', vatRate: 0.2 },
  repas: { label: 'Repas', vatRate: 0.1 },
  hotel: { label: 'Hôtel', vatRate: 0.1 },
  taxi: { label: 'Taxi', vatRate: 0.1 },
  autre: { label: 'Autre frais de mission', vatRate: 0.2 },
};

function computeSncfFullFare(paidAmount: number): number {
  if (!Number.isFinite(paidAmount) || paidAmount <= 0) return 0;
  return Math.round((paidAmount / 0.7) * 100) / 100;
}

function createDefaultRow(
  kind: 'activity' | 'expense',
  missionId: string,
  date: string,
  missionObj?: Mission | null,
  overrides?: Partial<BatchEntryRow>
): BatchEntryRow {
  const kmRate = String(missionObj?.custom_km_rate || 0.95);
  return {
    id: makeRowId(),
    kind,
    missionId,
    date,
    category: 'etude_documents',
    hours: '1',
    notes: '',
    expCategory: 'km',
    expLabel: 'Frais kilométriques',
    expQty: '',
    expUnitPrice: kmRate,
    expVatRate: 0,
    sncfCardApplied: false,
    sncfPaidAmount: '',
    receiptFile: null,
    ...overrides,
  };
}

interface MissionRowComboboxProps {
  value: string;
  missions: Mission[];
  quickMissions: Mission[];
  includeClosedMissions: boolean;
  allowCabinet: boolean;
  onChange: (nextMissionId: string) => void;
  hasError?: boolean;
}

const MissionRowCombobox: React.FC<MissionRowComboboxProps> = ({
  value,
  missions,
  quickMissions,
  includeClosedMissions,
  allowCabinet,
  onChange,
  hasError,
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');

  const selected = useMemo(
    () => (value === 'CABINET' ? null : missions.find((m) => m.id === value) || null),
    [missions, value]
  );

  const options = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      const quickIds = new Set(quickMissions.map((m) => m.id));
      const rest = missions.filter((m) => {
        if (quickIds.has(m.id)) return false;
        if (!includeClosedMissions && m.status === 'cloture' && m.id !== value) return false;
        return true;
      });
      return [...quickMissions, ...rest].slice(0, 28);
    }
    return missions
      .filter((m) => {
        if (!includeClosedMissions && m.status === 'cloture' && m.id !== value) return false;
        return (
          m.code.toLowerCase().includes(q) ||
          m.title.toLowerCase().includes(q) ||
          (m.insurance_client || '').toLowerCase().includes(q) ||
          (m.insured_party || '').toLowerCase().includes(q) ||
          (m.case_reference || '').toLowerCase().includes(q)
        );
      })
      .slice(0, 28);
  }, [missions, quickMissions, query, includeClosedMissions, value]);

  const displayText =
    value === 'CABINET'
      ? 'Cabinet — Frais généraux'
      : selected
        ? `${selected.code} — ${selected.title}`
        : '';

  return (
    <div className="relative w-full">
      <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
      <input
        type="text"
        value={open ? query : displayText}
        onFocus={() => {
          setOpen(true);
          setQuery('');
        }}
        onBlur={() => setTimeout(() => setOpen(false), 160)}
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            if (options.length > 0) {
              onChange(options[0].id);
              setQuery('');
              setOpen(false);
            }
          } else if (e.key === 'Escape') {
            setOpen(false);
          }
        }}
        placeholder="Rechercher un dossier (code, client, titre)…"
        className={`w-full text-xs rounded-lg pl-8 pr-7 py-1.5 bg-white border font-semibold text-slate-900 placeholder:font-normal truncate focus:outline-none focus:ring-1 ${
          hasError
            ? 'border-rose-400 focus:border-rose-500 focus:ring-rose-500'
            : 'border-slate-300 focus:border-[#0f3854] focus:ring-[#0f3854]'
        }`}
      />
      <ChevronDown className="w-3.5 h-3.5 text-slate-400 absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none" />

      {open && (
        <div className="absolute left-0 right-0 top-full mt-1 z-40 bg-white border border-slate-200 rounded-xl shadow-xl max-h-56 overflow-y-auto divide-y divide-slate-100">
          {allowCabinet &&
            (!query.trim() || 'cabinet depense generale frais generaux'.includes(query.trim().toLowerCase())) && (
              <button
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  onChange('CABINET');
                  setQuery('');
                  setOpen(false);
                }}
                className={`w-full text-left px-3 py-2 hover:bg-sky-50 text-xs font-semibold text-[#0f3854] cursor-pointer ${
                  value === 'CABINET' ? 'bg-sky-50' : ''
                }`}
              >
                Cabinet — Dépense générale (hors dossier)
              </button>
            )}
          {options.length === 0 ? (
            <div className="px-3 py-2.5 text-xs text-slate-400">
              Aucun dossier pour « {query} »
            </div>
          ) : (
            options.map((m) => (
              <button
                key={m.id}
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  onChange(m.id);
                  setQuery('');
                  setOpen(false);
                }}
                className={`w-full text-left px-3 py-2 hover:bg-sky-50 flex items-center justify-between gap-2 text-xs cursor-pointer ${
                  m.id === value ? 'bg-sky-50/80 font-bold text-[#0f3854]' : 'text-slate-800'
                }`}
              >
                <div className="min-w-0 truncate">
                  <span className="font-mono font-bold text-[#0f3854] mr-1.5">{m.code}</span>
                  <span className="truncate">{m.title}</span>
                  {m.status === 'cloture' && (
                    <span className="ml-1.5 text-[10px] font-semibold text-slate-500">· Clos</span>
                  )}
                </div>
                {m.insurance_client && (
                  <span className="text-[10px] text-slate-400 shrink-0">{m.insurance_client}</span>
                )}
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
};

export const QuickAddModal: React.FC<QuickAddModalProps> = ({
  isOpen,
  onClose,
  missions,
  recentMissionIds = [],
  onSuccess,
  defaultMissionId,
  defaultTab,
  editingActivity = null,
  editingExpense = null,
}) => {
  const isEditActivityMode = Boolean(editingActivity);
  const isEditExpenseMode = Boolean(editingExpense && !editingActivity);
  const isEditMode = isEditActivityMode || isEditExpenseMode;
  const [modalMode, setModalMode] = useState<'batch' | 'photo'>(defaultTab === 'photo' ? 'photo' : 'batch');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [infoBanner, setInfoBanner] = useState<string | null>(null);
  const [includeClosedMissions, setIncludeClosedMissions] = useState(false);

  // Batch multi-row state (Temps & Frais unifiés)
  const [defaultDate, setDefaultDate] = useState<string>(getTodayLocalIso);
  const [rows, setRows] = useState<BatchEntryRow[]>([]);
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});
  const [isFirstRowPristine, setIsFirstRowPristine] = useState<boolean>(true);
  const [draggingReceiptRowId, setDraggingReceiptRowId] = useState<string | null>(null);

  // Edit single activity state
  const [editMissionId, setEditMissionId] = useState(() => editingActivity?.mission_id || '');
  const [editDate, setEditDate] = useState(() => editingActivity?.date || getTodayLocalIso());
  const [editCategory, setEditCategory] = useState<ActivityCategory>(
    () => (editingActivity?.category as ActivityCategory) || 'etude_documents'
  );
  const [editHours, setEditHours] = useState(() =>
    editingActivity?.hours !== undefined ? String(editingActivity.hours) : '1'
  );
  const [editNotes, setEditNotes] = useState(() => editingActivity?.notes || '');

  // Edit single expense state
  const [editExpMissionId, setEditExpMissionId] = useState(() => editingExpense?.mission_id || '');
  const [editExpDate, setEditExpDate] = useState(() => editingExpense?.date || getTodayLocalIso());
  const [editExpCategory, setEditExpCategory] = useState<ExpenseCategoryKey>(
    () => (editingExpense?.category as ExpenseCategoryKey) || 'train'
  );
  const [editExpLabel, setEditExpLabel] = useState(() => editingExpense?.label || '');
  const [editExpQty, setEditExpQty] = useState(() =>
    editingExpense?.quantity !== undefined ? String(editingExpense.quantity) : '1'
  );
  const [editExpUnitPrice, setEditExpUnitPrice] = useState(() =>
    editingExpense?.unit_price !== undefined ? String(editingExpense.unit_price) : ''
  );
  const [editExpVatRate, setEditExpVatRate] = useState<number>(() =>
    typeof editingExpense?.vat_rate === 'number' && Number.isFinite(editingExpense.vat_rate)
      ? editingExpense.vat_rate
      : 0.2
  );
  const [editExpRefacturable, setEditExpRefacturable] = useState<boolean>(() =>
    editingExpense ? editingExpense.is_refacturable !== false && (editingExpense.is_refacturable as any) !== 0 : true
  );
  const [editExpSncfApplied, setEditExpSncfApplied] = useState<boolean>(() =>
    Boolean(editingExpense?.sncf_discount_applied)
  );
  const [editExpSncfPaid, setEditExpSncfPaid] = useState<string>(() =>
    editingExpense?.actual_cost_ttc && Number(editingExpense.actual_cost_ttc) > 0
      ? String(editingExpense.actual_cost_ttc)
      : ''
  );
  const [editExpReceiptFile, setEditExpReceiptFile] = useState<File | null>(null);
  const [editExpExistingReceipt, setEditExpExistingReceipt] = useState<{ filename: string; originalName: string } | null>(
    () =>
      editingExpense?.receipt_filename
        ? {
            filename: editingExpense.receipt_filename,
            originalName: editingExpense.receipt_original_name || editingExpense.receipt_filename,
          }
        : null
  );
  const [editExpRemoveReceipt, setEditExpRemoveReceipt] = useState<boolean>(false);

  // Split across 2 dossiers (shared between Edit Activity & Edit Expense)
  const [showSplitPanel, setShowSplitPanel] = useState(false);
  const [splitTargetMissionId, setSplitTargetMissionId] = useState('');
  const [splitKeepPercent, setSplitKeepPercent] = useState('50');

  // Photo terrain state
  const [photoMissionId, setPhotoMissionId] = useState('');
  const [photoDate, setPhotoDate] = useState(getTodayLocalIso);
  const [photoType, setPhotoType] = useState<'constat' | 'emargement' | 'justificatif'>('constat');
  const [photoCaption, setPhotoCaption] = useState('');
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [photoPreviewUrl, setPhotoPreviewUrl] = useState<string | null>(null);
  const [photoForReport, setPhotoForReport] = useState(true);
  const [photoCountSaved, setPhotoCountSaved] = useState(0);

  const wasOpenRef = useRef(false);
  const lastEditIdRef = useRef<string | null>(null);

  const missionById = useMemo(() => {
    const map = new Map<string, Mission>();
    for (const m of missions) map.set(m.id, m);
    return map;
  }, [missions]);

  const quickAccessMissions = useMemo(() => {
    const active = missions.filter((m) => m.status !== 'cloture');
    const byId = new Map(active.map((m) => [m.id, m]));
    const picked: Mission[] = [];
    const seen = new Set<string>();
    for (const id of recentMissionIds) {
      const found = byId.get(id);
      if (found && !seen.has(found.id)) {
        seen.add(found.id);
        picked.push(found);
        if (picked.length >= 4) break;
      }
    }
    for (const m of active) {
      if (picked.length >= 4) break;
      if (!seen.has(m.id)) {
        seen.add(m.id);
        picked.push(m);
      }
    }
    return picked;
  }, [missions, recentMissionIds]);

  const normalizeCategory = (raw?: string | null): ActivityCategory => {
    if (!raw) return 'etude_documents';
    if (raw === 'analyse' || raw === 'echanges_tel') return 'etude_documents';
    if (raw === 'visio') return 'reunion_assureurs';
    if (raw === 'reunion') return 'expertise';
    return raw as ActivityCategory;
  };

  const normalizeExpenseCategory = (raw?: string | null): ExpenseCategoryKey => {
    if (!raw) return 'autre';
    if (raw === 'peage_parking') return 'peage';
    const valid: ExpenseCategoryKey[] = [
      'km', 'train', 'avion', 'transport', 'peage', 'parking', 'repas', 'hotel', 'taxi', 'location_voiture', 'autre',
    ];
    return valid.includes(raw as ExpenseCategoryKey) ? (raw as ExpenseCategoryKey) : 'autre';
  };

  // Initialize state ONLY when modal opens or switches edited item
  useEffect(() => {
    const currentEditKey = editingActivity
      ? `act:${editingActivity.id}`
      : editingExpense
        ? `exp:${editingExpense.id}`
        : null;
    const justOpened = isOpen && !wasOpenRef.current;
    const switchedEditTarget = isOpen && currentEditKey !== lastEditIdRef.current;

    if (justOpened || switchedEditTarget) {
      const todayIso = getTodayLocalIso();
      setError(null);
      setInfoBanner(null);
      setRowErrors({});
      setPhotoCountSaved(0);
      setShowSplitPanel(false);
      setSplitTargetMissionId('');
      setSplitKeepPercent('50');

      if (editingActivity) {
        setModalMode('batch');
        const targetMission = missions.find(
          (m) =>
            m.id === editingActivity.mission_id ||
            m.code.toLowerCase() === (editingActivity.mission_code || '').toLowerCase()
        );
        setEditMissionId(targetMission?.id || editingActivity.mission_id);
        setIncludeClosedMissions(Boolean(targetMission?.status === 'cloture'));
        setEditDate(editingActivity.date || todayIso);
        setEditCategory(normalizeCategory(editingActivity.category));
        setEditHours(String(editingActivity.hours ?? 1));
        setEditNotes(editingActivity.notes || '');
      } else if (editingExpense) {
        setModalMode('batch');
        const targetMission = missions.find(
          (m) =>
            m.id === editingExpense.mission_id ||
            m.code.toLowerCase() === (editingExpense.mission_code || '').toLowerCase()
        );
        setEditExpMissionId(targetMission?.id || editingExpense.mission_id);
        setIncludeClosedMissions(Boolean(targetMission?.status === 'cloture'));
        setEditExpDate(editingExpense.date || todayIso);
        setEditExpCategory(normalizeExpenseCategory(editingExpense.category));
        setEditExpLabel(editingExpense.label || '');
        setEditExpQty(String(editingExpense.quantity ?? 1));
        setEditExpUnitPrice(String(editingExpense.unit_price ?? 0));
        setEditExpVatRate(
          typeof editingExpense.vat_rate === 'number' && Number.isFinite(editingExpense.vat_rate)
            ? editingExpense.vat_rate
            : editingExpense.total_ht > 0 && editingExpense.vat_amount > 0
              ? Math.round((editingExpense.vat_amount / editingExpense.total_ht) * 1000) / 1000
              : 0.2
        );
        setEditExpRefacturable(editingExpense.is_refacturable !== false && (editingExpense.is_refacturable as any) !== 0);
        const sncfOn = Boolean(editingExpense.sncf_discount_applied);
        setEditExpSncfApplied(sncfOn);
        setEditExpSncfPaid(
          editingExpense.actual_cost_ttc && Number(editingExpense.actual_cost_ttc) > 0
            ? String(editingExpense.actual_cost_ttc)
            : sncfOn
              ? String(Math.round(Number(editingExpense.unit_price || 0) * 0.7 * 100) / 100)
              : ''
        );
        setEditExpReceiptFile(null);
        setEditExpRemoveReceipt(false);
        setEditExpExistingReceipt(
          editingExpense.receipt_filename
            ? {
                filename: editingExpense.receipt_filename,
                originalName: editingExpense.receipt_original_name || editingExpense.receipt_filename,
              }
            : null
        );
      } else {
        const preferredMission = defaultMissionId
          ? missions.find(
              (m) => m.id === defaultMissionId || m.code.toLowerCase() === defaultMissionId.toLowerCase()
            )
          : null;
        const fallbackActive = missions.find((m) => m.status !== 'cloture') || missions[0];
        const resolvedMission = preferredMission || fallbackActive || null;
        const resolvedId = resolvedMission?.id || defaultMissionId || '';

        setModalMode(defaultTab === 'photo' ? 'photo' : 'batch');
        setIncludeClosedMissions(Boolean(preferredMission?.status === 'cloture'));
        setDefaultDate(todayIso);

        const initialKind: 'activity' | 'expense' = defaultTab === 'expense' ? 'expense' : 'activity';
        setRows([createDefaultRow(initialKind, resolvedId, todayIso, resolvedMission)]);
        setIsFirstRowPristine(true);

        setPhotoMissionId(resolvedId);
        setPhotoDate(todayIso);
        setPhotoType('constat');
        setPhotoCaption('');
        setPhotoFile(null);
        setPhotoPreviewUrl(null);
        setPhotoForReport(true);
      }
    }

    wasOpenRef.current = isOpen;
    lastEditIdRef.current = isOpen ? currentEditKey : null;
  }, [isOpen, defaultTab, defaultMissionId, editingActivity, editingExpense, missions]);

  // --- Computed totals per row & batch (must stay above early return for Rules of Hooks) ---
  const computeRowAmounts = (r: BatchEntryRow) => {
    const mObj = r.missionId !== 'CABINET' ? missionById.get(r.missionId) : null;
    if (r.kind === 'activity') {
      const rate =
        r.category === 'deplacement'
          ? mObj?.custom_travel_rate || 135
          : mObj?.custom_hourly_rate || 190;
      const hrs = parseFrNumber(r.hours);
      const ht = Math.round(hrs * rate * 100) / 100;
      return { rate, hrs, ht, tva: 0, ttc: Math.round(ht * 1.2 * 100) / 100 };
    }
    const qty = parseFrNumber(r.expQty);
    const unit = parseFrNumber(r.expUnitPrice);
    const ht = Math.round(qty * unit * 100) / 100;
    const tva = Math.round(ht * r.expVatRate * 100) / 100;
    const ttc = Math.round((ht + tva) * 100) / 100;
    return { rate: unit, hrs: 0, ht, tva, ttc };
  };

  const batchSummary = useMemo(() => {
    let totalHours = 0;
    let totalHT = 0;
    let activityCount = 0;
    let expenseCount = 0;
    const distinctMissions = new Set<string>();
    for (const r of rows) {
      if (r.missionId) distinctMissions.add(r.missionId);
      const calc = computeRowAmounts(r);
      totalHours += calc.hrs;
      totalHT += calc.ht;
      if (r.kind === 'activity') activityCount += 1;
      else expenseCount += 1;
    }
    return {
      rowCount: rows.length,
      missionCount: distinctMissions.size,
      totalHours: Math.round(totalHours * 100) / 100,
      totalHT: Math.round(totalHT * 100) / 100,
      activityCount,
      expenseCount,
    };
  }, [rows, missionById]);

  if (!isOpen) return null;

  // --- Batch Row helpers ---
  const updateRow = (rowId: string, updater: (r: BatchEntryRow) => BatchEntryRow) => {
    setIsFirstRowPristine(false);
    setRows((prev) => prev.map((r) => (r.id === rowId ? updater(r) : r)));
    setRowErrors((prev) => {
      if (!prev[rowId]) return prev;
      const next = { ...prev };
      delete next[rowId];
      return next;
    });
  };

  const handleRowKindChange = (rowId: string, nextKind: 'activity' | 'expense') => {
    updateRow(rowId, (r) => {
      let nextMissionId = r.missionId;
      if (nextKind === 'activity' && nextMissionId === 'CABINET') {
        const fallback = quickAccessMissions[0] || missions.find((m) => m.status !== 'cloture') || missions[0];
        nextMissionId = fallback?.id || '';
      }
      const mObj = nextMissionId !== 'CABINET' ? missionById.get(nextMissionId) : null;
      return {
        ...r,
        kind: nextKind,
        missionId: nextMissionId,
        expUnitPrice:
          nextKind === 'expense' && r.expCategory === 'km' && !r.expUnitPrice
            ? String(mObj?.custom_km_rate || 0.95)
            : r.expUnitPrice,
      };
    });
  };

  const handleRowMissionChange = (rowId: string, nextMissionId: string) => {
    updateRow(rowId, (r) => {
      if (nextMissionId === 'CABINET') {
        const wasKmOrDefault = r.expCategory === 'km';
        return {
          ...r,
          kind: 'expense',
          missionId: 'CABINET',
          expCategory: wasKmOrDefault ? 'autre' : r.expCategory,
          expLabel:
            wasKmOrDefault || !r.expLabel || r.expLabel === 'Frais kilométriques'
              ? 'Frais généraux cabinet'
              : r.expLabel,
          expQty: wasKmOrDefault ? '1' : r.expQty || '1',
          expUnitPrice: wasKmOrDefault ? '' : r.expUnitPrice,
          expVatRate: wasKmOrDefault ? EXPENSE_DEFAULTS.autre.vatRate : r.expVatRate,
        };
      }
      const mObj = missionById.get(nextMissionId) || null;
      const nextUnitPrice =
        r.kind === 'expense' && r.expCategory === 'km'
          ? String(mObj?.custom_km_rate || 0.95)
          : r.expUnitPrice;
      return {
        ...r,
        missionId: nextMissionId,
        expUnitPrice: nextUnitPrice,
      };
    });
  };

  const handleRowExpenseCategoryChange = (rowId: string, nextCat: ExpenseCategoryKey) => {
    updateRow(rowId, (r) => {
      const mObj = r.missionId !== 'CABINET' ? missionById.get(r.missionId) : null;
      const preset = EXPENSE_DEFAULTS[nextCat];
      const nextUnitPrice =
        nextCat === 'km'
          ? String(mObj?.custom_km_rate || 0.95)
          : preset.defaultUnitPrice || '';
      const nextQty = nextCat === 'km' ? '' : '1';
      const allowSncf = nextCat === 'train' || nextCat === 'transport';
      return {
        ...r,
        expCategory: nextCat,
        expLabel: preset.label,
        expVatRate: preset.vatRate,
        expUnitPrice: nextUnitPrice,
        expQty: nextQty,
        sncfCardApplied: allowSncf ? r.sncfCardApplied : false,
        sncfPaidAmount: allowSncf ? r.sncfPaidAmount : '',
      };
    });
  };

  const handleToggleRowSncfCard = (rowId: string) => {
    updateRow(rowId, (r) => {
      if (!r.sncfCardApplied) {
        const currentPaid = parseFrNumber(r.sncfPaidAmount || r.expUnitPrice);
        const fullFare = currentPaid > 0 ? computeSncfFullFare(currentPaid) : 0;
        return {
          ...r,
          sncfCardApplied: true,
          sncfPaidAmount: currentPaid > 0 ? String(currentPaid) : '',
          expUnitPrice: fullFare > 0 ? String(fullFare) : r.expUnitPrice,
          expVatRate: 0,
        };
      }
      // Disable: restore unit price back to the paid amount if present
      const paidVal = parseFrNumber(r.sncfPaidAmount);
      return {
        ...r,
        sncfCardApplied: false,
        expUnitPrice: paidVal > 0 ? String(paidVal) : r.expUnitPrice,
      };
    });
  };

  const splitRowFiftyFifty = (index: number) => {
    const src = rows[index];
    if (!src || src.missionId === 'CABINET') return;
    setError(null);
    setIsFirstRowPristine(false);

    if (src.kind === 'activity') {
      const origH = parseFrNumber(src.hours);
      const h1 = origH > 0 ? Math.round((origH / 2) * 100) / 100 : 0.5;
      const h2 = origH > 0 ? Math.round((origH - h1) * 100) / 100 : 0.5;
      const cleanNotes = src.notes.replace(/\s*\(quote-part\s+50\s*%\)\s*$/i, '').trim();
      const note50 = cleanNotes ? `${cleanNotes} (quote-part 50%)` : 'Quote-part 50% (déplacement commun)';

      const updatedSrc: BatchEntryRow = {
        ...src,
        hours: String(h1),
        notes: note50,
      };
      const secondRow: BatchEntryRow = {
        ...src,
        id: makeRowId(),
        missionId: '',
        hours: String(h2),
        notes: note50,
      };
      setRows((prev) => [...prev.slice(0, index), updatedSrc, secondRow, ...prev.slice(index + 1)]);
      setInfoBanner('Ligne temps répartie à 50 % / 50 % — sélectionnez le 2e dossier sur la ligne suivante.');
      return;
    }

    const origQty = parseFrNumber(src.expQty);
    const origUnit = parseFrNumber(src.expUnitPrice);
    const cleanLbl = src.expLabel.replace(/\s*\(quote-part\s+50\s*%\)\s*$/i, '').trim() || 'Frais de déplacement';
    const label50 = `${cleanLbl} (quote-part 50%)`;

    let q1 = src.expQty;
    let q2 = src.expQty;
    let u1 = src.expUnitPrice;
    let u2 = src.expUnitPrice;

    if (src.expCategory === 'km' || origQty > 1) {
      if (origQty > 0) {
        const halfQ = Math.round((origQty / 2) * 100) / 100;
        q1 = String(halfQ);
        q2 = String(Math.round((origQty - halfQ) * 100) / 100);
      }
    } else if (origUnit > 0) {
      const halfU = Math.round((origUnit / 2) * 100) / 100;
      u1 = String(halfU);
      u2 = String(Math.round((origUnit - halfU) * 100) / 100);
    }

    const origPaid = parseFrNumber(src.sncfPaidAmount);
    const p1 = src.sncfCardApplied && origPaid > 0 ? String(Math.round((origPaid / 2) * 100) / 100) : src.sncfPaidAmount;
    const p2 =
      src.sncfCardApplied && origPaid > 0
        ? String(Math.round((origPaid - Math.round((origPaid / 2) * 100) / 100) * 100) / 100)
        : src.sncfPaidAmount;

    const updatedSrc: BatchEntryRow = {
      ...src,
      expLabel: label50,
      expQty: q1,
      expUnitPrice: u1,
      sncfPaidAmount: p1,
    };
    const secondRow: BatchEntryRow = {
      ...src,
      id: makeRowId(),
      missionId: '',
      expLabel: label50,
      expQty: q2,
      expUnitPrice: u2,
      sncfPaidAmount: p2,
    };
    setRows((prev) => [...prev.slice(0, index), updatedSrc, secondRow, ...prev.slice(index + 1)]);
    setInfoBanner('Frais réparti à 50 % / 50 % — sélectionnez le 2e dossier sur la ligne suivante.');
  };

  const handleDefaultDateChange = (nextDate: string) => {
    const prevDate = defaultDate;
    setDefaultDate(nextDate);
    // Met à jour les lignes qui utilisaient encore la date par défaut précédente
    setRows((prev) => prev.map((r) => (r.date === prevDate ? { ...r, date: nextDate } : r)));
  };

  const getAnchorMission = (): { id: string; obj: Mission | null } => {
    const last = rows[rows.length - 1];
    const anchorId =
      (last && last.missionId !== 'CABINET' ? last.missionId : '') ||
      quickAccessMissions[0]?.id ||
      missions.find((m) => m.status !== 'cloture')?.id ||
      missions[0]?.id ||
      '';
    return { id: anchorId, obj: anchorId ? missionById.get(anchorId) || null : null };
  };

  const addRow = (kind: 'activity' | 'expense', overrideMissionId?: string) => {
    setError(null);
    setInfoBanner(null);
    const anchor = getAnchorMission();
    const targetId = overrideMissionId || (kind === 'expense' && rows[rows.length - 1]?.missionId === 'CABINET' ? 'CABINET' : anchor.id);
    const targetObj = targetId && targetId !== 'CABINET' ? missionById.get(targetId) || null : null;
    const rowDate = rows[rows.length - 1]?.date || defaultDate;
    setIsFirstRowPristine(false);
    setRows((prev) => [...prev, createDefaultRow(kind, targetId, rowDate, targetObj)]);
  };

  const handleQuickMissionClick = (targetMissionId: string) => {
    setError(null);
    setInfoBanner(null);
    const isCabinet = targetMissionId === 'CABINET';
    const targetObj = isCabinet ? null : missionById.get(targetMissionId) || null;

    // Si 1 seule ligne non encore touchée : on remplace directement son dossier sans créer de doublon
    if (rows.length === 1 && isFirstRowPristine) {
      const only = rows[0];
      setRows([
        createDefaultRow(
          isCabinet ? 'expense' : only.kind,
          targetMissionId,
          only.date || defaultDate,
          targetObj,
          isCabinet
            ? { expCategory: 'autre', expLabel: 'Frais généraux cabinet', expQty: '1', expUnitPrice: '', expVatRate: 0.2 }
            : {}
        ),
      ]);
      setIsFirstRowPristine(false);
      return;
    }

    const rowDate = rows[rows.length - 1]?.date || defaultDate;
    const newRow = createDefaultRow(
      isCabinet ? 'expense' : 'activity',
      targetMissionId,
      rowDate,
      targetObj,
      isCabinet
        ? { expCategory: 'autre', expLabel: 'Frais généraux cabinet', expQty: '1', expUnitPrice: '', expVatRate: 0.2 }
        : {}
    );
    setIsFirstRowPristine(false);
    setRows((prev) => [...prev, newRow]);
  };

  const addDeplacementPack = () => {
    setError(null);
    setInfoBanner(null);
    const anchor = getAnchorMission();
    const rowDate = rows[rows.length - 1]?.date || defaultDate;
    const kmRate = String(anchor.obj?.custom_km_rate || 0.95);

    const packRows: BatchEntryRow[] = [
      createDefaultRow('activity', anchor.id, rowDate, anchor.obj, {
        category: 'expertise',
        hours: '2',
      }),
      createDefaultRow('activity', anchor.id, rowDate, anchor.obj, {
        category: 'deplacement',
        hours: '2',
      }),
      createDefaultRow('expense', anchor.id, rowDate, anchor.obj, {
        expCategory: 'km',
        expLabel: 'Frais kilométriques',
        expQty: '',
        expUnitPrice: kmRate,
        expVatRate: 0.2,
      }),
      createDefaultRow('expense', anchor.id, rowDate, anchor.obj, {
        expCategory: 'peage',
        expLabel: 'Péage',
        expQty: '1',
        expUnitPrice: '',
        expVatRate: 0.2,
      }),
    ];

    setIsFirstRowPristine(false);
    if (rows.length === 1 && isFirstRowPristine) {
      setRows(packRows);
    } else {
      setRows((prev) => [...prev, ...packRows]);
    }
  };

  const duplicateRowForSameMission = (index: number) => {
    const src = rows[index];
    if (!src) return;
    const mObj = src.missionId !== 'CABINET' ? missionById.get(src.missionId) || null : null;
    const nextRow = createDefaultRow(src.kind, src.missionId, src.date, mObj, {
      category: src.kind === 'activity' ? (src.category === 'expertise' ? 'deplacement' : src.category) : 'etude_documents',
      hours: src.hours || '1',
      expCategory: src.expCategory,
      expLabel: src.expLabel,
      expQty: src.expCategory === 'km' ? '' : '1',
      expUnitPrice: src.expCategory === 'km' ? String(mObj?.custom_km_rate || 0.95) : '',
      expVatRate: src.expVatRate,
    });
    setIsFirstRowPristine(false);
    setRows((prev) => [...prev.slice(0, index + 1), nextRow, ...prev.slice(index + 1)]);
  };

  const removeRow = (rowId: string) => {
    setRows((prev) => (prev.length > 1 ? prev.filter((r) => r.id !== rowId) : prev));
    setRowErrors((prev) => {
      if (!prev[rowId]) return prev;
      const next = { ...prev };
      delete next[rowId];
      return next;
    });
  };

  // --- Submit single edit activity ---
  const handleEditSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingActivity) return;
    setError(null);
    const hrs = parseFrNumber(editHours);
    if (!editMissionId) {
      setError('Veuillez sélectionner un dossier.');
      return;
    }
    if (hrs <= 0) {
      setError("Le nombre d'heures doit être supérieur à zéro.");
      return;
    }
    setLoading(true);
    try {
      const mObj = missionById.get(editMissionId);
      const rate =
        editCategory === 'deplacement'
          ? mObj?.custom_travel_rate || 135
          : mObj?.custom_hourly_rate || 190;
      await api.updateActivity(editingActivity.id, {
        mission_id: editMissionId,
        date: editDate,
        category: editCategory,
        label: ACTIVITY_CATEGORY_LABELS[editCategory] || 'Expertise contradictoire',
        hours: hrs,
        hourly_rate: rate,
        notes: editNotes.trim(),
      });
      window.dispatchEvent(new CustomEvent('vp-mission-data-updated'));
      onSuccess();
      void flushPendingSyncToFirestore();
      onClose();
    } catch (err: any) {
      setError(err?.message || "Erreur lors de l'enregistrement de la modification.");
    } finally {
      setLoading(false);
    }
  };

  // --- Submit single edit expense ---
  const handleEditExpenseSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingExpense) return;
    setError(null);
    const qty = parseFrNumber(editExpQty);
    const unit = parseFrNumber(editExpUnitPrice);
    if (!editExpMissionId) {
      setError('Veuillez sélectionner un dossier.');
      return;
    }
    if (!editExpDate) {
      setError('Veuillez renseigner une date.');
      return;
    }
    if (qty <= 0) {
      setError(editExpCategory === 'km' ? 'Le nombre de km doit être supérieur à zéro.' : 'La quantité doit être supérieure à zéro.');
      return;
    }
    if (unit <= 0) {
      setError('Le prix unitaire HT doit être supérieur à zéro.');
      return;
    }

    setLoading(true);
    try {
      const sncfAllowed = editExpCategory === 'train' || editExpCategory === 'transport';
      const sncfActive = sncfAllowed && editExpSncfApplied;
      const paidNum = sncfActive ? parseFrNumber(editExpSncfPaid) : 0;

      await api.updateExpense(editingExpense.id, {
        mission_id: editExpMissionId,
        date: editExpDate,
        category: editExpCategory,
        label: editExpLabel.trim() || EXPENSE_DEFAULTS[editExpCategory]?.label || 'Frais de déplacement',
        quantity: qty,
        unit_price: unit,
        vat_rate: editExpVatRate,
        is_refacturable: editExpRefacturable,
        sncf_discount_applied: sncfActive,
        actual_cost_ttc: sncfActive && paidNum > 0 ? paidNum : null,
      });

      if (editExpRemoveReceipt && !editExpReceiptFile && editingExpense.receipt_filename) {
        await api.removeExpenseReceipt(editingExpense.id);
      } else if (editExpReceiptFile) {
        await api.uploadExpenseReceipt(editingExpense.id, editExpReceiptFile);
        const mObj = missionById.get(editExpMissionId);
        await syncComptaFileToMac({
          month: editExpDate.slice(0, 7),
          subFolder: 'Justificatifs',
          fileName: `${editExpDate}_${mObj?.code || 'Frais'}_${editExpReceiptFile.name}`,
          data: editExpReceiptFile,
          nativeOnly: true,
        });
      }

      window.dispatchEvent(new CustomEvent('vp-mission-data-updated'));
      onSuccess();
      void flushPendingSyncToFirestore();
      onClose();
    } catch (err: any) {
      setError(err?.message || "Erreur lors de la modification du frais.");
    } finally {
      setLoading(false);
    }
  };

  // --- Split existing activity or expense across 2 dossiers ---
  const handleConfirmSplitExisting = async () => {
    setError(null);
    if (!splitTargetMissionId) {
      setError('Veuillez choisir le 2e dossier sur lequel répartir la quote-part.');
      return;
    }
    const pct = parseFrNumber(splitKeepPercent);
    if (pct <= 0 || pct >= 100) {
      setError('Le pourcentage de répartition doit être compris entre 1 % et 99 %.');
      return;
    }
    setLoading(true);
    try {
      if (editingActivity) {
        await api.splitActivity(editingActivity.id, {
          target_mission_id: splitTargetMissionId,
          keep_percent: pct,
        });
      } else if (editingExpense) {
        await api.splitExpense(editingExpense.id, {
          target_mission_id: splitTargetMissionId,
          keep_percent: pct,
        });
      }
      window.dispatchEvent(new CustomEvent('vp-mission-data-updated'));
      onSuccess();
      void flushPendingSyncToFirestore();
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Erreur lors de la répartition sur 2 dossiers.');
    } finally {
      setLoading(false);
    }
  };

  // --- Save one batch row to backend ---
  const saveSingleBatchRow = async (r: BatchEntryRow) => {
    const mObj = r.missionId !== 'CABINET' ? missionById.get(r.missionId) : null;
    const calc = computeRowAmounts(r);

    if (r.kind === 'activity') {
      await api.addActivity({
        mission_id: r.missionId,
        date: r.date,
        category: r.category,
        label: ACTIVITY_CATEGORY_LABELS[r.category] || 'Expertise contradictoire',
        hours: calc.hrs,
        hourly_rate: calc.rate,
        notes: r.notes.trim() || undefined,
        billable: true,
      });
      return;
    }

    // Expense row
    if (r.missionId === 'CABINET') {
      await api.addAccountingEntry({
        month: r.date.slice(0, 7),
        date: r.date,
        type: 'depense',
        object: r.expLabel.trim() || 'Frais généraux cabinet',
        party: 'Fournisseur / Déplacement',
        amount_ht: calc.ht,
        vat_rate: r.expVatRate,
        vat_amount: calc.tva,
        amount_ttc: calc.ttc,
        receiptFile: r.receiptFile || undefined,
      });
      if (r.receiptFile) {
        await syncComptaFileToMac({
          month: r.date.slice(0, 7),
          subFolder: 'Justificatifs',
          fileName: `${r.date}_Cabinet_${r.receiptFile.name}`,
          data: r.receiptFile,
          nativeOnly: true,
        });
      }
      return;
    }

    const qty = parseFrNumber(r.expQty);
    const unit = parseFrNumber(r.expUnitPrice);
    const sncfAllowed = r.expCategory === 'train' || r.expCategory === 'transport';
    const sncfActive = sncfAllowed && r.sncfCardApplied;
    const paidNum = sncfActive ? parseFrNumber(r.sncfPaidAmount) : 0;

    await api.addExpense({
      mission_id: r.missionId,
      date: r.date,
      category: r.expCategory,
      label: r.expLabel.trim() || 'Frais de déplacement',
      quantity: qty,
      unit_price: unit,
      vat_rate: r.expVatRate,
      sncf_discount_applied: sncfActive,
      actual_cost_ttc: sncfActive && paidNum > 0 ? paidNum : undefined,
      receiptFile: r.receiptFile || undefined,
    });
    if (r.receiptFile) {
      await syncComptaFileToMac({
        month: r.date.slice(0, 7),
        subFolder: 'Justificatifs',
        fileName: `${r.date}_${mObj?.code || 'Frais'}_${r.receiptFile.name}`,
        data: r.receiptFile,
        nativeOnly: true,
      });
    }
  };

  // --- Submit entire batch ---
  const handleBatchSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfoBanner(null);

    // 1. Validate all rows upfront so partial typos don't cause half-saves
    const nextErrors: Record<string, string> = {};
    for (const r of rows) {
      if (!r.missionId) {
        nextErrors[r.id] = 'Choisissez un dossier';
        continue;
      }
      if (!r.date) {
        nextErrors[r.id] = 'Date manquante';
        continue;
      }
      if (r.kind === 'activity') {
        if (r.missionId === 'CABINET') {
          nextErrors[r.id] = 'Un pointage temps doit être rattaché à un dossier';
          continue;
        }
        if (parseFrNumber(r.hours) <= 0) {
          nextErrors[r.id] = 'Indiquez une durée (> 0 h)';
        }
      } else {
        if (parseFrNumber(r.expQty) <= 0) {
          nextErrors[r.id] = r.expCategory === 'km' ? 'Indiquez les km' : 'Indiquez la quantité';
        } else if (parseFrNumber(r.expUnitPrice) <= 0) {
          nextErrors[r.id] = 'Indiquez le prix unitaire HT';
        }
      }
    }

    if (Object.keys(nextErrors).length > 0) {
      setRowErrors(nextErrors);
      setError(
        `${Object.keys(nextErrors).length} ligne${Object.keys(nextErrors).length > 1 ? 's' : ''} à compléter (ou supprimer) avant d'enregistrer.`
      );
      return;
    }

    setLoading(true);
    const savedIds = new Set<string>();
    const failedErrors: Record<string, string> = {};

    try {
      for (const r of rows) {
        try {
          await saveSingleBatchRow(r);
          savedIds.add(r.id);
        } catch (rowErr: any) {
          failedErrors[r.id] = rowErr?.message || "Erreur d'enregistrement";
        }
      }

      if (savedIds.size > 0) {
        window.dispatchEvent(new CustomEvent('vp-mission-data-updated'));
        onSuccess();
      }

      if (Object.keys(failedErrors).length === 0) {
        void flushPendingSyncToFirestore();
        onClose();
      } else {
        // Ne garder dans le tableau que les lignes qui ont échoué pour éviter tout doublon
        setRows((prev) => prev.filter((r) => !savedIds.has(r.id)));
        setRowErrors(failedErrors);
        if (savedIds.size > 0) {
          setInfoBanner(
            `${savedIds.size} ligne${savedIds.size > 1 ? 's enregistrées' : ' enregistrée'} avec succès.`
          );
          scheduleAutoSyncToFirestore(200);
        }
        setError(
          `${Object.keys(failedErrors).length} ligne${Object.keys(failedErrors).length > 1 ? 's ont échoué' : ' a échoué'} — corrigez et relancez.`
        );
      }
    } finally {
      setLoading(false);
    }
  };

  // --- Submit Photo terrain ---
  const handlePhotoSubmit = async (keepOpen: boolean) => {
    setError(null);
    setInfoBanner(null);
    if (!photoMissionId) {
      setError('Veuillez sélectionner un dossier.');
      return;
    }
    if (!photoFile) {
      setError('Veuillez prendre une photo ou sélectionner un fichier.');
      return;
    }

    setLoading(true);
    try {
      const mObj = missionById.get(photoMissionId);
      const defaultCaption =
        photoType === 'emargement'
          ? "Feuille d'émargement présence"
          : photoType === 'justificatif'
            ? 'Justificatif de note de frais'
            : 'Photo de constatation terrain';

      const uploadFile = photoFile.type.startsWith('image/') || /\.(jpe?g|png|webp|heic)$/i.test(photoFile.name)
        ? await compressPhotoForUpload(photoFile)
        : photoFile;

      const formData = new FormData();
      formData.append('mission_id', photoMissionId);
      formData.append('caption', photoCaption.trim() || defaultCaption);
      formData.append('is_selected_for_report', photoForReport ? '1' : '0');
      formData.append('photo', uploadFile);

      await ensureServerHydratedBeforeWrite();
      const res = await fetch('/api/photos', { method: 'POST', body: formData });
      observeServerSyncHeaders(res.headers);
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || "Erreur lors de l'enregistrement de la photo");
      }
      const photoJson = await res.json();
      const cloudPhotoUrl = photoJson.filename
        ? await uploadFileToCloudStorage(photoJson.filename, uploadFile, {
            originalName: uploadFile.name,
            missionCode: mObj?.code,
          })
        : null;

      await mirrorEvidenceToFirestore({
        missionId: photoMissionId,
        missionCode: mObj?.code || 'VP_Dossier',
        file: uploadFile,
        title: photoCaption.trim() || defaultCaption,
        caption: photoCaption.trim() || defaultCaption,
        type: photoType === 'emargement' ? 'document' : 'photo',
        serverFilename: photoJson.filename,
        cloudFileUrl: cloudPhotoUrl,
        isSelectedForReport: photoForReport,
      });

      if (photoType === 'justificatif') {
        await syncComptaFileToMac({
          month: photoDate.slice(0, 7),
          subFolder: 'Justificatifs',
          fileName: `${photoDate}_${mObj?.code || 'Frais'}_${photoFile.name}`,
          data: photoFile,
          nativeOnly: true,
        });
      } else {
        await syncFileToLocalMacFolder({
          missionCode: mObj?.code || 'VP_Dossier',
          subFolder: photoType === 'emargement' ? "Opérations d'expertise" : 'RCI-Photos',
          fileName: photoFile.name,
          data: photoFile,
          nativeOnly: true,
        });
      }

      window.dispatchEvent(new CustomEvent('vp-mission-data-updated'));
      onSuccess();

      if (keepOpen) {
        setPhotoCountSaved((c) => c + 1);
        setPhotoCaption('');
        setPhotoFile(null);
        setPhotoPreviewUrl(null);
        setInfoBanner(`Photo enregistrée sur ${mObj?.code || 'le dossier'} — prête pour la suivante.`);
        scheduleAutoSyncToFirestore(200);
      } else {
        void flushPendingSyncToFirestore();
        onClose();
      }
    } catch (err: any) {
      setError(err?.message || "Erreur lors de l'enregistrement de la photo.");
    } finally {
      setLoading(false);
    }
  };

  const handleCloseModal = () => {
    if (photoCountSaved > 0) {
      void flushPendingSyncToFirestore();
    }
    onClose();
  };

  const isWideBatch = !isEditMode && modalMode === 'batch';

  // Edit-mode derived rate & total
  const editMissionObj = missionById.get(editMissionId);
  const editRate =
    editCategory === 'deplacement'
      ? editMissionObj?.custom_travel_rate || 135
      : editMissionObj?.custom_hourly_rate || 190;
  const editCalculatedHT = Math.round(parseFrNumber(editHours) * editRate * 100) / 100;

  return (
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget && !loading) {
          handleCloseModal();
        }
      }}
      className="fixed inset-0 z-50 flex items-center justify-center p-2.5 sm:p-4 bg-slate-900/50 backdrop-blur-xs animate-in fade-in duration-150 overflow-y-auto"
    >
      <div
        className={`bg-white rounded-2xl shadow-2xl w-full border border-slate-200 overflow-hidden max-h-[93vh] flex flex-col transition-all ${
          isWideBatch ? 'max-w-5xl' : 'max-w-lg'
        }`}
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 border-b border-slate-200/80 bg-slate-50/70">
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex items-center gap-2">
              {isEditMode ? (
                <Pencil className="w-4 h-4 text-[#0f3854]" />
              ) : (
                <Layers className="w-4 h-4 text-[#0f3854]" />
              )}
              <h2 className="font-bold text-slate-900 text-sm sm:text-base whitespace-nowrap">
                {isEditActivityMode
                  ? 'Modifier le pointage'
                  : isEditExpenseMode
                    ? 'Modifier le frais'
                    : 'Saisie rapide'}
              </h2>
            </div>

            {!isEditMode && (
              <div className="inline-flex items-center bg-slate-200/70 p-0.5 rounded-lg">
                <button
                  type="button"
                  onClick={() => {
                    setModalMode('batch');
                    setError(null);
                    setInfoBanner(null);
                  }}
                  className={`px-3 py-1 rounded-md text-xs font-semibold transition-all cursor-pointer whitespace-nowrap inline-flex items-center gap-1.5 ${
                    modalMode === 'batch'
                      ? 'bg-white text-[#0f3854] shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Clock className="w-3.5 h-3.5" />
                  <span>Temps &amp; Frais</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setModalMode('photo');
                    setError(null);
                    setInfoBanner(null);
                  }}
                  className={`px-3 py-1 rounded-md text-xs font-semibold transition-all cursor-pointer whitespace-nowrap inline-flex items-center gap-1.5 ${
                    modalMode === 'photo'
                      ? 'bg-white text-[#0f3854] shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Camera className="w-3.5 h-3.5" />
                  <span>Photo terrain</span>
                </button>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={handleCloseModal}
            disabled={loading}
            aria-label="Fermer la fenêtre de saisie"
            className="text-slate-400 hover:text-slate-700 p-1.5 rounded-lg hover:bg-slate-200/60 transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Banners */}
        {infoBanner && (
          <div className="mx-5 mt-3 p-2.5 bg-emerald-50 border border-emerald-200 rounded-lg flex items-center gap-2 text-xs text-emerald-800">
            <Check className="w-4 h-4 text-emerald-600 shrink-0" />
            <span className="font-medium">{infoBanner}</span>
          </div>
        )}
        {error && (
          <div className="mx-5 mt-3 p-2.5 bg-rose-50 border border-rose-200 text-rose-700 text-xs rounded-lg flex items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        {/* ==================== MODE 1A : EDITION SINGLE ACTIVITY ==================== */}
        {isEditActivityMode ? (
          <form onSubmit={handleEditSubmit} className="p-5 space-y-4 overflow-y-auto flex-1">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-xs font-semibold text-slate-800">Dossier *</label>
                <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-500 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeClosedMissions}
                    onChange={(e) => setIncludeClosedMissions(e.target.checked)}
                    className="rounded border-slate-300 text-[#0f3854] w-3.5 h-3.5"
                  />
                  <span>Inclure clos</span>
                </label>
              </div>
              <MissionRowCombobox
                value={editMissionId}
                missions={missions}
                quickMissions={quickAccessMissions}
                includeClosedMissions={includeClosedMissions}
                allowCabinet={false}
                onChange={setEditMissionId}
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Date *</label>
              <input
                type="date"
                value={editDate}
                onChange={(e) => setEditDate(e.target.value)}
                required
                className="w-full text-xs rounded-lg border-slate-300 py-2 px-2.5 bg-white border font-mono"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">Catégorie *</label>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
                {ACTIVITY_QUICK_CHIPS.map((chip) => {
                  const active = editCategory === chip.value;
                  return (
                    <button
                      key={chip.value}
                      type="button"
                      onClick={() => setEditCategory(chip.value)}
                      className={`px-2.5 py-2 rounded-lg border text-left text-xs font-semibold transition-colors cursor-pointer ${
                        active
                          ? 'bg-[#0f3854] text-white border-[#0f3854]'
                          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      <span className="block truncate">{chip.shortLabel}</span>
                      {chip.hint && (
                        <span className={`block text-[10px] font-normal ${active ? 'text-sky-200' : 'text-slate-400'}`}>
                          {chip.hint}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-xs font-medium text-slate-700">Durée (heures) *</label>
                <input
                  type="text"
                  value={editHours}
                  onChange={(e) => setEditHours(e.target.value)}
                  required
                  className="w-24 text-right text-xs rounded-lg border-slate-300 py-1.5 px-2.5 bg-white border font-mono font-bold text-slate-900"
                />
              </div>
              <div className="flex flex-wrap gap-1.5">
                {QUICK_HOURS_PRESETS.map((p) => (
                  <button
                    key={p.val}
                    type="button"
                    onClick={() => setEditHours(p.val)}
                    className={`px-1.5 py-1 rounded-lg text-[11px] font-mono font-semibold border cursor-pointer ${
                      editHours.replace(',', '.') === p.val
                        ? 'bg-[#0f3854] text-white border-[#0f3854]'
                        : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Observations internes (facultatif)
              </label>
              <input
                type="text"
                value={editNotes}
                onChange={(e) => setEditNotes(e.target.value)}
                placeholder="ex: Relecture dire, échange assureur..."
                className="w-full text-xs rounded-lg border-slate-300 py-2 px-2.5 bg-white border"
              />
            </div>

            <div className="p-3 bg-slate-50 rounded-lg border border-slate-200 flex items-center justify-between text-xs font-mono tabular-nums">
              <span className="text-slate-500">Taux : {editRate} €/h HT</span>
              <span className="font-bold text-[#0f3854] text-sm">{formatEur(editCalculatedHT)} HT</span>
            </div>

            {/* Répartition sur 2 dossiers (ex. déplacement commun 50% / 50%) */}
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 space-y-2.5">
              <button
                type="button"
                onClick={() => setShowSplitPanel((v) => !v)}
                className="w-full flex items-center justify-between text-xs font-semibold text-[#0f3854] cursor-pointer"
              >
                <span className="inline-flex items-center gap-1.5">
                  <GitFork className="w-3.5 h-3.5" />
                  <span>Répartir ce temps sur 2 dossiers (ex. 50 % / 50 %)</span>
                </span>
                <ChevronDown className={`w-3.5 h-3.5 transition-transform ${showSplitPanel ? 'rotate-180' : ''}`} />
              </button>
              {showSplitPanel && (
                <div className="space-y-2.5 pt-2 border-t border-slate-200 text-xs">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-700 mb-1">2e dossier *</label>
                    <MissionRowCombobox
                      value={splitTargetMissionId}
                      missions={missions.filter((m) => m.id !== editingActivity?.mission_id)}
                      quickMissions={quickAccessMissions.filter((m) => m.id !== editingActivity?.mission_id)}
                      includeClosedMissions={includeClosedMissions}
                      allowCabinet={false}
                      onChange={setSplitTargetMissionId}
                    />
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <span className="text-[11px] text-slate-600">Part gardée sur {editingActivity?.mission_code} :</span>
                      <input
                        type="number"
                        min={1}
                        max={99}
                        value={splitKeepPercent}
                        onChange={(e) => setSplitKeepPercent(e.target.value)}
                        className="w-16 text-right px-2 py-1 rounded border border-slate-300 bg-white font-mono font-bold text-xs"
                      />
                      <span className="text-[11px] font-bold text-slate-600">%</span>
                    </div>
                    <div className="flex items-center gap-1">
                      {['50', '60', '70'].map((pct) => (
                        <button
                          key={pct}
                          type="button"
                          onClick={() => setSplitKeepPercent(pct)}
                          className={`px-2 py-0.5 rounded text-[10px] font-bold border cursor-pointer ${
                            splitKeepPercent === pct
                              ? 'bg-[#0f3854] text-white border-[#0f3854]'
                              : 'bg-white text-slate-600 border-slate-200'
                          }`}
                        >
                          {pct}/{100 - Number(pct)}
                        </button>
                      ))}
                    </div>
                  </div>
                  {(() => {
                    const pct = Math.min(99, Math.max(1, parseFrNumber(splitKeepPercent) || 50));
                    const totalH = Number(editingActivity?.hours || 0);
                    const h1 = Math.round(totalH * (pct / 100) * 100) / 100;
                    const h2 = Math.round((totalH - h1) * 100) / 100;
                    const targetM = missionById.get(splitTargetMissionId);
                    return (
                      <div className="p-2 rounded-lg bg-white border border-sky-200 text-[11px] text-slate-700 font-mono">
                        {formatHoursFr(h1)} h sur <strong>{editingActivity?.mission_code}</strong> ({pct}%) +{' '}
                        {formatHoursFr(h2)} h sur <strong>{targetM?.code || '2e dossier'}</strong> ({100 - pct}%)
                      </div>
                    );
                  })()}
                  <button
                    type="button"
                    disabled={loading || !splitTargetMissionId}
                    onClick={handleConfirmSplitExisting}
                    className="w-full py-1.5 rounded-lg bg-sky-700 hover:bg-sky-800 text-white text-xs font-bold disabled:opacity-50 cursor-pointer"
                  >
                    Appliquer la répartition sur les 2 dossiers
                  </button>
                </div>
              )}
            </div>

            <div className="pt-3 border-t border-slate-100 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={handleCloseModal}
                disabled={loading}
                className="px-4 py-2 rounded-lg border border-slate-300 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Fermer
              </button>
              <button
                type="submit"
                disabled={loading}
                className="px-5 py-2 rounded-lg bg-[#0f3854] hover:bg-[#16496d] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Check className="w-4 h-4" />
                <span>{loading ? 'Enregistrement…' : 'Enregistrer la modification'}</span>
              </button>
            </div>
          </form>
        ) : isEditExpenseMode ? (
          /* ==================== MODE 1B : EDITION SINGLE EXPENSE ==================== */
          <form onSubmit={handleEditExpenseSubmit} className="p-5 space-y-4 overflow-y-auto flex-1">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-xs font-semibold text-slate-800">Dossier *</label>
                <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-500 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeClosedMissions}
                    onChange={(e) => setIncludeClosedMissions(e.target.checked)}
                    className="rounded border-slate-300 text-[#0f3854] w-3.5 h-3.5"
                  />
                  <span>Inclure clos</span>
                </label>
              </div>
              <MissionRowCombobox
                value={editExpMissionId}
                missions={missions}
                quickMissions={quickAccessMissions}
                includeClosedMissions={includeClosedMissions}
                allowCabinet={false}
                onChange={setEditExpMissionId}
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Date *</label>
                <input
                  type="date"
                  value={editExpDate}
                  onChange={(e) => setEditExpDate(e.target.value)}
                  required
                  className="w-full text-xs rounded-lg border-slate-300 py-2 px-2.5 bg-white border font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Nature du frais *</label>
                <select
                  value={editExpCategory}
                  onChange={(e) => {
                    const nextCat = e.target.value as ExpenseCategoryKey;
                    setEditExpCategory(nextCat);
                    setEditExpVatRate(EXPENSE_DEFAULTS[nextCat]?.vatRate ?? 0.2);
                    if (nextCat !== 'train' && nextCat !== 'transport') {
                      setEditExpSncfApplied(false);
                    }
                    const mObj = missionById.get(editExpMissionId);
                    if (nextCat === 'km') {
                      setEditExpUnitPrice(String(mObj?.custom_km_rate || 0.95));
                    }
                  }}
                  className="w-full text-xs rounded-lg border-slate-300 py-2 px-2.5 bg-white border font-medium text-slate-800"
                >
                  <option value="km">Frais km</option>
                  <option value="train">Train (SNCF)</option>
                  <option value="avion">Avion</option>
                  <option value="transport">Transport (métro, tram, bus, train, avion)</option>
                  <option value="peage">Péage</option>
                  <option value="parking">Parking</option>
                  <option value="repas">Repas</option>
                  <option value="hotel">Hôtel</option>
                  <option value="taxi">Taxi</option>
                  <option value="location_voiture">Location voiture</option>
                  <option value="autre">Autre frais</option>
                </select>
              </div>
            </div>

            {/* Option Carte SNCF -30% -> ÷ 0,7 */}
            {(editExpCategory === 'train' || editExpCategory === 'transport') && (
              <div className={`p-3 rounded-xl border space-y-2 ${editExpSncfApplied ? 'bg-violet-50 border-violet-300' : 'bg-slate-50 border-slate-200'}`}>
                <div className="flex items-center justify-between gap-2">
                  <label className="inline-flex items-center gap-2 text-xs font-bold text-violet-900 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={editExpSncfApplied}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setEditExpSncfApplied(checked);
                        if (checked) {
                          setEditExpVatRate(0);
                          const paid = parseFrNumber(editExpSncfPaid || editExpUnitPrice);
                          if (paid > 0) {
                            setEditExpSncfPaid(String(paid));
                            setEditExpUnitPrice(String(computeSncfFullFare(paid)));
                          }
                        } else {
                          const paid = parseFrNumber(editExpSncfPaid);
                          if (paid > 0) setEditExpUnitPrice(String(paid));
                        }
                      }}
                      className="rounded border-violet-400 text-violet-700 w-3.5 h-3.5"
                    />
                    <Ticket className="w-3.5 h-3.5 text-violet-700" />
                    <span>Carte SNCF (-30 % → facturer plein tarif ÷ 0,7)</span>
                  </label>
                </div>
                {editExpSncfApplied && (
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="text-violet-800 font-medium">Prix payé SNCF :</span>
                    <input
                      type="text"
                      value={editExpSncfPaid}
                      onChange={(e) => {
                        const raw = e.target.value;
                        setEditExpSncfPaid(raw);
                        const paid = parseFrNumber(raw);
                        if (paid > 0) setEditExpUnitPrice(String(computeSncfFullFare(paid)));
                      }}
                      placeholder="100,00"
                      className="w-24 text-right px-2 py-1 rounded-lg border border-violet-300 bg-white font-mono font-bold text-violet-950"
                    />
                    <span className="text-violet-700 font-mono">
                      € → Facturé client : <strong>{formatEur(parseFrNumber(editExpUnitPrice))}</strong> HT
                    </span>
                    <p className="w-full text-[10px] text-violet-700">
                      La comptabilité enregistre bien votre dépense réelle ({editExpSncfPaid || '0'} €) pour le rapprochement bancaire, tandis que le client est facturé plein tarif (÷ 0,7).
                    </p>
                  </div>
                )}
              </div>
            )}

            <div className="grid grid-cols-3 gap-2.5">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  {editExpCategory === 'km' ? 'Distance (km) *' : 'Quantité *'}
                </label>
                <input
                  type="text"
                  value={editExpQty}
                  onChange={(e) => setEditExpQty(e.target.value)}
                  required
                  className="w-full text-right text-xs rounded-lg border-slate-300 py-2 px-2.5 bg-white border font-mono font-semibold"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Prix unitaire HT *</label>
                <input
                  type="text"
                  value={editExpUnitPrice}
                  onChange={(e) => setEditExpUnitPrice(e.target.value)}
                  required
                  className="w-full text-right text-xs rounded-lg border-slate-300 py-2 px-2.5 bg-white border font-mono font-bold"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">TVA</label>
                <select
                  value={String(editExpVatRate)}
                  onChange={(e) => setEditExpVatRate(parseFloat(e.target.value) || 0)}
                  className="w-full text-xs rounded-lg border-slate-300 py-2 px-2 bg-white border font-mono font-semibold"
                >
                  <option value="0.2">20%</option>
                  <option value="0.1">10%</option>
                  <option value="0.055">5,5%</option>
                  <option value="0">0%</option>
                </select>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Libellé facture</label>
              <input
                type="text"
                value={editExpLabel}
                onChange={(e) => setEditExpLabel(e.target.value)}
                placeholder="ex: Billet TGV Paris-Lyon A/R"
                className="w-full text-xs rounded-lg border-slate-300 py-2 px-2.5 bg-white border"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <label className="inline-flex items-center gap-2 cursor-pointer text-slate-700 font-medium">
                <input
                  type="checkbox"
                  checked={editExpRefacturable}
                  onChange={(e) => setEditExpRefacturable(e.target.checked)}
                  className="rounded border-slate-300 text-emerald-600 w-3.5 h-3.5"
                />
                <span>Refacturable au client</span>
              </label>

              <div className="flex items-center gap-2">
                {editExpExistingReceipt && !editExpRemoveReceipt && !editExpReceiptFile && (
                  <span className="inline-flex items-center gap-1 text-[11px] text-emerald-700 font-medium bg-emerald-50 px-2 py-1 rounded-lg border border-emerald-200">
                    <Paperclip className="w-3 h-3" />
                    <span className="max-w-[140px] truncate">{editExpExistingReceipt.originalName}</span>
                    <button
                      type="button"
                      onClick={() => setEditExpRemoveReceipt(true)}
                      className="text-slate-400 hover:text-rose-600 ml-1 cursor-pointer"
                      title="Retirer le justificatif"
                    >
                      ×
                    </button>
                  </span>
                )}
                <label className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-dashed border-slate-300 hover:border-[#0f3854] text-[11px] font-semibold text-slate-700 cursor-pointer bg-white">
                  <Paperclip className="w-3.5 h-3.5" />
                  <span>{editExpReceiptFile ? editExpReceiptFile.name : editExpExistingReceipt && !editExpRemoveReceipt ? 'Remplacer justif' : 'Joindre justif'}</span>
                  <input
                    type="file"
                    accept="image/*,application/pdf"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0] || null;
                      setEditExpReceiptFile(f);
                      if (f) setEditExpRemoveReceipt(false);
                    }}
                  />
                </label>
              </div>
            </div>

            {(() => {
              const ht = Math.round(parseFrNumber(editExpQty) * parseFrNumber(editExpUnitPrice) * 100) / 100;
              const ttc = Math.round(ht * (1 + editExpVatRate) * 100) / 100;
              return (
                <div className="p-3 bg-slate-50 rounded-lg border border-slate-200 flex items-center justify-between text-xs font-mono tabular-nums">
                  <span className="text-slate-500">TVA {Math.round(editExpVatRate * 1000) / 10}% ({formatEur(ttc)} TTC)</span>
                  <span className="font-bold text-emerald-700 text-sm">{formatEur(ht)} HT</span>
                </div>
              );
            })()}

            {/* Répartition sur 2 dossiers (ex. déplacement commun 50% / 50%) */}
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 space-y-2.5">
              <button
                type="button"
                onClick={() => setShowSplitPanel((v) => !v)}
                className="w-full flex items-center justify-between text-xs font-semibold text-[#0f3854] cursor-pointer"
              >
                <span className="inline-flex items-center gap-1.5">
                  <GitFork className="w-3.5 h-3.5" />
                  <span>Répartir ce frais sur 2 dossiers (ex. 50 % / 50 %)</span>
                </span>
                <ChevronDown className={`w-3.5 h-3.5 transition-transform ${showSplitPanel ? 'rotate-180' : ''}`} />
              </button>
              {showSplitPanel && (
                <div className="space-y-2.5 pt-2 border-t border-slate-200 text-xs">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-700 mb-1">2e dossier *</label>
                    <MissionRowCombobox
                      value={splitTargetMissionId}
                      missions={missions.filter((m) => m.id !== editingExpense?.mission_id)}
                      quickMissions={quickAccessMissions.filter((m) => m.id !== editingExpense?.mission_id)}
                      includeClosedMissions={includeClosedMissions}
                      allowCabinet={false}
                      onChange={setSplitTargetMissionId}
                    />
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <span className="text-[11px] text-slate-600">Part gardée sur {editingExpense?.mission_code} :</span>
                      <input
                        type="number"
                        min={1}
                        max={99}
                        value={splitKeepPercent}
                        onChange={(e) => setSplitKeepPercent(e.target.value)}
                        className="w-16 text-right px-2 py-1 rounded border border-slate-300 bg-white font-mono font-bold text-xs"
                      />
                      <span className="text-[11px] font-bold text-slate-600">%</span>
                    </div>
                    <div className="flex items-center gap-1">
                      {['50', '60', '70'].map((pct) => (
                        <button
                          key={pct}
                          type="button"
                          onClick={() => setSplitKeepPercent(pct)}
                          className={`px-2 py-0.5 rounded text-[10px] font-bold border cursor-pointer ${
                            splitKeepPercent === pct
                              ? 'bg-[#0f3854] text-white border-[#0f3854]'
                              : 'bg-white text-slate-600 border-slate-200'
                          }`}
                        >
                          {pct}/{100 - Number(pct)}
                        </button>
                      ))}
                    </div>
                  </div>
                  {(() => {
                    const pct = Math.min(99, Math.max(1, parseFrNumber(splitKeepPercent) || 50));
                    const totalHt = Number(editingExpense?.total_ht || 0);
                    const p1 = Math.round(totalHt * (pct / 100) * 100) / 100;
                    const p2 = Math.round((totalHt - p1) * 100) / 100;
                    const targetM = missionById.get(splitTargetMissionId);
                    return (
                      <div className="p-2 rounded-lg bg-white border border-emerald-200 text-[11px] text-slate-700 font-mono">
                        {formatEur(p1)} HT sur <strong>{editingExpense?.mission_code}</strong> ({pct}%) +{' '}
                        {formatEur(p2)} HT sur <strong>{targetM?.code || '2e dossier'}</strong> ({100 - pct}%)
                      </div>
                    );
                  })()}
                  <button
                    type="button"
                    disabled={loading || !splitTargetMissionId}
                    onClick={handleConfirmSplitExisting}
                    className="w-full py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold disabled:opacity-50 cursor-pointer"
                  >
                    Appliquer la répartition sur les 2 dossiers
                  </button>
                </div>
              )}
            </div>

            <div className="pt-3 border-t border-slate-100 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={handleCloseModal}
                disabled={loading}
                className="px-4 py-2 rounded-lg border border-slate-300 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Fermer
              </button>
              <button
                type="submit"
                disabled={loading}
                className="px-5 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Check className="w-4 h-4" />
                <span>{loading ? 'Enregistrement…' : 'Enregistrer la modification'}</span>
              </button>
            </div>
          </form>
        ) : modalMode === 'batch' ? (
          /* ==================== MODE 2 : FEUILLE MULTI-DOSSIERS TEMPS & FRAIS ==================== */
          <form onSubmit={handleBatchSubmit} className="flex flex-col flex-1 min-h-0">
            {/* Barre de contexte + raccourcis multi-lignes */}
            <div className="px-5 py-3 bg-slate-50/60 border-b border-slate-200/80 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="flex flex-wrap items-center gap-3">
                  <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 font-medium">
                    <span>Date par défaut</span>
                    <input
                      type="date"
                      value={defaultDate}
                      onChange={(e) => handleDefaultDateChange(e.target.value)}
                      className="px-2 py-1 rounded-lg border border-slate-300 bg-white text-xs font-mono text-slate-800 focus:outline-none focus:border-[#0f3854]"
                    />
                  </label>

                  <label className="inline-flex items-center gap-1.5 text-xs text-slate-500 cursor-pointer hover:text-slate-800">
                    <input
                      type="checkbox"
                      checked={includeClosedMissions}
                      onChange={(e) => setIncludeClosedMissions(e.target.checked)}
                      className="rounded border-slate-300 text-[#0f3854] w-3.5 h-3.5"
                    />
                    <Archive className="w-3.5 h-3.5" />
                    <span>Inclure dossiers clos</span>
                  </label>
                </div>

                {/* Boutons d'ajout rapide de lignes */}
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => addRow('activity')}
                    className="px-2.5 py-1.5 rounded-lg bg-white hover:bg-sky-50 border border-slate-300 hover:border-[#0f3854] text-xs font-semibold text-slate-800 inline-flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <Plus className="w-3.5 h-3.5 text-[#0f3854]" />
                    <span>Ligne temps</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => addRow('expense')}
                    className="px-2.5 py-1.5 rounded-lg bg-white hover:bg-emerald-50 border border-slate-300 hover:border-emerald-600 text-xs font-semibold text-slate-800 inline-flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <Plus className="w-3.5 h-3.5 text-emerald-600" />
                    <span>Ligne frais / km</span>
                  </button>
                  <button
                    type="button"
                    onClick={addDeplacementPack}
                    title="Ajoute 4 lignes pré-remplies sur le dossier courant : Expertise + Déplacement + Frais km + Péage"
                    className="px-2.5 py-1.5 rounded-lg bg-sky-50 hover:bg-sky-100 border border-sky-200 text-xs font-semibold text-[#0f3854] inline-flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <Car className="w-3.5 h-3.5" />
                    <span>+ Pack déplacement</span>
                  </button>
                </div>
              </div>

              {/* Accès rapide multi-dossiers en 1 clic */}
              {quickAccessMissions.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  <span className="text-slate-500 font-medium mr-0.5">Ajouter une ligne sur :</span>
                  {quickAccessMissions.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => handleQuickMissionClick(m.id)}
                      title={`${m.code} — ${m.title}`}
                      className="px-2 py-0.5 rounded-md bg-white hover:bg-[#0f3854] text-slate-700 hover:text-white border border-slate-200 hover:border-[#0f3854] font-mono font-semibold transition-colors cursor-pointer whitespace-nowrap"
                    >
                      + {m.code}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => handleQuickMissionClick('CABINET')}
                    className="px-2 py-0.5 rounded-md bg-white hover:bg-slate-800 text-slate-600 hover:text-white border border-slate-200 font-semibold transition-colors cursor-pointer whitespace-nowrap"
                  >
                    + Frais cabinet
                  </button>
                </div>
              )}
            </div>

            {/* Liste scrollable des lignes (pb-48 pour ne jamais couper le dropdown de la dernière ligne) */}
            <div className="flex-1 overflow-y-auto divide-y divide-slate-200/80 pb-48">
              {rows.map((row, idx) => {
                const calc = computeRowAmounts(row);
                const rowErr = rowErrors[row.id];
                const mObj = row.missionId !== 'CABINET' ? missionById.get(row.missionId) : null;

                return (
                  <div
                    key={row.id}
                    className={`px-5 py-3.5 transition-colors ${
                      rowErr ? 'bg-rose-50/40' : 'hover:bg-slate-50/50'
                    }`}
                  >
                    {/* Ligne supérieure : Index + Switch Temps/Frais + Dossier + Date + Montant + Actions */}
                    <div className="grid grid-cols-1 lg:grid-cols-12 gap-2.5 items-center">
                      {/* Numéro + Switch Temps / Frais */}
                      <div className="lg:col-span-2 flex items-center gap-2">
                        <span className="text-[11px] font-mono font-semibold text-slate-400 w-4 text-right shrink-0">
                          {idx + 1}.
                        </span>
                        <div className="inline-flex rounded-lg bg-slate-100 p-0.5 border border-slate-200/80 w-full sm:w-auto">
                          <button
                            type="button"
                            onClick={() => handleRowKindChange(row.id, 'activity')}
                            className={`flex-1 sm:flex-none px-2.5 py-1 rounded-md text-[11px] font-semibold transition-all cursor-pointer whitespace-nowrap ${
                              row.kind === 'activity'
                                ? 'bg-white text-[#0f3854] shadow-2xs'
                                : 'text-slate-500 hover:text-slate-800'
                            }`}
                          >
                            Temps
                          </button>
                          <button
                            type="button"
                            onClick={() => handleRowKindChange(row.id, 'expense')}
                            className={`flex-1 sm:flex-none px-2.5 py-1 rounded-md text-[11px] font-semibold transition-all cursor-pointer whitespace-nowrap ${
                              row.kind === 'expense'
                                ? 'bg-white text-emerald-700 shadow-2xs'
                                : 'text-slate-500 hover:text-slate-800'
                            }`}
                          >
                            Frais
                          </button>
                        </div>
                      </div>

                      {/* Dossier (ou bascule directe Frais de dossier / Frais cabinet hors dossier) */}
                      <div className="lg:col-span-5 space-y-1">
                        {row.kind === 'expense' && (
                          <div className="inline-flex items-center gap-1 text-[10px]">
                            <button
                              type="button"
                              onClick={() => {
                                if (row.missionId === 'CABINET') {
                                  const anchor = getAnchorMission();
                                  handleRowMissionChange(row.id, anchor.id);
                                }
                              }}
                              className={`px-2 py-0.5 rounded font-semibold transition-colors cursor-pointer ${
                                row.missionId !== 'CABINET'
                                  ? 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                                  : 'bg-slate-100 text-slate-500 hover:text-slate-800 border border-slate-200'
                              }`}
                            >
                              Frais de dossier (déplacement)
                            </button>
                            <button
                              type="button"
                              onClick={() => handleRowMissionChange(row.id, 'CABINET')}
                              className={`px-2 py-0.5 rounded font-semibold transition-colors cursor-pointer ${
                                row.missionId === 'CABINET'
                                  ? 'bg-[#0f3854] text-white border border-[#0f3854]'
                                  : 'bg-slate-100 text-slate-600 hover:text-slate-900 border border-slate-200'
                              }`}
                            >
                              Frais cabinet (hors dossier)
                            </button>
                          </div>
                        )}
                        <MissionRowCombobox
                          value={row.missionId}
                          missions={missions}
                          quickMissions={quickAccessMissions}
                          includeClosedMissions={includeClosedMissions}
                          allowCabinet={row.kind === 'expense'}
                          onChange={(nextId) => handleRowMissionChange(row.id, nextId)}
                          hasError={Boolean(rowErr && !row.missionId)}
                        />
                      </div>

                      {/* Date */}
                      <div className="lg:col-span-2">
                        <input
                          type="date"
                          value={row.date}
                          onChange={(e) => updateRow(row.id, (r) => ({ ...r, date: e.target.value }))}
                          aria-label="Date de la ligne"
                          className="w-full text-xs rounded-lg border border-slate-300 bg-white px-2 py-1.5 font-mono text-slate-800 focus:outline-none focus:border-[#0f3854]"
                        />
                      </div>

                      {/* Montant live + Actions ligne */}
                      <div className="lg:col-span-3 flex items-center justify-between lg:justify-end gap-2">
                        <div className="text-left lg:text-right font-mono tabular-nums">
                          <div
                            className={`text-xs font-bold ${
                              row.kind === 'activity' ? 'text-[#0f3854]' : 'text-emerald-700'
                            }`}
                          >
                            {formatEur(calc.ht)} HT
                          </div>
                          <div className="text-[10px] text-slate-400">
                            {row.kind === 'activity'
                              ? `${calc.rate} €/h`
                              : `TVA ${Math.round(row.expVatRate * 1000) / 10}% · ${formatEur(calc.ttc)} TTC`}
                          </div>
                        </div>

                        <div className="inline-flex items-center gap-1 shrink-0">
                          {row.missionId !== 'CABINET' && (
                            <button
                              type="button"
                              onClick={() => splitRowFiftyFifty(idx)}
                              title="Répartir cette ligne à 50 % / 50 % sur 2 dossiers"
                              className="px-1.5 py-1 rounded-lg text-[10px] font-bold text-slate-500 hover:text-[#0f3854] hover:bg-sky-50 border border-transparent hover:border-sky-200 inline-flex items-center gap-0.5 transition-colors cursor-pointer"
                            >
                              <GitFork className="w-3 h-3" />
                              <span>50/50</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => duplicateRowForSameMission(idx)}
                            title="Ajouter une autre ligne sur ce même dossier"
                            className="p-1.5 rounded-lg text-slate-500 hover:text-[#0f3854] hover:bg-sky-50 border border-transparent hover:border-sky-200 transition-colors cursor-pointer"
                          >
                            <Copy className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => removeRow(row.id)}
                            disabled={rows.length === 1}
                            title="Supprimer cette ligne"
                            className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    </div>

                    {/* Ligne inférieure : Détails Temps ou Détails Frais */}
                    {row.kind === 'activity' ? (
                      <div className="mt-2.5 lg:pl-6 grid grid-cols-1 lg:grid-cols-12 gap-2.5 items-center">
                        {/* Catégorie d'activité */}
                        <div className="lg:col-span-4">
                          <select
                            value={row.category}
                            onChange={(e) =>
                              updateRow(row.id, (r) => ({
                                ...r,
                                category: e.target.value as ActivityCategory,
                              }))
                            }
                            aria-label="Catégorie d'activité"
                            className="w-full text-xs rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-medium text-slate-800 focus:outline-none focus:border-[#0f3854]"
                          >
                            {ACTIVITY_QUICK_CHIPS.map((c) => (
                              <option key={c.value} value={c.value}>
                                {c.shortLabel}
                                {c.hint ? ` (${mObj?.custom_travel_rate || 135} €/h)` : ''}
                              </option>
                            ))}
                          </select>
                        </div>

                        {/* Durée + boutons rapides */}
                        <div className="lg:col-span-4 flex flex-wrap items-center gap-1.5">
                          <div className="relative w-20 shrink-0">
                            <input
                              type="text"
                              value={row.hours}
                              onChange={(e) => updateRow(row.id, (r) => ({ ...r, hours: e.target.value }))}
                              placeholder="1,5"
                              aria-label="Durée en heures"
                              className={`w-full text-right pr-5 pl-2 py-1.5 rounded-lg border bg-white text-xs font-mono font-bold text-slate-900 focus:outline-none focus:ring-1 ${
                                rowErr
                                  ? 'border-rose-400 focus:border-rose-500 focus:ring-rose-500'
                                  : 'border-slate-300 focus:border-[#0f3854] focus:ring-[#0f3854]'
                              }`}
                            />
                            <span className="text-[11px] font-mono text-slate-400 absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none">
                              h
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-1">
                            {QUICK_HOURS_PRESETS.map((p) => (
                              <button
                                key={p.val}
                                type="button"
                                onClick={() => updateRow(row.id, (r) => ({ ...r, hours: p.val }))}
                                className={`px-1.5 py-1 rounded-md text-[11px] font-mono font-semibold border transition-colors cursor-pointer ${
                                  row.hours.replace(',', '.') === p.val
                                    ? 'bg-[#0f3854] text-white border-[#0f3854]'
                                    : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
                                }`}
                              >
                                {p.label}
                              </button>
                            ))}
                          </div>
                        </div>

                        {/* Mémo interne facultatif */}
                        <div className="lg:col-span-4">
                          <input
                            type="text"
                            value={row.notes}
                            onChange={(e) => updateRow(row.id, (r) => ({ ...r, notes: e.target.value }))}
                            placeholder="Mémo interne (facultatif, hors facture)…"
                            className="w-full text-xs rounded-lg border border-slate-200 bg-slate-50/70 focus:bg-white px-2.5 py-1.5 text-slate-800 placeholder:text-slate-400 focus:outline-none focus:border-[#0f3854]"
                          />
                        </div>
                      </div>
                    ) : (
                      <div
                        onDragOver={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setDraggingReceiptRowId(row.id);
                        }}
                        onDragLeave={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          if (draggingReceiptRowId === row.id) setDraggingReceiptRowId(null);
                        }}
                        onDrop={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setDraggingReceiptRowId(null);
                          const dropped = e.dataTransfer?.files?.[0];
                          if (dropped) {
                            updateRow(row.id, (r) => ({ ...r, receiptFile: dropped }));
                          }
                        }}
                        className={`mt-2.5 lg:pl-6 grid grid-cols-2 sm:grid-cols-12 gap-2 items-center rounded-xl transition-colors ${
                          draggingReceiptRowId === row.id ? 'bg-sky-50/90 ring-2 ring-[#0f3854] p-1.5' : ''
                        }`}
                      >
                        {/* Nature frais */}
                        <div className="col-span-2 sm:col-span-3">
                          <select
                            value={row.expCategory}
                            onChange={(e) =>
                              handleRowExpenseCategoryChange(row.id, e.target.value as ExpenseCategoryKey)
                            }
                            aria-label="Nature de frais"
                            className="w-full text-xs rounded-lg border border-slate-300 bg-white px-2 py-1.5 font-medium text-slate-800 focus:outline-none focus:border-[#0f3854]"
                          >
                            {row.missionId !== 'CABINET' && (
                              <option value="km">Frais km ({mObj?.custom_km_rate || 0.95} €/km)</option>
                            )}
                            <option value="train">Train (SNCF)</option>
                            <option value="avion">Avion</option>
                            <option value="transport">Transport (métro, tram, bus, train, avion)</option>
                            <option value="peage">Péage</option>
                            <option value="parking">Parking</option>
                            <option value="repas">Repas</option>
                            <option value="hotel">Hôtel</option>
                            <option value="taxi">Taxi</option>
                            <option value="location_voiture">Location voiture</option>
                            <option value="autre">
                              {row.missionId === 'CABINET' ? 'Frais généraux / Autre' : 'Autre frais'}
                            </option>
                          </select>
                        </div>

                        {/* Qté / Km */}
                        <div className="col-span-1 sm:col-span-2">
                          <div className="relative">
                            <input
                              type="text"
                              value={row.expQty}
                              onChange={(e) => updateRow(row.id, (r) => ({ ...r, expQty: e.target.value }))}
                              placeholder={row.expCategory === 'km' ? 'ex: 140' : '1'}
                              aria-label={row.expCategory === 'km' ? 'Distance en km' : 'Quantité'}
                              className={`w-full text-right pr-7 pl-2 py-1.5 rounded-lg border bg-white text-xs font-mono font-semibold text-slate-900 focus:outline-none ${
                                rowErr && parseFrNumber(row.expQty) <= 0
                                  ? 'border-rose-400 focus:border-rose-500'
                                  : 'border-slate-300 focus:border-[#0f3854]'
                              }`}
                            />
                            <span className="text-[10px] font-mono text-slate-400 absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none">
                              {row.expCategory === 'km' ? 'km' : 'qté'}
                            </span>
                          </div>
                        </div>

                        {/* Prix Unitaire HT */}
                        <div className="col-span-1 sm:col-span-2">
                          <div className="relative">
                            <input
                              type="text"
                              value={row.expUnitPrice}
                              onChange={(e) =>
                                updateRow(row.id, (r) => ({ ...r, expUnitPrice: e.target.value }))
                              }
                              placeholder="0,00"
                              aria-label="Prix unitaire HT"
                              className={`w-full text-right pr-8 pl-2 py-1.5 rounded-lg border bg-white text-xs font-mono font-bold text-slate-900 focus:outline-none ${
                                rowErr && parseFrNumber(row.expUnitPrice) <= 0
                                  ? 'border-rose-400 focus:border-rose-500'
                                  : 'border-slate-300 focus:border-[#0f3854]'
                              }`}
                            />
                            <span className="text-[10px] font-mono text-slate-400 absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none">
                              € HT
                            </span>
                          </div>
                        </div>

                        {/* Libellé + TVA (pour Cabinet) + Justificatif */}
                        <div className="col-span-2 sm:col-span-5 flex items-center gap-1.5">
                          {row.missionId === 'CABINET' && (
                            <select
                              value={String(row.expVatRate)}
                              onChange={(e) =>
                                updateRow(row.id, (r) => ({
                                  ...r,
                                  expVatRate: parseFloat(e.target.value) || 0,
                                }))
                              }
                              aria-label="Taux de TVA"
                              title="Taux de TVA"
                              className="shrink-0 text-[11px] font-mono font-semibold rounded-lg border border-slate-300 bg-white px-1.5 py-1.5 text-slate-800 focus:outline-none focus:border-[#0f3854]"
                            >
                              <option value="0.2">TVA 20%</option>
                              <option value="0.1">TVA 10%</option>
                              <option value="0.055">TVA 5,5%</option>
                              <option value="0">TVA 0%</option>
                            </select>
                          )}
                          <input
                            type="text"
                            value={row.expLabel}
                            onChange={(e) => updateRow(row.id, (r) => ({ ...r, expLabel: e.target.value }))}
                            placeholder="Libellé facture"
                            className="w-full min-w-0 text-xs rounded-lg border border-slate-200 bg-slate-50/70 focus:bg-white px-2 py-1.5 text-slate-800 focus:outline-none focus:border-[#0f3854]"
                          />
                          <label
                            title={
                              row.receiptFile
                                ? `Justificatif joint : ${row.receiptFile.name}`
                                : 'Cliquez ou glissez-déposez un justificatif PDF / photo (facultatif)'
                            }
                            className={`inline-flex items-center gap-1 px-2 py-1.5 rounded-lg border border-dashed shrink-0 cursor-pointer transition-colors text-[11px] font-semibold ${
                              draggingReceiptRowId === row.id
                                ? 'bg-sky-100 border-[#0f3854] text-[#0f3854]'
                                : row.receiptFile
                                ? 'bg-emerald-50 border-emerald-300 text-emerald-700'
                                : 'bg-white border-slate-300 text-slate-600 hover:text-[#0f3854] hover:border-[#0f3854]'
                            }`}
                          >
                            <Paperclip className="w-3.5 h-3.5 shrink-0" />
                            <span className="hidden sm:inline">
                              {draggingReceiptRowId === row.id
                                ? 'Déposer'
                                : row.receiptFile
                                ? 'Joint ✓'
                                : 'Glisser justif'}
                            </span>
                            <input
                              type="file"
                              accept="image/*,application/pdf"
                              capture="environment"
                              className="hidden"
                              onChange={(e) => {
                                const file = e.target.files?.[0] || null;
                                updateRow(row.id, (r) => ({ ...r, receiptFile: file }));
                              }}
                            />
                          </label>
                        </div>

                        {/* Barre Carte SNCF (-30 % -> ÷ 0,7) pour Train & Transport */}
                        {row.missionId !== 'CABINET' && (row.expCategory === 'train' || row.expCategory === 'transport') && (
                          <div className="col-span-2 sm:col-span-12 flex flex-wrap items-center gap-2 pt-1">
                            <button
                              type="button"
                              onClick={() => handleToggleRowSncfCard(row.id)}
                              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer ${
                                row.sncfCardApplied
                                  ? 'bg-violet-600 text-white border-violet-600'
                                  : 'bg-violet-50 text-violet-800 border-violet-200 hover:bg-violet-100'
                              }`}
                            >
                              <Ticket className="w-3.5 h-3.5" />
                              <span>Carte SNCF -30 % (÷ 0,7)</span>
                            </button>
                            {row.sncfCardApplied && (
                              <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-violet-900 bg-violet-50/80 px-2.5 py-1 rounded-lg border border-violet-200">
                                <span>Payé SNCF :</span>
                                <input
                                  type="text"
                                  value={row.sncfPaidAmount}
                                  onChange={(e) => {
                                    const raw = e.target.value;
                                    const paid = parseFrNumber(raw);
                                    const fullFare = paid > 0 ? computeSncfFullFare(paid) : 0;
                                    updateRow(row.id, (r) => ({
                                      ...r,
                                      sncfPaidAmount: raw,
                                      expUnitPrice: fullFare > 0 ? String(fullFare) : '',
                                    }));
                                  }}
                                  placeholder="100"
                                  className="w-16 text-right px-1.5 py-0.5 rounded border border-violet-300 bg-white font-mono font-bold text-violet-950"
                                />
                                <span className="font-mono">
                                  € → Facturé client : <strong>{formatEur(parseFrNumber(row.expUnitPrice))}</strong> HT (compta à {row.sncfPaidAmount || '0'} €)
                                </span>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    )}

                    {/* Inline error or attached receipt filename */}
                    {(rowErr || row.receiptFile) && (
                      <div className="mt-1.5 lg:pl-6 flex flex-wrap items-center gap-3 text-[11px]">
                        {rowErr && (
                          <span className="text-rose-700 font-semibold inline-flex items-center gap-1">
                            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                            {rowErr}
                          </span>
                        )}
                        {row.receiptFile && (
                          <span className="text-emerald-700 font-medium inline-flex items-center gap-1">
                            <Paperclip className="w-3 h-3" />
                            <span>{row.receiptFile.name}</span>
                            <button
                              type="button"
                              onClick={() => updateRow(row.id, (r) => ({ ...r, receiptFile: null }))}
                              className="text-slate-400 hover:text-rose-600 ml-1 cursor-pointer"
                              title="Retirer le justificatif"
                            >
                              ×
                            </button>
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}

              {/* Bouton discret en fin de liste pour ajouter une ligne sans remonter */}
              <div className="px-5 py-3 bg-slate-50/40 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => addRow('activity')}
                  className="text-xs font-semibold text-[#0f3854] hover:underline inline-flex items-center gap-1 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Ajouter une ligne temps</span>
                </button>
                <span className="text-slate-300" aria-hidden="true">·</span>
                <button
                  type="button"
                  onClick={() => addRow('expense')}
                  className="text-xs font-semibold text-emerald-700 hover:underline inline-flex items-center gap-1 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Ajouter une ligne frais / km</span>
                </button>
              </div>
            </div>

            {/* Footer récapitulatif & enregistrement global */}
            <div className="px-5 py-3.5 bg-white border-t border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="text-xs text-slate-600 font-mono tabular-nums flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <strong className="text-slate-900">
                  {batchSummary.rowCount} ligne{batchSummary.rowCount > 1 ? 's' : ''}
                </strong>
                <span className="text-slate-300">·</span>
                <span>
                  {batchSummary.missionCount} dossier{batchSummary.missionCount > 1 ? 's' : ''}
                </span>
                {batchSummary.totalHours > 0 && (
                  <>
                    <span className="text-slate-300">·</span>
                    <strong className="text-slate-900">{formatHoursFr(batchSummary.totalHours)} h</strong>
                  </>
                )}
                <span className="text-slate-300">·</span>
                <strong className="text-[#0f3854] text-sm">{formatEur(batchSummary.totalHT)} HT</strong>
              </div>

              <div className="flex items-center gap-2 w-full sm:w-auto">
                <button
                  type="button"
                  onClick={handleCloseModal}
                  disabled={loading}
                  className="flex-1 sm:flex-none px-4 py-2 rounded-lg border border-slate-300 text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={loading}
                  className="flex-1 sm:flex-none px-5 py-2 rounded-lg bg-[#0f3854] hover:bg-[#16496d] text-white text-xs font-semibold shadow-xs transition-colors inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap disabled:opacity-60"
                >
                  <Check className="w-4 h-4 shrink-0" />
                  <span>
                    {loading
                      ? 'Enregistrement…'
                      : batchSummary.rowCount > 1
                        ? `Tout enregistrer (${batchSummary.rowCount} lignes)`
                        : 'Enregistrer'}
                  </span>
                </button>
              </div>
            </div>
          </form>
        ) : (
          /* ==================== MODE 3 : PHOTO TERRAIN ==================== */
          <div className="p-5 space-y-4 overflow-y-auto flex-1">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-xs font-semibold text-slate-800">Dossier *</label>
                <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-500 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeClosedMissions}
                    onChange={(e) => setIncludeClosedMissions(e.target.checked)}
                    className="rounded border-slate-300 text-[#0f3854] w-3.5 h-3.5"
                  />
                  <span>Inclure clos</span>
                </label>
              </div>
              <MissionRowCombobox
                value={photoMissionId}
                missions={missions}
                quickMissions={quickAccessMissions}
                includeClosedMissions={includeClosedMissions}
                allowCabinet={false}
                onChange={setPhotoMissionId}
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Date</label>
              <input
                type="date"
                value={photoDate}
                onChange={(e) => setPhotoDate(e.target.value)}
                className="w-full text-xs rounded-lg border-slate-300 py-2 px-2.5 bg-white border font-mono"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Type de document terrain *</label>
              <div className="grid grid-cols-3 gap-2">
                {[
                  { id: 'constat', label: 'Constat technique', icon: Camera },
                  { id: 'emargement', label: "Feuille d'émargement", icon: Users },
                  { id: 'justificatif', label: 'Reçu / Facturette', icon: Receipt },
                ].map((pt) => (
                  <button
                    key={pt.id}
                    type="button"
                    onClick={() => setPhotoType(pt.id as 'constat' | 'emargement' | 'justificatif')}
                    className={`p-2.5 rounded-lg border text-center transition-all cursor-pointer ${
                      photoType === pt.id
                        ? 'bg-sky-50 border-[#0f3854] text-[#0f3854] font-semibold'
                        : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    <pt.icon className="w-4 h-4 mx-auto mb-1" />
                    <span className="text-[11px] block">{pt.label}</span>
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Légende / Titre de la photo</label>
              <input
                type="text"
                value={photoCaption}
                onChange={(e) => setPhotoCaption(e.target.value)}
                placeholder={
                  photoType === 'emargement'
                    ? "Feuille d'émargement réunion contradictoire du jour"
                    : photoType === 'justificatif'
                      ? 'Ticket péage / parking'
                      : 'Constat fissure tablier / essieu / traverse'
                }
                className="w-full text-xs rounded-lg border-slate-300 py-2 px-2.5 bg-white border"
              />
            </div>

            <div className="p-4 border-2 border-dashed border-slate-300 rounded-xl text-center bg-slate-50/70 hover:bg-slate-100 transition-colors">
              <input
                type="file"
                id="camera-upload-input"
                accept="image/*"
                capture="environment"
                onChange={(e) => {
                  if (e.target.files && e.target.files[0]) {
                    setPhotoFile(e.target.files[0]);
                    setPhotoPreviewUrl(URL.createObjectURL(e.target.files[0]));
                  }
                }}
                className="hidden"
              />
              {photoPreviewUrl ? (
                <div className="space-y-2">
                  <img
                    src={photoPreviewUrl}
                    alt="Aperçu"
                    className="max-h-44 mx-auto rounded-lg object-contain border border-slate-200"
                  />
                  <p className="text-xs font-medium text-slate-700">
                    {photoFile?.name} ({Math.round((photoFile?.size || 0) / 1024)} Ko)
                  </p>
                  <label
                    htmlFor="camera-upload-input"
                    className="text-xs text-[#0f3854] hover:underline font-semibold cursor-pointer inline-block mt-1"
                  >
                    Reprendre la photo
                  </label>
                </div>
              ) : (
                <label htmlFor="camera-upload-input" className="cursor-pointer block space-y-2 py-3">
                  <div className="w-12 h-12 rounded-full bg-[#0f3854]/10 text-[#0f3854] flex items-center justify-center mx-auto">
                    <Camera className="w-6 h-6" />
                  </div>
                  <div>
                    <span className="text-xs font-bold text-slate-800 block">Prendre ou glisser une photo</span>
                    <span className="text-[11px] text-slate-500 block mt-0.5">
                      Rattachée au dossier et synchronisée dans le Drive local
                    </span>
                  </div>
                </label>
              )}
            </div>

            {photoType !== 'justificatif' && (
              <label className="flex items-center space-x-2 cursor-pointer text-xs text-slate-700">
                <input
                  type="checkbox"
                  checked={photoForReport}
                  onChange={(e) => setPhotoForReport(e.target.checked)}
                  className="rounded border-slate-300 text-[#0f3854]"
                />
                <span>Sélectionner directement cette photo pour le rapport Word</span>
              </label>
            )}

            <div className="pt-3 border-t border-slate-100 flex flex-col-reverse sm:flex-row sm:items-center sm:justify-between gap-2">
              <button
                type="button"
                onClick={() => handlePhotoSubmit(true)}
                disabled={loading}
                className="px-3.5 py-2 rounded-lg border border-sky-200 bg-sky-50 hover:bg-sky-100 text-xs font-semibold text-[#0f3854] cursor-pointer"
              >
                + Enregistrer et photo suivante
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleCloseModal}
                  disabled={loading}
                  className="px-4 py-2 rounded-lg border border-slate-300 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  {photoCountSaved > 0 ? 'Terminer' : 'Fermer'}
                </button>
                <button
                  type="button"
                  onClick={() => handlePhotoSubmit(false)}
                  disabled={loading}
                  className="px-5 py-2 rounded-lg bg-[#0f3854] hover:bg-[#16496d] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Check className="w-4 h-4" />
                  <span>{loading ? 'Enregistrement…' : 'Enregistrer'}</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
