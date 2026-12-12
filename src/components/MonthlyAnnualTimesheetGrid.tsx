import React, { useState, useMemo, useEffect, useRef } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Plus,
  X,
  Check,
  Trash2,
  Pencil,
  Lock,
  Search,
  Calendar,
  CalendarDays,
  FolderOpen,
  Clock,
  Grid3X3,
} from 'lucide-react';
import {
  ActivityCategory,
  ACTIVITY_CATEGORY_LABELS,
  Mission,
} from '@shared/types.js';
import { compareMissionCodesChrono } from '@shared/missionOrder.js';
import { QUICK_HOURS_PRESETS } from '@shared/hoursPresets.js';
import { api } from '../api.js';
import { flushPendingSyncToFirestore } from '../utils/firestoreSync.js';
import type { WeeklyEnrichedActivity } from './WeeklyTimesheetGrid.js';

interface MonthlyAnnualTimesheetGridProps {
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

// Préfixes compacts façon feuille Excel Pointage_2026.xlsx (ex: Rédac4, Exp5, Trajet4, Réu1)
const EXCEL_CELL_PREFIX: Record<string, string> = {
  etude_documents: '',
  expertise: 'Exp',
  redaction: 'Rédac',
  visio: 'Visio',
  reunion_assureurs: 'Réu',
  reunion_assure: 'Réu',
  deplacement: 'Trajet',
  analyse: 'Ana',
  reunion: 'Réu',
  echanges_tel: 'Éch',
};

const MONTH_NAMES_FULL = [
  'Janvier',
  'Février',
  'Mars',
  'Avril',
  'Mai',
  'Juin',
  'Juillet',
  'Août',
  'Septembre',
  'Octobre',
  'Novembre',
  'Décembre',
];

const MONTH_NAMES_SHORT = [
  'Janv.',
  'Févr.',
  'Mars',
  'Avr.',
  'Mai',
  'Juin',
  'Juil.',
  'Août',
  'Sept.',
  'Oct.',
  'Nov.',
  'Déc.',
];

// JS getDay(): 0 = Dim, 1 = Lun, 2 = Mar, 3 = Mer, 4 = Jeu, 5 = Ven, 6 = Sam
const WEEKDAY_INITIALS_FR = ['D', 'L', 'Ma', 'Me', 'J', 'V', 'S'];

function toLocalIsoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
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
    year: 'numeric',
  }).format(date);
}

function getDaysInMonth(year: number, monthIndex: number): number {
  return new Date(year, monthIndex + 1, 0).getDate();
}

function normalizeCategory(raw?: string | null): ActivityCategory {
  if (!raw) return 'etude_documents';
  if (raw === 'analyse' || raw === 'echanges_tel') return 'etude_documents';
  if (raw === 'visio') return 'reunion_assureurs';
  if (raw === 'reunion') return 'expertise';
  return raw as ActivityCategory;
}

