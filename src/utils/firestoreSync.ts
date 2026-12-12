import {
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  collection,
  query,
  where,
  writeBatch,
  serverTimestamp,
  Timestamp,
} from 'firebase/firestore';
import { db, auth, handleFirestoreError, OperationType } from '../firebase.js';
import firebaseConfig from '../../firebase-applet-config.json';

export const CABINET_WORKSPACE_ID = 'vp_expertise_cabinet';

export const FIREBASE_BLAZE_UPGRADE_URL = `https://console.firebase.google.com/project/${firebaseConfig.projectId}/firestore/databases/${firebaseConfig.firestoreDatabaseId}/data?openUpgradeDialog=true`;

export const CABINET_AUTHORIZED_EMAILS = [
  'valentine.pecheux@vpexpertise.com',
  'locollinet@gmail.com',
] as const;

export function isAuthorizedCabinetEmail(email?: string | null): boolean {
  if (!email) return false;
  return (CABINET_AUTHORIZED_EMAILS as readonly string[]).includes(email.trim().toLowerCase());
}

export interface CabinetStatePayload {
  missions: Record<string, any>[];
  invoices: Record<string, any>[];
  credit_notes: Record<string, any>[];
  activities: Record<string, any>[];
  expenses: Record<string, any>[];
  accounting_entries: Record<string, any>[];
  report_drafts: Record<string, any>[];
  recurring_expenses?: Record<string, any>[];
  attendees?: Record<string, any>[];
  communications?: Record<string, any>[];
  damage_lines?: Record<string, any>[];
  issued_reports?: Record<string, any>[];
  travel_orders?: Record<string, any>[];
  registered_mails?: Record<string, any>[];
  documents?: Record<string, any>[];
  photos?: Record<string, any>[];
  client_directory?: Record<string, any>[];
  field_notes?: Record<string, any>[];
  mission_deadlines?: Record<string, any>[];
  knowledge_items?: Record<string, any>[];
  sync_migrations?: Array<{ key: string; value: string }>;
}

export interface FirestoreCabinetStatus {
  signedIn: boolean;
  emailVerified: boolean;
  authorized: boolean;
  hasCloudData: boolean;
  workspaceId: string;
  totalMissions: number;
  totalInvoices: number;
  totalAccountingEntries: number;
  totalReportDrafts: number;
  updatedAt: string | null;
}

export type CloudSyncActivityState = 'idle' | 'syncing' | 'synced' | 'error';

export interface CloudSyncStatusDetail {
  state: CloudSyncActivityState;
  errorMessage?: string | null;
  errorCode?: string | null;
  isQuotaError?: boolean;
  pendingChanges?: boolean;
  lastSyncedAt?: string | null;
  chunksWrittenLast?: number;
  retryAttempt?: number;
}

const SCHEMA_VERSION = 2;
const TAB_ID = `tab_${Math.random().toString(36).slice(2, 10)}_${Date.now().toString(36)}`;
const SYNC_CHANNEL_NAME = 'vp-expertise-sync-v2';
const SYNC_STORAGE_EVENT_KEY = 'vp_expertise_sync_broadcast_v2';

let knownCabinetCloudReady = false;
let lastHydratedCloudUpdatedAt: string | null = null;
let knownServerInstanceId: string | null = null;
let knownServerCloudHydrated = false;
let lastServerCheckAt = 0;
let activePreWriteHydrationPromise: Promise<boolean> | null = null;
let isPushingToCloud = false;
let activePushPromise: Promise<any> | null = null;
let needsRepushAfterCurrent = false;
let localMutationSeq = 0;
let otherTabBusyUntil = 0;
let autoSyncTimer: ReturnType<typeof setTimeout> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let consecutiveFailureCount = 0;

// Content hashes of every chunk currently known to be stored in Firestore -> enables ~30x write reduction
const lastSyncedChunkHashes = new Map<string, string>();

/**
 * Inspect server sync headers on every API response so a Cloud Run cold-start / container recycle
 * is detected immediately (even before the next write or visibility event).
 */
export function observeServerSyncHeaders(headers: Headers | null | undefined): void {
  if (!headers) return;
  const inst = headers.get('X-Sync-Server-Instance');
  const hydratedHeader = headers.get('X-Sync-Cloud-Hydrated');
  if (inst) {
    if (knownServerInstanceId && knownServerInstanceId !== inst) {
      // Container recycled! Require verification/hydration before trusting local SQLite.
      knownServerCloudHydrated = hydratedHeader === '1';
      lastServerCheckAt = 0;
    }
    knownServerInstanceId = inst;
  }
  if (hydratedHeader === '1') {
    knownServerCloudHydrated = true;
    lastServerCheckAt = Date.now();
  } else if (hydratedHeader === '0') {
    knownServerCloudHydrated = false;
  }
}

export function isServerKnownCloudHydrated(): boolean {
  return knownServerCloudHydrated;
}

async function fetchServerSyncStatus(): Promise<{
  serverInstanceId: string | null;
  cloudHydrated: boolean;
  hasUnsyncedLocalChanges: boolean;
  lastCloudUpdatedAt: string | null;
} | null> {
  try {
    const res = await fetch('/api/sync/status');
    observeServerSyncHeaders(res.headers);
    if (!res.ok) return null;
    const data = await res.json();
    const serverInstanceId = typeof data?.serverInstanceId === 'string' ? data.serverInstanceId : null;
    const cloudHydrated = Boolean(data?.cloudHydrated || data?.lastCloudUpdatedAt);
    if (serverInstanceId) knownServerInstanceId = serverInstanceId;
    knownServerCloudHydrated = cloudHydrated;
    lastServerCheckAt = Date.now();
    return {
      serverInstanceId,
      cloudHydrated,
      hasUnsyncedLocalChanges: Boolean(data?.hasUnsyncedLocalChanges),
      lastCloudUpdatedAt: data?.lastCloudUpdatedAt || null,
    };
  } catch {
    return null;
  }
}

