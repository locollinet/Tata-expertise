import React, { useState, useMemo, useEffect, useRef } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Plus,
  Copy,
  X,
  Check,
  Trash2,
  Pencil,
  Lock,
  Search,
  Calendar,
  FolderOpen,
  Clock,
  Sparkles,
} from 'lucide-react';
import {
  Activity,
  ActivityCategory,
  ACTIVITY_CATEGORY_LABELS,
  Mission,
} from '@shared/types.js';
import { compareMissionCodesChrono } from '@shared/missionOrder.js';
import { QUICK_HOURS_PRESETS } from '@shared/hoursPresets.js';
import { api } from '../api.js';
import { flushPendingSyncToFirestore } from '../utils/firestoreSync.js';

export interface WeeklyEnrichedActivity extends Activity {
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

interface WeeklyTimesheetGridProps {
  missions: Mission[];
  activities: WeeklyEnrichedActivity[];
  loading: boolean;
  recentMissionIds?: string[];
  onNavigateToMission: (codeOrId: string) => void;
  onActivitiesMutated: () => Promise<void> | void;
}

const CATEGORY_OPTIONS: Array<{ value: ActivityCategory; short: string; label: string }> = [
  { value: 'etude_documents', short: 'Étude / Gestion', label: 'Étude de documents / Gestion' },
  { value: 'expertise', short: 'Expertise', label: 'Opérations d’expertise' },
  { value: 'redaction', short: 'Rédaction', label: 'Rédaction rapport / courrier' },
  { value: 'reunion_assureurs', short: 'Réu. assureurs', label: 'Réunion assureurs / Visio' },
  { value: 'reunion_assure', short: 'Réu. assuré', label: 'Réunion assuré' },
  { value: 'deplacement', short: 'Trajet', label: 'Déplacement (trajet)' },
];

const SHORT_CATEGORY_MAP: Record<string, string> = {
  etude_documents: 'Étude',
  expertise: 'Expertise',
  redaction: 'Rédac.',
  visio: 'Réu. ass.',
  reunion_assureurs: 'Réu. ass.',
  reunion_assure: 'Réu. assuré',
  deplacement: 'Trajet',
  analyse: 'Analyse',
  reunion: 'Réunion',
  echanges_tel: 'Échanges',
};

const DAY_NAMES_SHORT = ['Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam', 'Dim'];
const MONTH_NAMES_SHORT = [
  'janv.',
  'févr.',
  'mars',
  'avr.',
  'mai',
  'juin',
  'juil.',
  'août',
  'sept.',
  'oct.',
  'nov.',
  'déc.',
];

function toLocalIsoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function getMondayOfWeek(d: Date): Date {
  const copy = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const day = copy.getDay(); // 0 = Sun, 1 = Mon...
  const diff = day === 0 ? -6 : 1 - day;
  copy.setDate(copy.getDate() + diff);
  return copy;
}

function addDays(d: Date, n: number): Date {
  const copy = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  copy.setDate(copy.getDate() + n);
  return copy;
}

function formatHoursFr(h: number): string {
  const rounded = Math.round(h * 100) / 100;
  return rounded.toString().replace('.', ',');
}

function formatEurFr(v: number): string {
  return (Math.round(v * 100) / 100).toLocaleString('fr-FR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function formatDayFullFr(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  const date = new Date(y, (m || 1) - 1, d || 1);
  return new Intl.DateTimeFormat('fr-FR', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  }).format(date);
}

function getStorageKey(weekStartIso: string): string {
  return `vp_weekly_grid_rows_${weekStartIso}`;
}

export const WeeklyTimesheetGrid: React.FC<WeeklyTimesheetGridProps> = ({
  missions,
  activities,
  loading,
  recentMissionIds = [],
  onNavigateToMission,
  onActivitiesMutated,
}) => {
  const todayIso = toLocalIsoDate(new Date());
  const currentMonday = useMemo(() => getMondayOfWeek(new Date()), []);
  const [weekMonday, setWeekMonday] = useState<Date>(() => getMondayOfWeek(new Date()));

  const weekDays = useMemo(() => {
    return Array.from({ length: 7 }, (_, i) => {
      const date = addDays(weekMonday, i);
      const iso = toLocalIsoDate(date);
      return {
        index: i,
        date,
        iso,
        dayName: DAY_NAMES_SHORT[i],
        dayNum: date.getDate(),
        monthShort: MONTH_NAMES_SHORT[date.getMonth()],
        isToday: iso === todayIso,
        isWeekend: i >= 5,
      };
    });
  }, [weekMonday, todayIso]);

  const weekStartIso = weekDays[0].iso;
  const weekEndIso = weekDays[6].iso;
  const isCurrentWeek = weekStartIso === toLocalIsoDate(currentMonday);

  // Extra manually added rows persisted per week so empty rows don't vanish
  const [extraMissionIds, setExtraMissionIds] = useState<string[]>([]);
  useEffect(() => {
    try {
      const raw = localStorage.getItem(getStorageKey(weekStartIso));
      if (raw) {
        const parsed = JSON.parse(raw);
        setExtraMissionIds(Array.isArray(parsed) ? parsed : []);
      } else {
        setExtraMissionIds([]);
      }
    } catch {
      setExtraMissionIds([]);
    }
  }, [weekStartIso]);

  const persistExtraMissionIds = (ids: string[]) => {
    const unique = Array.from(new Set(ids));
    setExtraMissionIds(unique);
    try {
      localStorage.setItem(getStorageKey(weekStartIso), JSON.stringify(unique));
    } catch {}
  };

  // Add-row searchable picker
  const [showAddPicker, setShowAddPicker] = useState(false);
  const [addSearch, setAddSearch] = useState('');
  const addPickerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!showAddPicker) return;
    const handleOutside = (e: MouseEvent) => {
      if (addPickerRef.current && !addPickerRef.current.contains(e.target as Node)) {
        setShowAddPicker(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [showAddPicker]);

  // Inline feedback banner
  const [banner, setBanner] = useState<{ type: 'success' | 'info' | 'error'; text: string } | null>(null);
  const showBanner = (type: 'success' | 'info' | 'error', text: string) => {
    setBanner({ type, text });
    setTimeout(() => {
      setBanner((prev) => (prev?.text === text ? null : prev));
    }, 4000);
  };

  // Mission lookup
  const missionById = useMemo(() => {
    const map = new Map<string, Mission>();
    for (const m of missions) {
      map.set(m.id, m);
    }
    return map;
  }, [missions]);

  // Activities falling inside the displayed week
  const weekActivities = useMemo(() => {
    return activities.filter((a) => {
      const dt = (a.date || '').slice(0, 10);
      return dt >= weekStartIso && dt <= weekEndIso;
    });
  }, [activities, weekStartIso, weekEndIso]);

  // Map cellKey (`missionId__dateIso`) -> activities[]
  const cellMap = useMemo(() => {
    const map = new Map<string, WeeklyEnrichedActivity[]>();
    for (const act of weekActivities) {
      const dt = (act.date || '').slice(0, 10);
      const key = `${act.mission_id}__${dt}`;
      const list = map.get(key);
      if (list) list.push(act);
      else map.set(key, [act]);
    }
    return map;
  }, [weekActivities]);

  // Build ordered row list: all missions with activity this week + manually added rows,
  // sorted oldest -> newest matching Valentine's Excel Pointage naming convention
  const gridRows = useMemo(() => {
    const idSet = new Set<string>();
    for (const act of weekActivities) {
      idSet.add(act.mission_id);
    }
    for (const id of extraMissionIds) {
      if (missionById.has(id)) {
        idSet.add(id);
      }
    }

    const rows = Array.from(idSet).map((mId) => {
      const m = missionById.get(mId);
      const fallbackAct = weekActivities.find((a) => a.mission_id === mId);
      let rowHours = 0;
      let rowHT = 0;
      let hasLoggedEntries = false;
      for (const day of weekDays) {
        const list = cellMap.get(`${mId}__${day.iso}`) || [];
        if (list.length > 0) hasLoggedEntries = true;
        for (const a of list) {
          rowHours += Number(a.hours) || 0;
          rowHT += Number(a.total_ht) || 0;
        }
      }
      return {
        missionId: mId,
        code: m?.code || fallbackAct?.mission_code || mId,
        title: m?.title || fallbackAct?.mission_title || 'Dossier d’expertise',
        client: m?.insurance_client || fallbackAct?.insurance_client || '—',
        hourlyRate: m?.custom_hourly_rate || fallbackAct?.mission_hourly_rate || 190,
        travelRate: m?.custom_travel_rate || fallbackAct?.mission_travel_rate || 135,
        totalHours: Math.round(rowHours * 100) / 100,
        totalHT: Math.round(rowHT * 100) / 100,
        hasLoggedEntries,
      };
    });

    rows.sort((a, b) => compareMissionCodesChrono(a.code, b.code));
    return rows;
  }, [weekActivities, extraMissionIds, missionById, weekDays, cellMap]);

  // Column totals (per day) and grand week totals
  const columnTotals = useMemo(() => {
    const dayHours = weekDays.map((day) => {
      let sum = 0;
      for (const row of gridRows) {
        const list = cellMap.get(`${row.missionId}__${day.iso}`) || [];
        for (const a of list) sum += Number(a.hours) || 0;
      }
      return Math.round(sum * 100) / 100;
    });
    const grandHours = Math.round(gridRows.reduce((s, r) => s + r.totalHours, 0) * 100) / 100;
    const grandHT = Math.round(gridRows.reduce((s, r) => s + r.totalHT, 0) * 100) / 100;
    return { dayHours, grandHours, grandHT };
  }, [weekDays, gridRows, cellMap]);

  // Missions available to add to the weekly sheet
  const existingRowIdSet = useMemo(() => new Set(gridRows.map((r) => r.missionId)), [gridRows]);
  const addableMissions = useMemo(() => {
    const q = addSearch.trim().toLowerCase();
    const pool = q ? missions : missions.filter((m) => m.status !== 'cloture');
    const filtered = pool.filter((m) => {
      if (existingRowIdSet.has(m.id)) return false;
      if (!q) return true;
      const hay = `${m.code} ${m.title} ${m.insurance_client || ''} ${m.insured_party || ''} ${m.case_reference || ''}`.toLowerCase();
      return hay.includes(q);
    });
    // Put recent missions at the top when no search query
    if (!q && recentMissionIds.length > 0) {
      const rank = new Map(recentMissionIds.map((id, i) => [id, i]));
      filtered.sort((a, b) => {
        const ra = rank.has(a.id) ? rank.get(a.id)! : 9999;
        const rb = rank.has(b.id) ? rank.get(b.id)! : 9999;
        return ra - rb;
      });
    }
    return filtered.slice(0, 18);
  }, [missions, existingRowIdSet, addSearch, recentMissionIds]);

  const handleAddMissionRow = (missionId: string) => {
    persistExtraMissionIds([...extraMissionIds, missionId]);
    setAddSearch('');
    setShowAddPicker(false);
  };

  const handleRemoveEmptyRow = (missionId: string) => {
    persistExtraMissionIds(extraMissionIds.filter((id) => id !== missionId));
  };

  const handleCopyPreviousWeekMissions = () => {
    const prevMonday = addDays(weekMonday, -7);
    const prevStart = toLocalIsoDate(prevMonday);
    const prevEnd = toLocalIsoDate(addDays(prevMonday, 6));
    const prevIds = Array.from(
      new Set(
        activities
          .filter((a) => a.date >= prevStart && a.date <= prevEnd)
          .map((a) => a.mission_id)
          .filter((id) => missionById.has(id))
      )
    );
    if (prevIds.length === 0) {
      showBanner('info', 'Aucun dossier pointé la semaine précédente.');
      return;
    }
    const newlyAdded = prevIds.filter((id) => !existingRowIdSet.has(id));
    if (newlyAdded.length === 0) {
      showBanner('info', 'Tous les dossiers de la semaine dernière sont déjà dans cette grille.');
      return;
    }
    persistExtraMissionIds([...extraMissionIds, ...newlyAdded]);
    showBanner(
      'success',
      `${newlyAdded.length} dossier${newlyAdded.length > 1 ? 's' : ''} repris de la semaine dernière.`
    );
  };

  const handleLoadRecentDossiers = () => {
    const candidates =
      recentMissionIds.length > 0
        ? recentMissionIds.filter((id) => missionById.has(id))
        : missions.filter((m) => m.status !== 'cloture').slice(0, 5).map((m) => m.id);
    const toAdd = candidates.filter((id) => !existingRowIdSet.has(id)).slice(0, 6);
    if (toAdd.length === 0) return;
    persistExtraMissionIds([...extraMissionIds, ...toAdd]);
    showBanner('success', `${toAdd.length} dossiers actifs ajoutés à votre feuille de semaine.`);
  };

  // Cell editor state (centered crisp dialog so it never clips on right/bottom edges)
  const [activeCell, setActiveCell] = useState<{
    missionId: string;
    dateIso: string;
  } | null>(null);
  const [newHours, setNewHours] = useState('1');
  const [newCategory, setNewCategory] = useState<ActivityCategory>('etude_documents');
  const [newNotes, setNewNotes] = useState('');
  const [savingCell, setSavingCell] = useState(false);
  const [cellError, setCellError] = useState<string | null>(null);
  const [cellSuccess, setCellSuccess] = useState<string | null>(null);

  // Inline edit state for an existing entry inside the cell editor
  const [editingEntryId, setEditingEntryId] = useState<string | null>(null);
  const [editEntryHours, setEditEntryHours] = useState('');
  const [editEntryCategory, setEditEntryCategory] = useState<ActivityCategory>('etude_documents');
  const [editEntryNotes, setEditEntryNotes] = useState('');
  const [busyEntryId, setBusyEntryId] = useState<string | null>(null);

  const hoursInputRef = useRef<HTMLInputElement>(null);

  const openCellEditor = (missionId: string, dateIso: string) => {
    setActiveCell({ missionId, dateIso });
    setNewHours('1');
    setNewCategory('etude_documents');
    setNewNotes('');
    setCellError(null);
    setCellSuccess(null);
    setEditingEntryId(null);
    setTimeout(() => {
      hoursInputRef.current?.focus();
      hoursInputRef.current?.select();
    }, 40);
  };

  useEffect(() => {
    if (!activeCell) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setActiveCell(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeCell]);

  const activeCellRow = useMemo(() => {
    if (!activeCell) return null;
    return gridRows.find((r) => r.missionId === activeCell.missionId) || null;
  }, [activeCell, gridRows]);

  const activeCellEntries = useMemo(() => {
    if (!activeCell) return [];
    return cellMap.get(`${activeCell.missionId}__${activeCell.dateIso}`) || [];
  }, [activeCell, cellMap]);

  const activeCellPreviewHT = useMemo(() => {
    if (!activeCellRow) return 0;
    const h = parseFloat(newHours.replace(',', '.')) || 0;
    const rate = newCategory === 'deplacement' ? activeCellRow.travelRate : activeCellRow.hourlyRate;
    return Math.round(h * rate * 100) / 100;
  }, [activeCellRow, newHours, newCategory]);

  const saveNewCellEntry = async (keepOpen = false) => {
    if (!activeCell || !activeCellRow) return;
    setCellError(null);
    setCellSuccess(null);
    const parsed = parseFloat(newHours.replace(',', '.'));
    if (!Number.isFinite(parsed) || parsed <= 0) {
      setCellError('Indiquez une durée supérieure à 0 (ex : 0,5 ou 1,5).');
      return;
    }
    setSavingCell(true);
    try {
      const rate =
        newCategory === 'deplacement' ? activeCellRow.travelRate : activeCellRow.hourlyRate;
      await api.addActivity({
        mission_id: activeCell.missionId,
        date: activeCell.dateIso,
        category: newCategory,
        label:
          ACTIVITY_CATEGORY_LABELS[newCategory] ||
          'Étude de documents, gestion du dossier',
        hours: parsed,
        hourly_rate: rate,
        notes: newNotes.trim() || undefined,
        billable: true,
      });
      window.dispatchEvent(new CustomEvent('vp-mission-data-updated'));
      void flushPendingSyncToFirestore();
      await onActivitiesMutated();
      const msg = `${formatHoursFr(parsed)} h enregistrées sur ${activeCellRow.code} (${formatDayFullFr(activeCell.dateIso)}).`;
      showBanner('success', msg);
      if (keepOpen) {
        setNewHours('1');
        setNewNotes('');
        setCellSuccess(`${formatHoursFr(parsed)} h ajoutées — vous pouvez saisir une autre prestation.`);
        setTimeout(() => {
          hoursInputRef.current?.focus();
          hoursInputRef.current?.select();
        }, 40);
      } else {
        setActiveCell(null);
      }
    } catch (err: any) {
      setCellError(err?.message || "Erreur lors de l'enregistrement.");
    } finally {
      setSavingCell(false);
    }
  };

  const handleSaveNewCellEntry = (e: React.FormEvent) => {
    e.preventDefault();
    void saveNewCellEntry(false);
  };

  const startEditExistingEntry = (act: WeeklyEnrichedActivity) => {
    setEditingEntryId(act.id);
    setEditEntryHours(String(act.hours).replace('.', ','));
    setEditEntryCategory(act.category);
    setEditEntryNotes(act.notes || '');
    setCellError(null);
  };

  const handleSaveExistingEntry = async (act: WeeklyEnrichedActivity) => {
    if (!activeCellRow) return;
    const parsed = parseFloat(editEntryHours.replace(',', '.'));
    if (!Number.isFinite(parsed) || parsed <= 0) {
      setCellError('La durée doit être supérieure à 0.');
      return;
    }
    setBusyEntryId(act.id);
    setCellError(null);
    try {
      const rate =
        editEntryCategory === 'deplacement' ? activeCellRow.travelRate : activeCellRow.hourlyRate;
      await api.updateActivity(act.id, {
        hours: parsed,
        category: editEntryCategory,
        label:
          ACTIVITY_CATEGORY_LABELS[editEntryCategory] ||
          act.label ||
          'Étude de documents, gestion du dossier',
        hourly_rate: rate,
        notes: editEntryNotes.trim(),
      });
      window.dispatchEvent(new CustomEvent('vp-mission-data-updated'));
      void flushPendingSyncToFirestore();
      await onActivitiesMutated();
      setEditingEntryId(null);
      showBanner('success', `Pointage mis à jour (${formatHoursFr(parsed)} h sur ${activeCellRow.code}).`);
    } catch (err: any) {
      setCellError(err?.message || 'Impossible de modifier ce pointage.');
    } finally {
      setBusyEntryId(null);
    }
  };

  const handleDeleteExistingEntry = async (act: WeeklyEnrichedActivity) => {
    if (act.status === 'facture' || act.status === 'reserve' || (act.status as string) === 'brouillon_facture') return;
    setBusyEntryId(act.id);
    setCellError(null);
    try {
      await api.deleteActivity(act.id);
      window.dispatchEvent(new CustomEvent('vp-mission-data-updated'));
      void flushPendingSyncToFirestore();
      await onActivitiesMutated();
      showBanner('info', `Pointage supprimé (${formatHoursFr(act.hours)} h).`);
    } catch (err: any) {
      setCellError(err?.message || 'Erreur lors de la suppression.');
    } finally {
      setBusyEntryId(null);
    }
  };

  const weekLabel = `Semaine du ${weekDays[0].dayNum} ${weekDays[0].monthShort} au ${weekDays[6].dayNum} ${weekDays[6].monthShort} ${weekDays[6].date.getFullYear()}`;

  return (
    <div className="space-y-3">
      {/* Week Controls Bar */}
      <div className="bg-white rounded-2xl border border-slate-200 p-3.5 shadow-2xs flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center rounded-xl border border-slate-200 bg-slate-50 p-0.5">
            <button
              type="button"
              onClick={() => setWeekMonday((d) => addDays(d, -7))}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold text-slate-700 hover:bg-white hover:text-[#0f3854] transition-colors cursor-pointer"
              title="Semaine précédente"
            >
              <ChevronLeft className="w-4 h-4" />
              <span className="hidden sm:inline">Préc.</span>
            </button>
            <div className="px-3 py-1.5 text-xs font-bold text-slate-900 flex items-center gap-1.5 whitespace-nowrap">
              <Calendar className="w-3.5 h-3.5 text-[#0f3854]" />
              <span>{weekLabel}</span>
            </div>
            <button
              type="button"
              onClick={() => setWeekMonday((d) => addDays(d, 7))}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold text-slate-700 hover:bg-white hover:text-[#0f3854] transition-colors cursor-pointer"
              title="Semaine suivante"
            >
              <span className="hidden sm:inline">Suiv.</span>
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>

          {!isCurrentWeek && (
            <button
              type="button"
              onClick={() => setWeekMonday(getMondayOfWeek(new Date()))}
              className="px-3 py-1.5 rounded-xl border border-sky-200 bg-sky-50 hover:bg-sky-100 text-[#0f3854] text-xs font-bold transition-colors cursor-pointer whitespace-nowrap"
            >
              Cette semaine
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleCopyPreviousWeekMissions}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
            title="Ajoute dans cette grille tous les dossiers sur lesquels vous avez travaillé la semaine dernière"
          >
            <Copy className="w-3.5 h-3.5 text-slate-500" />
            <span>Reprendre semaine dernière</span>
          </button>

          {/* Add dossier to week dropdown */}
          <div className="relative" ref={addPickerRef}>
            <button
              type="button"
              onClick={() => setShowAddPicker((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-[#0f3854] hover:bg-[#16496d] text-white text-xs font-bold shadow-2xs transition-colors cursor-pointer whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Ajouter un dossier</span>
            </button>

            {showAddPicker && (
              <div className="absolute right-0 top-full mt-1.5 z-30 w-80 sm:w-96 bg-white rounded-2xl border border-slate-200 shadow-xl overflow-hidden">
                <div className="p-2.5 border-b border-slate-100">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      autoFocus
                      value={addSearch}
                      onChange={(e) => setAddSearch(e.target.value)}
                      placeholder="Tapez un n° de dossier, client ou assuré…"
                      className="w-full pl-8 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:bg-white focus:border-[#0f3854]"
                    />
                  </div>
                </div>
                <div className="max-h-64 overflow-y-auto divide-y divide-slate-100">
                  {addableMissions.length === 0 ? (
                    <div className="p-4 text-center text-xs text-slate-400">
                      Aucun autre dossier trouvé.
                    </div>
                  ) : (
                    addableMissions.map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => handleAddMissionRow(m.id)}
                        className="w-full text-left px-3 py-2.5 hover:bg-sky-50/70 transition-colors flex items-center justify-between gap-2 cursor-pointer"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="font-mono text-xs font-bold text-[#0f3854]">
                              {m.code}
                            </span>
                            <span className="text-xs font-semibold text-slate-800 truncate">
                              {m.title}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-500 truncate">
                            {m.insurance_client}
                            {m.insured_party ? ` · ${m.insured_party}` : ''}
                          </div>
                        </div>
                        <Plus className="w-4 h-4 text-[#0f3854] shrink-0" />
                      </button>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Inline Feedback Banner */}
      {banner && (
        <div
          className={`px-3.5 py-2.5 rounded-xl border text-xs font-semibold flex items-center justify-between gap-2 ${
            banner.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : banner.type === 'error'
              ? 'bg-rose-50 border-rose-200 text-rose-900'
              : 'bg-sky-50 border-sky-200 text-[#0f3854]'
          }`}
        >
          <span className="flex items-center gap-1.5">
            {banner.type === 'success' && <Check className="w-4 h-4 text-emerald-600 shrink-0" />}
            <span>{banner.text}</span>
          </span>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="text-current opacity-60 hover:opacity-100 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Main Harvest-style Weekly Grid */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden">
        {loading ? (
          <div className="p-8 space-y-3">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-12 rounded-xl bg-slate-100 animate-pulse" />
            ))}
          </div>
        ) : gridRows.length === 0 ? (
          <div className="p-10 text-center space-y-3">
            <Clock className="w-9 h-9 text-slate-300 mx-auto" />
            <div>
              <p className="text-sm font-bold text-slate-800">
                Aucune heure saisie sur cette semaine
              </p>
              <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto">
                Ajoutez vos dossiers de la semaine ci-dessous, puis cliquez directement dans la case du jour pour saisir vos heures en 1 seconde.
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              <button
                type="button"
                onClick={handleLoadRecentDossiers}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#0f3854] hover:bg-[#16496d] text-white text-xs font-bold shadow-2xs transition-colors cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>Afficher mes dossiers récents</span>
              </button>
              <button
                type="button"
                onClick={handleCopyPreviousWeekMissions}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold transition-colors cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5" />
                <span>Reprendre la semaine dernière</span>
              </button>
              <button
                type="button"
                onClick={() => setShowAddPicker(true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-sky-200 bg-sky-50 hover:bg-sky-100 text-[#0f3854] text-xs font-bold transition-colors cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Choisir un dossier</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-xs min-w-[780px]">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-500">
                  <th className="sticky left-0 z-10 bg-slate-50 py-3 px-4 text-left font-bold uppercase text-[11px] w-64 border-r border-slate-200/80">
                    Dossier
                  </th>
                  {weekDays.map((day) => (
                    <th
                      key={day.iso}
                      className={`py-2.5 px-2 text-center font-bold w-[84px] ${
                        day.isToday
                          ? 'bg-sky-50/90 text-[#0f3854] border-b-2 border-b-[#0f3854]'
                          : day.isWeekend
                          ? 'bg-slate-100/60 text-slate-400'
                          : 'text-slate-600'
                      }`}
                    >
                      <div className="text-[11px] uppercase tracking-wide">{day.dayName}</div>
                      <div className="font-mono text-xs font-extrabold tabular-nums mt-0.5">
                        {day.dayNum} {day.monthShort}
                      </div>
                    </th>
                  ))}
                  <th className="py-3 px-4 text-right font-bold uppercase text-[11px] whitespace-nowrap border-l border-slate-200/80">
                    Total sem.
                  </th>
                </tr>
              </thead>

              <tbody className="divide-y divide-slate-100">
                {gridRows.map((row) => (
                  <tr key={row.missionId} className="group hover:bg-slate-50/50 transition-colors">
                    {/* Sticky Dossier Column */}
                    <td className="sticky left-0 z-10 bg-white group-hover:bg-slate-50/90 py-2.5 px-4 border-r border-slate-200/80 transition-colors">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <button
                            type="button"
                            onClick={() => onNavigateToMission(row.code)}
                            className="font-mono font-extrabold text-[#0f3854] hover:underline cursor-pointer text-left block"
                            title="Ouvrir la fiche de ce dossier"
                          >
                            {row.code}
                          </button>
                          <div
                            className="text-slate-800 font-medium truncate max-w-[205px]"
                            title={row.title}
                          >
                            {row.title}
                          </div>
                          <div className="text-[11px] text-slate-400 truncate max-w-[205px]">
                            {row.client}
                          </div>
                        </div>
                        {!row.hasLoggedEntries && (
                          <button
                            type="button"
                            onClick={() => handleRemoveEmptyRow(row.missionId)}
                            title="Retirer cette ligne vide de la semaine"
                            className="p-1 text-slate-300 hover:text-slate-600 rounded cursor-pointer shrink-0"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </td>

                    {/* 7 Day Cells */}
                    {weekDays.map((day) => {
                      const entries = cellMap.get(`${row.missionId}__${day.iso}`) || [];
                      const sumHours =
                        Math.round(
                          entries.reduce((s, a) => s + (Number(a.hours) || 0), 0) * 100
                        ) / 100;
                      const allBilled =
                        entries.length > 0 && entries.every((a) => a.status === 'facture');
                      const allLocked =
                        entries.length > 0 &&
                        entries.every(
                          (a) => a.status === 'facture' || a.status === 'reserve' || (a.status as string) === 'brouillon_facture'
                        );
                      const singleCategory =
                        entries.length === 1
                          ? SHORT_CATEGORY_MAP[entries[0].category] || ''
                          : entries.length > 1
                          ? `${entries.length} lignes`
                          : '';

                      return (
                        <td
                          key={day.iso}
                          className={`p-1.5 text-center align-middle ${
                            day.isToday
                              ? 'bg-sky-50/35'
                              : day.isWeekend
                              ? 'bg-slate-50/50'
                              : ''
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => openCellEditor(row.missionId, day.iso)}
                            title={
                              sumHours > 0
                                ? `${formatHoursFr(sumHours)} h sur ${row.code} le ${formatDayFullFr(day.iso)} — Cliquer pour modifier ou ajouter`
                                : `Cliquer pour pointer sur ${row.code} le ${formatDayFullFr(day.iso)}`
                            }
                            className={`w-full min-h-[44px] rounded-xl border transition-all flex flex-col items-center justify-center px-1 py-1 cursor-pointer ${
                              sumHours > 0
                                ? allBilled
                                  ? 'bg-emerald-50/70 border-emerald-200 text-emerald-900 hover:border-emerald-400'
                                  : allLocked
                                  ? 'bg-amber-50/70 border-amber-200 text-amber-900 hover:border-amber-400'
                                  : 'bg-[#0f3854]/8 border-[#0f3854]/25 text-[#0f3854] hover:bg-[#0f3854]/14 hover:border-[#0f3854]'
                                : 'bg-white border-dashed border-slate-200 text-slate-300 hover:border-[#0f3854]/50 hover:text-[#0f3854] hover:bg-sky-50/50'
                            }`}
                          >
                            {sumHours > 0 ? (
                              <>
                                <span className="font-mono font-extrabold text-[13px] tabular-nums leading-tight flex items-center gap-0.5">
                                  {allLocked && (
                                    <Lock className={`w-2.5 h-2.5 ${allBilled ? 'text-emerald-700' : 'text-amber-700'}`} />
                                  )}
                                  {formatHoursFr(sumHours)} h
                                </span>
                                <span className="text-[10px] font-medium opacity-75 truncate max-w-[70px] leading-tight mt-0.5">
                                  {singleCategory}
                                </span>
                              </>
                            ) : (
                              <span className="text-xs font-bold opacity-0 group-hover:opacity-100 hover:opacity-100 transition-opacity">
                                +
                              </span>
                            )}
                          </button>
                        </td>
                      );
                    })}

                    {/* Row Total */}
                    <td className="py-2.5 px-4 text-right whitespace-nowrap border-l border-slate-200/80">
                      <div className="font-mono font-extrabold text-slate-900 tabular-nums">
                        {formatHoursFr(row.totalHours)} h
                      </div>
                      <div className="font-mono text-[11px] font-semibold text-emerald-800 tabular-nums">
                        {formatEurFr(row.totalHT)} €
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>

              <tfoot>
                <tr className="bg-slate-100/90 border-t-2 border-slate-200 text-slate-900 font-extrabold">
                  <td className="sticky left-0 z-10 bg-slate-100 py-3 px-4 border-r border-slate-200/80">
                    Total semaine ({gridRows.length} dossier{gridRows.length > 1 ? 's' : ''})
                  </td>
                  {weekDays.map((day, idx) => (
                    <td
                      key={day.iso}
                      className={`py-3 px-2 text-center font-mono tabular-nums ${
                        day.isToday ? 'bg-sky-100/60 text-[#0f3854]' : ''
                      }`}
                    >
                      {columnTotals.dayHours[idx] > 0 ? (
                        <span>{formatHoursFr(columnTotals.dayHours[idx])} h</span>
                      ) : (
                        <span className="text-slate-400 font-normal">—</span>
                      )}
                    </td>
                  ))}
                  <td className="py-3 px-4 text-right whitespace-nowrap border-l border-slate-200/80">
                    <div className="font-mono font-extrabold text-[#0f3854] tabular-nums">
                      {formatHoursFr(columnTotals.grandHours)} h
                    </div>
                    <div className="font-mono text-[11px] font-bold text-emerald-800 tabular-nums">
                      {formatEurFr(columnTotals.grandHT)} € HT
                    </div>
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </div>

      {/* Tip line */}
      {gridRows.length > 0 && (
        <p className="text-[11px] text-slate-400 px-1">
          Astuce : cliquez dans n’importe quelle case jour × dossier pour saisir ou ajuster vos heures. Les heures déjà facturées sont verrouillées automatiquement.
        </p>
      )}

      {/* Cell Quick-Edit Modal Dialog (zero clipping on all viewports) */}
      {activeCell && activeCellRow && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 backdrop-blur-xs p-4"
          onClick={() => setActiveCell(null)}
        >
          <div
            className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-md overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Dialog Header */}
            <div className="px-5 py-4 bg-[#0f3854] text-white flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="font-mono font-extrabold text-xs bg-white/15 px-2 py-0.5 rounded">
                    {activeCellRow.code}
                  </span>
                  <span className="text-xs text-sky-100 capitalize truncate">
                    {formatDayFullFr(activeCell.dateIso)}
                  </span>
                </div>
                <p className="text-xs text-white/90 font-medium truncate mt-1">
                  {activeCellRow.title}
                </p>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    const code = activeCellRow.code;
                    setActiveCell(null);
                    onNavigateToMission(code);
                  }}
                  title="Ouvrir la fiche complète du dossier"
                  className="p-1.5 rounded-lg text-sky-100 hover:bg-white/15 cursor-pointer"
                >
                  <FolderOpen className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setActiveCell(null)}
                  className="p-1.5 rounded-lg text-sky-100 hover:bg-white/15 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="p-5 space-y-4 max-h-[80vh] overflow-y-auto">
              {cellError && (
                <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800 font-medium">
                  {cellError}
                </div>
              )}
              {cellSuccess && (
                <div className="p-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-800 font-semibold flex items-center gap-1.5">
                  <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                  <span>{cellSuccess}</span>
                </div>
              )}

              {/* Existing entries on this cell */}
              {activeCellEntries.length > 0 && (
                <div className="space-y-2">
                  <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                    Déjà pointé ce jour ({activeCellEntries.length})
                  </div>
                  <div className="space-y-2">
                    {activeCellEntries.map((act) => {
                      const isBilled = act.status === 'facture';
                      const isReserved = act.status === 'reserve' || act.status === 'brouillon_facture';
                      const isEditing = editingEntryId === act.id;

                      if (isEditing) {
                        return (
                          <div
                            key={act.id}
                            className="p-3 rounded-xl border border-[#0f3854]/40 bg-sky-50/40 space-y-2.5"
                          >
                            <div className="grid grid-cols-2 gap-2">
                              <div>
                                <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">
                                  Durée (h)
                                </label>
                                <input
                                  type="text"
                                  value={editEntryHours}
                                  onChange={(e) => setEditEntryHours(e.target.value)}
                                  className="w-full px-2.5 py-1.5 text-xs font-mono font-bold bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-[#0f3854]"
                                />
                              </div>
                              <div>
                                <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">
                                  Nature
                                </label>
                                <select
                                  value={editEntryCategory}
                                  onChange={(e) =>
                                    setEditEntryCategory(e.target.value as ActivityCategory)
                                  }
                                  className="w-full px-2 py-1.5 text-xs font-semibold bg-white border border-slate-300 rounded-lg"
                                >
                                  {CATEGORY_OPTIONS.map((c) => (
                                    <option key={c.value} value={c.value}>
                                      {c.short}
                                    </option>
                                  ))}
                                </select>
                              </div>
                            </div>
                            <input
                              type="text"
                              value={editEntryNotes}
                              onChange={(e) => setEditEntryNotes(e.target.value)}
                              placeholder="Mémo (facultatif)"
                              className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
                            />
                            <div className="flex items-center justify-end gap-2">
                              <button
                                type="button"
                                onClick={() => setEditingEntryId(null)}
                                className="px-2.5 py-1 text-xs font-semibold text-slate-600 hover:text-slate-900 cursor-pointer"
                              >
                                Annuler
                              </button>
                              <button
                                type="button"
                                disabled={busyEntryId === act.id}
                                onClick={() => handleSaveExistingEntry(act)}
                                className="px-3 py-1 rounded-lg bg-[#0f3854] hover:bg-[#16496d] text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                              >
                                {busyEntryId === act.id ? 'Enregistrement…' : 'Enregistrer'}
                              </button>
                            </div>
                          </div>
                        );
                      }

                      return (
                        <div
                          key={act.id}
                          className="p-2.5 rounded-xl border border-slate-200 bg-slate-50/70 flex items-center justify-between gap-2"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="font-mono font-extrabold text-xs text-slate-900 tabular-nums">
                                {formatHoursFr(act.hours)} h
                              </span>
                              <span className="text-xs font-semibold text-[#0f3854]">
                                {SHORT_CATEGORY_MAP[act.category] || act.category}
                              </span>
                              <span className="font-mono text-[11px] font-semibold text-emerald-800 tabular-nums">
                                {formatEurFr(act.total_ht)} €
                              </span>
                            </div>
                            {act.notes && (
                              <p className="text-[11px] text-slate-500 truncate mt-0.5">
                                {act.notes}
                              </p>
                            )}
                          </div>

                          {isBilled ? (
                            <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-md shrink-0">
                              <Lock className="w-3 h-3" />
                              Facturé
                            </span>
                          ) : isReserved ? (
                            <button
                              type="button"
                              onClick={() => onNavigateToMission(act.mission_code)}
                              title={`Rattaché au brouillon de facture ${act.invoice_number || ''}. Ouvrez le dossier pour supprimer ce brouillon et modifier ou supprimer ce pointage.`}
                              className="inline-flex items-center gap-1 text-[10px] font-bold text-amber-800 bg-amber-50 hover:bg-amber-100 border border-amber-200 px-2 py-0.5 rounded-md shrink-0 cursor-pointer"
                            >
                              <Lock className="w-3 h-3" />
                              {act.invoice_number ? `Brouillon ${act.invoice_number}` : 'Facture brouillon'}
                            </button>
                          ) : (
                            <div className="flex items-center gap-1 shrink-0">
                              <button
                                type="button"
                                onClick={() => startEditExistingEntry(act)}
                                title="Modifier ce pointage"
                                className="p-1.5 rounded-lg text-slate-500 hover:text-[#0f3854] hover:bg-white cursor-pointer"
                              >
                                <Pencil className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                disabled={busyEntryId === act.id}
                                onClick={() => handleDeleteExistingEntry(act)}
                                title="Supprimer ce pointage"
                                className="p-1.5 rounded-lg text-slate-500 hover:text-rose-600 hover:bg-rose-50 cursor-pointer disabled:opacity-40"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Quick-Add Form */}
              <form onSubmit={handleSaveNewCellEntry} className="space-y-3 pt-1">
                <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                  {activeCellEntries.length > 0 ? 'Ajouter un autre temps ce jour' : 'Saisir les heures'}
                </div>

                {/* Quick duration buttons */}
                <div className="grid grid-cols-4 gap-1.5">
                  {QUICK_HOURS_PRESETS.map((p) => (
                    <button
                      key={p.val}
                      type="button"
                      onClick={() => setNewHours(p.val)}
                      className={`py-1.5 rounded-xl text-[11px] font-bold font-mono tabular-nums border transition-colors cursor-pointer ${
                        newHours.replace(',', '.') === p.val
                          ? 'bg-[#0f3854] text-white border-[#0f3854]'
                          : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>

                <div className="grid grid-cols-5 gap-2">
                  <div className="col-span-2">
                    <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                      Durée (heures)
                    </label>
                    <input
                      ref={hoursInputRef}
                      type="text"
                      value={newHours}
                      onChange={(e) => setNewHours(e.target.value)}
                      placeholder="ex: 1,5"
                      className="w-full px-3 py-2 text-sm font-mono font-extrabold text-slate-900 bg-white border border-slate-300 rounded-xl focus:outline-none focus:border-[#0f3854]"
                    />
                  </div>
                  <div className="col-span-3">
                    <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                      Nature de la prestation
                    </label>
                    <select
                      value={newCategory}
                      onChange={(e) => setNewCategory(e.target.value as ActivityCategory)}
                      className="w-full px-2.5 py-2 text-xs font-semibold text-slate-800 bg-white border border-slate-300 rounded-xl focus:outline-none focus:border-[#0f3854]"
                    >
                      {CATEGORY_OPTIONS.map((c) => (
                        <option key={c.value} value={c.value}>
                          {c.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                    Mémo (facultatif)
                  </label>
                  <input
                    type="text"
                    value={newNotes}
                    onChange={(e) => setNewNotes(e.target.value)}
                    placeholder="Ex : Analyse pièces adverses, appel assuré…"
                    className="w-full px-3 py-2 text-xs text-slate-800 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:bg-white focus:border-[#0f3854]"
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
                  <div className="text-xs text-slate-500">
                    Montant :{' '}
                    <strong className="font-mono text-emerald-800 tabular-nums">
                      {formatEurFr(activeCellPreviewHT)} € HT
                    </strong>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={savingCell}
                      onClick={() => void saveNewCellEntry(true)}
                      title="Enregistre et garde la fenêtre ouverte pour ajouter une autre prestation ce jour"
                      className="inline-flex items-center gap-1 px-3 py-2 rounded-xl border border-sky-200 bg-sky-50 hover:bg-sky-100 text-[#0f3854] text-xs font-bold transition-colors cursor-pointer disabled:opacity-50"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>& autre</span>
                    </button>
                    <button
                      type="submit"
                      disabled={savingCell}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#0f3854] hover:bg-[#16496d] text-white text-xs font-bold shadow-xs transition-colors cursor-pointer disabled:opacity-50"
                    >
                      <Check className="w-4 h-4" />
                      <span>{savingCell ? 'Enregistrement…' : 'Enregistrer'}</span>
                    </button>
                  </div>
                </div>
              </form>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
