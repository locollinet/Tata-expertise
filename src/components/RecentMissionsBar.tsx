import React from 'react';
import { Star, CalendarRange, Search, Clock } from 'lucide-react';
import { Mission } from '@shared/types.js';

interface RecentMissionsBarProps {
  missions: Mission[];
  recentMissionIds: string[];
  pinnedMissionIds: string[];
  activeMissionId: string | null;
  activeTab: 'today' | 'missions' | 'pointages' | 'billing' | 'compta';
  onSelectMission: (mission: Mission) => void;
  onTogglePin: (missionId: string) => void;
  onOpenWeeklySheet: () => void;
  onOpenPalette: () => void;
}

export const RecentMissionsBar: React.FC<RecentMissionsBarProps> = ({
  missions,
  recentMissionIds,
  pinnedMissionIds,
  activeMissionId,
  activeTab,
  onSelectMission,
  onTogglePin,
  onOpenWeeklySheet,
  onOpenPalette,
}) => {
  if (missions.length === 0) return null;

  const missionMap = new Map<string, Mission>();
  for (const m of missions) {
    missionMap.set(m.id, m);
  }

  const pinnedSet = new Set(pinnedMissionIds);
  const orderedIds: string[] = [];
  const seen = new Set<string>();

  // 1. Pinned dossiers first (always locked on the left)
  for (const id of pinnedMissionIds) {
    if (missionMap.has(id) && !seen.has(id)) {
      seen.add(id);
      orderedIds.push(id);
    }
  }

  // 2. Recently visited / logged dossiers
  for (const id of recentMissionIds) {
    if (missionMap.has(id) && !seen.has(id)) {
      seen.add(id);
      orderedIds.push(id);
    }
  }

  // 3. Fallback: if browser is fresh and fewer than 4 items, show active non-closed missions so bar is immediately helpful
  if (orderedIds.length < 4) {
    for (const m of missions) {
      if (m.status !== 'cloture' && !seen.has(m.id)) {
        seen.add(m.id);
        orderedIds.push(m.id);
        if (orderedIds.length >= 5) break;
      }
    }
  }

  const displayedMissions = orderedIds
    .slice(0, 6)
    .map((id) => missionMap.get(id)!)
    .filter(Boolean);

  if (displayedMissions.length === 0) return null;

  return (
    <div className="bg-white/95 border-b border-slate-200/90 w-full">
      <div className="max-w-7xl mx-auto px-3 sm:px-5 lg:px-6 py-1.5 flex items-center justify-between gap-2">
        {/* Left: Horizontal 1-click dossier switcher */}
        <div className="flex items-center gap-1.5 min-w-0 flex-1 overflow-x-auto no-scrollbar">
          <span className="hidden sm:inline-flex items-center gap-1 text-[11px] font-semibold text-slate-400 shrink-0 mr-0.5 select-none">
            <Clock className="w-3 h-3" />
            <span>Accès 1 clic</span>
          </span>

          {displayedMissions.map((m) => {
            const isPinned = pinnedSet.has(m.id);
            const isCurrent = activeTab === 'missions' && activeMissionId === m.id;
            const shortLabel = m.insured_party || m.title;

            return (
              <div
                key={m.id}
                className={`inline-flex items-center rounded-lg border text-xs transition-colors shrink-0 ${
                  isCurrent
                    ? 'bg-[#0f3854] text-white border-[#0f3854] shadow-2xs'
                    : 'bg-slate-50/80 hover:bg-sky-50/80 text-slate-700 border-slate-200 hover:border-[#0f3854]/35'
                }`}
              >
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onTogglePin(m.id);
                  }}
                  title={
                    isPinned
                      ? 'Désépingler ce dossier de vos favoris'
                      : 'Épingler ce dossier en tête de barre'
                  }
                  className={`pl-2 pr-1 py-1.5 transition-colors cursor-pointer ${
                    isPinned
                      ? isCurrent
                        ? 'text-amber-300'
                        : 'text-amber-500 hover:text-amber-600'
                      : isCurrent
                      ? 'text-white/50 hover:text-amber-300'
                      : 'text-slate-300 hover:text-amber-500'
                  }`}
                >
                  <Star className={`w-3 h-3 ${isPinned ? 'fill-current' : ''}`} />
                </button>

                <button
                  type="button"
                  onClick={() => onSelectMission(m)}
                  title={`${m.code} — ${m.title}${m.insurance_client ? ` (${m.insurance_client})` : ''}`}
                  className="pr-2.5 pl-0.5 py-1.5 flex items-center gap-1.5 cursor-pointer max-w-[190px]"
                >
                  <span
                    className={`font-mono font-bold text-[11px] shrink-0 ${
                      isCurrent ? 'text-sky-200' : 'text-[#0f3854]'
                    }`}
                  >
                    {m.code}
                  </span>
                  <span
                    className={`truncate text-[11px] font-medium ${
                      isCurrent ? 'text-white' : 'text-slate-600'
                    }`}
                  >
                    {shortLabel}
                  </span>
                </button>
              </div>
            );
          })}
        </div>

        {/* Right: 1-click jumps (Weekly sheet & Quick Search) */}
        <div className="flex items-center gap-1.5 shrink-0 pl-2 border-l border-slate-200/80">
          <button
            type="button"
            onClick={onOpenPalette}
            className="sm:hidden inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 text-[11px] font-semibold cursor-pointer whitespace-nowrap"
            title="Rechercher un dossier ou pointer rapidement"
          >
            <Search className="w-3.5 h-3.5 text-[#0f3854]" />
            <span>Chercher</span>
          </button>

          <button
            type="button"
            onClick={onOpenWeeklySheet}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-sky-200 bg-sky-50/80 hover:bg-sky-100 text-[#0f3854] text-[11px] font-bold transition-colors cursor-pointer whitespace-nowrap"
            title="Ouvrir la feuille hebdomadaire (grille Dossier × Jours)"
          >
            <CalendarRange className="w-3.5 h-3.5 shrink-0" />
            <span className="hidden md:inline">Feuille hebdo</span>
            <span className="md:hidden">Hebdo</span>
          </button>
        </div>
      </div>
    </div>
  );
};