/**
 * CRITICAL ANTI-DATA-LOSS GUARD:
 * Before ANY mutating API call (POST/PUT/DELETE) executes from an authorized cabinet session,
 * guarantee that the Cloud Run container serving SQLite is hydrated from Firestore.
 * Prevents a freshly cold-started container (populated only with historical_seed.json) from
 * accepting a new pointage and then overwriting Firestore with stale seeded data!
 */
export async function ensureServerHydratedBeforeWrite(forceCheck = false): Promise<boolean> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified || !isAuthorizedCabinetEmail(user.email)) return false;

  // Fast path: server was verified hydrated within the last 15 seconds (0 extra HTTP overhead during rapid pointage!)
  if (!forceCheck && knownServerCloudHydrated && Date.now() - lastServerCheckAt < 15000) {
    return false;
  }

  if (activePreWriteHydrationPromise) {
    return activePreWriteHydrationPromise;
  }

  activePreWriteHydrationPromise = (async (): Promise<boolean> => {
    const prevInstance = knownServerInstanceId;
    const status = await fetchServerSyncStatus();
    if (!status) {
      // Network error checking status — do not block the actual API call (it will fail naturally if offline)
      return false;
    }

    const instanceChanged = Boolean(prevInstance && status.serverInstanceId && prevInstance !== status.serverInstanceId);
    if (status.cloudHydrated && !instanceChanged) {
      return false;
    }

    // Container is fresh / unhydrated (last_cloud_updated_at IS NULL) or instance rotated without hydration!
    const cloudStatus = await getFirestoreCabinetStatus();
    if (!cloudStatus.authorized || !cloudStatus.hasCloudData) {
      // First-ever workspace bootstrap (no Firestore data yet): allow write cleanly
      knownServerCloudHydrated = true;
      lastServerCheckAt = Date.now();
      return false;
    }

    // Hydrate the freshly restarted server from Firestore BEFORE letting any stale seeded data reach the UI or writes!
    const res = await hydrateBackendFromFirestore(true, false, 'cold_start');
    knownServerCloudHydrated = true;
    lastServerCheckAt = Date.now();
    if (res.hydrated && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('vp-cloud-rehydrated'));
    }
    return Boolean(res.hydrated);
  })();

  try {
    return await activePreWriteHydrationPromise;
  } finally {
    activePreWriteHydrationPromise = null;
  }
}

/**
 * Called when returning to an open browser tab (Mac/iPhone wake).
 * Reliably detects Cloud Run scale-to-zero restarts even though seedData() pre-populates 385 missions!
 */
export async function checkAndRecoverColdStartOnWake(): Promise<boolean> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified || !isAuthorizedCabinetEmail(user.email)) return false;

  const prevInstance = knownServerInstanceId;
  const status = await fetchServerSyncStatus();
  if (!status) return false;

  const instanceChanged = Boolean(prevInstance && status.serverInstanceId && prevInstance !== status.serverInstanceId);
  if (status.cloudHydrated && !instanceChanged) {
    return false;
  }

  const cloudStatus = await getFirestoreCabinetStatus();
  if (!cloudStatus.authorized || !cloudStatus.hasCloudData) {
    return false;
  }

  const res = await hydrateBackendFromFirestore(true, false, 'cold_start');
  knownServerCloudHydrated = true;
  lastServerCheckAt = Date.now();
  return Boolean(res.hydrated);
}

let lastCloudSyncStatus: CloudSyncStatusDetail = {
  state: 'idle',
  errorMessage: null,
  errorCode: null,
  isQuotaError: false,
  pendingChanges: false,
  lastSyncedAt: null,
};

export function getCloudSyncStatusDetail(): CloudSyncStatusDetail {
  return { ...lastCloudSyncStatus };
}

function emitCloudSyncActivity(
  state: CloudSyncActivityState,
  extra?: Partial<Omit<CloudSyncStatusDetail, 'state'>>
) {
  lastCloudSyncStatus = {
    ...lastCloudSyncStatus,
    ...(extra || {}),
    state,
    ...(state === 'synced'
      ? {
          errorMessage: null,
          errorCode: null,
          isQuotaError: false,
          pendingChanges: false,
          retryAttempt: 0,
          lastSyncedAt: extra?.lastSyncedAt || new Date().toISOString(),
        }
      : {}),
  };
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent<CloudSyncStatusDetail>('vp-cloud-sync-activity', {
        detail: { ...lastCloudSyncStatus },
      })
    );
  }
}

interface TabSyncMessage {
  type: 'local-mutation' | 'push-start' | 'push-complete' | 'push-error';
  tabId: string;
  at: number;
  updatedAt?: string | null;
  chunkHashes?: Record<string, string>;
}

let broadcastChannel: BroadcastChannel | null = null;

function getBroadcastChannel(): BroadcastChannel | null {
  if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') return null;
  if (!broadcastChannel) {
    try {
      broadcastChannel = new BroadcastChannel(SYNC_CHANNEL_NAME);
    } catch {
      broadcastChannel = null;
    }
  }
  return broadcastChannel;
}

function postTabSyncMessage(msg: Omit<TabSyncMessage, 'tabId' | 'at'>) {
  if (typeof window === 'undefined') return;
  const full: TabSyncMessage = { ...msg, tabId: TAB_ID, at: Date.now() };
  try {
    getBroadcastChannel()?.postMessage(full);
  } catch {
    // Ignore channel errors
  }
  try {
    localStorage.setItem(SYNC_STORAGE_EVENT_KEY, JSON.stringify(full));
  } catch {
    // Ignore quota/private-mode storage errors
  }
}

function sanitizeValue(value: any): any {
  if (value === undefined) return null;
  if (value === null) return null;
  if (typeof value === 'number' && !Number.isFinite(value)) return null;
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeValue(item));
  }
  if (typeof value === 'object' && !(value instanceof Date) && !(value instanceof Timestamp)) {
    const clean: Record<string, any> = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) {
        clean[k] = sanitizeValue(v);
      }
    }
    return clean;
  }
  return value;
}

