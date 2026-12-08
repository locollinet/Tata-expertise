import React, { useEffect, useRef, useState } from 'react';
import {
  Mic,
  Square,
  Camera,
  Sparkles,
  Plus,
  Trash2,
  Save,
  CalendarClock,
  Check,
  Loader2,
  AlertCircle,
  RotateCcw,
  FileText,
  MapPin,
} from 'lucide-react';
import { PHOTO_GROUP_PRESETS } from '@shared/types.js';
import type { Mission, FieldNote, Photo, DeadlineType } from '@shared/types.js';
import { api } from '../api.js';
import { CloudMediaImg } from './CloudFileLink.js';
import { DEADLINE_TYPE_META } from './SmartMemoDeadlinesCard.js';

interface CaptionSuggestion {
  photo_id: string;
  photo_group: string;
  caption: string;
  order_index: number;
  selected: boolean;
}

interface FieldNotesPanelProps {
  mission: Mission;
  onDataChanged: () => void | Promise<void>;
}

export const FieldNotesPanel: React.FC<FieldNotesPanelProps> = ({
  mission,
  onDataChanged,
}) => {
  const notes: FieldNote[] = mission.field_notes || [];
  const allPhotos: Photo[] = mission.photos || [];

  // Create/Edit Note Form
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [visitDate, setVisitDate] = useState(new Date().toISOString().slice(0, 10));
  const [location, setLocation] = useState('');
  const [rawText, setRawText] = useState('');
  const [savingNote, setSavingNote] = useState(false);

  // Voice recording
  const [isRecording, setIsRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);

  // Batch upload photos
  const [uploadingPhotos, setUploadingPhotos] = useState(false);
  const [uploadGroup, setUploadGroup] = useState<string>('');
  const [uploadTargetNoteId, setUploadTargetNoteId] = useState<string>('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // AI Vision Captioning
  const [captionLoading, setCaptionLoading] = useState(false);
  const [captionError, setCaptionError] = useState<string | null>(null);
  const [captionSuggestions, setCaptionSuggestions] = useState<CaptionSuggestion[]>([]);
  const [applyingCaptions, setApplyingCaptions] = useState(false);

  // Date extraction from notes
  const [extractingNoteId, setExtractingNoteId] = useState<string | null>(null);
  const [noteDeadlines, setNoteDeadlines] = useState<
    Array<{ id: string; selected: boolean; due_date: string; label: string; type: DeadlineType; source_excerpt: string }>
  >([]);
  const [noteDeadlineErr, setNoteDeadlineErr] = useState<string | null>(null);
  const [savingDeadlines, setSavingDeadlines] = useState(false);

  const [panelError, setPanelError] = useState<string | null>(null);

  useEffect(() => {
    setEditingNoteId(null);
    setTitle('');
    setLocation('');
    setRawText('');
    setCaptionSuggestions([]);
    setNoteDeadlines([]);
    setPanelError(null);
    setCaptionError(null);
  }, [mission.id]);

  const startRecording = async () => {
    setPanelError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      let options: MediaRecorderOptions | undefined;
      if (typeof MediaRecorder.isTypeSupported === 'function') {
        if (MediaRecorder.isTypeSupported('audio/webm;codecs=opus')) options = { mimeType: 'audio/webm;codecs=opus' };
        else if (MediaRecorder.isTypeSupported('audio/webm')) options = { mimeType: 'audio/webm' };
        else if (MediaRecorder.isTypeSupported('audio/mp4')) options = { mimeType: 'audio/mp4' };
      }
      const recorder = options ? new MediaRecorder(stream, options) : new MediaRecorder(stream);
      audioChunksRef.current = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) audioChunksRef.current.push(ev.data);
      };
      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(audioChunksRef.current, { type: recorder.mimeType || 'audio/webm' });
        if (blob.size < 300) return;
        setTranscribing(true);
        try {
          const res = await api.transcribeFieldAudio(blob, mission.code);
          if (res.transcript) {
            setRawText((prev) => (prev.trim() ? `${prev.trim()}\n${res.transcript}` : res.transcript));
          }
        } catch (err: any) {
          setPanelError(err?.message || 'Erreur lors de la transcription audio.');
        } finally {
          setTranscribing(false);
        }
      };
      mediaRecorderRef.current = recorder;
      recorder.start();
      setIsRecording(true);
    } catch {
      setPanelError("Impossible d'accéder au microphone (vérifiez les permissions du navigateur).");
    }
  };

  const stopRecording = () => {
    if (mediaRecorderRef.current && isRecording) {
      mediaRecorderRef.current.stop();
      setIsRecording(false);
    }
  };

  const handleSaveNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rawText.trim() && !title.trim()) return;
    setSavingNote(true);
    setPanelError(null);
    try {
      const finalTitle = title.trim() || `Visite du ${visitDate.split('-').reverse().join('/')}`;
      if (editingNoteId) {
        await api.updateFieldNote(editingNoteId, {
          title: finalTitle,
          visit_date: visitDate,
          location: location.trim(),
          raw_text: rawText.trim(),
        });
      } else {
        await api.createFieldNote({
          mission_id: mission.id,
          title: finalTitle,
          visit_date: visitDate,
          location: location.trim(),
          raw_text: rawText.trim(),
        });
      }
      setEditingNoteId(null);
      setTitle('');
      setLocation('');
      setRawText('');
      await onDataChanged();
    } catch (err: any) {
      setPanelError(err?.message || "Erreur lors de l'enregistrement de la note.");
    } finally {
      setSavingNote(false);
    }
  };

  const handleEditNote = (n: FieldNote) => {
    setEditingNoteId(n.id);
    setTitle(n.title);
    setVisitDate(n.visit_date || new Date().toISOString().slice(0, 10));
    setLocation(n.location || '');
    setRawText(n.raw_text || '');
  };

  const handleDeleteNote = async (id: string) => {
    setPanelError(null);
    try {
      await api.deleteFieldNote(id);
      if (editingNoteId === id) {
        setEditingNoteId(null);
        setTitle('');
        setLocation('');
        setRawText('');
      }
      await onDataChanged();
    } catch (err: any) {
      setPanelError(err?.message || 'Erreur lors de la suppression.');
    }
  };

  const handleUploadBatch = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setUploadingPhotos(true);
    setPanelError(null);
    try {
      await api.uploadPhotosBatch(Array.from(files), {
        missionId: mission.id,
        fieldNoteId: uploadTargetNoteId || undefined,
        photoGroup: uploadGroup || undefined,
        subSection: 'terrain',
      });
      await onDataChanged();
    } catch (err: any) {
      setPanelError(err?.message || "Erreur lors de l'envoi des photos.");
    } finally {
      setUploadingPhotos(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleAiCaptionPhotos = async () => {
    const selected = allPhotos.filter((p) => p.is_selected_for_report);
    const target = (selected.length > 0 ? selected : allPhotos).slice(0, 12);
    if (target.length === 0) {
      setCaptionError('Aucune photo disponible à analyser.');
      return;
    }
    setCaptionLoading(true);
    setCaptionError(null);
    try {
      const combinedNotes = notes
        .map((n) => `${n.visit_date} (${n.title}): ${n.raw_text}`)
        .join('\n')
        .slice(0, 3500);
      const res = await api.aiCaptionMissionPhotos(
        mission.id,
        target.map((p) => p.id),
        {
          contextNotes: combinedNotes,
          filenamesToEnsure: target.map((p) => p.filename),
        }
      );
      setCaptionSuggestions(
        res.suggestions.map((s) => ({
          ...s,
          selected: true,
        }))
      );
    } catch (err: any) {
      setCaptionError(err?.message || 'Erreur lors du légendage Vision.');
    } finally {
      setCaptionLoading(false);
    }
  };

  const handleApplyCaptions = async () => {
    const toApply = captionSuggestions.filter((s) => s.selected);
    if (toApply.length === 0) return;
    setApplyingCaptions(true);
    setCaptionError(null);
    try {
      for (const s of toApply) {
        await api.updatePhoto(s.photo_id, {
          photo_group: s.photo_group,
          caption: s.caption,
          order_index: s.order_index,
        });
      }
      setCaptionSuggestions([]);
      await onDataChanged();
    } catch (err: any) {
      setCaptionError(err?.message || "Erreur lors de l'application des légendes.");
    } finally {
      setApplyingCaptions(false);
    }
  };

  const handleExtractDeadlinesFromNote = async (n: FieldNote) => {
    if (!n.raw_text.trim()) return;
    setExtractingNoteId(n.id);
    setNoteDeadlineErr(null);
    try {
      const res = await api.extractMissionDeadlines(mission.id, n.raw_text, 'field_note_ai');
      if (!res.proposals || res.proposals.length === 0) {
        setNoteDeadlines([]);
        setNoteDeadlineErr('Aucune date ou échéance détectée dans cette note.');
      } else {
        setNoteDeadlines(
          res.proposals.map((p, i) => ({
            id: `ndl-${i}-${Date.now()}`,
            selected: true,
            due_date: p.due_date,
            label: p.label,
            type: p.type,
            source_excerpt: p.source_excerpt,
          }))
        );
      }
    } catch (err: any) {
      setNoteDeadlineErr(err?.message || "Erreur lors de l'analyse des dates.");
    } finally {
      setExtractingNoteId(null);
    }
  };

  const handleSaveNoteDeadlines = async () => {
    const chosen = noteDeadlines.filter((d) => d.selected && /^\d{4}-\d{2}-\d{2}$/.test(d.due_date) && d.label.trim());
    if (chosen.length === 0) return;
    setSavingDeadlines(true);
    try {
      await api.createDeadlines(
        chosen.map((c) => ({
          mission_id: mission.id,
          due_date: c.due_date,
          label: c.label.trim(),
          type: c.type,
          source: 'field_note_ai',
          source_excerpt: c.source_excerpt,
        }))
      );
      setNoteDeadlines([]);
      await onDataChanged();
    } catch (err: any) {
      setNoteDeadlineErr(err?.message || "Impossible d'ajouter les échéances.");
    } finally {
      setSavingDeadlines(false);
    }
  };

  return (
    <div className="bg-white rounded-2xl border border-slate-200/90 shadow-2xs p-5 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
        <div>
          <h3 className="text-sm font-bold text-slate-900">
            Carnet de visites terrain & Planche photo groupée
          </h3>
          <p className="text-[11px] text-slate-500">
            Dictez vos constatations par visite, importez vos photos compressées en rafale et laissez Vision les classer par organe pour le rapport Word.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleAiCaptionPhotos}
            disabled={captionLoading || allPhotos.length === 0}
            className="inline-flex items-center space-x-1.5 px-3 py-1.5 bg-sky-50 hover:bg-sky-100 text-[#0f3854] border border-sky-200 rounded-xl text-xs font-bold disabled:opacity-40 cursor-pointer"
          >
            {captionLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
            <span>{captionLoading ? 'Analyse Vision…' : 'Trier & légender les photos (IA)'}</span>
          </button>
        </div>
      </div>

      {panelError && (
        <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{panelError}</span>
        </div>
      )}

      {/* Formulaire Nouvelle Note / Dictée Vocale */}
      <form onSubmit={handleSaveNote} className="rounded-xl bg-slate-50/80 border border-slate-200 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-bold text-slate-800">
            {editingNoteId ? 'Modifier la note de visite' : 'Nouvelle note de visite terrain'}
          </span>
          <div className="flex items-center gap-2">
            {!isRecording ? (
              <button
                type="button"
                onClick={startRecording}
                disabled={transcribing}
                className="inline-flex items-center space-x-1.5 px-3 py-1.5 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 rounded-lg text-xs font-bold cursor-pointer disabled:opacity-50"
              >
                {transcribing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Mic className="w-3.5 h-3.5" />}
                <span>{transcribing ? 'Transcription ferroviaire…' : 'Dicter au micro'}</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={stopRecording}
                className="inline-flex items-center space-x-1.5 px-3 py-1.5 bg-rose-600 text-white rounded-lg text-xs font-bold animate-pulse cursor-pointer"
              >
                <Square className="w-3.5 h-3.5" />
                <span>Arrêter la dictée</span>
              </button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Titre (ex. : Examen atelier essieu n°2)"
            className="text-xs border border-slate-200 rounded-lg px-2.5 py-2 bg-white"
          />
          <input
            type="date"
            value={visitDate}
            onChange={(e) => setVisitDate(e.target.value)}
            className="text-xs border border-slate-200 rounded-lg px-2.5 py-2 bg-white font-mono"
          />
          <input
            type="text"
            value={location}
            onChange={(e) => setLocation(e.target.value)}
            placeholder="Lieu / Atelier / Gare"
            className="text-xs border border-slate-200 rounded-lg px-2.5 py-2 bg-white"
          />
        </div>

        <textarea
          rows={3}
          value={rawText}
          onChange={(e) => setRawText(e.target.value)}
          placeholder="Notes terrain dictées ou saisies : n° UIC, longeron, boudin, boîte d'essieu, mesures, dires recueillis sur place..."
          className="w-full text-xs border border-slate-200 rounded-xl p-2.5 bg-white"
        />

        <div className="flex items-center justify-end gap-2">
          {editingNoteId && (
            <button
              type="button"
              onClick={() => {
                setEditingNoteId(null);
                setTitle('');
                setLocation('');
                setRawText('');
              }}
              className="px-3 py-1.5 text-xs text-slate-600 hover:bg-slate-200 rounded-lg cursor-pointer"
            >
              Annuler
            </button>
          )}
          <button
            type="submit"
            disabled={savingNote || (!rawText.trim() && !title.trim())}
            className="inline-flex items-center space-x-1.5 px-3.5 py-1.5 bg-[#0f3854] hover:bg-[#0b2a40] text-white rounded-lg text-xs font-bold cursor-pointer disabled:opacity-40"
          >
            {editingNoteId ? <Save className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
            <span>{savingNote ? 'Enregistrement…' : editingNoteId ? 'Mettre à jour' : 'Enregistrer la note'}</span>
          </button>
        </div>
      </form>

      {/* Liste des notes datées */}
      {notes.length > 0 && (
        <div className="space-y-2.5">
          <h4 className="text-xs font-bold text-slate-700 uppercase tracking-wide">
            Notes de visite enregistrées ({notes.length})
          </h4>
          <div className="space-y-2">
            {notes.map((n) => (
              <div key={n.id} className="rounded-xl border border-slate-200 p-3 bg-white space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[11px] font-mono font-bold bg-slate-100 text-slate-800 px-2 py-0.5 rounded">
                      {n.visit_date.split('-').reverse().join('/')}
                    </span>
                    <span className="text-xs font-bold text-slate-900">{n.title}</span>
                    {n.location && (
                      <span className="inline-flex items-center gap-1 text-[11px] text-slate-500">
                        <MapPin className="w-3 h-3" />
                        {n.location}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleExtractDeadlinesFromNote(n)}
                      disabled={extractingNoteId === n.id || !n.raw_text.trim()}
                      className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-200 rounded-lg cursor-pointer disabled:opacity-40"
                    >
                      {extractingNoteId === n.id ? <Loader2 className="w-3 h-3 animate-spin" /> : <CalendarClock className="w-3 h-3" />}
                      <span>Dates</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleEditNote(n)}
                      className="px-2 py-1 text-[11px] font-semibold text-[#0f3854] hover:bg-sky-50 rounded-lg cursor-pointer"
                    >
                      Modifier
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteNote(n.id)}
                      className="p-1 text-slate-400 hover:text-rose-600 cursor-pointer"
                      title="Supprimer cette note"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
                <p className="text-xs text-slate-700 whitespace-pre-line">{n.raw_text}</p>
              </div>
            ))}
          </div>
        </div>
      )}

      {noteDeadlineErr && (
        <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
          {noteDeadlineErr}
        </p>
      )}

      {noteDeadlines.length > 0 && (
        <div className="rounded-xl border border-sky-200 bg-sky-50/60 p-3 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-[#0f3854]">Échéances repérées dans la note</span>
            <button type="button" onClick={() => setNoteDeadlines([])} className="text-[11px] text-slate-500 cursor-pointer">
              Fermer
            </button>
          </div>
          {noteDeadlines.map((d) => (
            <div key={d.id} className="flex flex-wrap items-center gap-2 bg-white border border-sky-200 rounded-lg p-2 text-xs">
              <input
                type="checkbox"
                checked={d.selected}
                onChange={(e) =>
                  setNoteDeadlines((prev) => prev.map((x) => (x.id === d.id ? { ...x, selected: e.target.checked } : x)))
                }
              />
              <input
                type="date"
                value={d.due_date}
                onChange={(e) =>
                  setNoteDeadlines((prev) => prev.map((x) => (x.id === d.id ? { ...x, due_date: e.target.value } : x)))
                }
                className="font-mono border border-slate-200 rounded px-1.5 py-0.5 text-[11px]"
              />
              <span className={`px-1.5 py-0.5 rounded border text-[10px] font-bold ${(DEADLINE_TYPE_META[d.type] || DEADLINE_TYPE_META.autre).badgeClass}`}>
                {(DEADLINE_TYPE_META[d.type] || DEADLINE_TYPE_META.autre).label}
              </span>
              <input
                type="text"
                value={d.label}
                onChange={(e) =>
                  setNoteDeadlines((prev) => prev.map((x) => (x.id === d.id ? { ...x, label: e.target.value } : x)))
                }
                className="flex-1 min-w-[160px] border border-slate-200 rounded px-2 py-0.5 text-xs"
              />
            </div>
          ))}
          <button
            type="button"
            onClick={handleSaveNoteDeadlines}
            disabled={savingDeadlines}
            className="px-3 py-1.5 bg-[#0f3854] text-white rounded-lg text-xs font-bold cursor-pointer"
          >
            {savingDeadlines ? 'Ajout…' : 'Ajouter à l’échéancier'}
          </button>
        </div>
      )}

      {/* Upload multi-photos compressées + regroupement */}
      <div className="rounded-xl border border-slate-200 p-4 space-y-3 bg-slate-50/40">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Camera className="w-4 h-4 text-[#0f3854]" />
            <span className="text-xs font-bold text-slate-900">
              Photos terrain par rubrique ({allPhotos.length})
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={uploadGroup}
              onChange={(e) => setUploadGroup(e.target.value)}
              className="text-xs border border-slate-200 rounded-lg px-2 py-1.5 bg-white"
            >
              <option value="">Rubrique auto / à trier</option>
              {PHOTO_GROUP_PRESETS.map((g) => (
                <option key={g} value={g}>{g}</option>
              ))}
            </select>
            {notes.length > 0 && (
              <select
                value={uploadTargetNoteId}
                onChange={(e) => setUploadTargetNoteId(e.target.value)}
                className="text-xs border border-slate-200 rounded-lg px-2 py-1.5 bg-white max-w-[190px]"
              >
                <option value="">Lier à une note (optionnel)</option>
                {notes.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.visit_date} — {n.title}
                  </option>
                ))}
              </select>
            )}
            <label className="inline-flex items-center space-x-1.5 px-3 py-1.5 bg-[#0f3854] hover:bg-[#0b2a40] text-white rounded-lg text-xs font-bold cursor-pointer">
              {uploadingPhotos ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
              <span>{uploadingPhotos ? 'Compression & envoi…' : 'Ajouter plusieurs photos'}</span>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept="image/*"
                disabled={uploadingPhotos}
                onChange={(e) => handleUploadBatch(e.target.files)}
                className="hidden"
              />
            </label>
          </div>
        </div>

        {captionError && (
          <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800 flex items-center justify-between gap-2">
            <span>{captionError}</span>
            <button
              type="button"
              onClick={handleAiCaptionPhotos}
              className="inline-flex items-center gap-1 px-2 py-1 bg-white border border-rose-300 rounded font-semibold cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" />
              <span>Réessayer</span>
            </button>
          </div>
        )}

        {/* Prévisualisation suggestions Vision */}
        {captionSuggestions.length > 0 && (
          <div className="rounded-xl border border-sky-200 bg-sky-50/70 p-3 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-[#0f3854]">
                Propositions Vision IA ({captionSuggestions.length} photos) — vérifiez avant d’appliquer
              </span>
              <button
                type="button"
                onClick={() => setCaptionSuggestions([])}
                className="text-[11px] text-slate-500 cursor-pointer"
              >
                Annuler
              </button>
            </div>
            <div className="space-y-1.5 max-h-64 overflow-y-auto">
              {captionSuggestions.map((s) => {
                const ph = allPhotos.find((p) => p.id === s.photo_id);
                return (
                  <div key={s.photo_id} className="flex items-center gap-2 bg-white border border-sky-200/80 rounded-lg p-2 text-xs">
                    <input
                      type="checkbox"
                      checked={s.selected}
                      onChange={(e) =>
                        setCaptionSuggestions((prev) =>
                          prev.map((x) => (x.photo_id === s.photo_id ? { ...x, selected: e.target.checked } : x))
                        )
                      }
                    />
                    {ph && (
                      <CloudMediaImg
                        filename={ph.filename}
                        alt={ph.original_name}
                        className="w-10 h-10 object-cover rounded border border-slate-200 shrink-0"
                      />
                    )}
                    <select
                      value={s.photo_group}
                      onChange={(e) =>
                        setCaptionSuggestions((prev) =>
                          prev.map((x) => (x.photo_id === s.photo_id ? { ...x, photo_group: e.target.value } : x))
                        )
                      }
                      className="text-[11px] border border-slate-200 rounded px-1.5 py-1 bg-white shrink-0"
                    >
                      {PHOTO_GROUP_PRESETS.map((g) => (
                        <option key={g} value={g}>{g}</option>
                      ))}
                    </select>
                    <input
                      type="text"
                      value={s.caption}
                      onChange={(e) =>
                        setCaptionSuggestions((prev) =>
                          prev.map((x) => (x.photo_id === s.photo_id ? { ...x, caption: e.target.value } : x))
                        )
                      }
                      className="flex-1 min-w-0 border border-slate-200 rounded px-2 py-1 text-xs"
                    />
                  </div>
                );
              })}
            </div>
            <button
              type="button"
              onClick={handleApplyCaptions}
              disabled={applyingCaptions}
              className="w-full py-1.5 bg-[#0f3854] hover:bg-[#0b2a40] text-white rounded-lg text-xs font-bold cursor-pointer disabled:opacity-50"
            >
              {applyingCaptions ? 'Application…' : 'Appliquer ces rubriques et légendes'}
            </button>
          </div>
        )}

        {/* Grille photos éditables */}
        {allPhotos.length === 0 ? (
          <p className="text-xs text-slate-400 text-center py-4">
            Aucune photo enregistrée sur ce dossier. Ajoutez vos clichés depuis votre téléphone ou ordinateur.
          </p>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {allPhotos.map((ph, idx) => (
              <div
                key={ph.id}
                className={`rounded-xl border p-2.5 bg-white space-y-2 ${
                  ph.is_selected_for_report ? 'border-sky-300 ring-1 ring-sky-100' : 'border-slate-200 opacity-80'
                }`}
              >
                <div className="relative aspect-4/3 rounded-lg overflow-hidden bg-slate-100 border border-slate-200">
                  <CloudMediaImg
                    filename={ph.filename}
                    alt={ph.caption || ph.original_name}
                    className="w-full h-full object-cover"
                  />
                  <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded bg-slate-900/75 text-white text-[10px] font-mono font-bold">
                    Photo {idx + 1}
                  </span>
                  <button
                    type="button"
                    onClick={async () => {
                      await api.deletePhoto(ph.id);
                      await onDataChanged();
                    }}
                    className="absolute top-1.5 right-1.5 p-1 rounded bg-white/90 text-slate-600 hover:text-rose-600 shadow-xs cursor-pointer"
                    title="Supprimer cette photo"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div className="flex items-center justify-between gap-1.5">
                  <select
                    value={ph.photo_group || ''}
                    onChange={async (e) => {
                      await api.updatePhoto(ph.id, { photo_group: e.target.value });
                      await onDataChanged();
                    }}
                    className="flex-1 text-[11px] border border-slate-200 rounded-lg px-1.5 py-1 bg-slate-50 font-medium"
                  >
                    <option value="">Rubrique : Non classée</option>
                    {PHOTO_GROUP_PRESETS.map((g) => (
                      <option key={g} value={g}>{g}</option>
                    ))}
                  </select>

                  <button
                    type="button"
                    onClick={async () => {
                      await api.updatePhoto(ph.id, { is_selected_for_report: !ph.is_selected_for_report });
                      await onDataChanged();
                    }}
                    className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-bold border cursor-pointer ${
                      ph.is_selected_for_report
                        ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                        : 'bg-slate-50 text-slate-500 border-slate-200'
                    }`}
                  >
                    {ph.is_selected_for_report && <Check className="w-3 h-3" />}
                    <span>Rapport</span>
                  </button>
                </div>

                <input
                  key={`${ph.id}-cap-${ph.caption || ''}`}
                  type="text"
                  defaultValue={ph.caption || ''}
                  onBlur={async (e) => {
                    const nextVal = e.target.value.trim();
                    if (nextVal !== (ph.caption || '').trim()) {
                      await api.updatePhoto(ph.id, { caption: nextVal });
                      await onDataChanged();
                    }
                  }}
                  placeholder="Légende technique (ex. : Essieu n°2 fissuré)"
                  className="w-full text-[11px] border border-slate-200 rounded-lg px-2 py-1 bg-slate-50 focus:bg-white"
                />
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
