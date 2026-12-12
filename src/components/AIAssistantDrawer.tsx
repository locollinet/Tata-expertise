import React, { useState, useRef, useEffect } from 'react';
import {
  Bot, Sparkles, Send, X, Copy, Check, RotateCcw, AlertCircle,
  ChevronRight, Camera, Paperclip, FileText, Receipt, FolderPlus,
  ArrowRight, UploadCloud, CheckCircle2, Mic, Square, Radio, Image as ImageIcon,
  Clock, BookOpen, Volume2, Search, Wand2, Download, ExternalLink, RefreshCw, AlertTriangle,
  Calendar, Banknote, Building2
} from 'lucide-react';
import { api } from '../api.js';
import { Mission, DeliverableType, DossierVoletKey } from '@shared/types.js';
import { syncFileToLocalMacFolder, syncComptaFileToMac, getMacSubFolderForEvidence } from '../utils/localFolderSync.js';
import { CloudFileAnchor, CloudMediaImg } from './CloudFileLink.js';
import { uploadFileToCloudStorage, fetchUploadBlobWithCloudFallback, restoreMissingUploadsToServer } from '../utils/storageSync.js';
import { scheduleAutoSyncToFirestore, pushCabinetStateToFirestore } from '../utils/firestoreSync.js';

interface ActionCardData {
  action_type: 'expense' | 'document' | 'new_mission' | 'activity' | 'field_photo' | 'field_note' | 'attendance_sheet' | 'deliverable_draft' | 'report_ai_draft' | 'invoice_payment' | 'mission_deadline';
  confidence: number;
  matched_mission_id?: string | null;
  matched_mission_code?: string | null;
  summary: string;
  filename?: string | null;
  original_filename?: string | null;
  payload: {
    date?: string;
    category?: string;
    label?: string;
    supplier?: string;
    amount_ht?: number;
    vat_rate?: number;
    vat_amount?: number;
    total_ttc?: number;
    notes?: string;
    quantity?: number;
    unit_price?: number;
    document_title?: string;
    document_category?: string;
    deadline?: string;
    due_date?: string;
    deadline_type?: string;
    invoice_id?: string | null;
    invoice_number?: string;
    client_name?: string;
    remaining_ttc?: number;
    paid_amount?: number;
    payment_date?: string;
    payment_method?: string;
    payer_name?: string;
    caption?: string;
    section?: string;
    hours?: number;
    attendees?: Array<{ name: string; role: string; organization: string; email?: string }>;
    deliverable_type?: DeliverableType;
    recipient_name?: string;
    meeting_date?: string;
    meeting_time?: string;
    meeting_place?: string;
    new_mission_title?: string;
    new_mission_case_reference?: string;
    new_mission_client?: string;
    new_mission_insured?: string;
    new_mission_court?: string;
    section_facts?: string;
    section_observations?: string;
    section_analysis?: string;
    section_conclusions?: string;
    missing_points?: string[];
    suggested_clauses?: Array<{ title: string; content: string }>;
    extra_instructions?: string;
    draft_ready?: boolean;
    draft_model?: string;
    used_counts?: { notes: number; photos: number; documents: number; knowledge: number };
    used_photo_ids?: string[];
    had_preselected_photos?: boolean;
    actual_cost_ttc?: number | null;
    sncf_discount_applied?: boolean;
  };
  committed?: boolean;
  committedMessage?: string;
  cancelled?: boolean;
}

interface Message {
  id: string;
  sender: 'user' | 'assistant';
  text: string;
  timestamp: string;
  model?: string;
  hasKey?: boolean;
  isError?: boolean;
  retryable?: boolean;
  retryPrompt?: string;
  attachedFile?: { name: string; size: number; url?: string };
  sourceDocument?: { filename: string; original_name: string; mime_type?: string; size?: number };
  actionCard?: ActionCardData;
  actionCards?: ActionCardData[];
  batchCommitted?: boolean;
  batchCommittedMessage?: string;
  batchCancelled?: boolean;
}

interface AIAssistantDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  selectedMissionId?: string | null;
  missions?: Mission[];
  onNavigateToMission?: (codeOrId: string, volet?: DossierVoletKey) => void;
  onOpenCreateMissionWithData?: (data: any) => void;
  onRefreshData?: () => void;
}

