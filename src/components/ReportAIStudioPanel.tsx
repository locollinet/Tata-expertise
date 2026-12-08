import React, { useEffect, useState } from 'react';
import {
  Sparkles,
  FileText,
  AlertTriangle,
  Plus,
  Loader2,
  AlertCircle,
  RotateCcw,
  Check,
  Wand2,
} from 'lucide-react';
import type { Mission, DeliverableType, FieldNote, Photo, MissionDocument } from '@shared/types.js';
import { api } from '../api.js';

interface ReportAIStudioPanelProps {
  mission: Mission;
  activeDeliverableType: DeliverableType;
  onApplyToWordStudio: (draft: {
    deliverable_type: DeliverableType;
    section_facts: string;
    section_observations: string;
    section_analysis: string;
    section_conclusions: string;
  }) => void | Promise<void>;
  onDataChanged: () => void | Promise<void>;
}

const REPORT_TYPES: Array<{ value: DeliverableType; label: string }> = [
  { value: 'constatations', label: 'Rapport de Constatations' },
  { value: 'note_technique', label: 'Note Technique' },
  { value: 'note_situation', label: 'Note de Situation' },
  { value: 'rapport_ead', label: 'Rapport EAD (sur pièces)' },
];

export const ReportAIStudioPanel: React.FC<ReportAIStudioPanelProps> = ({
  mission,
  activeDeliverableType,
  onApplyToWordStudio,
  onDataChanged,
}) => {
  const notes: FieldNote[] = mission.field_notes || [];
  const photos: Photo[] = mission.photos || [];
  const docs: MissionDocument[] = mission.documents || [];

  const [reportType, setReportType] = useState<DeliverableType>(
    REPORT_TYPES.some((r) => r.value === activeDeliverableType) ? activeDeliverableType : 'constatations'
  );
  const [selectedNoteIds, setSelectedNoteIds] = useState<string[]>([]);
  const [selectedPhotoIds, setSelectedPhotoIds] = useState<string[]>([]);
  const [selectedDocIds, setSelectedDocIds] = useState<string[]>([]);
  const [extraInstructions, setExtraInstructions] = useState('');

  const [sectionFacts, setSectionFacts] = useState(mission.report_draft?.section_facts || '');
  const [sectionObservations, setSectionObservations] = useState(mission.report_draft?.section_observations || '');
  const [sectionAnalysis, setSectionAnalysis] = useState(mission.report_draft?.section_analysis || '');
  const [sectionConclusions, setSectionConclusions] = useState(mission.report_draft?.section_conclusions || '');

  const [missingPoints, setMissingPoints] = useState<string[]>([]);
  const [suggestedClauses, setSuggestedClauses] = useState<Array<{ title: string; content: string }>>([]);

  const [generating, setGenerating] = useState(false);
  const [refiningKey, setRefiningKey] = useState<string | null>(null);
  const [refineInstruction, setRefineInstruction] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [appliedOk, setAppliedOk] = useState(false);

  useEffect(() => {
    setSelectedNoteIds((mission.field_notes || []).map((n) => n.id));
    setSelectedPhotoIds((mission.photos || []).filter((p) => p.is_selected_for_report).map((p) => p.id));
    setSelectedDocIds((mission.documents || []).slice(0, 6).map((d) => d.id));
    setSectionFacts(mission.report_draft?.section_facts || '');
    setSectionObservations(mission.report_draft?.section_observations || '');
    setSectionAnalysis(mission.report_draft?.section_analysis || '');
    setSectionConclusions(mission.report_draft?.section_conclusions || '');
    setMissingPoints([]);
    setSuggestedClauses([]);
    setErrorMsg(null);
  }, [mission.id]);

  const toggleId = (list: string[], setList: React.Dispatch<React.SetStateAction<string[]>>, id: string) => {
    setList(list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  };

  const handleGenerate = async (
    refineSection?: 'section_facts' | 'section_observations' | 'section_analysis' | 'section_conclusions'
  ) => {
    if (refineSection) setRefiningKey(refineSection);
    else setGenerating(true);
    setErrorMsg(null);

    try {
      const selectedPhotosObjs = photos.filter((p) => selectedPhotoIds.includes(p.id));
      const selectedDocsObjs = docs.filter((d) => selectedDocIds.includes(d.id)).slice(0, 6);
      const filenamesToRestore = [
        ...selectedPhotosObjs.map((p) => p.filename),
        ...selectedDocsObjs.map((d) => d.filename),
      ].filter(Boolean);
      const res = await api.aiDraftMissionReport(
        mission.id,
        {
          deliverable_type: reportType,
          field_note_ids: selectedNoteIds,
          photo_ids: selectedPhotoIds,
          document_ids: selectedDocIds,
          extra_instructions: refineSection ? refineInstruction || extraInstructions : extraInstructions,
          refine_section: refineSection,
          current_draft: refineSection
            ? {
                section_facts: sectionFacts,
                section_observations: sectionObservations,
                section_analysis: sectionAnalysis,
                section_conclusions: sectionConclusions,
              }
            : undefined,
        },
        filenamesToRestore
      );

      setSectionFacts(res.section_facts);
      setSectionObservations(res.section_observations);
      setSectionAnalysis(res.section_analysis);
      setSectionConclusions(res.section_conclusions);
      setMissingPoints(res.missing_points || []);
      setSuggestedClauses(res.suggested_clauses || []);
      if (refineSection) setRefineInstruction('');
    } catch (err: any) {
      setErrorMsg(err?.message || 'Erreur lors de la co-rédaction IA.');
    } finally {
      setGenerating(false);
      setRefiningKey(null);
    }
  };

  const handleSaveAndPushToWord = async () => {
    setErrorMsg(null);
    try {
      // Align photo is_selected_for_report flags with the Studio IA selection so [Photo N] numbers match the exported .docx
      const selectedSet = new Set(selectedPhotoIds);
      const photoUpdates = photos.filter((p) => Boolean(p.is_selected_for_report) !== selectedSet.has(p.id));
      for (const ph of photoUpdates) {
        await api.updatePhoto(ph.id, { is_selected_for_report: selectedSet.has(ph.id) });
      }

      await api.saveReportDraft(mission.id, {
        title: mission.report_draft?.title || `Rapport d'expertise — ${mission.title}`,
        section_facts: sectionFacts,
        section_observations: sectionObservations,
        section_analysis: sectionAnalysis,
        section_conclusions: sectionConclusions,
        raw_field_notes: mission.report_draft?.raw_field_notes || '',
      });
      await onApplyToWordStudio({
        deliverable_type: reportType,
        section_facts: sectionFacts,
        section_observations: sectionObservations,
        section_analysis: sectionAnalysis,
        section_conclusions: sectionConclusions,
      });
      setAppliedOk(true);
      setTimeout(() => setAppliedOk(false), 2500);
      await onDataChanged();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Impossible de sauvegarder le brouillon.');
    }
  };

  const insertClauseIntoSection = (clauseText: string) => {
    setSectionConclusions((prev) => (prev.trim() ? `${prev.trim()}\n\n${clauseText}` : clauseText));
  };

  return (
    <div className="bg-white rounded-2xl border border-sky-200 shadow-2xs p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-100">
        <div>
          <div className="flex items-center space-x-2">
            <Sparkles className="w-4 h-4 text-[#0f3854]" />
            <h3 className="text-sm font-bold text-slate-900">
              Studio de Co-Rédaction IA VP Expertise
            </h3>
          </div>
          <p className="text-[11px] text-slate-500 mt-0.5">
            Sélectionnez vos notes terrain, photos et pièces : l’IA rédige selon votre style sans inventer de causes et signale les points manquants.
          </p>
        </div>
        <select
          value={reportType}
          onChange={(e) => setReportType(e.target.value as DeliverableType)}
          className="text-xs font-semibold border border-slate-200 rounded-xl px-3 py-1.5 bg-slate-50"
        >
          {REPORT_TYPES.map((rt) => (
            <option key={rt.value} value={rt.value}>{rt.label}</option>
          ))}
        </select>
      </div>

      {/* Sélection des ingrédients */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
        <div className="rounded-xl border border-slate-200 p-3 bg-slate-50/50 space-y-1.5">
          <div className="font-bold text-slate-800">
            1. Notes terrain ({selectedNoteIds.length}/{notes.length})
          </div>
          {notes.length === 0 ? (
            <p className="text-[11px] text-slate-400">Aucune note terrain (utilise les notes brutes du brouillon si présentes).</p>
          ) : (
            <div className="space-y-1 max-h-28 overflow-y-auto">
              {notes.map((n) => (
                <label key={n.id} className="flex items-start gap-1.5 text-[11px] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={selectedNoteIds.includes(n.id)}
                    onChange={() => toggleId(selectedNoteIds, setSelectedNoteIds, n.id)}
                    className="mt-0.5"
                  />
                  <span className="truncate">{n.visit_date} — {n.title}</span>
                </label>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-xl border border-slate-200 p-3 bg-slate-50/50 space-y-1.5">
          <div className="font-bold text-slate-800">
            2. Photos rapport ({selectedPhotoIds.length}/{photos.length})
          </div>
          {photos.length === 0 ? (
            <p className="text-[11px] text-slate-400">Aucune photo sur le dossier.</p>
          ) : (
            <div className="space-y-1 max-h-28 overflow-y-auto">
              {photos.map((p, idx) => (
                <label key={p.id} className="flex items-start gap-1.5 text-[11px] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={selectedPhotoIds.includes(p.id)}
                    onChange={() => toggleId(selectedPhotoIds, setSelectedPhotoIds, p.id)}
                    className="mt-0.5"
                  />
                  <span className="truncate">
                    #{idx + 1} {p.photo_group ? `[${p.photo_group}] ` : ''}{p.caption || p.original_name}
                  </span>
                </label>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-xl border border-slate-200 p-3 bg-slate-50/50 space-y-1.5">
          <div className="font-bold text-slate-800">
            3. Pièces dossier ({selectedDocIds.length}/{docs.length})
          </div>
          {docs.length === 0 ? (
            <p className="text-[11px] text-slate-400">Aucune pièce numérotée.</p>
          ) : (
            <div className="space-y-1 max-h-28 overflow-y-auto">
              {docs.map((d) => (
                <label key={d.id} className="flex items-start gap-1.5 text-[11px] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={selectedDocIds.includes(d.id)}
                    onChange={() => toggleId(selectedDocIds, setSelectedDocIds, d.id)}
                    className="mt-0.5"
                  />
                  <span className="truncate">
                    {d.piece_number ? `P${d.piece_number} — ` : ''}{d.original_name}
                  </span>
                </label>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="flex flex-col sm:flex-row gap-2">
        <input
          type="text"
          value={extraInstructions}
          onChange={(e) => setExtraInstructions(e.target.value)}
          placeholder="Consigne optionnelle (ex. : insister sur la réserve de démontage de l'essieu 2, ton très prudent)…"
          className="flex-1 text-xs border border-slate-200 rounded-xl px-3 py-2 bg-slate-50 focus:bg-white"
        />
        <button
          type="button"
          onClick={() => handleGenerate()}
          disabled={generating || Boolean(refiningKey)}
          className="inline-flex items-center justify-center space-x-1.5 px-4 py-2 bg-[#0f3854] hover:bg-[#0b2a40] text-white rounded-xl text-xs font-bold cursor-pointer disabled:opacity-50 shrink-0"
        >
          {generating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
          <span>{generating ? 'Rédaction IA en cours…' : 'Co-rédiger avec l’IA VP'}</span>
        </button>
      </div>

      {errorMsg && (
        <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
          <button
            type="button"
            onClick={() => handleGenerate()}
            className="inline-flex items-center gap-1 px-2.5 py-1 bg-white border border-rose-300 rounded-lg font-bold cursor-pointer shrink-0"
          >
            <RotateCcw className="w-3 h-3" />
            <span>Réessayer</span>
          </button>
        </div>
      )}

      {/* Encadré Points à vérifier / pièces manquantes */}
      {missingPoints.length > 0 && (
        <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-3.5 space-y-1.5">
          <div className="flex items-center space-x-1.5 text-xs font-bold text-amber-900">
            <AlertTriangle className="w-4 h-4 text-amber-600" />
            <span>Points à vérifier / pièces manquantes (d’après vos check-lists VP)</span>
          </div>
          <ul className="list-disc pl-5 text-xs text-amber-950 space-y-0.5">
            {missingPoints.map((pt, i) => (
              <li key={i}>{pt}</li>
            ))}
          </ul>
        </div>
      )}

      {/* Clauses suggérées en 1 clic */}
      {suggestedClauses.length > 0 && (
        <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 space-y-2">
          <span className="text-xs font-bold text-slate-800">Clauses & réserves suggérées (ajout en 1 clic en Conclusion) :</span>
          <div className="flex flex-wrap gap-2">
            {suggestedClauses.map((cl, i) => (
              <button
                key={i}
                type="button"
                onClick={() => insertClauseIntoSection(cl.content)}
                className="inline-flex items-center gap-1 px-2.5 py-1 bg-white hover:bg-sky-50 border border-slate-200 hover:border-sky-300 rounded-lg text-[11px] font-semibold text-[#0f3854] cursor-pointer"
                title={cl.content}
              >
                <Plus className="w-3 h-3" />
                <span>{cl.title}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Édition par section + retouche rapide */}
      {(sectionFacts || sectionObservations || sectionAnalysis || sectionConclusions) && (
        <div className="space-y-3 pt-1">
          <div className="flex flex-col sm:flex-row gap-2 items-stretch sm:items-center bg-slate-50 border border-slate-200 rounded-xl p-2.5">
            <Wand2 className="w-4 h-4 text-[#0f3854] shrink-0 hidden sm:block" />
            <input
              type="text"
              value={refineInstruction}
              onChange={(e) => setRefineInstruction(e.target.value)}
              placeholder="Retouche ciblée (ex. : 'Rends l'analyse plus prudente sur la responsabilité')"
              className="flex-1 text-xs border border-slate-200 rounded-lg px-2.5 py-1.5 bg-white"
            />
          </div>

          {(
            [
              { key: 'section_facts', label: '1. Faits & Contexte', val: sectionFacts, set: setSectionFacts, rows: 3 },
              { key: 'section_observations', label: '2. Constatations matérielles (avec renvois [Photo N])', val: sectionObservations, set: setSectionObservations, rows: 6 },
              { key: 'section_analysis', label: '3. Analyse technique prudente', val: sectionAnalysis, set: setSectionAnalysis, rows: 4 },
              { key: 'section_conclusions', label: '4. Conclusions & Réserves', val: sectionConclusions, set: setSectionConclusions, rows: 3 },
            ] as const
          ).map((sec) => (
            <div key={sec.key} className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <label className="text-xs font-bold text-slate-800">{sec.label}</label>
                <button
                  type="button"
                  onClick={() => handleGenerate(sec.key)}
                  disabled={generating || Boolean(refiningKey)}
                  className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold text-[#0f3854] bg-sky-50 hover:bg-sky-100 border border-sky-200 rounded-lg cursor-pointer disabled:opacity-40"
                >
                  {refiningKey === sec.key ? <Loader2 className="w-3 h-3 animate-spin" /> : <Sparkles className="w-3 h-3" />}
                  <span>Affiner</span>
                </button>
              </div>
              <textarea
                rows={sec.rows}
                value={sec.val}
                onChange={(e) => sec.set(e.target.value)}
                className="w-full text-xs border border-slate-200 rounded-xl p-2.5 bg-slate-50 focus:bg-white leading-relaxed"
              />
            </div>
          ))}

          <div className="flex justify-end pt-1">
            <button
              type="button"
              onClick={handleSaveAndPushToWord}
              className="inline-flex items-center space-x-2 px-4 py-2 bg-emerald-700 hover:bg-emerald-800 text-white rounded-xl text-xs font-bold cursor-pointer"
            >
              {appliedOk ? <Check className="w-4 h-4" /> : <FileText className="w-4 h-4" />}
              <span>{appliedOk ? 'Injecté dans le Studio Word !' : 'Enregistrer & injecter dans le Studio Word ↓'}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
