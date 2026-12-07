import React, { useMemo, useState } from 'react';
import {
  Calendar,
  List,
  ChevronLeft,
  ChevronRight,
  Check,
  AlertTriangle,
  Receipt,
  MapPin,
} from 'lucide-react';
import type { DashboardSummary, DeadlineType } from '@shared/types.js';
import { api } from '../api.js';
import { DEADLINE_TYPE_META } from './SmartMemoDeadlinesCard.js';

interface DeadlinesCalendarWidgetProps {
  summary: DashboardSummary;
  onNavigateToMission: (missionCode: string) => void;
  onNavigateToBilling?: (missionCode: string) => void;
  onDataChanged: () => void | Promise<void>;
}

const MONTH_NAMES_FR = [
  'Janvier', 'Février', 'Mars', 'Avril', 'Mai', 'Juin',
  'Juillet', 'Août', 'Septembre', 'Octobre', 'Novembre', 'Décembre',
];

export const DeadlinesCalendarWidget: React.FC<DeadlinesCalendarWidgetProps> = ({
  summary,
  onNavigateToMission,
  onNavigateToBilling,
  onDataChanged,
}) => {
  const [viewMode, setViewMode] = useState<'list' | 'calendar'>('list');
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const [markingId, setMarkingId] = useState<string | null>(null);

  const now = new Date();
  const [cursorYear, setCursorYear] = useState(now.getFullYear());
  const [cursorMonth, setCursorMonth] = useState(now.getMonth()); // 0..11

  const deadlines = summary.upcoming_deadlines || [];
  const postTravelReminders = summary.post_travel_billing_reminders || [];

  const urgentDeadlines = useMemo(
    () => deadlines.filter((d) => d.days_until <= 3),
    [deadlines]
  );

  const deadlinesByDate = useMemo(() => {
    const map = new Map<string, typeof deadlines>();
    for (const d of deadlines) {
      const key = d.due_date.slice(0, 10);
      const arr = map.get(key);
      if (arr) arr.push(d);
      else map.set(key, [d]);
    }
    return map;
  }, [deadlines]);

  const calendarCells = useMemo(() => {
    const firstDay = new Date(cursorYear, cursorMonth, 1);
    const startWeekday = (firstDay.getDay() + 6) % 7; // Monday = 0
    const daysInMonth = new Date(cursorYear, cursorMonth + 1, 0).getDate();
    const cells: Array<{ iso: string | null; day: number | null }> = [];
    for (let i = 0; i < startWeekday; i++) {
      cells.push({ iso: null, day: null });
    }
    for (let day = 1; day <= daysInMonth; day++) {
      const iso = `${cursorYear}-${String(cursorMonth + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      cells.push({ iso, day });
    }
    return cells;
  }, [cursorYear, cursorMonth]);

  const handleMarkDone = async (id: string) => {
    if (id.startsWith('legacy-dl-')) return;
    setMarkingId(id);
    try {
      await api.updateDeadline(id, { status: 'fait' });
      await onDataChanged();
    } finally {
      setMarkingId(null);
    }
  };

  const prevMonth = () => {
    if (cursorMonth === 0) {
      setCursorYear((y) => y - 1);
      setCursorMonth(11);
    } else {
      setCursorMonth((m) => m - 1);
    }
  };

  const nextMonth = () => {
    if (cursorMonth === 11) {
      setCursorYear((y) => y + 1);
      setCursorMonth(0);
    } else {
      setCursorMonth((m) => m + 1);
    }
  };

  const todayIso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const visibleList = selectedDay && viewMode === 'calendar'
    ? deadlinesByDate.get(selectedDay) || []
    : deadlines;

  return (
    <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-2xs space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
        <div className="flex items-center space-x-2">
          <Calendar className="w-4 h-4 text-[#0f3854]" />
          <h2 className="text-sm font-bold text-slate-900 uppercase tracking-wide">
            Échéancier & Déplacements multi-dossiers ({deadlines.length})
          </h2>
        </div>

        <div className="inline-flex rounded-xl border border-slate-200 bg-slate-50 p-0.5">
          <button
            type="button"
            onClick={() => {
              setViewMode('list');
              setSelectedDay(null);
            }}
            className={`inline-flex items-center space-x-1 px-2.5 py-1 rounded-lg text-xs font-semibold cursor-pointer ${
              viewMode === 'list' ? 'bg-white text-[#0f3854] shadow-2xs' : 'text-slate-600'
            }`}
          >
            <List className="w-3.5 h-3.5" />
            <span>Liste</span>
          </button>
          <button
            type="button"
            onClick={() => setViewMode('calendar')}
            className={`inline-flex items-center space-x-1 px-2.5 py-1 rounded-lg text-xs font-semibold cursor-pointer ${
              viewMode === 'calendar' ? 'bg-white text-[#0f3854] shadow-2xs' : 'text-slate-600'
            }`}
          >
            <Calendar className="w-3.5 h-3.5" />
            <span>Calendrier</span>
          </button>
        </div>
      </div>

      {/* Alertes J-3 ou en retard */}
      {urgentDeadlines.length > 0 && (
        <div className="rounded-xl border border-rose-200 bg-rose-50/70 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-rose-900">
          <div className="flex items-center space-x-2">
            <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
            <span>
              <strong>{urgentDeadlines.length} échéance{urgentDeadlines.length > 1 ? 's' : ''}</strong> urgente{urgentDeadlines.length > 1 ? 's' : ''} (en retard ou sous 3 jours)
            </span>
          </div>
          <span className="text-[11px] font-mono font-bold">
            Prochaine : {urgentDeadlines[0].due_date.split('-').reverse().join('/')} ({urgentDeadlines[0].mission_code})
          </span>
        </div>
      )}

      {/* Rappels déplacements récents -> pointer / facturer */}
      {postTravelReminders.length > 0 && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-3 space-y-2">
          <div className="flex items-center space-x-1.5 text-xs font-bold text-emerald-950">
            <Receipt className="w-4 h-4 text-emerald-700" />
            <span>Déplacements récents à pointer / facturer ({postTravelReminders.length})</span>
          </div>
          <div className="space-y-1.5">
            {postTravelReminders.slice(0, 4).map((tr) => (
              <div
                key={tr.id}
                className="flex flex-wrap items-center justify-between gap-2 bg-white border border-emerald-200/80 rounded-lg px-2.5 py-1.5 text-xs"
              >
                <div className="min-w-0">
                  <span className="font-mono font-bold text-[#0f3854] mr-1.5">{tr.mission_code}</span>
                  <span className="text-slate-700">
                    {tr.label} ({tr.due_date.split('-').reverse().join('/')})
                  </span>
                  {tr.unbilled_ht > 0 && (
                    <span className="ml-2 text-[11px] font-bold text-emerald-800">
                      • {tr.unbilled_ht.toLocaleString('fr-FR', { minimumFractionDigits: 2 })} € HT à facturer
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => onNavigateToMission(tr.mission_code)}
                    className="px-2 py-0.5 text-[11px] font-semibold bg-slate-100 hover:bg-slate-200 rounded text-slate-800 cursor-pointer"
                  >
                    Pointer
                  </button>
                  {onNavigateToBilling && (
                    <button
                      type="button"
                      onClick={() => onNavigateToBilling(tr.mission_code)}
                      className="px-2 py-0.5 text-[11px] font-bold bg-emerald-700 hover:bg-emerald-800 text-white rounded cursor-pointer"
                    >
                      Facturer
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Vue Calendrier Mensuel */}
      {viewMode === 'calendar' && (
        <div className="space-y-2.5">
          <div className="flex items-center justify-between">
            <button type="button" onClick={prevMonth} className="p-1.5 rounded-lg hover:bg-slate-100 cursor-pointer">
              <ChevronLeft className="w-4 h-4" />
            </button>
            <span className="text-xs font-bold text-slate-900">
              {MONTH_NAMES_FR[cursorMonth]} {cursorYear}
            </span>
            <button type="button" onClick={nextMonth} className="p-1.5 rounded-lg hover:bg-slate-100 cursor-pointer">
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
          <div className="grid grid-cols-7 gap-1 text-center text-[10px] font-bold text-slate-400">
            {['Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam', 'Dim'].map((d) => (
              <div key={d} className="py-1">{d}</div>
            ))}
          </div>
          <div className="grid grid-cols-7 gap-1">
            {calendarCells.map((cell, idx) => {
              if (!cell.iso) {
                return <div key={`empty-${idx}`} className="h-11 rounded-lg bg-slate-50/40" />;
              }
              const dayItems = deadlinesByDate.get(cell.iso) || [];
              const isToday = cell.iso === todayIso;
              const isSelected = cell.iso === selectedDay;
              return (
                <button
                  key={cell.iso}
                  type="button"
                  onClick={() => setSelectedDay(isSelected ? null : cell.iso)}
                  className={`h-11 rounded-lg border p-1 flex flex-col items-center justify-between text-xs cursor-pointer transition-colors ${
                    isSelected
                      ? 'border-[#0f3854] bg-sky-50 ring-1 ring-[#0f3854]'
                      : isToday
                      ? 'border-sky-300 bg-sky-50/50'
                      : 'border-slate-200/80 hover:bg-slate-50'
                  }`}
                >
                  <span className={`text-[11px] font-mono ${isToday ? 'font-extrabold text-[#0f3854]' : 'text-slate-700'}`}>
                    {cell.day}
                  </span>
                  {dayItems.length > 0 && (
                    <div className="flex items-center gap-0.5 flex-wrap justify-center">
                      {dayItems.slice(0, 3).map((it) => {
                        const meta = DEADLINE_TYPE_META[(it.type as DeadlineType) || 'autre'] || DEADLINE_TYPE_META.autre;
                        return <span key={it.id} className={`w-1.5 h-1.5 rounded-full ${meta.dotClass}`} />;
                      })}
                    </div>
                  )}
                </button>
              );
            })}
          </div>
          {selectedDay && (
            <div className="flex items-center justify-between text-[11px] text-slate-600 pt-1">
              <span>Échéances du {selectedDay.split('-').reverse().join('/')} :</span>
              <button type="button" onClick={() => setSelectedDay(null)} className="text-[#0f3854] hover:underline cursor-pointer">
                Tout afficher
              </button>
            </div>
          )}
        </div>
      )}

      {/* Liste chronologique */}
      {visibleList.length === 0 ? (
        <p className="text-xs text-slate-400 text-center py-4">
          {selectedDay ? 'Aucune échéance à cette date.' : 'Aucune échéance à venir pour le moment.'}
        </p>
      ) : (
        <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
          {visibleList.slice(0, 15).map((dl) => {
            const meta = DEADLINE_TYPE_META[(dl.type as DeadlineType) || 'autre'] || DEADLINE_TYPE_META.autre;
            const isOverdue = dl.days_until < 0;
            const isLegacy = dl.id.startsWith('legacy-dl-');
            return (
              <div
                key={dl.id}
                onClick={() => onNavigateToMission(dl.mission_code)}
                className={`p-3 rounded-xl border flex items-center justify-between gap-2.5 cursor-pointer transition-colors hover:bg-slate-50 ${
                  isOverdue ? 'border-rose-200 bg-rose-50/40' : 'border-slate-200 bg-white'
                }`}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className={`text-xs font-mono font-bold ${isOverdue ? 'text-rose-700' : 'text-slate-900'}`}>
                      {dl.due_date.split('-').reverse().join('/')}
                    </span>
                    <span className="text-[11px] font-mono font-bold text-[#0f3854] bg-[#0f3854]/10 px-1.5 py-0.5 rounded">
                      {dl.mission_code}
                    </span>
                    <span className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-bold ${meta.badgeClass}`}>
                      {dl.type === 'deplacement' && <MapPin className="w-2.5 h-2.5" />}
                      {meta.label}
                    </span>
                    {isOverdue && (
                      <span className="text-[10px] font-bold text-rose-700">Retard {Math.abs(dl.days_until)} j</span>
                    )}
                    {!isOverdue && dl.days_until <= 3 && (
                      <span className="text-[10px] font-bold text-amber-700">
                        {dl.days_until === 0 ? "Aujourd'hui" : `J-${dl.days_until}`}
                      </span>
                    )}
                  </div>
                  <p className="text-xs font-semibold text-slate-800 mt-1 truncate">{dl.label}</p>
                  <p className="text-[11px] text-slate-500 truncate">{dl.mission_title}</p>
                </div>

                {!isLegacy && (
                  <button
                    type="button"
                    disabled={markingId === dl.id}
                    onClick={(e) => {
                      e.stopPropagation();
                      handleMarkDone(dl.id);
                    }}
                    className="shrink-0 w-7 h-7 rounded-lg border border-slate-200 hover:border-emerald-600 hover:bg-emerald-50 flex items-center justify-center text-slate-500 hover:text-emerald-700 cursor-pointer"
                    title="Marquer comme fait"
                  >
                    <Check className="w-4 h-4" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
