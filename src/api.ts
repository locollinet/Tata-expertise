import {
  Mission, Activity, Expense, Invoice, CreditNote, ReportDraft, Attendee, Photo, Communication,
  TravelOrder, RegisteredMail, AccountingEntry, DashboardSummary, BankReconciliationReport,
  DamageLine, IssuedReport, DeliverableType, DeliverableRequestPayload, ClientDirectoryEntry,
  FieldNote, MissionDeadline, DeadlineType, DeadlineStatus, KnowledgeItem, KnowledgeCategory,
  InboxPhotoRef,
} from '@shared/types.js';
import {
  scheduleAutoSyncToFirestore,
  ensureServerHydratedBeforeWrite,
  observeServerSyncHeaders,
  isServerKnownCloudHydrated,
} from './utils/firestoreSync.js';
import { uploadFileToCloudStorage, deleteFileFromCloudStorage, restoreMissingUploadsToServer } from './utils/storageSync.js';
import { compressPhotoForUpload } from './utils/imageCompression.js';

const BASE_URL = '/api';

const READ_ONLY_POST_PATHS = [
  '/assistant/chat',
  '/assistant/ingest',
  '/deliverable-docx',
  '/parse-attendance-sheet',
  '/clean-notes',
  '/compta/bank-reconciliation',
  '/sync/import-state',
  '/sync/mark-cloud-synced',
  '/photos/ai-caption',
  '/report/ai-draft',
  '/extract-deadlines',
  '/field-notes/transcribe',
  '/knowledge/import-file',
  '/invoices/proforma',
];

function shouldAutoSync(url: string, method?: string): boolean {
  const m = (method || 'GET').toUpperCase();
  if (m === 'GET' || m === 'HEAD') return false;
  return !READ_ONLY_POST_PATHS.some((p) => url.includes(p));
}

