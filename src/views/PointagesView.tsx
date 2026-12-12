import React, { useState, useEffect, useMemo } from 'react';
import {
  Clock,
  Search,
  Plus,
  ChevronDown,
  ChevronRight,
  Receipt,
  FolderOpen,
  Trash2,
  Pencil,
  Calendar,
  List,
  Layers,
  AlertCircle,
  Check,
  Zap,
  CalendarRange,
  CalendarDays,
} from 'lucide-react';
import {
  Activity,
  ActivityCategory,
  ACTIVITY_CATEGORY_LABELS,
  Expense,
  EXPENSE_CATEGORY_LABELS,
  Mission,
} from '@shared/types.js';
import { compareMissionCodesChrono } from '@shared/missionOrder.js';
import { QUICK_HOURS_PRESETS } from '@shared/hoursPresets.js';
import { api } from '../api.js';
import { flushPendingSyncToFirestore } from '../utils/firestoreSync.js';
import { WeeklyTimesheetGrid } from '../components/WeeklyTimesheetGrid.js';
import { MonthlyAnnualTimesheetGrid } from '../components/MonthlyAnnualTimesheetGrid.js';
import { CloudFileAnchor } from '../components/CloudFileLink.js';

interface EnrichedActivity extends Activity {
  mission_title?: string;
  insurance_client?: string;
  insured_party?: string;
  mission_status?: string;
  billing_threshold?: number;
  mission_hourly_rate?: number;
  mission_travel_rate?: number;
  invoice_number?: string | null;
  invoice_status?: string | null;
}

interface EnrichedExpense extends Expense {
  mission_title?: string;
  insurance_client?: string;
  insured_party?: string;
  mission_status?: string;
  invoice_number?: string | null;
  invoice_status?: string | null;
  receipt_path?: string | null;
}

interface PointagesViewProps {
  missions: Mission[];
  refreshTrigger?: number;
  initialViewMode?: 'by_mission' | 'chronological' | 'weekly' | 'monthly_annual' | 'expenses';
  weeklyTrigger?: number;
  recentMissionIds?: string[];
  onNavigateToMission: (codeOrId: string) => void;
  onNavigateToBilling: (missionCode: string) => void;
  onOpenQuickAdd: (missionId?: string, defaultTab?: 'activity' | 'expense') => void;
  onEditActivity: (act: Activity) => void;
  onEditExpense?: (exp: Expense) => void;
  onOpenAssistant: () => void;
  onDataChanged: () => void;
}

const CATEGORY_SHORT_LABELS: Record<string, string> = {
  expertise: 'Expertise',
  etude_documents: 'Étude / Gestion',
  redaction: 'Rédaction',
  visio: 'Visio',
  deplacement: 'Trajet',
  reunion_assureurs: 'Réunion assureurs',
  reunion_assure: 'Réunion assuré',
  analyse: 'Analyse',
  reunion: 'Réunion',
  echanges_tel: 'Échanges',
};

const CATEGORY_BADGE_CLASSES: Record<string, string> = {
  expertise: 'bg-[#0f3854]/10 text-[#0f3854]',
  etude_documents: 'bg-slate-100 text-slate-700',
  redaction: 'bg-indigo-50 text-indigo-800',
  visio: 'bg-cyan-50 text-cyan-800',
  deplacement: 'bg-amber-50 text-amber-800',
};

function formatDateFr(iso?: string | null): string {
  if (!iso) return '—';
  if (iso === '2025-12-31') return 'Reste 2025';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return iso;
  return `${m[3]}/${m[2]}/${m[1]}`;
}

function formatHoursFr(h: number): string {
  return (Math.round(h * 100) / 100).toString().replace('.', ',');
}

