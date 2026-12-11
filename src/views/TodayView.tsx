import React, { useState, useMemo, useEffect, useCallback } from 'react';
import {
  Clock,
  Receipt,
  Mail,
  Train,
  Calendar,
  ChevronRight,
  CheckCircle2,
  ArrowRight,
  Plus,
  AlertCircle,
  FolderKanban,
  TrendingUp,
  FileText,
  Paperclip,
  CheckSquare,
  Square,
  Sparkles,
  ExternalLink,
  Download,
  Camera,
  Upload,
  Wallet,
  Hourglass,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import {
  DashboardSummary,
  Mission,
  DossierVoletKey,
  MissingReceiptExpense,
  Activity,
} from '@shared/types.js';
import { api } from '../api.js';
import { syncComptaFileToMac } from '../utils/localFolderSync.js';
import { DeadlinesCalendarWidget } from '../components/DeadlinesCalendarWidget.js';

type DashboardPeriodPreset = 'this_week' | 'this_month' | 'last_month' | '30d' | 'custom';

type EnrichedActivity = Activity & {
  mission_title?: string;
  insurance_client?: string;
  insured_party?: string;
  mission_status?: string;
};

function toLocalIso(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function getPeriodRange(
  preset: DashboardPeriodPreset,
  customFrom: string,
  customTo: string
): { from: string; to: string } {
  const now = new Date();
  now.setHours(0, 0, 0, 0);
  const todayIso = toLocalIso(now);

  if (preset === 'this_week') {
    const day = now.getDay(); // 0=Sun..6=Sat
    const diffToMon = day === 0 ? -6 : 1 - day;
    const mon = new Date(now);
    mon.setDate(now.getDate() + diffToMon);
    const sun = new Date(mon);
    sun.setDate(mon.getDate() + 6);
    return { from: toLocalIso(mon), to: toLocalIso(sun) };
  }
  if (preset === 'this_month') {
    const first = new Date(now.getFullYear(), now.getMonth(), 1);
    const last = new Date(now.getFullYear(), now.getMonth() + 1, 0);
    return { from: toLocalIso(first), to: toLocalIso(last) };
  }
  if (preset === 'last_month') {
    const first = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const last = new Date(now.getFullYear(), now.getMonth(), 0);
    return { from: toLocalIso(first), to: toLocalIso(last) };
  }
  if (preset === '30d') {
    const start = new Date(now);
    start.setDate(now.getDate() - 30);
    return { from: toLocalIso(start), to: todayIso };
  }
  return {
    from: customFrom || '2000-01-01',
    to: customTo || '2099-12-31',
  };
}

function formatHoursCompact(h: number): string {
  const rounded = Math.round(h * 100) / 100;
  return Number.isInteger(rounded) ? `${rounded}h` : `${rounded.toString().replace('.', ',')}h`;
}

function formatEur(val: number): string {
  return `${val.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
}

function formatFrDate(iso?: string | null): string {
  if (!iso || iso.length < 10) return '—';
  const [y, m, d] = iso.slice(0, 10).split('-');
  return `${d}/${m}/${y}`;
}

interface TodayViewProps {
  missions?: Mission[];
  summary: DashboardSummary | null;
  loading: boolean;
  onNavigateToMission: (missionCode: string, initialVolet?: DossierVoletKey) => void;
  onNavigateToBilling: (missionCode?: string) => void;
  onOpenQuickAdd: () => void;
  onNavigateToMissions?: () => void;
  onNavigateToPointages?: () => void;
  onNavigateToCompta?: () => void;
  onOpenCreateMission?: () => void;
  onOpenCaptureExpress?: () => void;
  onRefreshData?: () => void;
  onFlashLogHours?: (mission: Mission, hours: number) => void;
  flashingKey?: string | null;
}

export const TodayView: React.FC<TodayViewProps> = ({
  missions = [],
  summary,
  loading,
  onNavigateToMission,
  onNavigateToBilling,
  onOpenQuickAdd,
  onNavigateToMissions,
  onNavigateToPointages,
  onNavigateToCompta,
  onOpenCreateMission,
  onOpenCaptureExpress,
  onRefreshData,
  onFlashLogHours,
  flashingKey,
}) => {
  const [checklistState, setChecklistState] = useState<Record<string, boolean>>({});
  const [uploadingExpenseId, setUploadingExpenseId] = useState<string | null>(null);
  const [justUploadedIds, setJustUploadedIds] = useState<Record<string, boolean>>({});
  const [receiptUploadError, setReceiptUploadError] = useState<string | null>(null);

  // Tableau de pointages par dossier filtrable par période
  const [activities, setActivities] = useState<EnrichedActivity[]>([]);
  const [activitiesLoading, setActivitiesLoading] = useState<boolean>(true);
  const [periodPreset, setPeriodPreset] = useState<DashboardPeriodPreset>('this_week');
  const [userPickedPeriod, setUserPickedPeriod] = useState<boolean>(false);
  const [customFrom, setCustomFrom] = useState<string>(() => {
    const d = new Date();
    return toLocalIso(new Date(d.getFullYear(), d.getMonth(), 1));
  });
  const [customTo, setCustomTo] = useState<string>(() => toLocalIso(new Date()));
  const [showAllPeriodRows, setShowAllPeriodRows] = useState<boolean>(false);

  const loadActivities = useCallback(async () => {
    try {
      const data = await api.getActivities();
      setActivities(Array.isArray(data) ? data : []);
    } catch {
      // Silencieux : le reste du tableau de bord reste fonctionnel
    } finally {
      setActivitiesLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadActivities();
  }, [loadActivities, summary]);

  useEffect(() => {
    const handleUpdated = () => {
      void loadActivities();
    };
    window.addEventListener('vp-mission-data-updated', handleUpdated);
    return () => window.removeEventListener('vp-mission-data-updated', handleUpdated);
  }, [loadActivities]);

  // Si "Cette semaine" est vide au tout premier chargement (ex. lundi matin), basculer automatiquement sur "30 jours"
  useEffect(() => {
    if (activitiesLoading || userPickedPeriod || periodPreset !== 'this_week' || activities.length === 0) {
      return;
    }
    const weekRange = getPeriodRange('this_week', customFrom, customTo);
    const hasThisWeek = activities.some((a) => {
      const dt = (a.date || '').slice(0, 10);
      return dt >= weekRange.from && dt <= weekRange.to;
    });
    if (!hasThisWeek) {
      setPeriodPreset('30d');
    }
  }, [activities, activitiesLoading, userPickedPeriod, periodPreset, customFrom, customTo]);

  const missionMap = useMemo(() => {
    const map = new Map<string, Mission>();
    for (const m of missions) {
      map.set(m.id, m);
      map.set(m.code.toUpperCase(), m);
    }
    return map;
  }, [missions]);

  const periodRange = useMemo(
    () => getPeriodRange(periodPreset, customFrom, customTo),
    [periodPreset, customFrom, customTo]
  );

  const periodMissionRows = useMemo(() => {
    const { from, to } = periodRange;
    const map = new Map<
      string,
      {
        missionId: string;
        missionCode: string;
        missionTitle: string;
        client: string;
        missionObj?: Mission;
        totalHours: number;
        totalHT: number;
        unbilledHours: number;
        unbilledHT: number;
        count: number;
        lastDate: string;
        lastLabel: string;
        expertiseHours: number;
        travelHours: number;
        redactionHours: number;
        etudeHours: number;
        visioHours: number;
      }
    >();

    for (const act of activities) {
      const dt = (act.date || '').slice(0, 10);
      if (!dt || dt < from || dt > to) continue;

      const mObj = missionMap.get(act.mission_id) || missionMap.get((act.mission_code || '').toUpperCase());
      const codeKey = (act.mission_code || mObj?.code || act.mission_id).toUpperCase();
      const h = Number(act.hours) || 0;
      const ht = Number(act.total_ht) || 0;
      const isUnbilled = act.status === 'a_facturer' && act.billable !== false;

      let entry = map.get(codeKey);
      if (!entry) {
        entry = {
          missionId: act.mission_id,
          missionCode: act.mission_code || mObj?.code || codeKey,
          missionTitle: act.mission_title || mObj?.title || 'Dossier',
          client: act.insurance_client || mObj?.insurance_client || '',
          missionObj: mObj,
          totalHours: 0,
          totalHT: 0,
          unbilledHours: 0,
          unbilledHT: 0,
          count: 0,
          lastDate: dt,
          lastLabel: act.label || '',
          expertiseHours: 0,
          travelHours: 0,
          redactionHours: 0,
          etudeHours: 0,
          visioHours: 0,
        };
        map.set(codeKey, entry);
      }

      entry.totalHours += h;
      entry.totalHT += ht;
      if (isUnbilled) {
        entry.unbilledHours += h;
        entry.unbilledHT += ht;
      }
      entry.count += 1;

      if (dt > entry.lastDate || (dt === entry.lastDate && !entry.lastLabel)) {
        entry.lastDate = dt;
        entry.lastLabel = act.label || entry.lastLabel;
      }

      if (act.category === 'expertise') entry.expertiseHours += h;
      else if (act.category === 'deplacement') entry.travelHours += h;
      else if (act.category === 'redaction') entry.redactionHours += h;
      else if (
        act.category === 'visio' ||
        act.category === 'echanges_tel' ||
        act.category === 'reunion' ||
        act.category === 'reunion_assure' ||
        act.category === 'reunion_assureurs'
      ) {
        entry.visioHours += h;
      } else {
        entry.etudeHours += h;
      }
    }

    return Array.from(map.values()).sort((a, b) => {
      if (b.lastDate !== a.lastDate) return b.lastDate.localeCompare(a.lastDate);
      return b.totalHours - a.totalHours;
    });
  }, [activities, periodRange, missionMap]);

  const periodTotals = useMemo(() => {
    let hours = 0;
    let ht = 0;
    for (const r of periodMissionRows) {
      hours += r.totalHours;
      ht += r.totalHT;
    }
    return {
      missionsCount: periodMissionRows.length,
      hours: Math.round(hours * 100) / 100,
      ht: Math.round(ht * 100) / 100,
    };
  }, [periodMissionRows]);

  const formatStake = (amount?: number | null) => {
    if (!amount) return null;
    if (amount >= 1_000_000) {
      return `${(amount / 1_000_000).toLocaleString('fr-FR', { maximumFractionDigits: 2 })} M€`;
    }
    return `${amount.toLocaleString('fr-FR')} €`;
  };

  // Active missions prioritized (en_cours, attente_pieces, reunion_planifiee)
  const activeMissions = useMemo(() => {
    return missions
      .filter((m) => m.status !== 'cloture')
      .slice(0, 4);
  }, [missions]);

  if (loading || !summary) {
    return (
      <div className="flex items-center justify-center min-h-[400px]">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-[#0f3854]"></div>
      </div>
    );
  }

  const {
    urgent_actions,
    total_unbilled_ht,
    unbilled_hours_total,
    active_missions_count,
    monthly_revenue_ht,
    latest_invoices,
    upcoming_travels,
  } = summary;

  // Split urgent actions by real operational meaning
  const proceduralDeadlines = urgent_actions.filter((a) => a.type === 'echeance' || a.type === 'email_urgent');
  const billingReminders = urgent_actions.filter((a) => a.type === 'rappel_facturation');
  const nextTravel = upcoming_travels && upcoming_travels.length > 0 ? upcoming_travels[0] : null;

  // Toggle checklist items locally
  const toggleChecklistItem = (id: string, initialDone: boolean) => {
    setChecklistState((prev) => {
      const current = prev[id] !== undefined ? prev[id] : initialDone;
      return { ...prev, [id]: !current };
    });
  };

  const handleAttachReceipt = async (expense: MissingReceiptExpense, file: File) => {
    try {
      setUploadingExpenseId(expense.id);
      await api.uploadExpenseReceipt(expense.id, file);
      // Auto sync to Mac folder if connected
      const month = (expense.date || '2026-10').slice(0, 7);
      await syncComptaFileToMac({
        month,
        subFolder: 'Justificatifs',
        fileName: `${expense.mission_code || 'Frais'}_${file.name}`,
        data: file,
        nativeOnly: true,
      });
      setJustUploadedIds((prev) => ({ ...prev, [expense.id]: true }));
      onRefreshData?.();
    } catch (err: any) {
      setReceiptUploadError("Erreur lors de l'envoi du justificatif : " + (err?.message || ''));
    } finally {
      setUploadingExpenseId(null);
    }
  };

  const todayDateFormatted = new Intl.DateTimeFormat('fr-FR', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(new Date());

  return (
    <div className="space-y-6 max-w-7xl mx-auto pb-12">
      {/* 1. HEADER STATUTAIRE : Bonjour Valentine + Actions Rapides Clés */}
      <div className="bg-white p-5 sm:p-6 rounded-2xl border border-slate-200/90 shadow-2xs flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <div className="flex items-center space-x-2 text-slate-500 text-xs font-medium mb-1">
            <span className="capitalize">{todayDateFormatted}</span>
            <span className="text-slate-300" aria-hidden="true">·</span>
            <span className="text-slate-600 font-semibold">Cabinet VP Expertise</span>
          </div>
          <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">
            Bonjour Valentine
          </h1>
          <p className="text-xs text-slate-500 mt-0.5 max-w-xl">
            {proceduralDeadlines.length > 0
              ? `${proceduralDeadlines.length} échéance${proceduralDeadlines.length > 1 ? 's' : ''} ou dire${proceduralDeadlines.length > 1 ? 's' : ''} à traiter · ${active_missions_count} dossiers en cours d'instruction.`
              : `Tous vos dossiers et dires contradictoires sont à jour · ${active_missions_count} dossiers en cours d'instruction.`}
          </p>
        </div>

        {/* Actions rapides principales */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onOpenQuickAdd}
            className="inline-flex items-center space-x-1.5 px-3.5 py-2 bg-[#0f3854] hover:bg-[#16496d] text-white rounded-lg text-xs font-semibold shadow-2xs transition-colors cursor-pointer"
            title="Enregistrer du temps passé ou des frais sur un dossier"
          >
            <Clock className="w-4 h-4" />
            <span>Pointer une intervention</span>
          </button>

          {onOpenCaptureExpress && (
            <button
              type="button"
              onClick={onOpenCaptureExpress}
              className="relative inline-flex items-center space-x-1.5 px-3.5 py-2 bg-sky-50 hover:bg-sky-100 text-[#0f3854] border border-sky-200 rounded-lg text-xs font-bold shadow-2xs transition-colors cursor-pointer"
              title="Dicter une note terrain et importer des photos depuis votre téléphone"
            >
              <Camera className="w-4 h-4 text-[#0f3854]" />
              <span>Capture terrain</span>
              {(summary?.inbox_field_notes_count || 0) > 0 && (
                <span className="text-[10px] font-mono font-bold px-1.5 py-0.2 rounded-full bg-amber-500 text-white">
                  {summary?.inbox_field_notes_count}
                </span>
              )}
            </button>
          )}

          {onOpenCreateMission && (
            <button
              type="button"
              onClick={onOpenCreateMission}
              className="inline-flex items-center space-x-1.5 px-3.5 py-2 bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 rounded-lg text-xs font-semibold shadow-2xs transition-colors cursor-pointer"
              title="Ouvrir un nouveau dossier d'expertise"
            >
              <Plus className="w-4 h-4 text-[#0f3854]" />
              <span>Nouveau dossier</span>
            </button>
          )}
        </div>
      </div>

      {receiptUploadError && (
        <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5">
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
            {receiptUploadError}
          </span>
          <button
            type="button"
            onClick={() => setReceiptUploadError(null)}
            className="text-rose-500 hover:text-rose-800 font-bold cursor-pointer"
          >
            Fermer
          </button>
        </div>
      )}

      {/* 3. LES 3 INDICATEURS EXÉCUTIFS DU CABINET */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        {/* Dossiers en instruction */}
        <div
          onClick={() => onNavigateToMissions && onNavigateToMissions()}
          className="bg-white p-4 rounded-xl border border-slate-200 shadow-2xs hover:border-[#0f3854]/40 hover:shadow-xs transition-all cursor-pointer group"
          title="Consulter le registre complet de tous les dossiers"
        >
          <div className="flex items-center justify-between text-slate-500 text-xs">
            <span className="font-semibold uppercase tracking-wider text-slate-600">Dossiers en instruction</span>
            <FolderKanban className="w-4 h-4 text-[#0f3854] group-hover:scale-110 transition-transform" />
          </div>
          <div className="mt-2 flex items-baseline justify-between">
            <span className="text-2xl font-extrabold text-slate-900 font-mono tabular-nums">{active_missions_count}</span>
            <span className="text-xs text-[#0f3854] font-semibold group-hover:underline">Voir le registre →</span>
          </div>
          <p className="text-[11px] text-slate-400 mt-1 truncate">
            Affaires actives en cours d'expertise technique
          </p>
        </div>

        {/* Honoraires en cours non facturés */}
        <div
          onClick={() => onNavigateToBilling()}
          className="bg-white p-4 rounded-xl border border-slate-200 shadow-2xs hover:border-[#0f3854]/40 hover:shadow-xs transition-all cursor-pointer group"
          title="Consulter les heures pointées et préparer une facture"
        >
          <div className="flex items-center justify-between text-slate-500 text-xs">
            <span className="font-semibold uppercase tracking-wider text-slate-600">Honoraires en attente</span>
            <Receipt className="w-4 h-4 text-sky-600 group-hover:scale-110 transition-transform" />
          </div>
          <div className="mt-2 flex items-baseline justify-between">
            <span className="text-2xl font-extrabold text-slate-900 font-mono tabular-nums">
              {formatEur(total_unbilled_ht)}
            </span>
            <span className="text-xs text-slate-500 font-semibold">HT</span>
          </div>
          <p className="text-[11px] text-slate-500 mt-1 truncate font-mono tabular-nums">
            {unbilled_hours_total} h enregistrées · Facturation au temps réel
          </p>
        </div>

        {/* Facturation émise ce mois-ci */}
        <div
          onClick={() => onNavigateToCompta && onNavigateToCompta()}
          className="bg-white p-4 rounded-xl border border-slate-200 shadow-2xs hover:border-[#0f3854]/40 hover:shadow-xs transition-all cursor-pointer group"
          title="Consulter le livre comptable et le détail de la TVA"
        >
          <div className="flex items-center justify-between text-slate-500 text-xs">
            <span className="font-semibold uppercase tracking-wider text-slate-600">CA facturé (Mois)</span>
            <CheckCircle2 className="w-4 h-4 text-emerald-600 group-hover:scale-110 transition-transform" />
          </div>
          <div className="mt-2 flex items-baseline justify-between">
            <span className="text-2xl font-extrabold text-slate-900 font-mono tabular-nums">
              {formatEur(monthly_revenue_ht)}
            </span>
            <span className="text-xs text-slate-500 font-semibold">HT</span>
          </div>
          <p className="text-[11px] text-slate-400 mt-1 truncate">
            Livre comptable & ventilation TVA à jour
          </p>
        </div>
      </div>

      {/* 3B. RÉCAPITULATIF DES POINTAGES PAR DOSSIER (PLEINE LARGEUR + FILTRE PÉRIODE) */}
      <section className="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden">
        <div className="p-4 sm:p-5 border-b border-slate-100 flex flex-col gap-3">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <div className="flex items-center gap-2">
                <Clock className="w-4 h-4 text-[#0f3854]" />
                <h2 className="text-sm font-bold text-slate-900 uppercase tracking-wide">
                  Pointages récents par dossier
                </h2>
              </div>
              {!activitiesLoading && (
                <span className="text-xs text-slate-600 font-mono tabular-nums">
                  {periodTotals.missionsCount} dossier{periodTotals.missionsCount > 1 ? 's' : ''}
                  {' · '}
                  <strong className="text-slate-900">{formatHoursCompact(periodTotals.hours)}</strong>
                  {' · '}
                  <strong className="text-[#0f3854]">{formatEur(periodTotals.ht)} HT</strong>
                </span>
              )}
            </div>

            {onNavigateToPointages && (
              <button
                type="button"
                onClick={onNavigateToPointages}
                className="text-xs text-[#0f3854] hover:underline font-semibold inline-flex items-center gap-1 self-start md:self-auto cursor-pointer"
              >
                <span>Ouvrir Pointages</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {/* Barre de sélection de période en 1 clic */}
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="inline-flex flex-wrap items-center bg-slate-100/90 p-1 rounded-xl border border-slate-200/70 gap-0.5">
              {(
                [
                  { id: 'this_week', label: 'Cette semaine' },
                  { id: 'this_month', label: 'Ce mois' },
                  { id: 'last_month', label: 'Mois dernier' },
                  { id: '30d', label: '30 jours' },
                  { id: 'custom', label: 'Dates libres' },
                ] as const
              ).map((tab) => {
                const active = periodPreset === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => {
                      setUserPickedPeriod(true);
                      setPeriodPreset(tab.id);
                      setShowAllPeriodRows(false);
                    }}
                    className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                      active
                        ? 'bg-white text-[#0f3854] shadow-2xs border border-slate-200/80'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>

            {periodPreset === 'custom' ? (
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <label className="inline-flex items-center gap-1.5 text-slate-600 font-medium">
                  <span>Du</span>
                  <input
                    type="date"
                    value={customFrom}
                    onChange={(e) => setCustomFrom(e.target.value)}
                    className="px-2 py-1 rounded-lg border border-slate-200 bg-slate-50 text-slate-800 font-mono text-xs focus:outline-none focus:bg-white focus:border-[#0f3854]"
                  />
                </label>
                <label className="inline-flex items-center gap-1.5 text-slate-600 font-medium">
                  <span>au</span>
                  <input
                    type="date"
                    value={customTo}
                    onChange={(e) => setCustomTo(e.target.value)}
                    className="px-2 py-1 rounded-lg border border-slate-200 bg-slate-50 text-slate-800 font-mono text-xs focus:outline-none focus:bg-white focus:border-[#0f3854]"
                  />
                </label>
              </div>
            ) : (
              <span className="text-[11px] text-slate-400 font-mono tabular-nums">
                Du {formatFrDate(periodRange.from)} au {formatFrDate(periodRange.to)}
              </span>
            )}
          </div>
        </div>

        {/* Tableau des pointages groupés par dossier */}
        {activitiesLoading ? (
          <div className="py-8 flex items-center justify-center">
            <div className="animate-spin rounded-full h-5 w-5 border-b-2 border-[#0f3854]"></div>
          </div>
        ) : periodMissionRows.length === 0 ? (
          <div className="py-8 px-4 text-center space-y-2">
            <p className="text-xs text-slate-500">
              Aucun pointage enregistré entre le {formatFrDate(periodRange.from)} et le {formatFrDate(periodRange.to)}.
            </p>
            <div className="flex items-center justify-center gap-2">
              {periodPreset !== '30d' && (
                <button
                  type="button"
                  onClick={() => {
                    setUserPickedPeriod(true);
                    setPeriodPreset('30d');
                  }}
                  className="text-xs font-semibold text-[#0f3854] hover:underline cursor-pointer"
                >
                  Voir les 30 derniers jours
                </button>
              )}
              <button
                type="button"
                onClick={onOpenQuickAdd}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#0f3854] text-white text-xs font-semibold hover:bg-[#16496d] cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Pointer une intervention</span>
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50/80 border-b border-slate-100 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    <th className="py-2.5 px-4">Dossier</th>
                    <th className="py-2.5 px-3">Dernière action</th>
                    <th className="py-2.5 px-3 hidden md:table-cell">Détail par nature</th>
                    <th className="py-2.5 px-3 text-right">Total période</th>
                    <th className="py-2.5 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {(showAllPeriodRows ? periodMissionRows : periodMissionRows.slice(0, 8)).map((row) => {
                    const breakdownParts: string[] = [];
                    if (row.expertiseHours > 0) breakdownParts.push(`${formatHoursCompact(row.expertiseHours)} Exp`);
                    if (row.travelHours > 0) breakdownParts.push(`${formatHoursCompact(row.travelHours)} Trajet`);
                    if (row.etudeHours > 0) breakdownParts.push(`${formatHoursCompact(row.etudeHours)} Étude`);
                    if (row.redactionHours > 0) breakdownParts.push(`${formatHoursCompact(row.redactionHours)} Rédac`);
                    if (row.visioHours > 0) breakdownParts.push(`${formatHoursCompact(row.visioHours)} Échange`);
                    const flashId = row.missionObj ? `${row.missionObj.id}-0.5` : null;

                    return (
                      <tr key={row.missionCode} className="hover:bg-slate-50/80 transition-colors">
                        <td className="py-2.5 px-4 align-middle max-w-[230px]">
                          <button
                            type="button"
                            onClick={() => onNavigateToMission(row.missionCode)}
                            className="text-left group cursor-pointer block w-full"
                          >
                            <div className="flex items-center gap-1.5">
                              <span className="font-mono font-bold text-[#0f3854] group-hover:underline">
                                {row.missionCode}
                              </span>
                              {row.client && (
                                <span className="text-[11px] text-slate-400 truncate">· {row.client}</span>
                              )}
                            </div>
                            <div className="text-[11px] text-slate-600 truncate mt-0.5">{row.missionTitle}</div>
                          </button>
                        </td>

                        <td className="py-2.5 px-3 align-middle max-w-[260px]">
                          <div className="flex items-center gap-1.5 text-[11px] text-slate-500 font-mono tabular-nums">
                            <span className="font-semibold text-slate-700">{formatFrDate(row.lastDate)}</span>
                            {row.count > 1 && (
                              <span className="text-slate-400">· {row.count} saisies</span>
                            )}
                          </div>
                          <div className="text-xs text-slate-700 truncate mt-0.5" title={row.lastLabel}>
                            {row.lastLabel || 'Pointage enregistré'}
                          </div>
                        </td>

                        <td className="py-2.5 px-3 align-middle hidden md:table-cell text-[11px] text-slate-600 font-mono tabular-nums">
                          {breakdownParts.length > 0 ? breakdownParts.join(' · ') : '—'}
                        </td>

                        <td className="py-2.5 px-3 align-middle text-right font-mono tabular-nums whitespace-nowrap">
                          <div className="font-bold text-slate-900">{formatHoursCompact(row.totalHours)}</div>
                          <div className="text-[11px] text-slate-500">{formatEur(row.totalHT)} HT</div>
                        </td>

                        <td className="py-2.5 px-4 align-middle text-right whitespace-nowrap">
                          <div className="inline-flex items-center justify-end gap-1.5">
                            {onFlashLogHours && row.missionObj && (
                              <button
                                type="button"
                                disabled={flashingKey === flashId}
                                onClick={() => onFlashLogHours(row.missionObj!, 0.5)}
                                title={`Ajouter +30 min d'étude sur ${row.missionCode}`}
                                className="px-2 py-1 rounded-md border border-slate-200 bg-white hover:border-[#0f3854] hover:text-[#0f3854] text-slate-600 text-[11px] font-semibold font-mono transition-colors cursor-pointer disabled:opacity-50"
                              >
                                {flashingKey === flashId ? '…' : '+30m'}
                              </button>
                            )}
                            {row.unbilledHT > 0 ? (
                              <button
                                type="button"
                                onClick={() => onNavigateToBilling(row.missionCode)}
                                title={`Préparer la note d'honoraires pour ${row.missionCode}`}
                                className="px-2 py-1 rounded-md bg-sky-50 hover:bg-[#0f3854] text-[#0f3854] hover:text-white border border-sky-200/80 text-[11px] font-semibold transition-colors cursor-pointer"
                              >
                                Facturer
                              </button>
                            ) : (
                              <span className="text-[11px] text-emerald-700 font-medium px-1.5">Facturé</span>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {periodMissionRows.length > 8 && (
              <div className="px-4 py-2.5 bg-slate-50/70 border-t border-slate-100 flex items-center justify-center">
                <button
                  type="button"
                  onClick={() => setShowAllPeriodRows((prev) => !prev)}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-[#0f3854] hover:underline cursor-pointer"
                >
                  {showAllPeriodRows ? (
                    <>
                      <span>Réduire l'affichage</span>
                      <ChevronUp className="w-3.5 h-3.5" />
                    </>
                  ) : (
                    <>
                      <span>Voir les {periodMissionRows.length} dossiers de la période</span>
                      <ChevronDown className="w-3.5 h-3.5" />
                    </>
                  )}
                </button>
              </div>
            )}
          </>
        )}
      </section>

      {/* 4. GRILLE PRINCIPALE MÉTIER : 2 COLONNES ÉQUILIBRÉES */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* COLONNE GAUCHE (7/12) : Dossiers prioritaires + Échéances procédurales */}
        <div className="lg:col-span-7 space-y-6">
          {/* Section A : Vos Dossiers en cours d'instruction */}
          <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-2xs space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div className="flex items-center space-x-2">
                <FolderKanban className="w-4 h-4 text-[#0f3854]" />
                <h2 className="text-sm font-bold text-slate-900 uppercase tracking-wide">
                  Dossiers en instruction active
                </h2>
              </div>
              {onNavigateToMissions && (
                <button
                  type="button"
                  onClick={onNavigateToMissions}
                  className="text-xs text-[#0f3854] hover:underline font-semibold inline-flex items-center space-x-1"
                >
                  <span>Tous les dossiers ({missions.length})</span>
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <div className="divide-y divide-slate-100">
              {activeMissions.length === 0 ? (
                <p className="py-6 text-xs text-slate-400 text-center">
                  Aucun dossier actif pour l'instant.
                </p>
              ) : (
                activeMissions.map((m: any) => {
                  const stakeFormatted = formatStake(m.stake_amount);
                  const unbilledHT = Number(m.total_unbilled_ht || 0);

                  return (
                    <div
                      key={m.id}
                      onClick={() => onNavigateToMission(m.code)}
                      className="py-3.5 first:pt-1 last:pb-1 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-slate-50/70 -mx-2 px-2 rounded-xl transition-colors cursor-pointer group"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-xs font-bold text-[#0f3854] bg-[#0f3854]/10 px-2 py-0.5 rounded font-mono">
                            {m.code}
                          </span>
                          <span className="text-xs text-slate-500 font-mono">
                            Réf. {m.case_reference}
                          </span>
                          {stakeFormatted && (
                            <span className="inline-flex items-center space-x-1 text-[11px] font-bold text-amber-900 bg-amber-50 border border-amber-200 px-1.5 py-0.2 rounded">
                              <TrendingUp className="w-2.5 h-2.5 text-amber-600" />
                              <span>{stakeFormatted}</span>
                            </span>
                          )}
                          {m.is_judicial && (
                            <span className="text-[10px] font-bold text-purple-900 bg-purple-50 border border-purple-200 px-1.5 py-0.2 rounded">
                              ⚖️ Judiciaire
                            </span>
                          )}
                        </div>

                        <h3 className="text-xs sm:text-sm font-bold text-slate-900 mt-1 leading-snug group-hover:text-[#0f3854] transition-colors line-clamp-1">
                          {m.title}
                        </h3>

                        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-500 mt-1">
                          <span>
                            Client : <strong className="text-slate-700">{m.insurance_client}</strong>
                          </span>
                          {m.insured_party && (
                            <span>
                              Assuré : <span className="text-slate-700">{m.insured_party}</span>
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="shrink-0 flex items-center justify-between sm:justify-end gap-3 sm:text-right pt-2 sm:pt-0 border-t sm:border-0 border-slate-100">
                        <div>
                          {unbilledHT > 0 ? (
                            <span className="text-xs font-bold text-[#0f3854] block">
                              {unbilledHT.toLocaleString('fr-FR', { minimumFractionDigits: 2 })} € HT
                            </span>
                          ) : (
                            <span className="text-[11px] text-slate-400 block">Facturation à jour</span>
                          )}
                          <span className="text-[10px] text-slate-500">
                            {(m.unbilled_hours || 0).toFixed(1).replace('.', ',')} h pointées
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          {onFlashLogHours && (
                            <>
                              <button
                                type="button"
                                disabled={flashingKey === `${m.id}:0.5`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onFlashLogHours(m, 0.5);
                                }}
                                className="px-2 py-1 bg-white hover:bg-[#0f3854] text-slate-700 hover:text-white border border-slate-200 hover:border-[#0f3854] rounded-lg text-[11px] font-bold font-mono tabular-nums transition-colors cursor-pointer disabled:opacity-50"
                                title="Pointer +30 min aujourd'hui (Étude / Gestion)"
                              >
                                {flashingKey === `${m.id}:0.5` ? '…' : '+30m'}
                              </button>
                              <button
                                type="button"
                                disabled={flashingKey === `${m.id}:1`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onFlashLogHours(m, 1);
                                }}
                                className="px-2 py-1 bg-white hover:bg-[#0f3854] text-slate-700 hover:text-white border border-slate-200 hover:border-[#0f3854] rounded-lg text-[11px] font-bold font-mono tabular-nums transition-colors cursor-pointer disabled:opacity-50"
                                title="Pointer +1 h aujourd'hui (Étude / Gestion)"
                              >
                                {flashingKey === `${m.id}:1` ? '…' : '+1h'}
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onNavigateToMission(m.code, 'constatations');
                            }}
                            className="px-2 py-1 bg-slate-100 hover:bg-sky-100 text-slate-700 hover:text-[#0f3854] rounded-lg text-[11px] font-semibold transition-colors cursor-pointer"
                            title="Accès direct RCI-Photos & Opérations d'expertise"
                          >
                            📷 RCI-Photos
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onNavigateToMission(m.code, 'rapports');
                            }}
                            className="px-2 py-1 bg-sky-50 hover:bg-[#0f3854] text-[#0f3854] hover:text-white border border-sky-200 rounded-lg text-[11px] font-bold transition-colors cursor-pointer"
                            title="Préparer directement un Courrier ou Rapport Word (.docx)"
                          >
                            📄 Word
                          </button>
                          <span className="inline-flex items-center space-x-1 px-2.5 py-1 bg-slate-100 group-hover:bg-[#0f3854] group-hover:text-white rounded-lg text-xs font-semibold text-slate-700 transition-colors">
                            <span>Ouvrir</span>
                            <ChevronRight className="w-3.5 h-3.5" />
                          </span>
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* Section B : Échéancier & Calendrier Multi-Dossiers */}
          <DeadlinesCalendarWidget
            summary={summary}
            onNavigateToMission={(code) => onNavigateToMission(code)}
            onNavigateToBilling={onNavigateToBilling}
            onDataChanged={() => {
              onRefreshData?.();
            }}
          />

          {/* Section C : Procédure Contradictoire, Dires & Échéances */}
          <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-2xs space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div className="flex items-center space-x-2">
                <Mail className="w-4 h-4 text-[#0f3854]" />
                <h2 className="text-sm font-bold text-slate-900 uppercase tracking-wide">
                  Contradictoire, Dires & Délais ({proceduralDeadlines.length})
                </h2>
              </div>
              <span className="text-[11px] text-slate-400">
                Observations confrères et dates butoirs
              </span>
            </div>

            {proceduralDeadlines.length === 0 ? (
              <div className="py-6 text-center text-slate-500">
                <CheckCircle2 className="w-6 h-6 text-emerald-500 mx-auto mb-1.5" />
                <p className="text-xs font-medium">Aucun dire ou observation en attente de réponse. Procédure à jour !</p>
              </div>
            ) : (
              <div className="space-y-2.5">
                {proceduralDeadlines.map((action) => (
                  <div
                    key={action.id}
                    onClick={() => onNavigateToMission(action.mission_code, 'contradictoire')}
                    className="p-3.5 rounded-xl border border-slate-200 hover:border-[#0f3854]/40 hover:bg-slate-50/60 transition-all cursor-pointer group flex items-start justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center space-x-2">
                        <span className="text-xs font-bold text-[#0f3854] font-mono">
                          {action.mission_code}
                        </span>
                        <span className="text-xs text-slate-500 truncate max-w-xs">
                          — {action.mission_title}
                        </span>
                      </div>
                      <p className="text-xs font-semibold text-slate-800 mt-1">
                        {action.label}
                      </p>
                      {action.deadline && (
                        <p className="text-[11px] text-rose-700 font-semibold mt-1 inline-flex items-center space-x-1">
                          <AlertCircle className="w-3 h-3 text-rose-600" />
                          <span>Délai contradictoire : {action.deadline.split('-').reverse().join('/')}</span>
                        </p>
                      )}
                    </div>

                    <span className="shrink-0 text-xs font-semibold text-[#0f3854] group-hover:translate-x-0.5 transition-transform inline-flex items-center mt-1">
                      <span>Volet 04</span>
                      <ChevronRight className="w-3.5 h-3.5 ml-0.5" />
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* COLONNE DROITE (5/12) : Suivi règlements, dossiers dormants, visites & facturation */}
        <div className="lg:col-span-5 space-y-6">
          {/* Section B1 : Factures en attente de règlement */}
          <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-2xs space-y-3">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 gap-2">
              <div className="flex items-center space-x-2 min-w-0">
                <Wallet className="w-4 h-4 text-[#0f3854] shrink-0" />
                <h2 className="text-xs font-bold text-slate-900 uppercase tracking-wide truncate">
                  Factures en attente de règlement
                </h2>
              </div>
              <button
                type="button"
                onClick={() => onNavigateToBilling()}
                className="text-xs text-[#0f3854] hover:underline font-semibold shrink-0 cursor-pointer"
              >
                Tout ({summary.unpaid_invoices_count || 0}) →
              </button>
            </div>

            {(summary.unpaid_invoices || []).length === 0 ? (
              <div className="py-4 text-center text-slate-500">
                <CheckCircle2 className="w-5 h-5 text-emerald-500 mx-auto mb-1" />
                <p className="text-xs font-medium">Toutes vos notes d'honoraires émises sont réglées.</p>
              </div>
            ) : (
              <>
                <div className="flex items-baseline justify-between px-3 py-2 rounded-xl bg-slate-50 border border-slate-200/80 text-xs">
                  <span className="text-slate-600 font-medium">
                    {summary.unpaid_invoices_count || 0} facture{(summary.unpaid_invoices_count || 0) > 1 ? 's' : ''} à encaisser
                  </span>
                  <span className="font-mono font-bold text-slate-900 tabular-nums">
                    {formatEur(summary.unpaid_total_ttc || 0)} TTC
                  </span>
                </div>

                <div className="divide-y divide-slate-100">
                  {(summary.unpaid_invoices || []).slice(0, 5).map((inv) => {
                    const isOverdue = inv.days_since_issued >= 30;
                    const isVeryLate = inv.days_since_issued >= 60;
                    return (
                      <div
                        key={inv.id}
                        onClick={() => onNavigateToBilling(inv.mission_code)}
                        className="py-2.5 flex items-center justify-between gap-3 text-xs hover:bg-slate-50/80 -mx-2 px-2 rounded-lg transition-colors cursor-pointer group"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="font-bold text-slate-900 font-mono">{inv.invoice_number}</span>
                            <span className="text-slate-400 font-mono text-[11px]">({inv.mission_code})</span>
                            {inv.status === 'regle_partiel' && (
                              <span className="text-[10px] font-semibold text-amber-700 bg-amber-50 border border-amber-200 px-1.5 py-0.5 rounded">
                                Partiel
                              </span>
                            )}
                          </div>
                          <p className="text-[11px] text-slate-500 truncate mt-0.5">{inv.client_name}</p>
                        </div>

                        <div className="text-right shrink-0 font-mono tabular-nums">
                          <div className="font-bold text-slate-900">{formatEur(inv.remaining_ttc)}</div>
                          <div
                            className={`text-[10px] font-semibold ${
                              isVeryLate
                                ? 'text-rose-700'
                                : isOverdue
                                  ? 'text-amber-700'
                                  : 'text-slate-400'
                            }`}
                          >
                            {inv.days_since_issued} j · {formatFrDate(inv.date)}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </div>

          {/* Section B2 : Dossiers actifs sans mouvement (> 30 jours) */}
          {(summary.dormant_missions_count || 0) > 0 && (
            <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-2xs space-y-3">
              <div className="flex items-center justify-between pb-3 border-b border-slate-100 gap-2">
                <div className="flex items-center space-x-2 min-w-0">
                  <Hourglass className="w-4 h-4 text-amber-600 shrink-0" />
                  <h2 className="text-xs font-bold text-slate-900 uppercase tracking-wide truncate">
                    Dossiers sans mouvement (&gt; 30 j)
                  </h2>
                </div>
                <span className="text-[11px] font-mono font-semibold text-slate-500 shrink-0 tabular-nums">
                  {summary.dormant_missions_count} au total
                </span>
              </div>

              <div className="divide-y divide-slate-100">
                {(summary.dormant_missions || []).slice(0, 5).map((dm) => {
                  const statusLabel =
                    dm.status === 'attente_pieces'
                      ? 'Attente pièces'
                      : dm.status === 'reunion_planifiee'
                        ? 'Réunion'
                        : dm.status === 'rapport_remis'
                          ? 'Rapport remis'
                          : dm.status === 'accord_en_cours'
                            ? 'Accord en cours'
                            : 'En cours';
                  return (
                    <div
                      key={dm.id}
                      onClick={() => onNavigateToMission(dm.code)}
                      className="py-2.5 flex items-center justify-between gap-3 text-xs hover:bg-slate-50/80 -mx-2 px-2 rounded-lg transition-colors cursor-pointer group"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono font-bold text-[#0f3854] group-hover:underline">
                            {dm.code}
                          </span>
                          <span className="text-[11px] text-slate-400">· {statusLabel}</span>
                        </div>
                        <p className="text-[11px] text-slate-600 truncate mt-0.5">{dm.title}</p>
                        {dm.unbilled_ht > 0 && (
                          <span className="text-[10px] font-mono text-sky-700 font-semibold">
                            {formatEur(dm.unbilled_ht)} HT non facturés
                          </span>
                        )}
                      </div>

                      <div className="text-right shrink-0 font-mono tabular-nums">
                        <span className="text-xs font-bold text-amber-700 block">{dm.days_inactive} j</span>
                        <span className="text-[10px] text-slate-400">
                          {formatFrDate(dm.last_movement_date)}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Section C : Prochaine réunion contradictoire sur site */}
          <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-2xs space-y-3">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div className="flex items-center space-x-2">
                <Train className="w-4 h-4 text-indigo-600" />
                <h2 className="text-sm font-bold text-slate-900 uppercase tracking-wide">
                  Prochaine visite sur site
                </h2>
              </div>
              {nextTravel && (
                <span className="text-xs font-bold text-indigo-700 bg-indigo-50 border border-indigo-200 px-2.5 py-0.5 rounded-full">
                  {nextTravel.start_date.split('-').reverse().join('/')}
                </span>
              )}
            </div>

            {nextTravel ? (
              <div className="space-y-3 text-xs">
                <div>
                  <h3 className="text-base font-bold text-slate-900">
                    {nextTravel.destination}
                  </h3>
                  <button
                    type="button"
                    onClick={() => onNavigateToMission(nextTravel.mission_code, 'constatations')}
                    className="text-[#0f3854] font-semibold hover:underline mt-0.5 inline-flex items-center space-x-1"
                  >
                    <span>Dossier {nextTravel.mission_code}</span>
                    <ExternalLink className="w-3 h-3" />
                  </button>
                </div>

                {nextTravel.train_info && (
                  <div className="p-2.5 bg-slate-50 border border-slate-200/80 rounded-xl font-mono text-[11px] text-slate-700">
                    🚆 {nextTravel.train_info}
                  </div>
                )}

                {/* Checklist matériel d'expertise */}
                {nextTravel.checklist && nextTravel.checklist.length > 0 && (
                  <div className="pt-2 border-t border-slate-100">
                    <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block mb-2">
                      Matériel & Pièces à emporter :
                    </span>
                    <div className="space-y-1.5">
                      {nextTravel.checklist.map((item) => {
                        const isDone = checklistState[item.id] !== undefined ? checklistState[item.id] : item.done;
                        return (
                          <div
                            key={item.id}
                            onClick={() => toggleChecklistItem(item.id, item.done)}
                            className="flex items-center space-x-2 text-xs text-slate-700 cursor-pointer select-none hover:text-slate-900"
                          >
                            {isDone ? (
                              <CheckSquare className="w-4 h-4 text-emerald-600 shrink-0" />
                            ) : (
                              <Square className="w-4 h-4 text-slate-400 shrink-0" />
                            )}
                            <span className={isDone ? 'line-through text-slate-400' : 'font-medium'}>
                              {item.label}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <p className="py-4 text-xs text-slate-400 text-center">
                Aucune réunion contradictoire sur site planifiée cette semaine.
              </p>
            )}
          </div>

          {/* Section D : Honoraires prêts à être émis */}
          {billingReminders.length > 0 && (
            <div className="bg-amber-50/50 p-5 rounded-2xl border border-amber-200 space-y-3">
              <div className="flex items-center justify-between pb-2 border-b border-amber-200/80">
                <div className="flex items-center space-x-2">
                  <Receipt className="w-4 h-4 text-amber-700" />
                  <h2 className="text-xs font-bold text-amber-900 uppercase tracking-wide">
                    Honoraires prêts à émettre ({billingReminders.length})
                  </h2>
                </div>
              </div>

              <div className="space-y-2">
                {billingReminders.map((b) => (
                  <div
                    key={b.id}
                    onClick={() => onNavigateToBilling(b.mission_code)}
                    className="p-3 bg-white rounded-xl border border-amber-200 hover:border-amber-400 cursor-pointer transition-all flex items-center justify-between group text-xs"
                  >
                    <div>
                      <span className="font-bold text-slate-900 block font-mono">{b.mission_code}</span>
                      <p className="text-[11px] text-slate-600 mt-0.5">{b.label}</p>
                    </div>
                    <span className="shrink-0 ml-2 px-2.5 py-1 bg-[#0f3854] text-white rounded-lg text-[11px] font-bold group-hover:bg-[#16496d] transition-colors">
                      Facturer →
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Section : Justificatifs de frais en attente (Déclarés vocalement ou saisis sans photo de reçu) */}
          <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-2xs space-y-3">
            <div className="flex items-center justify-between pb-2 border-b border-slate-100">
              <div className="flex items-center space-x-2">
                <Paperclip className="w-4 h-4 text-[#0f3854]" />
                <h2 className="text-xs font-bold text-slate-900 uppercase tracking-wide">
                  Justificatifs de frais en attente
                </h2>
              </div>
              <span
                className={`text-[11px] font-bold px-2 py-0.5 rounded-full ${
                  (summary.missing_receipts || []).length > 0
                    ? 'bg-amber-100 text-amber-800 border border-amber-200'
                    : 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                }`}
              >
                {(summary.missing_receipts || []).length > 0
                  ? `${(summary.missing_receipts || []).length} à joindre`
                  : 'À jour ✓'}
              </span>
            </div>

            {(summary.missing_receipts || []).length === 0 ? (
              <div className="py-4 text-center text-slate-500">
                <CheckCircle2 className="w-5 h-5 text-emerald-500 mx-auto mb-1" />
                <p className="text-xs font-medium">Tous vos frais ont leur justificatif photo rattaché.</p>
              </div>
            ) : (
              <div className="space-y-2.5">
                <p className="text-[11px] text-slate-500 leading-relaxed">
                  Frais pointés (notes vocales iPhone ou saisies) sans ticket rattaché. Joignez le ticket en 1 clic :
                </p>
                {(summary.missing_receipts || []).slice(0, 4).map((exp) => {
                  const isUploaded = justUploadedIds[exp.id];
                  return (
                    <div
                      key={exp.id}
                      className="p-3 bg-slate-50/70 hover:bg-slate-50 rounded-xl border border-slate-200 flex items-center justify-between gap-3 text-xs transition-colors"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center space-x-1.5">
                          <span className="font-bold text-[#0f3854] font-mono text-[11px] bg-sky-50 px-1.5 py-0.5 rounded border border-sky-100">
                            {exp.mission_code}
                          </span>
                          <span className="text-slate-400 text-[10px]">
                            {exp.date ? exp.date.split('-').reverse().join('/') : ''}
                          </span>
                        </div>
                        <p className="font-semibold text-slate-800 text-xs mt-0.5 truncate">
                          {exp.label}
                        </p>
                        <span className="text-[11px] font-bold text-slate-600 block mt-0.5">
                          {exp.total_ttc ? exp.total_ttc.toFixed(2).replace('.', ',') : '0,00'} € TTC
                        </span>
                      </div>

                      <div className="shrink-0 flex items-center">
                        {isUploaded ? (
                          <span className="inline-flex items-center space-x-1 px-2.5 py-1 bg-emerald-50 text-emerald-700 border border-emerald-200 rounded-lg text-xs font-semibold">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>Joint ✓</span>
                          </span>
                        ) : (
                          <label className="inline-flex items-center space-x-1.5 px-3 py-1.5 bg-white hover:bg-sky-50 text-[#0f3854] border border-sky-200/90 hover:border-[#0f3854] rounded-lg text-xs font-semibold shadow-2xs transition-all cursor-pointer">
                            <Camera className="w-3.5 h-3.5 text-[#0f3854]" />
                            <span>
                              {uploadingExpenseId === exp.id ? 'Envoi...' : '📷 Ticket'}
                            </span>
                            <input
                              type="file"
                              accept="image/*,application/pdf"
                              capture="environment"
                              className="hidden"
                              disabled={uploadingExpenseId === exp.id}
                              onChange={(e) => {
                                const file = e.target.files?.[0];
                                if (file) handleAttachReceipt(exp, file);
                              }}
                            />
                          </label>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Section E : Dernières notes d'honoraires émises */}
          <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-2xs space-y-3">
            <div className="flex items-center justify-between pb-2 border-b border-slate-100">
              <div className="flex items-center space-x-2">
                <FileText className="w-4 h-4 text-[#0f3854]" />
                <h2 className="text-xs font-bold text-slate-900 uppercase tracking-wide">
                  Dernières notes d'honoraires
                </h2>
              </div>
              <button
                type="button"
                onClick={() => onNavigateToBilling()}
                className="text-xs text-[#0f3854] hover:underline font-semibold"
              >
                Voir tout →
              </button>
            </div>

            <div className="divide-y divide-slate-100">
              {latest_invoices.length === 0 ? (
                <p className="py-4 text-xs text-slate-400 text-center">Aucune facture enregistrée.</p>
              ) : (
                latest_invoices.slice(0, 5).map((inv: any) => (
                  <div
                    key={inv.id}
                    className="py-2.5 flex items-center justify-between text-xs gap-2"
                  >
                    <button
                      type="button"
                      onClick={() => onNavigateToBilling(inv.mission_code)}
                      className="text-left min-w-0 flex-1 hover:opacity-80 transition-opacity cursor-pointer"
                      title={inv.status === 'brouillon' ? 'Ouvrir ce brouillon dans Facturation pour le modifier, télécharger ou émettre' : 'Ouvrir dans Facturation'}
                    >
                      <div className="flex items-center space-x-1.5 flex-wrap">
                        <span className="font-bold text-slate-900">{inv.invoice_number}</span>
                        <span className="text-slate-400 font-mono text-[11px]">({inv.mission_code})</span>
                        {inv.status === 'brouillon' && (
                          <span className="px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-900 text-[10px] font-bold">
                            Brouillon à valider
                          </span>
                        )}
                      </div>
                      <p className="text-slate-500 text-[11px] truncate max-w-[180px]">{inv.client_name}</p>
                    </button>

                    <div className="text-right flex items-center space-x-2 shrink-0">
                      <div>
                        <span className="font-bold text-slate-900 block">
                          {inv.total_ttc.toFixed(2).replace('.', ',')} €
                        </span>
                        <span className="text-[10px] text-slate-400">
                          {inv.date.split('-').reverse().join('/')}
                        </span>
                      </div>

                      <a
                        href={`/api/invoices/${inv.id}/docx`}
                        download={`Facture_${inv.invoice_number}.docx`}
                        title={`Télécharger Facture_${inv.invoice_number}.docx`}
                        className="p-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 transition-colors"
                      >
                        <Download className="w-3.5 h-3.5" />
                      </a>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
