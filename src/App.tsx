import React, { useState, useEffect, useRef } from 'react';
import { Calendar, FolderKanban, Clock, Receipt, Calculator, Plus, Sparkles, Check, Pencil, Undo2, X, AlertTriangle, RefreshCw, ExternalLink } from 'lucide-react';
import { Header } from './components/Header.js';
import { RecentMissionsBar } from './components/RecentMissionsBar.js';
import { QuickCommandPalette } from './components/QuickCommandPalette.js';
import { TodayView } from './views/TodayView.js';
import { MissionsView } from './views/MissionsView.js';
import { MissionDetailView } from './views/MissionDetailView.js';
import { PointagesView } from './views/PointagesView.js';
import { BillingView } from './views/BillingView.js';
import { ComptaView } from './views/ComptaView.js';
import { KnowledgeLibraryView } from './views/KnowledgeLibraryView.js';
import { QuickAddModal } from './components/QuickAddModal.js';
import { CreateMissionModal } from './components/CreateMissionModal.js';
import { AIAssistantDrawer } from './components/AIAssistantDrawer.js';
import { CaptureExpressModal } from './components/CaptureExpressModal.js';
import { CabinetAuthGate } from './components/CabinetAuthGate.js';
import { Mission, Activity, Expense, ActivityCategory, ACTIVITY_CATEGORY_LABELS, DashboardSummary, DossierVoletKey } from '@shared/types.js';
import { api } from './api.js';
import { onAuthStateChanged, User } from 'firebase/auth';
import { auth } from './firebase.js';
import {
  hydrateBackendFromFirestore,
  scheduleAutoSyncToFirestore,
  flushPendingSyncToFirestore,
  checkAndRecoverColdStartOnWake,
  isAuthorizedCabinetEmail,
  subscribeToCabinetWorkspace,
  retryCloudSyncNow,
  getCloudSyncStatusDetail,
  CloudSyncStatusDetail,
  FIREBASE_BLAZE_UPGRADE_URL,
} from './utils/firestoreSync.js';

const RECENT_MISSIONS_KEY = 'vp_recent_mission_ids';
const PINNED_MISSIONS_KEY = 'vp_pinned_mission_ids';