function formatEurFr(v: number): string {
  return (Math.round(v * 100) / 100).toLocaleString('fr-FR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function getTodayLocalIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

const POINTAGES_VIEW_MODE_KEY = 'vp_pointages_view_mode';

type PointagesViewMode = 'by_mission' | 'chronological' | 'weekly' | 'monthly_annual' | 'expenses';

function loadSavedPointagesViewMode(): PointagesViewMode {
  try {
    const raw = localStorage.getItem(POINTAGES_VIEW_MODE_KEY);
    if (
      raw === 'by_mission' ||
      raw === 'chronological' ||
      raw === 'weekly' ||
      raw === 'monthly_annual' ||
      raw === 'expenses'
    ) {
      return raw;
    }
  } catch {}
  return 'weekly';
}

export const PointagesView: React.FC<PointagesViewProps> = ({
  missions,
  refreshTrigger = 0,
  initialViewMode,
  weeklyTrigger = 0,
  recentMissionIds = [],
  onNavigateToMission,
  onNavigateToBilling,
  onOpenQuickAdd,
  onEditActivity,
  onEditExpense,
  onOpenAssistant,
  onDataChanged,
}) => {
  const [activities, setActivities] = useState<EnrichedActivity[]>([]);
  const [expenses, setExpenses] = useState<EnrichedExpense[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [confirmDeleteActivityId, setConfirmDeleteActivityId] = useState<string | null>(null);
  const [confirmDeleteExpenseId, setConfirmDeleteExpenseId] = useState<string | null>(null);

  const [viewMode, setViewMode] = useState<PointagesViewMode>(
    () => initialViewMode || loadSavedPointagesViewMode()
  );

  const selectViewMode = (mode: PointagesViewMode) => {
    setViewMode(mode);
    try {
      localStorage.setItem(POINTAGES_VIEW_MODE_KEY, mode);
    } catch {}
  };

  useEffect(() => {
    if (weeklyTrigger > 0) {
      selectViewMode('weekly');
    } else if (initialViewMode) {
      selectViewMode(initialViewMode);
    }
  }, [initialViewMode, weeklyTrigger]);
  const [statusFilter, setStatusFilter] = useState<'a_facturer' | 'all'>('a_facturer');
  const [periodFilter, setPeriodFilter] = useState<
    'all' | 'this_week' | 'this_month' | 'last_month' | '30d' | '2026' | 'reste2025' | 'custom'
  >('all');
  const [customDateFrom, setCustomDateFrom] = useState<string>(() => {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    return `${y}-${m}-01`;
  });
  const [customDateTo, setCustomDateTo] = useState<string>(getTodayLocalIso);
  const [sortBy, setSortBy] = useState<'code' | 'last_date' | 'total_ht' | 'hours'>('code');
  const [searchQuery, setSearchQuery] = useState('');
  const [expandedCodes, setExpandedCodes] = useState<Record<string, boolean>>({});
  const [deletingId, setDeletingId] = useState<string | null>(null);

  // Barre "Pointage express" (enchaîner des pointages en 2-3 clics sans ouvrir de fenêtre)
  const [expressMissionId, setExpressMissionId] = useState<string>('');
  const [expressMissionQuery, setExpressMissionQuery] = useState<string>('');
  const [showExpressDropdown, setShowExpressDropdown] = useState(false);
  const [expressCategory, setExpressCategory] = useState<ActivityCategory>('etude_documents');
  const [expressHours, setExpressHours] = useState<string>('1');
  const [expressDate, setExpressDate] = useState<string>(getTodayLocalIso);
  const [expressNotes, setExpressNotes] = useState<string>('');
  const [expressSaving, setExpressSaving] = useState(false);
  const [expressToast, setExpressToast] = useState<string | null>(null);

  const activeMissions = useMemo(
    () => missions.filter((m) => m.status !== 'cloture'),
    [missions]
  );

  const expressFilteredMissions = useMemo(() => {
    const q = expressMissionQuery.trim().toLowerCase();
    const pool = q ? missions : [...activeMissions];
    if (!q) {
      if (recentMissionIds.length > 0) {
        const rank = new Map(recentMissionIds.map((id, i) => [id, i]));
        pool.sort((a, b) => {
          const ra = rank.has(a.id) ? rank.get(a.id)! : 9999;
          const rb = rank.has(b.id) ? rank.get(b.id)! : 9999;
          return ra - rb;
        });
      }
      return pool.slice(0, 15);
    }
    return pool
      .filter(
        (m) =>
          m.code.toLowerCase().includes(q) ||
          m.title.toLowerCase().includes(q) ||
          (m.insurance_client || '').toLowerCase().includes(q) ||
          (m.insured_party || '').toLowerCase().includes(q)
      )
      .slice(0, 15);
  }, [missions, activeMissions, expressMissionQuery, recentMissionIds]);

  const expressSelectedMission = useMemo(
    () => missions.find((m) => m.id === expressMissionId) || null,
    [missions, expressMissionId]
  );

  const handleExpressSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const parsedH = parseFloat(expressHours.replace(',', '.')) || 0;
    if (!expressMissionId) {
      setError('Choisissez un dossier dans la barre de pointage express.');
      return;
    }
    if (parsedH <= 0) {
      setError("La durée doit être supérieure à 0.");
      return;
    }
    setExpressSaving(true);
    try {
      const target = missions.find((m) => m.id === expressMissionId);
      const rate =
        expressCategory === 'deplacement'
          ? target?.custom_travel_rate || 135
          : target?.custom_hourly_rate || 190;
      await api.addActivity({
        mission_id: expressMissionId,
        date: expressDate,
        category: expressCategory,
        label: ACTIVITY_CATEGORY_LABELS[expressCategory] || 'Étude de documents, gestion du dossier',
        hours: parsedH,
        hourly_rate: rate,
        notes: expressNotes.trim() || undefined,
        billable: true,
      });
      setExpressNotes('');
      setExpressToast(`✓ ${formatHoursFr(parsedH)} h pointées sur ${target?.code || 'le dossier'}`);
      setTimeout(() => setExpressToast(null), 3500);
      window.dispatchEvent(new CustomEvent('vp-mission-data-updated'));
      void flushPendingSyncToFirestore();
      await loadActivities();
      onDataChanged();
    } catch (err: any) {
      setError(err?.message || "Erreur lors de l'enregistrement du pointage.");
    } finally {
      setExpressSaving(false);
    }
  };

  const loadActivities = async () => {
    try {
      setError(null);
      const [actData, expData] = await Promise.all([
        api.getActivities(),
        api.getExpenses('all').catch(() => []),
      ]);
      setActivities(Array.isArray(actData) ? actData : []);
      setExpenses(Array.isArray(expData) ? expData : []);
    } catch (err: any) {
      setError(err?.message || 'Impossible de charger le tableau de pointage.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadActivities();
  }, [refreshTrigger]);

  const missionMap = useMemo(() => {
    const map = new Map<string, Mission>();
    for (const m of missions) {
      map.set(m.id, m);
      map.set(m.code.toUpperCase(), m);
    }
    return map;
  }, [missions]);

  const filteredActivities = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const now = new Date();
    now.setHours(0, 0, 0, 0);
    const fmt = (d: Date) =>
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

    const cutoff30 = new Date(now);
    cutoff30.setDate(now.getDate() - 30);
    const cutoff30Iso = fmt(cutoff30);

    const day = now.getDay();
    const mon = new Date(now);
    mon.setDate(now.getDate() + (day === 0 ? -6 : 1 - day));
    const sun = new Date(mon);
    sun.setDate(mon.getDate() + 6);
    const weekStartIso = fmt(mon);
    const weekEndIso = fmt(sun);

    const monthStartIso = fmt(new Date(now.getFullYear(), now.getMonth(), 1));
    const monthEndIso = fmt(new Date(now.getFullYear(), now.getMonth() + 1, 0));
    const lastMonthStartIso = fmt(new Date(now.getFullYear(), now.getMonth() - 1, 1));
    const lastMonthEndIso = fmt(new Date(now.getFullYear(), now.getMonth(), 0));

    return activities.filter((a) => {
      const dt = (a.date || '').slice(0, 10);
      if (statusFilter === 'a_facturer' && a.status !== 'a_facturer') return false;
      if (periodFilter === 'this_week' && (dt < weekStartIso || dt > weekEndIso)) return false;
      if (periodFilter === 'this_month' && (dt < monthStartIso || dt > monthEndIso)) return false;
      if (periodFilter === 'last_month' && (dt < lastMonthStartIso || dt > lastMonthEndIso)) return false;
      if (periodFilter === '30d' && dt < cutoff30Iso) return false;
      if (periodFilter === '2026' && !dt.startsWith('2026-')) return false;
      if (periodFilter === 'reste2025' && dt !== '2025-12-31') return false;
      if (periodFilter === 'custom') {
        if (customDateFrom && dt < customDateFrom) return false;
        if (customDateTo && dt > customDateTo) return false;
      }

      if (q) {
        const hay = `${a.mission_code || ''} ${a.mission_title || ''} ${a.insurance_client || ''} ${a.insured_party || ''} ${a.label || ''} ${a.date || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [activities, statusFilter, periodFilter, customDateFrom, customDateTo, searchQuery]);

  const filteredExpenses = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const now = new Date();
    now.setHours(0, 0, 0, 0);
    const fmt = (d: Date) =>
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

    const cutoff30 = new Date(now);
    cutoff30.setDate(now.getDate() - 30);
    const cutoff30Iso = fmt(cutoff30);

    const day = now.getDay();
    const mon = new Date(now);
    mon.setDate(now.getDate() + (day === 0 ? -6 : 1 - day));
    const sun = new Date(mon);
    sun.setDate(mon.getDate() + 6);
    const weekStartIso = fmt(mon);
    const weekEndIso = fmt(sun);

    const monthStartIso = fmt(new Date(now.getFullYear(), now.getMonth(), 1));
    const monthEndIso = fmt(new Date(now.getFullYear(), now.getMonth() + 1, 0));
    const lastMonthStartIso = fmt(new Date(now.getFullYear(), now.getMonth() - 1, 1));
    const lastMonthEndIso = fmt(new Date(now.getFullYear(), now.getMonth(), 0));

    return expenses.filter((e) => {
      const dt = (e.date || '').slice(0, 10);
      if (statusFilter === 'a_facturer' && e.status !== 'a_facturer') return false;
      if (periodFilter === 'this_week' && (dt < weekStartIso || dt > weekEndIso)) return false;
      if (periodFilter === 'this_month' && (dt < monthStartIso || dt > monthEndIso)) return false;
      if (periodFilter === 'last_month' && (dt < lastMonthStartIso || dt > lastMonthEndIso)) return false;
      if (periodFilter === '30d' && dt < cutoff30Iso) return false;
      if (periodFilter === '2026' && !dt.startsWith('2026-')) return false;
      if (periodFilter === 'reste2025' && dt !== '2025-12-31') return false;
      if (periodFilter === 'custom') {
        if (customDateFrom && dt < customDateFrom) return false;
        if (customDateTo && dt > customDateTo) return false;
      }
      if (q) {
        const catLabel = EXPENSE_CATEGORY_LABELS[e.category as keyof typeof EXPENSE_CATEGORY_LABELS] || e.category || '';
        const hay = `${e.mission_code || ''} ${e.mission_title || ''} ${e.insurance_client || ''} ${e.insured_party || ''} ${e.label || ''} ${catLabel} ${e.date || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [expenses, statusFilter, periodFilter, customDateFrom, customDateTo, searchQuery]);

  const filteredExpensesTotalHT = useMemo(
    () => Math.round(filteredExpenses.reduce((s, e) => s + (Number(e.total_ht) || 0), 0) * 100) / 100,
    [filteredExpenses]
  );
  const filteredExpensesTotalTTC = useMemo(
    () => Math.round(filteredExpenses.reduce((s, e) => s + (Number(e.total_ttc) || 0), 0) * 100) / 100,
    [filteredExpenses]
  );

  const groupedByMission = useMemo(() => {
    const map = new Map<
      string,
      {
        missionId: string;
        missionCode: string;
        missionTitle: string;
        client: string;
        billingThreshold: number;
        totalHours: number;
        expertiseHours: number;
        travelHours: number;
        visioHours: number;
        redactionHours: number;
        etudeHours: number;
        totalHT: number;
        lastDate: string;
        firstDate: string;
        items: EnrichedActivity[];
      }
    >();

    for (const act of filteredActivities) {
      const codeKey = act.mission_code || act.mission_id;
      const mInfo = missionMap.get(act.mission_id) || missionMap.get((act.mission_code || '').toUpperCase());
      const existing = map.get(codeKey);
      const h = Number(act.hours) || 0;
      const ht = Number(act.total_ht) || 0;
      const cat = act.category;

      if (existing) {
        existing.totalHours = Math.round((existing.totalHours + h) * 100) / 100;
        if (cat === 'expertise') existing.expertiseHours = Math.round((existing.expertiseHours + h) * 100) / 100;
        else if (cat === 'deplacement') existing.travelHours = Math.round((existing.travelHours + h) * 100) / 100;
        else if (cat === 'visio') existing.visioHours = Math.round((existing.visioHours + h) * 100) / 100;
        else if (cat === 'redaction') existing.redactionHours = Math.round((existing.redactionHours + h) * 100) / 100;
        else existing.etudeHours = Math.round((existing.etudeHours + h) * 100) / 100;
        existing.totalHT = Math.round((existing.totalHT + ht) * 100) / 100;
        if (act.date > existing.lastDate) existing.lastDate = act.date;
        if (act.date < existing.firstDate) existing.firstDate = act.date;
        existing.items.push(act);
      } else {
        map.set(codeKey, {
          missionId: act.mission_id,
          missionCode: act.mission_code,
          missionTitle: act.mission_title || mInfo?.title || 'Dossier d’expertise',
          client: act.insurance_client || mInfo?.insurance_client || '—',
          billingThreshold: Number(act.billing_threshold || mInfo?.custom_billing_threshold || 3500),
          totalHours: h,
          expertiseHours: cat === 'expertise' ? h : 0,
          travelHours: cat === 'deplacement' ? h : 0,
          visioHours: cat === 'visio' ? h : 0,
          redactionHours: cat === 'redaction' ? h : 0,
          etudeHours: !['expertise', 'deplacement', 'visio', 'redaction'].includes(cat) ? h : 0,
          totalHT: ht,
          lastDate: act.date,
          firstDate: act.date,
          items: [act],
        });
      }
    }

    const list = Array.from(map.values());
    list.sort((a, b) => {
      if (sortBy === 'total_ht') return b.totalHT - a.totalHT;
      if (sortBy === 'hours') return b.totalHours - a.totalHours;
      if (sortBy === 'last_date') return b.lastDate.localeCompare(a.lastDate) || compareMissionCodesChrono(a.missionCode, b.missionCode);
      return compareMissionCodesChrono(a.missionCode, b.missionCode);
    });
    return list;
  }, [filteredActivities, missionMap, sortBy]);

  // Global unbilled KPIs (always computed across all unbilled activities so Valentine sees her true live status)
  const kpis = useMemo(() => {
    const unbilled = activities.filter((a) => a.status === 'a_facturer');
    const latest = activities[0] || null;
    const sumCat = (pred: (cat: string) => boolean) =>
      Math.round(unbilled.filter((a) => pred(a.category)).reduce((s, a) => s + (Number(a.hours) || 0), 0) * 100) / 100;
    const totalHours = Math.round(unbilled.reduce((s, a) => s + (Number(a.hours) || 0), 0) * 100) / 100;
    const expertiseHours = sumCat((c) => c === 'expertise');
    const travelHours = sumCat((c) => c === 'deplacement');
    const visioHours = sumCat((c) => c === 'visio');
    const redactionHours = sumCat((c) => c === 'redaction');
    const etudeHours = sumCat((c) => !['expertise', 'deplacement', 'visio', 'redaction'].includes(c));
    const totalHT = Math.round(unbilled.reduce((s, a) => s + (Number(a.total_ht) || 0), 0) * 100) / 100;
    const byCode = new Map<string, { ht: number; threshold: number }>();
    for (const a of unbilled) {
      const prev = byCode.get(a.mission_code) || { ht: 0, threshold: Number(a.billing_threshold || 3500) };
      prev.ht += Number(a.total_ht) || 0;
      byCode.set(a.mission_code, prev);
    }
    const readyToBillCount = Array.from(byCode.values()).filter((x) => x.ht >= x.threshold).length;
    return {
      latest,
      totalHours,
      expertiseHours,
      travelHours,
      visioHours,
      redactionHours,
      etudeHours,
      totalHT,
      missionsCount: byCode.size,
      readyToBillCount,
    };
  }, [activities]);

  const filteredTotalHours = useMemo(
    () => Math.round(filteredActivities.reduce((s, a) => s + (Number(a.hours) || 0), 0) * 100) / 100,
    [filteredActivities]
  );
  const filteredTotalHT = useMemo(
    () => Math.round(filteredActivities.reduce((s, a) => s + (Number(a.total_ht) || 0), 0) * 100) / 100,
    [filteredActivities]
  );

  const toggleExpand = (code: string) => {
    setExpandedCodes((prev) => ({ ...prev, [code]: !prev[code] }));
  };

  const handleDeleteActivity = async (act: EnrichedActivity) => {
    if (act.status === 'facture' || act.status === 'reserve' || (act.status as string) === 'brouillon_facture') return;
    setDeletingId(act.id);
    try {
      await api.deleteActivity(act.id);
      setActivities((prev) => prev.filter((x) => x.id !== act.id));
      void flushPendingSyncToFirestore();
      onDataChanged();
    } catch (err: any) {
      setError(err?.message || 'Erreur lors de la suppression du pointage.');
    } finally {
      setDeletingId(null);
      setConfirmDeleteActivityId(null);
    }
  };

  const handleDeleteExpense = async (exp: EnrichedExpense) => {
    if (exp.status !== 'a_facturer') return;
    setDeletingId(exp.id);
    try {
      await api.deleteExpense(exp.id);
      setExpenses((prev) => prev.filter((x) => x.id !== exp.id));
      window.dispatchEvent(new CustomEvent('vp-mission-data-updated'));
      void flushPendingSyncToFirestore();
      onDataChanged();
    } catch (err: any) {
      setError(err?.message || 'Erreur lors de la suppression du frais.');
    } finally {
      setDeletingId(null);
      setConfirmDeleteExpenseId(null);
    }
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-extrabold text-slate-900 tracking-tight flex items-center gap-2">
            <Clock className="w-6 h-6 text-[#0f3854]" />
            <span>Tableau de pointage</span>
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
            Suivi en temps réel de vos heures pointées par dossier et de votre en-cours à facturer.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => onOpenQuickAdd(undefined, 'activity')}
            className="inline-flex items-center space-x-1.5 px-3.5 py-2 rounded-xl bg-[#0f3854] hover:bg-[#16496d] text-white text-xs font-bold shadow-xs transition-colors cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Pointer des heures</span>
          </button>
          <button
            type="button"
            onClick={() => onOpenQuickAdd(undefined, 'expense')}
            className="inline-flex items-center space-x-1.5 px-3.5 py-2 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-900 border border-emerald-200 text-xs font-bold shadow-xs transition-colors cursor-pointer"
          >
            <Plus className="w-4 h-4 text-emerald-700" />
            <span>Déclarer un frais</span>
          </button>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-2xs">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-500">
            <span>Dernier pointage enregistré</span>
            <Calendar className="w-4 h-4 text-[#0f3854]" />
          </div>
          {kpis.latest ? (
            <div className="mt-1.5">
              <div className="text-xl font-extrabold text-slate-900">
                {formatDateFr(kpis.latest.date)}
              </div>
              <button
                type="button"
                onClick={() => onNavigateToMission(kpis.latest!.mission_code)}
                className="mt-0.5 text-xs text-[#0f3854] hover:underline font-semibold cursor-pointer text-left truncate max-w-full block"
              >
                [{kpis.latest.mission_code}] {formatHoursFr(kpis.latest.hours)} h — {kpis.latest.label}
              </button>
            </div>
          ) : (
            <div className="mt-1.5 text-sm text-slate-400">Aucun pointage</div>
          )}
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-2xs">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-500">
            <span>Total heures à facturer</span>
            <Clock className="w-4 h-4 text-sky-600" />
          </div>
          <div className="mt-1.5 text-xl font-extrabold text-slate-900">
            {formatHoursFr(kpis.totalHours)} h
          </div>
          <p className="mt-0.5 text-[11px] text-slate-500 leading-snug">
            Sur <strong>{kpis.missionsCount}</strong> dossier{kpis.missionsCount > 1 ? 's' : ''}
            {' · '}
            {[
              kpis.expertiseHours > 0 ? `${formatHoursFr(kpis.expertiseHours)} h Exp.` : '',
              kpis.travelHours > 0 ? `${formatHoursFr(kpis.travelHours)} h Trajet` : '',
              kpis.visioHours > 0 ? `${formatHoursFr(kpis.visioHours)} h Visio` : '',
              kpis.redactionHours > 0 ? `${formatHoursFr(kpis.redactionHours)} h Rédac` : '',
              kpis.etudeHours > 0 ? `${formatHoursFr(kpis.etudeHours)} h Étude` : '',
            ].filter(Boolean).join(' · ')}
          </p>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-2xs">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-500">
            <span>En-cours honoraires HT</span>
            <Receipt className="w-4 h-4 text-emerald-600" />
          </div>
          <div className="mt-1.5 text-xl font-extrabold text-emerald-800">
            {formatEurFr(kpis.totalHT)} € HT
          </div>
          <p className="mt-0.5 text-xs text-slate-500">
            {kpis.readyToBillCount > 0
              ? `${kpis.readyToBillCount} dossier${kpis.readyToBillCount > 1 ? 's' : ''} au-dessus du palier de facturation`
              : 'Prêt à facturer en 1 clic'}
          </p>
        </div>
      </div>

      {/* Barre de Pointage Express (masquée en mode Feuille hebdo, Mois / Année et Frais) */}
      {viewMode !== 'weekly' && viewMode !== 'monthly_annual' && viewMode !== 'expenses' && (
      <form
        onSubmit={handleExpressSubmit}
        className="bg-white rounded-2xl border border-[#0f3854]/20 p-3.5 shadow-2xs space-y-2.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-extrabold text-[#0f3854]">
            <Zap className="w-3.5 h-3.5 text-amber-500" />
            <span>Pointage express — enchaîner en 2 clics</span>
          </div>
          {expressToast && (
            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-800 text-[11px] font-bold animate-in fade-in">
              <Check className="w-3 h-3" />
              {expressToast}
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-12 gap-2 items-center">
          {/* Searchable Dossier Picker */}
          <div className="relative md:col-span-4">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={
                showExpressDropdown
                  ? expressMissionQuery
                  : expressSelectedMission
                  ? `${expressSelectedMission.code} — ${expressSelectedMission.title}`
                  : expressMissionQuery
              }
              onFocus={() => {
                setShowExpressDropdown(true);
                setExpressMissionQuery('');
              }}
              onBlur={() => setTimeout(() => setShowExpressDropdown(false), 160)}
              onChange={(e) => {
                setExpressMissionQuery(e.target.value);
                setShowExpressDropdown(true);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && showExpressDropdown) {
                  e.preventDefault();
                  if (expressFilteredMissions.length > 0) {
                    setExpressMissionId(expressFilteredMissions[0].id);
                    setExpressMissionQuery('');
                    setShowExpressDropdown(false);
                  }
                } else if (e.key === 'Escape') {
                  setShowExpressDropdown(false);
                }
              }}
              placeholder="Choisir un dossier (tapez n° ou client)..."
              className="w-full pl-8 pr-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:bg-white focus:border-[#0f3854] font-semibold text-slate-900"
            />
            {showExpressDropdown && (
              <div className="absolute left-0 right-0 top-full mt-1 z-30 bg-white border border-slate-200 rounded-xl shadow-lg max-h-56 overflow-y-auto divide-y divide-slate-100">
                {expressFilteredMissions.length === 0 ? (
                  <div className="px-3 py-2 text-xs text-slate-400">Aucun dossier trouvé</div>
                ) : (
                  expressFilteredMissions.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        setExpressMissionId(m.id);
                        setExpressMissionQuery('');
                        setShowExpressDropdown(false);
                      }}
                      className={`w-full text-left px-3 py-2 hover:bg-sky-50 flex items-center justify-between gap-2 text-xs cursor-pointer ${
                        m.id === expressMissionId ? 'bg-sky-50 font-bold text-[#0f3854]' : 'text-slate-800'
                      }`}
                    >
                      <span className="truncate">
                        <strong className="font-mono text-[#0f3854] mr-1.5">{m.code}</strong>
                        {m.title}
                      </span>
                      <span className="text-[10px] text-slate-400 shrink-0">{m.insurance_client}</span>
                    </button>
                  ))
                )}
              </div>
            )}
          </div>

          {/* Catégorie */}
          <div className="md:col-span-2">
            <select
              value={expressCategory}
              onChange={(e) => setExpressCategory(e.target.value as ActivityCategory)}
              className="w-full py-2 px-2.5 text-xs font-semibold bg-slate-50 border border-slate-200 rounded-xl text-slate-800 focus:bg-white focus:border-[#0f3854]"
            >
              <option value="etude_documents">Étude / Gestion</option>
              <option value="expertise">Expertise</option>
              <option value="redaction">Rédaction</option>
              <option value="reunion_assureurs">Réunion assureurs</option>
              <option value="reunion_assure">Réunion assuré</option>
              <option value="deplacement">Déplacement (trajet)</option>
            </select>
          </div>

          {/* Date + Mémo + Submit */}
          <div className="md:col-span-6 flex items-center gap-1.5">
            <input
              type="date"
              value={expressDate}
              onChange={(e) => setExpressDate(e.target.value)}
              className="py-2 px-2 text-xs bg-slate-50 border border-slate-200 rounded-xl text-slate-700 w-32 shrink-0"
            />
            <input
              type="text"
              value={expressNotes}
              onChange={(e) => setExpressNotes(e.target.value)}
              placeholder="Mémo (facultatif)"
              className="flex-1 min-w-0 py-2 px-2.5 text-xs bg-slate-50 border border-slate-200 rounded-xl text-slate-800 focus:bg-white focus:border-[#0f3854]"
            />
            <button
              type="submit"
              disabled={expressSaving}
              className="px-3.5 py-2 rounded-xl bg-[#0f3854] hover:bg-[#16496d] text-white text-xs font-bold shadow-xs transition-colors shrink-0 cursor-pointer disabled:opacity-50"
            >
              {expressSaving ? '...' : '+ Pointer'}
            </button>
          </div>

          {/* Heures rapides + champ (ligne complète pour accueillir les 8 boutons confortablement) */}
          <div className="md:col-span-12 flex flex-wrap items-center gap-1.5 pt-0.5">
            <span className="text-[11px] font-semibold text-slate-500 mr-0.5">Durée :</span>
            {QUICK_HOURS_PRESETS.map((p) => (
              <button
                key={p.val}
                type="button"
                onClick={() => setExpressHours(p.val)}
                className={`px-2 py-1 rounded-lg text-[11px] font-mono font-bold border transition-colors cursor-pointer ${
                  expressHours.replace(',', '.') === p.val
                    ? 'bg-[#0f3854] text-white border-[#0f3854]'
                    : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
                }`}
              >
                {p.label}
              </button>
            ))}
            <div className="relative w-16 shrink-0">
              <input
                type="text"
                value={expressHours}
                onChange={(e) => setExpressHours(e.target.value)}
                title="Durée en heures"
                className="w-full text-center py-1 pl-1.5 pr-4 text-xs font-mono font-bold bg-white border border-slate-200 rounded-lg text-slate-900"
              />
              <span className="text-[10px] font-mono text-slate-400 absolute right-1.5 top-1/2 -translate-y-1/2 pointer-events-none">
                h
              </span>
            </div>
          </div>
        </div>
      </form>
      )}

      {/* Filters & View Switch */}
      <div className="bg-white rounded-2xl border border-slate-200 p-3.5 shadow-2xs flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {/* View mode */}
          <div className="inline-flex rounded-xl bg-slate-100 p-0.5 border border-slate-200">
            <button
              type="button"
              onClick={() => selectViewMode('weekly')}
              className={`inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-lg text-xs font-bold whitespace-nowrap transition-colors cursor-pointer ${
                viewMode === 'weekly'
                  ? 'bg-[#0f3854] text-white shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <CalendarRange className="w-3.5 h-3.5" />
              <span>Feuille hebdo</span>
            </button>
            <button
              type="button"
              onClick={() => selectViewMode('monthly_annual')}
              className={`inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-lg text-xs font-bold whitespace-nowrap transition-colors cursor-pointer ${
                viewMode === 'monthly_annual'
                  ? 'bg-[#0f3854] text-white shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <CalendarDays className="w-3.5 h-3.5" />
              <span>Mois / Année</span>
            </button>
            <button
              type="button"
              onClick={() => selectViewMode('by_mission')}
              className={`inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-lg text-xs font-bold whitespace-nowrap transition-colors cursor-pointer ${
                viewMode === 'by_mission'
                  ? 'bg-white text-[#0f3854] shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              <span>Par dossier ({groupedByMission.length})</span>
            </button>
            <button
              type="button"
              onClick={() => selectViewMode('chronological')}
              className={`inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-lg text-xs font-bold whitespace-nowrap transition-colors cursor-pointer ${
                viewMode === 'chronological'
                  ? 'bg-white text-[#0f3854] shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <List className="w-3.5 h-3.5" />
              <span>Chronologique ({filteredActivities.length})</span>
            </button>
            <button
              type="button"
              onClick={() => selectViewMode('expenses')}
              className={`inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-lg text-xs font-bold whitespace-nowrap transition-colors cursor-pointer ${
                viewMode === 'expenses'
                  ? 'bg-emerald-700 text-white shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Receipt className="w-3.5 h-3.5" />
              <span>Frais ({filteredExpenses.length})</span>
            </button>
          </div>

          {viewMode !== 'weekly' && viewMode !== 'monthly_annual' && (
            <>
              {/* Status filter */}
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as 'a_facturer' | 'all')}
                className="text-xs font-semibold bg-slate-50 border border-slate-200 rounded-xl px-2.5 py-1.5 text-slate-700"
              >
                <option value="a_facturer">À facturer uniquement</option>
                <option value="all">Tous les statuts</option>
              </select>

              {/* Period filter */}
              <select
                value={periodFilter}
                onChange={(e) =>
                  setPeriodFilter(
                    e.target.value as
                      | 'all'
                      | 'this_week'
                      | 'this_month'
                      | 'last_month'
                      | '30d'
                      | '2026'
                      | 'reste2025'
                      | 'custom'
                  )
                }
                className="text-xs font-semibold bg-slate-50 border border-slate-200 rounded-xl px-2.5 py-1.5 text-slate-700"
              >
                <option value="all">Toutes périodes</option>
                <option value="this_week">Cette semaine</option>
                <option value="this_month">Ce mois</option>
                <option value="last_month">Mois dernier</option>
                <option value="30d">30 derniers jours</option>
                <option value="2026">2026 uniquement</option>
                <option value="reste2025">Report Reste 2025</option>
                <option value="custom">Dates libres…</option>
              </select>

              {periodFilter === 'custom' && (
                <div className="inline-flex items-center gap-1.5 text-xs">
                  <input
                    type="date"
                    value={customDateFrom}
                    onChange={(e) => setCustomDateFrom(e.target.value)}
                    aria-label="Date de début"
                    className="bg-slate-50 border border-slate-200 rounded-xl px-2 py-1.5 text-xs font-mono text-slate-700"
                  />
                  <span className="text-slate-400">→</span>
                  <input
                    type="date"
                    value={customDateTo}
                    onChange={(e) => setCustomDateTo(e.target.value)}
                    aria-label="Date de fin"
                    className="bg-slate-50 border border-slate-200 rounded-xl px-2 py-1.5 text-xs font-mono text-slate-700"
                  />
                </div>
              )}

              {viewMode === 'by_mission' && (
                <select
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as 'code' | 'last_date' | 'total_ht' | 'hours')}
                  className="text-xs font-semibold bg-slate-50 border border-slate-200 rounded-xl px-2.5 py-1.5 text-slate-700"
                >
                  <option value="code">Trier : Ordre Pointage (ancien → récent)</option>
                  <option value="last_date">Trier : Dernier pointage</option>
                  <option value="total_ht">Trier : Montant HT</option>
                  <option value="hours">Trier : Heures</option>
                </select>
              )}
            </>
          )}
        </div>

        {/* Search (hidden in grid modes where the grid has its own dossier picker/search) */}
        {viewMode !== 'weekly' && viewMode !== 'monthly_annual' && (
          <div className="relative w-full lg:w-72">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Rechercher dossier, client, motif..."
              className="w-full pl-9 pr-3 py-1.5 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-900 focus:outline-none focus:bg-white focus:border-[#0f3854]"
            />
          </div>
        )}
      </div>

      {error && (
        <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-900 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Weekly Harvest-style Grid, Monthly/Annual Excel-style Grid, OR Classic Table Container */}
      {viewMode === 'weekly' ? (
        <WeeklyTimesheetGrid
          missions={missions}
          activities={activities}
          loading={loading}
          recentMissionIds={recentMissionIds}
          onNavigateToMission={onNavigateToMission}
          onActivitiesMutated={async () => {
            await loadActivities();
            onDataChanged();
          }}
        />
      ) : viewMode === 'monthly_annual' ? (
        <MonthlyAnnualTimesheetGrid
          missions={missions}
          activities={activities}
          loading={loading}
          recentMissionIds={recentMissionIds}
          onNavigateToMission={onNavigateToMission}
          onActivitiesMutated={async () => {
            await loadActivities();
            onDataChanged();
          }}
        />
      ) : viewMode === 'expenses' ? (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden">
          {loading ? (
            <div className="p-10 text-center text-sm text-slate-400">Chargement des frais…</div>
          ) : filteredExpenses.length === 0 ? (
            <div className="p-10 text-center space-y-2">
              <Receipt className="w-8 h-8 text-slate-300 mx-auto" />
              <p className="text-sm font-semibold text-slate-600">Aucun frais correspondant à ces filtres.</p>
              <button
                type="button"
                onClick={() => onOpenQuickAdd(undefined, 'expense')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Déclarer un frais</span>
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 uppercase text-[11px]">
                    <th className="py-3 px-4 font-bold whitespace-nowrap">Date</th>
                    <th className="py-3 px-3 font-bold whitespace-nowrap">Dossier</th>
                    <th className="py-3 px-3 font-bold whitespace-nowrap">Catégorie</th>
                    <th className="py-3 px-3 font-bold">Libellé & justificatif</th>
                    <th className="py-3 px-3 font-bold text-right whitespace-nowrap">Montant HT</th>
                    <th className="py-3 px-3 font-bold text-right whitespace-nowrap">Total TTC</th>
                    <th className="py-3 px-4 font-bold text-right whitespace-nowrap">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredExpenses.map((exp) => (
                    <tr key={exp.id} className="hover:bg-slate-50">
                      <td className="py-2.5 px-4 font-mono font-semibold text-slate-700 whitespace-nowrap">
                        {formatDateFr(exp.date)}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => onNavigateToMission(exp.mission_code)}
                          className="font-mono font-bold text-[#0f3854] hover:underline cursor-pointer"
                        >
                          {exp.mission_code}
                        </button>
                        {exp.insurance_client && (
                          <span className="block text-[10px] text-slate-400 truncate max-w-[140px]">
                            {exp.insurance_client}
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <span className="px-2 py-0.5 rounded-md font-semibold text-[10px] bg-emerald-50 text-emerald-800 border border-emerald-200/70">
                          {EXPENSE_CATEGORY_LABELS[exp.category as keyof typeof EXPENSE_CATEGORY_LABELS] || exp.category}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-slate-800">
                        <div className="flex items-center flex-wrap gap-1.5">
                          <span className="font-medium">{exp.label}</span>
                          {Boolean(exp.sncf_discount_applied) && (
                            <span
                              className="px-1.5 py-0.5 rounded bg-indigo-50 border border-indigo-200 text-indigo-800 text-[10px] font-bold"
                              title={
                                exp.actual_cost_ttc
                                  ? `Carte SNCF -30% (÷ 0,7) — Réellement payé en compta : ${formatEurFr(Number(exp.actual_cost_ttc))} €`
                                  : 'Carte SNCF -30% (÷ 0,7)'
                              }
                            >
                              SNCF ÷0,7
                            </span>
                          )}
                          {(exp.receipt_filename || exp.receipt_path) && (
                            <CloudFileAnchor
                              filename={exp.receipt_filename || exp.receipt_path || ''}
                              target="_blank"
                              rel="noreferrer"
                              className="text-[#0f3854] hover:underline text-[10px] font-bold"
                              title="Ouvrir le justificatif"
                            >
                              [Justif]
                            </CloudFileAnchor>
                          )}
                        </div>
                        <div className="text-[10px] text-slate-400">
                          {exp.quantity} × {formatEurFr(Number(exp.unit_price))} € HT
                          {exp.vat_amount > 0 ? ` · TVA ${formatEurFr(Number(exp.vat_amount))} €` : ''}
                          {Boolean(exp.sncf_discount_applied) && exp.actual_cost_ttc
                            ? ` · Payé SNCF ${formatEurFr(Number(exp.actual_cost_ttc))} €`
                            : ''}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono font-bold text-slate-900 whitespace-nowrap">
                        {formatEurFr(Number(exp.total_ht))} €
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono font-semibold text-emerald-800 whitespace-nowrap">
                        {formatEurFr(Number(exp.total_ttc))} €
                      </td>
                      <td className="py-2.5 px-4 text-right whitespace-nowrap">
                        {exp.status === 'facture' ? (
                          <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200">
                            Facturé
                          </span>
                        ) : (exp.status === 'reserve' || (exp.status as string) === 'brouillon_facture') ? (
                          <button
                            type="button"
                            onClick={() => onNavigateToBilling(exp.mission_code)}
                            title={`Inclus dans le brouillon de facture ${exp.invoice_number || ''}. Cliquez pour accéder au brouillon dans Honoraires.`}
                            className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 cursor-pointer"
                          >
                            {exp.invoice_number ? `Brouillon ${exp.invoice_number} →` : 'Voir brouillon →'}
                          </button>
                        ) : (
                          <div className="inline-flex items-center gap-1">
                            {onEditExpense && (
                              <button
                                type="button"
                                onClick={() => onEditExpense(exp)}
                                title="Modifier ce frais (date, dossier, catégorie, montant, SNCF, répartition 50/50)"
                                className="p-1 text-slate-400 hover:text-[#0f3854] hover:bg-slate-100 rounded cursor-pointer"
                              >
                                <Pencil className="w-3.5 h-3.5" />
                              </button>
                            )}
                            {confirmDeleteExpenseId === exp.id ? (
                              <span className="inline-flex items-center gap-1 bg-rose-50 border border-rose-200 rounded px-1.5 py-0.5">
                                <button
                                  type="button"
                                  disabled={deletingId === exp.id}
                                  onClick={() => handleDeleteExpense(exp)}
                                  className="px-1.5 py-0.5 bg-rose-600 hover:bg-rose-700 text-white rounded text-[10px] font-bold cursor-pointer disabled:opacity-40"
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
                                disabled={deletingId === exp.id}
                                onClick={() => setConfirmDeleteExpenseId(exp.id)}
                                title="Supprimer ce frais"
                                className="p-1 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded cursor-pointer disabled:opacity-40"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="bg-slate-100 border-t-2 border-slate-200 font-extrabold text-slate-900">
                    <td colSpan={4} className="py-3 px-4">
                      Total ({filteredExpenses.length} frais)
                    </td>
                    <td className="py-3 px-3 text-right font-mono">{formatEurFr(filteredExpensesTotalHT)} € HT</td>
                    <td className="py-3 px-3 text-right font-mono text-emerald-800">{formatEurFr(filteredExpensesTotalTTC)} € TTC</td>
                    <td className="py-3 px-4" />
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </div>
      ) : (
      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden">
        {loading ? (
          <div className="p-10 text-center text-sm text-slate-400">Chargement du tableau de pointage…</div>
        ) : filteredActivities.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <Clock className="w-8 h-8 text-slate-300 mx-auto" />
            <p className="text-sm font-semibold text-slate-600">Aucun pointage correspondant à ces filtres.</p>
            <p className="text-xs text-slate-400">
              Cliquez sur « Pointer des heures » ou dictez vos pointages à Rocco.
            </p>
          </div>
        ) : viewMode === 'by_mission' ? (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 uppercase text-[11px]">
                  <th className="py-3 px-4 font-bold">Dossier</th>
                  <th className="py-3 px-3 font-bold whitespace-nowrap">Dernier pointage</th>
                  <th className="py-3 px-3 font-bold">Nature des heures</th>
                  <th className="py-3 px-3 font-bold text-right whitespace-nowrap">Total h</th>
                  <th className="py-3 px-3 font-bold text-right whitespace-nowrap">Montant HT</th>
                  <th className="py-3 px-4 font-bold text-right whitespace-nowrap">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {groupedByMission.map((group) => {
                  const isExpanded = Boolean(expandedCodes[group.missionCode]);
                  const overThreshold = group.totalHT >= group.billingThreshold;
                  return (
                    <React.Fragment key={group.missionCode}>
                      <tr
                        onClick={() => toggleExpand(group.missionCode)}
                        className="hover:bg-slate-50/90 transition-colors cursor-pointer"
                      >
                        <td className="py-3 px-4">
                          <div className="flex items-start gap-2">
                            <span className="mt-0.5 text-slate-400 shrink-0">
                              {isExpanded ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                            </span>
                            <div className="min-w-0">
                              <div className="flex items-center flex-wrap gap-1.5">
                                <span className="font-mono font-extrabold text-[#0f3854]">
                                  {group.missionCode}
                                </span>
                                <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-slate-100 text-slate-600 font-semibold">
                                  {group.items.length} ligne{group.items.length > 1 ? 's' : ''}
                                </span>
                                {overThreshold && (
                                  <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-800 font-bold">
                                    Palier atteint
                                  </span>
                                )}
                              </div>
                              <div className="text-slate-700 font-medium truncate max-w-md mt-0.5">
                                {group.missionTitle}
                              </div>
                              <div className="text-[11px] text-slate-400 truncate max-w-md">
                                {group.client}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          <span className="inline-block px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 font-mono font-semibold">
                            {formatDateFr(group.lastDate)}
                          </span>
                        </td>
                        <td className="py-3 px-3">
                          <div className="flex flex-wrap gap-1">
                            {group.expertiseHours > 0 && (
                              <span className="px-1.5 py-0.5 rounded-md bg-[#0f3854]/10 text-[#0f3854] font-semibold text-[10px] whitespace-nowrap">
                                {formatHoursFr(group.expertiseHours)} h Expertise
                              </span>
                            )}
                            {group.travelHours > 0 && (
                              <span className="px-1.5 py-0.5 rounded-md bg-amber-50 text-amber-800 border border-amber-200/60 font-semibold text-[10px] whitespace-nowrap">
                                {formatHoursFr(group.travelHours)} h Trajet
                              </span>
                            )}
                            {group.visioHours > 0 && (
                              <span className="px-1.5 py-0.5 rounded-md bg-cyan-50 text-cyan-800 font-semibold text-[10px] whitespace-nowrap">
                                {formatHoursFr(group.visioHours)} h Visio
                              </span>
                            )}
                            {group.redactionHours > 0 && (
                              <span className="px-1.5 py-0.5 rounded-md bg-indigo-50 text-indigo-800 font-semibold text-[10px] whitespace-nowrap">
                                {formatHoursFr(group.redactionHours)} h Rédac
                              </span>
                            )}
                            {group.etudeHours > 0 && (
                              <span className="px-1.5 py-0.5 rounded-md bg-slate-100 text-slate-700 font-semibold text-[10px] whitespace-nowrap">
                                {formatHoursFr(group.etudeHours)} h Étude
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="py-3 px-3 text-right whitespace-nowrap">
                          <div className="font-mono font-extrabold text-slate-900">
                            {formatHoursFr(group.totalHours)} h
                          </div>
                        </td>
                        <td className="py-3 px-3 text-right whitespace-nowrap">
                          <span className="font-mono font-extrabold text-emerald-800">
                            {formatEurFr(group.totalHT)} €
                          </span>
                        </td>
                        <td
                          className="py-3 px-4 text-right whitespace-nowrap"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => onOpenQuickAdd(group.missionId)}
                              title="Ajouter un pointage sur ce dossier"
                              className="p-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-[#0f3854] cursor-pointer"
                            >
                              <Plus className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => onNavigateToMission(group.missionCode)}
                              title="Ouvrir la fiche du dossier"
                              className="p-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-600 cursor-pointer"
                            >
                              <FolderOpen className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => onNavigateToBilling(group.missionCode)}
                              className="inline-flex items-center space-x-1 px-2.5 py-1.5 rounded-lg bg-[#0f3854] hover:bg-[#16496d] text-white text-[11px] font-bold cursor-pointer"
                            >
                              <Receipt className="w-3 h-3" />
                              <span>Facturer</span>
                            </button>
                          </div>
                        </td>
                      </tr>

                      {isExpanded && (
                        <tr className="bg-slate-50/70">
                          <td colSpan={6} className="px-4 py-2.5 sm:px-10">
                            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                              <table className="w-full text-left border-collapse text-[11px]">
                                <thead>
                                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 uppercase text-[10px]">
                                    <th className="py-2 px-3 font-bold">Date</th>
                                    <th className="py-2 px-3 font-bold">Catégorie</th>
                                    <th className="py-2 px-3 font-bold">Libellé</th>
                                    <th className="py-2 px-3 font-bold text-right">Heures</th>
                                    <th className="py-2 px-3 font-bold text-right">Montant HT</th>
                                    <th className="py-2 px-3 font-bold text-right">Action</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-100">
                                  {group.items.map((act) => (
                                    <tr key={act.id} className="hover:bg-slate-50">
                                      <td className="py-2 px-3 font-mono text-slate-700 whitespace-nowrap">
                                        {formatDateFr(act.date)}
                                      </td>
                                      <td className="py-2 px-3 whitespace-nowrap">
                                        <span
                                          className={`px-2 py-0.5 rounded-md font-semibold text-[10px] ${
                                            CATEGORY_BADGE_CLASSES[act.category] || 'bg-slate-100 text-slate-700'
                                          }`}
                                        >
                                          {CATEGORY_SHORT_LABELS[act.category] || act.category}
                                        </span>
                                      </td>
                                        <td className="py-2 px-3 text-slate-800">
                                          <div className="flex items-center flex-wrap gap-1.5">
                                            <span>{act.label}</span>
                                            {act.status === 'non_facturable' && (
                                              <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 border border-slate-200">
                                                Non facturable
                                              </span>
                                            )}
                                          </div>
                                          {act.notes && (
                                            <div className="text-[10px] text-slate-400 italic truncate max-w-xs">
                                              {act.notes}
                                            </div>
                                          )}
                                        </td>
                                      <td className="py-2 px-3 text-right font-mono font-bold text-slate-900 whitespace-nowrap">
                                        {formatHoursFr(act.hours)} h
                                      </td>
                                      <td className="py-2 px-3 text-right font-mono font-semibold text-emerald-800 whitespace-nowrap">
                                        {formatEurFr(act.total_ht)} €
                                      </td>
                                      <td className="py-2 px-3 text-right whitespace-nowrap">
                                        {act.status === 'facture' ? (
                                          <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200">
                                            Facturé
                                          </span>
                                        ) : (act.status === 'reserve' || act.status === 'brouillon_facture') ? (
                                          <button
                                            type="button"
                                            onClick={() => onNavigateToBilling(act.mission_code)}
                                            title={`Inclus dans le brouillon de facture ${act.invoice_number || ''}. Cliquez pour accéder au brouillon dans Facturation (télécharger Word, modifier, émettre ou annuler).`}
                                            className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 cursor-pointer"
                                          >
                                            {act.invoice_number ? `Brouillon ${act.invoice_number} →` : 'Voir brouillon →'}
                                          </button>
                                        ) : (
                                          <div className="inline-flex items-center gap-1">
                                            <button
                                              type="button"
                                              onClick={() => onEditActivity(act)}
                                              title="Modifier ce pointage"
                                              className="p-1 text-slate-400 hover:text-[#0f3854] hover:bg-slate-100 rounded cursor-pointer"
                                            >
                                              <Pencil className="w-3.5 h-3.5" />
                                            </button>
                                            {confirmDeleteActivityId === act.id ? (
                                              <span className="inline-flex items-center gap-1 bg-rose-50 border border-rose-200 rounded px-1.5 py-0.5">
                                                <button
                                                  type="button"
                                                  disabled={deletingId === act.id}
                                                  onClick={() => handleDeleteActivity(act)}
                                                  className="px-1.5 py-0.5 bg-rose-600 hover:bg-rose-700 text-white rounded text-[10px] font-bold cursor-pointer disabled:opacity-40"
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
                                                disabled={deletingId === act.id}
                                                onClick={() => setConfirmDeleteActivityId(act.id)}
                                                title="Supprimer ce pointage"
                                                className="p-1 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded cursor-pointer disabled:opacity-40"
                                              >
                                                <Trash2 className="w-3.5 h-3.5" />
                                              </button>
                                            )}
                                          </div>
                                        )}
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
              <tfoot>
                <tr className="bg-slate-100 border-t-2 border-slate-200 font-extrabold text-slate-900">
                  <td className="py-3 px-4">
                    Total ({groupedByMission.length} dossier{groupedByMission.length > 1 ? 's' : ''} · {filteredActivities.length} lignes)
                  </td>
                  <td className="py-3 px-3 text-slate-500">—</td>
                  <td className="py-3 px-3 text-slate-500 text-[11px] font-semibold">Détail par nature ci-dessus</td>
                  <td className="py-3 px-3 text-right font-mono">{formatHoursFr(filteredTotalHours)} h</td>
                  <td className="py-3 px-3 text-right font-mono text-emerald-800">{formatEurFr(filteredTotalHT)} € HT</td>
                  <td className="py-3 px-4" />
                </tr>
              </tfoot>
            </table>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 uppercase text-[11px]">
                  <th className="py-3 px-4 font-bold whitespace-nowrap">Date</th>
                  <th className="py-3 px-3 font-bold whitespace-nowrap">Dossier</th>
                  <th className="py-3 px-3 font-bold whitespace-nowrap">Catégorie</th>
                  <th className="py-3 px-3 font-bold">Libellé</th>
                  <th className="py-3 px-3 font-bold text-right whitespace-nowrap">Heures</th>
                  <th className="py-3 px-3 font-bold text-right whitespace-nowrap">Montant HT</th>
                  <th className="py-3 px-4 font-bold text-right whitespace-nowrap">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredActivities.map((act) => (
                  <tr key={act.id} className="hover:bg-slate-50">
                    <td className="py-2.5 px-4 font-mono font-semibold text-slate-700 whitespace-nowrap">
                      {formatDateFr(act.date)}
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => onNavigateToMission(act.mission_code)}
                        className="font-mono font-bold text-[#0f3854] hover:underline cursor-pointer"
                      >
                        {act.mission_code}
                      </button>
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <span
                        className={`px-2 py-0.5 rounded-md font-semibold text-[10px] ${
                          CATEGORY_BADGE_CLASSES[act.category] || 'bg-slate-100 text-slate-700'
                        }`}
                      >
                        {CATEGORY_SHORT_LABELS[act.category] || act.category}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-slate-800">
                      <div className="flex items-center flex-wrap gap-1.5">
                        <span>{act.label}</span>
                        {act.status === 'non_facturable' && (
                          <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 border border-slate-200">
                            Non facturable
                          </span>
                        )}
                      </div>
                      {act.notes && (
                        <div className="text-[10px] text-slate-400 italic truncate max-w-xs">
                          {act.notes}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono font-bold text-slate-900 whitespace-nowrap">
                      {formatHoursFr(act.hours)} h
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono font-semibold text-emerald-800 whitespace-nowrap">
                      {formatEurFr(act.total_ht)} €
                    </td>
                    <td className="py-2.5 px-4 text-right whitespace-nowrap">
                      {act.status === 'facture' ? (
                        <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200">
                          Facturé
                        </span>
                      ) : (act.status === 'reserve' || act.status === 'brouillon_facture') ? (
                        <button
                          type="button"
                          onClick={() => onNavigateToBilling(act.mission_code)}
                          title={`Inclus dans le brouillon de facture ${act.invoice_number || ''}. Cliquez pour accéder au brouillon dans Facturation (télécharger Word, modifier, émettre ou annuler).`}
                          className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 cursor-pointer"
                        >
                          {act.invoice_number ? `Brouillon ${act.invoice_number} →` : 'Voir brouillon →'}
                        </button>
                      ) : (
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => onEditActivity(act)}
                            title="Modifier ce pointage"
                            className="p-1 text-slate-400 hover:text-[#0f3854] hover:bg-slate-100 rounded cursor-pointer"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                          {confirmDeleteActivityId === act.id ? (
                            <span className="inline-flex items-center gap-1 bg-rose-50 border border-rose-200 rounded px-1.5 py-0.5">
                              <button
                                type="button"
                                disabled={deletingId === act.id}
                                onClick={() => handleDeleteActivity(act)}
                                className="px-1.5 py-0.5 bg-rose-600 hover:bg-rose-700 text-white rounded text-[10px] font-bold cursor-pointer disabled:opacity-40"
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
                              disabled={deletingId === act.id}
                              onClick={() => setConfirmDeleteActivityId(act.id)}
                              title="Supprimer ce pointage"
                              className="p-1 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded cursor-pointer disabled:opacity-40"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="bg-slate-100 border-t-2 border-slate-200 font-extrabold text-slate-900">
                  <td colSpan={4} className="py-3 px-4">
                    Total ({filteredActivities.length} pointage{filteredActivities.length > 1 ? 's' : ''})
                  </td>
                  <td className="py-3 px-3 text-right font-mono">{formatHoursFr(filteredTotalHours)} h</td>
                  <td className="py-3 px-3 text-right font-mono text-emerald-800">{formatEurFr(filteredTotalHT)} € HT</td>
                  <td className="py-3 px-4" />
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </div>
      )}
    </div>
  );
};
