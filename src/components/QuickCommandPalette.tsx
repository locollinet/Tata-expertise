import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  Search,
  X,
  Star,
  Clock,
  FolderOpen,
  Zap,
  CalendarRange,
  Plus,
  Receipt,
  Calculator,
  Check,
  ArrowRight,
} from 'lucide-react';
import { ActivityCategory, Mission } from '@shared/types.js';

interface QuickCommandPaletteProps {
  isOpen: boolean;
  onClose: () => void;
  missions: Mission[];
  recentMissionIds: string[];
  pinnedMissionIds: string[];
  onTogglePin: (missionId: string) => void;
  onSelectMission: (mission: Mission) => void;
  onOpenQuickAddForMission: (missionId: string) => void;
  onFlashLogHours: (
    mission: Mission,
    hours: number,
    options?: { category?: ActivityCategory; notes?: string }
  ) => Promise<void>;
  onOpenWeeklySheet: () => void;
  onOpenCreateMission: () => void;
  onNavigateToBilling: () => void;
  onNavigateToCompta: () => void;
}

const CATEGORY_KEYWORDS: Array<{ regex: RegExp; category: ActivityCategory; label: string }> = [
  { regex: /\b(trajet|dep|depl|dépl|déplacement|deplacement|route|train|voiture)\b/i, category: 'deplacement', label: 'Déplacement (trajet)' },
  { regex: /\b(redac|rédac|redaction|rédaction|rapport|courrier|note)\b/i, category: 'redaction', label: 'Rédaction' },
  { regex: /\b(exp|expertise|site|reunion site|réunion site|visite|accedit|accédit)\b/i, category: 'expertise', label: 'Expertise' },
  { regex: /\b(visio|teams|zoom|tel|tél|appel|phone|telephone|téléphone)\b/i, category: 'visio', label: 'Visio / Tél.' },
  { regex: /\b(assureurs?|compagnie)\b/i, category: 'reunion_assureurs', label: 'Réunion assureurs' },
  { regex: /\b(assure|assuré)\b/i, category: 'reunion_assure', label: 'Réunion assuré' },
  { regex: /\b(etude|étude|gestion|analyse|dossier|pieces|pièces)\b/i, category: 'etude_documents', label: 'Étude / Gestion' },
];

interface ParsedQuickLog {
  mission: Mission;
  hours: number;
  category: ActivityCategory;
  categoryLabel: string;
  notes: string;
  estimatedHT: number;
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

function parseQuickLogInput(raw: string, missions: Mission[]): ParsedQuickLog | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Match duration: `1h30`, `1,5h`, `1.5 h`, `2h`, `30m`, `45min`
  const hMinMatch = trimmed.match(/(?:^|\s)(\d+)\s*h\s*(\d{1,2})\b/i);
  const hoursMatch = trimmed.match(/(?:^|\s)(\d+(?:[.,]\d+)?)\s*h\b/i);
  const minsMatch = trimmed.match(/(?:^|\s)(\d+)\s*(?:min|mn|m)\b/i);

  let hours = 0;
  let matchStart = -1;
  let matchEnd = -1;

  if (hMinMatch && hMinMatch.index !== undefined) {
    const h = parseInt(hMinMatch[1], 10);
    const m = parseInt(hMinMatch[2], 10);
    if (m >= 0 && m < 60) {
      hours = Math.round((h + m / 60) * 100) / 100;
      matchStart = hMinMatch.index;
      matchEnd = hMinMatch.index + hMinMatch[0].length;
    }
  } else if (hoursMatch && hoursMatch.index !== undefined) {
    hours = parseFloat(hoursMatch[1].replace(',', '.'));
    matchStart = hoursMatch.index;
    matchEnd = hoursMatch.index + hoursMatch[0].length;
  } else if (minsMatch && minsMatch.index !== undefined) {
    hours = Math.round((parseInt(minsMatch[1], 10) / 60) * 100) / 100;
    matchStart = minsMatch.index;
    matchEnd = minsMatch.index + minsMatch[0].length;
  }

  if (matchStart < 0 || !Number.isFinite(hours) || hours <= 0 || hours > 24) {
    return null;
  }

  // Split around the duration token: left part typically identifies the mission, right part category + notes
  const before = trimmed.slice(0, matchStart).trim();
  const after = trimmed.slice(matchEnd).trim();

  if (!before) return null;

