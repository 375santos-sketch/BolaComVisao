import React, { useState, useEffect, useLayoutEffect, useRef, Suspense } from 'react';
import { forgetClubOnDevice, teamScopeOf, workspaceIdOf } from './lib/deviceCache';
import { canPublishClubLibrary, isReadOnlyRole } from './lib/orgPermissions';
import {
  PRIVATE_KIND_LABEL,
  hasPrivateData,
  joinPrivateKeepingProfile,
  keepUnwritablePrivate,
  privateKindsFor,
  readsPrivateData,
  stripPrivate
} from './lib/privateRecords';
import type { LocalRecord } from './lib/recordSync';
import { withInactiveAbsences } from './lib/inactiveAbsences';
import { liveMatchOf } from './lib/liveFollow';
import { switchTeam } from './lib/teamSwitch';
import { massDeleteNotice } from './lib/destructiveActions';
import { localDateISO } from './lib/trainingQuick';
import { AppState, UserAccount, AppNotification } from './types';
import {
  loadAppState,
  saveAppState,
  clearAllAppState,
  loadAppStateFromLargeStorage,
  STORAGE_FULL_EVENT
} from './lib/storage';
import {
  subscribeToClubCloud,
  migrateClubToRecords,
  getCloudMode,
  setTeamScope,
  setLibraryPublisher
} from './services/clubCloud';
import { CloudSyncContext, deriveCloudSyncStatus, readCloudSavedAt, writeCloudSavedAt } from './lib/cloudSyncStatus';
import { applyThemeCSS } from './lib/utils';
import { Icon } from './components/ui/Icon';
import { applyClubColor } from './lib/clubColors';
import { useSunMode } from './lib/sunMode';
import { GuidedTour } from './components/GuidedTour';
import { markTourDone, tourDone } from './lib/guidedTour';
import { saveBrand } from './lib/clubBrand';
import { teamSettings } from './lib/teamSettings';
import { exportJSONBackup } from './lib/exportUtils';
import { evaluateSystemNotifications } from './lib/notificationEngine';
import { clearDeviceClubData, removeUnusedOfflineCopies } from './lib/syncEngine';
import { recordAuditLog } from './lib/auditEngine';
import { subscribeToLegacyClubDocument, auth, onAuthStateChanged, loadMasterClubState } from './services/firebase';
import { checkMembershipForAccount } from './services/organizations';
import {
  logoutCoachUser,
  subscribeToAllClubUsers,
  checkCurrentAuthUser,
  saveMasterClubState,
  isAppAdmin,
  getFirestoreQuotaState
} from './services/cloudAuthService';
import { Navbar, TabType } from './components/Navbar';
import { getActiveCategory } from './components/navCategory';
import { PerformanceSubNav } from './components/PerformanceSubNav';
import { HeaderBelowContext } from './components/headerBelow';
import { BackupReminder } from './components/BackupReminder';
import { getSyncView } from './lib/syncView';
import { SessionExpiredBanner } from './components/SessionExpiredBanner';
import { MoreDrawer } from './components/MoreDrawer';
import { useBackClosesWindows } from './hooks/useBackClosesWindows';
import { ConfirmModal, ShowConfirm } from './components/ConfirmModal';
import { InstallPwaBanner } from './components/InstallPwaBanner';
import { ViewLoadingFallback } from './components/ViewLoadingFallback';
import { lazyWithRetry } from './lib/lazyWithRetry';
import { useCalendarPublisher } from './hooks/useCalendarPublisher';
import { usePlanPublisher } from './hooks/usePlanPublisher';
import { useLivePublisher } from './hooks/useLivePublisher';
import { useShrinkOldPhotos } from './hooks/useShrinkOldPhotos';

// Dynamic Lazy Views (Zero initial bundle cost + auto-recovery)
const AuthView = lazyWithRetry(() => import('./components/views/AuthView'), 'AuthView');
const HomeView = lazyWithRetry(() => import('./components/views/HomeView'), 'HomeView');
const TeamsHubView = lazyWithRetry(() => import('./components/views/TeamsHubView'), 'TeamsHubView');
const LiveMatchView = lazyWithRetry(() => import('./components/views/LiveMatchView'), 'LiveMatchView');
const ScheduleView = lazyWithRetry(() => import('./components/views/ScheduleView'), 'ScheduleView');
const ConvocatoriaView = lazyWithRetry(() => import('./components/views/ConvocatoriaView'), 'ConvocatoriaView');
const TrainingsView = lazyWithRetry(() => import('./components/views/TrainingsView'), 'TrainingsView');
const ResultsView = lazyWithRetry(() => import('./components/views/ResultsView'), 'ResultsView');
// Loaded when opened: it bundles the Excel library used by the team spreadsheets.
const DatabaseModal = lazyWithRetry(() => import('./components/DatabaseModal'), 'DatabaseModal');
const MonthlyReportView = lazyWithRetry(() => import('./components/report/MonthlyReportView'));
const ClubReportsView = lazyWithRetry(() => import('./components/report/ClubReportsView'));
const InventoryModal = lazyWithRetry(() => import('./components/admin/InventoryModal'));
const EncryptedBackupModal = lazyWithRetry(() => import('./components/admin/EncryptedBackupModal'));
const MainMigrationModal = lazyWithRetry(() => import('./components/admin/MainMigrationModal'));
const VisaoDeJogoModal = lazyWithRetry(() => import('./components/visaoDeJogo/VisaoDeJogoModal'));
const OrgMembersModal = lazyWithRetry(() => import('./components/admin/OrgMembersModal'));
const CoachCareerModal = lazyWithRetry(() => import('./components/CoachCareerModal'));
const SeasonGrowthModal = lazyWithRetry(() => import('./components/SeasonGrowthModal'));
const PushSettingsModal = lazyWithRetry(() => import('./components/PushSettingsModal'));
const ParentsLinkModal = lazyWithRetry(() => import('./components/ParentsLinkModal'));
const NewsletterModal = lazyWithRetry(() => import('./components/NewsletterModal'));
const TacticsBoardModal = lazyWithRetry(() => import('./components/TacticsBoardModal'));
const OpponentsModal = lazyWithRetry(() => import('./components/OpponentsModal'));
const CommunicationModal = lazyWithRetry(() => import('./components/CommunicationModal'));
const AssistantHubModal = lazyWithRetry(() => import('./components/AssistantHubModal'));
const SignatureModal = lazyWithRetry(() => import('./components/SignatureModal'));
const GameAnalysisDashboard = lazyWithRetry(
  () => import('./components/views/GameAnalysisDashboard'),
  'GameAnalysisDashboard'
);
const ClubView = lazyWithRetry(() => import('./components/views/ClubView'), 'ClubView');
const SquadView = lazyWithRetry(() => import('./components/views/SquadView'), 'SquadView');
const PreMatchView = lazyWithRetry(() => import('./components/views/PreMatchView'), 'PreMatchView');

// Modals
import { AdminUsersModal } from './components/AdminUsersModal';
import { SettingsModal } from './components/SettingsModal';
import { AppearanceSheet } from './components/AppearanceSheet';
import { TeamInviteModal } from './components/TeamInviteModal';
import { SeasonSelectorModal } from './components/SeasonSelectorModal';
import { NotificationModal } from './components/NotificationModal';
import { isAiEnabled, setAiSwitch } from './lib/aiSwitch';

/** F2.5: the data a read-only role (staff) may not change. */
const READ_ONLY_BLOCKED_FIELDS: Array<keyof AppState> = [
  'roster',
  'matches',
  'trainings',
  'schedule',
  'tactics',
  'opponentScouting',
  'season',
  'teams',
  'staffMessages',
  'clubEvents',
  'staffUnavailability',
  'exerciseLibrary',
  'clubVjSessions'
];

