import React, { useEffect, useState } from 'react';
import {
  CalendarClock,
  Sparkles,
  Plus,
  Check,
  Trash2,
  Save,
  RotateCcw,
  AlertCircle,
  Loader2,
  StickyNote,
  MapPin,
} from 'lucide-react';
import type { Mission, MissionDeadline, DeadlineType } from '@shared/types.js';
import { api } from '../api.js';

export const DEADLINE_TYPE_META: Record<
  DeadlineType,
  { label: string; badgeClass: string; dotClass: string }
> = {
  deplacement: {
    label: 'Déplacement',
    badgeClass: 'bg-sky-50 text-sky-900 border-sky-200',
    dotClass: 'bg-sky-600',
  },
  reunion: {
    label: 'Réunion',
    badgeClass: 'bg-indigo-50 text-indigo-900 border-indigo-200',
    dotClass: 'bg-indigo-600',
  },
  dire: {
    label: 'Dire',
    badgeClass: 'bg-purple-50 text-purple-900 border-purple-200',
    dotClass: 'bg-purple-600',
  },
  rapport: {
    label: 'Rapport',
    badgeClass: 'bg-amber-50 text-amber-900 border-amber-200',
    dotClass: 'bg-amber-600',
  },
  relance_pieces: {
    label: 'Relance pièces',
    badgeClass: 'bg-orange-50 text-orange-900 border-orange-200',
    dotClass: 'bg-orange-600',
  },
  facturation: {
    label: 'Facturation',
    badgeClass: 'bg-emerald-50 text-emerald-900 border-emerald-200',
    dotClass: 'bg-emerald-600',
  },
  autre: {
    label: 'Échéance',
    badgeClass: 'bg-slate-100 text-slate-800 border-slate-200',
    dotClass: 'bg-slate-500',
  },
};

interface ProposalItem {
  id: string;
  selected: boolean;
  due_date: string;
  label: string;
  type: DeadlineType;
  source_excerpt: string;
}

interface SmartMemoDeadlinesCardProps {
  mission: Mission;
  onDataChanged: () => void | Promise<void>;
}