async function fetchJSON<T>(url: string, options?: RequestInit, _retriedAfterHydration = false): Promise<T> {
  const isMutating = shouldAutoSync(url, options?.method);
  if (isMutating) {
    await ensureServerHydratedBeforeWrite();
  }
  const res = await fetch(`${BASE_URL}${url}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...options?.headers,
    },
  });
  observeServerSyncHeaders(res.headers);

  // CRITICAL ANTI-GHOST-DATA GUARD FOR GET READS:
  // If Cloud Run just restarted / redeployed a fresh container (X-Sync-Cloud-Hydrated === '0'),
  // hydrate SQLite from Firestore immediately and transparently replay this GET request so
  // open browser tabs NEVER see the stale baked-in seed snapshot (e.g. old invoice # or 0h this week).
  if (
    !isMutating &&
    !_retriedAfterHydration &&
    !url.startsWith('/sync/') &&
    res.headers.get('X-Sync-Cloud-Hydrated') === '0'
  ) {
    const hydrated = await ensureServerHydratedBeforeWrite(true);
    if (hydrated || isServerKnownCloudHydrated()) {
      return fetchJSON<T>(url, options, true);
    }
  }

  if (!res.ok) {
    let errMsg = `Erreur HTTP ${res.status}`;
    try {
      const errData = await res.json();
      if (errData.error) errMsg = errData.error;
    } catch {}
    throw new Error(errMsg);
  }
  const data = await res.json();
  if (isMutating) {
    scheduleAutoSyncToFirestore();
  }
  return data;
}

export const api = {
  // Dashboard
  getDashboard: () => fetchJSON<DashboardSummary>('/dashboard'),

  // Missions / Dossiers
  getMissions: (query?: string, status?: string) => {
    const params = new URLSearchParams();
    if (query) params.set('q', query);
    if (status) params.set('status', status);
    return fetchJSON<Mission[]>(`/missions?${params.toString()}`);
  },
  getMission: (id: string) => fetchJSON<any>(`/missions/${encodeURIComponent(id)}`),
  createMission: (data: Partial<Mission>) => fetchJSON<{ id: string; message: string }>('/missions', {
    method: 'POST',
    body: JSON.stringify(data),
  }),
  updateMission: (id: string, data: Partial<Mission> & { stake_note?: string; stake_date?: string }) => fetchJSON<{ message: string; code?: string; stake_history?: any[]; adverse_parties?: any[] }>(`/missions/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  }),

  // Clients mémorisés & adresses de facturation
  getClients: () => fetchJSON<ClientDirectoryEntry[]>('/clients'),
  saveClient: (data: { name: string; billing_address?: string; default_contact?: string; insurer_company?: string }) =>
    fetchJSON<{ message: string }>('/clients', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  // Activities
  getActivities: (status?: string) =>
    fetchJSON<Array<Activity & {
      mission_title?: string;
      insurance_client?: string;
      insured_party?: string;
      mission_status?: string;
      billing_threshold?: number;
      mission_hourly_rate?: number;
      mission_travel_rate?: number;
      invoice_number?: string | null;
      invoice_status?: string | null;
    }>>(status ? `/activities?status=${encodeURIComponent(status)}` : '/activities'),
  addActivity: (data: Partial<Activity>) => fetchJSON<{ id: string; total_ht: number; message: string }>('/activities', {
    method: 'POST',
    body: JSON.stringify(data),
  }),
  updateActivity: (id: string, data: Partial<Activity>) => fetchJSON<{ id: string; hours: number; total_ht: number; message: string }>(`/activities/${id}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  }),
  deleteActivity: (id: string) => fetchJSON<{ message: string }>(`/activities/${id}`, {
    method: 'DELETE',
  }),
  splitActivity: (id: string, data: { target_mission_id: string; keep_percent?: number }) =>
    fetchJSON<{ original_id: string; created_id: string; message: string }>(`/activities/${id}/split`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  // Expenses
  getExpenses: (status?: string) =>
    fetchJSON<Array<Expense & {
      mission_title?: string;
      insurance_client?: string;
      insured_party?: string;
      mission_status?: string;
      invoice_number?: string | null;
      invoice_status?: string | null;
    }>>(status ? `/expenses?status=${encodeURIComponent(status)}` : '/expenses'),
  addExpense: async (data: Partial<Expense> & { receiptFile?: File | null }) => {
    if (data.receiptFile) {
      const fd = new FormData();
      if (data.mission_id) fd.append('mission_id', data.mission_id);
      if (data.date) fd.append('date', data.date);
      if (data.category) fd.append('category', data.category);
      if (data.label) fd.append('label', data.label);
      if (data.quantity !== undefined) fd.append('quantity', String(data.quantity));
      if (data.unit_price !== undefined) fd.append('unit_price', String(data.unit_price));
      if (data.vat_rate !== undefined) fd.append('vat_rate', String(data.vat_rate));
      if (data.is_refacturable !== undefined) fd.append('is_refacturable', String(data.is_refacturable));
      if (data.actual_cost_ttc !== undefined && data.actual_cost_ttc !== null) {
        fd.append('actual_cost_ttc', String(data.actual_cost_ttc));
      }
      if (data.sncf_discount_applied !== undefined) {
        fd.append('sncf_discount_applied', String(data.sncf_discount_applied));
      }
      fd.append('receipt', data.receiptFile);
      await ensureServerHydratedBeforeWrite();
      const res = await fetch(`${BASE_URL}/expenses`, { method: 'POST', body: fd });
      observeServerSyncHeaders(res.headers);
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `Erreur HTTP ${res.status}`);
      }
      const json = await res.json();
      if (json.receipt_filename) {
        await uploadFileToCloudStorage(json.receipt_filename, data.receiptFile, {
          originalName: json.receipt_original_name || data.receiptFile.name,
        });
      }
      scheduleAutoSyncToFirestore();
      return json;
    }
    return fetchJSON<{ id: string; total_ht: number; total_ttc: number; receipt_filename?: string; receipt_original_name?: string; message: string }>('/expenses', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },
  updateExpense: (id: string, data: Partial<Expense>) => fetchJSON<{ id: string; total_ht: number; total_ttc: number; message: string }>(`/expenses/${id}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  }),
  splitExpense: (id: string, data: { target_mission_id: string; keep_percent?: number }) =>
    fetchJSON<{ original_id: string; created_id: string; message: string }>(`/expenses/${id}/split`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  deleteExpense: async (id: string) => {
    const res = await fetchJSON<{ message: string; receipt_filename?: string | null; receipt_still_used?: boolean }>(`/expenses/${id}`, {
      method: 'DELETE',
    });
    if (res.receipt_filename && !res.receipt_still_used) await deleteFileFromCloudStorage(res.receipt_filename);
    return res;
  },
  uploadExpenseReceipt: async (id: string, file: File) => {
    const formData = new FormData();
    formData.append('receipt', file);
    await ensureServerHydratedBeforeWrite();
    const res = await fetch(`/api/expenses/${id}/receipt`, {
      method: 'POST',
      body: formData,
    });
    observeServerSyncHeaders(res.headers);
    if (!res.ok) throw new Error("Erreur lors de l'upload du justificatif");
    const json = await res.json() as { message: string; receipt_filename: string; receipt_original_name: string };
    if (json.receipt_filename) {
      await uploadFileToCloudStorage(json.receipt_filename, file, {
        originalName: json.receipt_original_name || file.name,
      });
    }
    scheduleAutoSyncToFirestore();
    return json;
  },
  removeExpenseReceipt: async (id: string) => {
    const res = await fetchJSON<{ message: string; receipt_filename?: string | null; receipt_still_used?: boolean }>(`/expenses/${id}/receipt`, {
      method: 'DELETE',
    });
    if (res.receipt_filename && !res.receipt_still_used) {
      await deleteFileFromCloudStorage(res.receipt_filename);
    }
    return res;
  },

  // Invoices
  getInvoices: () => fetchJSON<Invoice[]>('/invoices'),
  getInvoice: (id: string) => fetchJSON<Invoice>(`/invoices/${id}`),
  prepareInvoice: (data: {
    mission_id: string;
    activity_ids: string[];
    expense_ids: string[];
    subject?: string;
    case_title?: string;
    client_ref?: string;
    our_ref?: string;
    advance_amount?: number;
    group_by_category?: boolean;
    date?: string;
    split_details?: any;
    client_name?: string;
    client_address?: string;
    custom_lines?: Array<{
      description: string;
      quantity: number;
      time_spent: number | null;
      unit_price_ht: number;
    }>;
    emit_immediately?: boolean;
  }) =>
    fetchJSON<{ invoiceId: string; nextNum: string; totalHT: number; vatAmount: number; totalTTC: number; netPayable: number; status?: string; message: string }>('/invoices/prepare', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  updateInvoice: (id: string, data: { subject?: string; case_title?: string; client_ref?: string; our_ref?: string; advance_amount?: number; date?: string; lines?: any[]; client_name?: string; client_address?: string }) =>
    fetchJSON<{ message: string; totalHT: number; vatAmount: number; totalTTC: number; netPayable: number }>(`/invoices/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  emitInvoice: (id: string) => fetchJSON<{ message: string }>(`/invoices/${id}/emit`, { method: 'POST' }),
  cancelInvoice: (id: string) => fetchJSON<{ message: string }>(`/invoices/${id}/cancel`, { method: 'POST' }),
  deleteInvoice: (id: string, releaseItems = true) =>
    fetchJSON<{ message: string; released_activities?: number; released_expenses?: number }>(
      `/invoices/${id}?release_items=${releaseItems ? 'true' : 'false'}`,
      { method: 'DELETE' }
    ),
  recordPayment: (
    id: string,
    data: {
      payment_date?: string;
      payment_method?: string;
      paid_amount?: number;
      split_details?: any;
      payer_name?: string;
      split_index?: number;
      mode?: 'add' | 'set_total';
    }
  ) =>
    fetchJSON<{ message: string; status: string; paid_amount?: number; remaining_amount?: number; amount_received?: number }>(`/invoices/${id}/payment`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  exportProforma: async (
    format: 'docx' | 'pdf',
    payload: {
      mission_id?: string;
      mission_code?: string;
      date?: string;
      client_name: string;
      client_address: string;
      case_title: string;
      subject: string;
      client_ref?: string;
      our_ref?: string;
      vat_rate?: number;
      advance_amount?: number;
      split_details?: any;
      lines: Array<{
        description: string;
        quantity: number;
        time_spent: number | null;
        unit_price_ht: number;
      }>;
    }
  ): Promise<Blob> => {
    const res = await fetch(`${BASE_URL}/invoices/proforma/${format}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `Erreur lors de la génération de la proforma ${format.toUpperCase()}`);
    }
    return res.blob();
  },

  // Credit Notes (Avoirs)
  getCreditNotes: () => fetchJSON<CreditNote[]>('/credit-notes'),
  createCreditNote: (data: { original_invoice_id: string; reason: string; date?: string }) =>
    fetchJSON<{ id: string; credit_number: string; message: string }>('/credit-notes', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  // Reports
  getReportDraft: (missionId: string) => fetchJSON<ReportDraft>(`/reports/${missionId}`),
  updateReportDraft: (missionId: string, data: Partial<ReportDraft>) =>
    fetchJSON<{ message: string }>(`/reports/${missionId}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  saveReportDraft: (missionId: string, data: Partial<ReportDraft>) =>
    fetchJSON<{ message: string }>(`/reports/${missionId}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),

  // Volet 5 : Comptes du préjudice
  getDamageLines: (missionId: string) => fetchJSON<DamageLine[]>(`/missions/${missionId}/damage-lines`),
  addDamageLine: (missionId: string, data: Partial<DamageLine>) =>
    fetchJSON<{ id: string; message: string }>(`/missions/${missionId}/damage-lines`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  updateDamageLine: (id: string, data: Partial<DamageLine>) =>
    fetchJSON<{ message: string }>(`/damage-lines/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  deleteDamageLine: (id: string) =>
    fetchJSON<{ message: string }>(`/damage-lines/${id}`, {
      method: 'DELETE',
    }),

  // Volet 6 : Rapports émis (Packages datés + PJ numérotées)
  getIssuedReports: (missionId: string) => fetchJSON<IssuedReport[]>(`/missions/${missionId}/issued-reports`),
  addIssuedReport: async (missionId: string, data: (Partial<IssuedReport> & { file?: File | null }) | FormData) => {
    let fd: FormData;
    if (data instanceof FormData) {
      fd = data;
    } else {
      fd = new FormData();
      if (data.report_type) fd.append('report_type', data.report_type);
      if (data.title) fd.append('title', data.title);
      if (data.sent_date) fd.append('sent_date', data.sent_date);
      if (data.recipient) fd.append('recipient', data.recipient);
      if (data.notes) fd.append('notes', data.notes);
      if (data.attached_piece_numbers) fd.append('attached_piece_numbers', JSON.stringify(data.attached_piece_numbers));
      if (data.file) fd.append('file', data.file);
    }

    await ensureServerHydratedBeforeWrite();
    const res = await fetch(`${BASE_URL}/missions/${missionId}/issued-reports`, {
      method: 'POST',
      body: fd,
    });
    observeServerSyncHeaders(res.headers);
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `Erreur HTTP ${res.status}`);
    }
    const json = await res.json();
    const attached = fd.get('file');
    if (json.filename && attached instanceof File) {
      await uploadFileToCloudStorage(json.filename, attached, {
        originalName: json.original_name || attached.name,
      });
    }
    scheduleAutoSyncToFirestore();
    return json;
  },
  updateIssuedReport: (id: string, data: Partial<IssuedReport>) =>
    fetchJSON<{ message: string }>(`/issued-reports/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  deleteIssuedReport: async (id: string) => {
    const res = await fetchJSON<{ message: string; filename?: string | null }>(`/issued-reports/${id}`, {
      method: 'DELETE',
    });
    if (res.filename) await deleteFileFromCloudStorage(res.filename);
    return res;
  },

  // Photos
  uploadPhotosBatch: async (
    files: File[],
    opts: { missionId?: string | null; fieldNoteId?: string; photoGroup?: string; subSection?: string; caption?: string }
  ): Promise<{ photos: Array<Photo | InboxPhotoRef>; inbox: boolean; count: number }> => {
    const compressedFiles = await Promise.all(files.map((f) => compressPhotoForUpload(f)));
    const fd = new FormData();
    if (opts.missionId) fd.append('mission_id', opts.missionId);
    if (opts.fieldNoteId) fd.append('field_note_id', opts.fieldNoteId);
    if (opts.photoGroup) fd.append('photo_group', opts.photoGroup);
    if (opts.subSection) fd.append('sub_section', opts.subSection);
    if (opts.caption) fd.append('caption', opts.caption);
    for (const cf of compressedFiles) {
      fd.append('photos', cf, cf.name);
    }
    await ensureServerHydratedBeforeWrite();
    const res = await fetch(`${BASE_URL}/photos/batch`, { method: 'POST', body: fd });
    observeServerSyncHeaders(res.headers);
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `Erreur upload photos (${res.status})`);
    }
    const json = await res.json();
    const uploadedList = Array.isArray(json.photos) ? json.photos : [];
    for (let i = 0; i < uploadedList.length; i++) {
      const item = uploadedList[i];
      const cf = compressedFiles[i];
      if (item?.filename && cf) {
        await uploadFileToCloudStorage(item.filename, cf, {
          originalName: item.original_name || cf.name,
        });
      }
    }
    scheduleAutoSyncToFirestore();
    return json;
  },
  aiCaptionMissionPhotos: async (
    missionId: string,
    photoIds: string[],
    opts?: { contextNotes?: string; filenamesToEnsure?: string[] }
  ): Promise<{
    suggestions: Array<{ photo_id: string; photo_group: string; caption: string; order_index: number }>;
    model: string;
    analyzed_count: number;
  }> => {
    if (opts?.filenamesToEnsure && opts.filenamesToEnsure.length > 0) {
      await restoreMissingUploadsToServer(opts.filenamesToEnsure);
    }
    return fetchJSON(`/missions/${missionId}/photos/ai-caption`, {
      method: 'POST',
      body: JSON.stringify({ photo_ids: photoIds, context_notes: opts?.contextNotes || '' }),
    });
  },
  updatePhoto: (id: string, data: Partial<Photo>) =>
    fetchJSON<{ message: string }>(`/photos/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  deletePhoto: async (id: string) => {
    const res = await fetchJSON<{ message: string; filename?: string | null }>(`/photos/${id}`, { method: 'DELETE' });
    if (res.filename) await deleteFileFromCloudStorage(res.filename);
    return res;
  },

  // Notes de visite terrain & Capture Express
  getFieldNotes: (params?: { missionId?: string; inbox?: boolean }) => {
    const qs = new URLSearchParams();
    if (params?.missionId) qs.set('mission_id', params.missionId);
    if (params?.inbox) qs.set('inbox', '1');
    const qStr = qs.toString();
    return fetchJSON<FieldNote[]>(`/field-notes${qStr ? `?${qStr}` : ''}`);
  },
  createFieldNote: (data: Partial<FieldNote>) =>
    fetchJSON<FieldNote & { message?: string }>('/field-notes', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  updateFieldNote: (id: string, data: Partial<FieldNote>) =>
    fetchJSON<{ id: string; mission_id: string | null; mission_code: string; promoted_photos?: number; message: string }>(
      `/field-notes/${id}`,
      {
        method: 'PUT',
        body: JSON.stringify(data),
      }
    ),
  deleteFieldNote: (id: string) =>
    fetchJSON<{ message: string }>(`/field-notes/${id}`, { method: 'DELETE' }),
  transcribeFieldAudio: async (audioBlob: Blob, missionCode?: string): Promise<{ transcript: string; model: string }> => {
    const fd = new FormData();
    const ext = audioBlob.type.includes('mp4') ? 'm4a' : audioBlob.type.includes('ogg') ? 'ogg' : 'webm';
    fd.append('audio', audioBlob, `dictee_terrain.${ext}`);
    if (missionCode) fd.append('mission_code', missionCode);
    const res = await fetch(`${BASE_URL}/field-notes/transcribe`, { method: 'POST', body: fd });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `Erreur transcription audio (${res.status})`);
    }
    return res.json();
  },

  // Studio IA de co-rédaction de rapport
  aiDraftMissionReport: async (
    missionId: string,
    payload: {
      deliverable_type: DeliverableType;
      field_note_ids?: string[];
      photo_ids?: string[];
      document_ids?: string[];
      extra_instructions?: string;
      refine_section?: 'section_facts' | 'section_observations' | 'section_analysis' | 'section_conclusions';
      current_draft?: {
        section_facts?: string;
        section_observations?: string;
        section_analysis?: string;
        section_conclusions?: string;
      };
    },
    filenamesToEnsure?: string[]
  ): Promise<{
    section_facts: string;
    section_observations: string;
    section_analysis: string;
    section_conclusions: string;
    missing_points: string[];
    suggested_clauses: Array<{ title: string; content: string }>;
    ordered_photo_ids: string[];
    model: string;
  }> => {
    if (filenamesToEnsure && filenamesToEnsure.length > 0) {
      await restoreMissingUploadsToServer(filenamesToEnsure);
    }
    return fetchJSON(`/missions/${missionId}/report/ai-draft`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  // Pense-bête intelligent & Échéances
  updateMissionMemo: (missionId: string, memoNotes: string) =>
    fetchJSON<{ memo_notes: string; message: string }>(`/missions/${missionId}/memo`, {
      method: 'PUT',
      body: JSON.stringify({ memo_notes: memoNotes }),
    }),
  extractMissionDeadlines: (missionId: string, text: string, source?: string) =>
    fetchJSON<{
      proposals: Array<{ due_date: string; label: string; type: DeadlineType; source_excerpt: string }>;
      model: string;
    }>(`/missions/${missionId}/extract-deadlines`, {
      method: 'POST',
      body: JSON.stringify({ text, source }),
    }),
  getDeadlines: (params?: { missionId?: string; status?: DeadlineStatus }) => {
    const qs = new URLSearchParams();
    if (params?.missionId) qs.set('mission_id', params.missionId);
    if (params?.status) qs.set('status', params.status);
    const qStr = qs.toString();
    return fetchJSON<Array<MissionDeadline & { mission_title?: string; insurance_client?: string }>>(
      `/deadlines${qStr ? `?${qStr}` : ''}`
    );
  },
  createDeadlines: (
    items: Array<{ mission_id: string; due_date: string; label: string; type?: DeadlineType; source?: string; source_excerpt?: string; notes?: string }>
  ) =>
    fetchJSON<{ created: MissionDeadline[]; count: number }>('/deadlines', {
      method: 'POST',
      body: JSON.stringify({ items }),
    }),
  updateDeadline: (id: string, data: Partial<MissionDeadline>) =>
    fetchJSON<MissionDeadline>(`/deadlines/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  deleteDeadline: (id: string) =>
    fetchJSON<{ message: string }>(`/deadlines/${id}`, { method: 'DELETE' }),

  // Bibliothèque métier VP Expertise
  getKnowledgeItems: (category?: KnowledgeCategory) =>
    fetchJSON<KnowledgeItem[]>(`/knowledge${category ? `?category=${encodeURIComponent(category)}` : ''}`),
  createKnowledgeItem: (data: { category: KnowledgeCategory; title: string; tags?: string[]; content: string; source_filename?: string; is_active?: boolean }) =>
    fetchJSON<KnowledgeItem>('/knowledge', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  updateKnowledgeItem: (id: string, data: Partial<KnowledgeItem>) =>
    fetchJSON<KnowledgeItem>(`/knowledge/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  deleteKnowledgeItem: (id: string) =>
    fetchJSON<{ message: string }>(`/knowledge/${id}`, { method: 'DELETE' }),
  importKnowledgeFile: async (file: File): Promise<{ title: string; content: string; source_filename: string }> => {
    const fd = new FormData();
    fd.append('file', file);
    const res = await fetch(`${BASE_URL}/knowledge/import-file`, { method: 'POST', body: fd });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `Erreur import fichier (${res.status})`);
    }
    return res.json();
  },

  // Documents
  getDocuments: (missionId: string) => fetchJSON<any[]>(`/missions/${missionId}/documents`),
  updateDocument: (id: string, data: any) =>
    fetchJSON<{ message: string }>(`/documents/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  deleteDocument: async (id: string) => {
    const res = await fetchJSON<{ message: string; filename?: string | null }>(`/documents/${id}`, { method: 'DELETE' });
    if (res.filename) await deleteFileFromCloudStorage(res.filename);
    return res;
  },
  deleteMissionDocument: async (id: string) => {
    const res = await fetchJSON<{ message: string; filename?: string | null }>(`/documents/${id}`, { method: 'DELETE' });
    if (res.filename) await deleteFileFromCloudStorage(res.filename);
    return res;
  },

  // Attendees
  addAttendee: (dataOrMissionId: Partial<Attendee> | string, legacyData?: Partial<Attendee>) => {
    const payload = typeof dataOrMissionId === 'string'
      ? { ...legacyData, mission_id: dataOrMissionId }
      : dataOrMissionId;
    return fetchJSON<{ id: string; message: string }>('/attendees', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  addAttendeesBatch: (missionId: string, attendees: Array<Partial<Attendee>>, meetingLabel?: string, meetingDate?: string) =>
    fetchJSON<{ count: number; ids: string[]; message: string }>(`/missions/${missionId}/attendees/batch`, {
      method: 'POST',
      body: JSON.stringify({ attendees, meeting_label: meetingLabel, meeting_date: meetingDate }),
    }),
  parseAttendanceSheet: async (missionId: string, file?: File | null, text?: string) => {
    const fd = new FormData();
    if (file) fd.append('file', file);
    if (text) fd.append('text', text);
    const res = await fetch(`${BASE_URL}/missions/${missionId}/parse-attendance-sheet`, {
      method: 'POST',
      body: fd,
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `Erreur HTTP ${res.status}`);
    }
    return res.json() as Promise<{
      model: string;
      meeting_date?: string;
      meeting_label?: string;
      attendees: Array<{ name: string; role: string; organization: string; email?: string; present_on_site?: boolean; present_remote?: boolean }>;
      note?: string;
    }>;
  },
  cleanFieldNotes: (missionId: string, rawNotes: string) =>
    fetchJSON<{ cleaned_observations: string; model: string }>(`/missions/${missionId}/clean-notes`, {
      method: 'POST',
      body: JSON.stringify({ raw_notes: rawNotes }),
    }),
  getDeliverablePreview: (missionId: string, type: DeliverableType, docDate?: string, posture?: string) => {
    const params = new URLSearchParams({ type });
    if (docDate) params.set('doc_date', docDate);
    if (posture) params.set('posture', posture);
    return fetchJSON<any>(`/missions/${missionId}/deliverable-preview?${params.toString()}`);
  },
  generateDeliverableDocx: async (missionId: string, payload: DeliverableRequestPayload) => {
    const res = await fetch(`${BASE_URL}/missions/${missionId}/deliverable-docx`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `Erreur HTTP ${res.status}`);
    }
    const cd = res.headers.get('Content-Disposition') || '';
    const m = cd.match(/filename="?([^";]+)"?/i);
    const fileName = m ? m[1] : `VP_Expertise_${payload.deliverable_type}.docx`;
    const archivedFilename = res.headers.get('X-Archived-Filename');
    const blob = await res.blob();
    if (archivedFilename) {
      await uploadFileToCloudStorage(archivedFilename, blob, { originalName: fileName });
      scheduleAutoSyncToFirestore();
    }
    return { blob, fileName };
  },
  deleteAttendee: (id: string) => fetchJSON<{ message: string }>(`/attendees/${id}`, { method: 'DELETE' }),

  // Communications
  getCommunications: (missionId?: string, status?: string) => {
    const params = new URLSearchParams();
    if (missionId) params.set('mission_id', missionId);
    if (status) params.set('status', status);
    return fetchJSON<Communication[]>(`/communications?${params.toString()}`);
  },
  addCommunication: (dataOrMissionId: Partial<Communication> | string, legacyData?: Partial<Communication>) => {
    const payload = typeof dataOrMissionId === 'string'
      ? { ...legacyData, mission_id: dataOrMissionId }
      : dataOrMissionId;
    return fetchJSON<{ id: string; message: string }>('/communications', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  updateCommunication: (id: string, data: Partial<Communication>) => fetchJSON<{ message: string }>(`/communications/${id}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  }),
  toggleCommunicationReplied: (id: string, replied: boolean) =>
    fetchJSON<{ message: string }>(`/communications/${id}`, {
      method: 'PUT',
      body: JSON.stringify({ status: replied ? 'traite' : 'a_traiter' }),
    }),
  deleteCommunication: (id: string) =>
    fetchJSON<{ message: string }>(`/communications/${id}`, {
      method: 'DELETE',
    }),

  // Travels
  addTravel: (data: Partial<TravelOrder>) => fetchJSON<{ id: string; message: string }>('/travels', {
    method: 'POST',
    body: JSON.stringify(data),
  }),
  updateTravel: (id: string, data: Partial<TravelOrder>) => fetchJSON<{ message: string }>(`/travels/${id}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  }),

  // Registered Mails (LRAR)
  addLRAR: (data: Partial<RegisteredMail>) => fetchJSON<{ id: string; message: string }>('/lrar', {
    method: 'POST',
    body: JSON.stringify(data),
  }),
  updateLRAR: (id: string, data: Partial<RegisteredMail>) => fetchJSON<{ message: string }>(`/lrar/${id}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  }),
  deleteLRAR: (id: string) => fetchJSON<{ message: string }>(`/lrar/${id}`, {
    method: 'DELETE',
  }),

  // Accounting & Recurring Expenses
  getAccountingEntries: (month: string) => fetchJSON<{
    month: string;
    entries: AccountingEntry[];
    recurring_expenses: any[];
    vat_breakdown: Array<{
      label: string;
      rate_label: string;
      base_ht: number;
      vat_amount: number;
      total_ttc: number;
      count: number;
    }>;
    summary: {
      depenses_ht: number;
      depenses_tva: number;
      depenses_ttc: number;
      recettes_ht: number;
      recettes_tva: number;
      recettes_ttc: number;
      tva_nette_a_payer: number;
    };
  }>(`/compta/entries?month=${month}`),
  addAccountingEntry: async (data: (Partial<AccountingEntry> & { category?: string; receiptFile?: File | null }) | FormData) => {
    if (data instanceof FormData) {
      await ensureServerHydratedBeforeWrite();
      const res = await fetch(`${BASE_URL}/compta/entries`, { method: 'POST', body: data });
      observeServerSyncHeaders(res.headers);
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `Erreur HTTP ${res.status}`);
      }
      const json = await res.json();
      const receipt = data.get('receipt');
      if (json.receipt_filename && receipt instanceof File) {
        await uploadFileToCloudStorage(json.receipt_filename, receipt, {
          originalName: json.receipt_original_name || receipt.name,
        });
      }
      scheduleAutoSyncToFirestore();
      return json;
    }
    if (data.receiptFile) {
      const fd = new FormData();
      if (data.month) fd.append('month', data.month);
      if (data.type) fd.append('type', data.type);
      if (data.piece_number) fd.append('piece_number', data.piece_number);
      if (data.date) fd.append('date', data.date);
      if (data.invoice_number) fd.append('invoice_number', data.invoice_number);
      if (data.mission_code) fd.append('mission_code', data.mission_code);
      if (data.object) fd.append('object', data.object);
      if (data.party) fd.append('party', data.party);
      if (data.amount_ht !== undefined) fd.append('amount_ht', String(data.amount_ht));
      if (data.vat_rate !== undefined) fd.append('vat_rate', String(data.vat_rate));
      if (data.vat_amount !== undefined) fd.append('vat_amount', String(data.vat_amount));
      if (data.amount_ttc !== undefined) fd.append('amount_ttc', String(data.amount_ttc));
      if (data.frequency) fd.append('frequency', data.frequency);
      if (data.category) fd.append('category', data.category);
      if (data.comment) fd.append('comment', data.comment);
      fd.append('receipt', data.receiptFile);

      await ensureServerHydratedBeforeWrite();
      const res = await fetch(`${BASE_URL}/compta/entries`, { method: 'POST', body: fd });
      observeServerSyncHeaders(res.headers);
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `Erreur HTTP ${res.status}`);
      }
      const json = await res.json();
      if (json.receipt_filename) {
        await uploadFileToCloudStorage(json.receipt_filename, data.receiptFile, {
          originalName: json.receipt_original_name || data.receiptFile.name,
        });
      }
      scheduleAutoSyncToFirestore();
      return json;
    }
    return fetchJSON<{ id: string; receipt_filename?: string; receipt_original_name?: string; message: string }>('/compta/entries', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },
  updateAccountingEntry: async (id: string, data: (Partial<AccountingEntry> & { update_recurring_template?: boolean }) | FormData) => {
    if (data instanceof FormData) {
      await ensureServerHydratedBeforeWrite();
      const res = await fetch(`${BASE_URL}/compta/entries/${id}`, { method: 'PUT', body: data });
      observeServerSyncHeaders(res.headers);
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `Erreur HTTP ${res.status}`);
      }
      const json = await res.json();
      const receipt = data.get('receipt');
      if (json.receipt_filename && receipt instanceof File) {
        await uploadFileToCloudStorage(json.receipt_filename, receipt, {
          originalName: json.receipt_original_name || receipt.name,
        });
      }
      scheduleAutoSyncToFirestore();
      return json;
    }
    return fetchJSON<{ message: string; receipt_filename?: string; receipt_original_name?: string }>(`/compta/entries/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  },
  uploadAccountingReceipt: async (entryId: string, file: File) => {
    const fd = new FormData();
    fd.append('receipt', file);
    await ensureServerHydratedBeforeWrite();
    const res = await fetch(`${BASE_URL}/compta/entries/${entryId}/receipt`, {
      method: 'POST',
      body: fd,
    });
    observeServerSyncHeaders(res.headers);
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `Erreur HTTP ${res.status}`);
    }
    const json = await res.json() as { receipt_filename: string; receipt_original_name: string; message: string };
    if (json.receipt_filename) {
      await uploadFileToCloudStorage(json.receipt_filename, file, {
        originalName: json.receipt_original_name || file.name,
      });
    }
    scheduleAutoSyncToFirestore();
    return json;
  },
  uploadAccountingEntryReceipt: async (entryId: string, file: File) => {
    const fd = new FormData();
    fd.append('receipt', file);
    await ensureServerHydratedBeforeWrite();
    const res = await fetch(`${BASE_URL}/compta/entries/${entryId}/receipt`, {
      method: 'POST',
      body: fd,
    });
    observeServerSyncHeaders(res.headers);
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `Erreur HTTP ${res.status}`);
    }
    const json = await res.json() as { receipt_filename: string; receipt_original_name: string; message: string };
    if (json.receipt_filename) {
      await uploadFileToCloudStorage(json.receipt_filename, file, {
        originalName: json.receipt_original_name || file.name,
      });
    }
    scheduleAutoSyncToFirestore();
    return json;
  },
  deleteAccountingReceipt: async (entryId: string) => {
    const res = await fetchJSON<{ message: string; receipt_filename?: string | null; receipt_still_used?: boolean }>(`/compta/entries/${entryId}/receipt`, {
      method: 'DELETE',
    });
    if (res.receipt_filename && !res.receipt_still_used) {
      await deleteFileFromCloudStorage(res.receipt_filename);
    }
    return res;
  },
  deleteAccountingEntry: (id: string) =>
    fetchJSON<{ message: string }>(`/compta/entries/${id}`, {
      method: 'DELETE',
    }),
  getRecurringExpenses: () => fetchJSON<any[]>('/compta/recurring'),
  addRecurringExpense: (data: any) => fetchJSON<{ id: string; message: string }>('/compta/recurring', {
    method: 'POST',
    body: JSON.stringify(data),
  }),
  updateRecurringExpense: (id: string, data: any) => fetchJSON<{ message: string }>(`/compta/recurring/${id}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  }),
  deleteRecurringExpense: (id: string) => fetchJSON<{ message: string }>(`/compta/recurring/${id}`, {
    method: 'DELETE',
  }),

  // Rapprochement Bancaire IA ("Tout est carré")
  reconcileBankStatement: async (month: string, file: File): Promise<BankReconciliationReport> => {
    const formData = new FormData();
    formData.append('month', month);
    formData.append('statement', file);
    const res = await fetch('/api/compta/bank-reconciliation', {
      method: 'POST',
      body: formData,
    });
    observeServerSyncHeaders(res.headers);
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `Erreur de rapprochement bancaire (${res.status})`);
    }
    const report = await res.json() as BankReconciliationReport & { statement_filename?: string };
    if (report.statement_filename) {
      await uploadFileToCloudStorage(report.statement_filename, file, {
        originalName: file.name,
      });
    }
    scheduleAutoSyncToFirestore();
    return report;
  },
  addAccountingEntryFromBank: (data: {
    month: string;
    date: string;
    object: string;
    party: string;
    amount_ttc: number;
    vat_rate?: number;
    category?: string;
    comment?: string;
    type?: 'depense' | 'recette';
    is_refund_note?: boolean;
  }) => fetchJSON<{ id: string; message: string }>('/compta/entries-from-bank', {
    method: 'POST',
    body: JSON.stringify(data),
  }),

  // AI Assistant (Gemini Flash & Ingestion Terrain)
  askAssistant: async (data: {
    message: string;
    history?: any[];
    missionId?: string;
    file?: File | null;
    attachedFiles?: Array<{ filename: string; original_name?: string; mime_type?: string; size?: number }>;
  }): Promise<{
    kind?: 'error';
    status?: number;
    error?: string;
    retryable?: boolean;
    reply: string;
    model?: string;
    hasKey: boolean;
    attachedFile?: { filename: string; original_name: string; mime_type: string; size: number };
  }> => {
    let res: Response;
    if (data.file) {
      const fd = new FormData();
      fd.append('file', data.file);
      fd.append('message', data.message);
      if (data.missionId) fd.append('missionId', data.missionId);
      if (data.history) fd.append('history', JSON.stringify(data.history));
      if (data.attachedFiles && data.attachedFiles.length > 0) {
        fd.append('attachedFiles', JSON.stringify(data.attachedFiles));
      }
      res = await fetch(`${BASE_URL}/assistant/chat`, {
        method: 'POST',
        body: fd,
      });
    } else {
      res = await fetch(`${BASE_URL}/assistant/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: data.message,
          history: data.history,
          missionId: data.missionId,
          attachedFiles: data.attachedFiles,
        }),
      });
    }
    const contentType = res.headers.get('content-type') || '';
    const rawText = await res.text();
    let parsed: any = null;
    if (contentType.includes('application/json') || rawText.trim().startsWith('{')) {
      try {
        parsed = JSON.parse(rawText);
      } catch {
        parsed = null;
      }
    }
    if (!parsed || typeof parsed !== 'object') {
      console.error('[askAssistant] Réponse non-JSON reçue', {
        status: res.status,
        contentType,
        snippet: rawText.slice(0, 200),
      });
      throw new Error(
        res.status >= 500
          ? `Le serveur IA a renvoyé une réponse invalide (HTTP ${res.status}). Cliquez sur Réessayer.`
          : `Réponse inattendue du serveur (HTTP ${res.status}).`
      );
    }
    if (!res.ok) {
      throw new Error(parsed.error || parsed.message || `Erreur HTTP ${res.status}`);
    }
    return parsed;
  },
  ingestDocument: async (formData: FormData) => {
    const res = await fetch('/api/assistant/ingest', {
      method: 'POST',
      body: formData,
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `Erreur d'ingestion (${res.status})`);
    }
    return res.json();
  },
  commitAssistantAction: (data: any) => fetchJSON<{
    success: boolean;
    message: string;
    id?: string;
    mission_code?: string;
  }>('/assistant/commit-action', {
    method: 'POST',
    body: JSON.stringify(data),
  }),
};