export const MonthlyAnnualTimesheetGrid: React.FC<MonthlyAnnualTimesheetGridProps> = ({
  missions,
  activities,
  loading,
  recentMissionIds = [],
  onNavigateToMission,
  onActivitiesMutated,
}) => {
  const now = useMemo(() => new Date(), []);
  const todayIso = useMemo(() => toLocalIsoDate(now), [now]);

  // Sub-view: 'month' (Excel days 1..31 with month slider) or 'year' (12 months Jan..Dec)
  const [subMode, setSubMode] = useState<'month' | 'year'>('month');
  const [selectedYear, setSelectedYear] = useState<number>(() => now.getFullYear());
  const [selectedMonth, setSelectedMonth] = useState<number>(() => now.getMonth()); // 0..11

  // Scope of dossiers in month view:
  // 'year' keeps all dossiers active in the selected year visible as you slide across months
  // 'month' restricts rows to dossiers that have pointages in the currently selected month (+ pinned)
  const [dossierScope, setDossierScope] = useState<'year' | 'month'>('year');
  const [searchQuery, setSearchQuery] = useState('');
  const [highlightedMissionCode, setHighlightedMissionCode] = useState<string | null>(null);

  // Manually pinned dossiers for the session
  const [pinnedMissionIds, setPinnedMissionIds] = useState<string[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerQuery, setPickerQuery] = useState('');
  const [includeClosedInPicker, setIncludeClosedInPicker] = useState(false);
  const pickerRef = useRef<HTMLDivElement | null>(null);
  const tableScrollRef = useRef<HTMLDivElement | null>(null);

  // Cell Quick-Edit Modal
  const [activeCell, setActiveCell] = useState<{
    missionId: string;
    missionCode: string;
    dateIso: string;
  } | null>(null);
  const [editingActivityId, setEditingActivityId] = useState<string | null>(null);
  const [cellHours, setCellHours] = useState('1');
  const [cellCategory, setCellCategory] = useState<ActivityCategory>('etude_documents');
  const [cellNotes, setCellNotes] = useState('');
  const [cellSaving, setCellSaving] = useState(false);
  const [cellError, setCellError] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const hoursInputRef = useRef<HTMLInputElement | null>(null);

  // Close picker on outside click
  useEffect(() => {
    if (!pickerOpen) return;
    const onDown = (e: MouseEvent) => {
      if (pickerRef.current && !pickerRef.current.contains(e.target as Node)) {
        setPickerOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [pickerOpen]);

  // Available years computed from activities + current year
  const availableYears = useMemo(() => {
    const years = new Set<number>([now.getFullYear(), 2026, 2025]);
    for (const a of activities) {
      if (a.date && /^\d{4}-/.test(a.date)) {
        const y = parseInt(a.date.slice(0, 4), 10);
        if (y >= 2020 && y <= 2035) years.add(y);
      }
    }
    return Array.from(years).sort((a, b) => a - b);
  }, [activities, now]);

  // Mission lookup maps
  const missionById = useMemo(() => {
    const m = new Map<string, Mission>();
    missions.forEach((mi) => m.set(mi.id, mi));
    return m;
  }, [missions]);

  const missionByCode = useMemo(() => {
    const m = new Map<string, Mission>();
    missions.forEach((mi) => m.set(mi.code.toLowerCase(), mi));
    return m;
  }, [missions]);

  // Days array for selected year & month
  const monthDays = useMemo(() => {
    const count = getDaysInMonth(selectedYear, selectedMonth);
    const monthStr = String(selectedMonth + 1).padStart(2, '0');
    return Array.from({ length: count }, (_, idx) => {
      const dayNum = idx + 1;
      const dateObj = new Date(selectedYear, selectedMonth, dayNum);
      const dow = dateObj.getDay(); // 0 Sun, 1 Mon ... 6 Sat
      const iso = `${selectedYear}-${monthStr}-${String(dayNum).padStart(2, '0')}`;
      return {
        dayNum,
        iso,
        dow,
        weekdayInitial: WEEKDAY_INITIALS_FR[dow],
        isWeekend: dow === 0 || dow === 6,
        isMonday: dow === 1 && dayNum > 1,
        isToday: iso === todayIso,
      };
    });
  }, [selectedYear, selectedMonth, todayIso]);

  // Filter all activities for the selected year
  const yearPrefix = `${selectedYear}-`;
  const monthPrefix = `${selectedYear}-${String(selectedMonth + 1).padStart(2, '0')}-`;

  // Index structures for selectedYear:
  // 1) cellMap: `${missionCode.toLowerCase()}|${dateIso}` -> WeeklyEnrichedActivity[]
  // 2) monthTotalsByMission: missionCodeLower -> number[12] (hours per month)
  // 3) monthHTByMission: missionCodeLower -> number[12] (HT per month)
  // 4) overallMonthTotals: number[12] (total hours per month across ALL dossiers)
  // 5) overallMonthHT: number[12]
  const yearIndex = useMemo(() => {
    const cellMap = new Map<string, WeeklyEnrichedActivity[]>();
    const monthHoursByMission = new Map<string, number[]>();
    const monthHTByMission = new Map<string, number[]>();
    const missionYearHours = new Map<string, number>();
    const missionYearHT = new Map<string, number>();
    const overallMonthHours = new Array<number>(12).fill(0);
    const overallMonthHT = new Array<number>(12).fill(0);
    const missionsWithYearActivity = new Set<string>();
    const missionsWithCurrentMonthActivity = new Set<string>();

    for (const act of activities) {
      if (!act.date || !act.date.startsWith(yearPrefix)) continue;
      // Ignore synthetic "Reste 2025" sentinel if viewing 2025? Keep real dates valid; 2025-12-31 stays in Dec 2025
      const monthIdx = parseInt(act.date.slice(5, 7), 10) - 1;
      if (monthIdx < 0 || monthIdx > 11) continue;

      const resolvedMission =
        missionById.get(act.mission_id) ||
        missionByCode.get((act.mission_code || '').toLowerCase());
      const codeKey = (resolvedMission?.code || act.mission_code || act.mission_id || '').toLowerCase();
      if (!codeKey) continue;

      const hrs = Number(act.hours || 0);
      const ht = Number(act.total_ht || 0);

      missionsWithYearActivity.add(codeKey);
      if (act.date.startsWith(monthPrefix)) {
        missionsWithCurrentMonthActivity.add(codeKey);
      }

      const cellKey = `${codeKey}|${act.date.slice(0, 10)}`;
      const existing = cellMap.get(cellKey);
      if (existing) existing.push(act);
      else cellMap.set(cellKey, [act]);

      let mHrs = monthHoursByMission.get(codeKey);
      if (!mHrs) {
        mHrs = new Array<number>(12).fill(0);
        monthHoursByMission.set(codeKey, mHrs);
      }
      mHrs[monthIdx] = Math.round((mHrs[monthIdx] + hrs) * 100) / 100;

      let mHT = monthHTByMission.get(codeKey);
      if (!mHT) {
        mHT = new Array<number>(12).fill(0);
        monthHTByMission.set(codeKey, mHT);
      }
      mHT[monthIdx] = Math.round((mHT[monthIdx] + ht) * 100) / 100;

      missionYearHours.set(codeKey, Math.round(((missionYearHours.get(codeKey) || 0) + hrs) * 100) / 100);
      missionYearHT.set(codeKey, Math.round(((missionYearHT.get(codeKey) || 0) + ht) * 100) / 100);

      overallMonthHours[monthIdx] = Math.round((overallMonthHours[monthIdx] + hrs) * 100) / 100;
      overallMonthHT[monthIdx] = Math.round((overallMonthHT[monthIdx] + ht) * 100) / 100;
    }

    const totalYearHours = Math.round(overallMonthHours.reduce((s, v) => s + v, 0) * 100) / 100;
    const totalYearHT = Math.round(overallMonthHT.reduce((s, v) => s + v, 0) * 100) / 100;

    return {
      cellMap,
      monthHoursByMission,
      monthHTByMission,
      missionYearHours,
      missionYearHT,
      overallMonthHours,
      overallMonthHT,
      totalYearHours,
      totalYearHT,
      missionsWithYearActivity,
      missionsWithCurrentMonthActivity,
    };
  }, [activities, yearPrefix, monthPrefix, missionById, missionByCode]);

  // Build visible dossier rows sorted oldest -> newest via compareMissionCodesChrono
  const displayedMissions = useMemo(() => {
    const map = new Map<string, Mission>();

    // Determine which mission codeKeys qualify based on subMode and dossierScope
    const qualifyingCodes = new Set<string>();
    if (subMode === 'year' || dossierScope === 'year') {
      yearIndex.missionsWithYearActivity.forEach((k) => qualifyingCodes.add(k));
    } else {
      yearIndex.missionsWithCurrentMonthActivity.forEach((k) => qualifyingCodes.add(k));
    }

    // Add manually pinned missions
    for (const pid of pinnedMissionIds) {
      const m = missionById.get(pid);
      if (m) qualifyingCodes.add(m.code.toLowerCase());
    }

    // Resolve each qualifying code into a Mission object (or synthetic fallback if orphan activity)
    for (const codeKey of qualifyingCodes) {
      const m = missionByCode.get(codeKey);
      if (m) {
        map.set(codeKey, m);
      } else {
        const sample = activities.find((a) => (a.mission_code || '').toLowerCase() === codeKey);
        if (sample) {
          map.set(codeKey, {
            id: sample.mission_id,
            code: sample.mission_code,
            title: sample.mission_title || sample.mission_code,
            insurance_client: sample.insurance_client || '',
            insured_party: sample.insured_party || '',
            case_reference: '',
            reception_date: '',
            description: '',
            status: (sample.mission_status as Mission['status']) || 'en_cours',
            current_step: '',
            next_action: '',
            created_at: '',
            updated_at: '',
          });
        }
      }
    }

    let list = Array.from(map.values());

    // Apply live search filter
    const q = searchQuery.trim().toLowerCase();
    if (q) {
      list = list.filter(
        (m) =>
          m.code.toLowerCase().includes(q) ||
          (m.title || '').toLowerCase().includes(q) ||
          (m.insurance_client || '').toLowerCase().includes(q) ||
          (m.insured_party || '').toLowerCase().includes(q)
      );
    }

    // Strict Excel chronological order: oldest -> newest
    list.sort((a, b) => compareMissionCodesChrono(a.code, b.code));
    return list;
  }, [
    subMode,
    dossierScope,
    yearIndex.missionsWithYearActivity,
    yearIndex.missionsWithCurrentMonthActivity,
    pinnedMissionIds,
    missionById,
    missionByCode,
    activities,
    searchQuery,
  ]);

  // Daily totals for the currently displayed missions in Month view
  const dailyTotals = useMemo(() => {
    const totals = new Map<string, number>();
    let grandMonthHours = 0;
    let grandMonthHT = 0;
    let grandYearHours = 0;
    let grandYearHT = 0;

    for (const m of displayedMissions) {
      const codeKey = m.code.toLowerCase();
      const mHrs = yearIndex.monthHoursByMission.get(codeKey)?.[selectedMonth] || 0;
      const mHT = yearIndex.monthHTByMission.get(codeKey)?.[selectedMonth] || 0;
      const yHrs = yearIndex.missionYearHours.get(codeKey) || 0;
      const yHT = yearIndex.missionYearHT.get(codeKey) || 0;
      grandMonthHours += mHrs;
      grandMonthHT += mHT;
      grandYearHours += yHrs;
      grandYearHT += yHT;

      for (const d of monthDays) {
        const list = yearIndex.cellMap.get(`${codeKey}|${d.iso}`) || [];
        if (list.length > 0) {
          const sum = list.reduce((s, a) => s + Number(a.hours || 0), 0);
          totals.set(d.iso, Math.round(((totals.get(d.iso) || 0) + sum) * 100) / 100);
        }
      }
    }

    return {
      byDay: totals,
      grandMonthHours: Math.round(grandMonthHours * 100) / 100,
      grandMonthHT: Math.round(grandMonthHT * 100) / 100,
      grandYearHours: Math.round(grandYearHours * 100) / 100,
      grandYearHT: Math.round(grandYearHT * 100) / 100,
    };
  }, [displayedMissions, monthDays, selectedMonth, yearIndex]);

  // Annual totals per month for currently displayed missions (respects searchQuery)
  const displayedYearMonthlyTotals = useMemo(() => {
    const totals = new Array<number>(12).fill(0);
    let totalH = 0;
    let totalHT = 0;
    for (const m of displayedMissions) {
      const codeKey = m.code.toLowerCase();
      const arr = yearIndex.monthHoursByMission.get(codeKey);
      if (arr) {
        for (let i = 0; i < 12; i++) {
          totals[i] = Math.round((totals[i] + arr[i]) * 100) / 100;
        }
      }
      totalH += yearIndex.missionYearHours.get(codeKey) || 0;
      totalHT += yearIndex.missionYearHT.get(codeKey) || 0;
    }
    return {
      byMonth: totals,
      totalHours: Math.round(totalH * 100) / 100,
      totalHT: Math.round(totalHT * 100) / 100,
    };
  }, [displayedMissions, yearIndex]);

  // Missions available in "+ Ajouter un dossier" picker
  const pickerMissions = useMemo(() => {
    const displayedCodes = new Set(displayedMissions.map((m) => m.code.toLowerCase()));
    const q = pickerQuery.trim().toLowerCase();
    const recentSet = new Set(recentMissionIds);

    return missions
      .filter((m) => !displayedCodes.has(m.code.toLowerCase()))
      .filter((m) => includeClosedInPicker || m.status !== 'cloture')
      .filter((m) => {
        if (!q) return true;
        return (
          m.code.toLowerCase().includes(q) ||
          (m.title || '').toLowerCase().includes(q) ||
          (m.insurance_client || '').toLowerCase().includes(q) ||
          (m.insured_party || '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        const ra = recentSet.has(a.id) ? 0 : 1;
        const rb = recentSet.has(b.id) ? 0 : 1;
        if (ra !== rb) return ra - rb;
        return compareMissionCodesChrono(a.code, b.code);
      })
      .slice(0, 60);
  }, [missions, displayedMissions, pickerQuery, includeClosedInPicker, recentMissionIds]);

  const handleStepMonth = (delta: number) => {
    let nextMonth = selectedMonth + delta;
    let nextYear = selectedYear;
    if (nextMonth < 0) {
      nextMonth = 11;
      nextYear -= 1;
    } else if (nextMonth > 11) {
      nextMonth = 0;
      nextYear += 1;
    }
    setSelectedYear(nextYear);
    setSelectedMonth(nextMonth);
  };

  const handleGoCurrentMonth = () => {
    setSelectedYear(now.getFullYear());
    setSelectedMonth(now.getMonth());
  };

  const handleJumpToMonthFromYear = (monthIdx: number, missionCode?: string) => {
    setSelectedMonth(monthIdx);
    setSubMode('month');
    if (missionCode) {
      setHighlightedMissionCode(missionCode.toLowerCase());
      setTimeout(() => {
        const el = document.getElementById(`monthly-row-${missionCode.toLowerCase()}`);
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      }, 60);
      setTimeout(() => setHighlightedMissionCode(null), 2600);
    }
  };

  const handleAddMissionRow = (missionId: string) => {
    setPinnedMissionIds((prev) => (prev.includes(missionId) ? prev : [...prev, missionId]));
    setPickerOpen(false);
    setPickerQuery('');
  };

  // --- Cell Quick-Edit Modal handlers ---
  const openCellEditor = (mission: Mission, dateIso: string) => {
    const entries = yearIndex.cellMap.get(`${mission.code.toLowerCase()}|${dateIso}`) || [];
    setActiveCell({ missionId: mission.id, missionCode: mission.code, dateIso });
    setCellError(null);

    if (
      entries.length === 1 &&
      entries[0].status !== 'facture' &&
      entries[0].status !== 'reserve' &&
      (entries[0].status as string) !== 'brouillon_facture'
    ) {
      const single = entries[0];
      setEditingActivityId(single.id);
      setCellHours(String(single.hours));
      setCellCategory(normalizeCategory(single.category));
      setCellNotes(single.notes || '');
    } else {
      setEditingActivityId(null);
      setCellHours('1');
      setCellCategory('etude_documents');
      setCellNotes('');
    }
    setTimeout(() => {
      hoursInputRef.current?.focus();
      hoursInputRef.current?.select();
    }, 30);
  };

  const closeCellEditor = () => {
    setActiveCell(null);
    setEditingActivityId(null);
    setCellError(null);
  };

  const activeCellEntries = useMemo(() => {
    if (!activeCell) return [];
    return yearIndex.cellMap.get(`${activeCell.missionCode.toLowerCase()}|${activeCell.dateIso}`) || [];
  }, [activeCell, yearIndex.cellMap]);

  const activeCellMission = useMemo(() => {
    if (!activeCell) return null;
    return missionById.get(activeCell.missionId) || missionByCode.get(activeCell.missionCode.toLowerCase()) || null;
  }, [activeCell, missionById, missionByCode]);

  const startEditExistingEntry = (act: WeeklyEnrichedActivity) => {
    if (act.status === 'facture' || act.status === 'reserve' || (act.status as string) === 'brouillon_facture') return;
    setEditingActivityId(act.id);
    setCellHours(String(act.hours));
    setCellCategory(normalizeCategory(act.category));
    setCellNotes(act.notes || '');
    setCellError(null);
    setTimeout(() => {
      hoursInputRef.current?.focus();
      hoursInputRef.current?.select();
    }, 30);
  };

  const resetFormForNewEntry = () => {
    setEditingActivityId(null);
    setCellHours('1');
    setCellCategory('etude_documents');
    setCellNotes('');
    setCellError(null);
    setTimeout(() => {
      hoursInputRef.current?.focus();
      hoursInputRef.current?.select();
    }, 30);
  };

  const handleSaveCell = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeCell) return;
    const parsedHours = parseFloat(cellHours.replace(',', '.'));
    if (isNaN(parsedHours) || parsedHours <= 0) {
      setCellError('Indiquez une durée valide supérieure à 0 (ex: 1,5).');
      return;
    }

    setCellSaving(true);
    setCellError(null);
    try {
      const label = ACTIVITY_CATEGORY_LABELS[cellCategory] || 'Étude de documents, gestion du dossier';
      if (editingActivityId) {
        await api.updateActivity(editingActivityId, {
          mission_id: activeCell.missionId,
          date: activeCell.dateIso,
          category: cellCategory,
          label,
          hours: parsedHours,
          notes: cellNotes.trim(),
        });
      } else {
        await api.addActivity({
          mission_id: activeCell.missionId,
          date: activeCell.dateIso,
          category: cellCategory,
          label,
          hours: parsedHours,
          notes: cellNotes.trim(),
        });
      }
      window.dispatchEvent(new CustomEvent('vp-mission-data-updated'));
      void flushPendingSyncToFirestore();
      await onActivitiesMutated();
      closeCellEditor();
    } catch (err: any) {
      setCellError(err?.message || 'Erreur lors de l’enregistrement.');
    } finally {
      setCellSaving(false);
    }
  };

  const handleDeleteEntry = async (act: WeeklyEnrichedActivity) => {
    if (act.status === 'facture' || act.status === 'reserve' || (act.status as string) === 'brouillon_facture') return;
    setDeletingId(act.id);
    setCellError(null);
    try {
      await api.deleteActivity(act.id);
      if (editingActivityId === act.id) {
        resetFormForNewEntry();
      }
      window.dispatchEvent(new CustomEvent('vp-mission-data-updated'));
      void flushPendingSyncToFirestore();
      await onActivitiesMutated();
    } catch (err: any) {
      setCellError(err?.message || 'Suppression impossible.');
    } finally {
      setDeletingId(null);
    }
  };

  // Compact Excel cell renderer (e.g. "1,75", "Rédac 4", "Trajet 2", or stacked summary when multiple entries)
  const renderExcelCell = (entries: WeeklyEnrichedActivity[]) => {
    if (entries.length === 0) return null;

    if (entries.length === 1) {
      const act = entries[0];
      const prefix = EXCEL_CELL_PREFIX[act.category] ?? '';
      const hrsStr = formatHoursFr(Number(act.hours || 0));
      const isBilled = act.status === 'facture';
      const isTravel = act.category === 'deplacement';
      const isExpertise = act.category === 'expertise';
      const isRedac = act.category === 'redaction';

      return (
        <div
          className={`flex flex-col items-center justify-center leading-[1.1] px-0.5 py-0.5 rounded ${
            isBilled
              ? 'text-slate-500'
              : isExpertise
                ? 'text-[#0f3854]'
                : isRedac
                  ? 'text-indigo-800'
                  : isTravel
                    ? 'text-amber-800'
                    : 'text-slate-900'
          }`}
        >
          {prefix ? (
            <>
              <span className="text-[9px] font-semibold tracking-tight opacity-85 whitespace-nowrap">
                {prefix}
              </span>
              <span className="text-[11px] font-bold font-mono tabular-nums whitespace-nowrap">
                {hrsStr}
              </span>
            </>
          ) : (
            <span className="text-[11px] font-bold font-mono tabular-nums whitespace-nowrap">
              {hrsStr}
            </span>
          )}
        </div>
      );
    }

    // Multiple entries on the same day: show sum + compact category hint
    const totalH = Math.round(entries.reduce((s, a) => s + Number(a.hours || 0), 0) * 100) / 100;
    const tags = Array.from(
      new Set(
        entries
          .map((a) => EXCEL_CELL_PREFIX[a.category] || 'Ét.')
          .filter(Boolean)
      )
    ).slice(0, 2);

    return (
      <div className="flex flex-col items-center justify-center leading-[1.1] px-0.5 py-0.5">
        <span className="text-[11px] font-extrabold font-mono tabular-nums text-[#0f3854] whitespace-nowrap">
          {formatHoursFr(totalH)}
        </span>
        <span className="text-[8px] font-semibold text-slate-500 whitespace-nowrap truncate max-w-[40px]">
          {tags.join('+')}
        </span>
      </div>
    );
  };

  const buildCellTooltip = (mission: Mission, dateIso: string, entries: WeeklyEnrichedActivity[]): string => {
    const dayLabel = formatDayFullFr(dateIso);
    if (entries.length === 0) {
      return `${mission.code} · ${dayLabel} — Cliquer pour pointer`;
    }
    const lines = entries.map((a) => {
      const cat = ACTIVITY_CATEGORY_LABELS[a.category as ActivityCategory] || a.label || a.category;
      const status = a.status === 'facture' ? ' [Facturé]' : '';
      const note = a.notes ? ` — ${a.notes}` : '';
      return `• ${formatHoursFr(Number(a.hours || 0))}h · ${cat}${status}${note}`;
    });
    return `${mission.code} · ${dayLabel}\n${lines.join('\n')}`;
  };

  const isCurrentMonth = selectedYear === now.getFullYear() && selectedMonth === now.getMonth();

  return (
    <div className="space-y-3">
      {/* Top Control Panel: Mode Switch (Mois / Année) + Year + Month Slider */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-2xs space-y-3.5">
        {/* Row 1: Sub-mode switch + Year navigation + KPI summary */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            {/* Switch Vue Mois / Vue Année */}
            <div className="inline-flex rounded-xl bg-slate-100 p-0.5 border border-slate-200 shrink-0">
              <button
                type="button"
                onClick={() => setSubMode('month')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold whitespace-nowrap transition-colors cursor-pointer ${
                  subMode === 'month'
                    ? 'bg-[#0f3854] text-white shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <CalendarDays className="w-3.5 h-3.5" />
                <span>Vue Mois (1–31)</span>
              </button>
              <button
                type="button"
                onClick={() => setSubMode('year')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold whitespace-nowrap transition-colors cursor-pointer ${
                  subMode === 'year'
                    ? 'bg-[#0f3854] text-white shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Grid3X3 className="w-3.5 h-3.5" />
                <span>Vue Année (12 mois)</span>
              </button>
            </div>

            {/* Year Selector */}
            <div className="inline-flex items-center rounded-xl border border-slate-200 bg-slate-50 px-1 py-0.5">
              <button
                type="button"
                onClick={() => setSelectedYear((y) => y - 1)}
                title="Année précédente"
                className="p-1.5 rounded-lg text-slate-600 hover:bg-white hover:text-[#0f3854] transition-colors cursor-pointer"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
              <select
                value={selectedYear}
                onChange={(e) => setSelectedYear(parseInt(e.target.value, 10))}
                aria-label="Année"
                className="bg-transparent text-xs font-extrabold font-mono text-slate-900 px-1.5 py-1 focus:outline-none cursor-pointer"
              >
                {availableYears.map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => setSelectedYear((y) => y + 1)}
                title="Année suivante"
                className="p-1.5 rounded-lg text-slate-600 hover:bg-white hover:text-[#0f3854] transition-colors cursor-pointer"
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>

            {subMode === 'month' && !isCurrentMonth && (
              <button
                type="button"
                onClick={handleGoCurrentMonth}
                className="px-2.5 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-[#0f3854] whitespace-nowrap transition-colors cursor-pointer"
              >
                Ce mois
              </button>
            )}
          </div>

          {/* Right compact metrics */}
          <div className="flex flex-wrap items-center gap-4 text-xs">
            {subMode === 'month' && (
              <div className="flex items-baseline gap-2">
                <span className="text-slate-500 font-medium">
                  {MONTH_NAMES_FULL[selectedMonth]} {selectedYear} :
                </span>
                <span className="text-sm font-extrabold font-mono tabular-nums text-[#0f3854]">
                  {formatHoursFr(dailyTotals.grandMonthHours)} h
                </span>
                <span className="text-xs font-mono tabular-nums text-slate-500">
                  ({formatEurFr(dailyTotals.grandMonthHT)} € HT)
                </span>
              </div>
            )}
            <div className="flex items-baseline gap-2 pl-0 lg:pl-4 lg:border-l border-slate-200">
              <span className="text-slate-500 font-medium">Total {selectedYear} :</span>
              <span className="text-sm font-extrabold font-mono tabular-nums text-slate-900">
                {formatHoursFr(subMode === 'year' ? displayedYearMonthlyTotals.totalHours : dailyTotals.grandYearHours)} h
              </span>
              <span className="text-xs font-mono tabular-nums text-slate-500">
                ({formatEurFr(subMode === 'year' ? displayedYearMonthlyTotals.totalHT : dailyTotals.grandYearHT)} € HT)
              </span>
            </div>
          </div>
        </div>

        {/* Row 2: Interactive Month Slider (shown in Vue Mois) */}
        {subMode === 'month' && (
          <div className="pt-3 border-t border-slate-100 space-y-2">
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={() => handleStepMonth(-1)}
                title="Mois précédent"
                className="p-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 hover:text-[#0f3854] transition-colors shrink-0 cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>

              <div className="flex-1 min-w-0">
                <div className="flex items-center justify-between mb-1">
                  <span className="text-sm font-extrabold text-[#0f3854] tracking-tight">
                    {MONTH_NAMES_FULL[selectedMonth]} {selectedYear}
                  </span>
                  <span className="text-[11px] text-slate-500 hidden sm:inline">
                    Glissez le curseur ou cliquez sur un mois pour suivre vos dossiers
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={11}
                  step={1}
                  value={selectedMonth}
                  onChange={(e) => setSelectedMonth(parseInt(e.target.value, 10))}
                  aria-label="Choisir le mois"
                  className="w-full h-2 bg-slate-200 rounded-lg appearance-none cursor-pointer accent-[#0f3854]"
                />
              </div>

              <button
                type="button"
                onClick={() => handleStepMonth(1)}
                title="Mois suivant"
                className="p-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 hover:text-[#0f3854] transition-colors shrink-0 cursor-pointer"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>

            {/* 12 clickable month tabs under the slider with monthly hour totals */}
            <div className="grid grid-cols-4 sm:grid-cols-6 lg:grid-cols-12 gap-1">
              {MONTH_NAMES_SHORT.map((label, idx) => {
                const hrs = yearIndex.overallMonthHours[idx] || 0;
                const isSelected = idx === selectedMonth;
                const isNowMonth = selectedYear === now.getFullYear() && idx === now.getMonth();
                return (
                  <button
                    key={label}
                    type="button"
                    onClick={() => setSelectedMonth(idx)}
                    className={`px-1.5 py-1.5 rounded-lg border text-center transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-[#0f3854] border-[#0f3854] text-white'
                        : hrs > 0
                          ? 'bg-sky-50/60 border-slate-200 text-slate-800 hover:border-[#0f3854]/40 hover:bg-sky-50'
                          : 'bg-white border-slate-200/70 text-slate-400 hover:text-slate-700 hover:border-slate-300'
                    }`}
                  >
                    <div className="text-[11px] font-bold leading-tight flex items-center justify-center gap-1">
                      <span>{label}</span>
                      {isNowMonth && !isSelected && (
                        <span className="w-1.5 h-1.5 rounded-full bg-[#0f3854]" title="Mois en cours" />
                      )}
                    </div>
                    <div
                      className={`text-[10px] font-mono tabular-nums mt-0.5 leading-tight ${
                        isSelected
                          ? 'text-sky-200 font-semibold'
                          : hrs > 0
                            ? 'text-[#0f3854] font-semibold'
                            : 'text-slate-300'
                      }`}
                    >
                      {hrs > 0 ? `${formatHoursFr(hrs)}h` : '—'}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Row 3: Scope filter, Search & Add Dossier */}
        <div className="pt-3 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            {subMode === 'month' && (
              <div className="inline-flex rounded-xl bg-slate-100 p-0.5 border border-slate-200">
                <button
                  type="button"
                  onClick={() => setDossierScope('year')}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold whitespace-nowrap transition-colors cursor-pointer ${
                    dossierScope === 'year'
                      ? 'bg-white text-[#0f3854] shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Dossiers {selectedYear} ({yearIndex.missionsWithYearActivity.size})
                </button>
                <button
                  type="button"
                  onClick={() => setDossierScope('month')}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold whitespace-nowrap transition-colors cursor-pointer ${
                    dossierScope === 'month'
                      ? 'bg-white text-[#0f3854] shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Pointés ce mois ({yearIndex.missionsWithCurrentMonthActivity.size})
                </button>
              </div>
            )}

            {/* Add dossier button */}
            <div className="relative" ref={pickerRef}>
              <button
                type="button"
                onClick={() => setPickerOpen((v) => !v)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-[#0f3854] whitespace-nowrap transition-colors cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Ajouter un dossier</span>
              </button>

              {pickerOpen && (
                <div className="absolute left-0 mt-1.5 w-80 bg-white rounded-xl border border-slate-200 shadow-xl z-40 overflow-hidden">
                  <div className="p-2.5 border-b border-slate-100 space-y-2">
                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={pickerQuery}
                        onChange={(e) => setPickerQuery(e.target.value)}
                        placeholder="Code dossier, client, sinistre…"
                        autoFocus
                        className="w-full pl-8 pr-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:bg-white focus:border-[#0f3854]"
                      />
                    </div>
                    <label className="flex items-center gap-1.5 text-[11px] text-slate-500 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={includeClosedInPicker}
                        onChange={(e) => setIncludeClosedInPicker(e.target.checked)}
                        className="rounded border-slate-300 text-[#0f3854]"
                      />
                      <span>Inclure les dossiers clos</span>
                    </label>
                  </div>
                  <div className="max-h-60 overflow-y-auto divide-y divide-slate-100">
                    {pickerMissions.length === 0 ? (
                      <div className="p-4 text-center text-xs text-slate-400">
                        Aucun dossier disponible
                      </div>
                    ) : (
                      pickerMissions.map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => handleAddMissionRow(m.id)}
                          className="w-full text-left px-3 py-2 hover:bg-sky-50/70 transition-colors cursor-pointer"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-bold font-mono text-[#0f3854]">
                              {m.code}
                            </span>
                            {m.status === 'cloture' && (
                              <span className="text-[10px] text-slate-400">Clos</span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-700 truncate">{m.title}</div>
                          {m.insurance_client && (
                            <div className="text-[10px] text-slate-400 truncate">
                              {m.insurance_client}
                            </div>
                          )}
                        </button>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Search input */}
          <div className="relative w-full sm:w-64">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filtrer un dossier ou client…"
              className="w-full pl-8 pr-7 py-1.5 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-900 focus:outline-none focus:bg-white focus:border-[#0f3854]"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="Effacer le filtre"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Main Matrix Card */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden">
        {loading ? (
          <div className="p-10 text-center text-sm text-slate-400">
            Chargement du tableau {subMode === 'month' ? 'mensuel' : 'annuel'}…
          </div>
        ) : displayedMissions.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <Calendar className="w-8 h-8 text-slate-300 mx-auto" />
            <p className="text-sm font-semibold text-slate-700">
              {searchQuery
                ? 'Aucun dossier ne correspond à cette recherche.'
                : subMode === 'month'
                  ? `Aucun pointage enregistré en ${MONTH_NAMES_FULL[selectedMonth]} ${selectedYear}.`
                  : `Aucun pointage enregistré sur l’année ${selectedYear}.`}
            </p>
            <p className="text-xs text-slate-500">
              {subMode === 'month' && dossierScope === 'month' && yearIndex.missionsWithYearActivity.size > 0
                ? 'Basculez sur « Dossiers ' + selectedYear + ' » ou utilisez « + Ajouter un dossier » pour saisir un pointage sur ce mois.'
                : 'Utilisez « + Ajouter un dossier » ci-dessus pour ouvrir une ligne et pointer sur la grille.'}
            </p>
          </div>
        ) : subMode === 'month' ? (
          /* ======================== VUE MOIS (EXCEL 1..31) ======================== */
          <div ref={tableScrollRef} className="overflow-x-auto">
            <table className="w-full border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200">
                  <th className="sticky left-0 z-20 bg-slate-50 border-r border-slate-200 px-3 py-2 text-left min-w-[235px] max-w-[265px]">
                    <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                      Dossier ({displayedMissions.length})
                    </div>
                    <div className="text-[10px] font-normal text-slate-400">
                      Ancien → récent
                    </div>
                  </th>

                  {monthDays.map((d) => (
                    <th
                      key={d.iso}
                      className={`px-0.5 py-1.5 text-center min-w-[38px] border-r border-slate-200/70 select-none ${
                        d.isMonday ? 'border-l-2 border-l-slate-300' : ''
                      } ${
                        d.isToday
                          ? 'bg-[#0f3854] text-white'
                          : d.isWeekend
                            ? 'bg-slate-200/70 text-slate-500'
                            : 'bg-slate-50 text-slate-700'
                      }`}
                    >
                      <div
                        className={`text-[9px] font-semibold uppercase leading-none ${
                          d.isToday ? 'text-sky-200' : 'text-slate-400'
                        }`}
                      >
                        {d.weekdayInitial}
                      </div>
                      <div className="text-[11px] font-bold font-mono tabular-nums mt-0.5 leading-none">
                        {d.dayNum}
                      </div>
                    </th>
                  ))}

                  <th className="sticky right-[68px] z-20 bg-slate-100 border-l-2 border-l-slate-300 border-r border-slate-200 px-2 py-2 text-right min-w-[68px] w-[68px]">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-[#0f3854]">
                      {MONTH_NAMES_SHORT[selectedMonth]}
                    </div>
                  </th>
                  <th className="sticky right-0 z-20 bg-slate-100 px-2 py-2 text-right min-w-[68px] w-[68px]">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-slate-600">
                      {selectedYear}
                    </div>
                  </th>
                </tr>
              </thead>

              <tbody className="divide-y divide-slate-200/80">
                {displayedMissions.map((m) => {
                  const codeKey = m.code.toLowerCase();
                  const monthTotal = yearIndex.monthHoursByMission.get(codeKey)?.[selectedMonth] || 0;
                  const yearTotal = yearIndex.missionYearHours.get(codeKey) || 0;
                  const isClosed = m.status === 'cloture';
                  const isHighlighted = highlightedMissionCode === codeKey;

                  return (
                    <tr
                      key={m.id}
                      id={`monthly-row-${codeKey}`}
                      className={`group transition-colors ${
                        isHighlighted
                          ? 'bg-sky-50'
                          : isClosed
                            ? 'bg-slate-50/50 hover:bg-slate-100/60'
                            : 'bg-white hover:bg-sky-50/30'
                      }`}
                    >
                      {/* Sticky Left Dossier Cell */}
                      <td
                        className={`sticky left-0 z-10 border-r border-slate-200 px-3 py-1.5 min-w-[235px] max-w-[265px] transition-colors ${
                          isHighlighted
                            ? 'bg-sky-50'
                            : isClosed
                              ? 'bg-slate-50 group-hover:bg-slate-100'
                              : 'bg-white group-hover:bg-sky-50/50'
                        }`}
                      >
                        <div className="flex items-center gap-1.5 min-w-0">
                          <button
                            type="button"
                            onClick={() => onNavigateToMission(m.code)}
                            title={`Ouvrir le dossier ${m.code}`}
                            className={`text-xs font-extrabold font-mono shrink-0 hover:underline cursor-pointer ${
                              isClosed
                                ? 'text-slate-400 line-through'
                                : 'text-[#0f3854]'
                            }`}
                          >
                            {m.code}
                          </button>
                          <span
                            className={`text-[11px] truncate ${
                              isClosed ? 'text-slate-400 line-through' : 'text-slate-700 font-medium'
                            }`}
                            title={m.title}
                          >
                            {m.title}
                          </span>
                        </div>
                        {m.insurance_client && (
                          <div className="text-[10px] text-slate-400 truncate leading-tight">
                            {m.insurance_client}
                            {m.insured_party ? ` · ${m.insured_party}` : ''}
                          </div>
                        )}
                      </td>

                      {/* Day cells 1..31 */}
                      {monthDays.map((d) => {
                        const entries = yearIndex.cellMap.get(`${codeKey}|${d.iso}`) || [];
                        const hasEntries = entries.length > 0;
                        const allBilled = hasEntries && entries.every((a) => a.status === 'facture');

                        return (
                          <td
                            key={d.iso}
                            onClick={() => openCellEditor(m, d.iso)}
                            title={buildCellTooltip(m, d.iso, entries)}
                            className={`relative p-0 text-center align-middle h-9 border-r border-slate-200/60 cursor-pointer transition-colors ${
                              d.isMonday ? 'border-l-2 border-l-slate-300' : ''
                            } ${
                              hasEntries
                                ? allBilled
                                  ? 'bg-slate-100 hover:bg-slate-200/80'
                                  : 'bg-sky-50/80 hover:bg-sky-100'
                                : d.isToday
                                  ? 'bg-sky-50/35 hover:bg-sky-100/60'
                                  : d.isWeekend
                                    ? 'bg-slate-100/75 hover:bg-slate-200/60'
                                    : 'hover:bg-slate-100/70'
                            }`}
                          >
                            {renderExcelCell(entries)}
                            {allBilled && (
                              <Lock className="w-2 h-2 text-slate-400 absolute top-0.5 right-0.5 pointer-events-none" />
                            )}
                          </td>
                        );
                      })}

                      {/* Sticky Right Month Total */}
                      <td
                        className={`sticky right-[68px] z-10 border-l-2 border-l-slate-300 border-r border-slate-200 px-2 py-1.5 text-right font-mono tabular-nums ${
                          monthTotal > 0
                            ? 'bg-sky-50/60 text-[#0f3854] font-extrabold'
                            : 'bg-slate-50/90 text-slate-300 font-medium'
                        }`}
                      >
                        {monthTotal > 0 ? `${formatHoursFr(monthTotal)}h` : '—'}
                      </td>

                      {/* Sticky Right Year Total */}
                      <td
                        className={`sticky right-0 z-10 px-2 py-1.5 text-right font-mono tabular-nums ${
                          yearTotal > 0
                            ? 'bg-slate-50 text-slate-700 font-bold'
                            : 'bg-slate-50 text-slate-300 font-medium'
                        }`}
                      >
                        {yearTotal > 0 ? `${formatHoursFr(yearTotal)}h` : '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>

              {/* Footer Daily Totals */}
              <tfoot>
                <tr className="bg-slate-100 border-t-2 border-slate-300 font-bold">
                  <td className="sticky left-0 z-20 bg-slate-100 border-r border-slate-200 px-3 py-2 text-[11px] uppercase tracking-wider text-slate-700">
                    Total journalier
                  </td>
                  {monthDays.map((d) => {
                    const daySum = dailyTotals.byDay.get(d.iso) || 0;
                    return (
                      <td
                        key={d.iso}
                        className={`px-0.5 py-2 text-center font-mono tabular-nums text-[10px] border-r border-slate-200/70 ${
                          d.isMonday ? 'border-l-2 border-l-slate-300' : ''
                        } ${
                          daySum > 0
                            ? 'text-[#0f3854] font-extrabold bg-sky-100/50'
                            : 'text-slate-300'
                        }`}
                      >
                        {daySum > 0 ? formatHoursFr(daySum) : '·'}
                      </td>
                    );
                  })}
                  <td className="sticky right-[68px] z-20 bg-[#0f3854] text-white border-l-2 border-l-slate-300 border-r border-[#1a4b6e] px-2 py-2 text-right font-mono tabular-nums text-xs font-extrabold">
                    {formatHoursFr(dailyTotals.grandMonthHours)}h
                  </td>
                  <td className="sticky right-0 z-20 bg-slate-200 text-slate-900 px-2 py-2 text-right font-mono tabular-nums text-xs font-extrabold">
                    {formatHoursFr(dailyTotals.grandYearHours)}h
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        ) : (
          /* ======================== VUE ANNÉE (12 MOIS) ======================== */
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200">
                  <th className="sticky left-0 z-20 bg-slate-50 border-r border-slate-200 px-3 py-2.5 text-left min-w-[245px] max-w-[290px]">
                    <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                      Dossier ({displayedMissions.length})
                    </div>
                    <div className="text-[10px] font-normal text-slate-400">
                      Cliquer un mois ou une case pour ouvrir le détail journalier
                    </div>
                  </th>

                  {MONTH_NAMES_SHORT.map((label, idx) => {
                    const isNowMonth = selectedYear === now.getFullYear() && idx === now.getMonth();
                    return (
                      <th
                        key={label}
                        className={`px-2 py-2 text-center min-w-[64px] border-r border-slate-200/70 ${
                          isNowMonth ? 'bg-sky-50' : 'bg-slate-50'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => handleJumpToMonthFromYear(idx)}
                          title={`Ouvrir la vue mensuelle de ${MONTH_NAMES_FULL[idx]} ${selectedYear}`}
                          className={`text-[11px] font-bold hover:underline cursor-pointer ${
                            isNowMonth ? 'text-[#0f3854]' : 'text-slate-700 hover:text-[#0f3854]'
                          }`}
                        >
                          {label}
                        </button>
                      </th>
                    );
                  })}

                  <th className="sticky right-0 z-20 bg-slate-100 border-l-2 border-l-slate-300 px-3 py-2 text-right min-w-[105px]">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-[#0f3854]">
                      Total {selectedYear}
                    </div>
                  </th>
                </tr>
              </thead>

              <tbody className="divide-y divide-slate-200/80">
                {displayedMissions.map((m) => {
                  const codeKey = m.code.toLowerCase();
                  const monthlyArr = yearIndex.monthHoursByMission.get(codeKey) || new Array<number>(12).fill(0);
                  const yearH = yearIndex.missionYearHours.get(codeKey) || 0;
                  const yearHT = yearIndex.missionYearHT.get(codeKey) || 0;
                  const isClosed = m.status === 'cloture';

                  return (
                    <tr
                      key={m.id}
                      className={`group transition-colors ${
                        isClosed ? 'bg-slate-50/50 hover:bg-slate-100/60' : 'bg-white hover:bg-sky-50/30'
                      }`}
                    >
                      <td
                        className={`sticky left-0 z-10 border-r border-slate-200 px-3 py-2 min-w-[245px] max-w-[290px] ${
                          isClosed
                            ? 'bg-slate-50 group-hover:bg-slate-100'
                            : 'bg-white group-hover:bg-sky-50/50'
                        }`}
                      >
                        <div className="flex items-center gap-1.5 min-w-0">
                          <button
                            type="button"
                            onClick={() => onNavigateToMission(m.code)}
                            title={`Ouvrir le dossier ${m.code}`}
                            className={`text-xs font-extrabold font-mono shrink-0 hover:underline cursor-pointer ${
                              isClosed ? 'text-slate-400 line-through' : 'text-[#0f3854]'
                            }`}
                          >
                            {m.code}
                          </button>
                          <span
                            className={`text-[11px] truncate ${
                              isClosed ? 'text-slate-400 line-through' : 'text-slate-700 font-medium'
                            }`}
                            title={m.title}
                          >
                            {m.title}
                          </span>
                        </div>
                        {m.insurance_client && (
                          <div className="text-[10px] text-slate-400 truncate leading-tight">
                            {m.insurance_client}
                          </div>
                        )}
                      </td>

                      {monthlyArr.map((hrs, monthIdx) => {
                        const intensityClass =
                          hrs >= 15
                            ? 'bg-[#0f3854]/15 text-[#0f3854] font-extrabold'
                            : hrs >= 5
                              ? 'bg-sky-100/80 text-[#0f3854] font-bold'
                              : hrs > 0
                                ? 'bg-sky-50/70 text-slate-800 font-semibold'
                                : 'text-slate-300';

                        return (
                          <td
                            key={monthIdx}
                            onClick={() => handleJumpToMonthFromYear(monthIdx, m.code)}
                            title={
                              hrs > 0
                                ? `${m.code} · ${MONTH_NAMES_FULL[monthIdx]} ${selectedYear} : ${formatHoursFr(hrs)} h — Cliquer pour voir les jours`
                                : `${m.code} · ${MONTH_NAMES_FULL[monthIdx]} ${selectedYear} — Cliquer pour ouvrir ce mois`
                            }
                            className={`px-1.5 py-2 text-center font-mono tabular-nums border-r border-slate-200/60 cursor-pointer hover:bg-sky-100 transition-colors ${intensityClass}`}
                          >
                            {hrs > 0 ? `${formatHoursFr(hrs)}h` : '·'}
                          </td>
                        );
                      })}

                      <td className="sticky right-0 z-10 bg-slate-50 border-l-2 border-l-slate-300 px-3 py-1.5 text-right font-mono tabular-nums">
                        <div className="text-xs font-extrabold text-[#0f3854]">
                          {formatHoursFr(yearH)} h
                        </div>
                        <div className="text-[10px] text-slate-500">
                          {formatEurFr(yearHT)} €
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>

              <tfoot>
                <tr className="bg-slate-100 border-t-2 border-slate-300 font-bold">
                  <td className="sticky left-0 z-20 bg-slate-100 border-r border-slate-200 px-3 py-2.5 text-[11px] uppercase tracking-wider text-slate-700">
                    Total mensuel
                  </td>
                  {displayedYearMonthlyTotals.byMonth.map((sum, idx) => (
                    <td
                      key={idx}
                      onClick={() => handleJumpToMonthFromYear(idx)}
                      title={`Voir ${MONTH_NAMES_FULL[idx]} ${selectedYear}`}
                      className={`px-1.5 py-2.5 text-center font-mono tabular-nums text-[11px] border-r border-slate-200/70 cursor-pointer hover:bg-sky-100/70 transition-colors ${
                        sum > 0 ? 'text-[#0f3854] font-extrabold bg-sky-100/40' : 'text-slate-300'
                      }`}
                    >
                      {sum > 0 ? `${formatHoursFr(sum)}h` : '—'}
                    </td>
                  ))}
                  <td className="sticky right-0 z-20 bg-[#0f3854] text-white border-l-2 border-l-slate-300 px-3 py-2 text-right font-mono tabular-nums">
                    <div className="text-xs font-extrabold">
                      {formatHoursFr(displayedYearMonthlyTotals.totalHours)} h
                    </div>
                    <div className="text-[10px] text-sky-200 font-normal">
                      {formatEurFr(displayedYearMonthlyTotals.totalHT)} € HT
                    </div>
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </div>

      {/* Compact legend under Month Grid */}
      {subMode === 'month' && displayedMissions.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-[11px] text-slate-500">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <span>
              <strong className="font-mono text-slate-800">1,75</strong> = Étude / gestion
            </span>
            <span>
              <strong className="text-indigo-800">Rédac</strong> = Rédaction
            </span>
            <span>
              <strong className="text-[#0f3854]">Exp</strong> = Expertise
            </span>
            <span>
              <strong className="text-amber-800">Trajet</strong> = Déplacement
            </span>
            <span>
              <strong className="text-slate-700">Réu / Visio</strong> = Réunion
            </span>
            <span className="inline-flex items-center gap-1">
              <Lock className="w-3 h-3 text-slate-400" /> Facturé
            </span>
          </div>
          <span>Cliquez sur n’importe quelle case pour pointer ou modifier.</span>
        </div>
      )}

      {/* ======================== CELL QUICK-EDIT MODAL ======================== */}
      {activeCell && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-[1px] flex items-center justify-center p-4"
          onClick={closeCellEditor}
        >
          <div
            className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-md overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="px-5 py-3.5 bg-[#0f3854] text-white flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <Clock className="w-4 h-4 text-sky-200 shrink-0" />
                  <span className="text-sm font-extrabold font-mono">{activeCell.missionCode}</span>
                  <button
                    type="button"
                    onClick={() => {
                      const code = activeCell.missionCode;
                      closeCellEditor();
                      onNavigateToMission(code);
                    }}
                    title="Ouvrir la fiche dossier"
                    className="inline-flex items-center gap-1 text-[11px] text-sky-200 hover:text-white underline cursor-pointer"
                  >
                    <FolderOpen className="w-3 h-3" />
                    <span>Fiche</span>
                  </button>
                </div>
                <div className="text-xs text-sky-100 capitalize mt-0.5">
                  {formatDayFullFr(activeCell.dateIso)}
                </div>
              </div>
              <button
                type="button"
                onClick={closeCellEditor}
                className="p-1.5 rounded-lg text-sky-100 hover:bg-white/10 transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              {activeCellMission?.title && (
                <div className="text-xs text-slate-600 bg-slate-50 border border-slate-200/80 rounded-xl px-3 py-2">
                  <div className="font-semibold text-slate-800 truncate">{activeCellMission.title}</div>
                  {activeCellMission.insurance_client && (
                    <div className="text-[11px] text-slate-500 truncate">
                      {activeCellMission.insurance_client}
                    </div>
                  )}
                </div>
              )}

              {/* Existing entries on this cell */}
              {activeCellEntries.length > 0 && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                      Saisies ce jour ({activeCellEntries.length})
                    </span>
                    {editingActivityId && (
                      <button
                        type="button"
                        onClick={resetFormForNewEntry}
                        className="text-[11px] font-semibold text-[#0f3854] hover:underline cursor-pointer"
                      >
                        + Nouvelle saisie
                      </button>
                    )}
                  </div>
                  <div className="space-y-1.5 max-h-36 overflow-y-auto">
                    {activeCellEntries.map((act) => {
                      const isReserved = act.status === 'reserve' || (act.status as string) === 'brouillon_facture';
                      const isLocked = act.status === 'facture' || isReserved;
                      const isEditing = editingActivityId === act.id;
                      return (
                        <div
                          key={act.id}
                          className={`flex items-center justify-between gap-2 px-3 py-2 rounded-xl border text-xs ${
                            isEditing
                              ? 'border-[#0f3854] bg-sky-50/70'
                              : 'border-slate-200 bg-slate-50/60'
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="font-mono font-extrabold text-[#0f3854] tabular-nums">
                                {formatHoursFr(Number(act.hours || 0))} h
                              </span>
                              <span className="text-slate-700 font-medium truncate">
                                {ACTIVITY_CATEGORY_LABELS[act.category as ActivityCategory] || act.label}
                              </span>
                            </div>
                            {act.notes && (
                              <div className="text-[11px] text-slate-500 truncate mt-0.5">
                                {act.notes}
                              </div>
                            )}
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            {isLocked ? (
                              <span
                                title={isReserved ? 'Inclus dans un brouillon de facture' : 'Déjà facturé'}
                                className={`inline-flex items-center gap-1 text-[10px] font-semibold px-1.5 py-0.5 rounded ${
                                  isReserved
                                    ? 'text-amber-700 bg-amber-100/80'
                                    : 'text-slate-500 bg-slate-200/70'
                                }`}
                              >
                                <Lock className="w-3 h-3" /> {isReserved ? 'Brouillon' : 'Facturé'}
                              </span>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  onClick={() => startEditExistingEntry(act)}
                                  title="Modifier"
                                  className="p-1.5 rounded-lg text-slate-500 hover:text-[#0f3854] hover:bg-white transition-colors cursor-pointer"
                                >
                                  <Pencil className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleDeleteEntry(act)}
                                  disabled={deletingId === act.id}
                                  title="Supprimer"
                                  className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer disabled:opacity-40"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Form */}
              <form onSubmit={handleSaveCell} className="space-y-3 pt-1 border-t border-slate-100">
                <div className="text-xs font-bold text-slate-800">
                  {editingActivityId ? 'Modifier la saisie sélectionnée' : 'Ajouter un pointage'}
                </div>

                {/* Hours + Quick buttons */}
                <div className="space-y-1.5">
                  <label className="block text-[11px] font-semibold text-slate-600">
                    Durée (heures)
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      ref={hoursInputRef}
                      type="text"
                      value={cellHours}
                      onChange={(e) => setCellHours(e.target.value)}
                      placeholder="ex: 1,5"
                      className="w-24 px-3 py-1.5 rounded-xl border border-slate-300 bg-white text-sm font-mono font-bold text-slate-900 focus:outline-none focus:border-[#0f3854]"
                    />
                    <div className="flex flex-wrap gap-1">
                      {QUICK_HOURS_PRESETS.map((p) => (
                        <button
                          key={p.val}
                          type="button"
                          onClick={() => setCellHours(p.val)}
                          className={`px-2 py-1 rounded-lg text-[11px] font-mono font-semibold border transition-colors cursor-pointer ${
                            cellHours.replace(',', '.') === p.val
                              ? 'bg-[#0f3854] text-white border-[#0f3854]'
                              : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                          }`}
                        >
                          {p.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Nature */}
                <div className="space-y-1.5">
                  <label className="block text-[11px] font-semibold text-slate-600">Nature</label>
                  <div className="grid grid-cols-2 gap-1.5">
                    {CATEGORY_OPTIONS.map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => setCellCategory(opt.value)}
                        className={`px-2.5 py-1.5 rounded-xl border text-left text-xs font-semibold transition-colors cursor-pointer ${
                          cellCategory === opt.value
                            ? 'bg-[#0f3854] text-white border-[#0f3854]'
                            : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                        }`}
                      >
                        {opt.short}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Notes */}
                <div className="space-y-1">
                  <label className="block text-[11px] font-semibold text-slate-600">
                    Mémo (facultatif)
                  </label>
                  <input
                    type="text"
                    value={cellNotes}
                    onChange={(e) => setCellNotes(e.target.value)}
                    placeholder="Précision interne…"
                    className="w-full px-3 py-1.5 rounded-xl border border-slate-300 bg-white text-xs text-slate-800 focus:outline-none focus:border-[#0f3854]"
                  />
                </div>

                {cellError && (
                  <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800">
                    {cellError}
                  </div>
                )}

                <div className="flex items-center justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={closeCellEditor}
                    className="px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-600 cursor-pointer"
                  >
                    Annuler
                  </button>
                  <button
                    type="submit"
                    disabled={cellSaving}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#0f3854] hover:bg-[#16496d] text-white text-xs font-bold shadow-2xs transition-colors cursor-pointer disabled:opacity-50"
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>{cellSaving ? 'Enregistrement…' : editingActivityId ? 'Mettre à jour' : 'Enregistrer'}</span>
                  </button>
                </div>
              </form>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