export const SmartMemoDeadlinesCard: React.FC<SmartMemoDeadlinesCardProps> = ({
  mission,
  onDataChanged,
}) => {
  const [memoText, setMemoText] = useState(mission.memo_notes || '');
  const [savingMemo, setSavingMemo] = useState(false);
  const [memoSavedOk, setMemoSavedOk] = useState(false);

  const [extracting, setExtracting] = useState(false);
  const [extractError, setExtractError] = useState<string | null>(null);
  const [proposals, setProposals] = useState<ProposalItem[]>([]);
  const [noDatesMsg, setNoDatesMsg] = useState(false);
  const [committingProposals, setCommittingProposals] = useState(false);

  const [showAddForm, setShowAddForm] = useState(false);
  const [newDueDate, setNewDueDate] = useState(new Date().toISOString().slice(0, 10));
  const [newLabel, setNewLabel] = useState('');
  const [newType, setNewType] = useState<DeadlineType>('deplacement');
  const [addingManual, setAddingManual] = useState(false);

  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    setMemoText(mission.memo_notes || '');
    setProposals([]);
    setExtractError(null);
    setNoDatesMsg(false);
  }, [mission.id, mission.memo_notes]);

  const deadlines: MissionDeadline[] = (mission.deadlines || []).slice().sort((a, b) => {
    if (a.status !== b.status) {
      if (a.status === 'a_venir') return -1;
      if (b.status === 'a_venir') return 1;
    }
    return a.due_date.localeCompare(b.due_date);
  });

  const handleSaveMemo = async () => {
    setSavingMemo(true);
    setActionError(null);
    try {
      await api.updateMissionMemo(mission.id, memoText);
      setMemoSavedOk(true);
      setTimeout(() => setMemoSavedOk(false), 2000);
      await onDataChanged();
    } catch (err: any) {
      setActionError(err?.message || "Impossible d'enregistrer le pense-bête.");
    } finally {
      setSavingMemo(false);
    }
  };

  const handleExtractDates = async () => {
    if (!memoText.trim()) return;
    setExtracting(true);
    setExtractError(null);
    setNoDatesMsg(false);
    try {
      // Save memo first if changed so nothing is lost
      if (memoText !== (mission.memo_notes || '')) {
        await api.updateMissionMemo(mission.id, memoText);
      }
      const res = await api.extractMissionDeadlines(mission.id, memoText, 'memo_ai');
      if (!res.proposals || res.proposals.length === 0) {
        setProposals([]);
        setNoDatesMsg(true);
      } else {
        setProposals(
          res.proposals.map((p, idx) => ({
            id: `prop-${idx}-${Date.now()}`,
            selected: true,
            due_date: p.due_date,
            label: p.label,
            type: p.type,
            source_excerpt: p.source_excerpt,
          }))
        );
      }
    } catch (err: any) {
      setExtractError(err?.message || "Erreur lors de l'analyse des dates par l'IA.");
    } finally {
      setExtracting(false);
    }
  };

  const handleConfirmProposals = async () => {
    const selected = proposals.filter((p) => p.selected && /^\d{4}-\d{2}-\d{2}$/.test(p.due_date) && p.label.trim());
    if (selected.length === 0) return;
    setCommittingProposals(true);
    setActionError(null);
    try {
      await api.createDeadlines(
        selected.map((p) => ({
          mission_id: mission.id,
          due_date: p.due_date,
          label: p.label.trim(),
          type: p.type,
          source: 'memo_ai',
          source_excerpt: p.source_excerpt,
        }))
      );
      setProposals([]);
      await onDataChanged();
    } catch (err: any) {
      setActionError(err?.message || "Erreur lors de l'ajout des échéances.");
    } finally {
      setCommittingProposals(false);
    }
  };

  const handleAddManual = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newDueDate || !newLabel.trim()) return;
    setAddingManual(true);
    setActionError(null);
    try {
      await api.createDeadlines([
        {
          mission_id: mission.id,
          due_date: newDueDate,
          label: newLabel.trim(),
          type: newType,
          source: 'manual',
        },
      ]);
      setNewLabel('');
      setShowAddForm(false);
      await onDataChanged();
    } catch (err: any) {
      setActionError(err?.message || "Impossible d'ajouter l'échéance.");
    } finally {
      setAddingManual(false);
    }
  };

  const handleToggleDone = async (dl: MissionDeadline) => {
    setActionError(null);
    try {
      const nextStatus = dl.status === 'fait' ? 'a_venir' : 'fait';
      await api.updateDeadline(dl.id, { status: nextStatus });
      await onDataChanged();
    } catch (err: any) {
      setActionError(err?.message || "Impossible de mettre à jour l'échéance.");
    }
  };

  const handleDeleteDeadline = async (id: string) => {
    setActionError(null);
    try {
      await api.deleteDeadline(id);
      await onDataChanged();
    } catch (err: any) {
      setActionError(err?.message || "Impossible de supprimer l'échéance.");
    }
  };

  const todayIso = new Date().toISOString().slice(0, 10);

  return (
    <div className="bg-white rounded-2xl border border-slate-200/90 shadow-2xs p-5 space-y-4">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Colonne gauche : Pense-bête libre + détection dates IA */}
        <div className="lg:col-span-6 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center space-x-2">
              <StickyNote className="w-4 h-4 text-amber-600" />
              <h3 className="text-sm font-bold text-slate-900">Pense-bête dossier</h3>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleExtractDates}
                disabled={extracting || !memoText.trim()}
                className="inline-flex items-center space-x-1.5 px-2.5 py-1.5 bg-sky-50 hover:bg-sky-100 text-[#0f3854] border border-sky-200 rounded-lg text-xs font-bold disabled:opacity-40 cursor-pointer"
                title="Repérer les dates de déplacements, réunions ou relances dans votre texte"
              >
                {extracting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                <span>{extracting ? 'Analyse…' : 'Détecter les dates'}</span>
              </button>
              <button
                type="button"
                onClick={handleSaveMemo}
                disabled={savingMemo}
                className="inline-flex items-center space-x-1 px-2.5 py-1.5 bg-[#0f3854] hover:bg-[#0b2a40] text-white rounded-lg text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                {memoSavedOk ? <Check className="w-3.5 h-3.5 text-emerald-300" /> : <Save className="w-3.5 h-3.5" />}
                <span>{savingMemo ? '…' : memoSavedOk ? 'Enregistré' : 'Enregistrer'}</span>
              </button>
            </div>
          </div>

          <textarea
            rows={4}
            value={memoText}
            onChange={(e) => setMemoText(e.target.value)}
            placeholder="Ex. : Rappeler Garnier pour le relevé ATESS, déplacement Valenciennes le 14/01, attendre devis atelier avant fin janvier…"
            className="w-full text-xs rounded-xl border border-amber-200/80 bg-amber-50/40 focus:bg-white p-3 text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#0f3854]/20"
          />

          {extractError && (
            <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800 flex items-center justify-between gap-2">
              <div className="flex items-center space-x-1.5">
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                <span>{extractError}</span>
              </div>
              <button
                type="button"
                onClick={handleExtractDates}
                className="inline-flex items-center space-x-1 px-2 py-1 bg-white border border-rose-300 rounded-md font-semibold hover:bg-rose-100 cursor-pointer shrink-0"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Réessayer</span>
              </button>
            </div>
          )}

          {noDatesMsg && (
            <p className="text-[11px] text-slate-500 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2">
              Aucune date ou échéance détectée dans ce pense-bête.
            </p>
          )}

          {proposals.length > 0 && (
            <div className="rounded-xl border border-sky-200 bg-sky-50/60 p-3 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-[#0f3854]">
                  Échéances détectées ({proposals.length}) — à valider
                </span>
                <button
                  type="button"
                  onClick={() => setProposals([])}
                  className="text-[11px] text-slate-500 hover:text-slate-700 cursor-pointer"
                >
                  Ignorer
                </button>
              </div>
              <div className="space-y-2">
                {proposals.map((prop) => (
                  <div key={prop.id} className="bg-white rounded-lg border border-sky-200/80 p-2 space-y-1.5">
                    <div className="flex items-center gap-2 flex-wrap">
                      <input
                        type="checkbox"
                        checked={prop.selected}
                        onChange={(e) =>
                          setProposals((prev) =>
                            prev.map((x) => (x.id === prop.id ? { ...x, selected: e.target.checked } : x))
                          )
                        }
                        className="rounded border-slate-300 text-[#0f3854]"
                      />
                      <input
                        type="date"
                        value={prop.due_date}
                        onChange={(e) =>
                          setProposals((prev) =>
                            prev.map((x) => (x.id === prop.id ? { ...x, due_date: e.target.value } : x))
                          )
                        }
                        className="text-[11px] font-mono border border-slate-200 rounded px-1.5 py-0.5"
                      />
                      <select
                        value={prop.type}
                        onChange={(e) =>
                          setProposals((prev) =>
                            prev.map((x) => (x.id === prop.id ? { ...x, type: e.target.value as DeadlineType } : x))
                          )
                        }
                        className="text-[11px] border border-slate-200 rounded px-1.5 py-0.5 bg-white"
                      >
                        {Object.entries(DEADLINE_TYPE_META).map(([k, m]) => (
                          <option key={k} value={k}>
                            {m.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <input
                      type="text"
                      value={prop.label}
                      onChange={(e) =>
                        setProposals((prev) =>
                          prev.map((x) => (x.id === prop.id ? { ...x, label: e.target.value } : x))
                        )
                      }
                      className="w-full text-xs font-medium border border-slate-200 rounded px-2 py-1"
                    />
                  </div>
                ))}
              </div>
              <button
                type="button"
                onClick={handleConfirmProposals}
                disabled={committingProposals || proposals.every((p) => !p.selected)}
                className="w-full py-1.5 bg-[#0f3854] hover:bg-[#0b2a40] text-white rounded-lg text-xs font-bold cursor-pointer disabled:opacity-50"
              >
                {committingProposals ? 'Ajout…' : 'Valider dans l’échéancier'}
              </button>
            </div>
          )}
        </div>

        {/* Colonne droite : Échéancier structuré du dossier */}
        <div className="lg:col-span-6 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center space-x-2">
              <CalendarClock className="w-4 h-4 text-[#0f3854]" />
              <h3 className="text-sm font-bold text-slate-900">
                Échéancier du dossier ({deadlines.filter((d) => d.status === 'a_venir').length} à venir)
              </h3>
            </div>
            <button
              type="button"
              onClick={() => setShowAddForm((v) => !v)}
              className="inline-flex items-center space-x-1 px-2.5 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-lg text-xs font-semibold cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Ajouter</span>
            </button>
          </div>

          {actionError && (
            <p className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-2.5 py-1.5">
              {actionError}
            </p>
          )}

          {showAddForm && (
            <form onSubmit={handleAddManual} className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="date"
                  value={newDueDate}
                  onChange={(e) => setNewDueDate(e.target.value)}
                  required
                  className="text-xs border border-slate-200 rounded-lg px-2 py-1.5 bg-white font-mono"
                />
                <select
                  value={newType}
                  onChange={(e) => setNewType(e.target.value as DeadlineType)}
                  className="text-xs border border-slate-200 rounded-lg px-2 py-1.5 bg-white"
                >
                  {Object.entries(DEADLINE_TYPE_META).map(([k, m]) => (
                    <option key={k} value={k}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={newLabel}
                  onChange={(e) => setNewLabel(e.target.value)}
                  placeholder="Ex. : Déplacement site atelier / Relance devis"
                  required
                  className="flex-1 text-xs border border-slate-200 rounded-lg px-2.5 py-1.5 bg-white"
                />
                <button
                  type="submit"
                  disabled={addingManual}
                  className="px-3 py-1.5 bg-[#0f3854] text-white rounded-lg text-xs font-bold cursor-pointer disabled:opacity-50"
                >
                  {addingManual ? '…' : 'OK'}
                </button>
              </div>
            </form>
          )}

          {deadlines.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-200 p-4 text-center text-xs text-slate-400">
              Aucune échéance structurée. Écrivez un pense-bête avec des dates puis cliquez sur <strong>Détecter les dates</strong>, ou ajoutez-en une manuellement.
            </div>
          ) : (
            <div className="space-y-1.5 max-h-60 overflow-y-auto pr-1">
              {deadlines.map((dl) => {
                const meta = DEADLINE_TYPE_META[dl.type] || DEADLINE_TYPE_META.autre;
                const isDone = dl.status === 'fait';
                const isOverdue = !isDone && dl.due_date < todayIso;
                return (
                  <div
                    key={dl.id}
                    className={`flex items-center justify-between gap-2 p-2.5 rounded-xl border text-xs transition-colors ${
                      isDone
                        ? 'bg-slate-50 border-slate-200/70 opacity-65'
                        : isOverdue
                        ? 'bg-rose-50/60 border-rose-200'
                        : 'bg-white border-slate-200'
                    }`}
                  >
                    <div className="flex items-start gap-2 min-w-0 flex-1">
                      <button
                        type="button"
                        onClick={() => handleToggleDone(dl)}
                        className={`mt-0.5 w-4 h-4 rounded border flex items-center justify-center shrink-0 cursor-pointer ${
                          isDone
                            ? 'bg-emerald-600 border-emerald-600 text-white'
                            : 'border-slate-300 hover:border-[#0f3854]'
                        }`}
                        title={isDone ? 'Marquer à venir' : 'Marquer comme fait'}
                      >
                        {isDone && <Check className="w-3 h-3" />}
                      </button>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className={`font-mono font-bold ${isOverdue ? 'text-rose-700' : 'text-slate-800'}`}>
                            {dl.due_date.split('-').reverse().join('/')}
                          </span>
                          <span className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-bold ${meta.badgeClass}`}>
                            {dl.type === 'deplacement' && <MapPin className="w-2.5 h-2.5" />}
                            {meta.label}
                          </span>
                          {isOverdue && (
                            <span className="text-[10px] font-bold text-rose-700">En retard</span>
                          )}
                        </div>
                        <p className={`mt-0.5 font-medium text-slate-800 ${isDone ? 'line-through' : ''}`}>
                          {dl.label}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleDeleteDeadline(dl.id)}
                      className="text-slate-400 hover:text-rose-600 p-1 shrink-0 cursor-pointer"
                      title="Supprimer cette échéance"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