  const q = before.toLowerCase();
  // Prefer exact code match, then code ending with query (e.g. "728" -> "VP2026-0728" or "BF50" -> "VP2026BF50"), then code contains, then active title/client/insured
  const nonClosed = missions.filter((m) => m.status !== 'cloture');
  const findIn = (pool: Mission[]) =>
    pool.find((m) => m.code.toLowerCase() === q) ||
    pool.find((m) => m.code.toLowerCase().endsWith(q)) ||
    pool.find((m) => m.code.toLowerCase().includes(q)) ||
    pool.find((m) => (m.insured_party || '').toLowerCase().includes(q)) ||
    pool.find((m) => m.title.toLowerCase().includes(q)) ||
    pool.find((m) => (m.insurance_client || '').toLowerCase().includes(q));

  const mission = findIn(nonClosed) || findIn(missions);
  if (!mission) return null;

  let category: ActivityCategory = 'etude_documents';
  let categoryLabel = 'Étude / Gestion';
  let remainingNotes = after;

  for (const item of CATEGORY_KEYWORDS) {
    if (item.regex.test(after)) {
      category = item.category;
      categoryLabel = item.label;
      remainingNotes = after.replace(item.regex, '').replace(/\s{2,}/g, ' ').trim();
      break;
    }
  }

  const rate =
    category === 'deplacement'
      ? mission.custom_travel_rate || 135
      : mission.custom_hourly_rate || 190;
  const estimatedHT = Math.round(hours * rate * 100) / 100;

  return {
    mission,
    hours,
    category,
    categoryLabel,
    notes: remainingNotes,
    estimatedHT,
  };
}