function canonicalStableStringify(value: any): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'string') return JSON.stringify(value);
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (value instanceof Timestamp) return JSON.stringify(value.toDate().toISOString());
  if (Array.isArray(value)) {
    return '[' + value.map((item) => canonicalStableStringify(item)).join(',') + ']';
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value).sort();
    const parts: string[] = [];
    for (const k of keys) {
      const v = value[k];
      if (v !== undefined) {
        parts.push(`${JSON.stringify(k)}:${canonicalStableStringify(v)}`);
      }
    }
    return '{' + parts.join(',') + '}';
  }
  return 'null';
}

function hashChunkItems(items: Record<string, any>[]): string {
  const str = canonicalStableStringify(items);
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + ((i & 0xff) << 1);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${str.length}:${(h1 >>> 0).toString(36)}:${(h2 >>> 0).toString(36)}`;
}

function classifyCloudSyncError(err: any): {
  code: string;
  isQuotaError: boolean;
  userMessage: string;
} {
  const rawCode = String(err?.code || '').toLowerCase();
  const rawMsg = String(err?.message || err || '');
  const combined = `${rawCode} ${rawMsg}`.toLowerCase();

  if (
    rawCode === 'resource-exhausted' ||
    combined.includes('resource-exhausted') ||
    combined.includes('resource_exhausted') ||
    combined.includes('quota') ||
    combined.includes('free tier') ||
    combined.includes('429')
  ) {
    return {
      code: 'resource-exhausted',
      isQuotaError: true,
      userMessage:
        'Quota gratuit Firebase Firestore atteint : vos derniers pointages sont bien enregistrés sur le serveur mais PAS encore synchronisés dans le Cloud. Passez la base en formule Pay-as-you-go (Blaze) ou réessayez après réinitialisation du quota.',
    };
  }

  if (rawCode === 'permission-denied' || combined.includes('permission-denied')) {
    return {
      code: 'permission-denied',
      isQuotaError: false,
      userMessage:
        'Session Firebase expirée ou droits insuffisants : reconnectez-vous avec valentine.pecheux@vpexpertise.com pour sauvegarder dans le Cloud.',
    };
  }

  if (
    rawCode === 'unavailable' ||
    rawCode === 'deadline-exceeded' ||
    combined.includes('offline') ||
    combined.includes('failed to fetch') ||
    combined.includes('network')
  ) {
    return {
      code: rawCode || 'unavailable',
      isQuotaError: false,
      userMessage:
        'Connexion Internet ou Firebase momentanément interrompue : vos saisies attendent la reconnexion pour être sauvegardées dans le Cloud.',
    };
  }

  return {
    code: rawCode || 'unknown',
    isQuotaError: false,
    userMessage: rawMsg
      ? `Échec de la sauvegarde Cloud Firebase : ${rawMsg.slice(0, 180)}`
      : 'Échec de la sauvegarde Cloud Firebase. Cliquez sur « Réessayer ».',
  };
}

function chunkArray<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

function formatUpdatedAt(raw: any): string | null {
  if (raw && typeof raw.toDate === 'function') {
    return raw.toDate().toISOString();
  }
  if (typeof raw === 'string') return raw;
  return null;
}

async function readChunksFromWorkspace(
  workspaceId: string,
  filterField: 'workspaceId' | 'ownerId',
  filterValue: string,
  captureHashes = false
): Promise<CabinetStatePayload> {
  const datasetsPath = `workspaces/${workspaceId}/datasets`;
  let chunksSnap;
  try {
    const q = query(collection(db, datasetsPath), where(filterField, '==', filterValue));
    chunksSnap = await getDocs(q);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, datasetsPath);
  }

  if (captureHashes) {
    lastSyncedChunkHashes.clear();
  }

  const grouped: Record<string, Array<{ idx: number; items: any[] }>> = {};
  chunksSnap.forEach((docSnap) => {
    const d = docSnap.data();
    const entity = String(d.entity || '');
    const items = Array.isArray(d.items) ? d.items : [];
    if (captureHashes) {
      lastSyncedChunkHashes.set(docSnap.id, hashChunkItems(items));
    }
    if (!grouped[entity]) grouped[entity] = [];
    grouped[entity].push({
      idx: Number(d.chunkIndex || 0),
      items,
    });
  });

  const flatten = (entity: string): Record<string, any>[] => {
    const list = grouped[entity] || [];
    list.sort((a, b) => a.idx - b.idx);
    return list.flatMap((c) => c.items);
  };

  const opItems = flatten('operational');
  const byOpTable = (table: string) =>
    opItems
      .filter((it) => it.__table === table)
      .map(({ __table, ...rest }) => rest);

  return {
    missions: flatten('missions'),
    invoices: flatten('invoices'),
    credit_notes: flatten('credit_notes'),
    activities: flatten('activities'),
    expenses: flatten('expenses'),
    accounting_entries: flatten('accounting_entries'),
    report_drafts: flatten('report_drafts'),
    recurring_expenses: byOpTable('recurring_expenses'),
    attendees: byOpTable('attendees'),
    communications: byOpTable('communications'),
    damage_lines: byOpTable('damage_lines'),
    issued_reports: byOpTable('issued_reports'),
    travel_orders: byOpTable('travel_orders'),
    registered_mails: byOpTable('registered_mails'),
    documents: byOpTable('documents'),
    photos: byOpTable('photos'),
    client_directory: byOpTable('client_directory'),
    field_notes: byOpTable('field_notes'),
    mission_deadlines: byOpTable('mission_deadlines'),
    knowledge_items: byOpTable('knowledge_items'),
    sync_migrations: byOpTable('sync_migrations') as Array<{ key: string; value: string }>,
  };
}

export async function getFirestoreCabinetStatus(): Promise<FirestoreCabinetStatus> {
  const user = auth.currentUser;
  if (!user) {
    knownCabinetCloudReady = false;
    return {
      signedIn: false,
      emailVerified: false,
      authorized: false,
      hasCloudData: false,
      workspaceId: CABINET_WORKSPACE_ID,
      totalMissions: 0,
      totalInvoices: 0,
      totalAccountingEntries: 0,
      totalReportDrafts: 0,
      updatedAt: null,
    };
  }

  const authorized = Boolean(user.emailVerified) && isAuthorizedCabinetEmail(user.email);
  if (!authorized) {
    knownCabinetCloudReady = false;
    return {
      signedIn: true,
      emailVerified: Boolean(user.emailVerified),
      authorized: false,
      hasCloudData: false,
      workspaceId: CABINET_WORKSPACE_ID,
      totalMissions: 0,
      totalInvoices: 0,
      totalAccountingEntries: 0,
      totalReportDrafts: 0,
      updatedAt: null,
    };
  }

  const wsPath = `workspaces/${CABINET_WORKSPACE_ID}`;
  try {
    const snap = await getDoc(doc(db, 'workspaces', CABINET_WORKSPACE_ID));
    if (!snap.exists()) {
      knownCabinetCloudReady = false;
      return {
        signedIn: true,
        emailVerified: true,
        authorized: true,
        hasCloudData: false,
        workspaceId: CABINET_WORKSPACE_ID,
        totalMissions: 0,
        totalInvoices: 0,
        totalAccountingEntries: 0,
        totalReportDrafts: 0,
        updatedAt: null,
      };
    }

    const data = snap.data();
    knownCabinetCloudReady = true;
    return {
      signedIn: true,
      emailVerified: true,
      authorized: true,
      hasCloudData: true,
      workspaceId: CABINET_WORKSPACE_ID,
      totalMissions: Number(data.totalMissions || 0),
      totalInvoices: Number(data.totalInvoices || 0),
      totalAccountingEntries: Number(data.totalAccountingEntries || 0),
      totalReportDrafts: Number(data.totalReportDrafts || 0),
      updatedAt: formatUpdatedAt(data.updatedAt),
    };
  } catch (err: any) {
    if (err?.code === 'permission-denied') {
      handleFirestoreError(err, OperationType.GET, wsPath);
    }
    return {
      signedIn: true,
      emailVerified: Boolean(user.emailVerified),
      authorized,
      hasCloudData: false,
      workspaceId: CABINET_WORKSPACE_ID,
      totalMissions: 0,
      totalInvoices: 0,
      totalAccountingEntries: 0,
      totalReportDrafts: 0,
      updatedAt: null,
    };
  }
}

export interface PushCabinetResult {
  chunksWritten: number;
  totalChunks: number;
  totalMissions: number;
  totalInvoices: number;
  totalAccountingEntries: number;
  totalReportDrafts: number;
}

async function executeSerializedPush(
  providedPayload?: CabinetStatePayload,
  forceFullWrite = false
): Promise<PushCabinetResult> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Connectez-vous avec votre compte cabinet (valentine.pecheux@vpexpertise.com) pour synchroniser Firebase.');
  }
  if (!user.emailVerified || !isAuthorizedCabinetEmail(user.email)) {
    throw new Error(`Le compte ${user.email || 'actuel'} n’est pas autorisé à accéder à l’espace VP Expertise.`);
  }

  // CRITICAL: Lock BEFORE fetching server state so onSnapshot in this tab or another tab never races mid-push
  isPushingToCloud = true;
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
  postTabSyncMessage({ type: 'push-start' });
  emitCloudSyncActivity('syncing', { pendingChanges: true });

  const wsPath = `workspaces/${CABINET_WORKSPACE_ID}`;
  const wsRef = doc(db, 'workspaces', CABINET_WORKSPACE_ID);

  try {
    let payload = providedPayload;
    let exportedMutationCounter = -1;
    let exportedCloudHydrated: string | null = null;
    if (!payload) {
      const res = await fetch('/api/sync/export-state');
      observeServerSyncHeaders(res.headers);
      if (!res.ok) {
        throw new Error("Impossible d'exporter l'état du cabinet pour la synchronisation Firebase.");
      }
      const headerCounter = res.headers.get('X-Sync-Mutation-Counter');
      if (headerCounter !== null && headerCounter !== '') {
        exportedMutationCounter = Number(headerCounter);
      }
      exportedCloudHydrated = res.headers.get('X-Sync-Cloud-Hydrated');
      payload = (await res.json()) as CabinetStatePayload;
    }

    const uid = user.uid;
    const missions = payload.missions || [];
    const invoices = payload.invoices || [];
    const creditNotes = payload.credit_notes || [];
    const activities = payload.activities || [];
    const expenses = payload.expenses || [];
    const accountingEntries = payload.accounting_entries || [];
    const reportDrafts = payload.report_drafts || [];

    const operationalBundle = [
      ...(payload.recurring_expenses || []).map((r) => ({ __table: 'recurring_expenses', ...r })),
      ...(payload.attendees || []).map((r) => ({ __table: 'attendees', ...r })),
      ...(payload.communications || []).map((r) => ({ __table: 'communications', ...r })),
      ...(payload.damage_lines || []).map((r) => ({ __table: 'damage_lines', ...r })),
      ...(payload.issued_reports || []).map((r) => ({ __table: 'issued_reports', ...r })),
      ...(payload.travel_orders || []).map((r) => ({ __table: 'travel_orders', ...r })),
      ...(payload.registered_mails || []).map((r) => ({ __table: 'registered_mails', ...r })),
      ...(payload.documents || []).map((r) => ({ __table: 'documents', ...r })),
      ...(payload.photos || []).map((r) => ({ __table: 'photos', ...r })),
      ...(payload.client_directory || []).map((r) => ({ __table: 'client_directory', ...r })),
      ...(payload.field_notes || []).map((r) => ({ __table: 'field_notes', ...r })),
      ...(payload.mission_deadlines || []).map((r) => ({ __table: 'mission_deadlines', ...r })),
      ...(payload.knowledge_items || []).map((r) => ({ __table: 'knowledge_items', ...r })),
      ...(payload.sync_migrations || []).map((r) => ({ __table: 'sync_migrations', ...r })),
    ];

    const chunkSpecs: Array<{
      id: string;
      entity: string;
      chunkIndex: number;
      items: Record<string, any>[];
      hash: string;
    }> = [];

    const pushEntityChunks = (entity: string, list: Record<string, any>[], chunkSize: number) => {
      const parts = chunkArray(list, chunkSize);
      parts.forEach((items, idx) => {
        const sanitized = items.map((item) => sanitizeValue(item));
        chunkSpecs.push({
          id: `${entity}_${String(idx).padStart(2, '0')}`,
          entity,
          chunkIndex: idx,
          items: sanitized,
          hash: hashChunkItems(sanitized),
        });
      });
    };

    pushEntityChunks('missions', missions, 80);
    pushEntityChunks('invoices', invoices, 150);
    pushEntityChunks('accounting_entries', accountingEntries, 500);
    pushEntityChunks('report_drafts', reportDrafts, 160);
    if (creditNotes.length > 0) pushEntityChunks('credit_notes', creditNotes, 200);
    if (activities.length > 0) pushEntityChunks('activities', activities, 300);
    if (expenses.length > 0) pushEntityChunks('expenses', expenses, 300);
    if (operationalBundle.length > 0) pushEntityChunks('operational', operationalBundle, 300);

    const chunkIds = chunkSpecs.map((c) => c.id);

    const existingWs = await getDoc(wsRef);
    const existingMissionsCount = existingWs.exists() ? Number(existingWs.data()?.totalMissions || 0) : 0;
    // Safety guard #1: never overwrite an existing populated cabinet in Firestore with an empty cold-started server DB
    if (existingMissionsCount > 0 && missions.length === 0) {
      throw new Error('Protection anti-écrasement : le serveur vient de redémarrer avec une base vide. Rechargement automatique depuis le Cloud.');
    }
    // Safety guard #2: never overwrite an existing populated Firestore cabinet from a freshly restarted container
    // that only loaded historical_seed.json (X-Sync-Cloud-Hydrated === '0')!
    if (existingWs.exists() && existingMissionsCount > 0 && !providedPayload && !forceFullWrite && exportedCloudHydrated === '0') {
      throw new Error('Protection anti-écrasement : le serveur vient de redémarrer avec une base non synchronisée. Rechargement automatique depuis le Cloud.');
    }

    const existingChunkIds: string[] =
      existingWs.exists() && Array.isArray(existingWs.data()?.chunkIds)
        ? existingWs.data().chunkIds
        : [];
    const existingChunkSet = new Set(existingChunkIds);

    // Incremental delta sync: only write chunks whose content actually changed!
    // (1 pointage = 1 chunk ~100 KB instead of all 26 chunks / 4.3 MB => ~30x fewer Firestore write units!)
    const canUseIncremental = existingWs.exists() && lastSyncedChunkHashes.size > 0 && !forceFullWrite;
    const dirtySpecs = canUseIncremental
      ? chunkSpecs.filter((spec) => !existingChunkSet.has(spec.id) || lastSyncedChunkHashes.get(spec.id) !== spec.hash)
      : chunkSpecs;

    const obsoleteIds = existingChunkIds.filter((oldId) => !chunkIds.includes(oldId));

    // If nothing actually changed on any chunk and workspace exists, mark synced without burning writes
    if (existingWs.exists() && dirtySpecs.length === 0 && obsoleteIds.length === 0 && !forceFullWrite) {
      const currentTs = formatUpdatedAt(existingWs.data()?.updatedAt) || new Date().toISOString();
      lastHydratedCloudUpdatedAt = currentTs;
      consecutiveFailureCount = 0;
      knownCabinetCloudReady = true;
      await fetch('/api/sync/mark-cloud-synced', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cloudUpdatedAt: currentTs,
          expectedMutationCounter: exportedMutationCounter,
        }),
      }).catch(() => {});
      emitCloudSyncActivity('synced', { chunksWrittenLast: 0, lastSyncedAt: currentTs });
      return {
        chunksWritten: 0,
        totalChunks: chunkSpecs.length,
        totalMissions: missions.length,
        totalInvoices: invoices.length,
        totalAccountingEntries: accountingEntries.length,
        totalReportDrafts: reportDrafts.length,
      };
    }

    // First-time workspace creation must create parent doc before subcollection chunks (firestore.rules exists() check)
    if (!existingWs.exists()) {
      const createBatch = writeBatch(db);
      createBatch.set(wsRef, {
        ownerId: uid,
        cabinetName: 'VP EXPERTISE',
        totalMissions: missions.length,
        totalInvoices: invoices.length,
        totalAccountingEntries: accountingEntries.length,
        totalReportDrafts: reportDrafts.length,
        chunkIds,
        schemaVersion: SCHEMA_VERSION,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await createBatch.commit();
    }

    // Write ONLY modified dataset chunks BEFORE bumping workspace updatedAt so listeners never read stale chunks
    const specBatches = chunkArray(dirtySpecs, 8);
    for (const group of specBatches) {
      const batch = writeBatch(db);
      for (const spec of group) {
        const chunkRef = doc(db, 'workspaces', CABINET_WORKSPACE_ID, 'datasets', spec.id);
        batch.set(chunkRef, {
          ownerId: uid,
          workspaceId: CABINET_WORKSPACE_ID,
          entity: spec.entity,
          chunkIndex: spec.chunkIndex,
          itemCount: spec.items.length,
          items: spec.items,
          updatedAt: serverTimestamp(),
        });
      }
      await batch.commit();
    }

    if (obsoleteIds.length > 0) {
      const delBatch = writeBatch(db);
      for (const oldId of obsoleteIds) {
        delBatch.delete(doc(db, 'workspaces', CABINET_WORKSPACE_ID, 'datasets', oldId));
      }
      await delBatch.commit();
    }

    // Bump workspace updatedAt LAST so other devices only hydrate once all modified chunks are committed
    if (existingWs.exists()) {
      const wsBatch = writeBatch(db);
      wsBatch.update(wsRef, {
        cabinetName: 'VP EXPERTISE',
        totalMissions: missions.length,
        totalInvoices: invoices.length,
        totalAccountingEntries: accountingEntries.length,
        totalReportDrafts: reportDrafts.length,
        chunkIds,
        schemaVersion: SCHEMA_VERSION,
        updatedAt: serverTimestamp(),
      });
      await wsBatch.commit();
    }

    // Update local chunk hash cache so subsequent edits stay delta-only
    lastSyncedChunkHashes.clear();
    for (const spec of chunkSpecs) {
      lastSyncedChunkHashes.set(spec.id, spec.hash);
    }

    // Capture exact server timestamp so our real-time onSnapshot listener & sibling tabs recognize this commit
    let committedTs: string | null = null;
    try {
      const committedSnap = await getDoc(wsRef);
      committedTs = formatUpdatedAt(committedSnap.data()?.updatedAt);
    } catch {
      committedTs = null;
    }
    const finalUpdatedAt = committedTs || new Date().toISOString();
    lastHydratedCloudUpdatedAt = finalUpdatedAt;

    // Inform shared Express server that this exact mutation counter is now safely persisted in Firestore
    const markRes = await fetch('/api/sync/mark-cloud-synced', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        cloudUpdatedAt: finalUpdatedAt,
        expectedMutationCounter: exportedMutationCounter,
      }),
    }).catch(() => null);
    if (markRes) observeServerSyncHeaders(markRes.headers);
    knownServerCloudHydrated = true;
    lastServerCheckAt = Date.now();

    // Notify sibling tabs in the same browser so they refresh UI cleanly without calling import-state
    postTabSyncMessage({
      type: 'push-complete',
      updatedAt: finalUpdatedAt,
      chunkHashes: Object.fromEntries(lastSyncedChunkHashes.entries()),
    });

    consecutiveFailureCount = 0;
    knownCabinetCloudReady = true;
    emitCloudSyncActivity('synced', {
      chunksWrittenLast: dirtySpecs.length,
      lastSyncedAt: finalUpdatedAt,
    });
    window.dispatchEvent(new CustomEvent('vp-firestore-sync-changed'));
    return {
      chunksWritten: dirtySpecs.length,
      totalChunks: chunkSpecs.length,
      totalMissions: missions.length,
      totalInvoices: invoices.length,
      totalAccountingEntries: accountingEntries.length,
      totalReportDrafts: reportDrafts.length,
    };
  } catch (err: any) {
    const classified = classifyCloudSyncError(err);
    emitCloudSyncActivity('error', {
      errorMessage: classified.userMessage,
      errorCode: classified.code,
      isQuotaError: classified.isQuotaError,
      pendingChanges: true,
    });
    postTabSyncMessage({ type: 'push-error' });
    if (String(err?.message || '').includes('Protection anti-écrasement')) {
      throw err;
    }
    handleFirestoreError(err, OperationType.WRITE, wsPath);
    throw err;
  } finally {
    isPushingToCloud = false;
    activePushPromise = null;
    if (needsRepushAfterCurrent) {
      needsRepushAfterCurrent = false;
      scheduleAutoSyncToFirestore(400);
    }
  }
}

export async function pushCabinetStateToFirestore(
  providedPayload?: CabinetStatePayload,
  options?: { forceFullWrite?: boolean }
): Promise<PushCabinetResult> {
  // Serialize all pushes (including direct calls from AIAssistantDrawer or Header) so two commits never race
  if (isPushingToCloud && activePushPromise) {
    needsRepushAfterCurrent = true;
    try {
      await activePushPromise;
    } catch {
      // Proceed to attempt our own serialized push below
    }
    if (isPushingToCloud && activePushPromise) {
      return activePushPromise;
    }
    needsRepushAfterCurrent = false;
  }

  const promise = executeSerializedPush(providedPayload, Boolean(options?.forceFullWrite));
  activePushPromise = promise;
  return promise;
}

export async function loadCabinetStateFromFirestore(): Promise<{
  payload: CabinetStatePayload;
  updatedAt: string | null;
} | null> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified || !isAuthorizedCabinetEmail(user.email)) return null;

  const sharedPath = `workspaces/${CABINET_WORKSPACE_ID}`;
  let sharedSnap;
  try {
    sharedSnap = await getDoc(doc(db, 'workspaces', CABINET_WORKSPACE_ID));
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, sharedPath);
  }

  if (sharedSnap.exists()) {
    knownCabinetCloudReady = true;
    const payload = await readChunksFromWorkspace(CABINET_WORKSPACE_ID, 'workspaceId', CABINET_WORKSPACE_ID, true);
    return {
      payload,
      updatedAt: formatUpdatedAt(sharedSnap.data()?.updatedAt),
    };
  }

  // Seamless one-time promotion if data was previously saved under a legacy per-UID workspace
  try {
    const legacySnap = await getDoc(doc(db, 'workspaces', user.uid));
    if (legacySnap.exists()) {
      const legacyPayload = await readChunksFromWorkspace(user.uid, 'ownerId', user.uid, false);
      if (legacyPayload.missions.length > 0) {
        await pushCabinetStateToFirestore(legacyPayload, { forceFullWrite: true });
        return {
          payload: legacyPayload,
          updatedAt: new Date().toISOString(),
        };
      }
    }
  } catch {
    // Ignore if no legacy workspace exists
  }

  return null;
}

export async function hydrateBackendFromFirestore(
  force = false,
  abortIfLocalMutation = false,
  mode: 'cold_start' | 'realtime' | 'manual' = 'manual'
): Promise<{
  hydrated: boolean;
  skippedByServer?: boolean;
  missionsCount: number;
  invoicesCount: number;
}> {
  const startMutationSeq = localMutationSeq;
  const cloud = await loadCabinetStateFromFirestore();
  if (!cloud || cloud.payload.missions.length === 0) {
    return { hydrated: false, missionsCount: 0, invoicesCount: 0 };
  }

  // CRITICAL: If Valentine saved anything locally while chunks were downloading, abort remote overwrite!
  if (abortIfLocalMutation && (hasPendingLocalPush() || localMutationSeq !== startMutationSeq || Date.now() < otherTabBusyUntil)) {
    return {
      hydrated: false,
      missionsCount: cloud.payload.missions.length,
      invoicesCount: cloud.payload.invoices.length,
    };
  }

  if (!force && lastHydratedCloudUpdatedAt && cloud.updatedAt && lastHydratedCloudUpdatedAt === cloud.updatedAt) {
    return {
      hydrated: false,
      missionsCount: cloud.payload.missions.length,
      invoicesCount: cloud.payload.invoices.length,
    };
  }

  const res = await fetch('/api/sync/import-state', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Sync-Mode': mode,
      ...(cloud.updatedAt ? { 'X-Cloud-Updated-At': cloud.updatedAt } : {}),
    },
    body: JSON.stringify(cloud.payload),
  });
  observeServerSyncHeaders(res.headers);
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || "Erreur lors de l'hydratation depuis Firebase Firestore.");
  }
  knownServerCloudHydrated = true;
  lastServerCheckAt = Date.now();

  const result = await res.json().catch(() => ({}));
  if (result?.skipped) {
    if (result.reason === 'already_up_to_date' && cloud.updatedAt) {
      lastHydratedCloudUpdatedAt = cloud.updatedAt;
    }
    if (result.needsCloudPush || result.migrated) {
      try {
        await pushCabinetStateToFirestore();
      } catch (pushErr) {
        console.warn('[Firestore] Synchronisation automatique après correction différée :', pushErr);
      }
    }
    return {
      hydrated: Boolean(result.migrated),
      skippedByServer: true,
      missionsCount: cloud.payload.missions.length,
      invoicesCount: cloud.payload.invoices.length,
    };
  }

  lastHydratedCloudUpdatedAt = cloud.updatedAt || new Date().toISOString();
  if (result?.migrated || result?.needsCloudPush) {
    try {
      await pushCabinetStateToFirestore();
    } catch (pushErr) {
      console.warn('[Firestore] Synchronisation automatique de la correction décembre 2026 échouée :', pushErr);
    }
  } else {
    emitCloudSyncActivity('synced', { lastSyncedAt: lastHydratedCloudUpdatedAt });
  }
  window.dispatchEvent(new CustomEvent('vp-firestore-sync-changed'));
  return {
    hydrated: true,
    missionsCount: cloud.payload.missions.length,
    invoicesCount: cloud.payload.invoices.length,
  };
}

export function hasPendingLocalPush(): boolean {
  return autoSyncTimer !== null || isPushingToCloud || needsRepushAfterCurrent;
}

async function runAutoSyncPush(): Promise<void> {
  if (isPushingToCloud) {
    needsRepushAfterCurrent = true;
    return;
  }
  try {
    if (!knownCabinetCloudReady) {
      const status = await getFirestoreCabinetStatus();
      if (!status.authorized || !status.hasCloudData) {
        emitCloudSyncActivity('idle');
        return;
      }
    }
    await pushCabinetStateToFirestore();
  } catch (err: any) {
    console.error('[Firestore AutoSync] Échec de synchronisation Cloud :', err);
    if (String(err?.message || '').includes('Protection anti-écrasement')) {
      try {
        const recovered = await hydrateBackendFromFirestore(true, false, 'cold_start');
        emitCloudSyncActivity('synced');
        if (recovered.hydrated && typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('vp-cloud-rehydrated'));
        }
        return;
      } catch (recoverErr: any) {
        const classifiedRecover = classifyCloudSyncError(recoverErr);
        emitCloudSyncActivity('error', {
          errorMessage: classifiedRecover.userMessage,
          errorCode: classifiedRecover.code,
          isQuotaError: classifiedRecover.isQuotaError,
          pendingChanges: true,
        });
        return;
      }
    }

    const classified = classifyCloudSyncError(err);
    consecutiveFailureCount += 1;
    emitCloudSyncActivity('error', {
      errorMessage: classified.userMessage,
      errorCode: classified.code,
      isQuotaError: classified.isQuotaError,
      pendingChanges: true,
      retryAttempt: consecutiveFailureCount,
    });

    // Automatic exponential retry ONLY for transient network errors (never hammer Firebase on quota exhaustion)
    if (!classified.isQuotaError && classified.code !== 'permission-denied' && consecutiveFailureCount <= 3) {
      const backoffMs = consecutiveFailureCount === 1 ? 5000 : consecutiveFailureCount === 2 ? 15000 : 30000;
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = setTimeout(() => {
        retryTimer = null;
        void runAutoSyncPush();
      }, backoffMs);
    }
  }
}

export function scheduleAutoSyncToFirestore(delayMs = 900): void {
  const user = auth.currentUser;
  if (!user || !user.emailVerified || !isAuthorizedCabinetEmail(user.email)) return;
  localMutationSeq += 1;
  postTabSyncMessage({ type: 'local-mutation' });
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
  if (isPushingToCloud) {
    needsRepushAfterCurrent = true;
    emitCloudSyncActivity('syncing', { pendingChanges: true });
    return;
  }
  if (autoSyncTimer) clearTimeout(autoSyncTimer);
  emitCloudSyncActivity('syncing', { pendingChanges: true });
  autoSyncTimer = setTimeout(async () => {
    autoSyncTimer = null;
    await runAutoSyncPush();
  }, delayMs);
}

export async function flushPendingSyncToFirestore(): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified || !isAuthorizedCabinetEmail(user.email)) return;
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
  if (autoSyncTimer) {
    clearTimeout(autoSyncTimer);
    autoSyncTimer = null;
  }
  localMutationSeq += 1;
  if (isPushingToCloud && activePushPromise) {
    needsRepushAfterCurrent = true;
    try {
      await activePushPromise;
    } catch {
      // Will re-attempt below
    }
    if (autoSyncTimer) {
      clearTimeout(autoSyncTimer);
      autoSyncTimer = null;
    }
    needsRepushAfterCurrent = false;
  }
  await runAutoSyncPush();
}

export async function retryCloudSyncNow(): Promise<boolean> {
  consecutiveFailureCount = 0;
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
  if (autoSyncTimer) {
    clearTimeout(autoSyncTimer);
    autoSyncTimer = null;
  }
  try {
    await pushCabinetStateToFirestore();
    return true;
  } catch {
    return false;
  }
}

/**
 * Subscribe in real time to the shared VP Expertise workspace document AND sibling browser tabs.
 * - Sibling tabs on the same browser coordinate via BroadcastChannel / storage events and refresh UI
 *   directly from the shared server without ever running destructive import-state overwrites.
 * - Other devices (e.g. Valentine's iPhone while her Mac is open) hydrate safely in 'realtime' mode,
 *   which refuses to overwrite any un-pushed local edits on the server.
 */
export function subscribeToCabinetWorkspace(onRemoteHydrated: () => void): () => void {
  const user = auth.currentUser;
  if (!user || !user.emailVerified || !isAuthorizedCabinetEmail(user.email)) {
    return () => {};
  }

  const wsPath = `workspaces/${CABINET_WORKSPACE_ID}`;
  const wsRef = doc(db, 'workspaces', CABINET_WORKSPACE_ID);
  let hydratingFromSnapshot = false;

  const handleSiblingMessage = (msg: TabSyncMessage | null) => {
    if (!msg || msg.tabId === TAB_ID) return;
    if (msg.type === 'local-mutation' || msg.type === 'push-start') {
      otherTabBusyUntil = Math.max(otherTabBusyUntil, Date.now() + 15000);
      return;
    }
    if (msg.type === 'push-complete') {
      otherTabBusyUntil = 0;
      if (msg.updatedAt) {
        lastHydratedCloudUpdatedAt = msg.updatedAt;
      }
      if (msg.chunkHashes && typeof msg.chunkHashes === 'object') {
        lastSyncedChunkHashes.clear();
        for (const [k, v] of Object.entries(msg.chunkHashes)) {
          lastSyncedChunkHashes.set(k, String(v));
        }
      }
      emitCloudSyncActivity('synced', { lastSyncedAt: msg.updatedAt || new Date().toISOString() });
      // Refresh this tab's React state from the shared server WITHOUT calling import-state!
      onRemoteHydrated();
    }
  };

  const bc = getBroadcastChannel();
  const onBcMessage = (ev: MessageEvent) => {
    handleSiblingMessage(ev.data as TabSyncMessage);
  };
  if (bc) {
    bc.addEventListener('message', onBcMessage);
  }

  const onStorageEvent = (ev: StorageEvent) => {
    if (ev.key !== SYNC_STORAGE_EVENT_KEY || !ev.newValue) return;
    try {
      handleSiblingMessage(JSON.parse(ev.newValue) as TabSyncMessage);
    } catch {
      // Ignore malformed storage payload
    }
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('storage', onStorageEvent);
  }

  const handleVisibilityFlush = () => {
    if (document.visibilityState === 'hidden' && autoSyncTimer) {
      void flushPendingSyncToFirestore();
    }
  };
  const handlePageHideFlush = () => {
    if (autoSyncTimer) {
      void flushPendingSyncToFirestore();
    }
  };
  const handleBeforeUnload = (e: BeforeUnloadEvent) => {
    if (hasPendingLocalPush() || lastCloudSyncStatus.state === 'error') {
      e.preventDefault();
      e.returnValue = '';
    }
  };
  const handleOnline = () => {
    if (lastCloudSyncStatus.state === 'error' && lastCloudSyncStatus.pendingChanges && !lastCloudSyncStatus.isQuotaError) {
      void retryCloudSyncNow();
    }
  };

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', handleVisibilityFlush);
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', handlePageHideFlush);
    window.addEventListener('beforeunload', handleBeforeUnload);
    window.addEventListener('online', handleOnline);
  }

  const unsubSnapshot = onSnapshot(
    wsRef,
    async (snap) => {
      // CRITICAL: Never overwrite local SQLite while this tab or a sibling tab is pushing/mutating
      if (!snap.exists() || hasPendingLocalPush() || hydratingFromSnapshot || Date.now() < otherTabBusyUntil) return;
      if (snap.metadata.hasPendingWrites) return;

      const remoteUpdatedAt = formatUpdatedAt(snap.data()?.updatedAt);
      knownCabinetCloudReady = true;

      if (!remoteUpdatedAt || remoteUpdatedAt === lastHydratedCloudUpdatedAt) {
        if (lastCloudSyncStatus.state !== 'error') {
          emitCloudSyncActivity('synced', { lastSyncedAt: remoteUpdatedAt || undefined });
        }
        return;
      }

      hydratingFromSnapshot = true;
      emitCloudSyncActivity('syncing');
      try {
        if (hasPendingLocalPush() || Date.now() < otherTabBusyUntil) return;
        const res = await hydrateBackendFromFirestore(true, true, 'realtime');
        if (res.hydrated) {
          onRemoteHydrated();
        } else if (res.skippedByServer) {
          // Server already has newer or equal data (e.g. from another tab on this server) -> refresh UI cleanly!
          onRemoteHydrated();
        }
        emitCloudSyncActivity('synced', { lastSyncedAt: remoteUpdatedAt });
      } catch (err) {
        console.warn('[Firestore Realtime] Hydratation temps réel ignorée :', err);
        const classified = classifyCloudSyncError(err);
        emitCloudSyncActivity('error', {
          errorMessage: classified.userMessage,
          errorCode: classified.code,
          isQuotaError: classified.isQuotaError,
          pendingChanges: false,
        });
      } finally {
        hydratingFromSnapshot = false;
      }
    },
    (error) => {
      if (!auth.currentUser) {
        emitCloudSyncActivity('idle');
        return;
      }
      const classified = classifyCloudSyncError(error);
      emitCloudSyncActivity('error', {
        errorMessage: classified.userMessage,
        errorCode: classified.code,
        isQuotaError: classified.isQuotaError,
        pendingChanges: lastCloudSyncStatus.pendingChanges,
      });
      if (
        classified.code === 'unavailable' ||
        classified.code === 'cancelled' ||
        classified.code === 'deadline-exceeded' ||
        classified.code === 'aborted'
      ) {
        console.warn(`[Firestore Realtime] Connexion momentanément interrompue (${classified.code}) sur ${wsPath}`);
        return;
      }
      console.warn('[Firestore Realtime] Erreur listener :', classified.code, error);
      try {
        handleFirestoreError(error, OperationType.GET, wsPath);
      } catch {
        // Structured FirestoreErrorInfo already logged by handleFirestoreError without crashing the UI
      }
    }
  );

  return () => {
    unsubSnapshot();
    if (bc) {
      bc.removeEventListener('message', onBcMessage);
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', handleVisibilityFlush);
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('storage', onStorageEvent);
      window.removeEventListener('pagehide', handlePageHideFlush);
      window.removeEventListener('beforeunload', handleBeforeUnload);
      window.removeEventListener('online', handleOnline);
    }
  };
}