export default function App() {
  const [state, setState] = useState<AppState>(() => loadAppState());
  useCalendarPublisher(state);
  // 📱 The phone's back button closes the window that is open instead of leaving the app
  useBackClosesWindows();
  usePlanPublisher(state);
  useLivePublisher(state);
  const latestStateRef = useRef(state);
  // At commit time, not in a passive effect: a passive effect left over from an older render runs when the next
  // update starts, i.e. after a cloud snapshot already put a newer state here, and would put the older one back
  // (the next snapshot then took that older copy for a local edit and sent it to the cloud: a goal seen live
  // disappeared again).
  useLayoutEffect(() => {
    latestStateRef.current = state;
  }, [state]);

  // Cloud save tracking: only saves confirmed by Firestore count as "guardado na nuvem".
  const [cloudSavedAt, setCloudSavedAt] = useState<number>(() => readCloudSavedAt());
  const [cloudSaving, setCloudSaving] = useState(false);
  const [cloudSaveError, setCloudSaveError] = useState<string | undefined>(undefined);
  const [isOnline, setIsOnline] = useState(() => (typeof navigator !== 'undefined' ? navigator.onLine : true));

  const markCloudSaved = (ts: number) => {
    setCloudSavedAt((prev) => {
      const next = Math.max(prev, ts);
      writeCloudSavedAt(next);
      return next;
    });
  };

  const pushInFlightRef = useRef(false);
  const pushAgainRef = useRef(false);
  // P0-09: the last number of deletions held back by the guard that was already shown (each save retries them)
  const shownBlockedRef = useRef(0);

  const pushStateToCloud = async (s: AppState, forceOverwrite = false): Promise<void> => {
    if (!s.currentUser?.id) return;
    // Staff only reads (F2.5, D4): the rules refuse every write from it, so its device never sends anything (F3.2:
    // its copy without the private data must never look like a change to save)
    if (isReadOnlyRole(s.currentUser)) return;
    // One save at a time: a save computed from an older state could undo a newer one.
    if (pushInFlightRef.current) {
      pushAgainRef.current = true;
      return;
    }
    pushInFlightRef.current = true;
    setCloudSaving(true);
    try {
      const res = await saveMasterClubState(
        workspaceIdOf(s.currentUser),
        s,
        s.currentUser.id,
        s.currentUser.name,
        forceOverwrite
      );
      if (res.success) {
        markCloudSaved(s.lastLocalMutationAt || 0);
        setCloudSaveError(undefined);
        // P0-09: deletions held back by the guard against broken loads are told to the coach, once per case
        const held = res.blockedDeletions || 0;
        if (held > 0 && held !== shownBlockedRef.current) {
          shownBlockedRef.current = held;
          setToastMessage(massDeleteNotice(held));
          setTimeout(() => setToastMessage(null), 10000);
        } else if (held === 0) {
          shownBlockedRef.current = 0;
        }
      } else {
        setCloudSaveError(res.message || 'Não foi possível guardar na nuvem.');
      }
    } catch (err: any) {
      console.warn('Erro ao guardar na nuvem:', err);
      setCloudSaveError(err?.message || 'Não foi possível guardar na nuvem.');
    } finally {
      pushInFlightRef.current = false;
      setCloudSaving(false);
      if (pushAgainRef.current) {
        pushAgainRef.current = false;
        pushStateToCloud(latestStateRef.current);
      }
    }
  };
  const [currentTab, setCurrentTab] = useState<TabType>('teams');
  const [targetOpponentId, setTargetOpponentId] = useState<string | undefined>(undefined);
  // Época → a week's training opens that training in Treinos.
  const [targetTrainingId, setTargetTrainingId] = useState<string | undefined>(undefined);
  // A finished game to open in Resultados (end of the live game, or a game tapped in the Agenda)
  const [targetMatchId, setTargetMatchId] = useState<string | undefined>(undefined);
  const [openTodayTraining, setOpenTodayTraining] = useState(false);

  // Modals & Overlay state
  const [showSettings, setShowSettings] = useState<boolean>(false);
  const [showDatabase, setShowDatabase] = useState<boolean>(false);
  const [showAppearance, setShowAppearance] = useState<boolean>(false);
  const [showMonthlyReport, setShowMonthlyReport] = useState<boolean>(false);
  const [showClubReports, setShowClubReports] = useState<boolean>(false);
  const [showInventory, setShowInventory] = useState<boolean>(false);
  const [showEncryptedBackup, setShowEncryptedBackup] = useState<boolean>(false);
  const [showMainMigration, setShowMainMigration] = useState<boolean>(false);
  const [showVisaoDeJogo, setShowVisaoDeJogo] = useState<boolean>(false);
  const [showOrgMembers, setShowOrgMembers] = useState<boolean>(false);
  const [showCareer, setShowCareer] = useState<boolean>(false);
  const [showSeasonGrowth, setShowSeasonGrowth] = useState<boolean>(false);
  const [showPushSettings, setShowPushSettings] = useState<boolean>(false);
  const [showParentsLink, setShowParentsLink] = useState<boolean>(false);
  const [showNewsletter, setShowNewsletter] = useState<boolean>(false);
  const [showTacticsBoard, setShowTacticsBoard] = useState<boolean>(false);
  const [showOpponents, setShowOpponents] = useState<boolean>(false);
  const [showCommunication, setShowCommunication] = useState<boolean>(false);
  const [showAssistantHub, setShowAssistantHub] = useState<boolean>(false);
  const [showSignature, setShowSignature] = useState<boolean>(false);
  const [tourOpen, setTourOpen] = useState<boolean>(false);
  // Who closed the first-visit tour on this screen: closing it must hide it at once (the localStorage mark alone
  // does not redraw the screen, so the tour stayed on top of the app until something else changed).
  const [tourClosedFor, setTourClosedFor] = useState<string | null>(null);
  const [showNotifications, setShowNotifications] = useState<boolean>(false);
  const [showAdminUsers, setShowAdminUsers] = useState<boolean>(false);
  const [showInviteStaff, setShowInviteStaff] = useState<boolean>(false);
  const [showSeasonSelector, setShowSeasonSelector] = useState<boolean>(false);
  const [showMoreDrawer, setShowMoreDrawer] = useState<boolean>(false);
  const [pendingUsersCount, setPendingUsersCount] = useState<number>(0);
  const [latestPendingUser, setLatestPendingUser] = useState<UserAccount | null>(null);
  const prevPendingCountRef = useRef<number>(-1);
  const [confirmModalConfig, setConfirmModalConfig] = useState<{
    message: string;
    onConfirm: () => void;
    confirmWord?: string;
  } | null>(null);
  // P0-09: one way to ask for a confirmation; a mass erase passes the word to type (options.confirmWord)
  const showConfirm: ShowConfirm = (message, onConfirm, options) =>
    setConfirmModalConfig({ message, onConfirm, confirmWord: options?.confirmWord });
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const isRemoteSyncRef = useRef<boolean>(false);
  // F3.5: whether this device reads the private copies, and the last ones read (see below)
  const readPrivateRef = useRef(false);
  const privateRecordsRef = useRef<Map<string, LocalRecord> | null>(null);
  const cloudSyncDebounceTimerRef = useRef<any>(null);

  // Theme first, then the club's colour on top (Definições → Clube)
  const clubColor = teamSettings(state).clubColor;
  const sunMode = useSunMode();
  useEffect(() => {
    // "Luz Solar" was the old, half-done light theme: the sun mode replaces it
    applyThemeCSS(sunMode ? 'luzsolar' : state.theme === 'luzsolar' ? 'original' : state.theme || 'original');
    applyClubColor(clubColor);
  }, [state.theme, clubColor, sunMode]);

  // P1-05: the club's AI switch (Definições → Clube) decides whether any request may go to the AI
  const aiOn = isAiEnabled(state);
  useEffect(() => setAiSwitch(aiOn), [aiOn]);

  // The club's look for the entrance screen of this phone (next time the app opens)
  useEffect(() => {
    if (!state.currentUser || !state.activeTeamId) return;
    saveBrand({ name: state.myClubName, color: clubColor, logoSource: state.clubLogoUrl });
  }, [state.currentUser, state.activeTeamId, state.myClubName, state.clubLogoUrl, clubColor]);

  // On Mount: Auto-check active cloud session and load latest master club state
  useEffect(() => {
    let isMounted = true;
    (async () => {
      try {
        const session = await checkCurrentAuthUser();
        if (session && session.user && isMounted) {
          if (session.cloudState) {
            setState((prev) => {
              const merged = {
                ...session.cloudState,
                currentUser: session.user,
                syncInfo: {
                  ...prev.syncInfo,
                  isOnline: true,
                  status: 'synced' as const,
                  lastSyncedAt: Date.now(),
                  pendingChangesCount: 0,
                  syncId: session.user!.id,
                  lastSyncMessage: 'Sessão restaurada e base de dados sincronizada! ☁️'
                }
              };
              saveAppState(merged);
              return merged;
            });
          } else {
            // Keep local state with authenticated user without blindly overwriting master cloud
            setState((prev) => {
              const updated = {
                ...prev,
                currentUser: session.user
              };
              saveAppState(updated);
              return updated;
            });
          }
        }
      } catch (err) {
        console.warn('Erro ao verificar sessão inicial:', err);
      }
    })();

    return () => {
      isMounted = false;
    };
  }, []);

  // F2.5: when a change was refused (read-only role), the screen's own "saved ✓" message must not replace the
  // refusal right after it
  const readOnlyBlockedAtRef = useRef(0);
  const updateState = (updates: Partial<AppState>) => {
    // F2.5: staff only reads (D4) — a change of data is refused here, as the rules would refuse it in the cloud
    // (switching team, which also sets activeTeamId, stays possible)
    if (
      isReadOnlyRole(latestStateRef.current.currentUser) &&
      updates.activeTeamId === undefined &&
      READ_ONLY_BLOCKED_FIELDS.some((f) => updates[f] !== undefined)
    ) {
      readOnlyBlockedAtRef.current = Date.now();
      setToastMessage('Só leitura: o seu papel no clube não altera dados.');
      setTimeout(() => setToastMessage(null), 3000);
      return;
    }
    setState((prev) => {
      let syncedTeams = updates.teams !== undefined ? updates.teams : prev.teams;
      const targetTeamId = prev.activeTeamId || (Array.isArray(prev.teams) && prev.teams[0]?.id) || '';
      if (updates.teams === undefined && targetTeamId && Array.isArray(prev.teams)) {
        const hasActiveTeamChange =
          updates.roster !== undefined ||
          updates.matches !== undefined ||
          updates.trainings !== undefined ||
          updates.schedule !== undefined ||
          updates.tactics !== undefined ||
          updates.myClubName !== undefined ||
          updates.category !== undefined ||
          updates.season !== undefined ||
          updates.clubLogoUrl !== undefined ||
          updates.clubEvents !== undefined ||
          updates.staffUnavailability !== undefined ||
          updates.opponentScouting !== undefined;

        if (hasActiveTeamChange) {
          syncedTeams = prev.teams.map((t) => {
            if (t.id === targetTeamId) {
              return {
                ...t,
                roster: updates.roster !== undefined ? updates.roster : t.roster,
                matches: updates.matches !== undefined ? updates.matches : t.matches,
                trainings: updates.trainings !== undefined ? updates.trainings : t.trainings,
                schedule: updates.schedule !== undefined ? updates.schedule : t.schedule,
                tactics: updates.tactics !== undefined ? updates.tactics : t.tactics,
                clubName: updates.myClubName !== undefined ? updates.myClubName : t.clubName,
                category: updates.category !== undefined ? updates.category : t.category,
                season: updates.season !== undefined ? updates.season : t.season,
                clubLogoUrl: updates.clubLogoUrl !== undefined ? updates.clubLogoUrl : t.clubLogoUrl,
                clubEvents: updates.clubEvents !== undefined ? updates.clubEvents : t.clubEvents,
                staffUnavailability:
                  updates.staffUnavailability !== undefined ? updates.staffUnavailability : t.staffUnavailability,
                opponentScouting: updates.opponentScouting !== undefined ? updates.opponentScouting : t.opponentScouting
              };
            }
            return t;
          });
        }
      }

      let updated: AppState = {
        ...prev,
        ...updates,
        ...(syncedTeams !== prev.teams ? { teams: syncedTeams } : {})
      };

      // Check if substantive data changed that requires cloud persistence
      const hasSubstantiveChanges =
        updates.roster !== undefined ||
        updates.matches !== undefined ||
        updates.trainings !== undefined ||
        updates.schedule !== undefined ||
        updates.tactics !== undefined ||
        updates.opponentScouting !== undefined ||
        updates.season !== undefined ||
        updates.activeTeamId !== undefined ||
        updates.teams !== undefined ||
        updates.staffMessages !== undefined ||
        updates.clubEvents !== undefined ||
        updates.staffUnavailability !== undefined ||
        updates.exerciseLibrary !== undefined ||
        updates.clubVjSessions !== undefined;

      // F3.5: where the app reads the private copies, a change this role does not write is undone (it would vanish)
      if (readPrivateRef.current && hasSubstantiveChanges && !isRemoteSyncRef.current) {
        const kept = keepUnwritablePrivate(prev, updated, privateKindsFor(prev.currentUser));
        if (kept.blocked.length) {
          updated = kept.state;
          const what = kept.blocked.map((k) => PRIVATE_KIND_LABEL[k]).join(' e ');
          setTimeout(() => {
            setToastMessage(`Não guardado: o seu papel no clube não muda ${what}.`);
            setTimeout(() => setToastMessage(null), 4000);
          }, 0);
        }
      }

      // Stamp local edits so an older cloud snapshot can never overwrite them (see the cloud listener below).
      if (hasSubstantiveChanges && !isRemoteSyncRef.current) {
        const now = Date.now();
        updated.updatedAt = now;
        updated.lastLocalMutationAt = now;
      }
      saveAppState(updated);

      // If user is authenticated in cloud, automatically push changes to shared club database with gentle throttling
      if (
        updated.currentUser &&
        updated.currentUser.id &&
        !isRemoteSyncRef.current &&
        hasSubstantiveChanges &&
        !getFirestoreQuotaState().isExhausted
      ) {
        if (cloudSyncDebounceTimerRef.current) {
          clearTimeout(cloudSyncDebounceTimerRef.current);
        }
        const isWiping = !updated.teams || updated.teams.length === 0;
        cloudSyncDebounceTimerRef.current = setTimeout(
          () => {
            // The state as it is NOW, not the copy taken when the change was made: a change from another phone
            // may have arrived in the meantime (e.g. a goal), and the old copy would put the old version back in
            // the cloud for a moment. The latest state already holds this change and the one that arrived.
            pushStateToCloud(isWiping ? updated : latestStateRef.current, isWiping);
          },
          // 📡 During a game, changes go out fast so the coaches following it see them live
          isWiping ? 200 : updates.matches !== undefined && liveMatchOf(updated.matches) ? 800 : 3500
        );
      }

      return updated;
    });
  };

  // ⏸️ Inactive athletes count as absent in every training from the day they were made inactive
  useEffect(() => {
    const fixed = withInactiveAbsences(state.roster, state.trainings, localDateISO());
    if (fixed) updateState(fixed);
    // updateState is stable enough here: it only reads the latest state through setState
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.roster, state.trainings]);

  // Full-size photos saved by older versions filled the phone's storage: reduce them once.
  useShrinkOldPhotos(state, latestStateRef, updateState);

  const cloudSync = deriveCloudSyncStatus({
    signedIn: Boolean(state.currentUser?.id),
    online: isOnline,
    saving: cloudSaving,
    error: cloudSaveError,
    lastLocalMutationAt: state.lastLocalMutationAt || 0,
    cloudSavedAt
  });

  useEffect(() => {
    const goOnline = () => setIsOnline(true);
    const goOffline = () => setIsOnline(false);
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    return () => {
      window.removeEventListener('online', goOnline);
      window.removeEventListener('offline', goOffline);
    };
  }, []);

  // Keep retrying changes that never reached the cloud (failed save, quota cooldown, app reopened offline...).
  useEffect(() => {
    if (!cloudSync.hasUnsavedChanges || !isOnline || cloudSaving) return;
    const retry = setTimeout(
      () => {
        if (getFirestoreQuotaState().isExhausted) {
          setCloudSaveError('Quota diária gratuita do Firebase atingida');
        } else {
          pushStateToCloud(latestStateRef.current);
        }
      },
      cloudSaveError ? 60000 : 15000
    );
    return () => clearTimeout(retry);
    // pushStateToCloud reads the latest state through latestStateRef.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cloudSync.hasUnsavedChanges, isOnline, cloudSaving, cloudSaveError, state.lastLocalMutationAt]);

  // Warn before closing the app while changes exist only on this device.
  useEffect(() => {
    if (!cloudSync.hasUnsavedChanges) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [cloudSync.hasUnsavedChanges]);

  // Each message stays 3 s: a new one restarts the count (before, the timer of an earlier message could hide it
  // straight away)
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The phone's small storage was full: the copy of the club is in the larger one (IndexedDB); open it from there
  useEffect(() => {
    let cancelled = false;
    // P1-02: copies of the whole club that older versions kept on the device and nothing read (once; then nothing)
    void removeUnusedOfflineCopies();
    void loadAppStateFromLargeStorage().then((saved) => {
      if (!cancelled && saved) setState((prev) => (prev.currentUser ? prev : saved));
    });
    const onFull = () => {
      setToastMessage(
        'O telemóvel tem pouco espaço para a app: a cópia do clube passou para outra memória do telemóvel. Os dados continuam guardados na nuvem.'
      );
      setTimeout(() => setToastMessage(null), 6000);
    };
    window.addEventListener(STORAGE_FULL_EVENT, onFull);
    return () => {
      cancelled = true;
      window.removeEventListener(STORAGE_FULL_EVENT, onFull);
    };
  }, []);

  const showToast = (msg: string) => {
    if (Date.now() - readOnlyBlockedAtRef.current < 1000) return;
    setToastMessage(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => {
      setToastMessage(null);
      toastTimerRef.current = null;
    }, 3000);
  };

  // Tapping the save indicator explains it (including why saving failed), instead of opening a technical screen.
  const showSyncStatus = () => showToast(getSyncView(cloudSync).title);

  // Firebase session: the saved user is restored from this device before Firebase confirms the login, and the
  // cloud listeners only work once it does.
  const [authUid, setAuthUid] = useState<string | null>(() => auth.currentUser?.uid ?? null);
  const [authReady, setAuthReady] = useState(false);
  useEffect(
    () =>
      onAuthStateChanged(auth, (user) => {
        setAuthUid(user?.uid ?? null);
        setAuthReady(true);
      }),
    []
  );
  // Signed in on this device (saved user) but without a Firebase session: nothing reaches the cloud.
  const cloudSessionLost =
    authReady && !authUid && Boolean(state.currentUser?.id) && !state.currentUser?.id.startsWith('guest-');

  // Real-time cloud sync for multi-device use: the legacy single document or per-record storage (see clubCloud.ts)
  const syncWorkspaceId = workspaceIdOf(state.currentUser);
  const syncTeamScopeKey = (teamScopeOf(state.currentUser) || []).join(',');
  // E1: the family pages («O meu educando») of the active team, published again a few seconds after a change
  const familyKey =
    authUid && state.currentUser?.id && !isReadOnlyRole(state.currentUser)
      ? `${syncWorkspaceId}|${state.activeTeamId}|${state.lastLocalMutationAt || 0}|${state.updatedAt || 0}`
      : '';
  useEffect(() => {
    if (!familyKey) return;
    const timer = setTimeout(() => {
      import('./services/familyPublisher').then((m) => m.publishFamilyViews(latestStateRef.current)).catch(() => {});
    }, 5000);
    return () => clearTimeout(timer);
  }, [familyKey]);
  // VJ3: what this device may write in the club library (before any save)
  const publishesClubLibrary = canPublishClubLibrary(state.currentUser);
  useEffect(() => {
    setLibraryPublisher(syncWorkspaceId, publishesClubLibrary);
  }, [syncWorkspaceId, publishesClubLibrary]);
  // F3.2: in the clubs where the platform Administrator switched the private data on, a member who does not read
  // it (staff) keeps none of it on the device: removed from what arrives and, once, from the device's copy
  const privateMember = Boolean(authUid && state.currentUser?.orgId) && !readsPrivateData(state.currentUser);
  // The clubs with the private data switched on, as last read (null = not known yet)
  const [privateClubs, setPrivateClubs] = useState<string[] | null>(null);
  useEffect(() => {
    if (!privateMember) return;
    let gone = false;
    import('./services/clubCloud')
      .then((m) => m.privateDataClubs())
      .then(
        (clubs) => !gone && setPrivateClubs(clubs),
        () => {}
      );
    return () => {
      gone = true;
    };
  }, [privateMember, syncWorkspaceId]);
  const hidePrivate = privateMember && (privateClubs || []).includes(syncWorkspaceId);
  const hidePrivateRef = useRef(false);
  useEffect(() => {
    hidePrivateRef.current = hidePrivate;
  }, [hidePrivate]);
  useEffect(() => {
    if (!hidePrivate || !hasPrivateData(state)) return;
    const clean = stripPrivate(latestStateRef.current);
    latestStateRef.current = clean;
    setState(clean);
    saveAppState(clean);
  }, [hidePrivate, state]);
  // F3.5: in the clubs switched on for reading, the members who read the private data take it from the private
  // copies (joined into the athletes and games; the sport profile's values stay where a copy does not exist yet)
  const readerMember = Boolean(authUid && state.currentUser?.orgId) && readsPrivateData(state.currentUser);
  const [readClubs, setReadClubs] = useState<string[] | null>(null);
  useEffect(() => {
    if (!readerMember) return;
    let gone = false;
    import('./services/clubCloud')
      .then((m) => m.privateReadClubs())
      .then(
        (clubs) => !gone && setReadClubs(clubs),
        () => {}
      );
    return () => {
      gone = true;
    };
  }, [readerMember, syncWorkspaceId]);
  const readPrivate = readerMember && (readClubs || []).includes(syncWorkspaceId);
  useEffect(() => {
    readPrivateRef.current = readPrivate;
    if (!readPrivate) privateRecordsRef.current = null;
  }, [readPrivate]);
  const privateScope = teamScopeOf(state.currentUser);
  const privateTeamsKey = readPrivate
    ? (state.teams || [])
        .map((t) => t.id)
        .filter((id) => id && (!privateScope || privateScope.includes(id)))
        .sort()
        .join(',')
    : '';
  useEffect(() => {
    if (!readPrivate || !privateTeamsKey) return;
    let gone = false;
    let unsubscribe: () => void = () => {};
    import('./services/clubCloud').then((m) => {
      if (gone) return;
      unsubscribe = m.subscribeToPrivateRecords(syncWorkspaceId, privateTeamsKey.split(','), (records) => {
        privateRecordsRef.current = records;
        const current = latestStateRef.current;
        const joined = joinPrivateKeepingProfile(current, records);
        if (joined === current || JSON.stringify(joined.teams) === JSON.stringify(current.teams)) return;
        isRemoteSyncRef.current = true;
        latestStateRef.current = joined;
        setState(joined);
        saveAppState(joined);
        setTimeout(() => {
          isRemoteSyncRef.current = false;
        }, 500);
      });
    });
    return () => {
      gone = true;
      unsubscribe();
    };
  }, [readPrivate, privateTeamsKey, syncWorkspaceId]);

  useEffect(() => {
    if (!state.currentUser || !state.currentUser.id || !authUid) return;
    const workspaceId = workspaceIdOf(state.currentUser);
    // F2.2: only the teams of this person's membership (all of them when there is no organization or '*')
    setTeamScope(workspaceId, teamScopeOf(state.currentUser));

    const applyRemote = (incoming: AppState) => {
      isRemoteSyncRef.current = true;
      const merged: AppState = {
        // F3.2: a member who does not read the private data (staff) keeps none of it on the device
        // F3.5: a member who reads them takes the private data from the private copies
        ...(hidePrivateRef.current
          ? stripPrivate(incoming)
          : readPrivateRef.current && privateRecordsRef.current
            ? joinPrivateKeepingProfile(incoming, privateRecordsRef.current)
            : incoming),
        currentUser: latestStateRef.current.currentUser,
        syncInfo: {
          ...latestStateRef.current.syncInfo!,
          isOnline: true,
          status: 'synced' as const,
          lastSyncedAt: Date.now(),
          pendingChangesCount: 0,
          lastSyncMessage: 'Atualizado em tempo real a partir de outro dispositivo ☁️'
        }
      };
      latestStateRef.current = merged;
      setState(merged);
      saveAppState(merged);
      markCloudSaved(merged.lastLocalMutationAt || 0);
      setTimeout(() => {
        isRemoteSyncRef.current = false;
      }, 500);
    };

    const unsubscribe = subscribeToClubCloud(
      workspaceId,
      (onSnap, onErr) => subscribeToLegacyClubDocument(workspaceId, onSnap, onErr),
      {
        getLocal: () => latestStateRef.current,
        applyRemote,
        requestPush: () => {
          if (!getFirestoreQuotaState().isExhausted) pushStateToCloud(latestStateRef.current);
        },
        onInSync: () => markCloudSaved(latestStateRef.current.lastLocalMutationAt || 0),
        requestMigration: () => {
          // Give the legacy snapshot time to be applied, then move the club to per-record storage once.
          setTimeout(async () => {
            const current = latestStateRef.current;
            // F1.5: never move one organization's data into another (the organization may have changed meanwhile)
            if (current.currentUser?.id && workspaceIdOf(current.currentUser) !== workspaceId) return;
            if (!current.currentUser?.id || getCloudMode(workspaceId) !== 'legacy') {
              console.warn(
                `Migração para registos separados não iniciada: utilizador=${current.currentUser?.id ? 'ok' : 'em falta'}, modo=${getCloudMode(workspaceId)}`
              );
              return;
            }
            const res = await migrateClubToRecords(workspaceId, current, current.currentUser.id);
            if (res.success) {
              console.info('Base de dados do clube migrada para registos separados.', res.message);
            } else {
              console.warn('Migração para registos separados adiada:', res.message);
            }
          }, 3000);
        },
        onError: (error) => console.warn('Aviso na sincronização em tempo real:', error.message)
      }
    );

    return () => {
      unsubscribe();
    };
    // Resubscribe only when the signed-in user/club changes, not on every currentUser object update.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.currentUser?.id, syncWorkspaceId, syncTeamScopeKey, authUid]);

  // 🏢 F1.5: the organization comes from the members list (an active member of an approved organization). Until an
  // account has one (before the migration of "main"), nothing changes: the old rule (club or "main") applies.
  // When the organization differs from the one in use, its data is loaded from the cloud first — the same way as
  // at sign-in — so one organization's data is never sent to another.
  const orgCheckRef = useRef('');
  // F2.6: the membership is checked again when the app comes back to the screen and every 5 minutes (at most once a
  // minute), so an access taken away is noticed without signing out
  const [orgRecheck, setOrgRecheck] = useState(0);
  const lastOrgRecheckRef = useRef(0);
  useEffect(() => {
    const recheck = () => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      const user = latestStateRef.current.currentUser;
      if (!user?.orgId && !user?.defaultOrgId) return;
      if (Date.now() - lastOrgRecheckRef.current < 60_000) return;
      lastOrgRecheckRef.current = Date.now();
      orgCheckRef.current = '';
      setOrgRecheck((n) => n + 1);
    };
    window.addEventListener('focus', recheck);
    document.addEventListener('visibilitychange', recheck);
    const timer = setInterval(recheck, 5 * 60_000);
    return () => {
      window.removeEventListener('focus', recheck);
      document.removeEventListener('visibilitychange', recheck);
      clearInterval(timer);
    };
  }, []);
  useEffect(() => {
    const user = state.currentUser;
    if (!user?.id || !authUid || user.id.startsWith('guest-')) return;
    const check = `${user.id}|${user.defaultOrgId || ''}|${user.orgId || ''}`;
    if (orgCheckRef.current === check) return;
    orgCheckRef.current = check;
    let cancelled = false;
    (async () => {
      const checked = await checkMembershipForAccount(user.id, [user.orgId, user.defaultOrgId], user.orgId);
      const current = latestStateRef.current.currentUser;
      if (cancelled || !current || current.id !== user.id) return;
      // F2.6: no network (or server unavailable) is never taken as an access lost: try again later
      if (checked.uncertain) {
        orgCheckRef.current = '';
        return;
      }
      const membership = checked.membership;
      // F2.6: the access to the organization in use was taken away (revoked, suspended, gone): its data leaves
      // this device at once
      const accessLost = Boolean(current.orgId) && membership?.orgId !== current.orgId;
      if (accessLost) {
        forgetClubOnDevice(current);
        showToast('O seu acesso a este clube foi retirado. Os dados do clube foram apagados deste aparelho.');
      }
      const orgId = membership?.orgId;
      const orgTeamIds = membership ? [...membership.member.teamIds].sort() : undefined;
      const orgRole = membership?.member.role;
      const orgPublishesLibrary = membership?.member.publishesLibrary === true || undefined;
      if (
        (orgId || undefined) === (current.orgId || undefined) &&
        (orgTeamIds || []).join(',') === (current.orgTeamIds || []).join(',') &&
        (orgRole || undefined) === (current.orgRole || undefined) &&
        orgPublishesLibrary === (current.orgPublishesLibrary || undefined)
      ) {
        return;
      }
      const nextUser = { ...current, orgId, orgTeamIds, orgRole, orgPublishesLibrary };
      // F2.2: the data changes when the organization OR the teams this person works with change
      const sameData =
        !accessLost &&
        workspaceIdOf(nextUser) === workspaceIdOf(current) &&
        (teamScopeOf(nextUser) || []).join(',') === (teamScopeOf(current) || []).join(',');
      if (!sameData) setTeamScope(workspaceIdOf(nextUser), teamScopeOf(nextUser));
      const cloud = sameData ? null : await loadMasterClubState(workspaceIdOf(nextUser)).catch(() => null);
      if (cancelled || latestStateRef.current.currentUser?.id !== user.id) return;
      orgCheckRef.current = `${user.id}|${user.defaultOrgId || ''}|${nextUser.orgId || ''}`;
      isRemoteSyncRef.current = true;
      setState((prev) => {
        const next: AppState = sameData
          ? { ...prev, currentUser: nextUser }
          : cloud
            ? { ...cloud, currentUser: nextUser, syncInfo: prev.syncInfo }
            : { ...clearAllAppState(nextUser), syncInfo: prev.syncInfo };
        saveAppState(next);
        return next;
      });
      setTimeout(() => {
        isRemoteSyncRef.current = false;
      }, 500);
    })();
    return () => {
      cancelled = true;
    };
    // Checked again only when the account, its default organization or the one in use change
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.currentUser?.id, state.currentUser?.defaultOrgId, state.currentUser?.orgId, authUid, orgRecheck]);

  // Real-time listener for Coach Registrations requiring Admin Approval (Admin ONLY)
  useEffect(() => {
    if (!state.currentUser || !isAppAdmin(state.currentUser)) {
      return;
    }

    // Request browser notification permission if admin and not requested yet
    if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'default') {
      try {
        Notification.requestPermission().catch(() => {});
      } catch {
        // Safe catch
      }
    }

    const unsub = subscribeToAllClubUsers(
      workspaceIdOf(state.currentUser),
      (allUsers) => {
        const pending = allUsers.filter((u) => u.status === 'pending');
        const prevCount = prevPendingCountRef.current;

        // When a new registration arrives while Admin is in the app
        if (prevCount !== -1 && pending.length > prevCount) {
          const newest = pending[pending.length - 1] || pending[0];
          showToast(
            `🔔 Novo pedido de acesso: ${newest.name} (${pending.length} pendente${pending.length > 1 ? 's' : ''})`
          );

          if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
            try {
              new Notification('🔔 Novo Pedido de Acesso - Bola com Visão', {
                body: `${newest.name} solicitou acesso como ${newest.role || 'Treinador'}. Total: ${pending.length} pedido(s) pendente(s).`,
                icon: '/icons/icon-192.png'
              });
            } catch (e) {
              console.warn('Aviso ao disparar notificação:', e);
            }
          }
        }

        prevPendingCountRef.current = pending.length;
        setPendingUsersCount(pending.length);
        setLatestPendingUser(pending.length > 0 ? pending[pending.length - 1] || pending[0] : null);

        // Persistent notification management for Admin
        setState((prev) => {
          const currentNotifs = prev.notifications || [];
          const pendingIds = new Set(pending.map((p) => `pending-reg-${p.id}`));

          // Remove notifications of type 'novo_registo' that are no longer pending
          const nonRegistrationNotifs = currentNotifs.filter((n) => n.type !== 'novo_registo' || pendingIds.has(n.id));

          // Existing registration notifications map
          const existingRegMap = new Map<string, AppNotification>();
          nonRegistrationNotifs.forEach((n) => {
            if (n.type === 'novo_registo') {
              existingRegMap.set(n.id, n);
            }
          });

          // Generate or retain notification for each pending user
          const regNotifs: AppNotification[] = pending.map((u) => {
            const notifId = `pending-reg-${u.id}`;
            const existing = existingRegMap.get(notifId);
            if (existing) {
              return existing;
            }
            return {
              id: notifId,
              title: `⏳ Novo Pedido de Acesso: ${u.name}`,
              message: `${u.name} (@${u.username}) registou-se com a função "${u.role}". Aceda à Gestão de Utilizadores para autorizar ou recusar.`,
              timestamp: Date.now(),
              read: false,
              priority: 'alta',
              type: 'novo_registo' as const,
              targetTab: 'plantel'
            };
          });

          const updatedNotifications = [
            ...regNotifs,
            ...nonRegistrationNotifs.filter((n) => n.type !== 'novo_registo')
          ];

          const oldNotifStr = JSON.stringify(prev.notifications || []);
          const newNotifStr = JSON.stringify(updatedNotifications);
          if (oldNotifStr === newNotifStr) {
            return prev;
          }

          const updatedState = { ...prev, notifications: updatedNotifications };
          saveAppState(updatedState);
          return updatedState;
        });
      },
      (error) => {
        console.warn('Aviso na subscrição de utilizadores:', error.message);
      }
    );

    return () => {
      unsub();
      prevPendingCountRef.current = -1;
      setPendingUsersCount(0);
      setLatestPendingUser(null);
    };
    // Resubscribe only when the user's identity/role changes, not on every currentUser object update.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.currentUser?.id, state.currentUser?.role, state.currentUser?.email]);

  // Auto-sync listener for online / offline events
  useEffect(() => {
    const handleOnline = async () => {
      showToast('Ligação à internet recuperada. A enviar as alterações para a nuvem… 🔄');

      const currentSyncInfo = state.syncInfo || {
        isOnline: true,
        status: 'syncing',
        lastSyncedAt: Date.now(),
        pendingChangesCount: 0,
        syncId: state.currentUser?.id || 'BCV-CLOUD',
        lastSyncMessage: 'A sincronizar com a nuvem...',
        autoSyncEnabled: true
      };

      updateState({
        syncInfo: {
          ...currentSyncInfo,
          isOnline: true,
          status: 'syncing'
        }
      });

      // P1-02: ONE save, through pushStateToCloud: one at a time, with the latest state (not the copy this handler
      // was made with), never from a read-only role, and not while the daily quota is spent. Before, a second save
      // (syncStateWithCloud) ran in parallel outside those guards, and an empty offline queue was "processed".
      // If this save fails, the retry effect above keeps trying while there are changes not yet in the cloud.
      if (latestStateRef.current.currentUser?.id && !getFirestoreQuotaState().isExhausted) {
        await pushStateToCloud(latestStateRef.current);
      }

      updateState({
        syncInfo: {
          ...currentSyncInfo,
          isOnline: true,
          status: 'synced',
          lastSyncedAt: Date.now(),
          lastSyncMessage: 'Ligação recuperada. O indicador de gravação mostra se ficou tudo na nuvem.'
        }
      });
    };

    const handleOffline = () => {
      const currentSyncInfo = state.syncInfo || {
        isOnline: false,
        status: 'offline',
        lastSyncedAt: Date.now(),
        pendingChangesCount: 0,
        syncId: 'BCV-OFFLINE',
        lastSyncMessage: 'Modo Offline: Dados guardados localmente com segurança',
        autoSyncEnabled: true
      };

      updateState({
        syncInfo: {
          ...currentSyncInfo,
          isOnline: false,
          status: 'offline',
          lastSyncMessage: 'Sem ligação à internet. Todas as alterações serão sincronizadas ao reconectar.'
        }
      });

      showToast('Modo Offline ativado. A trabalhar localmente. 📡');
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
    // Handlers are rebuilt with the latest state on every change; the helper functions are not memoized.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state]);

  // Periodic notification evaluation
  useEffect(() => {
    const evalResult = evaluateSystemNotifications(state);
    const updatedNotifications = evalResult.notifications;
    const oldNotifStr = JSON.stringify(state.notifications || []);
    const newNotifStr = JSON.stringify(updatedNotifications);
    if (oldNotifStr !== newNotifStr) {
      updateState({ notifications: updatedNotifications });
    }
    // Re-evaluate only when the underlying data changes; depending on `state` would loop on its own update.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.trainings, state.matches, state.schedule, state.roster]);

  const handleNavigate = (tab: string, targetId?: string) => {
    // Screens about one scheduled game open the game that was tapped (or, without one, the next game).
    if (tab === 'prejogo' || tab === 'convocatoria') {
      setTargetOpponentId(targetId);
    }
    // "Treino de hoje" shortcut: Treinos opens with today's attendance.
    setOpenTodayTraining(tab === 'treinos' && targetId === 'hoje');
    setTargetTrainingId(tab === 'treinos' && targetId && targetId !== 'hoje' ? targetId : undefined);
    setTargetMatchId(tab === 'jogos' ? targetId : undefined);
    setCurrentTab(tab as TabType);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // 🔔 A notice of the game tapped while the app is open: to the Início, on "📡 Ao vivo"
  useEffect(() => {
    if (typeof navigator === 'undefined' || !navigator.serviceWorker) return;
    const onMessage = (e: MessageEvent) => {
      if (e.data?.type !== 'bcv-ao-vivo') return;
      handleNavigate('home');
      setTimeout(() => window.dispatchEvent(new Event('bcv-ao-vivo')), 300);
    };
    navigator.serviceWorker.addEventListener('message', onMessage);
    return () => navigator.serviceWorker.removeEventListener('message', onMessage);
  }, []);

  const handleLogout = async () => {
    const userName = state.currentUser?.name || 'Treinador';

    // Audit Log before clearing
    recordAuditLog(state.currentUser, 'logout', 'utilizador', `Sessão terminada por ${userName}`, {
      details: { username: state.currentUser?.username }
    });

    // Call pure Firebase Auth sign out
    await logoutCoachUser();

    // Limpa também os dados do clube em cache local (plantel, jogos, treinos, etc.) — sem isto,
    // os dados do clube anterior ficavam visíveis a quem iniciasse sessão a seguir no mesmo dispositivo.
    await clearDeviceClubData();
    const cleanState = clearAllAppState(null);
    setState(cleanState);
    showToast(`Sessão terminada. Até breve, ${userName}! 👋`);
  };

  // If user is not logged in, render AuthView
  if (!state.currentUser) {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col justify-between selection:bg-ui-brand selection:text-ui-brand-ink font-sans">
        <Suspense fallback={<ViewLoadingFallback />}>
          <AuthView
            state={state}
            onUpdateState={updateState}
            onLoginSuccess={() => {
              setCurrentTab('teams');
            }}
            onShowToast={showToast}
          />
        </Suspense>

        {/* PWA Install Banner */}
        <InstallPwaBanner />

        {/* Toast Feedback */}
        {toastMessage && (
          <div className="ui-card fixed bottom-6 left-1/2 -translate-x-1/2 z-[999999] text-ui-text px-5 py-3 text-sm animate-in fade-in slide-in-from-bottom-5 flex items-center gap-2.5 max-w-[90vw] text-center">
            <Icon name="ball" className="h-4 w-4 shrink-0 text-ui-brand" />
            <span>{toastMessage}</span>
          </div>
        )}
      </div>
    );
  }

  // Active match check for Live tab pulse
  const hasActiveMatch = (state.matches || []).some((m) => !m.finished);

  return (
    <CloudSyncContext.Provider value={cloudSync}>
      <div
        className={`min-h-screen bg-slate-950 text-slate-100 flex flex-col justify-between selection:bg-ui-brand selection:text-ui-brand-ink font-sans pb-[calc(5.5rem+env(safe-area-inset-bottom,0px))] lg:pb-8 pt-[env(safe-area-inset-top,0px)] pl-[env(safe-area-inset-left,0px)] pr-[env(safe-area-inset-right,0px)] overflow-x-hidden ${
          currentTab === 'teams' ? '' : 'lg:pl-60'
        }`}
      >
        {/* Top Banner for PWA Install Prompt */}
        <InstallPwaBanner />

        {/* Main Content Area */}
        <div className="flex-1 w-full max-w-7xl 2xl:max-w-[1560px] mx-auto px-2.5 sm:px-6 pt-2 sm:pt-6 overflow-x-hidden">
          {cloudSessionLost && state.currentUser && (
            <SessionExpiredBanner user={state.currentUser} onRestored={() => setCloudSaveError(undefined)} />
          )}
          {/* Jogo: its tabs go right under the title bar of each screen (as in Plantel and Planeamento) */}
          <HeaderBelowContext.Provider
            value={
              getActiveCategory(currentTab) === 'performance' ? (
                <PerformanceSubNav currentTab={currentTab} onNavigate={handleNavigate} />
              ) : null
            }
          >
            <Suspense fallback={<ViewLoadingFallback />}>
              {currentTab === 'teams' && (
                <TeamsHubView
                  state={state}
                  onUpdateState={updateState}
                  onSelectTeam={(teamId) => {
                    // P0-02: the new team shows exactly its own data (see lib/teamSwitch.ts)
                    const change = switchTeam(latestStateRef.current, teamId);
                    if (change) updateState(change);
                    setCurrentTab('home');
                  }}
                  onOpenSettings={() => setShowSettings(true)}
                  onOpenSync={() => showSyncStatus()}
                  onOpenAdminUsers={() => setShowAdminUsers(true)}
                  pendingUsersCount={pendingUsersCount}
                  onLogout={handleLogout}
                  onShowConfirm={showConfirm}
                  onShowToast={showToast}
                />
              )}

              {currentTab === 'home' && isAppAdmin(state.currentUser) && (
                <BackupReminder onOpenEncryptedBackup={() => setShowEncryptedBackup(true)} />
              )}
              {currentTab === 'home' && (
                <HomeView
                  state={state}
                  onUpdateState={updateState}
                  onNavigate={handleNavigate}
                  onOpenSettings={() => setShowSettings(true)}
                  onOpenDatabase={() => setShowDatabase(true)}
                  onOpenNotifications={() => setShowNotifications(true)}
                  onOpenSync={() => showSyncStatus()}
                  onOpenAdminUsers={() => setShowAdminUsers(true)}
                  pendingUsersCount={pendingUsersCount}
                  latestPendingUser={latestPendingUser}
                  onExportBackup={() => {
                    exportJSONBackup(state);
                    showToast('Backup exportado ✓');
                  }}
                  onShowToast={showToast}
                  onOpenNewsletter={() => setShowNewsletter(true)}
                />
              )}

              {currentTab === 'jogo' && (
                <LiveMatchView
                  state={state}
                  onUpdateState={updateState}
                  onNavigate={handleNavigate}
                  onOpenSettings={() => setShowSettings(true)}
                  onOpenNotifications={() => setShowNotifications(true)}
                  onOpenSync={() => showSyncStatus()}
                  onShowConfirm={showConfirm}
                  onShowToast={showToast}
                />
              )}

              {currentTab === 'calendario' && (
                <ScheduleView
                  state={state}
                  onUpdateState={updateState}
                  onNavigate={handleNavigate}
                  onOpenSettings={() => setShowSettings(true)}
                  onOpenNotifications={() => setShowNotifications(true)}
                  onOpenSync={() => showSyncStatus()}
                  onShowConfirm={showConfirm}
                  onShowToast={showToast}
                />
              )}

              {currentTab === 'convocatoria' && (
                <ConvocatoriaView
                  state={state}
                  onUpdateState={updateState}
                  onNavigate={handleNavigate}
                  onOpenSettings={() => setShowSettings(true)}
                  onOpenNotifications={() => setShowNotifications(true)}
                  onOpenSync={() => showSyncStatus()}
                  onShowToast={showToast}
                  initialMatchId={targetOpponentId}
                />
              )}

              {currentTab === 'prejogo' && (
                <PreMatchView
                  state={state}
                  onUpdateState={updateState}
                  onNavigate={handleNavigate}
                  onOpenSettings={() => setShowSettings(true)}
                  onOpenNotifications={() => setShowNotifications(true)}
                  onOpenSync={() => showSyncStatus()}
                  onShowToast={showToast}
                  targetOpponentId={targetOpponentId}
                />
              )}

              {(currentTab === 'treinos' || currentTab === 'epoca') && (
                <TrainingsView
                  key={currentTab}
                  section={currentTab === 'epoca' ? 'epoca' : 'treinos'}
                  focusTrainingId={targetTrainingId}
                  state={state}
                  onUpdateState={updateState}
                  onNavigate={handleNavigate}
                  onOpenSettings={() => setShowSettings(true)}
                  onOpenNotifications={() => setShowNotifications(true)}
                  onOpenSync={() => showSyncStatus()}
                  onShowConfirm={showConfirm}
                  onShowToast={showToast}
                  initialTab="list"
                  openToday={openTodayTraining}
                />
              )}

              {currentTab === 'jogos' && (
                <ResultsView
                  key={targetMatchId || 'lista'}
                  initialMatchId={targetMatchId}
                  state={state}
                  onUpdateState={updateState}
                  onNavigate={handleNavigate}
                  onOpenSettings={() => setShowSettings(true)}
                  onOpenNotifications={() => setShowNotifications(true)}
                  onOpenSync={() => showSyncStatus()}
                  onShowConfirm={showConfirm}
                  onShowToast={showToast}
                />
              )}

              {(currentTab === 'stats' || currentTab === 'analise_jogos') && (
                <GameAnalysisDashboard
                  key={currentTab}
                  initialSection={currentTab === 'stats' ? 'atletas' : 'equipa'}
                  state={state}
                  onNavigate={handleNavigate}
                  onOpenSettings={() => setShowSettings(true)}
                  onOpenNotifications={() => setShowNotifications(true)}
                  onOpenSync={() => showSyncStatus()}
                  onShowToast={showToast}
                  onUpdateState={updateState}
                  onOpenMonthlyReport={() => setShowMonthlyReport(true)}
                />
              )}

              {currentTab === 'clube' && (
                <ClubView
                  state={state}
                  onNavigate={handleNavigate}
                  onOpenMore={() => setShowMoreDrawer(true)}
                  onOpenSettings={() => setShowSettings(true)}
                  onOpenDatabase={() => setShowDatabase(true)}
                  onOpenSync={() => showSyncStatus()}
                  onOpenSeasons={() => setShowSeasonSelector(true)}
                  onOpenSeasonGrowth={() => setShowSeasonGrowth(true)}
                  onOpenInviteStaff={() => setShowInviteStaff(true)}
                  onOpenAdminUsers={() => setShowAdminUsers(true)}
                  onOpenTour={() => {
                    handleNavigate('home');
                    setTourOpen(true);
                  }}
                  onOpenClubReports={() => setShowClubReports(true)}
                  onOpenInventory={() => setShowInventory(true)}
                  onOpenEncryptedBackup={() => setShowEncryptedBackup(true)}
                  onOpenMainMigration={() => setShowMainMigration(true)}
                  onOpenVisaoDeJogo={() => setShowVisaoDeJogo(true)}
                  onOpenOrgMembers={() => setShowOrgMembers(true)}
                  pendingUsersCount={pendingUsersCount}
                />
              )}

              {currentTab === 'plantel' && (
                <SquadView
                  key={currentTab}
                  state={state}
                  onUpdateState={updateState}
                  onNavigate={handleNavigate}
                  onOpenSettings={() => setShowSettings(true)}
                  onOpenNotifications={() => setShowNotifications(true)}
                  onOpenSync={() => showSyncStatus()}
                  onShowConfirm={showConfirm}
                  onShowToast={showToast}
                />
              )}
            </Suspense>
          </HeaderBelowContext.Provider>
        </div>

        {/* Global Bottom Navigation */}
        <Navbar
          currentTab={currentTab}
          lang={state.lang}
          onNavigate={(tab) => setCurrentTab(tab)}
          onOpenSettings={() => setShowSettings(true)}
          hasActiveMatch={hasActiveMatch}
          pendingCount={pendingUsersCount}
        />

        {/* More / Gestão Drawer */}
        <MoreDrawer
          isOpen={showMoreDrawer}
          onClose={() => setShowMoreDrawer(false)}
          state={state}
          onNavigate={(tab) => {
            handleNavigate(tab);
            setShowMoreDrawer(false);
          }}
          onOpenSettings={() => setShowSettings(true)}
          onOpenDatabase={() => setShowDatabase(true)}
          onOpenMonthlyReport={() => setShowMonthlyReport(true)}
          onOpenAdminUsers={() => setShowAdminUsers(true)}
          onOpenInviteStaff={() => setShowInviteStaff(true)}
          onOpenSeasons={() => setShowSeasonSelector(true)}
          onOpenCareer={() => setShowCareer(true)}
          onOpenSeasonGrowth={() => setShowSeasonGrowth(true)}
          onOpenPushSettings={() => setShowPushSettings(true)}
          onOpenTacticsBoard={() => setShowTacticsBoard(true)}
          onOpenOpponents={() => setShowOpponents(true)}
          onOpenCommunication={() => setShowCommunication(true)}
          onOpenAssistant={() => setShowAssistantHub(true)}
          onOpenSignature={() => setShowSignature(true)}
          onOpenAppearance={() => setShowAppearance(true)}
          onOpenTour={() => {
            handleNavigate('home');
            setTourOpen(true);
          }}
          pendingUsersCount={pendingUsersCount}
          onLogout={handleLogout}
        />

        {/* Modals */}
        {(tourOpen ||
          (currentTab === 'home' &&
            state.currentUser?.id &&
            tourClosedFor !== state.currentUser.id &&
            !tourDone(state.currentUser.id))) && (
          <GuidedTour
            onClose={() => {
              markTourDone(state.currentUser?.id);
              setTourClosedFor(state.currentUser?.id || null);
              setTourOpen(false);
            }}
          />
        )}
        {showSignature && (
          <Suspense fallback={<ViewLoadingFallback />}>
            <SignatureModal
              state={state}
              onUpdateState={updateState}
              onShowToast={showToast}
              onClose={() => setShowSignature(false)}
            />
          </Suspense>
        )}
        {showPushSettings && (
          <Suspense fallback={<ViewLoadingFallback />}>
            <PushSettingsModal
              state={state}
              onUpdateState={updateState}
              onShowToast={showToast}
              onClose={() => setShowPushSettings(false)}
            />
          </Suspense>
        )}
        {showCommunication && (
          <Suspense fallback={<ViewLoadingFallback />}>
            <CommunicationModal
              state={state}
              onNavigate={handleNavigate}
              onOpenParentsLink={() => {
                setShowCommunication(false);
                setShowParentsLink(true);
              }}
              onOpenNewsletter={() => {
                setShowCommunication(false);
                setShowNewsletter(true);
              }}
              onOpenPushSettings={() => {
                setShowCommunication(false);
                setShowPushSettings(true);
              }}
              onShowToast={showToast}
              onClose={() => setShowCommunication(false)}
            />
          </Suspense>
        )}
        {showAssistantHub && (
          <Suspense fallback={<ViewLoadingFallback />}>
            <AssistantHubModal
              state={state}
              onNavigate={handleNavigate}
              onOpenMonthlyReport={() => setShowMonthlyReport(true)}
              onShowToast={showToast}
              onClose={() => setShowAssistantHub(false)}
            />
          </Suspense>
        )}
        {showOpponents && (
          <Suspense fallback={<ViewLoadingFallback />}>
            <OpponentsModal
              state={state}
              onUpdateState={updateState}
              onShowToast={showToast}
              onClose={() => setShowOpponents(false)}
            />
          </Suspense>
        )}
        {showTacticsBoard && (
          <Suspense fallback={<ViewLoadingFallback />}>
            <TacticsBoardModal
              state={state}
              onUpdateState={updateState}
              onShowToast={showToast}
              onClose={() => setShowTacticsBoard(false)}
            />
          </Suspense>
        )}
        {showParentsLink && (
          <Suspense fallback={<ViewLoadingFallback />}>
            <ParentsLinkModal
              state={state}
              onUpdateState={updateState}
              onShowToast={showToast}
              onClose={() => setShowParentsLink(false)}
            />
          </Suspense>
        )}
        {showNewsletter && (
          <Suspense fallback={<ViewLoadingFallback />}>
            <NewsletterModal
              state={state}
              onUpdateState={updateState}
              onShowToast={showToast}
              onClose={() => setShowNewsletter(false)}
            />
          </Suspense>
        )}
        {showSeasonGrowth && (
          <Suspense fallback={<ViewLoadingFallback />}>
            <SeasonGrowthModal
              state={state}
              onUpdateState={updateState}
              onShowToast={showToast}
              onClose={() => setShowSeasonGrowth(false)}
            />
          </Suspense>
        )}
        {showCareer && (
          <Suspense fallback={<ViewLoadingFallback />}>
            <CoachCareerModal
              state={state}
              onUpdateState={updateState}
              onShowToast={showToast}
              onClose={() => setShowCareer(false)}
            />
          </Suspense>
        )}
        {showOrgMembers && state.currentUser?.orgId && (
          <Suspense fallback={<ViewLoadingFallback />}>
            <OrgMembersModal
              orgId={state.currentUser.orgId}
              myUid={state.currentUser.id}
              orgName={state.myClubName || 'Clube'}
              teams={(state.teams || []).map((t) => ({
                id: t.id,
                label: [t.clubName, t.category, t.season].filter(Boolean).join(' · ') || t.id
              }))}
              onShowToast={showToast}
              onClose={() => setShowOrgMembers(false)}
            />
          </Suspense>
        )}
        {showVisaoDeJogo && (
          <Suspense fallback={<ViewLoadingFallback />}>
            <VisaoDeJogoModal
              state={state}
              onUpdateState={updateState}
              onShowToast={showToast}
              onClose={() => setShowVisaoDeJogo(false)}
            />
          </Suspense>
        )}
        {showMainMigration && isAppAdmin(state.currentUser) && state.currentUser && (
          <Suspense fallback={<ViewLoadingFallback />}>
            <MainMigrationModal
              ownerUid={state.currentUser.id}
              clubName={state.myClubName || 'Clube'}
              onClose={() => setShowMainMigration(false)}
            />
          </Suspense>
        )}
        {showEncryptedBackup && isAppAdmin(state.currentUser) && (
          <Suspense fallback={<ViewLoadingFallback />}>
            <EncryptedBackupModal onClose={() => setShowEncryptedBackup(false)} />
          </Suspense>
        )}
        {showInventory && isAppAdmin(state.currentUser) && (
          <Suspense fallback={<ViewLoadingFallback />}>
            <InventoryModal onClose={() => setShowInventory(false)} />
          </Suspense>
        )}
        {showClubReports && (
          <Suspense fallback={<ViewLoadingFallback />}>
            <ClubReportsView
              state={state}
              onUpdateState={updateState}
              onShowToast={showToast}
              onClose={() => setShowClubReports(false)}
            />
          </Suspense>
        )}
        {showMonthlyReport && (
          <Suspense fallback={<ViewLoadingFallback />}>
            <MonthlyReportView
              state={state}
              onUpdateState={updateState}
              onShowToast={showToast}
              onSwitchTeam={() => {
                setShowMonthlyReport(false);
                handleNavigate('teams');
              }}
              onClose={() => setShowMonthlyReport(false)}
            />
          </Suspense>
        )}
        {/* Database Modal */}
        {showDatabase && (
          <Suspense fallback={<ViewLoadingFallback />}>
            <DatabaseModal
              state={state}
              onUpdateState={updateState}
              onClose={() => setShowDatabase(false)}
              onShowToast={showToast}
              onShowConfirm={showConfirm}
            />
          </Suspense>
        )}

        {showAppearance && (
          <AppearanceSheet state={state} onUpdateState={updateState} onClose={() => setShowAppearance(false)} />
        )}

        {/* Settings Modal */}
        {showSettings && (
          <SettingsModal
            state={state}
            onUpdateState={updateState}
            onClose={() => setShowSettings(false)}
            onShowToast={showToast}
            onShowConfirm={showConfirm}
            onOpenAdminUsers={() => setShowAdminUsers(true)}
            pendingUsersCount={pendingUsersCount}
          />
        )}

        {/* Admin Users & Coaches Access Modal */}
        {showAdminUsers && (
          <AdminUsersModal
            state={state}
            onUpdateState={updateState}
            onClose={() => setShowAdminUsers(false)}
            onShowToast={showToast}
          />
        )}

        {/* Audit Log Modal */}
        {/* Team Invite Modal */}
        {showInviteStaff && (
          <TeamInviteModal
            state={state}
            onUpdateState={updateState}
            onClose={() => setShowInviteStaff(false)}
            onShowToast={showToast}
          />
        )}

        {/* Season Selector Modal */}
        {showSeasonSelector && (
          <SeasonSelectorModal
            state={state}
            onUpdateState={updateState}
            onClose={() => setShowSeasonSelector(false)}
            onShowToast={showToast}
          />
        )}

        {/* Notifications Modal */}
        {showNotifications && (
          <NotificationModal
            state={state}
            onUpdateState={updateState}
            onClose={() => setShowNotifications(false)}
            onNavigate={(tab) => {
              handleNavigate(tab);
              setShowNotifications(false);
            }}
            onOpenAdminUsers={() => setShowAdminUsers(true)}
            onShowToast={showToast}
          />
        )}

        {/* Global Confirmation Modal */}
        {confirmModalConfig && (
          <ConfirmModal
            key={confirmModalConfig.message}
            message={confirmModalConfig.message}
            confirmWord={confirmModalConfig.confirmWord}
            lang="pt"
            onConfirm={() => {
              confirmModalConfig.onConfirm();
              setConfirmModalConfig(null);
            }}
            onCancel={() => setConfirmModalConfig(null)}
          />
        )}

        {/* Floating Toast Notification */}
        {toastMessage && (
          <div className="ui-card fixed bottom-20 sm:bottom-24 left-1/2 -translate-x-1/2 z-[999999] text-ui-text px-5 py-3 text-sm animate-in fade-in slide-in-from-bottom-5 flex items-center gap-2.5 max-w-[90vw] text-center">
            <Icon name="ball" className="h-4 w-4 shrink-0 text-ui-brand" />
            <span>{toastMessage}</span>
          </div>
        )}
      </div>
    </CloudSyncContext.Provider>
  );
}