export const AIAssistantDrawer: React.FC<AIAssistantDrawerProps> = ({
  isOpen,
  onClose,
  selectedMissionId,
  missions = [],
  onNavigateToMission,
  onOpenCreateMissionWithData,
  onRefreshData,
}) => {
  const currentMission = selectedMissionId
    ? missions.find((m) => m.id === selectedMissionId)
    : null;

  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [submittingActionId, setSubmittingActionId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [filePreview, setFilePreview] = useState<string | null>(null);
  const [activeChatFile, setActiveChatFile] = useState<{
    filename: string;
    original_name: string;
    mime_type: string;
    size: number;
  } | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [cardMissionSearch, setCardMissionSearch] = useState<Record<string, string>>({});

  // Audio Recording State
  const [isRecording, setIsRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const recordingTimerRef = useRef<any>(null);
  const recordingCancelledRef = useRef(false);
  const handleSendRef = useRef<((textToSend?: string, fileOverride?: File) => Promise<void>) | null>(null);

  const [messages, setMessages] = useState<Message[]>([
    {
      id: 'welcome',
      sender: 'assistant',
      text: `Bonjour Valentine. Je suis **Rocco**, connecté en direct à vos dossiers, factures et compta mensuelle.\n* 🎙️ **Tout saisir sans naviguer** (micro ou texte) : pointages (1 ou plusieurs dossiers, répartition 50/50), frais dossier ou **frais cabinet** (SNCF -30 % géré), **encaissements de factures** et **échéances**.\n* ✍️ **Co-rédiger un rapport IA** : demandez *"Rédige le rapport de constatations sur [dossier]"* (notes terrain + photos + pièces + Bibliothèque VP).\n* 🧾 **Suivi facturation & compta** : paliers atteints, impayés & relances prêtes à copier, brouillons en attente, justificatifs manquants et synthèse mensuelle.`,
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    },
  ]);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const pendingIngestFilesRef = useRef<Map<string, File>>(new Map());

  // Microphone recording handlers
  const startRecording = async () => {
    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error("Enregistrement audio non supporté sur ce navigateur.");
      }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      let options: MediaRecorderOptions | undefined = undefined;
      if (typeof MediaRecorder.isTypeSupported === 'function') {
        if (MediaRecorder.isTypeSupported('audio/webm;codecs=opus')) {
          options = { mimeType: 'audio/webm;codecs=opus' };
        } else if (MediaRecorder.isTypeSupported('audio/webm')) {
          options = { mimeType: 'audio/webm' };
        } else if (MediaRecorder.isTypeSupported('audio/mp4')) {
          options = { mimeType: 'audio/mp4' };
        }
      }
      const mediaRecorder = options ? new MediaRecorder(stream, options) : new MediaRecorder(stream);
      mediaRecorderRef.current = mediaRecorder;
      audioChunksRef.current = [];
      recordingCancelledRef.current = false;

      mediaRecorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) {
          audioChunksRef.current.push(e.data);
        }
      };

      mediaRecorder.onstop = () => {
        stream.getTracks().forEach((track) => track.stop());
        if (recordingCancelledRef.current) {
          recordingCancelledRef.current = false;
          audioChunksRef.current = [];
          return;
        }
        const actualMime = mediaRecorder.mimeType || (audioChunksRef.current[0]?.type) || 'audio/webm';
        const isMp4 = actualMime.includes('mp4') || actualMime.includes('aac');
        const finalType = isMp4 ? 'audio/m4a' : (actualMime.includes('ogg') ? 'audio/ogg' : 'audio/webm');
        const ext = isMp4 ? 'm4a' : (actualMime.includes('ogg') ? 'ogg' : 'webm');
        const audioBlob = new Blob(audioChunksRef.current, { type: finalType });
        audioChunksRef.current = [];
        if (audioBlob.size > 500) {
          const audioFile = new File([audioBlob], `note_vocale_${Date.now()}.${ext}`, { type: finalType });
          void handleSendRef.current?.(undefined, audioFile);
        }
      };

      mediaRecorder.start(250);
      setIsRecording(true);
      setRecordingSeconds(0);
      recordingTimerRef.current = setInterval(() => {
        setRecordingSeconds((prev) => prev + 1);
      }, 1000);
    } catch (err: any) {
      console.warn("Microphone access error :", err);
      setMessages((prev) => [
        ...prev,
        {
          id: `warn-${Date.now()}`,
          sender: 'assistant',
          text: "⚠️ Impossible d'accéder au micro. Veuillez autoriser le microphone dans votre navigateur ou déposer un fichier audio (.mp3, .m4a, .wav).",
          timestamp: new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }),
        },
      ]);
    }
  };

  const stopRecording = () => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    }
    if (recordingTimerRef.current) {
      clearInterval(recordingTimerRef.current);
      recordingTimerRef.current = null;
    }
    setIsRecording(false);
  };

  const cancelRecording = () => {
    recordingCancelledRef.current = true;
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    }
    audioChunksRef.current = [];
    if (recordingTimerRef.current) {
      clearInterval(recordingTimerRef.current);
      recordingTimerRef.current = null;
    }
    setIsRecording(false);
    setRecordingSeconds(0);
  };

  useEffect(() => {
    if (isOpen) {
      setTimeout(() => inputRef.current?.focus(), 150);
      const handleKeyDown = (e: KeyboardEvent) => {
        if (e.key === 'Escape') onClose();
      };
      window.addEventListener('keydown', handleKeyDown);
      return () => window.removeEventListener('keydown', handleKeyDown);
    }
  }, [isOpen, onClose]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, loading, selectedFile, isRecording]);

  // Clean preview blob URL on unmount or file change
  useEffect(() => {
    return () => {
      if (filePreview && filePreview.startsWith('blob:')) {
        URL.revokeObjectURL(filePreview);
      }
      if (recordingTimerRef.current) {
        clearInterval(recordingTimerRef.current);
      }
    };
  }, [filePreview]);

  if (!isOpen) return null;

  // Client-side lightweight image compression (turns 5MB phone photos into ~250KB in 50ms)
  const compressImageIfNeeded = async (file: File): Promise<File> => {
    if (!file.type.startsWith('image/') || file.size < 400 * 1024) {
      return file;
    }
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = (e) => {
        const img = new Image();
        img.onload = () => {
          const canvas = document.createElement('canvas');
          let width = img.width;
          let height = img.height;
          const MAX = 1600;
          if (width > MAX || height > MAX) {
            if (width > height) {
              height = Math.round((height * MAX) / width);
              width = MAX;
            } else {
              width = Math.round((width * MAX) / height);
              height = MAX;
            }
          }
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.drawImage(img, 0, 0, width, height);
            canvas.toBlob(
              (blob) => {
                if (blob && blob.size < file.size) {
                  resolve(new File([blob], file.name.replace(/\.[^.]+$/, '.jpg'), { type: 'image/jpeg' }));
                } else {
                  resolve(file);
                }
              },
              'image/jpeg',
              0.85
            );
          } else {
            resolve(file);
          }
        };
        img.onerror = () => resolve(file);
        img.src = e.target?.result as string;
      };
      reader.onerror = () => resolve(file);
      reader.readAsDataURL(file);
    });
  };

  const handleFilePicked = async (file: File) => {
    if (file.size > 10 * 1024 * 1024) {
      setMessages((prev) => [
        ...prev,
        {
          id: `warn-${Date.now()}`,
          sender: 'assistant',
          text: "⚠️ Le fichier sélectionné dépasse le plafond de 10 Mo. Merci de déposer une pièce plus compacte.",
          timestamp: new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }),
        },
      ]);
      return;
    }
    const processed = await compressImageIfNeeded(file);
    setSelectedFile(processed);
    if (processed.type.startsWith('image/')) {
      setFilePreview(URL.createObjectURL(processed));
    } else {
      setFilePreview(null);
    }
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      handleFilePicked(e.dataTransfer.files[0]);
    }
  };

  const handleSend = async (textToSend?: string, fileOverride?: File) => {
    const query = (textToSend || input).trim();
    const fileToUpload = fileOverride ?? selectedFile;
    if ((!query && !fileToUpload) || loading) return;

    const isVoiceUpload = Boolean(
      fileToUpload &&
      (fileToUpload.name.startsWith('note_vocale_') ||
        fileToUpload.type.startsWith('audio/') ||
        /\.(webm|m4a|mp3|wav|ogg|aac)$/i.test(fileToUpload.name))
    );
    const userMsgId = `u-${Date.now()}`;
    const userMsg: Message = {
      id: userMsgId,
      sender: 'user',
      text: query || (isVoiceUpload ? '🎙️ Note vocale envoyée' : (fileToUpload ? `Justificatif transmis : ${fileToUpload.name}` : '')),
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      attachedFile: fileToUpload ? {
        name: fileToUpload.name,
        size: fileToUpload.size,
        url: !fileOverride ? (filePreview || undefined) : undefined,
      } : undefined,
    };

    setMessages((prev) => [...prev, userMsg]);
    setInput('');
    setSelectedFile(null);
    setFilePreview(null);
    setLoading(true);

    const isDirectActionCommand = (text: string): boolean => {
      const t = text.trim().toLowerCase();
      if (!t) return false;
      const hasActionVerb = /\b(pointe|pointer|ajoute|ajouter|rajoute|rajouter|enregistre|enregistrer|saisis|saisir|note|noter|mets|mettre|cr[eé]e|cr[eé]er|inscris|inscrire|d[eé]clare|d[eé]clarer|r[eé]partis|r[eé]partir|partage|partager|planifie|planifier|programme|programmer|marque|marquer|encaisse|encaisser)\b/i.test(t)
        || /\bj[' ]?ai\s+(?:pass[eé]|travaill[eé]|fait|boss[eé]|eu|point[eé]|pay[eé]|re[cç]u)\b/i.test(t);
      // Never intercept analytical questions, summaries, lists, or table requests
      const isInfoQuery = /\b(quel|quels|quelle|quelles|combien|tableau|liste|lister|r[eé]cap|r[eé]sum[eé]|historique|affiche|montre|donne|fais-moi\s+le\s+point|o[uù]\s+(?:en\s+est|j[' ]?en\s+suis)|comment|pourquoi|quand|est-ce\s+que|manque[- ]?t[- ]?il|complet)\b/i.test(t);
      if (isInfoQuery) return false;
      if (!hasActionVerb && (t.includes('?') || /\b(dernier|derni[eè]re|derniers)\b/i.test(t))) {
        return false;
      }

      const hasHoursOrPointage = /\b(\d+(?:[.,]\d+)?\s*(?:h(?:\d{2})?|heures?|min|minutes?|mn)|demi[- ]?heure|quart\s+d[' ]?heure|pointage|vacation)\b/i.test(t);
      const hasEuroAmount = /\b\d+(?:[\s\u00a0]\d{3})*(?:[.,]\d+)?\s*(?:€|eur|euros?)\b/i.test(t);
      const hasExpenseAmount = hasEuroAmount
        && /\b(train|sncf|tgv|avion|vol|air\s*france|transport|m[eé]tro|tram|bus|ratp|navigo|p[eé]age|h[oô]tel|repas|resto|restaurant|taxi|uber|vtc|parking|location|frais|d[eé]bours|billet|nuit|d[eé]jeuner|d[iî]ner|t[eé]l[eé]phone|orange|sfr|free|loyer|comptable|amazon|fourniture|abonnement|cabinet|entreprise|logiciel|ovh|assurance|carte\s+sncf)\b/i.test(t);
      const hasKmExpense = /\b\d+(?:[.,]\d+)?\s*(?:km|kilom[eè]tres?)\b/i.test(t);
      const hasMissionCodeHint = /\b(?:vp|sd)?20\d{2}[a-z0-9-]{2,8}\b/i.test(t) || /\b(?:bf|er|tt)\d{2}\b/i.test(t);
      const hasInvoiceNumberHint = /\b20\d{2}-\d{2,4}\b/.test(t);
      const hasSurDossierHint = /\bsur\s+(?:le\s+dossier\s+)?[a-z0-9]/i.test(t);
      const hasCabinetHint = /\b(cabinet|frais\s+g[eé]n[eé]raux|hors\s+dossier|entreprise)\b/i.test(t);

      const hasInvoicePayment =
        /(?:^|\s)(?:virement\s+re[cç]u|paiement\s+re[cç]u|r[eè]glement\s+re[cç]u|acompte\s+re[cç]u|ch[eè]que\s+re[cç]u)(?:$|\s|[,.:;!?])/i.test(t) ||
        (/\b(facture|note\s+d[' ]?honoraires)\b/i.test(t) &&
          /(?:^|\s)(?:pay[eé]e?s?|sold[eé]e?s?|r[eé]gl[eé]e?s?|encaiss[eé]e?s?|virement|re[cç]u)(?:$|\s|[,.:;!?])/i.test(t)) ||
        (/(?:^|\s)(?:encaisse|encaiss[eé]e?s?)(?:$|\s|[,.:;!?])/i.test(t) && hasEuroAmount) ||
        (/(?:^|\s)re[cç]u(?:$|\s|[,.:;!?])/i.test(t) && hasInvoiceNumberHint);

      const hasDeadlineAction =
        (hasActionVerb || hasMissionCodeHint || hasSurDossierHint) &&
        /(?:^|\s)(?:[eé]ch[eé]ances?|d[eé]lais?|date\s+limite|rappels?|retour\s+de\s+dire|d[eé]p[oô]t\s+(?:du\s+)?rapport)(?:$|\s|[,.:;!?])/i.test(t) &&
        /\b(\d{1,2}\s*(?:\/|-|\s+(?:janv|f[eé]v|mars|avr|mai|juin|juil|ao[uû]t|sept|oct|nov|d[eé]c))|20\d{2}-\d{2}-\d{2}|demain|lundi|mardi|mercredi|jeudi|vendredi|semaine\s+prochaine|dans\s+\d+\s+jours?)\b/i.test(t);

      const isPointage = (hasActionVerb && hasHoursOrPointage) || (hasMissionCodeHint && hasHoursOrPointage) || (hasHoursOrPointage && hasSurDossierHint);
      const isExpense = (hasKmExpense && (hasActionVerb || hasMissionCodeHint || hasSurDossierHint))
        || (hasExpenseAmount && (hasActionVerb || hasMissionCodeHint || hasSurDossierHint || hasCabinetHint));
      return isPointage || isExpense || hasInvoicePayment || hasDeadlineAction;
    };

    const isDocumentAnalysisQuestion = (text: string): boolean => {
      const t = text.trim().toLowerCase();
      if (!t) return false;
      const isExplicitFilingOrExpense = /\b(classe|classer|range|ranger|archive|archiver|pointe|pointer|note\s+de\s+frais|enregistre\s+(?:ce|le|la|un|une)|ajoute\s+(?:ce|le|la|un|une)\s+(?:frais|re[cç]u|photo|pi[eè]ce)|feuille\s+d[' ]?[eé]margement|nouveau\s+dossier|cr[eé]e\s+le\s+dossier)\b/i.test(t);
      if (isExplicitFilingOrExpense) return false;
      return (
        t.includes('?') ||
        /\b(comprends?|comprendre|[eé]clair|analys|d[eé]cortiqu|expliqu|r[eé]sum|synth[eè]s|synth[eé]tis|lis\b|lire\b|vois\b|qu[' ]?est-ce|c[' ]?est\s+quoi|d[eé]taill|chronologi|tradui|extrai|compar|v[eé]rifi|dis-moi|que\s+dit|que\s+contient|points?\s+cl[eé]s?|m[' ]?aider|aide-moi)\b/i.test(t)
      );
    };

    const detectReportDraftIntent = (
      rawText: string
    ): {
      deliverableType: 'constatations' | 'note_technique' | 'note_situation' | 'rapport_ead';
      mission: Mission | null;
      extraInstructions: string;
    } | null => {
      const t = rawText.trim();
      if (!t) return null;
      const low = t.toLowerCase();
      // Never intercept pointages, expenses, or pure status/counting questions without an explicit drafting verb
      if (isDirectActionCommand(t)) return null;
      const hasDraftVerb =
        /\b(r[eé]dige|r[eé]diger|co[- ]?r[eé]dige|co[- ]?r[eé]diger|pr[eé]pare|pr[eé]parer|g[eé]n[eè]re|g[eé]n[eé]rer|[eé]cris|[eé]crire|lance\s+(?:la\s+)?r[eé]daction|fais[- ]?moi\s+(?:le|un|une|la)\s+(?:rapport|brouillon|note)|brouillon\s+(?:du|de|d[' ]))\b/i.test(low);
      const hasReportNoun =
        /\b(rapport(?:\s+d[' ]?ead|\s+de\s+constatations|\s+technique)?|constatations?|note\s+technique|note\s+de\s+situation|\bead\b|livrable\s+word)\b/i.test(low);
      if (!hasDraftVerb || !hasReportNoun) return null;

      let deliverableType: 'constatations' | 'note_technique' | 'note_situation' | 'rapport_ead' = 'constatations';
      if (/\bnote\s+technique\b/i.test(low)) deliverableType = 'note_technique';
      else if (/\bnote\s+de\s+situation\b/i.test(low)) deliverableType = 'note_situation';
      else if (/\b(?:rapport\s+d[' ]?)?ead\b|expertise\s+[àa]\s+distance/i.test(low)) deliverableType = 'rapport_ead';
      else if (/\bconstatations?\b/i.test(low)) deliverableType = 'constatations';

      // Try to resolve the target mission from explicit code, suffix, case_reference, title or client
      let matched: Mission | null = null;
      for (const ms of missions) {
        if (ms.code && low.includes(ms.code.toLowerCase())) {
          matched = ms;
          break;
        }
        if (ms.case_reference && ms.case_reference.length >= 4 && low.includes(ms.case_reference.toLowerCase())) {
          matched = ms;
          break;
        }
      }
      if (!matched) {
        // Match trailing digits/code after "dossier", "sur", "pour", "n°", "#"
        const codeHintMatch = low.match(/(?:dossier|sur|pour|du|n[°o]|#)\s+(?:le\s+)?([a-z]{0,4}\d{3,6}[a-z0-9-]*)/i);
        if (codeHintMatch?.[1]) {
          const needle = codeHintMatch[1].toLowerCase();
          matched =
            missions.find((ms) => ms.code.toLowerCase().endsWith(needle) || ms.code.toLowerCase().includes(needle)) ||
            null;
        }
      }
      if (!matched) {
        // Fallback: match by distinctive client / insured / title word (>= 5 chars)
        const stopWords = new Set(['rapport', 'constatations', 'constatation', 'technique', 'situation', 'dossier', 'redige', 'rédige', 'prepare', 'prépare', 'brouillon', 'genere', 'génère', 'notes', 'photos', 'pieces', 'pièces', 'mission', 'expertise']);
        const tokens = low.replace(/[^a-z0-9àâäéèêëïîôöùûüç-]+/gi, ' ').split(/\s+/).filter((w) => w.length >= 5 && !stopWords.has(w));
        for (const tok of tokens) {
          const hit = missions.find(
            (ms) =>
              ms.title.toLowerCase().includes(tok) ||
              (ms.insurance_client || '').toLowerCase().includes(tok) ||
              (ms.insured_party || '').toLowerCase().includes(tok)
          );
          if (hit) {
            matched = hit;
            break;
          }
        }
      }
      if (!matched && selectedMissionId) {
        matched = missions.find((ms) => ms.id === selectedMissionId) || null;
      }

      return {
        deliverableType,
        mission: matched,
        extraInstructions: t,
      };
    };

    const buildRoccoAiReportDraftCard = async (
      targetMission: Mission,
      deliverableType: 'constatations' | 'note_technique' | 'note_situation' | 'rapport_ead',
      extraInstructions: string
    ): Promise<ActionCardData> => {
      const fullMission = await api.getMission(targetMission.id);
      const fieldNotes = Array.isArray(fullMission.field_notes) ? fullMission.field_notes : [];
      const photos = Array.isArray(fullMission.photos) ? fullMission.photos : [];
      const documents = Array.isArray(fullMission.documents) ? fullMission.documents : [];

      const preselectedPhotos = photos.filter((p: any) => p.is_selected_for_report === 1);
      const chosenPhotos = (preselectedPhotos.length > 0 ? preselectedPhotos : photos).slice(0, 12);
      const chosenNotes = fieldNotes.slice(0, 12);
      const chosenDocs = documents.slice(0, 6);

      const restoreFilenames = [
        ...chosenPhotos.map((p: any) => p.filename).filter(Boolean),
        ...chosenDocs.map((d: any) => d.filename).filter(Boolean),
      ];

      const draftRes = await api.aiDraftMissionReport(
        targetMission.id,
        {
          deliverable_type: deliverableType,
          field_note_ids: chosenNotes.map((n: any) => n.id),
          photo_ids: chosenPhotos.map((p: any) => p.id),
          document_ids: chosenDocs.map((d: any) => d.id),
          extra_instructions: extraInstructions,
        },
        restoreFilenames
      );

      return {
        action_type: 'report_ai_draft',
        confidence: 0.96,
        matched_mission_id: targetMission.id,
        matched_mission_code: targetMission.code,
        summary: `Co-rédaction IA prête pour [${targetMission.code}] ${targetMission.title}`,
        payload: {
          deliverable_type: deliverableType,
          section_facts: draftRes.section_facts || '',
          section_observations: draftRes.section_observations || '',
          section_analysis: draftRes.section_analysis || '',
          section_conclusions: draftRes.section_conclusions || '',
          missing_points: Array.isArray(draftRes.missing_points) ? draftRes.missing_points : [],
          suggested_clauses: Array.isArray(draftRes.suggested_clauses) ? draftRes.suggested_clauses : [],
          extra_instructions: extraInstructions,
          draft_ready: true,
          draft_model: draftRes.model,
          used_counts: {
            notes: chosenNotes.length,
            photos: chosenPhotos.length,
            documents: chosenDocs.length,
            knowledge: Array.isArray(draftRes.suggested_clauses) ? draftRes.suggested_clauses.length : 0,
          },
          used_photo_ids: chosenPhotos.map((p: any) => p.id),
          had_preselected_photos: preselectedPhotos.length > 0,
        },
      };
    };

    const respondWithReportDraft = async (
      intent: {
        deliverableType: 'constatations' | 'note_technique' | 'note_situation' | 'rapport_ead';
        mission: Mission | null;
        extraInstructions: string;
      }
    ) => {
      const deliverableLabels: Record<string, string> = {
        constatations: 'Rapport de constatations',
        note_technique: 'Note technique',
        note_situation: 'Note de situation',
        rapport_ead: "Rapport d'EAD",
      };
      const label = deliverableLabels[intent.deliverableType] || 'Rapport';

      if (!intent.mission) {
        const launcherCard: ActionCardData = {
          action_type: 'report_ai_draft',
          confidence: 0.9,
          matched_mission_id: null,
          matched_mission_code: null,
          summary: `Sélectionnez le dossier pour lancer la co-rédaction (${label})`,
          payload: {
            deliverable_type: intent.deliverableType,
            extra_instructions: intent.extraInstructions,
            draft_ready: false,
          },
        };
        setMessages((prev) => [
          ...prev,
          {
            id: `a-${Date.now()}`,
            sender: 'assistant',
            text: `Je suis prêt à co-rédiger votre **${label}** avec les notes terrain, photos, pièces du dossier et votre Bibliothèque VP. Choisissez le dossier ci-dessous puis cliquez sur **Lancer la co-rédaction IA** :`,
            timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
            model: 'Rocco Studio IA',
            hasKey: true,
            actionCard: launcherCard,
          },
        ]);
        return;
      }

      const draftCard = await buildRoccoAiReportDraftCard(
        intent.mission,
        intent.deliverableType,
        intent.extraInstructions
      );
      const counts = draftCard.payload.used_counts;
      setMessages((prev) => [
        ...prev,
        {
          id: `a-${Date.now()}`,
          sender: 'assistant',
          text: `✍️ Brouillon **${label}** préparé pour **[${intent.mission!.code}] ${intent.mission!.title}** (${counts?.notes || 0} note(s) terrain, ${counts?.photos || 0} photo(s), ${counts?.documents || 0} pièce(s) + Bibliothèque VP). Relisez/ajustez puis ouvrez le Studio Word ou téléchargez le .docx :`,
          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          model: draftCard.payload.draft_model || 'Gemini Studio IA',
          hasKey: true,
          actionCard: draftCard,
        },
      ]);
    };

    try {
      const chatHistoryPayload = messages.slice(-6).map((m) => ({
        role: m.sender === 'user' ? 'user' : 'model',
        sender: m.sender,
        text: m.text,
      }));

      // Direct multimodal Q&A when a non-audio document (PDF/image/text) is uploaded with an analysis question
      if (fileToUpload && !isVoiceUpload && isDocumentAnalysisQuestion(query)) {
        const res = await api.askAssistant({
          message: query,
          missionId: selectedMissionId || undefined,
          file: fileToUpload,
          history: chatHistoryPayload,
        });

        if (res.attachedFile?.filename) {
          pendingIngestFilesRef.current.set(res.attachedFile.filename, fileToUpload);
          setActiveChatFile(res.attachedFile);
        }

        if (res.kind === 'error') {
          setMessages((prev) => [
            ...prev,
            {
              id: `err-${Date.now()}`,
              sender: 'assistant',
              text: res.error || res.reply || "Erreur de communication avec Gemini.",
              timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
              model: res.status ? `Gemini ${res.status}` : undefined,
              hasKey: res.hasKey,
              isError: true,
              retryable: res.retryable !== false,
              retryPrompt: query,
            },
          ]);
          return;
        }

        const assistantMsg: Message = {
          id: `a-${Date.now()}`,
          sender: 'assistant',
          text: res.reply,
          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          model: res.model,
          hasKey: res.hasKey,
          sourceDocument: res.attachedFile,
        };
        setMessages((prev) => [...prev, assistantMsg]);
        return;
      }

      if (fileToUpload || isDirectActionCommand(query)) {
        // Multi-modal, voice or direct text-pointage Ingestion via /api/assistant/ingest
        const formData = new FormData();
        if (fileToUpload) formData.append('file', fileToUpload);
        if (query) formData.append('text', query);
        if (selectedMissionId) formData.append('missionId', selectedMissionId);

        const res = await api.ingestDocument(formData);
        if (res.file?.filename && fileToUpload) {
          pendingIngestFilesRef.current.set(res.file.filename, fileToUpload);
        }

        const spokenTranscript = typeof res.transcript === 'string' ? res.transcript.trim() : '';
        if (spokenTranscript && isVoiceUpload && !query) {
          setMessages((prev) =>
            prev.map((m) => (m.id === userMsgId ? { ...m, text: `🎙️ « ${spokenTranscript} »` } : m))
          );
        }

        // Voice or document question -> route seamlessly to conversational chat WITH any uploaded document preserved
        if (res.intent === 'chat_question') {
          const preservedDoc = res.file?.filename
            ? {
                filename: res.file.filename,
                original_name: res.file.original_name || fileToUpload?.name || res.file.filename,
                mime_type: res.file.mime_type || fileToUpload?.type || 'application/pdf',
                size: res.file.size || fileToUpload?.size || 0,
              }
            : activeChatFile;

          if (res.file?.filename && preservedDoc) {
            setActiveChatFile(preservedDoc);
          }

          const chatQuery = spokenTranscript || query || res.summary || 'Fais-moi le point.';
          const voiceDraftIntent = !preservedDoc ? detectReportDraftIntent(chatQuery) : null;
          if (voiceDraftIntent) {
            await respondWithReportDraft(voiceDraftIntent);
            return;
          }

          const chatRes = await api.askAssistant({
            message: chatQuery,
            missionId: selectedMissionId || undefined,
            attachedFiles: preservedDoc ? [preservedDoc] : undefined,
            history: chatHistoryPayload,
          });
          if (chatRes.kind === 'error') {
            setMessages((prev) => [
              ...prev,
              {
                id: `err-${Date.now()}`,
                sender: 'assistant',
                text: chatRes.error || chatRes.reply || "Erreur de communication avec Gemini.",
                timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
                model: chatRes.status ? `Gemini ${chatRes.status}` : undefined,
                hasKey: chatRes.hasKey,
                isError: true,
                retryable: chatRes.retryable !== false,
                retryPrompt: chatQuery,
              },
            ]);
            return;
          }
          const assistantMsg: Message = {
            id: `a-${Date.now()}`,
            sender: 'assistant',
            text: chatRes.reply,
            timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
            model: chatRes.model,
            hasKey: chatRes.hasKey,
            sourceDocument: chatRes.attachedFile || preservedDoc || undefined,
          };
          setMessages((prev) => [...prev, assistantMsg]);
          return;
        }

        // Honest audio error (never show a fabricated 2h card when audio could not be transcribed)
        if (res.intent === 'audio_error') {
          setMessages((prev) => [
            ...prev,
            {
              id: `a-${Date.now()}`,
              sender: 'assistant',
              text: res.summary || "⚠️ Je n'ai pas réussi à écouter cette note vocale. Réessayez ou tapez votre demande.",
              timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
              model: res.model,
            },
          ]);
          return;
        }

        const rawList: any[] =
          Array.isArray(res.actions) && res.actions.length > 0
            ? res.actions
            : res.action
            ? [res.action]
            : [];

        // If voice/ingest classified a report deliverable (constatations / note technique / situation / EAD), upgrade straight into full AI co-drafting
        const firstRaw = rawList.length === 1 ? rawList[0] : null;
        const aiDraftableTypes = new Set(['constatations', 'note_technique', 'note_situation', 'rapport_ead']);
        if (
          firstRaw &&
          firstRaw.action_type === 'deliverable_draft' &&
          aiDraftableTypes.has(firstRaw.payload?.deliverable_type)
        ) {
          const targetId = firstRaw.matched_mission_id || selectedMissionId || null;
          const targetMission = targetId ? missions.find((ms) => ms.id === targetId) || null : null;
          await respondWithReportDraft({
            deliverableType: firstRaw.payload.deliverable_type,
            mission: targetMission,
            extraInstructions: spokenTranscript || query || firstRaw.summary || '',
          });
          return;
        }

        const mapRawToCard = (act: any): ActionCardData => {
          const defMissionId =
            act.action_type === 'invoice_payment'
              ? (act.matched_mission_id || null)
              : (act.matched_mission_id || selectedMissionId || null);
          const defMissionCode =
            act.matched_mission_code ||
            (defMissionId === 'CABINET' ? 'CABINET' : missions.find(m => m.id === defMissionId)?.code || null);
          return {
            action_type: act.action_type,
            confidence: act.confidence ?? 0.9,
            matched_mission_id: defMissionId,
            matched_mission_code: defMissionCode,
            summary: act.summary || '',
            filename: res.file?.filename,
            original_filename: res.file?.original_name,
            payload: act.payload || {},
          };
        };

        const mappedCards = rawList.map(mapRawToCard);
        const isMulti = mappedCards.length > 1;
        const primary = mappedCards[0];

        const assistantMsg: Message = {
          id: `a-${Date.now()}`,
          sender: 'assistant',
          text: isMulti
            ? (res.summary || `${mappedCards.length} actions préparées — vérifiez puis validez en 1 clic :`)
            : (primary?.summary || res.summary || "Action préparée — vérifiez puis validez :"),
          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          model: res.model,
          hasKey: true,
          actionCard: !isMulti ? primary : undefined,
          actionCards: isMulti ? mappedCards : undefined,
        };

        setMessages((prev) => [...prev, assistantMsg]);
      } else {
        // Direct AI Report Co-Drafting tool when Valentine asks Rocco to draft a report/note
        const reportDraftIntent = detectReportDraftIntent(query);
        if (reportDraftIntent) {
          await respondWithReportDraft(reportDraftIntent);
          return;
        }

        // Standard conversational chat (preserves activeChatFile in context across follow-up turns)
        const res = await api.askAssistant({
          message: query,
          missionId: selectedMissionId || undefined,
          attachedFiles: activeChatFile ? [activeChatFile] : undefined,
          history: chatHistoryPayload,
        });

        if (res.kind === 'error') {
          setMessages((prev) => [
            ...prev,
            {
              id: `err-${Date.now()}`,
              sender: 'assistant',
              text: res.error || res.reply || "Erreur de communication avec Gemini.",
              timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
              model: res.status ? `Gemini ${res.status}` : undefined,
              hasKey: res.hasKey,
              isError: true,
              retryable: res.retryable !== false,
              retryPrompt: query,
            },
          ]);
          return;
        }

        const assistantMsg: Message = {
          id: `a-${Date.now()}`,
          sender: 'assistant',
          text: res.reply,
          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          model: res.model,
          hasKey: res.hasKey,
          sourceDocument: res.attachedFile || activeChatFile || undefined,
        };

        setMessages((prev) => [...prev, assistantMsg]);
      }
    } catch (err: any) {
      setMessages((prev) => [
        ...prev,
        {
          id: `err-${Date.now()}`,
          sender: 'assistant',
          text: err.message || "Impossible de contacter l'assistant.",
          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          isError: true,
          retryable: true,
          retryPrompt: !fileToUpload && query ? query : undefined,
        },
      ]);
    } finally {
      setLoading(false);
    }
  };
  handleSendRef.current = handleSend;

  const handleCommitAction = async (msgId: string, actionCard: ActionCardData) => {
    setSubmittingActionId(msgId);
    try {
      const res = await api.commitAssistantAction({
        action_type: actionCard.action_type,
        mission_id: actionCard.matched_mission_id,
        payload: actionCard.payload,
        filename: actionCard.filename,
        original_name: actionCard.original_filename,
      });

      let cloudSuffix = '';
      if (actionCard.filename) {
        try {
          const pickedFile = pendingIngestFilesRef.current.get(actionCard.filename);
          const blob = pickedFile || (await fetchUploadBlobWithCloudFallback(actionCard.filename));
          if (pickedFile) {
            await uploadFileToCloudStorage(actionCard.filename, pickedFile, {
              originalName: actionCard.original_filename || pickedFile.name,
              missionCode: actionCard.matched_mission_code || res.mission_code,
            });
            pendingIngestFilesRef.current.delete(actionCard.filename);
          }
          if (blob) {
            const safeName = actionCard.original_filename || actionCard.filename;
            const missionCode = actionCard.matched_mission_code || res.mission_code || 'Cabinet_VP';

            if (actionCard.action_type === 'expense') {
              const month = (actionCard.payload?.date || new Date().toISOString()).slice(0, 7);
              await syncComptaFileToMac({
                month,
                subFolder: 'Justificatifs',
                fileName: `${actionCard.payload?.date || month}_${missionCode}_${safeName}`,
                data: blob,
                nativeOnly: true,
              });
            } else {
              const targetSub = getMacSubFolderForEvidence({
                category: actionCard.payload?.category || (actionCard.action_type === 'field_photo' ? 'photo_terrain' : 'autre'),
                fileName: safeName,
              });
              await syncFileToLocalMacFolder({
                missionCode,
                subFolder: targetSub,
                fileName: safeName,
                data: blob,
                nativeOnly: true,
              });
            }
          }
        } catch {
          // Ignore optional local Mac folder sync failure
        }
      }

      // Immediate, verified Cloud Firestore persistence so a committed pointage/action is never lost on tab close
      try {
        await pushCabinetStateToFirestore();
        cloudSuffix = ' — Sauvegardé dans le Cloud Firebase ✓';
      } catch {
        cloudSuffix = ' — ⚠️ Enregistré localement, échec sauvegarde Cloud (voir bandeau rouge en haut)';
      }

      setMessages((prev) =>
        prev.map((m) => {
          if (m.id === msgId && m.actionCard) {
            return {
              ...m,
              actionCard: {
                ...m.actionCard,
                committed: true,
                committedMessage: `${res.message}${cloudSuffix}`,
              },
            };
          }
          return m;
        })
      );

      window.dispatchEvent(new CustomEvent('vp-mission-data-updated'));
      onRefreshData?.();
    } catch (err: any) {
      setMessages((prev) => [
        ...prev,
        {
          id: `err-${Date.now()}`,
          sender: 'assistant',
          text: `❌ Erreur lors de l'enregistrement : ${err.message}`,
          timestamp: new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }),
        },
      ]);
    } finally {
      setSubmittingActionId(null);
    }
  };

  const handleCancelAction = (msgId: string) => {
    setMessages((prev) =>
      prev.map((m) => {
        if (m.id === msgId && m.actionCard) {
          return {
            ...m,
            actionCard: {
              ...m.actionCard,
              cancelled: true,
            },
          };
        }
        return m;
      })
    );
  };

  const updateCardMission = (msgId: string, missionId: string) => {
    const found = missionId === 'CABINET' ? null : missions.find((m) => m.id === missionId);
    setMessages((prev) =>
      prev.map((m) => {
        if (m.id === msgId && m.actionCard) {
          return {
            ...m,
            actionCard: {
              ...m.actionCard,
              matched_mission_id: missionId,
              matched_mission_code: missionId === 'CABINET' ? 'CABINET' : (found ? found.code : null),
            },
          };
        }
        return m;
      })
    );
  };

  const updateCardField = (msgId: string, field: string, value: any) => {
    setMessages((prev) =>
      prev.map((m) => {
        if (m.id === msgId && m.actionCard) {
          const newPayload = { ...m.actionCard.payload, [field]: value };
          if (field === 'invoice_number') {
            newPayload.invoice_id = '';
            newPayload.client_name = '';
            newPayload.remaining_ttc = undefined;
          }
          if (field === 'amount_ht' || field === 'vat_rate') {
            const ht = Number(field === 'amount_ht' ? value : newPayload.amount_ht) || 0;
            const rate = Number(field === 'vat_rate' ? value : newPayload.vat_rate) || 0;
            const vat = Math.round(ht * rate * 100) / 100;
            newPayload.vat_amount = vat;
            newPayload.total_ttc = Math.round((ht + vat) * 100) / 100;
          }
          return {
            ...m,
            actionCard: {
              ...m.actionCard,
              payload: newPayload,
            },
          };
        }
        return m;
      })
    );
  };

  const updateBatchCardMission = (msgId: string, cardIdx: number, missionId: string) => {
    const found = missionId === 'CABINET' ? null : missions.find((m) => m.id === missionId);
    setMessages((prev) =>
      prev.map((m) => {
        if (m.id === msgId && Array.isArray(m.actionCards)) {
          const next = m.actionCards.map((c, idx) =>
            idx === cardIdx
              ? {
                  ...c,
                  matched_mission_id: missionId,
                  matched_mission_code: missionId === 'CABINET' ? 'CABINET' : (found ? found.code : null),
                }
              : c
          );
          return { ...m, actionCards: next };
        }
        return m;
      })
    );
  };

  const updateBatchCardField = (msgId: string, cardIdx: number, field: string, value: any) => {
    setMessages((prev) =>
      prev.map((m) => {
        if (m.id === msgId && Array.isArray(m.actionCards)) {
          const next = m.actionCards.map((c, idx) => {
            if (idx !== cardIdx) return c;
            const newPayload = { ...c.payload, [field]: value };
            if (field === 'invoice_number') {
              newPayload.invoice_id = '';
              newPayload.client_name = '';
              newPayload.remaining_ttc = undefined;
            }
            if (field === 'amount_ht' || field === 'vat_rate') {
              const ht = Number(field === 'amount_ht' ? value : newPayload.amount_ht) || 0;
              const rate = Number(field === 'vat_rate' ? value : newPayload.vat_rate) || 0;
              const vat = Math.round(ht * rate * 100) / 100;
              newPayload.vat_amount = vat;
              newPayload.total_ttc = Math.round((ht + vat) * 100) / 100;
            }
            return { ...c, payload: newPayload };
          });
          return { ...m, actionCards: next };
        }
        return m;
      })
    );
  };

  const removeBatchCard = (msgId: string, cardIdx: number) => {
    setMessages((prev) =>
      prev.map((m) => {
        if (m.id === msgId && Array.isArray(m.actionCards)) {
          const next = m.actionCards.filter((_, idx) => idx !== cardIdx);
          if (next.length === 0) {
            return { ...m, actionCards: [], batchCancelled: true };
          }
          return { ...m, actionCards: next };
        }
        return m;
      })
    );
  };

  const handleCancelBatch = (msgId: string) => {
    setMessages((prev) =>
      prev.map((m) => (m.id === msgId ? { ...m, batchCancelled: true } : m))
    );
  };

  const handleCommitBatch = async (msgId: string, cards: ActionCardData[]) => {
    if (!cards.length) return;
    setSubmittingActionId(msgId);
    let committedCount = 0;
    let activityCount = 0;
    let expenseCount = 0;
    let totalHours = 0;
    let totalActivityHT = 0;
    let totalExpenseHT = 0;
    const codes = new Set<string>();
    const uploadedFilenames = new Set<string>();
    const succeededIndices = new Set<number>();

    try {
      for (let i = 0; i < cards.length; i++) {
        const card = cards[i];
        const res = await api.commitAssistantAction({
          action_type: card.action_type,
          mission_id: card.matched_mission_id,
          payload: card.payload,
          filename: card.filename,
          original_name: card.original_filename,
        });
        succeededIndices.add(i);
        committedCount++;

        // Upload attached receipt/file once to Cloud Storage + optional local Mac sync
        if (card.filename && !uploadedFilenames.has(card.filename)) {
          uploadedFilenames.add(card.filename);
          try {
            const pickedFile = pendingIngestFilesRef.current.get(card.filename);
            if (pickedFile) {
              await uploadFileToCloudStorage(card.filename, pickedFile, {
                originalName: card.original_filename || pickedFile.name,
                missionCode: card.matched_mission_code || res.mission_code,
              });
              pendingIngestFilesRef.current.delete(card.filename);
            }
            const blob = pickedFile || (await fetchUploadBlobWithCloudFallback(card.filename));
            if (blob && card.action_type === 'expense') {
              const safeName = card.original_filename || card.filename;
              const missionCode = card.matched_mission_code || res.mission_code || 'Cabinet_VP';
              const month = (card.payload?.date || new Date().toISOString()).slice(0, 7);
              await syncComptaFileToMac({
                month,
                subFolder: 'Justificatifs',
                fileName: `${card.payload?.date || month}_${missionCode}_${safeName}`,
                data: blob,
                nativeOnly: true,
              });
            }
          } catch {
            // Optional local sync failure
          }
        }

        if (card.matched_mission_code || res.mission_code) {
          codes.add(card.matched_mission_code || res.mission_code || '');
        }
        if (card.action_type === 'activity') {
          activityCount++;
          const h = Number(card.payload.hours) || 0;
          const targetMission = missions.find((ms) => ms.id === card.matched_mission_id);
          const rate = card.payload.category === 'deplacement'
            ? (targetMission?.custom_travel_rate || 135)
            : (targetMission?.custom_hourly_rate || 190);
          totalHours += h;
          totalActivityHT += Math.round(h * rate * 100) / 100;
        } else if (card.action_type === 'expense') {
          expenseCount++;
          totalExpenseHT += Math.round((Number(card.payload.amount_ht) || 0) * 100) / 100;
        }
      }

      let cloudSuffix = '';
      try {
        await pushCabinetStateToFirestore();
        cloudSuffix = ' — Sauvegardé dans le Cloud ✓';
      } catch {
        cloudSuffix = ' — ⚠️ Enregistré localement, échec sauvegarde Cloud (voir bandeau rouge en haut)';
      }

      let paymentCount = 0;
      let deadlineCount = 0;
      for (const idx of succeededIndices) {
        const c = cards[idx];
        if (c?.action_type === 'invoice_payment') paymentCount++;
        if (c?.action_type === 'mission_deadline') deadlineCount++;
      }

      const hRounded = Math.round(totalHours * 100) / 100;
      const actHtRounded = Math.round(totalActivityHT * 100) / 100;
      const expHtRounded = Math.round(totalExpenseHT * 100) / 100;
      const codeList = Array.from(codes).filter(Boolean).join(', ');
      const kindLabel =
        activityCount === committedCount
          ? `${committedCount} pointage${committedCount > 1 ? 's' : ''} enregistré${committedCount > 1 ? 's' : ''}`
          : expenseCount === committedCount
          ? `${committedCount} frais enregistré${committedCount > 1 ? 's' : ''}`
          : paymentCount === committedCount
          ? `${committedCount} encaissement${committedCount > 1 ? 's' : ''} enregistré${committedCount > 1 ? 's' : ''}`
          : deadlineCount === committedCount
          ? `${committedCount} échéance${committedCount > 1 ? 's' : ''} enregistrée${committedCount > 1 ? 's' : ''}`
          : `${committedCount} ligne${committedCount > 1 ? 's' : ''} enregistrée${committedCount > 1 ? 's' : ''}`;
      const details: string[] = [];
      if (hRounded > 0) details.push(`${hRounded} h — ${actHtRounded.toFixed(2).replace('.', ',')} € HT`);
      if (expHtRounded > 0) details.push(`${expenseCount} frais — ${expHtRounded.toFixed(2).replace('.', ',')} € HT`);
      if (paymentCount > 0 && paymentCount !== committedCount) details.push(`${paymentCount} encaissement${paymentCount > 1 ? 's' : ''}`);
      if (deadlineCount > 0 && deadlineCount !== committedCount) details.push(`${deadlineCount} échéance${deadlineCount > 1 ? 's' : ''}`);
      const msgText =
        kindLabel +
        (details.length > 0 ? ` (${details.join(' + ')})` : '') +
        (codeList ? ` sur ${codeList}` : '') +
        cloudSuffix;

      setMessages((prev) =>
        prev.map((m) =>
          m.id === msgId
            ? { ...m, batchCommitted: true, batchCommittedMessage: msgText }
            : m
        )
      );
      window.dispatchEvent(new CustomEvent('vp-mission-data-updated'));
      onRefreshData?.();
    } catch (err: any) {
      if (committedCount > 0) {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === msgId && Array.isArray(m.actionCards)
              ? { ...m, actionCards: m.actionCards.filter((_, idx) => !succeededIndices.has(idx)) }
              : m
          )
        );
        scheduleAutoSyncToFirestore(800);
        window.dispatchEvent(new CustomEvent('vp-mission-data-updated'));
      onRefreshData?.();
      }
      setMessages((prev) => [
        ...prev,
        {
          id: `err-${Date.now()}`,
          sender: 'assistant',
          text: committedCount > 0
            ? `⚠️ ${committedCount} ligne(s) enregistrée(s), puis erreur sur la suivante : ${err.message}. Les lignes déjà enregistrées ont été retirées, vous pouvez réessayer les restantes.`
            : `❌ Erreur lors de l'enregistrement groupé : ${err.message}`,
          timestamp: new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }),
        },
      ]);
    } finally {
      setSubmittingActionId(null);
    }
  };

  const handleCopy = (id: string, text: string) => {
    navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 2000);
  };

  const handleReset = () => {
    setActiveChatFile(null);
    setMessages([
      {
        id: `w-${Date.now()}`,
        sender: 'assistant',
        text: `Conversation réinitialisée. Posez votre question, déposez un PDF à décortiquer ou dictez vos pointages au micro 🎙️.`,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      },
    ]);
  };

  const handleOpenReinjectNote = (msgId: string, replyText: string) => {
    const defMissionId = selectedMissionId || currentMission?.id || null;
    const defMissionCode = currentMission?.code || missions.find((ms) => ms.id === defMissionId)?.code || null;
    setMessages((prev) =>
      prev.map((msg) =>
        msg.id === msgId
          ? {
              ...msg,
              actionCard: {
                action_type: 'field_note',
                confidence: 1,
                matched_mission_id: defMissionId,
                matched_mission_code: defMissionCode,
                summary: 'Réinjecter cette analyse dans le dossier',
                payload: {
                  section: 'section_analysis',
                  notes: replyText.trim(),
                  hours: 0,
                  date: new Date().toISOString().slice(0, 10),
                },
              },
            }
          : msg
      )
    );
  };

  const handleOpenArchiveDoc = (
    msgId: string,
    doc: { filename: string; original_name: string; mime_type?: string; size?: number }
  ) => {
    const defMissionId = selectedMissionId || currentMission?.id || null;
    const defMissionCode = currentMission?.code || missions.find((ms) => ms.id === defMissionId)?.code || null;
    const cleanTitle = doc.original_name.replace(/\.[^/.]+$/, '').replace(/[_-]+/g, ' ').trim() || doc.original_name;
    setMessages((prev) =>
      prev.map((msg) =>
        msg.id === msgId
          ? {
              ...msg,
              actionCard: {
                action_type: 'document',
                confidence: 1,
                matched_mission_id: defMissionId,
                matched_mission_code: defMissionCode,
                summary: `Classer « ${doc.original_name} » dans le dossier`,
                filename: doc.filename,
                original_filename: doc.original_name,
                payload: {
                  document_title: cleanTitle,
                  document_category: 'technique',
                },
              },
            }
          : msg
      )
    );
  };

  const handleGenerateOrRefreshReportCard = async (msgId: string, card: ActionCardData) => {
    if (!card.matched_mission_id) return;
    setSubmittingActionId(msgId);
    try {
      const fullMission = await api.getMission(card.matched_mission_id);
      const fieldNotes = Array.isArray(fullMission.field_notes) ? fullMission.field_notes : [];
      const photos = Array.isArray(fullMission.photos) ? fullMission.photos : [];
      const documents = Array.isArray(fullMission.documents) ? fullMission.documents : [];

      const preselectedPhotos = photos.filter((p: any) => p.is_selected_for_report === 1);
      const chosenPhotos = (preselectedPhotos.length > 0 ? preselectedPhotos : photos).slice(0, 12);
      const chosenNotes = fieldNotes.slice(0, 12);
      const chosenDocs = documents.slice(0, 6);
      const deliverableType = (card.payload.deliverable_type || 'constatations') as
        | 'constatations'
        | 'note_technique'
        | 'note_situation'
        | 'rapport_ead';

      const restoreFilenames = [
        ...chosenPhotos.map((p: any) => p.filename).filter(Boolean),
        ...chosenDocs.map((d: any) => d.filename).filter(Boolean),
      ];

      const draftRes = await api.aiDraftMissionReport(
        card.matched_mission_id,
        {
          deliverable_type: deliverableType,
          field_note_ids: chosenNotes.map((n: any) => n.id),
          photo_ids: chosenPhotos.map((p: any) => p.id),
          document_ids: chosenDocs.map((d: any) => d.id),
          extra_instructions: card.payload.extra_instructions || '',
        },
        restoreFilenames
      );

      setMessages((prev) =>
        prev.map((msg) =>
          msg.id === msgId && msg.actionCard
            ? {
                ...msg,
                model: draftRes.model || msg.model,
                actionCard: {
                  ...msg.actionCard,
                  payload: {
                    ...msg.actionCard.payload,
                    deliverable_type: deliverableType,
                    section_facts: draftRes.section_facts || '',
                    section_observations: draftRes.section_observations || '',
                    section_analysis: draftRes.section_analysis || '',
                    section_conclusions: draftRes.section_conclusions || '',
                    missing_points: Array.isArray(draftRes.missing_points) ? draftRes.missing_points : [],
                    suggested_clauses: Array.isArray(draftRes.suggested_clauses) ? draftRes.suggested_clauses : [],
                    draft_ready: true,
                    draft_model: draftRes.model,
                    used_counts: {
                      notes: chosenNotes.length,
                      photos: chosenPhotos.length,
                      documents: chosenDocs.length,
                      knowledge: Array.isArray(draftRes.suggested_clauses) ? draftRes.suggested_clauses.length : 0,
                    },
                    used_photo_ids: chosenPhotos.map((p: any) => p.id),
                    had_preselected_photos: preselectedPhotos.length > 0,
                  },
                },
              }
            : msg
        )
      );
    } catch (err: any) {
      setMessages((prev) => [
        ...prev,
        {
          id: `err-${Date.now()}`,
          sender: 'assistant',
          text: `⚠️ Erreur lors de la co-rédaction IA : ${err?.message || 'Réessayez.'}`,
          timestamp: new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }),
        },
      ]);
    } finally {
      setSubmittingActionId(null);
    }
  };

  const handleSaveReportDraftFromRocco = async (
    msgId: string,
    card: ActionCardData,
    mode: 'studio' | 'docx'
  ) => {
    if (!card.matched_mission_id) return;
    setSubmittingActionId(msgId);
    try {
      const missionId = card.matched_mission_id;
      // If no photos were preselected before Rocco ran, mark the ones used in the draft as selected so [Photo N] matches Word
      if (!card.payload.had_preselected_photos && Array.isArray(card.payload.used_photo_ids) && card.payload.used_photo_ids.length > 0) {
        await Promise.all(
          card.payload.used_photo_ids.map((pid) =>
            api.updatePhoto(pid, { is_selected_for_report: true }).catch(() => null)
          )
        );
      }

      await api.saveReportDraft(missionId, {
        section_facts: card.payload.section_facts || '',
        section_observations: card.payload.section_observations || '',
        section_analysis: card.payload.section_analysis || '',
        section_conclusions: card.payload.section_conclusions || '',
      });

      let cloudSuffix = '';
      try {
        await pushCabinetStateToFirestore();
        cloudSuffix = ' — Sauvegardé dans le Cloud ✓';
      } catch {
        cloudSuffix = ' — ⚠️ Enregistré localement, échec sauvegarde Cloud (voir bandeau rouge en haut)';
      }

      if (mode === 'docx') {
        const fullMission = await api.getMission(missionId);
        const selectedFilenames = (fullMission.photos || [])
          .filter((p: any) => p.is_selected_for_report === 1)
          .map((p: any) => p.filename)
          .filter(Boolean);
        if (selectedFilenames.length > 0) {
          await restoreMissingUploadsToServer(selectedFilenames).catch(() => null);
        }

        const { blob, fileName } = await api.generateDeliverableDocx(missionId, {
          deliverable_type: card.payload.deliverable_type || 'constatations',
        });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = fileName;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(url), 2000);

        setMessages((prev) =>
          prev.map((msg) =>
            msg.id === msgId
              ? {
                  ...msg,
                  actionCard: {
                    ...card,
                    committed: true,
                    committedMessage: `Brouillon enregistré et Word « ${fileName} » téléchargé !${cloudSuffix}`,
                  },
                }
              : msg
          )
        );
        window.dispatchEvent(new CustomEvent('vp-mission-data-updated'));
        onRefreshData?.();
      } else {
        setMessages((prev) =>
          prev.map((msg) =>
            msg.id === msgId
              ? {
                  ...msg,
                  actionCard: {
                    ...card,
                    committed: true,
                    committedMessage: `Brouillon enregistré dans le Studio Word du dossier ${card.matched_mission_code || ''}${cloudSuffix}`,
                  },
                }
              : msg
          )
        );
        window.dispatchEvent(new CustomEvent('vp-mission-data-updated'));
        onRefreshData?.();
        if (onNavigateToMission) {
          onNavigateToMission(card.matched_mission_code || missionId, 'rapports');
          onClose();
        }
      }
    } catch (err: any) {
      setMessages((prev) => [
        ...prev,
        {
          id: `err-${Date.now()}`,
          sender: 'assistant',
          text: `⚠️ ${err?.message || 'Erreur lors de la sauvegarde ou génération Word.'}`,
          timestamp: new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }),
        },
      ]);
    } finally {
      setSubmittingActionId(null);
    }
  };

  // Quick suggestions tailored to current view
  const quickSuggestions = [
    ...(currentMission
      ? [
          {
            label: `✍️ Rédiger rapport ${currentMission.code}`,
            query: `Rédige le rapport de constatations pour le dossier ${currentMission.code}.`,
          },
          {
            label: `🔎 Point sur ${currentMission.code}`,
            query: `Fais-moi le point synthétique sur le dossier ${currentMission.code} (${currentMission.title}).`,
          },
        ]
      : [
          {
            label: '✍️ Co-rédiger un rapport',
            query: 'Je veux rédiger un rapport de constatations',
          },
        ]),
    { label: '📋 Tableau des pointages', query: 'Fais-moi le tableau de pointage par dossier à facturer (dossier, dernier pointage, heures, détail par nature, montant HT) avec le total.' },
    { label: '⏱️ Derniers pointages', query: 'Quels sont mes 10 derniers pointages enregistrés ?' },
    { label: '💶 Prêts à facturer', query: 'Quels dossiers ont atteint leur palier de facturation ?' },
    { label: '🧾 Impayés & retards > 4m', query: 'Quelles sont mes factures impayées ou partiellement encaissées (avec retards > 4 mois) ?' },
    { label: '🏦 Compta & justifs du mois', query: 'Mon package comptable du mois est-il complet ? (recettes, dépenses, TVA nette, justificatifs manquants et brouillons en attente).' },
  ];

  // Parse inline bold (**...**) and inline code (`...`)
  const renderInlineMarkdown = (raw: string) => {
    const tokens = raw.split(/(\*\*.*?\*\*|`[^`]+`)/g);
    return tokens.map((part, pIdx) => {
      if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
        return (
          <strong key={pIdx} className="font-semibold text-slate-900">
            {part.slice(2, -2)}
          </strong>
        );
      }
      if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
        return (
          <code key={pIdx} className="px-1 py-0.5 rounded bg-slate-100 text-[#0f3854] font-mono text-[12px]">
            {part.slice(1, -1)}
          </code>
        );
      }
      return part;
    });
  };

  // Helper to render Markdown cleanly including real tables, headings, lists, and bold text
  const renderFormattedText = (text: string) => {
    const lines = text.split('\n');
    const blocks: React.ReactNode[] = [];
    let i = 0;

    const splitTableRow = (row: string) => {
      const trimmed = row.trim().replace(/^\|/, '').replace(/\|$/, '');
      return trimmed.split('|').map((c) => c.trim());
    };
    const isTableSeparator = (row: string) =>
      /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?$/.test(row.trim());

    while (i < lines.length) {
      const line = lines[i];

      // Detect Markdown table: header line with | followed by separator line |---|
      if (
        line.includes('|') &&
        i + 1 < lines.length &&
        isTableSeparator(lines[i + 1])
      ) {
        const headers = splitTableRow(line);
        const bodyRows: string[][] = [];
        let j = i + 2;
        while (j < lines.length && lines[j].trim() && lines[j].includes('|')) {
          if (!isTableSeparator(lines[j])) {
            bodyRows.push(splitTableRow(lines[j]));
          }
          j++;
        }

        blocks.push(
          <div key={`tbl-${i}`} className="my-2 overflow-x-auto rounded-lg border border-slate-200 bg-white">
            <table className="min-w-full border-collapse text-xs">
              <thead>
                <tr className="bg-slate-100/90 border-b border-slate-200">
                  {headers.map((h, hIdx) => (
                    <th
                      key={hIdx}
                      className="px-2.5 py-2 text-left font-bold text-slate-800 whitespace-nowrap"
                    >
                      {renderInlineMarkdown(h)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {bodyRows.map((cells, rIdx) => {
                  const firstCell = (cells[0] || '').toLowerCase();
                  const isTotalRow = firstCell.includes('total');
                  return (
                    <tr
                      key={rIdx}
                      className={
                        isTotalRow
                          ? 'bg-sky-50/80 font-semibold text-slate-900 border-t border-slate-300'
                          : rIdx % 2 === 1
                          ? 'bg-slate-50/50'
                          : 'bg-white'
                      }
                    >
                      {headers.map((_, cIdx) => {
                        const val = cells[cIdx] ?? '';
                        const isNumeric = /^\s*\*{0,2}[\d\s.,+-]+\s*(?:€|h|%|ht|ttc)?\*{0,2}\s*$/i.test(val);
                        return (
                          <td
                            key={cIdx}
                            className={`px-2.5 py-1.5 align-top ${
                              isNumeric ? 'text-right font-mono whitespace-nowrap' : 'text-slate-700'
                            }`}
                          >
                            {renderInlineMarkdown(val)}
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        );

        i = j;
        continue;
      }

      if (!line.trim()) {
        blocks.push(<div key={`sp-${i}`} className="h-1.5" />);
        i++;
        continue;
      }

      const headingMatch = line.match(/^(#{1,3})\s+(.*)$/);
      if (headingMatch) {
        blocks.push(
          <p key={`h-${i}`} className="font-bold text-slate-900 pt-1">
            {renderInlineMarkdown(headingMatch[2])}
          </p>
        );
        i++;
        continue;
      }

      const bulletMatch = line.match(/^\s*[-*•]\s+(.*)$/);
      if (bulletMatch) {
        blocks.push(
          <div key={`b-${i}`} className="flex items-start space-x-2 pl-2">
            <span className="text-slate-400 mt-1 text-xs shrink-0">•</span>
            <span className="flex-1">{renderInlineMarkdown(bulletMatch[1])}</span>
          </div>
        );
        i++;
        continue;
      }

      const orderedMatch = line.match(/^\s*(\d+\.)\s+(.*)$/);
      if (orderedMatch) {
        blocks.push(
          <div key={`o-${i}`} className="flex items-start space-x-2 pl-1">
            <span className="text-slate-500 font-semibold text-xs mt-0.5 shrink-0">{orderedMatch[1]}</span>
            <span className="flex-1">{renderInlineMarkdown(orderedMatch[2])}</span>
          </div>
        );
        i++;
        continue;
      }

      blocks.push(<p key={`p-${i}`}>{renderInlineMarkdown(line)}</p>);
      i++;
    }

    return <div className="space-y-1 text-sm leading-relaxed">{blocks}</div>;
  };

  return (
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
      onDragOver={(e) => { e.preventDefault(); setIsDragging(true); }}
      onDragLeave={() => setIsDragging(false)}
      onDrop={handleDrop}
      className="fixed inset-0 z-50 overflow-hidden bg-slate-900/50 backdrop-blur-xs flex justify-end"
    >
      <div
        className="w-full max-w-xl bg-white h-full shadow-2xl flex flex-col transform transition-transform duration-300 ease-in-out border-l border-slate-200 relative"
        role="dialog"
        aria-modal="true"
      >
        {/* Mobile Pull Handle */}
        <div className="w-10 h-1 bg-slate-600/70 rounded-full mx-auto my-1.5 md:hidden"></div>

        {/* Drag & Drop Visual Overlay */}
        {isDragging && (
          <div className="absolute inset-0 z-30 bg-sky-500/10 border-2 border-dashed border-[#0f3854] flex flex-col items-center justify-center pointer-events-none backdrop-blur-xs">
            <UploadCloud className="w-12 h-12 text-[#0f3854] animate-bounce" />
            <p className="mt-2 text-sm font-bold text-[#0f3854]">
              Déposez votre reçu ou document ici
            </p>
            <p className="text-xs text-slate-500">
              Analyse automatique & préparation de l'action
            </p>
          </div>
        )}

        {/* Header */}
        <div className="px-4 py-3 bg-slate-900 text-white flex items-center justify-between border-b border-slate-800">
          <div className="flex items-center space-x-2.5">
            <div className="w-8 h-8 rounded-lg bg-cyan-500/20 text-cyan-400 flex items-center justify-center border border-cyan-500/30">
              <Bot className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center space-x-2">
                <h3 className="font-bold text-sm tracking-tight text-white flex items-center space-x-1.5">
                  <span>Rocco</span>
                </h3>
                <span className="inline-flex items-center space-x-1 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-cyan-900/80 text-cyan-200 border border-cyan-700/50">
                  <Sparkles className="w-2.5 h-2.5" />
                  <span>Rocco • Gemini Flash</span>
                </span>
              </div>
              <p className="text-[11px] text-slate-400">
                {currentMission ? `Contexte : [${currentMission.code}]` : 'Votre assistant dévoué • Connecté à vos dossiers & compta'}
              </p>
            </div>
          </div>

          <div className="flex items-center space-x-1.5">
            <button
              onClick={handleReset}
              title="Nouvelle conversation"
              className="p-1.5 text-slate-400 hover:text-white hover:bg-slate-800 rounded-lg transition-colors cursor-pointer"
            >
              <RotateCcw className="w-4 h-4" />
            </button>
            <button
              onClick={onClose}
              title="Fermer la fenêtre"
              className="flex items-center space-x-1 px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 active:scale-95 text-slate-200 hover:text-white rounded-lg text-xs font-semibold border border-slate-700 transition-all cursor-pointer"
            >
              <X className="w-4 h-4" />
              <span className="text-[11px]">Fermer</span>
            </button>
          </div>
        </div>

        {/* Current Mission Context Banner if active */}
        {currentMission && (
          <div className="bg-cyan-50 border-b border-cyan-100 px-4 py-2 flex items-center justify-between text-xs text-cyan-900">
            <div className="truncate pr-2">
              <span className="font-bold">{currentMission.code}</span> — {currentMission.title}
            </div>
            <span className="text-[10px] bg-cyan-200 text-cyan-800 px-1.5 py-0.5 rounded font-medium shrink-0">
              Ciblé
            </span>
          </div>
        )}

        {/* Messages Stream */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4 bg-slate-50">
          {messages.map((m) => {
            const isUser = m.sender === 'user';
            const card = m.actionCard;

            return (
              <div
                key={m.id}
                className={`flex flex-col ${isUser ? 'items-end' : 'items-start'} group`}
              >
                <div
                  className={`max-w-[95%] sm:max-w-[90%] rounded-2xl px-4 py-3 shadow-xs ${
                    isUser
                      ? 'bg-[#0f3854] text-white rounded-br-xs'
                      : m.isError
                      ? 'bg-rose-50 border border-rose-200 text-rose-900 rounded-bl-xs'
                      : 'bg-white border border-slate-200 text-slate-800 rounded-bl-xs'
                  }`}
                >
                  {/* Attached file chip in user message */}
                  {isUser && m.attachedFile && (
                    <div className="mb-2 p-2 bg-white/10 rounded-lg flex items-center space-x-2 text-xs border border-white/20">
                      {m.attachedFile.url ? (
                        <img
                          src={m.attachedFile.url}
                          alt="preview"
                          className="w-10 h-10 object-cover rounded border border-white/30 shrink-0"
                        />
                      ) : (
                        <FileText className="w-6 h-6 text-white/80 shrink-0" />
                      )}
                      <div className="truncate flex-1">
                        <p className="font-semibold truncate">{m.attachedFile.name}</p>
                        <p className="text-[10px] text-white/70">
                          {Math.round(m.attachedFile.size / 1024)} Ko
                        </p>
                      </div>
                    </div>
                  )}

                  {isUser ? (
                    <p className="text-sm whitespace-pre-wrap">{m.text}</p>
                  ) : m.isError ? (
                    <div className="space-y-2.5 text-sm">
                      <div className="flex items-start space-x-2">
                        <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                        <p className="text-xs sm:text-sm text-rose-900 leading-relaxed whitespace-pre-wrap">{m.text}</p>
                      </div>
                      {m.retryPrompt && m.retryable !== false && (
                        <div className="flex justify-end">
                          <button
                            type="button"
                            disabled={loading}
                            onClick={() => void handleSend(m.retryPrompt)}
                            className="inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white text-xs font-semibold transition-colors cursor-pointer"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            <span>Réessayer</span>
                          </button>
                        </div>
                      )}
                    </div>
                  ) : (
                    <>
                      {renderFormattedText(m.text)}

                      {/* Interactive Action Preview Card (Human-in-the-loop) */}
                      {card && (
                        <div className="mt-3 pt-3 border-t border-slate-100">
                          {card.committed ? (
                            <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-xs space-y-2 text-emerald-900">
                              <div className="flex items-center space-x-2 font-bold">
                                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                                <span>{card.committedMessage || "Action enregistrée avec succès."}</span>
                              </div>
                              {card.matched_mission_code && card.matched_mission_code !== 'CABINET' && onNavigateToMission && (
                                <button
                                  type="button"
                                    onClick={() => {
                                      onNavigateToMission(
                                        card.matched_mission_code!,
                                        card.action_type === 'report_ai_draft' ? 'rapports' : undefined
                                      );
                                      onClose();
                                    }}
                                    className="text-xs font-semibold text-emerald-700 hover:text-emerald-900 underline flex items-center space-x-1 cursor-pointer"
                                  >
                                    <span>
                                      {card.action_type === 'report_ai_draft'
                                        ? `Ouvrir le Studio Word (${card.matched_mission_code})`
                                        : `Consulter le dossier ${card.matched_mission_code}`}
                                    </span>
                                    <ChevronRight className="w-3.5 h-3.5" />
                                  </button>
                                )}
                              </div>
                            ) : card.cancelled ? (
                              <div className="p-2.5 bg-slate-100 text-slate-500 rounded-xl text-xs text-center italic">
                                Proposition d'enregistrement annulée.
                              </div>
                            ) : (
                              <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl space-y-3 text-xs">
                                {/* Header of Action */}
                                <div className="flex items-center justify-between">
                                  <span className={`inline-flex items-center space-x-1.5 px-2.5 py-1 rounded-md text-[11px] font-bold ${
                                    card.action_type === 'expense'
                                      ? 'bg-emerald-100 text-emerald-900 border border-emerald-300'
                                      : card.action_type === 'invoice_payment'
                                      ? 'bg-teal-100 text-teal-900 border border-teal-300'
                                      : card.action_type === 'mission_deadline'
                                      ? 'bg-orange-100 text-orange-900 border border-orange-300'
                                      : card.action_type === 'new_mission'
                                      ? 'bg-amber-100 text-amber-900 border border-amber-300'
                                      : card.action_type === 'field_photo'
                                      ? 'bg-cyan-100 text-cyan-900 border border-cyan-300'
                                      : card.action_type === 'attendance_sheet'
                                      ? 'bg-teal-100 text-teal-900 border border-teal-300'
                                      : card.action_type === 'report_ai_draft'
                                      ? 'bg-[#0f3854] text-white border border-[#0f3854]'
                                      : card.action_type === 'deliverable_draft'
                                      ? 'bg-sky-100 text-[#0f3854] border border-sky-300'
                                      : card.action_type === 'field_note'
                                      ? 'bg-purple-100 text-purple-900 border border-purple-300'
                                      : card.action_type === 'activity'
                                      ? 'bg-blue-100 text-blue-900 border border-blue-300'
                                      : 'bg-indigo-100 text-indigo-900 border border-indigo-300'
                                  }`}>
                                    {card.action_type === 'expense' && (card.matched_mission_id === 'CABINET' ? <Building2 className="w-3.5 h-3.5" /> : <Receipt className="w-3.5 h-3.5" />)}
                                    {card.action_type === 'invoice_payment' && <Banknote className="w-3.5 h-3.5" />}
                                    {card.action_type === 'mission_deadline' && <Calendar className="w-3.5 h-3.5" />}
                                    {card.action_type === 'document' && <FileText className="w-3.5 h-3.5" />}
                                    {card.action_type === 'new_mission' && <FolderPlus className="w-3.5 h-3.5" />}
                                    {card.action_type === 'field_photo' && <ImageIcon className="w-3.5 h-3.5" />}
                                    {card.action_type === 'attendance_sheet' && <FileText className="w-3.5 h-3.5" />}
                                    {card.action_type === 'report_ai_draft' && <Wand2 className="w-3.5 h-3.5" />}
                                    {card.action_type === 'deliverable_draft' && <FileText className="w-3.5 h-3.5" />}
                                    {card.action_type === 'field_note' && <BookOpen className="w-3.5 h-3.5" />}
                                    {card.action_type === 'activity' && <Clock className="w-3.5 h-3.5" />}
                                    <span>
                                      {card.action_type === 'expense' && (card.matched_mission_id === 'CABINET' ? 'Frais général cabinet (Compta)' : 'Note de frais détectée')}
                                      {card.action_type === 'invoice_payment' && 'Encaissement facture détecté'}
                                      {card.action_type === 'mission_deadline' && 'Échéance dossier détectée'}
                                      {card.action_type === 'document' && 'Pièce de procédure détectée'}
                                      {card.action_type === 'new_mission' && 'Nouveau dossier détecté'}
                                      {card.action_type === 'field_photo' && 'Photo technique de terrain'}
                                      {card.action_type === 'attendance_sheet' && "Feuille d'émargement détectée"}
                                      {card.action_type === 'report_ai_draft' && (card.payload.draft_ready ? 'Brouillon de rapport co-rédigé' : 'Lancer une co-rédaction IA')}
                                      {card.action_type === 'deliverable_draft' && 'Livrable Word pré-rempli prêt'}
                                      {card.action_type === 'field_note' && 'Note & analyse technique'}
                                      {card.action_type === 'activity' && 'Pointage de vacation'}
                                    </span>
                                  </span>

                                {card.filename && (
                                  <CloudFileAnchor
                                    filename={card.filename}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="text-[11px] text-[#0f3854] hover:underline font-semibold flex items-center space-x-1"
                                    title="Voir le fichier transmis"
                                  >
                                    <span>Voir le fichier</span>
                                    <ChevronRight className="w-3 h-3" />
                                  </CloudFileAnchor>
                                )}
                              </div>

                              {/* Target Mission Selector with Search Loupe */}
                              {card.action_type !== 'new_mission' && card.action_type !== 'invoice_payment' && (() => {
                                const q = (cardMissionSearch[m.id] || '').trim().toLowerCase();
                                const filteredMissionsForCard = missions.filter(ms => {
                                  if (!q) return true;
                                  return (
                                    ms.code.toLowerCase().includes(q) ||
                                    ms.title.toLowerCase().includes(q) ||
                                    (ms.insurance_client || '').toLowerCase().includes(q) ||
                                    (ms.insured_party || '').toLowerCase().includes(q)
                                  );
                                });

                                return (
                                  <div className="space-y-1 bg-slate-50 p-2 rounded-lg border border-slate-200">
                                    <div className="flex items-center justify-between">
                                      <label className="block text-[11px] font-bold text-slate-700">
                                        {card.action_type === 'expense' ? `Affectation — Dossier ou Cabinet (${filteredMissionsForCard.length}) :` : `Dossier de rattachement (${filteredMissionsForCard.length}) :`}
                                      </label>
                                      {cardMissionSearch[m.id] && (
                                        <button
                                          type="button"
                                          onClick={() => setCardMissionSearch(prev => ({ ...prev, [m.id]: '' }))}
                                          className="text-[10px] text-slate-400 hover:text-slate-600 font-semibold cursor-pointer"
                                        >
                                          Effacer
                                        </button>
                                      )}
                                    </div>

                                    {!card.matched_mission_id && (
                                      <div className="px-2.5 py-1.5 rounded-md bg-amber-50 border border-amber-200 text-[11px] font-semibold text-amber-800">
                                        {card.action_type === 'expense'
                                          ? 'Dossier non reconnu — choisissez un dossier ou « Cabinet (frais généraux) » :'
                                          : 'Dossier non reconnu — choisissez le dossier ci-dessous :'}
                                      </div>
                                    )}

                                    {/* Loupe de recherche rapide */}
                                    <div className="relative">
                                      <Search className="w-3 h-3 text-slate-400 absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
                                      <input
                                        type="text"
                                        value={cardMissionSearch[m.id] || ''}
                                        onChange={(e) => {
                                          const val = e.target.value;
                                          setCardMissionSearch(prev => ({ ...prev, [m.id]: val }));
                                          const query = val.trim().toLowerCase();
                                          if (query) {
                                            if (card.action_type === 'expense' && ('cabinet'.includes(query) || 'frais generaux'.includes(query))) {
                                              updateCardMission(m.id, 'CABINET');
                                              return;
                                            }
                                            const first = missions.find(ms =>
                                              ms.code.toLowerCase().includes(query) ||
                                              ms.title.toLowerCase().includes(query) ||
                                              (ms.insurance_client || '').toLowerCase().includes(query)
                                            );
                                            if (first) updateCardMission(m.id, first.id);
                                          }
                                        }}
                                        placeholder={card.action_type === 'expense' ? 'Filtrer dossier (ex: 728, Alstom ou cabinet)...' : 'Filtrer dossier (ex: 728, Alstom)...'}
                                        className="w-full text-xs pl-6 pr-2 py-1 bg-white border border-slate-200 rounded-md focus:border-[#0f3854]"
                                      />
                                    </div>

                                    <select
                                      value={card.matched_mission_id || ''}
                                      onChange={(e) => updateCardMission(m.id, e.target.value)}
                                      className="w-full text-xs p-1.5 bg-white border border-slate-300 rounded-lg font-medium text-slate-800 focus:ring-1 focus:ring-[#0f3854]"
                                    >
                                      <option value="" disabled>Sélectionner un dossier...</option>
                                      {card.action_type === 'expense' && (
                                        <option value="CABINET">🏢 Cabinet — Frais généraux (hors dossier / Compta)</option>
                                      )}
                                      {filteredMissionsForCard.map((ms) => (
                                        <option key={ms.id} value={ms.id}>
                                          [{ms.code}] {ms.title.slice(0, 40)}... ({ms.insurance_client})
                                        </option>
                                      ))}
                                    </select>
                                  </div>
                                );
                              })()}

                              {/* Field Photo Specific Form Fields */}
                              {card.action_type === 'field_photo' && (
                                <div className="space-y-2 bg-white p-3 rounded-lg border border-slate-200">
                                  {card.filename && (
                                    <div className="flex items-center space-x-3 pb-2 border-b border-slate-100">
                                      <CloudMediaImg
                                        filename={card.filename}
                                        alt="Aperçu photo terrain"
                                        className="w-16 h-16 rounded-lg object-cover border border-slate-200 shrink-0"
                                      />
                                      <div className="text-xs text-slate-500">
                                        <p className="font-semibold text-slate-800">Cliché technique terrain</p>
                                        <p className="text-[11px] text-slate-400">Sera automatiquement inséré dans la galerie photo et le rapport Word</p>
                                      </div>
                                    </div>
                                  )}
                                  <div>
                                    <label className="block text-[10px] text-slate-500 font-semibold uppercase">Légende (facultative)</label>
                                    <input
                                      type="text"
                                      value={card.payload.caption || card.payload.label || ''}
                                      onChange={(e) => updateCardField(m.id, 'caption', e.target.value)}
                                      placeholder="Facultatif — laisser vide ou saisir une légende"
                                      className="w-full text-xs p-1.5 border rounded bg-slate-50/50 font-medium"
                                    />
                                  </div>
                                </div>
                              )}

                              {/* Attendance Sheet Specific Preview */}
                              {card.action_type === 'attendance_sheet' && (
                                <div className="space-y-1.5 bg-white p-3 rounded-lg border border-slate-200">
                                  <span className="block text-[10px] text-teal-800 font-bold uppercase">
                                    Participants lus ({(card.payload.attendees || []).length}) — Tableau 3 colonnes Word :
                                  </span>
                                  {(card.payload.attendees || []).length === 0 ? (
                                    <p className="text-[11px] text-slate-400 italic">Aucun nom lisible détecté.</p>
                                  ) : (
                                    <div className="divide-y divide-slate-100 text-[11px]">
                                      {(card.payload.attendees || []).map((a, idx) => (
                                        <div key={idx} className="py-1 flex justify-between gap-2">
                                          <span className="font-bold text-slate-800">{a.name}</span>
                                          <span className="text-slate-500">{a.role || '—'}</span>
                                          <span className="font-medium text-[#0f3854]">{a.organization || '—'}</span>
                                        </div>
                                      ))}
                                    </div>
                                  )}
                                </div>
                              )}

                              {/* Field Note Specific Form Fields */}
                              {card.action_type === 'field_note' && (
                                <div className="space-y-2 bg-white p-3 rounded-lg border border-slate-200">
                                  <div className="grid grid-cols-2 gap-2">
                                    <div>
                                      <label className="block text-[10px] text-slate-500 font-semibold uppercase">Section du rapport</label>
                                      <select
                                        value={card.payload.section || 'section_observations'}
                                        onChange={(e) => updateCardField(m.id, 'section', e.target.value)}
                                        className="w-full text-xs p-1 border rounded bg-slate-50/50 font-medium"
                                      >
                                        <option value="section_observations">Constatations contradictoires</option>
                                        <option value="section_analysis">Analyse technique</option>
                                        <option value="section_facts">Rappel des faits</option>
                                        <option value="section_conclusions">Conclusions / Avis</option>
                                      </select>
                                    </div>
                                    <div>
                                      <label className="block text-[10px] text-slate-500 font-semibold uppercase">Vacation liée (heures)</label>
                                      <input
                                        type="number"
                                        step="0.5"
                                        value={card.payload.hours ?? 0}
                                        onChange={(e) => updateCardField(m.id, 'hours', parseFloat(e.target.value) || 0)}
                                        placeholder="0.0"
                                        className="w-full text-xs p-1 border rounded bg-slate-50/50 font-mono font-bold"
                                      />
                                    </div>
                                  </div>
                                  <div>
                                    <label className="block text-[10px] text-slate-500 font-semibold uppercase">Observations techniques rédigées</label>
                                    <textarea
                                      rows={3}
                                      value={card.payload.notes || card.payload.label || ''}
                                      onChange={(e) => updateCardField(m.id, 'notes', e.target.value)}
                                      className="w-full text-xs p-1.5 border rounded bg-slate-50/50 leading-relaxed font-sans"
                                      placeholder="Observations contradictoires sur site..."
                                    />
                                  </div>
                                </div>
                              )}

                              {/* Activity Specific Form Fields */}
                              {card.action_type === 'activity' && (() => {
                                const targetMission = missions.find((ms) => ms.id === card.matched_mission_id);
                                const cat = card.payload.category || 'expertise';
                                const hourlyRate = cat === 'deplacement'
                                  ? (targetMission?.custom_travel_rate || 135)
                                  : (targetMission?.custom_hourly_rate || 190);
                                const estimatedHT = Math.round((Number(card.payload.hours) || 0) * hourlyRate * 100) / 100;
                                return (
                                  <div className="space-y-2 bg-white p-3 rounded-lg border border-slate-200">
                                    <div className="grid grid-cols-2 gap-2">
                                      <div>
                                        <label className="block text-[10px] text-slate-500 font-semibold uppercase">Date</label>
                                        <input
                                          type="date"
                                          value={card.payload.date || ''}
                                          onChange={(e) => updateCardField(m.id, 'date', e.target.value)}
                                          className="w-full text-xs p-1 border rounded bg-slate-50/50"
                                        />
                                      </div>
                                      <div>
                                        <label className="block text-[10px] text-slate-500 font-semibold uppercase">Catégorie</label>
                                        <select
                                          value={cat}
                                          onChange={(e) => updateCardField(m.id, 'category', e.target.value)}
                                          className="w-full text-xs p-1 border rounded bg-slate-50/50 font-medium"
                                        >
                                          <option value="etude_documents">Étude / Analyse / Gestion ({targetMission?.custom_hourly_rate || 190} €/h)</option>
                                          <option value="expertise">Expertise contradictoire ({targetMission?.custom_hourly_rate || 190} €/h)</option>
                                          <option value="redaction">Rédaction Expert ({targetMission?.custom_hourly_rate || 190} €/h)</option>
                                          <option value="reunion_assureurs">Réunion avec les assureurs ({targetMission?.custom_hourly_rate || 190} €/h)</option>
                                          <option value="reunion_assure">Réunion avec l’assuré ({targetMission?.custom_hourly_rate || 190} €/h)</option>
                                          {cat === 'visio' && (
                                            <option value="visio">Visio-conférence ({targetMission?.custom_hourly_rate || 190} €/h)</option>
                                          )}
                                          <option value="deplacement">Déplacement Expert ({targetMission?.custom_travel_rate || 135} €/h)</option>
                                        </select>
                                      </div>
                                    </div>
                                    <div className="grid grid-cols-2 gap-2">
                                      <div>
                                        <label className="block text-[10px] text-slate-500 font-semibold uppercase">Heures (h)</label>
                                        <input
                                          type="number"
                                          step="0.25"
                                          min="0.25"
                                          value={card.payload.hours ?? 1}
                                          onChange={(e) => updateCardField(m.id, 'hours', parseFloat(e.target.value) || 0)}
                                          className="w-full text-xs p-1 border rounded font-mono bg-slate-50/50 font-bold"
                                        />
                                      </div>
                                      <div>
                                        <label className="block text-[10px] text-slate-500 font-semibold uppercase">Montant HT estimé</label>
                                        <div className="w-full text-xs p-1 border border-emerald-200 rounded font-mono bg-emerald-50/60 font-bold text-emerald-900">
                                          {estimatedHT.toFixed(2).replace('.', ',')} € HT
                                        </div>
                                      </div>
                                    </div>
                                    <div>
                                      <label className="block text-[10px] text-slate-500 font-semibold uppercase">Libellé de la vacation</label>
                                      <input
                                        type="text"
                                        value={card.payload.label || ''}
                                        onChange={(e) => updateCardField(m.id, 'label', e.target.value)}
                                        placeholder="ex: Réunion contradictoire et examen de pièces"
                                        className="w-full text-xs p-1 border rounded bg-slate-50/50 font-medium"
                                      />
                                    </div>
                                  </div>
                                );
                              })()}

                              {/* Expense Specific Form Fields */}
                              {card.action_type === 'expense' && (
                                <div className="space-y-2 bg-white p-3 rounded-lg border border-slate-200">
                                  <div className="grid grid-cols-2 gap-2">
                                    <div>
                                      <label className="block text-[10px] text-slate-500 font-semibold uppercase">Date</label>
                                      <input
                                        type="date"
                                        value={card.payload.date || ''}
                                        onChange={(e) => updateCardField(m.id, 'date', e.target.value)}
                                        className="w-full text-xs p-1 border rounded bg-slate-50/50"
                                      />
                                    </div>
                                      <div>
                                        <label className="block text-[10px] text-slate-500 font-semibold uppercase">Catégorie</label>
                                        <select
                                          value={card.payload.category || 'train'}
                                          onChange={(e) => {
                                            const cat = e.target.value;
                                            updateCardField(m.id, 'category', cat);
                                            if (cat !== 'train' && cat !== 'transport' && card.payload.sncf_discount_applied) {
                                              const origPaid = Number(card.payload.actual_cost_ttc) || Number(card.payload.amount_ht) || 0;
                                              updateCardField(m.id, 'sncf_discount_applied', false);
                                              updateCardField(m.id, 'actual_cost_ttc', null);
                                              updateCardField(m.id, 'amount_ht', origPaid);
                                            }
                                            const defaultVat =
                                              cat === 'train' || cat === 'avion' || cat === 'transport' || cat === 'km'
                                                ? 0
                                                : cat === 'hotel' || cat === 'repas' || cat === 'taxi'
                                                ? 0.10
                                                : 0.20;
                                            updateCardField(m.id, 'vat_rate', defaultVat);
                                          }}
                                          className="w-full text-xs p-1 border rounded bg-slate-50/50"
                                        >
                                          <option value="train">Train (SNCF)</option>
                                          <option value="avion">Avion</option>
                                          <option value="transport">Transport (métro, tram, bus, train, avion)</option>
                                          <option value="hotel">Hôtel / Nuitée</option>
                                          <option value="repas">Restauration</option>
                                          <option value="peage">Péage autoroute</option>
                                          <option value="parking">Parking</option>
                                          <option value="taxi">Taxi / VTC</option>
                                          <option value="location_voiture">Voiture de location</option>
                                          <option value="km">Kilométrique</option>
                                          <option value="autre">Autre frais</option>
                                        </select>
                                      </div>
                                    </div>

                                    {(card.payload.category === 'train' || card.payload.category === 'transport' || !card.payload.category) && (
                                      <div className="flex items-center justify-between gap-2 px-2 py-1.5 rounded-md bg-indigo-50/80 border border-indigo-200/80">
                                        <label className="flex items-center gap-1.5 text-[11px] font-bold text-indigo-950 cursor-pointer">
                                          <input
                                            type="checkbox"
                                            checked={Boolean(card.payload.sncf_discount_applied)}
                                            onChange={(e) => {
                                              const checked = e.target.checked;
                                              if (checked) {
                                                const paid = Number(card.payload.actual_cost_ttc ?? card.payload.total_ttc ?? card.payload.amount_ht) || 0;
                                                const fullTariff = Math.round((paid / 0.7) * 100) / 100;
                                                updateCardField(m.id, 'sncf_discount_applied', true);
                                                updateCardField(m.id, 'actual_cost_ttc', paid);
                                                updateCardField(m.id, 'vat_rate', 0);
                                                updateCardField(m.id, 'amount_ht', fullTariff);
                                              } else {
                                                const originalPaid = Number(card.payload.actual_cost_ttc) || Number(card.payload.amount_ht) || 0;
                                                updateCardField(m.id, 'sncf_discount_applied', false);
                                                updateCardField(m.id, 'actual_cost_ttc', null);
                                                updateCardField(m.id, 'amount_ht', originalPaid);
                                              }
                                            }}
                                            className="rounded border-indigo-300 text-indigo-700"
                                          />
                                          <span>Carte SNCF -30% (facturer plein tarif ÷ 0,7)</span>
                                        </label>
                                          {Boolean(card.payload.sncf_discount_applied) && (
                                            <div className="flex items-center gap-1 shrink-0">
                                              <span className="text-[10px] text-indigo-700 font-medium">Payé :</span>
                                              <input
                                                type="number"
                                                step="0.01"
                                                min="0"
                                                value={card.payload.actual_cost_ttc ?? 0}
                                                onChange={(e) => {
                                                  const paid = parseFloat(e.target.value) || 0;
                                                  const fullTariff = Math.round((paid / 0.7) * 100) / 100;
                                                  updateCardField(m.id, 'actual_cost_ttc', paid);
                                                  updateCardField(m.id, 'vat_rate', 0);
                                                  updateCardField(m.id, 'amount_ht', fullTariff);
                                                }}
                                                className="w-16 text-right text-[11px] font-mono font-bold px-1 py-0.5 rounded border border-indigo-300 bg-white text-indigo-900"
                                              />
                                              <span className="text-[10px] font-mono text-indigo-700">€</span>
                                            </div>
                                          )}
                                      </div>
                                    )}

                                    <div>
                                      <label className="block text-[10px] text-slate-500 font-semibold uppercase">Libellé</label>
                                      <input
                                        type="text"
                                        value={card.payload.label || ''}
                                        onChange={(e) => updateCardField(m.id, 'label', e.target.value)}
                                        placeholder="ex: Billet TGV Paris-Lyon A/R"
                                        className="w-full text-xs p-1 border rounded bg-slate-50/50 font-medium"
                                      />
                                    </div>

                                    <div className="grid grid-cols-3 gap-2 pt-1 border-t border-slate-100">
                                      <div>
                                        <label className="block text-[10px] text-slate-500 font-semibold uppercase">Total HT</label>
                                        <input
                                          type="number"
                                          step="0.01"
                                          value={card.payload.amount_ht ?? 0}
                                          onChange={(e) => updateCardField(m.id, 'amount_ht', parseFloat(e.target.value) || 0)}
                                          className="w-full text-xs p-1 border rounded font-bold font-mono bg-slate-50/50"
                                        />
                                      </div>
                                      <div>
                                        <label className="block text-[10px] text-slate-500 font-semibold uppercase">TVA</label>
                                        <span className="block text-xs p-1 text-slate-700 font-mono">
                                          {(card.payload.vat_amount || 0).toFixed(2).replace('.', ',')} €
                                        </span>
                                      </div>
                                      <div>
                                        <label className="block text-[10px] text-slate-500 font-semibold uppercase">Total TTC</label>
                                        <span className="block text-xs p-1 font-bold text-emerald-800 font-mono">
                                          {(card.payload.total_ttc || 0).toFixed(2).replace('.', ',')} €
                                        </span>
                                      </div>
                                    </div>
                                  </div>
                                )}

                              {/* Invoice Payment Specific Form Fields */}
                              {card.action_type === 'invoice_payment' && (
                                <div className="space-y-2 bg-white p-3 rounded-lg border border-teal-200">
                                  {!card.payload.invoice_id && !card.payload.invoice_number && (
                                    <div className="px-2.5 py-1.5 rounded-md bg-amber-50 border border-amber-200 text-[11px] font-semibold text-amber-800">
                                      Facture non identifiée automatiquement — indiquez le numéro de facture ci-dessous :
                                    </div>
                                  )}
                                  <div className="grid grid-cols-2 gap-2">
                                    <div>
                                      <label className="block text-[10px] text-slate-500 font-semibold uppercase">N° Facture</label>
                                      <input
                                        type="text"
                                        value={card.payload.invoice_number || ''}
                                        onChange={(e) => updateCardField(m.id, 'invoice_number', e.target.value)}
                                        placeholder="ex: 2026-0042"
                                        className="w-full text-xs p-1 border rounded bg-slate-50/50 font-mono font-bold text-slate-900"
                                      />
                                    </div>
                                    <div>
                                      <label className="block text-[10px] text-slate-500 font-semibold uppercase">Date d&apos;encaissement</label>
                                      <input
                                        type="date"
                                        value={card.payload.payment_date || ''}
                                        onChange={(e) => updateCardField(m.id, 'payment_date', e.target.value)}
                                        className="w-full text-xs p-1 border rounded bg-slate-50/50"
                                      />
                                    </div>
                                  </div>
                                  {(card.payload.client_name || (card.payload.remaining_ttc != null && card.payload.remaining_ttc > 0)) && (
                                    <div className="flex items-center justify-between text-[11px] px-2 py-1 rounded bg-teal-50/70 border border-teal-200/70 text-teal-900">
                                      <span className="font-semibold truncate">{card.payload.client_name || 'Client'}</span>
                                      {card.payload.remaining_ttc != null && card.payload.remaining_ttc > 0 && (
                                        <span className="font-mono shrink-0">
                                          Reste dû : <strong>{Number(card.payload.remaining_ttc).toFixed(2).replace('.', ',')} €</strong>
                                        </span>
                                      )}
                                    </div>
                                  )}
                                  <div className="grid grid-cols-2 gap-2">
                                    <div>
                                      <label className="block text-[10px] text-slate-500 font-semibold uppercase">Montant encaissé (€ TTC)</label>
                                      <input
                                        type="number"
                                        step="0.01"
                                        min="0.01"
                                        value={card.payload.paid_amount ?? 0}
                                        onChange={(e) => updateCardField(m.id, 'paid_amount', parseFloat(e.target.value) || 0)}
                                        className="w-full text-xs p-1 border rounded font-mono font-bold text-emerald-900 bg-emerald-50/40"
                                      />
                                    </div>
                                    <div>
                                      <label className="block text-[10px] text-slate-500 font-semibold uppercase">Mode de règlement</label>
                                      <select
                                        value={card.payload.payment_method || 'Virement'}
                                        onChange={(e) => updateCardField(m.id, 'payment_method', e.target.value)}
                                        className="w-full text-xs p-1 border rounded bg-slate-50/50 font-medium"
                                      >
                                        <option value="Virement">Virement bancaire</option>
                                        <option value="Chèque">Chèque</option>
                                        <option value="Carte bancaire">Carte bancaire</option>
                                        <option value="Espèces">Espèces</option>
                                        <option value="Autre">Autre</option>
                                      </select>
                                    </div>
                                  </div>
                                  <div>
                                    <label className="block text-[10px] text-slate-500 font-semibold uppercase">Payeur / Commentaire (facultatif)</label>
                                    <input
                                      type="text"
                                      value={card.payload.payer_name || ''}
                                      onChange={(e) => updateCardField(m.id, 'payer_name', e.target.value)}
                                      placeholder="ex: AXA / Co-assureur Allianz"
                                      className="w-full text-xs p-1 border rounded bg-slate-50/50"
                                    />
                                  </div>
                                </div>
                              )}

                              {/* Mission Deadline Specific Form Fields */}
                              {card.action_type === 'mission_deadline' && (
                                <div className="space-y-2 bg-white p-3 rounded-lg border border-orange-200">
                                  <div className="grid grid-cols-2 gap-2">
                                    <div>
                                      <label className="block text-[10px] text-slate-500 font-semibold uppercase">Date d&apos;échéance</label>
                                      <input
                                        type="date"
                                        value={card.payload.due_date || ''}
                                        onChange={(e) => updateCardField(m.id, 'due_date', e.target.value)}
                                        className="w-full text-xs p-1 border rounded bg-slate-50/50 font-mono font-bold"
                                      />
                                    </div>
                                    <div>
                                      <label className="block text-[10px] text-slate-500 font-semibold uppercase">Type</label>
                                      <select
                                        value={card.payload.deadline_type || 'autre'}
                                        onChange={(e) => updateCardField(m.id, 'deadline_type', e.target.value)}
                                        className="w-full text-xs p-1 border rounded bg-slate-50/50 font-medium"
                                      >
                                        <option value="dire">Retour de dire</option>
                                        <option value="rapport">Dépôt de rapport</option>
                                        <option value="reunion">Réunion d&apos;expertise</option>
                                        <option value="relance">Relance pièces / assureur</option>
                                        <option value="autre">Autre échéance</option>
                                      </select>
                                    </div>
                                  </div>
                                  <div>
                                    <label className="block text-[10px] text-slate-500 font-semibold uppercase">Intitulé de l&apos;échéance</label>
                                    <input
                                      type="text"
                                      value={card.payload.label || ''}
                                      onChange={(e) => updateCardField(m.id, 'label', e.target.value)}
                                      placeholder="ex: Retour du dire de Me Dupont"
                                      className="w-full text-xs p-1 border rounded bg-slate-50/50 font-medium"
                                    />
                                  </div>
                                  <div>
                                    <label className="block text-[10px] text-slate-500 font-semibold uppercase">Notes (facultatif)</label>
                                    <input
                                      type="text"
                                      value={card.payload.notes || ''}
                                      onChange={(e) => updateCardField(m.id, 'notes', e.target.value)}
                                      placeholder="Précisions éventuelles"
                                      className="w-full text-xs p-1 border rounded bg-slate-50/50"
                                    />
                                  </div>
                                </div>
                              )}

                              {/* Document Specific Form Fields */}
                              {card.action_type === 'document' && (
                                <div className="space-y-2 bg-white p-3 rounded-lg border border-slate-200">
                                  <div>
                                    <label className="block text-[10px] text-slate-500 font-semibold uppercase">Titre de la pièce</label>
                                    <input
                                      type="text"
                                      value={card.payload.document_title || ''}
                                      onChange={(e) => updateCardField(m.id, 'document_title', e.target.value)}
                                      className="w-full text-xs p-1 border rounded bg-slate-50/50 font-medium"
                                    />
                                  </div>
                                  <div className="grid grid-cols-2 gap-2">
                                    <div>
                                      <label className="block text-[10px] text-slate-500 font-semibold uppercase">Type</label>
                                      <select
                                        value={card.payload.document_category || 'dire'}
                                        onChange={(e) => updateCardField(m.id, 'document_category', e.target.value)}
                                        className="w-full text-xs p-1 border rounded bg-slate-50/50"
                                      >
                                        <option value="dire">Dire d'avocat</option>
                                        <option value="pv">PV / Émargement</option>
                                        <option value="technique">Note technique</option>
                                        <option value="autre">Autre pièce</option>
                                      </select>
                                    </div>
                                    <div>
                                      <label className="block text-[10px] text-slate-500 font-semibold uppercase">Échéance réponse</label>
                                      <input
                                        type="date"
                                        value={card.payload.deadline || ''}
                                        onChange={(e) => updateCardField(m.id, 'deadline', e.target.value)}
                                        className="w-full text-xs p-1 border rounded bg-slate-50/50"
                                      />
                                    </div>
                                  </div>
                                </div>
                              )}

                              {/* Deliverable Word Specific Preview */}
                              {card.action_type === 'deliverable_draft' && (
                                <div className="space-y-2 bg-white p-3 rounded-lg border border-sky-200 text-xs">
                                  <div className="grid grid-cols-2 gap-2">
                                    <div>
                                      <label className="block text-[10px] text-slate-500 font-semibold uppercase">Type de livrable</label>
                                      <select
                                        value={card.payload.deliverable_type || 'mise_en_cause'}
                                        onChange={(e) => updateCardField(m.id, 'deliverable_type', e.target.value)}
                                        className="w-full p-1 border rounded bg-slate-50 font-semibold text-xs"
                                      >
                                        <option value="mise_en_cause">Mise en cause</option>
                                        <option value="convocation">Convocation</option>
                                        <option value="mec_convocation">MEC + Convocation</option>
                                        <option value="courrier_position">Courrier de position</option>
                                        <option value="constatations">Constatations</option>
                                        <option value="note_situation">Note de situation</option>
                                        <option value="note_technique">Note technique</option>
                                        <option value="rapport_ead">Rapport d’EAD</option>
                                      </select>
                                    </div>
                                    <div>
                                      <label className="block text-[10px] text-slate-500 font-semibold uppercase">Destinataire / Lieu</label>
                                      <input
                                        type="text"
                                        value={card.payload.recipient_name || card.payload.meeting_place || ''}
                                        onChange={(e) => updateCardField(m.id, 'recipient_name', e.target.value)}
                                        placeholder="Auto depuis Fiche de présentation"
                                        className="w-full p-1 border rounded bg-slate-50 text-xs"
                                      />
                                    </div>
                                  </div>
                                </div>
                              )}

                              {/* Report AI Co-Drafting Interactive Card */}
                              {card.action_type === 'report_ai_draft' && (
                                <div className="space-y-2.5 bg-white p-3 rounded-lg border border-sky-200 text-xs">
                                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                    <div>
                                      <label className="block text-[10px] text-slate-500 font-semibold uppercase">Type de rapport</label>
                                      <select
                                        value={card.payload.deliverable_type || 'constatations'}
                                        onChange={(e) => updateCardField(m.id, 'deliverable_type', e.target.value)}
                                        className="w-full p-1.5 border border-slate-300 rounded bg-slate-50 font-semibold text-xs"
                                      >
                                        <option value="constatations">Constatations</option>
                                        <option value="note_technique">Note technique</option>
                                        <option value="note_situation">Note de situation</option>
                                        <option value="rapport_ead">Rapport d’EAD</option>
                                      </select>
                                    </div>
                                    <div>
                                      <label className="block text-[10px] text-slate-500 font-semibold uppercase">Consigne / angle</label>
                                      <input
                                        type="text"
                                        value={card.payload.extra_instructions || ''}
                                        onChange={(e) => updateCardField(m.id, 'extra_instructions', e.target.value)}
                                        placeholder="Ex: rester prudente sur la cause, réserve essieu..."
                                        className="w-full p-1.5 border border-slate-300 rounded bg-slate-50 text-xs"
                                      />
                                    </div>
                                  </div>

                                  {card.payload.draft_ready && (
                                    <>
                                      {card.payload.used_counts && (
                                        <div className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-sky-50 border border-sky-200 text-[11px] text-[#0f3854]">
                                          <span>
                                            Sources : <strong>{card.payload.used_counts.notes}</strong> note(s) · <strong>{card.payload.used_counts.photos}</strong> photo(s) · <strong>{card.payload.used_counts.documents}</strong> pièce(s) · Bibliothèque VP
                                          </span>
                                          <button
                                            type="button"
                                            disabled={submittingActionId === m.id || !card.matched_mission_id}
                                            onClick={() => void handleGenerateOrRefreshReportCard(m.id, card)}
                                            className="inline-flex items-center space-x-1 font-bold text-[#0f3854] hover:underline disabled:opacity-50 cursor-pointer"
                                          >
                                            <RefreshCw className={`w-3 h-3 ${submittingActionId === m.id ? 'animate-spin' : ''}`} />
                                            <span>Regénérer</span>
                                          </button>
                                        </div>
                                      )}

                                      <div className="space-y-2">
                                        <div>
                                          <label className="block text-[10px] text-slate-500 font-bold uppercase mb-0.5">I. Rappel des faits & contexte</label>
                                          <textarea
                                            rows={3}
                                            value={card.payload.section_facts || ''}
                                            onChange={(e) => updateCardField(m.id, 'section_facts', e.target.value)}
                                            className="w-full text-xs p-2 border border-slate-200 rounded bg-slate-50/50 leading-relaxed"
                                          />
                                        </div>
                                        <div>
                                          <label className="block text-[10px] text-slate-500 font-bold uppercase mb-0.5">II. Constatations (avec renvois [Photo N])</label>
                                          <textarea
                                            rows={4}
                                            value={card.payload.section_observations || ''}
                                            onChange={(e) => updateCardField(m.id, 'section_observations', e.target.value)}
                                            className="w-full text-xs p-2 border border-slate-200 rounded bg-slate-50/50 leading-relaxed"
                                          />
                                        </div>
                                        <div>
                                          <label className="block text-[10px] text-slate-500 font-bold uppercase mb-0.5">III. Analyse technique prudente</label>
                                          <textarea
                                            rows={3}
                                            value={card.payload.section_analysis || ''}
                                            onChange={(e) => updateCardField(m.id, 'section_analysis', e.target.value)}
                                            className="w-full text-xs p-2 border border-slate-200 rounded bg-slate-50/50 leading-relaxed"
                                          />
                                        </div>
                                        <div>
                                          <label className="block text-[10px] text-slate-500 font-bold uppercase mb-0.5">IV. Conclusions, réserves & suite</label>
                                          <textarea
                                            rows={3}
                                            value={card.payload.section_conclusions || ''}
                                            onChange={(e) => updateCardField(m.id, 'section_conclusions', e.target.value)}
                                            className="w-full text-xs p-2 border border-slate-200 rounded bg-slate-50/50 leading-relaxed"
                                          />
                                        </div>
                                      </div>

                                      {Array.isArray(card.payload.missing_points) && card.payload.missing_points.length > 0 && (
                                        <div className="p-2.5 bg-amber-50 border border-amber-200 rounded-lg space-y-1">
                                          <p className="text-[11px] font-bold text-amber-900 flex items-center space-x-1">
                                            <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                                            <span>Points à vérifier / pièces manquantes</span>
                                          </p>
                                          <ul className="list-disc pl-4 space-y-0.5 text-[11px] text-amber-900">
                                            {card.payload.missing_points.map((pt, i) => (
                                              <li key={i}>{pt}</li>
                                            ))}
                                          </ul>
                                        </div>
                                      )}

                                      {Array.isArray(card.payload.suggested_clauses) && card.payload.suggested_clauses.length > 0 && (
                                        <div className="space-y-1">
                                          <p className="text-[10px] font-bold text-slate-500 uppercase">Insérer une clause / réserve VP en 1 clic :</p>
                                          <div className="flex flex-wrap gap-1.5">
                                            {card.payload.suggested_clauses.map((cl, i) => (
                                              <button
                                                key={i}
                                                type="button"
                                                onClick={() => {
                                                  const cur = (card.payload.section_conclusions || '').trim();
                                                  const nextVal = cur ? `${cur}\n\n${cl.content}` : cl.content;
                                                  updateCardField(m.id, 'section_conclusions', nextVal);
                                                }}
                                                className="px-2 py-1 rounded bg-slate-100 hover:bg-sky-100 border border-slate-200 text-[11px] font-semibold text-[#0f3854] cursor-pointer"
                                                title={cl.content}
                                              >
                                                + {cl.title}
                                              </button>
                                            ))}
                                          </div>
                                        </div>
                                      )}
                                    </>
                                  )}
                                </div>
                              )}

                              {/* New Mission Specific Card */}
                              {card.action_type === 'new_mission' && (
                                <div className="space-y-2 bg-white p-3 rounded-lg border border-slate-200">
                                  <p className="text-slate-600">
                                    Une nouvelle désignation d'expertise a été identifiée dans votre document :
                                  </p>
                                  <div className="p-2 bg-amber-50 rounded border border-amber-200 text-[11px] space-y-1">
                                    <p className="font-bold text-slate-900">{card.payload.new_mission_title || "Nouvelle mission"}</p>
                                    <p className="text-slate-600">Juridiction : {card.payload.new_mission_court || "TJ"}</p>
                                    <p className="text-slate-600">Client / Assureur : {card.payload.new_mission_client || "À préciser"}</p>
                                  </div>
                                </div>
                              )}

                              {/* Buttons */}
                              <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                                <button
                                  type="button"
                                  disabled={submittingActionId === m.id}
                                  onClick={() => handleCancelAction(m.id)}
                                  className="px-3 py-1.5 rounded-lg border border-slate-300 text-slate-600 hover:bg-slate-100 font-medium transition-colors cursor-pointer"
                                >
                                  Annuler
                                </button>

                                {card.action_type === 'report_ai_draft' ? (
                                  !card.payload.draft_ready ? (
                                    <button
                                      type="button"
                                      disabled={submittingActionId === m.id || !card.matched_mission_id}
                                      onClick={() => void handleGenerateOrRefreshReportCard(m.id, card)}
                                      className="px-3.5 py-1.5 rounded-lg bg-[#0f3854] hover:bg-[#16496d] text-white font-bold transition-all shadow-xs flex items-center space-x-1.5 disabled:opacity-50 cursor-pointer"
                                    >
                                      <Wand2 className="w-3.5 h-3.5" />
                                      <span>{submittingActionId === m.id ? 'Co-rédaction IA en cours...' : 'Lancer la co-rédaction IA'}</span>
                                    </button>
                                  ) : (
                                    <>
                                      <button
                                        type="button"
                                        disabled={submittingActionId === m.id || !card.matched_mission_id}
                                        onClick={() => void handleSaveReportDraftFromRocco(m.id, card, 'studio')}
                                        className="px-3 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white font-bold transition-all shadow-xs flex items-center space-x-1.5 disabled:opacity-50 cursor-pointer"
                                      >
                                        <ExternalLink className="w-3.5 h-3.5" />
                                        <span>{submittingActionId === m.id ? 'Enregistrement...' : 'Enregistrer & Studio Word'}</span>
                                      </button>
                                      <button
                                        type="button"
                                        disabled={submittingActionId === m.id || !card.matched_mission_id}
                                        onClick={() => void handleSaveReportDraftFromRocco(m.id, card, 'docx')}
                                        className="px-3 py-1.5 rounded-lg bg-[#0f3854] hover:bg-[#16496d] text-white font-bold transition-all shadow-xs flex items-center space-x-1.5 disabled:opacity-50 cursor-pointer"
                                      >
                                        <Download className="w-3.5 h-3.5" />
                                        <span>{submittingActionId === m.id ? 'Génération...' : 'Word (.docx)'}</span>
                                      </button>
                                    </>
                                  )
                                ) : card.action_type === 'deliverable_draft' ? (
                                  <button
                                    type="button"
                                    disabled={submittingActionId === m.id || !card.matched_mission_id}
                                    onClick={async () => {
                                      if (!card.matched_mission_id) return;
                                      setSubmittingActionId(m.id);
                                      try {
                                        const { blob, fileName } = await api.generateDeliverableDocx(card.matched_mission_id, {
                                          deliverable_type: card.payload.deliverable_type || 'mise_en_cause',
                                          recipient_name: card.payload.recipient_name || undefined,
                                          meeting_date: card.payload.meeting_date || undefined,
                                          meeting_time: card.payload.meeting_time || undefined,
                                          meeting_place: card.payload.meeting_place || undefined,
                                        });
                                        const url = URL.createObjectURL(blob);
                                        const a = document.createElement('a');
                                        a.href = url;
                                        a.download = fileName;
                                        document.body.appendChild(a);
                                        a.click();
                                        document.body.removeChild(a);
                                        setTimeout(() => URL.revokeObjectURL(url), 2000);
                                        setMessages((prev) =>
                                          prev.map((msg) =>
                                            msg.id === m.id
                                              ? {
                                                  ...msg,
                                                  actionCard: { ...card, committed: true, committedMessage: `Word « ${fileName} » téléchargé !` },
                                                }
                                              : msg
                                          )
                                        );
                                      } catch (err: any) {
                                        setMessages((prev) => [
                                          ...prev,
                                          {
                                            id: `err-${Date.now()}`,
                                            sender: 'assistant',
                                            text: `⚠️ ${err?.message || 'Erreur lors de la génération Word.'}`,
                                            timestamp: new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }),
                                          },
                                        ]);
                                      } finally {
                                        setSubmittingActionId(null);
                                      }
                                    }}
                                    className="px-3.5 py-1.5 rounded-lg bg-[#0f3854] hover:bg-[#16496d] text-white font-bold transition-all shadow-xs flex items-center space-x-1.5 disabled:opacity-50 cursor-pointer"
                                  >
                                    <FileText className="w-3.5 h-3.5" />
                                    <span>{submittingActionId === m.id ? 'Génération...' : 'Télécharger le Word (.docx)'}</span>
                                  </button>
                                ) : card.action_type === 'new_mission' ? (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      if (onOpenCreateMissionWithData) {
                                        onOpenCreateMissionWithData({
                                          title: card.payload.new_mission_title,
                                          case_reference: card.payload.new_mission_case_reference,
                                          insurance_client: card.payload.new_mission_client,
                                          court_reference: card.payload.new_mission_court,
                                          insured_party: card.payload.new_mission_insured,
                                          description: card.summary,
                                        });
                                      }
                                      handleCancelAction(m.id);
                                      onClose();
                                    }}
                                    className="px-3.5 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-bold transition-all shadow-xs flex items-center space-x-1.5 cursor-pointer"
                                  >
                                    <FolderPlus className="w-3.5 h-3.5" />
                                    <span>Ouvrir la fiche pré-remplie</span>
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    disabled={
                                      submittingActionId === m.id ||
                                      (card.action_type === 'invoice_payment'
                                        ? !(Boolean(card.payload.invoice_id || (card.payload.invoice_number || '').trim()) && Number(card.payload.paid_amount) > 0)
                                        : card.action_type === 'mission_deadline'
                                        ? !(Boolean(card.matched_mission_id) && Boolean(card.payload.due_date) && Boolean((card.payload.label || '').trim()))
                                        : !card.matched_mission_id)
                                    }
                                    onClick={() => handleCommitAction(m.id, card)}
                                    className="px-3.5 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white font-bold transition-all shadow-xs flex items-center space-x-1.5 disabled:opacity-50 cursor-pointer"
                                  >
                                    {submittingActionId === m.id ? (
                                      <span>Enregistrement...</span>
                                    ) : (
                                      <>
                                        <Check className="w-3.5 h-3.5" />
                                        <span>Valider l'enregistrement</span>
                                      </>
                                    )}
                                  </button>
                                )}
                              </div>
                            </div>
                          )}
                        </div>
                      )}

                      {/* MULTI-ACTION / MULTI-DOSSIERS BATCH VALIDATION CARD */}
                      {!isUser && Array.isArray(m.actionCards) && m.actionCards.length > 0 && (() => {
                        const batchCards = m.actionCards;
                        const activityCards = batchCards.filter((c) => c.action_type === 'activity');
                        const expenseCards = batchCards.filter((c) => c.action_type === 'expense');
                        const totalBatchHours = Math.round(
                          activityCards.reduce((s, c) => s + (Number(c.payload.hours) || 0), 0) * 100
                        ) / 100;
                        const totalBatchActivityHT = Math.round(
                          activityCards.reduce((s, c) => {
                            const ms = missions.find((x) => x.id === c.matched_mission_id);
                            const rate = c.payload.category === 'deplacement'
                              ? (ms?.custom_travel_rate || 135)
                              : (ms?.custom_hourly_rate || 190);
                            return s + (Number(c.payload.hours) || 0) * rate;
                          }, 0) * 100
                        ) / 100;
                        const totalBatchExpenseHT = Math.round(
                          expenseCards.reduce((s, c) => s + (Number(c.payload.amount_ht) || 0), 0) * 100
                        ) / 100;
                        const allValid = batchCards.every((c) => {
                          if (c.action_type === 'activity') {
                            return Boolean(c.matched_mission_id) && Number(c.payload.hours) > 0;
                          }
                          if (c.action_type === 'expense') {
                            return Boolean(c.matched_mission_id) && Number(c.payload.amount_ht) > 0;
                          }
                          if (c.action_type === 'invoice_payment') {
                            return Boolean(c.payload.invoice_id || (c.payload.invoice_number || '').trim()) && Number(c.payload.paid_amount) > 0;
                          }
                          if (c.action_type === 'mission_deadline') {
                            return Boolean(c.matched_mission_id) && Boolean(c.payload.due_date);
                          }
                          return Boolean(c.matched_mission_id);
                        });
                        const batchUnitLabel =
                          activityCards.length === batchCards.length
                            ? 'pointages'
                            : expenseCards.length === batchCards.length
                            ? 'frais'
                            : 'lignes';

                        return (
                          <div className="mt-3 pt-3 border-t border-slate-200/80">
                            {m.batchCommitted ? (
                              <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl flex items-start space-x-2 text-xs text-emerald-900">
                                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                                <div>
                                  <p className="font-bold">Enregistrement groupé validé !</p>
                                  <p className="text-emerald-800 mt-0.5">{m.batchCommittedMessage}</p>
                                </div>
                              </div>
                            ) : m.batchCancelled ? (
                              <div className="p-2 bg-slate-100 border border-slate-200 rounded-lg text-xs text-slate-500 italic text-center">
                                Saisie groupée annulée.
                              </div>
                            ) : (
                              <div className="rounded-xl border border-[#0f3854]/20 bg-slate-50/70 p-3 space-y-2.5 text-xs">
                                <div className="flex flex-wrap items-center justify-between gap-2 pb-1.5 border-b border-slate-200">
                                  <span className="font-bold text-[#0f3854] flex items-center space-x-1.5">
                                    <Clock className="w-4 h-4 text-[#0f3854]" />
                                    <span>Validation groupée ({batchCards.length} {batchUnitLabel})</span>
                                  </span>
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    {totalBatchHours > 0 && (
                                      <span className="font-mono font-bold text-emerald-800 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-md">
                                        {totalBatchHours} h · {totalBatchActivityHT.toFixed(2).replace('.', ',')} € HT
                                      </span>
                                    )}
                                    {totalBatchExpenseHT > 0 && (
                                      <span className="font-mono font-bold text-sky-900 bg-sky-50 border border-sky-200 px-2 py-0.5 rounded-md">
                                        Frais {totalBatchExpenseHT.toFixed(2).replace('.', ',')} € HT
                                      </span>
                                    )}
                                  </div>
                                </div>

                                <div className="space-y-2">
                                  {batchCards.map((bCard, idx) => {
                                    const targetMission = bCard.matched_mission_id === 'CABINET' ? null : missions.find((ms) => ms.id === bCard.matched_mission_id);
                                    const cat = bCard.payload.category || (bCard.action_type === 'expense' ? 'train' : 'expertise');
                                    const rate = cat === 'deplacement'
                                      ? (targetMission?.custom_travel_rate || 135)
                                      : (targetMission?.custom_hourly_rate || 190);
                                    const lineAmountLabel =
                                      bCard.action_type === 'activity'
                                        ? `${(Math.round((Number(bCard.payload.hours) || 0) * rate * 100) / 100).toFixed(2).replace('.', ',')} € HT`
                                        : bCard.action_type === 'expense'
                                        ? `${(Number(bCard.payload.amount_ht) || 0).toFixed(2).replace('.', ',')} € HT`
                                        : bCard.action_type === 'invoice_payment'
                                        ? `${(Number(bCard.payload.paid_amount) || 0).toFixed(2).replace('.', ',')} €`
                                        : bCard.action_type === 'mission_deadline'
                                        ? (bCard.payload.due_date || '')
                                        : '';
                                    const searchKey = `${m.id}_${idx}`;
                                    const q = (cardMissionSearch[searchKey] || '').trim().toLowerCase();
                                    const filtered = missions.filter((ms) =>
                                      !q ||
                                      ms.code.toLowerCase().includes(q) ||
                                      ms.title.toLowerCase().includes(q) ||
                                      (ms.insurance_client || '').toLowerCase().includes(q)
                                    );
                                    const rowBadge =
                                      bCard.action_type === 'expense'
                                        ? (bCard.matched_mission_id === 'CABINET' ? 'Frais cabinet' : 'Frais')
                                        : bCard.action_type === 'invoice_payment'
                                        ? 'Encaissement'
                                        : bCard.action_type === 'mission_deadline'
                                        ? 'Échéance'
                                        : 'Temps';

                                    return (
                                      <div key={idx} className="bg-white border border-slate-200 rounded-lg p-2.5 space-y-2">
                                        <div className="flex items-center justify-between gap-2">
                                          <span className="text-[11px] font-bold text-slate-700 flex items-center gap-1.5">
                                            <span className="px-1.5 py-0.5 rounded bg-slate-100 text-[#0f3854] text-[10px] font-bold">{rowBadge}</span>
                                            <span>
                                              Ligne {idx + 1} · {bCard.action_type === 'invoice_payment'
                                                ? (bCard.payload.invoice_number || 'Facture')
                                                : bCard.matched_mission_id === 'CABINET'
                                                ? 'CABINET (hors dossier)'
                                                : (bCard.matched_mission_code || 'Dossier à choisir')}
                                            </span>
                                          </span>
                                          <div className="flex items-center gap-2">
                                            {lineAmountLabel && (
                                              <span className="text-[11px] font-mono font-bold text-emerald-800">
                                                {lineAmountLabel}
                                              </span>
                                            )}
                                            <button
                                              type="button"
                                              onClick={() => removeBatchCard(m.id, idx)}
                                              title="Retirer cette ligne"
                                              className="p-0.5 text-slate-400 hover:text-rose-600 rounded cursor-pointer"
                                            >
                                              <X className="w-3.5 h-3.5" />
                                            </button>
                                          </div>
                                        </div>

                                        {bCard.action_type !== 'invoice_payment' && (
                                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                                            <div className="relative">
                                              <Search className="w-3 h-3 text-slate-400 absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
                                              <input
                                                type="text"
                                                value={cardMissionSearch[searchKey] || ''}
                                                onChange={(e) => {
                                                  const val = e.target.value;
                                                  setCardMissionSearch(prev => ({ ...prev, [searchKey]: val }));
                                                  const fq = val.trim().toLowerCase();
                                                  if (fq) {
                                                    if (bCard.action_type === 'expense' && 'cabinet'.includes(fq)) {
                                                      updateBatchCardMission(m.id, idx, 'CABINET');
                                                      return;
                                                    }
                                                    const hit = missions.find(ms =>
                                                      ms.code.toLowerCase().includes(fq) ||
                                                      ms.title.toLowerCase().includes(fq)
                                                    );
                                                    if (hit) updateBatchCardMission(m.id, idx, hit.id);
                                                  }
                                                }}
                                                placeholder={bCard.action_type === 'expense' ? 'Filtrer dossier ou cabinet...' : 'Filtrer dossier...'}
                                                className="w-full text-[11px] pl-6 pr-2 py-1 bg-slate-50 border border-slate-200 rounded"
                                              />
                                            </div>
                                            <select
                                              value={bCard.matched_mission_id || ''}
                                              onChange={(e) => updateBatchCardMission(m.id, idx, e.target.value)}
                                              className="w-full text-[11px] p-1 bg-white border border-slate-300 rounded font-medium text-slate-800"
                                            >
                                              <option value="" disabled>Dossier...</option>
                                              {bCard.action_type === 'expense' && (
                                                <option value="CABINET">🏢 Cabinet — Frais généraux (hors dossier)</option>
                                              )}
                                              {filtered.map((ms) => (
                                                <option key={ms.id} value={ms.id}>
                                                  [{ms.code}] {ms.title.slice(0, 32)}
                                                </option>
                                              ))}
                                            </select>
                                          </div>
                                        )}

                                        {bCard.action_type === 'activity' ? (
                                          <>
                                            <div className="grid grid-cols-3 gap-1.5">
                                              <input
                                                type="date"
                                                value={bCard.payload.date || ''}
                                                onChange={(e) => updateBatchCardField(m.id, idx, 'date', e.target.value)}
                                                className="text-[11px] p-1 border border-slate-200 rounded bg-slate-50/60"
                                              />
                                              <select
                                                value={cat}
                                                onChange={(e) => updateBatchCardField(m.id, idx, 'category', e.target.value)}
                                                className="text-[11px] p-1 border border-slate-200 rounded bg-slate-50/60 font-medium"
                                              >
                                                <option value="etude_documents">Étude / Gestion ({targetMission?.custom_hourly_rate || 190} €)</option>
                                                <option value="expertise">Expertise ({targetMission?.custom_hourly_rate || 190} €)</option>
                                                <option value="redaction">Rédaction ({targetMission?.custom_hourly_rate || 190} €)</option>
                                                <option value="reunion_assureurs">Réunion assureurs ({targetMission?.custom_hourly_rate || 190} €)</option>
                                                <option value="reunion_assure">Réunion assuré ({targetMission?.custom_hourly_rate || 190} €)</option>
                                                {cat === 'visio' && (
                                                  <option value="visio">Visio ({targetMission?.custom_hourly_rate || 190} €)</option>
                                                )}
                                                <option value="deplacement">Trajet ({targetMission?.custom_travel_rate || 135} €)</option>
                                              </select>
                                              <input
                                                type="number"
                                                step="0.25"
                                                min="0.25"
                                                value={bCard.payload.hours ?? 1}
                                                onChange={(e) => updateBatchCardField(m.id, idx, 'hours', parseFloat(e.target.value) || 0)}
                                                className="text-[11px] p-1 border border-slate-200 rounded bg-slate-50/60 font-mono font-bold text-right"
                                              />
                                            </div>

                                            <input
                                              type="text"
                                              value={bCard.payload.label || ''}
                                              onChange={(e) => updateBatchCardField(m.id, idx, 'label', e.target.value)}
                                              placeholder="Libellé du pointage"
                                              className="w-full text-[11px] p-1 border border-slate-200 rounded bg-slate-50/60"
                                            />
                                          </>
                                        ) : bCard.action_type === 'expense' ? (
                                          <>
                                            <div className="grid grid-cols-3 gap-1.5">
                                              <input
                                                type="date"
                                                value={bCard.payload.date || ''}
                                                onChange={(e) => updateBatchCardField(m.id, idx, 'date', e.target.value)}
                                                className="text-[11px] p-1 border border-slate-200 rounded bg-slate-50/60"
                                              />
                                              <select
                                                value={cat}
                                                onChange={(e) => {
                                                  const nextCat = e.target.value;
                                                  updateBatchCardField(m.id, idx, 'category', nextCat);
                                                  if (nextCat !== 'train' && nextCat !== 'transport' && bCard.payload.sncf_discount_applied) {
                                                    const origPaid = Number(bCard.payload.actual_cost_ttc) || Number(bCard.payload.amount_ht) || 0;
                                                    updateBatchCardField(m.id, idx, 'sncf_discount_applied', false);
                                                    updateBatchCardField(m.id, idx, 'actual_cost_ttc', null);
                                                    updateBatchCardField(m.id, idx, 'amount_ht', origPaid);
                                                  }
                                                  const defaultVat =
                                                    nextCat === 'train' || nextCat === 'avion' || nextCat === 'transport' || nextCat === 'km'
                                                      ? 0
                                                      : nextCat === 'hotel' || nextCat === 'repas' || nextCat === 'taxi'
                                                      ? 0.1
                                                      : 0.2;
                                                  updateBatchCardField(m.id, idx, 'vat_rate', defaultVat);
                                                }}
                                                className="text-[11px] p-1 border border-slate-200 rounded bg-slate-50/60 font-medium"
                                              >
                                                <option value="train">Train (SNCF)</option>
                                                <option value="avion">Avion</option>
                                                <option value="transport">Transport</option>
                                                <option value="hotel">Hôtel</option>
                                                <option value="repas">Repas</option>
                                                <option value="peage">Péage</option>
                                                <option value="parking">Parking</option>
                                                <option value="taxi">Taxi / VTC</option>
                                                <option value="location_voiture">Location voiture</option>
                                                <option value="km">Km</option>
                                                <option value="autre">Autre frais</option>
                                              </select>
                                              <input
                                                type="number"
                                                step="0.01"
                                                min="0"
                                                value={bCard.payload.amount_ht ?? 0}
                                                onChange={(e) => updateBatchCardField(m.id, idx, 'amount_ht', parseFloat(e.target.value) || 0)}
                                                className="text-[11px] p-1 border border-slate-200 rounded bg-slate-50/60 font-mono font-bold text-right"
                                              />
                                            </div>
                                            {(cat === 'train' || cat === 'transport') && (
                                              <label className="flex items-center justify-between gap-2 px-2 py-1 rounded bg-indigo-50/70 border border-indigo-200/70 text-[10px] font-semibold text-indigo-900 cursor-pointer">
                                                <span className="flex items-center gap-1.5">
                                                  <input
                                                    type="checkbox"
                                                    checked={Boolean(bCard.payload.sncf_discount_applied)}
                                                    onChange={(e) => {
                                                      const checked = e.target.checked;
                                                      if (checked) {
                                                        const paid = Number(bCard.payload.actual_cost_ttc ?? bCard.payload.amount_ht) || 0;
                                                        const fullTariff = Math.round((paid / 0.7) * 100) / 100;
                                                        updateBatchCardField(m.id, idx, 'sncf_discount_applied', true);
                                                        updateBatchCardField(m.id, idx, 'actual_cost_ttc', paid);
                                                        updateBatchCardField(m.id, idx, 'vat_rate', 0);
                                                        updateBatchCardField(m.id, idx, 'amount_ht', fullTariff);
                                                      } else {
                                                        const origPaid = Number(bCard.payload.actual_cost_ttc) || Number(bCard.payload.amount_ht) || 0;
                                                        updateBatchCardField(m.id, idx, 'sncf_discount_applied', false);
                                                        updateBatchCardField(m.id, idx, 'actual_cost_ttc', null);
                                                        updateBatchCardField(m.id, idx, 'amount_ht', origPaid);
                                                      }
                                                    }}
                                                    className="rounded border-indigo-300 text-indigo-700"
                                                  />
                                                  <span>Carte SNCF -30 % (÷ 0,7)</span>
                                                </span>
                                                {Boolean(bCard.payload.sncf_discount_applied) && bCard.payload.actual_cost_ttc != null && (
                                                  <span className="font-mono text-indigo-700">Payé {Number(bCard.payload.actual_cost_ttc).toFixed(2).replace('.', ',')} €</span>
                                                )}
                                              </label>
                                            )}
                                            <input
                                              type="text"
                                              value={bCard.payload.label || ''}
                                              onChange={(e) => updateBatchCardField(m.id, idx, 'label', e.target.value)}
                                              placeholder="Libellé du frais"
                                              className="w-full text-[11px] p-1 border border-slate-200 rounded bg-slate-50/60"
                                            />
                                          </>
                                        ) : bCard.action_type === 'invoice_payment' ? (
                                          <div className="grid grid-cols-3 gap-1.5">
                                            <input
                                              type="text"
                                              value={bCard.payload.invoice_number || ''}
                                              onChange={(e) => updateBatchCardField(m.id, idx, 'invoice_number', e.target.value)}
                                              placeholder="N° facture"
                                              className="text-[11px] p-1 border border-slate-200 rounded bg-slate-50/60 font-mono font-bold"
                                            />
                                            <input
                                              type="date"
                                              value={bCard.payload.payment_date || ''}
                                              onChange={(e) => updateBatchCardField(m.id, idx, 'payment_date', e.target.value)}
                                              className="text-[11px] p-1 border border-slate-200 rounded bg-slate-50/60"
                                            />
                                            <input
                                              type="number"
                                              step="0.01"
                                              min="0.01"
                                              value={bCard.payload.paid_amount ?? 0}
                                              onChange={(e) => updateBatchCardField(m.id, idx, 'paid_amount', parseFloat(e.target.value) || 0)}
                                              className="text-[11px] p-1 border border-slate-200 rounded bg-slate-50/60 font-mono font-bold text-right"
                                            />
                                          </div>
                                        ) : bCard.action_type === 'mission_deadline' ? (
                                          <div className="grid grid-cols-2 gap-1.5">
                                            <input
                                              type="date"
                                              value={bCard.payload.due_date || ''}
                                              onChange={(e) => updateBatchCardField(m.id, idx, 'due_date', e.target.value)}
                                              className="text-[11px] p-1 border border-slate-200 rounded bg-slate-50/60 font-mono"
                                            />
                                            <input
                                              type="text"
                                              value={bCard.payload.label || ''}
                                              onChange={(e) => updateBatchCardField(m.id, idx, 'label', e.target.value)}
                                              placeholder="Intitulé de l'échéance"
                                              className="text-[11px] p-1 border border-slate-200 rounded bg-slate-50/60"
                                            />
                                          </div>
                                        ) : (
                                          <p className="text-[11px] text-slate-600">{bCard.summary || bCard.payload.label || bCard.action_type}</p>
                                        )}
                                      </div>
                                    );
                                  })}
                                </div>

                                <div className="flex items-center justify-end gap-2 pt-1">
                                  <button
                                    type="button"
                                    disabled={submittingActionId === m.id}
                                    onClick={() => handleCancelBatch(m.id)}
                                    className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-600 font-semibold cursor-pointer"
                                  >
                                    Annuler
                                  </button>
                                  <button
                                    type="button"
                                    disabled={submittingActionId === m.id || !allValid}
                                    onClick={() => handleCommitBatch(m.id, batchCards)}
                                    className="px-3.5 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white font-bold shadow-xs flex items-center space-x-1.5 disabled:opacity-50 cursor-pointer"
                                  >
                                    <Check className="w-3.5 h-3.5" />
                                    <span>
                                      {submittingActionId === m.id
                                        ? 'Enregistrement...'
                                        : `Tout valider (${batchCards.length} ${batchUnitLabel})`}
                                    </span>
                                  </button>
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })()}
                    </>
                  )}
                </div>

                {/* Footer of message (time + copy + reinject into dossier) */}
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 mt-1 px-1 text-[11px] text-slate-400">
                  <span>{m.timestamp}</span>
                  {!isUser && !m.isError && (
                    <button
                      type="button"
                      onClick={() => handleCopy(m.id, m.text)}
                      className="inline-flex items-center space-x-1 text-slate-500 hover:text-slate-800 transition-colors cursor-pointer"
                      title="Copier la réponse"
                    >
                      {copiedId === m.id ? (
                        <>
                          <Check className="w-3 h-3 text-emerald-600" />
                          <span className="text-emerald-600 font-semibold text-[10px]">Copié</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3 h-3" />
                          <span className="text-[10px]">Copier</span>
                        </>
                      )}
                    </button>
                  )}
                  {!isUser && !m.isError && m.id !== 'welcome' && !m.id.startsWith('w-') && (!m.actionCard || m.actionCard.cancelled) && !m.actionCards && (
                    <button
                      type="button"
                      onClick={() => handleOpenReinjectNote(m.id, m.text)}
                      className="inline-flex items-center space-x-1 text-[#0f3854] hover:text-cyan-700 font-semibold transition-colors cursor-pointer"
                      title="Réinjecter cette réponse dans le brouillon de rapport d'un dossier"
                    >
                      <BookOpen className="w-3 h-3" />
                      <span className="text-[10px]">Réinjecter dans un dossier</span>
                    </button>
                  )}
                  {!isUser && !m.isError && m.sourceDocument && (!m.actionCard || m.actionCard.cancelled) && !m.actionCards && (
                    <button
                      type="button"
                      onClick={() => handleOpenArchiveDoc(m.id, m.sourceDocument!)}
                      className="inline-flex items-center space-x-1 text-indigo-700 hover:text-indigo-900 font-semibold transition-colors cursor-pointer"
                      title={`Classer ${m.sourceDocument.original_name} dans les pièces d'un dossier`}
                    >
                      <FileText className="w-3 h-3" />
                      <span className="text-[10px]">Classer le document</span>
                    </button>
                  )}
                  {m.model && (
                    <span className="text-[9px] bg-slate-200 text-slate-600 px-1 rounded">
                      {m.model}
                    </span>
                  )}
                </div>
              </div>
            );
          })}

          {loading && (
            <div className="flex items-center space-x-2 text-slate-500 bg-white border border-slate-200 rounded-2xl px-4 py-3 max-w-[80%] shadow-xs">
              <Sparkles className="w-4 h-4 text-cyan-600 animate-spin" />
              <span className="text-xs font-medium">Analyse multimodale & vérification comptable...</span>
            </div>
          )}

          <div ref={messagesEndRef} />
        </div>

        {/* Quick Suggestion Chips */}
        <div className="p-2.5 bg-white border-t border-slate-200">
          <p className="text-[11px] font-semibold text-slate-400 mb-1.5 px-1 uppercase tracking-wider">
            Suggestions rapides
          </p>
          <div className="flex items-center space-x-1.5 overflow-x-auto pb-1 scrollbar-none">
            {quickSuggestions.map((item, idx) => (
              <button
                key={idx}
                type="button"
                disabled={loading}
                onClick={() => handleSend(item.query)}
                className="inline-flex items-center space-x-1 px-2.5 py-1 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-medium whitespace-nowrap transition-colors shrink-0 disabled:opacity-50 cursor-pointer"
              >
                <span>{item.label}</span>
              </button>
            ))}
          </div>
        </div>

        {/* Active Document in Conversation Context (Follow-up Q&A memory) */}
        {activeChatFile && !selectedFile && (
          <div className="px-3 py-1.5 bg-indigo-50/80 border-t border-indigo-100 flex items-center justify-between text-xs">
            <div className="flex items-center space-x-2 truncate">
              <FileText className="w-4 h-4 text-indigo-700 shrink-0" />
              <span className="text-[11px] text-indigo-950 font-semibold truncate">
                Document en contexte : {activeChatFile.original_name}
              </span>
              {activeChatFile.size > 0 && (
                <span className="text-[10px] text-indigo-600 shrink-0">
                  ({Math.max(1, Math.round(activeChatFile.size / 1024))} Ko)
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => setActiveChatFile(null)}
              className="p-1 text-indigo-400 hover:text-indigo-800 rounded transition-colors cursor-pointer"
              title="Retirer le document du contexte de la discussion"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Attached File Staging Area (Before sending) */}
        {selectedFile && (
          <div className="px-3 py-2 bg-sky-50/80 border-t border-sky-100 flex items-center justify-between text-xs animate-in fade-in">
            <div className="flex items-center space-x-2 truncate">
              {filePreview ? (
                <img
                  src={filePreview}
                  alt="Aperçu reçu"
                  className="w-8 h-8 rounded object-cover border border-sky-200 shrink-0"
                />
              ) : selectedFile.type.startsWith('audio/') || /\.(m4a|mp3|wav|ogg|webm)$/i.test(selectedFile.name) ? (
                <div className="w-8 h-8 rounded-lg bg-red-100 flex items-center justify-center shrink-0 border border-red-200">
                  <Volume2 className="w-4 h-4 text-red-600 animate-pulse" />
                </div>
              ) : (
                <FileText className="w-6 h-6 text-sky-700 shrink-0" />
              )}
              <div className="truncate">
                <span className="font-bold text-sky-900 block truncate">{selectedFile.name}</span>
                <span className="text-[10px] text-sky-600">
                  {Math.round(selectedFile.size / 1024)} Ko • {selectedFile.type.startsWith('audio/') || /\.(m4a|mp3|wav|ogg|webm)$/i.test(selectedFile.name) ? 'Note vocale prête pour analyse' : 'Prêt pour analyse'}
                </span>
              </div>
            </div>

            <button
              type="button"
              onClick={() => {
                setSelectedFile(null);
                setFilePreview(null);
              }}
              className="p-1 text-slate-400 hover:text-slate-700 rounded-md transition-colors"
              title="Retirer ce fichier"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Input Bar with Microphone, Camera & File Triggers */}
        <div className="p-3 sm:p-4 bg-white border-t border-slate-200 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          {/* Active Audio Recording Bar */}
          {isRecording ? (
            <div className="flex items-center justify-between w-full p-2.5 bg-red-50 border border-red-200 rounded-xl animate-in fade-in">
              <div className="flex items-center space-x-2 text-red-700 font-semibold text-xs">
                <span className="relative flex h-3 w-3">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-red-400 opacity-75"></span>
                  <span className="relative inline-flex rounded-full h-3 w-3 bg-red-600"></span>
                </span>
                <Radio className="w-4 h-4 text-red-600 animate-pulse" />
                <span>Dictée vocale en cours... ({Math.floor(recordingSeconds / 60)}:{(recordingSeconds % 60).toString().padStart(2, '0')})</span>
              </div>
              <div className="flex items-center space-x-2">
                <button
                  type="button"
                  onClick={cancelRecording}
                  className="px-2.5 py-1 text-xs text-slate-600 hover:bg-slate-200 rounded-lg cursor-pointer transition-colors"
                >
                  Annuler
                </button>
                <button
                  type="button"
                  onClick={stopRecording}
                  className="px-3 py-1 bg-red-600 hover:bg-red-700 text-white text-xs font-bold rounded-lg flex items-center space-x-1.5 cursor-pointer shadow-xs transition-colors"
                >
                  <Square className="w-3 h-3 fill-current" />
                  <span>Terminer & Envoyer</span>
                </button>
              </div>
            </div>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleSend();
              }}
              className="flex items-center space-x-1.5"
            >
              {/* Hidden native camera trigger */}
              <input
                ref={cameraInputRef}
                type="file"
                accept="image/*"
                capture="environment"
                className="hidden"
                onChange={(e) => {
                  if (e.target.files && e.target.files[0]) {
                    handleFilePicked(e.target.files[0]);
                  }
                }}
              />

              {/* Hidden file picker trigger (accepts images, PDF, Word .docx, text and audio voice memos) */}
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*,application/pdf,.docx,.doc,.txt,audio/*,.m4a,.mp3,.wav,.ogg,.webm"
                className="hidden"
                onChange={(e) => {
                  if (e.target.files && e.target.files[0]) {
                    handleFilePicked(e.target.files[0]);
                  }
                }}
              />

              {/* Microphone Button (Record voice notes live) */}
              <button
                type="button"
                disabled={loading}
                onClick={startRecording}
                className="p-2 text-slate-500 hover:text-red-600 hover:bg-red-50 rounded-xl transition-colors cursor-pointer shrink-0"
                title="Dicter une note vocale ou enregistrer (Microphone)"
              >
                <Mic className="w-5 h-5 text-slate-600 hover:text-red-600" />
              </button>

              {/* Camera Button (Mobile / Field photos & receipts) */}
              <button
                type="button"
                disabled={loading}
                onClick={() => cameraInputRef.current?.click()}
                className="p-2 text-slate-500 hover:text-[#0f3854] hover:bg-slate-100 rounded-xl transition-colors cursor-pointer shrink-0"
                title="Prendre une photo de terrain ou reçu (Appareil photo)"
              >
                <Camera className="w-5 h-5 text-slate-600" />
              </button>

              {/* Paperclip Button (Files: audio, pdf, images) */}
              <button
                type="button"
                disabled={loading}
                onClick={() => fileInputRef.current?.click()}
                className="p-2 text-slate-500 hover:text-[#0f3854] hover:bg-slate-100 rounded-xl transition-colors cursor-pointer shrink-0"
                title="Joindre un fichier (Photo, Mémo vocal, PDF)"
              >
                <Paperclip className="w-5 h-5 text-slate-600" />
              </button>

              <input
                ref={inputRef}
                type="text"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder={
                  selectedFile
                    ? "Consigne pour Rocco (ex: 'Dossier Alstom')..."
                    : "Demandez à Rocco, parlez au micro ou déposez un fichier..."
                }
                className="flex-1 bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2 text-sm text-slate-800 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-cyan-500 focus:bg-white transition-all"
                disabled={loading}
              />

              <button
                type="submit"
                disabled={loading || (!input.trim() && !selectedFile)}
                className="p-2 bg-[#0f3854] hover:bg-[#16496d] disabled:opacity-40 text-white rounded-xl transition-all shadow-xs cursor-pointer shrink-0"
                title="Envoyer"
              >
                <Send className="w-4 h-4" />
              </button>
            </form>
          )}

          <p className="text-[10px] text-slate-400 text-center mt-1.5 flex items-center justify-center space-x-1.5 flex-wrap">
            <span>📷 Photos de terrain</span>
            <span>•</span>
            <span>🎙️ Notes vocales au micro</span>
            <span>•</span>
            <span>⚡ Reçus & Dires</span>
            <span>•</span>
            <span>Contrôle 100% avant enregistrement</span>
          </p>
        </div>
      </div>
    </div>
  );
};