function loadStoredIdList(key: string): string[] {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function getTodayLocalIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function App() {
  const [activeTab, setActiveTab] = useState<'today' | 'missions' | 'pointages' | 'billing' | 'compta' | 'knowledge'>('today');
  const [selectedMissionId, setSelectedMissionId] = useState<string | null>(null);
  const [selectedMissionVolet, setSelectedMissionVolet] = useState<DossierVoletKey | undefined>(undefined);
  const [sourceTab, setSourceTab] = useState<'today' | 'missions' | 'pointages' | 'billing'>('missions');
  const [billingPreselectedCode, setBillingPreselectedCode] = useState<string | undefined>(undefined);

  const [missions, setMissions] = useState<Mission[]>([]);
  const [missionsCache, setMissionsCache] = useState<Record<string, any>>({});
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [dataRevision, setDataRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [authReady, setAuthReady] = useState(false);
  const [authUser, setAuthUser] = useState<User | null>(null);
  const [hydratingCloud, setHydratingCloud] = useState(false);
  const [cloudSyncStatus, setCloudSyncStatus] = useState<CloudSyncStatusDetail>(() => getCloudSyncStatusDetail());
  const [retryingCloudSync, setRetryingCloudSync] = useState(false);

  // Sync browser URL & history without full page reload
  const updateURL = (tab: string, missionId?: string | null, replace = false, volet?: DossierVoletKey) => {
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('tab', tab);
      if (missionId && tab === 'missions') {
        url.searchParams.set('mission', missionId);
        if (volet) {
          url.searchParams.set('volet', volet);
        } else {
          url.searchParams.delete('volet');
        }
      } else {
        url.searchParams.delete('mission');
        url.searchParams.delete('volet');
      }
      if (replace) {
        window.history.replaceState({ tab, missionId, volet }, '', url.toString());
      } else {
        window.history.pushState({ tab, missionId, volet }, '', url.toString());
      }
    } catch (_) {}
  };

  // Deep linking via URL query parameters & browser Back button support
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const tab = params.get('tab') as 'today' | 'missions' | 'pointages' | 'billing' | 'compta' | 'knowledge' | null;
    const missionId = params.get('mission');
    const volet = params.get('volet') as DossierVoletKey | null;
    const assistant = params.get('assistant');
    const capture = params.get('capture');
    if (tab && ['today', 'missions', 'pointages', 'billing', 'compta', 'knowledge'].includes(tab)) {
      setActiveTab(tab);
    }
    if (missionId) {
      setSelectedMissionId(missionId);
      if (volet) setSelectedMissionVolet(volet);
      setActiveTab('missions');
    }
    if (assistant === 'open' || assistant === 'true' || assistant === '1') {
      setIsAssistantOpen(true);
    }
    if (capture === '1' || capture === 'true') {
      setIsCaptureExpressOpen(true);
    }

    const handlePopState = (e: PopStateEvent) => {
      const p = new URLSearchParams(window.location.search);
      const curTab = (p.get('tab') as any) || e.state?.tab || 'today';
      const curMission = p.get('mission') || e.state?.missionId || null;
      const curVolet = (p.get('volet') as DossierVoletKey) || e.state?.volet || undefined;
      setActiveTab(curTab);
      setSelectedMissionId(curMission);
      setSelectedMissionVolet(curVolet);
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  // Modals & Drawers
  const [isQuickAddOpen, setIsQuickAddOpen] = useState(false);
  const [quickAddDefaultMissionId, setQuickAddDefaultMissionId] = useState<string | undefined>(undefined);
  const [quickAddDefaultTab, setQuickAddDefaultTab] = useState<'activity' | 'expense' | 'photo' | undefined>(undefined);
  const [editingActivity, setEditingActivity] = useState<Activity | null>(null);
  const [editingExpense, setEditingExpense] = useState<Expense | null>(null);
  const [isCreateMissionOpen, setIsCreateMissionOpen] = useState(false);
  const [createMissionInitialData, setCreateMissionInitialData] = useState<any>(null);
  const [isAssistantOpen, setIsAssistantOpen] = useState(false);
  const [isCaptureExpressOpen, setIsCaptureExpressOpen] = useState(false);

  // Couche vitesse : Dossiers récents & épinglés + Palette universelle + Pointage flash (+30m / +1h)
  const [recentMissionIds, setRecentMissionIds] = useState<string[]>(() => loadStoredIdList(RECENT_MISSIONS_KEY));
  const [pinnedMissionIds, setPinnedMissionIds] = useState<string[]>(() => loadStoredIdList(PINNED_MISSIONS_KEY));
  const [isPaletteOpen, setIsPaletteOpen] = useState(false);
  const [pointagesInitialMode, setPointagesInitialMode] = useState<'by_mission' | 'chronological' | 'weekly' | 'monthly_annual' | 'expenses' | undefined>(undefined);
  const [pointagesWeeklyTrigger, setPointagesWeeklyTrigger] = useState(0);
  const [flashingKey, setFlashingKey] = useState<string | null>(null);
  const [flashToast, setFlashToast] = useState<{
    activity?: Activity;
    missionCode: string;
    categoryShort: string;
    totalHT: number;
    undone?: boolean;
    undoing?: boolean;
    errorMessage?: string;
  } | null>(null);
  const flashToastTimerRef = useRef<number | null>(null);

  const scheduleToastDismiss = (ms = 7000) => {
    if (flashToastTimerRef.current) {
      window.clearTimeout(flashToastTimerRef.current);
    }
    flashToastTimerRef.current = window.setTimeout(() => {
      setFlashToast(null);
      flashToastTimerRef.current = null;
    }, ms);
  };

  const pauseToastDismiss = () => {
    if (flashToastTimerRef.current) {
      window.clearTimeout(flashToastTimerRef.current);
      flashToastTimerRef.current = null;
    }
  };

  const recordRecentMission = (missionIdOrCode?: string | null) => {
    if (!missionIdOrCode) return;
    const target = missionIdOrCode.trim().toLowerCase();
    const found = missions.find(
      (m) => m.id.toLowerCase() === target || m.code.toLowerCase() === target
    );
    const resolvedId = found ? found.id : missionIdOrCode;
    setRecentMissionIds((prev) => {
      const next = [resolvedId, ...prev.filter((id) => id !== resolvedId)].slice(0, 12);
      try {
        localStorage.setItem(RECENT_MISSIONS_KEY, JSON.stringify(next));
      } catch {}
      return next;
    });
  };

  const handleTogglePinMission = (missionId: string) => {
    setPinnedMissionIds((prev) => {
      const exists = prev.includes(missionId);
      const next = exists ? prev.filter((id) => id !== missionId) : [missionId, ...prev].slice(0, 6);
      try {
        localStorage.setItem(PINNED_MISSIONS_KEY, JSON.stringify(next));
      } catch {}
      return next;
    });
  };

  // Bonus discret Cmd+K / Ctrl+K pour ouvrir la palette rapide (jamais obligatoire — bouton visible dans l'en-tête)
  useEffect(() => {
    const onGlobalKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setIsPaletteOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onGlobalKeyDown);
    return () => {
      window.removeEventListener('keydown', onGlobalKeyDown);
      if (flashToastTimerRef.current) {
        window.clearTimeout(flashToastTimerRef.current);
      }
    };
  }, []);

  const refreshData = async (triggerCloudSync = false, clearCache = false) => {
    try {
      const [missionsData, dashboardData] = await Promise.all([
        api.getMissions(),
        api.getDashboard(),
      ]);
      setMissions(missionsData);
      setSummary(dashboardData);
      setDataRevision((r) => r + 1);
      if (clearCache) {
        setMissionsCache({});
      }
      if (triggerCloudSync) {
        scheduleAutoSyncToFirestore();
      }
    } catch (err) {
      console.error("Erreur de chargement des données :", err);
    } finally {
      setLoading(false);
    }
  };

  const realtimeUnsubRef = useRef<(() => void) | null>(null);

  const activateCabinetSession = async () => {
    setHydratingCloud(true);
    let hydratedOk = false;
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        await hydrateBackendFromFirestore(true, false, 'cold_start');
        hydratedOk = true;
        break;
      } catch (err) {
        console.warn(`[Firestore] Hydratation initiale échouée (tentative ${attempt}/2) :`, err);
        if (attempt < 2) {
          await new Promise((r) => setTimeout(r, 1200));
        }
      }
    }
    if (!hydratedOk) {
      console.error('[Firestore] Impossible d’hydrater le serveur au démarrage.');
    }
    await refreshData(false, true);
    setHydratingCloud(false);

    if (realtimeUnsubRef.current) {
      realtimeUnsubRef.current();
    }
    realtimeUnsubRef.current = subscribeToCabinetWorkspace(() => {
      refreshData(false, true);
    });
  };

  useEffect(() => {
    const handleCloudSyncActivity = (ev: Event) => {
      const detail = (ev as CustomEvent<CloudSyncStatusDetail>).detail;
      if (detail?.state) {
        setCloudSyncStatus(detail);
      }
    };
    window.addEventListener('vp-cloud-sync-activity', handleCloudSyncActivity);

    const unsubAuth = onAuthStateChanged(auth, async (u) => {
      if (realtimeUnsubRef.current) {
        realtimeUnsubRef.current();
        realtimeUnsubRef.current = null;
      }
      setAuthUser(u);
      setAuthReady(true);

      if (u && u.emailVerified && isAuthorizedCabinetEmail(u.email)) {
        await activateCabinetSession();
      } else {
        setHydratingCloud(false);
        setLoading(false);
      }
    });

    // Silently recover if Cloud Run restarted overnight while the browser tab stayed open
    const handleVisibilityChange = async () => {
      if (document.visibilityState !== 'visible') return;
      const u = auth.currentUser;
      if (!u || !u.emailVerified || !isAuthorizedCabinetEmail(u.email)) return;
      try {
        const recovered = await checkAndRecoverColdStartOnWake();
        if (recovered) {
          await refreshData(false, true);
        }
      } catch {
        // Ignore transient network checks on tab wake
      }
    };

    const handleCloudRehydrated = () => {
      refreshData(false, true);
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('vp-cloud-rehydrated', handleCloudRehydrated);

    return () => {
      unsubAuth();
      window.removeEventListener('vp-cloud-sync-activity', handleCloudSyncActivity);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('vp-cloud-rehydrated', handleCloudRehydrated);
      if (realtimeUnsubRef.current) {
        realtimeUnsubRef.current();
        realtimeUnsubRef.current = null;
      }
    };
  }, []);

  // Prefetch top 8 active mission details silently in the background without bursting 385+ requests
  useEffect(() => {
    if (missions.length > 0) {
      const timer = setTimeout(() => {
        missions
          .filter((m) => m.status !== 'cloture')
          .slice(0, 8)
          .forEach((m) => {
            if (!missionsCache[m.id]) {
              api.getMission(m.id).then((full) => {
                setMissionsCache(prev => ({
                  ...prev,
                  [full.id]: full,
                  [full.code.toLowerCase()]: full,
                }));
              }).catch(() => {});
            }
          });
      }, 300);
      return () => clearTimeout(timer);
    }
  }, [missions]);

  const handleOpenQuickAdd = (missionId?: string, defaultTab?: 'activity' | 'expense' | 'photo') => {
    setEditingActivity(null);
    setEditingExpense(null);
    setQuickAddDefaultMissionId(missionId);
    setQuickAddDefaultTab(defaultTab);
    setIsQuickAddOpen(true);
  };

  const handleOpenEditActivity = (act: Activity) => {
    setEditingExpense(null);
    setEditingActivity(act);
    setQuickAddDefaultMissionId(act.mission_id);
    setQuickAddDefaultTab('activity');
    setIsQuickAddOpen(true);
  };

  const handleOpenEditExpense = (exp: Expense) => {
    setEditingActivity(null);
    setEditingExpense(exp);
    setQuickAddDefaultMissionId(exp.mission_id);
    setQuickAddDefaultTab('expense');
    setIsQuickAddOpen(true);
  };

  const handleNavigateToMission = (codeOrId: string, origin?: 'today' | 'missions' | 'pointages' | 'billing', initialVolet?: DossierVoletKey) => {
    const target = (codeOrId || '').trim().toLowerCase();
    const found = missions.find(m => 
      m.code.toLowerCase() === target || 
      m.id.toLowerCase() === target ||
      (m.case_reference && m.case_reference.toLowerCase() === target)
    );
    const mId = found ? found.id : codeOrId;
    recordRecentMission(mId);
    setSelectedMissionId(mId);
    setSelectedMissionVolet(initialVolet);
    setSourceTab(origin || (activeTab === 'missions' ? 'missions' : activeTab as any));
    setActiveTab('missions');
    updateURL('missions', found ? found.code : mId, false, initialVolet);
  };

  const handleOpenWeeklySheet = () => {
    setPointagesInitialMode('weekly');
    setPointagesWeeklyTrigger((n) => n + 1);
    setActiveTab('pointages');
    setSelectedMissionId(null);
    setSelectedMissionVolet(undefined);
    updateURL('pointages', null);
  };

  const handleFlashLogHours = async (
    mission: Mission,
    hours: number,
    options?: { category?: ActivityCategory; date?: string; notes?: string }
  ) => {
    const lockKey = `${mission.id}:${hours}`;
    if (flashingKey === lockKey) return;
    setFlashingKey(lockKey);
    try {
      const category: ActivityCategory = options?.category || 'etude_documents';
      const dateIso = options?.date || getTodayLocalIso();
      const rate =
        category === 'deplacement'
          ? mission.custom_travel_rate || 135
          : mission.custom_hourly_rate || 190;
      const label =
        ACTIVITY_CATEGORY_LABELS[category] ||
        'Étude de documents, gestion du dossier';

      const res = await api.addActivity({
        mission_id: mission.id,
        date: dateIso,
        category,
        label,
        hours,
        hourly_rate: rate,
        notes: options?.notes?.trim() || undefined,
        billable: true,
      });

      const createdActivity: Activity = {
        id: res.id,
        mission_id: mission.id,
        mission_code: mission.code,
        date: dateIso,
        category,
        label,
        hours,
        hourly_rate: rate,
        total_ht: res.total_ht,
        billable: true,
        status: 'a_facturer',
        notes: options?.notes?.trim() || undefined,
        created_at: new Date().toISOString(),
      };

      const shortCatLabels: Record<string, string> = {
        etude_documents: 'Étude / Gestion',
        expertise: 'Expertise',
        redaction: 'Rédaction',
        visio: 'Visio / Tél.',
        deplacement: 'Trajet',
        reunion_assureurs: 'Réunion assureurs',
        reunion_assure: 'Réunion assuré',
      };

      recordRecentMission(mission.id);
      window.dispatchEvent(new CustomEvent('vp-mission-data-updated'));
      void flushPendingSyncToFirestore();
      await refreshData(false, true);

      setFlashToast({
        activity: createdActivity,
        missionCode: mission.code,
        categoryShort: shortCatLabels[category] || 'Étude / Gestion',
        totalHT: res.total_ht,
      });
      scheduleToastDismiss(7000);
    } catch (err: any) {
      console.error('Erreur pointage flash :', err);
      setFlashToast({
        missionCode: mission.code,
        categoryShort: '',
        totalHT: 0,
        errorMessage: err?.message || "Impossible d'enregistrer ce pointage. Réessayez.",
      });
      scheduleToastDismiss(5000);
    } finally {
      setFlashingKey(null);
    }
  };

  const handleUndoFlashToast = async () => {
    if (!flashToast || !flashToast.activity || flashToast.undoing || flashToast.undone) return;
    pauseToastDismiss();
    setFlashToast((prev) => (prev ? { ...prev, undoing: true } : null));
    try {
      await api.deleteActivity(flashToast.activity.id);
      window.dispatchEvent(new CustomEvent('vp-mission-data-updated'));
      await refreshData(false, true);
      setFlashToast((prev) => (prev ? { ...prev, undoing: false, undone: true } : null));
      scheduleToastDismiss(2500);
    } catch (err) {
      console.error('Erreur annulation pointage flash :', err);
      setFlashToast(null);
    }
  };

  const handleNavigateToBilling = (missionCode?: string) => {
    setBillingPreselectedCode(missionCode);
    setActiveTab('billing');
    setSelectedMissionId(null);
    setSelectedMissionVolet(undefined);
    updateURL('billing', null);
  };

  const handleTabChange = (tab: 'today' | 'missions' | 'pointages' | 'billing' | 'compta' | 'knowledge') => {
    if (tab !== 'pointages') {
      setPointagesInitialMode(undefined);
    }
    setActiveTab(tab);
    if (tab !== 'missions') {
      setSelectedMissionId(null);
      setSelectedMissionVolet(undefined);
      updateURL(tab, null);
    } else {
      updateURL('missions', selectedMissionId, false, selectedMissionVolet);
    }
  };

  const handleBackFromMission = () => {
    setSelectedMissionVolet(undefined);
    if (sourceTab === 'today') {
      setActiveTab('today');
      setSelectedMissionId(null);
      updateURL('today', null);
    } else if (sourceTab === 'pointages') {
      setActiveTab('pointages');
      setSelectedMissionId(null);
      updateURL('pointages', null);
    } else if (sourceTab === 'billing') {
      setActiveTab('billing');
      setSelectedMissionId(null);
      updateURL('billing', null);
    } else {
      setSelectedMissionId(null);
      setActiveTab('missions');
      updateURL('missions', null);
    }
  };

  const isFullyAuthenticated = Boolean(
    authUser && authUser.emailVerified && isAuthorizedCabinetEmail(authUser.email)
  );

  if (!authReady || hydratingCloud || !isFullyAuthenticated) {
    return (
      <CabinetAuthGate
        authReady={authReady}
        hydrating={hydratingCloud}
        user={authUser}
        onUserVerified={(verifiedUser) => {
          setAuthUser({ ...verifiedUser } as User);
          activateCabinetSession();
        }}
      />
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col font-sans">
      <Header
        activeTab={activeTab}
        setActiveTab={handleTabChange}
        onOpenQuickAdd={(tab) => handleOpenQuickAdd(activeTab === 'missions' && selectedMissionId ? selectedMissionId : undefined, tab)}
        onOpenCaptureExpress={() => setIsCaptureExpressOpen(true)}
        inboxFieldNotesCount={summary?.inbox_field_notes_count || 0}
        onOpenAssistant={() => setIsAssistantOpen(true)}
        onOpenPalette={() => setIsPaletteOpen(true)}
        onCloudDataChanged={() => refreshData(false, true)}
        urgentCount={summary?.urgent_actions?.length || 0}
        unbilledTotal={summary?.total_unbilled_ht || 0}
      />

      {/* Bandeau d'alerte persistant en cas d'échec de sauvegarde Cloud Firebase (zéro erreur silencieuse) */}
      {cloudSyncStatus.state === 'error' && (
        <div
          role="alert"
          className="bg-rose-600 text-white border-b border-rose-700 px-3 sm:px-6 py-2.5 shadow-sm"
        >
          <div className="max-w-7xl mx-auto flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs">
            <div className="flex items-start gap-2.5 min-w-0">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-200" />
              <div className="min-w-0 leading-snug">
                <span className="font-extrabold">
                  Sauvegarde Cloud Firebase en échec
                  {cloudSyncStatus.isQuotaError ? ' (Quota gratuit atteint)' : ''} :
                </span>{' '}
                <span className="text-rose-50">
                  {cloudSyncStatus.errorMessage ||
                    'Vos dernières saisies ne sont pas encore sécurisées dans le Cloud. Ne fermez pas cet onglet avant de réessayer.'}
                </span>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {cloudSyncStatus.isQuotaError && (
                <a
                  href={FIREBASE_BLAZE_UPGRADE_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-300 hover:bg-amber-200 text-slate-950 font-extrabold transition-colors whitespace-nowrap"
                >
                  <span>Passer en Pay-as-you-go (Blaze)</span>
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              )}
              <button
                type="button"
                disabled={retryingCloudSync}
                onClick={async () => {
                  setRetryingCloudSync(true);
                  try {
                    await retryCloudSyncNow();
                  } finally {
                    setRetryingCloudSync(false);
                  }
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white text-rose-700 hover:bg-rose-50 font-bold transition-colors cursor-pointer disabled:opacity-60 whitespace-nowrap"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${retryingCloudSync ? 'animate-spin' : ''}`} />
                <span>{retryingCloudSync ? 'Sauvegarde…' : 'Réessayer maintenant'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Barre visuelle « Mes dossiers récents & épinglés » (1 clic souris) */}
      <RecentMissionsBar
        missions={missions}
        recentMissionIds={recentMissionIds}
        pinnedMissionIds={pinnedMissionIds}
        activeMissionId={selectedMissionId}
        activeTab={activeTab}
        onSelectMission={(m) => handleNavigateToMission(m.id)}
        onTogglePin={handleTogglePinMission}
        onOpenWeeklySheet={handleOpenWeeklySheet}
        onOpenPalette={() => setIsPaletteOpen(true)}
      />

      <main className="flex-1 p-3 sm:p-6 lg:p-8 max-w-7xl w-full mx-auto pb-28 md:pb-20">
        {activeTab === 'today' && (
          <TodayView
            missions={missions}
            summary={summary}
            loading={loading}
            onNavigateToMission={(code, volet) => handleNavigateToMission(code, 'today', volet)}
            onNavigateToBilling={handleNavigateToBilling}
            onOpenQuickAdd={(tab) => handleOpenQuickAdd(undefined, tab)}
            onNavigateToMissions={() => handleTabChange('missions')}
            onNavigateToPointages={() => handleTabChange('pointages')}
            onNavigateToCompta={() => handleTabChange('compta')}
            onOpenCreateMission={() => setIsCreateMissionOpen(true)}
            onOpenCaptureExpress={() => setIsCaptureExpressOpen(true)}
            onRefreshData={() => refreshData(true)}
            onFlashLogHours={handleFlashLogHours}
            flashingKey={flashingKey}
          />
        )}

        {activeTab === 'missions' && (
          selectedMissionId ? (
            <MissionDetailView
              key={selectedMissionId}
              missionId={selectedMissionId}
              missions={missions}
              onSwitchMission={(newIdOrCode, volet) => {
                const target = missions.find(
                  m => m.id === newIdOrCode || m.code.toLowerCase() === newIdOrCode.toLowerCase()
                );
                const finalId = target ? target.id : newIdOrCode;
                const finalCode = target ? target.code : newIdOrCode;
                recordRecentMission(finalId);
                if (volet) setSelectedMissionVolet(volet);
                setSelectedMissionId(finalId);
                updateURL('missions', finalCode, undefined, volet || selectedMissionVolet);
              }}
              sourceTab={sourceTab}
              initialVolet={selectedMissionVolet}
              initialMission={
                missionsCache[selectedMissionId] ||
                missions.find(m => m.id === selectedMissionId || m.code.toLowerCase() === selectedMissionId.toLowerCase())
              }
              onCacheMission={(fullData) => {
                setMissionsCache(prev => {
                  const next: Record<string, any> = {};
                  for (const [k, v] of Object.entries(prev)) {
                    if (v?.id !== fullData.id) next[k] = v;
                  }
                  next[fullData.id] = fullData;
                  if (fullData.code) {
                    next[fullData.code.toLowerCase()] = fullData;
                  }
                  return next;
                });
                if (activeTab === 'missions' && fullData.code) {
                  updateURL('missions', fullData.code, true, selectedMissionVolet);
                }
              }}
              onBack={handleBackFromMission}
              onOpenQuickAdd={(mId, tab) => handleOpenQuickAdd(mId, tab)}
              onEditActivity={handleOpenEditActivity}
              onEditExpense={handleOpenEditExpense}
              onPrepareBilling={(mId) => {
                const m = missions.find(x => x.id === mId) || missionsCache[mId];
                handleNavigateToBilling(m?.code);
              }}
              onDataChanged={() => refreshData(true, true)}
              onFlashLogHours={handleFlashLogHours}
              flashingKey={flashingKey}
            />
          ) : (
            <MissionsView
              missions={missions}
              onSelectMission={(m) => {
                recordRecentMission(m.id);
                setSelectedMissionId(m.id);
                setSelectedMissionVolet(undefined);
                setSourceTab('missions');
                updateURL('missions', m.code);
              }}
              onOpenCreateMission={() => setIsCreateMissionOpen(true)}
              onFlashLogHours={handleFlashLogHours}
              flashingKey={flashingKey}
            />
          )
        )}

        {activeTab === 'pointages' && (
          <PointagesView
            missions={missions}
            refreshTrigger={dataRevision}
            initialViewMode={pointagesInitialMode}
            weeklyTrigger={pointagesWeeklyTrigger}
            recentMissionIds={[...pinnedMissionIds, ...recentMissionIds]}
            onNavigateToMission={(code) => handleNavigateToMission(code, 'pointages')}
            onNavigateToBilling={handleNavigateToBilling}
            onOpenQuickAdd={(mId, tab) => handleOpenQuickAdd(mId, tab || 'activity')}
            onEditActivity={handleOpenEditActivity}
            onEditExpense={handleOpenEditExpense}
            onOpenAssistant={() => setIsAssistantOpen(true)}
            onDataChanged={() => refreshData(false, true)}
          />
        )}

        {activeTab === 'billing' && (
          <BillingView
            missions={missions}
            initialMissionCode={billingPreselectedCode}
            refreshKey={dataRevision}
            onEditExpense={handleOpenEditExpense}
            onRefreshMissions={() => refreshData(true)}
            onNavigateToMission={(code) => handleNavigateToMission(code, 'billing')}
          />
        )}

        {activeTab === 'compta' && (
          <ComptaView />
        )}

        {activeTab === 'knowledge' && (
          <KnowledgeLibraryView onDataChanged={() => refreshData(true)} />
        )}
      </main>

      {/* Mobile Bottom Navigation Bar (Ergonomie Smartphone / Terrain) */}
      <nav className="md:hidden fixed bottom-0 left-0 right-0 z-40 bg-white/95 backdrop-blur-md border-t border-slate-200 px-3 pt-1.5 pb-[max(0.6rem,env(safe-area-inset-bottom))] flex items-center justify-around shadow-lg">
        <button
          type="button"
          onClick={() => handleTabChange('today')}
          className={`flex flex-col items-center justify-center py-1 px-2.5 rounded-lg text-[10px] font-semibold transition-colors ${
            activeTab === 'today' ? 'text-[#0f3854]' : 'text-slate-500 hover:text-slate-800'
          }`}
        >
          <div className="relative">
            <Calendar className="w-5 h-5" />
            {(summary?.urgent_actions?.length || 0) > 0 && (
              <span className="absolute -top-1 -right-2 w-3.5 h-3.5 bg-slate-200 text-slate-700 rounded-full text-[9px] flex items-center justify-center font-bold">
                {summary?.urgent_actions?.length}
              </span>
            )}
          </div>
          <span className="mt-0.5">Aujourd'hui</span>
        </button>

        <button
          type="button"
          onClick={() => handleTabChange('missions')}
          className={`flex flex-col items-center justify-center py-1 px-2.5 rounded-lg text-[10px] font-semibold transition-colors ${
            activeTab === 'missions' ? 'text-[#0f3854]' : 'text-slate-500 hover:text-slate-800'
          }`}
        >
          <FolderKanban className="w-5 h-5" />
          <span className="mt-0.5">Dossiers</span>
        </button>

        {/* Central Floating Quick Action Button for Mobile / Field */}
        <button
          type="button"
          onClick={() => handleOpenQuickAdd(activeTab === 'missions' && selectedMissionId ? selectedMissionId : undefined)}
          className="flex flex-col items-center justify-center -mt-5"
          title="Pointage flash & Photo terrain"
        >
          <div className="w-12 h-12 rounded-full bg-[#0f3854] text-white flex items-center justify-center shadow-md active:scale-95 transition-transform border-2 border-white">
            <Plus className="w-6 h-6" />
          </div>
          <span className="text-[10px] font-bold text-[#0f3854] mt-0.5">Terrain</span>
        </button>

        <button
          type="button"
          onClick={() => handleTabChange('pointages')}
          className={`flex flex-col items-center justify-center py-1 px-2 rounded-lg text-[10px] font-semibold transition-colors ${
            activeTab === 'pointages' ? 'text-[#0f3854]' : 'text-slate-500 hover:text-slate-800'
          }`}
        >
          <Clock className="w-5 h-5" />
          <span className="mt-0.5">Pointages</span>
        </button>

        <button
          type="button"
          onClick={() => handleTabChange('billing')}
          className={`flex flex-col items-center justify-center py-1 px-2 rounded-lg text-[10px] font-semibold transition-colors ${
            activeTab === 'billing' ? 'text-[#0f3854]' : 'text-slate-500 hover:text-slate-800'
          }`}
        >
          <div className="relative">
            <Receipt className="w-5 h-5" />
          </div>
          <span className="mt-0.5">Honoraires</span>
        </button>

        <button
          type="button"
          onClick={() => setIsAssistantOpen(true)}
          className={`flex flex-col items-center justify-center py-1 px-2.5 rounded-lg text-[10px] font-semibold transition-colors ${
            isAssistantOpen ? 'text-cyan-700 font-bold' : 'text-slate-500 hover:text-cyan-800'
          }`}
        >
          <Sparkles className="w-5 h-5 text-cyan-600 animate-pulse" />
          <span className="mt-0.5">Rocco</span>
        </button>
      </nav>

      {/* Footer (Desktop) */}
      <footer className="hidden md:block border-t border-slate-200 bg-white py-4 px-6 text-center text-xs text-slate-400">
        <p>VP EXPERTISE — Cabinet d'Ingénierie Mécanique & Matériels Ferroviaires • Cloud Sécurisé & Finder Mac</p>
      </footer>

      {/* Bouton flottant unique pour ouvrir Rocco à tout moment (Desktop / Tablette — sur mobile, Rocco est dans la barre basse fixe) */}
      {!isAssistantOpen && (
        <button
          type="button"
          onClick={() => setIsAssistantOpen(true)}
          className="hidden md:flex fixed bottom-6 right-6 z-30 bg-[#0f3854] hover:bg-[#16496d] text-white px-4 py-3 rounded-full shadow-lg border border-sky-200/20 hover:scale-[1.03] active:scale-[0.98] transition-transform items-center gap-2 group cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0f3854] focus-visible:ring-offset-2"
          title="Ouvrir Rocco — Assistant IA (dictée de pointages, questions, brouillons)"
        >
          <Sparkles className="w-4 h-4 text-sky-300 shrink-0" />
          <span className="text-xs font-bold tracking-wide whitespace-nowrap">Rocco</span>
        </button>
      )}

      {/* AI Assistant Drawer */}
      <AIAssistantDrawer
        isOpen={isAssistantOpen}
        onClose={() => setIsAssistantOpen(false)}
        selectedMissionId={selectedMissionId}
        missions={missions}
        onNavigateToMission={(codeOrId, volet) => handleNavigateToMission(codeOrId, undefined, volet)}
        onOpenCreateMissionWithData={(data) => {
          setCreateMissionInitialData(data);
          setIsCreateMissionOpen(true);
        }}
        onRefreshData={() => refreshData(true, true)}
      />

      {/* Capture Express Terrain (Mobile / PWA) */}
      <CaptureExpressModal
        isOpen={isCaptureExpressOpen}
        onClose={() => setIsCaptureExpressOpen(false)}
        missions={missions}
        defaultMissionId={activeTab === 'missions' ? selectedMissionId : null}
        onDataChanged={() => refreshData(true, true)}
      />

      {/* Quick Add Modal */}
      <QuickAddModal
        isOpen={isQuickAddOpen}
        onClose={() => {
          setIsQuickAddOpen(false);
          setEditingActivity(null);
          setEditingExpense(null);
        }}
        missions={missions}
        recentMissionIds={[...pinnedMissionIds, ...recentMissionIds]}
        defaultMissionId={quickAddDefaultMissionId}
        defaultTab={quickAddDefaultTab}
        editingActivity={editingActivity}
        editingExpense={editingExpense}
        onSuccess={() => refreshData(false, true)}
      />

      {/* Create Mission Modal */}
      <CreateMissionModal
        isOpen={isCreateMissionOpen}
        missions={missions}
        initialValues={createMissionInitialData}
        onClose={() => {
          setIsCreateMissionOpen(false);
          setCreateMissionInitialData(null);
        }}
        onSuccess={(newId) => {
          recordRecentMission(newId);
          refreshData(true, true);
          setSelectedMissionId(newId);
          setActiveTab('missions');
          setCreateMissionInitialData(null);
        }}
      />

      {/* Palette universelle « Aller à / Pointer vite » (souris-d'abord + ⌘K bonus) */}
      <QuickCommandPalette
        isOpen={isPaletteOpen}
        onClose={() => setIsPaletteOpen(false)}
        missions={missions}
        recentMissionIds={recentMissionIds}
        pinnedMissionIds={pinnedMissionIds}
        onTogglePin={handleTogglePinMission}
        onSelectMission={(m) => handleNavigateToMission(m.id)}
        onOpenQuickAddForMission={(mId) => handleOpenQuickAdd(mId, 'activity')}
        onFlashLogHours={handleFlashLogHours}
        onOpenWeeklySheet={handleOpenWeeklySheet}
        onOpenCreateMission={() => setIsCreateMissionOpen(true)}
        onNavigateToBilling={() => handleNavigateToBilling()}
        onNavigateToCompta={() => handleTabChange('compta')}
      />

      {/* Toast non-bloquant après pointage flash (+30m / +1h / 1 ligne) avec Annuler & Modifier */}
      {flashToast && (
        <div
          onMouseEnter={pauseToastDismiss}
          onMouseLeave={() => scheduleToastDismiss(4000)}
          className="fixed bottom-20 md:bottom-6 left-1/2 -translate-x-1/2 z-50 w-[calc(100%-1.5rem)] max-w-xl"
        >
          <div className="bg-slate-900 text-white rounded-2xl shadow-2xl border border-slate-700 px-4 py-3 flex flex-wrap sm:flex-nowrap items-center justify-between gap-3">
            {flashToast.errorMessage ? (
              <div className="flex items-center justify-between gap-3 w-full text-xs font-semibold text-rose-200">
                <span>Erreur ({flashToast.missionCode}) : {flashToast.errorMessage}</span>
                <button
                  type="button"
                  onClick={() => setFlashToast(null)}
                  className="p-1 text-slate-400 hover:text-white cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            ) : flashToast.undone ? (
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
                <Undo2 className="w-4 h-4 text-amber-400 shrink-0" />
                <span>Pointage annulé et retiré du dossier {flashToast.missionCode}.</span>
              </div>
            ) : flashToast.activity ? (
              <>
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-7 h-7 rounded-full bg-emerald-500/20 border border-emerald-400/40 flex items-center justify-center shrink-0">
                    <Check className="w-4 h-4 text-emerald-400" />
                  </div>
                  <div className="min-w-0 text-xs">
                    <div className="font-bold text-white truncate">
                      +{String(flashToast.activity.hours).replace('.', ',')} h pointées sur{' '}
                      <span className="font-mono text-sky-300">{flashToast.missionCode}</span>
                    </div>
                    <div className="text-[11px] text-slate-300 truncate">
                      {flashToast.categoryShort} ·{' '}
                      <span className="font-mono tabular-nums text-emerald-300 font-semibold">
                        {flashToast.totalHT.toLocaleString('fr-FR', { minimumFractionDigits: 2 })} € HT
                      </span>
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      const act = flashToast.activity!;
                      setFlashToast(null);
                      handleOpenEditActivity(act);
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white text-xs font-semibold transition-colors cursor-pointer"
                  >
                    <Pencil className="w-3 h-3" />
                    <span>Modifier</span>
                  </button>
                  <button
                    type="button"
                    disabled={flashToast.undoing}
                    onClick={handleUndoFlashToast}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-rose-500/20 hover:bg-rose-500/35 border border-rose-400/30 text-rose-200 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50"
                  >
                    <Undo2 className="w-3 h-3" />
                    <span>{flashToast.undoing ? '…' : 'Annuler'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setFlashToast(null)}
                    className="p-1 text-slate-400 hover:text-white cursor-pointer"
                    title="Fermer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}

export default App;