export const QuickCommandPalette: React.FC<QuickCommandPaletteProps> = ({
  isOpen,
  onClose,
  missions,
  recentMissionIds,
  pinnedMissionIds,
  onTogglePin,
  onSelectMission,
  onOpenQuickAddForMission,
  onFlashLogHours,
  onOpenWeeklySheet,
  onOpenCreateMission,
  onNavigateToBilling,
  onNavigateToCompta,
}) => {
  const [query, setQuery] = useState('');
  const [submittingQuickLog, setSubmittingQuickLog] = useState(false);
  const [busyMissionId, setBusyMissionId] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    setQuery('');
    setSubmittingQuickLog(false);
    setBusyMissionId(null);
    const t = setTimeout(() => {
      inputRef.current?.focus();
    }, 30);
    return () => clearTimeout(t);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  const parsedQuickLog = useMemo(
    () => parseQuickLogInput(query, missions),
    [query, missions]
  );

  const pinnedSet = useMemo(() => new Set(pinnedMissionIds), [pinnedMissionIds]);

  const matchedMissions = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      // Show pinned first, then recent, then active missions
      const byId = new Map(missions.map((m) => [m.id, m]));
      const ordered: Mission[] = [];
      const seen = new Set<string>();
      for (const id of [...pinnedMissionIds, ...recentMissionIds]) {
        const m = byId.get(id);
        if (m && !seen.has(m.id)) {
          seen.add(m.id);
          ordered.push(m);
        }
      }
      for (const m of missions) {
        if (m.status !== 'cloture' && !seen.has(m.id)) {
          seen.add(m.id);
          ordered.push(m);
        }
        if (ordered.length >= 10) break;
      }
      return ordered.slice(0, 10);
    }

    // If user typed a quick-log expression, search using the mission portion so the target dossier stays visible
    const searchToken = parsedQuickLog
      ? parsedQuickLog.mission.code.toLowerCase()
      : q;

    return missions
      .filter((m: any) => {
        const adv = (m.adverse_parties || [])
          .map((p: any) => `${p.party_name || ''} ${p.expert_firm || ''} ${p.expert_name || ''}`)
          .join(' ')
          .toLowerCase();
        const hay = `${m.code} ${m.title} ${m.case_reference || ''} ${m.insurance_client || ''} ${m.insured_party || ''} ${m.broker_name || ''} ${adv}`.toLowerCase();
        return hay.includes(searchToken);
      })
      .slice(0, 12);
  }, [query, missions, pinnedMissionIds, recentMissionIds, parsedQuickLog]);

  if (!isOpen) return null;

  const handleConfirmQuickLog = async () => {
    if (!parsedQuickLog || submittingQuickLog) return;
    setSubmittingQuickLog(true);
    try {
      await onFlashLogHours(parsedQuickLog.mission, parsedQuickLog.hours, {
        category: parsedQuickLog.category,
        notes: parsedQuickLog.notes || undefined,
      });
      onClose();
    } finally {
      setSubmittingQuickLog(false);
    }
  };

  const handleRowFlashLog = async (mission: Mission, hours: number) => {
    setBusyMissionId(mission.id);
    try {
      await onFlashLogHours(mission, hours);
      onClose();
    } finally {
      setBusyMissionId(null);
    }
  };

  const handleInputKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      if (parsedQuickLog) {
        e.preventDefault();
        handleConfirmQuickLog();
      } else if (matchedMissions.length > 0) {
        e.preventDefault();
        onSelectMission(matchedMissions[0]);
        onClose();
      }
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-slate-900/50 backdrop-blur-xs pt-10 sm:pt-16 px-3 sm:px-4"
      onClick={onClose}
    >
      <div
        className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-2xl overflow-hidden flex flex-col max-h-[82vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Search Input Header */}
        <div className="p-3.5 sm:p-4 border-b border-slate-200 flex items-center gap-2.5">
          <Search className="w-5 h-5 text-[#0f3854] shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleInputKeyDown}
            placeholder="Aller à un dossier (728, Allianz, assuré…) ou pointer : « 728 1,5h redac »"
            className="flex-1 text-sm font-medium text-slate-900 placeholder:text-slate-400 focus:outline-none bg-transparent min-w-0"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="text-xs font-semibold text-slate-400 hover:text-slate-600 px-2 py-1 cursor-pointer"
            >
              Effacer
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
            title="Fermer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="overflow-y-auto flex-1 divide-y divide-slate-100">
          {/* Live 1-line Pointage Preview Card */}
          {parsedQuickLog && (
            <div className="p-3.5 sm:p-4 bg-sky-50/75 border-b border-sky-200">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-[#0f3854]">
                    <Zap className="w-3.5 h-3.5 text-amber-500" />
                    <span>Pointage éclair détecté · Aujourd’hui</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-900">
                    <span className="font-mono font-extrabold text-[#0f3854]">
                      {parsedQuickLog.mission.code}
                    </span>
                    <span className="text-slate-300">·</span>
                    <strong className="font-mono tabular-nums text-sm">
                      {formatHoursFr(parsedQuickLog.hours)} h
                    </strong>
                    <span className="text-slate-300">·</span>
                    <span className="font-semibold text-slate-700">
                      {parsedQuickLog.categoryLabel}
                    </span>
                    <span className="text-slate-300">·</span>
                    <span className="font-mono font-bold text-emerald-800 tabular-nums">
                      {formatEurFr(parsedQuickLog.estimatedHT)} € HT
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-500 truncate">
                    {parsedQuickLog.mission.title}
                    {parsedQuickLog.notes ? ` — Mémo : « ${parsedQuickLog.notes} »` : ''}
                  </p>
                </div>

                <button
                  type="button"
                  disabled={submittingQuickLog}
                  onClick={handleConfirmQuickLog}
                  className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#0f3854] hover:bg-[#16496d] text-white text-xs font-bold shadow-xs transition-colors shrink-0 cursor-pointer disabled:opacity-50"
                >
                  <Check className="w-4 h-4" />
                  <span>{submittingQuickLog ? 'Enregistrement…' : 'Enregistrer ce pointage'}</span>
                </button>
              </div>
            </div>
          )}

          {/* Dossiers List */}
          <div className="p-2">
            <div className="px-2.5 py-1.5 flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-slate-400">
              <span>{query.trim() ? `Dossiers correspondants (${matchedMissions.length})` : 'Vos dossiers épinglés & récents'}</span>
              <span className="hidden sm:inline font-normal normal-case text-slate-400">
                Cliquez pour ouvrir ou pointez en 1 clic
              </span>
            </div>

            {matchedMissions.length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-400">
                Aucun dossier trouvé pour « {query} ».
              </div>
            ) : (
              <div className="space-y-1">
                {matchedMissions.map((m) => {
                  const isPinned = pinnedSet.has(m.id);
                  const isClosed = m.status === 'cloture';
                  const isBusy = busyMissionId === m.id;

                  return (
                    <div
                      key={m.id}
                      onClick={() => {
                        onSelectMission(m);
                        onClose();
                      }}
                      className="px-2.5 py-2 rounded-xl hover:bg-slate-50 transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-2 cursor-pointer group"
                    >
                      <div className="flex items-start gap-2 min-w-0 flex-1">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onTogglePin(m.id);
                          }}
                          title={isPinned ? 'Retirer des favoris' : 'Épingler dans la barre du haut'}
                          className={`mt-0.5 p-1 rounded cursor-pointer shrink-0 ${
                            isPinned
                              ? 'text-amber-500'
                              : 'text-slate-300 hover:text-amber-500'
                          }`}
                        >
                          <Star className={`w-3.5 h-3.5 ${isPinned ? 'fill-current' : ''}`} />
                        </button>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="font-mono text-xs font-extrabold text-[#0f3854] shrink-0">
                              {m.code}
                            </span>
                            <span className="text-xs font-semibold text-slate-900 truncate group-hover:text-[#0f3854]">
                              {m.title}
                            </span>
                            {isClosed && (
                              <span className="text-[10px] text-slate-400 font-semibold shrink-0">
                                · Clôturé
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-500 truncate mt-0.5">
                            {m.insurance_client}
                            {m.insured_party ? ` · ${m.insured_party}` : ''}
                            {m.unbilled_hours ? ` · ${formatHoursFr(m.unbilled_hours)} h à facturer` : ''}
                          </div>
                        </div>
                      </div>

                      {/* Mouse-first direct actions on each dossier */}
                      <div
                        className="flex items-center gap-1.5 shrink-0 pl-7 sm:pl-0"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {!isClosed && (
                          <>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleRowFlashLog(m, 0.5)}
                              title="Pointer +30 min aujourd'hui (Étude / Gestion)"
                              className="px-2 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-[#0f3854] hover:text-white hover:border-[#0f3854] text-slate-700 text-[11px] font-bold font-mono tabular-nums transition-colors cursor-pointer disabled:opacity-50"
                            >
                              +30m
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleRowFlashLog(m, 1)}
                              title="Pointer +1 h aujourd'hui (Étude / Gestion)"
                              className="px-2 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-[#0f3854] hover:text-white hover:border-[#0f3854] text-slate-700 text-[11px] font-bold font-mono tabular-nums transition-colors cursor-pointer disabled:opacity-50"
                            >
                              +1h
                            </button>
                          </>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            onOpenQuickAddForMission(m.id);
                            onClose();
                          }}
                          title="Ouvrir la fiche complète de pointage sur ce dossier"
                          className="p-1.5 rounded-lg border border-slate-200 bg-white hover:bg-sky-50 text-[#0f3854] transition-colors cursor-pointer"
                        >
                          <Clock className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            onSelectMission(m);
                            onClose();
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-[#0f3854] text-slate-700 hover:text-white text-[11px] font-bold transition-colors cursor-pointer"
                        >
                          <FolderOpen className="w-3 h-3" />
                          <span>Ouvrir</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Bottom 1-click Shortcuts Strip */}
        <div className="px-3.5 py-2.5 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                onOpenWeeklySheet();
                onClose();
              }}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white border border-slate-200 hover:border-[#0f3854]/40 text-[#0f3854] text-[11px] font-bold transition-colors cursor-pointer"
            >
              <CalendarRange className="w-3.5 h-3.5" />
              <span>Feuille hebdo</span>
            </button>
            <button
              type="button"
              onClick={() => {
                onOpenCreateMission();
                onClose();
              }}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white border border-slate-200 hover:border-[#0f3854]/40 text-slate-700 text-[11px] font-semibold transition-colors cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5 text-[#0f3854]" />
              <span>Nouveau dossier</span>
            </button>
            <button
              type="button"
              onClick={() => {
                onNavigateToBilling();
                onClose();
              }}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white border border-slate-200 hover:border-[#0f3854]/40 text-slate-700 text-[11px] font-semibold transition-colors cursor-pointer"
            >
              <Receipt className="w-3.5 h-3.5 text-[#0f3854]" />
              <span>Factures</span>
            </button>
            <button
              type="button"
              onClick={() => {
                onNavigateToCompta();
                onClose();
              }}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white border border-slate-200 hover:border-[#0f3854]/40 text-slate-700 text-[11px] font-semibold transition-colors cursor-pointer"
            >
              <Calculator className="w-3.5 h-3.5 text-[#0f3854]" />
              <span>Compta</span>
            </button>
          </div>

          <span className="hidden sm:inline-flex items-center gap-1 text-[11px] text-slate-400">
            <span>Astuce : tapez « 728 1,5h redac »</span>
            <ArrowRight className="w-3 h-3" />
          </span>
        </div>
      </div>
    </div>
  );
};
