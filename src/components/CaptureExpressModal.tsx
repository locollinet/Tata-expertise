import React, { useEffect, useRef, useState } from 'react';
import {
  X,
  Mic,
  Square,
  Camera,
  Check,
  Loader2,
  AlertCircle,
  Inbox,
  Sparkles,
  Trash2,
  FolderKanban,
} from 'lucide-react';
import type { Mission, FieldNote } from '@shared/types.js';
import { api } from '../api.js';
import { CloudMediaImg } from './CloudFileLink.js';

interface CaptureExpressModalProps {
  isOpen: boolean;
  onClose: () => void;
  missions: Mission[];
  defaultMissionId?: string | null;
  onDataChanged: () => void | Promise<void>;
}

export const CaptureExpressModal: React.FC<CaptureExpressModalProps> = ({
  isOpen,
  onClose,
  missions,
  defaultMissionId = null,
  onDataChanged,
}) => {
  const [tab, setTab] = useState<'capture' | 'inbox'>('capture');
  const [missionId, setMissionId] = useState<string>(defaultMissionId || '');
  const [title, setTitle] = useState('');
  const [visitDate, setVisitDate] = useState(new Date().toISOString().slice(0, 10));
  const [location, setLocation] = useState('');
  const [rawText, setRawText] = useState('');
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);

  const [isRecording, setIsRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const [inboxNotes, setInboxNotes] = useState<FieldNote[]>([]);
  const [loadingInbox, setLoadingInbox] = useState(false);
  const [assignMissionMap, setAssignMissionMap] = useState<Record<string, string>>({});
  const [assigningId, setAssigningId] = useState<string | null>(null);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const activeMissions = missions.filter((m) => m.status !== 'cloture');

  const loadInbox = async () => {
    setLoadingInbox(true);
    try {
      const list = await api.getFieldNotes({ inbox: true });
      setInboxNotes(list);
    } catch {
      // ignore silently
    } finally {
      setLoadingInbox(false);
    }
  };

  useEffect(() => {
    if (isOpen) {
      setErrorMsg(null);
      setSuccessMsg(null);
      if (defaultMissionId) setMissionId(defaultMissionId);
      loadInbox();
    }
  }, [isOpen, defaultMissionId]);

  if (!isOpen) return null;

  const selectedMission = missions.find((m) => m.id === missionId);

  const startRecording = async () => {
    setErrorMsg(null);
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
          const res = await api.transcribeFieldAudio(blob, selectedMission?.code);
          if (res.transcript) {
            setRawText((prev) => (prev.trim() ? `${prev.trim()}\n${res.transcript}` : res.transcript));
          }
        } catch (err: any) {
          setErrorMsg(err?.message || 'Erreur lors de la transcription.');
        } finally {
          setTranscribing(false);
        }
      };
      mediaRecorderRef.current = recorder;
      recorder.start();
      setIsRecording(true);
    } catch {
      setErrorMsg("Impossible d'accéder au microphone.");
    }
  };

  const stopRecording = () => {
    if (mediaRecorderRef.current && isRecording) {
      mediaRecorderRef.current.stop();
      setIsRecording(false);
    }
  };

  const handleSaveCapture = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rawText.trim() && pendingFiles.length === 0 && !title.trim()) {
      setErrorMsg('Dictez une note ou ajoutez au moins une photo.');
      return;
    }
    setSaving(true);
    setErrorMsg(null);
    setSuccessMsg(null);

    try {
      const createdNote = await api.createFieldNote({
        mission_id: missionId || null,
        title: title.trim() || `Capture terrain ${visitDate.split('-').reverse().join('/')}`,
        visit_date: visitDate,
        location: location.trim(),
        raw_text: rawText.trim(),
      });

      if (pendingFiles.length > 0) {
        await api.uploadPhotosBatch(pendingFiles, {
          missionId: missionId || null,
          fieldNoteId: createdNote.id,
          subSection: 'terrain',
        });
      }

      setTitle('');
      setLocation('');
      setRawText('');
      setPendingFiles([]);
      if (fileInputRef.current) fileInputRef.current.value = '';

      setSuccessMsg(
        missionId
          ? `Capture enregistrée dans ${selectedMission?.code || 'le dossier'} (${pendingFiles.length} photo(s)).`
          : `Capture enregistrée dans la Boîte de réception terrain (${pendingFiles.length} photo(s)).`
      );
      await loadInbox();
      await onDataChanged();
    } catch (err: any) {
      setErrorMsg(err?.message || "Erreur lors de l'enregistrement terrain.");
    } finally {
      setSaving(false);
    }
  };

  const handleAssignInboxNote = async (noteId: string) => {
    const targetMissionId = assignMissionMap[noteId];
    if (!targetMissionId) return;
    setAssigningId(noteId);
    setErrorMsg(null);
    try {
      await api.updateFieldNote(noteId, { mission_id: targetMissionId });
      await loadInbox();
      await onDataChanged();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Impossible de rattacher cette note.');
    } finally {
      setAssigningId(null);
    }
  };

  const handleDeleteInboxNote = async (noteId: string) => {
    await api.deleteFieldNote(noteId);
    await loadInbox();
    await onDataChanged();
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4">
      <div className="bg-white w-full sm:max-w-2xl h-[95dvh] sm:h-auto sm:max-h-[90vh] rounded-t-3xl sm:rounded-2xl shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 bg-[#0f3854] text-white shrink-0">
          <div className="flex items-center space-x-2">
            <Camera className="w-5 h-5 text-sky-200" />
            <div>
              <h2 className="text-sm font-extrabold">Capture Express Terrain</h2>
              <p className="text-[11px] text-sky-100">Dictée vocale + rafale photos iPhone (15 s)</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-white/15 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Tabs */}
        <div className="flex border-b border-slate-200 bg-slate-50 px-4 pt-2 gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setTab('capture')}
            className={`px-3 py-2 text-xs font-bold rounded-t-xl border-b-2 cursor-pointer ${
              tab === 'capture'
                ? 'border-[#0f3854] text-[#0f3854] bg-white'
                : 'border-transparent text-slate-600'
            }`}
          >
            Nouvelle capture
          </button>
          <button
            type="button"
            onClick={() => {
              setTab('inbox');
              loadInbox();
            }}
            className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-bold rounded-t-xl border-b-2 cursor-pointer ${
              tab === 'inbox'
                ? 'border-[#0f3854] text-[#0f3854] bg-white'
                : 'border-transparent text-slate-600'
            }`}
          >
            <Inbox className="w-3.5 h-3.5" />
            <span>Boîte de réception ({inboxNotes.length})</span>
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {errorMsg && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800 flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {successMsg && (
            <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 flex items-center gap-2">
              <Check className="w-4 h-4 text-emerald-700 shrink-0" />
              <span>{successMsg}</span>
            </div>
          )}

          {tab === 'capture' ? (
            <form onSubmit={handleSaveCapture} className="space-y-4">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Dossier (optionnel — laissez en Boîte de réception si vous classez plus tard)
                </label>
                <select
                  value={missionId}
                  onChange={(e) => setMissionId(e.target.value)}
                  className="w-full text-xs border border-slate-200 rounded-xl px-3 py-2.5 bg-slate-50 font-medium"
                >
                  <option value="">📥 Boîte de réception terrain (à classer plus tard)</option>
                  {activeMissions.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.code} — {m.title} ({m.insurance_client})
                    </option>
                  ))}
                </select>
              </div>

              {/* Gros boutons terrain iPhone */}
              <div className="grid grid-cols-2 gap-3">
                {!isRecording ? (
                  <button
                    type="button"
                    onClick={startRecording}
                    disabled={transcribing}
                    className="flex flex-col items-center justify-center gap-1.5 py-4 px-3 rounded-2xl bg-rose-50 hover:bg-rose-100 border-2 border-rose-200 text-rose-800 font-bold text-xs cursor-pointer disabled:opacity-50"
                  >
                    {transcribing ? <Loader2 className="w-6 h-6 animate-spin" /> : <Mic className="w-6 h-6" />}
                    <span>{transcribing ? 'Transcription…' : 'Dicter mes notes'}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={stopRecording}
                    className="flex flex-col items-center justify-center gap-1.5 py-4 px-3 rounded-2xl bg-rose-600 text-white font-bold text-xs animate-pulse cursor-pointer"
                  >
                    <Square className="w-6 h-6" />
                    <span>Arrêter la dictée</span>
                  </button>
                )}

                <label className="flex flex-col items-center justify-center gap-1.5 py-4 px-3 rounded-2xl bg-sky-50 hover:bg-sky-100 border-2 border-sky-200 text-[#0f3854] font-bold text-xs cursor-pointer text-center">
                  <Camera className="w-6 h-6" />
                  <span>
                    {pendingFiles.length > 0
                      ? `${pendingFiles.length} photo(s) prête(s)`
                      : 'Prendre / choisir photos'}
                  </span>
                  <input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    accept="image/*"
                    onChange={(e) => {
                      const list = Array.from(e.target.files || []);
                      if (list.length > 0) setPendingFiles((prev) => [...prev, ...list]);
                    }}
                    className="hidden"
                  />
                </label>
              </div>

              {pendingFiles.length > 0 && (
                <div className="flex flex-wrap gap-1.5 bg-slate-50 border border-slate-200 rounded-xl p-2.5">
                  {pendingFiles.map((f, i) => (
                    <span key={i} className="inline-flex items-center gap-1 px-2 py-1 bg-white border border-slate-200 rounded-lg text-[11px]">
                      <span className="truncate max-w-[140px]">{f.name}</span>
                      <button
                        type="button"
                        onClick={() => setPendingFiles((prev) => prev.filter((_, idx) => idx !== i))}
                        className="text-slate-400 hover:text-rose-600 cursor-pointer"
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <input
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Titre rapide (optionnel)"
                  className="text-xs border border-slate-200 rounded-xl px-3 py-2 bg-slate-50 focus:bg-white"
                />
                <div className="flex gap-2">
                  <input
                    type="date"
                    value={visitDate}
                    onChange={(e) => setVisitDate(e.target.value)}
                    className="text-xs border border-slate-200 rounded-xl px-2.5 py-2 bg-slate-50 font-mono"
                  />
                  <input
                    type="text"
                    value={location}
                    onChange={(e) => setLocation(e.target.value)}
                    placeholder="Lieu / Atelier"
                    className="flex-1 text-xs border border-slate-200 rounded-xl px-2.5 py-2 bg-slate-50 focus:bg-white"
                  />
                </div>
              </div>

              <textarea
                rows={4}
                value={rawText}
                onChange={(e) => setRawText(e.target.value)}
                placeholder="Observations dictées ou tapées sur place..."
                className="w-full text-xs border border-slate-200 rounded-xl p-3 bg-slate-50 focus:bg-white"
              />

              <button
                type="submit"
                disabled={saving}
                className="w-full py-3 bg-[#0f3854] hover:bg-[#0b2a40] text-white rounded-2xl text-sm font-extrabold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
              >
                {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
                <span>{saving ? 'Compression & envoi…' : 'Enregistrer la capture terrain'}</span>
              </button>
            </form>
          ) : (
            <div className="space-y-3">
              {loadingInbox ? (
                <p className="text-xs text-slate-500 text-center py-6">Chargement…</p>
              ) : inboxNotes.length === 0 ? (
                <div className="text-center py-8 text-xs text-slate-400 space-y-1">
                  <Inbox className="w-7 h-7 mx-auto text-slate-300" />
                  <p>Aucune capture en attente de classement.</p>
                </div>
              ) : (
                inboxNotes.map((n) => (
                  <div key={n.id} className="rounded-2xl border border-slate-200 p-3.5 space-y-2.5 bg-slate-50/50">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="text-[11px] font-mono font-bold bg-white border border-slate-200 px-2 py-0.5 rounded">
                            {n.visit_date.split('-').reverse().join('/')}
                          </span>
                          <span className="text-xs font-bold text-slate-900">{n.title}</span>
                        </div>
                        {n.raw_text && <p className="text-xs text-slate-700 mt-1.5 whitespace-pre-line">{n.raw_text}</p>}
                      </div>
                      <button
                        type="button"
                        onClick={() => handleDeleteInboxNote(n.id)}
                        className="p-1 text-slate-400 hover:text-rose-600 cursor-pointer"
                        title="Supprimer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>

                    {n.inbox_photos && n.inbox_photos.length > 0 && (
                      <div className="flex flex-wrap gap-2">
                        {n.inbox_photos.map((iph) => (
                          <CloudMediaImg
                            key={iph.id}
                            filename={iph.filename}
                            alt={iph.original_name}
                            className="w-14 h-14 object-cover rounded-lg border border-slate-200"
                          />
                        ))}
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <select
                        value={assignMissionMap[n.id] || ''}
                        onChange={(e) => setAssignMissionMap((prev) => ({ ...prev, [n.id]: e.target.value }))}
                        className="flex-1 min-w-[180px] text-xs border border-slate-200 rounded-xl px-2.5 py-1.5 bg-white"
                      >
                        <option value="">Choisir le dossier cible…</option>
                        {activeMissions.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.code} — {m.title}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        disabled={!assignMissionMap[n.id] || assigningId === n.id}
                        onClick={() => handleAssignInboxNote(n.id)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 bg-[#0f3854] text-white rounded-xl text-xs font-bold cursor-pointer disabled:opacity-40"
                      >
                        <FolderKanban className="w-3.5 h-3.5" />
                        <span>{assigningId === n.id ? 'Rattachement…' : 'Rattacher au dossier'}</span>
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
