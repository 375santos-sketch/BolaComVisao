import {
  Query,
  QuerySnapshot,
  collection,
  doc,
  getDoc,
  onSnapshot,
  query,
  setDoc,
  where,
  writeBatch,
  Unsubscribe
} from 'firebase/firestore';
import { db, auth, isQuotaExceededError, markQuotaExhausted, getFirestoreQuotaState } from './firebase';
import type { CloudSyncResult } from './firebase';
import { AppState } from '../types';
import { initialDefaultState } from '../lib/storage';
import {
  CloudRecord,
  LocalRecord,
  RecordKind,
  SyncedHashes,
  CLUB_DOC_ID,
  extractRecords,
  assembleState,
  mergeRecords,
  pendingRecordIds,
  buildCloudWrite,
  toPlainData,
  setSynced,
  isRecordKey,
  CLUB_LIBRARY_KIND,
  hashData
} from '../lib/recordSync';
import { PRIVATE_KINDS, PrivateKind, extractPrivateRecords } from '../lib/privateRecords';
import { legacySyncedKey, syncedKeyFor } from '../lib/deviceCache';
import { isSuspiciousMassDelete } from '../lib/destructiveActions';

/**
 * Cloud storage of a club, one Firestore document per record (club_workspace/{club}/records/{docId}).
 *
 * Modes, per club workspace:
 * - "legacy": the whole club lives in club_workspace/{club} (one document, 1 MB limit). Used until migrated,
 *   or while the Firestore rules for the records sub-collection are not published.
 * - "records": the records sub-collection holds the data. The "club" record is written LAST during the
 *   migration, so its presence means the migration completed. The legacy document is never modified again and
 *   stays as a backup (deleting records/club in the console falls back to it).
 */

type CloudMode = 'unknown' | 'legacy' | 'records';

const RECORD_KINDS: RecordKind[] = [
  'club',
  'player',
  'match',
  'training',
  'schedule',
  'message',
  'scouting',
  'exercise',
  'setpiece',
  'tacticplay',
  'teamphoto',
  'report',
  'teamconfig',
  'challenge',
  'mission',
  'assignment',
  'clubchallenge'
];
const MAX_BATCH_WRITES = 400;
const MAX_BATCH_BYTES = 4_000_000;
// A save that would delete more than 20 records and more than half of the club's records is treated as a broken
// load: see isSuspiciousMassDelete (lib/destructiveActions.ts).

const modeByWorkspace = new Map<string, CloudMode>();
const remoteByWorkspace = new Map<string, Map<string, CloudRecord>>();

const cleanWorkspaceId = (ws?: string | null) => (ws && ws.trim() ? ws.trim() : 'main');
const recordsCollection = (ws: string) => collection(db, 'club_workspace', ws, 'records');

// ---------- F2.2: team scope ----------
// A member who only works with some teams (organizations/{org}/members/{uid}.teamIds without '*') reads and
// writes ONLY those teams' records. The club record is read but never written by them (only who manages the club
// writes it), and the records of other teams are never touched nor taken for deleted. null = every team (as before).

const CLUB_RECORD_TEAM = '_club';
const IN_LIMIT = 30; // Firestore "in" queries take at most 30 values
const scopeByWorkspace = new Map<string, Set<string> | null>();

/** Sets the teams this device works with in a club (null = all teams). Called before subscribing. */
export function setTeamScope(workspaceId: string | null | undefined, teamIds: string[] | null): void {
  const ws = cleanWorkspaceId(workspaceId);
  scopeByWorkspace.set(ws, teamIds ? new Set(teamIds.filter((t) => t && t !== '*')) : null);
}
export const getTeamScope = (workspaceId?: string | null): Set<string> | null =>
  scopeByWorkspace.get(cleanWorkspaceId(workspaceId)) ?? null;

/** The queries that read this device's records: the whole collection, or only its teams plus the club record. */
function recordQueries(ws: string): Query[] {
  const scope = getTeamScope(ws);
  if (!scope) return [recordsCollection(ws)];
  const ids = [...scope, CLUB_RECORD_TEAM];
  const out: Query[] = [];
  for (let i = 0; i < ids.length; i += IN_LIMIT) {
    out.push(query(recordsCollection(ws), where('teamId', 'in', ids.slice(i, i + IN_LIMIT))));
  }
  return out;
}

/** The team of a record id ("kind__team__entity"), from the cloud copy when known. */
function teamOfRecordId(id: string, remote: Map<string, CloudRecord>): string {
  return remote.get(id)?.teamId ?? (id === CLUB_DOC_ID ? CLUB_RECORD_TEAM : id.split('__')[1] || '');
}

// VJ3 — The club library of Visão de Jogo: who publishes (owner, admin, director, an allowed coordinator, or a club
// that is not an organization yet) writes any of its sessions; the others only their own proposals (draft or review).
// The same as the rules, so that a change the rules would refuse is never sent (it would stop the whole save).
const libraryPublisherByWorkspace = new Map<string, boolean>();
const PROPOSAL_STATES = ['rascunho', 'revisao'];

export function setLibraryPublisher(workspaceId: string | null | undefined, publishes: boolean): void {
  libraryPublisherByWorkspace.set(cleanWorkspaceId(workspaceId), publishes);
}
const publishesLibraryIn = (ws: string) => libraryPublisherByWorkspace.get(ws) !== false;
const isClubLibraryId = (id: string) => id.startsWith(`${CLUB_LIBRARY_KIND}__`);

function mayWriteLibraryRecord(ws: string, r: LocalRecord, cloud: CloudRecord | undefined): boolean {
  if (publishesLibraryIn(ws)) return true;
  const me = auth.currentUser?.uid;
  const ownProposal = (d: Record<string, unknown> | undefined) =>
    !!d && PROPOSAL_STATES.includes(String(d.status)) && d.authorUid === me;
  return !!me && ownProposal(r.data) && (!cloud || (!cloud.deleted && ownProposal(cloud.data)));
}

/**
 * This device's records as they may be written: with a team scope, only its teams' records, and the club record
 * replaced by the cloud's (so it is never written from here). A session of the club library it may not change is
 * replaced by the cloud's too.
 */
function writableLocal(ws: string, local: Map<string, LocalRecord>, remote: Map<string, CloudRecord>) {
  const scope = getTeamScope(ws);
  const out = new Map<string, LocalRecord>();
  local.forEach((r, id) => {
    if (r.kind === CLUB_LIBRARY_KIND) {
      const cloud = remote.get(id);
      if (mayWriteLibraryRecord(ws, r, cloud)) out.set(id, r);
      else if (cloud && !cloud.deleted) out.set(id, cloud);
      return;
    }
    if (!scope || (id !== CLUB_DOC_ID && scope.has(r.teamId))) out.set(id, r);
  });
  const club = remote.get(CLUB_DOC_ID);
  if (scope && club) out.set(CLUB_DOC_ID, club);
  return out;
}

// ---------- Reading once ----------
// Opening the app loads the club (this read) and then listens to it (subscribeToClubCloud). Firestore charges every
// document a NEW query returns, so loading with getDocs and then listening read everything twice. Loading through a
// listener that stays open for a little while lets the listener that follows share it: Firestore keeps ONE query for
// identical queries in the same app, so the documents are read once.

const KEEP_LISTENING_MS = 120_000;
const FIRST_ANSWER_TIMEOUT_MS = 30_000;

/** The server's answer to a query, through a listener kept open for a while so the next listener reuses it. */
export function readKeepingListen(q: Query): Promise<QuerySnapshot> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let unsubscribe: Unsubscribe = () => {};
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      unsubscribe();
      reject(Object.assign(new Error('Sem resposta do servidor.'), { code: 'unavailable' }));
    }, FIRST_ANSWER_TIMEOUT_MS);
    unsubscribe = onSnapshot(
      q,
      // Also told when the server only confirms what the app already had (otherwise that answer never arrives)
      { includeMetadataChanges: true },
      (snap) => {
        if (settled || snap.metadata.fromCache) return; // wait for the server's answer, as getDocs did
        settled = true;
        clearTimeout(timer);
        resolve(snap);
        setTimeout(() => unsubscribe(), KEEP_LISTENING_MS);
      },
      (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

export function getCloudMode(workspaceId?: string | null): CloudMode {
  return modeByWorkspace.get(cleanWorkspaceId(workspaceId)) || 'unknown';
}

// ---------- Synced hashes (per device, per club) ----------

// F1.4: per account AND club (two accounts on the same device never share what they know to be in the cloud).
// An old device reads the old per-club key once and moves it.
const syncedKey = (ws: string) => syncedKeyFor(auth.currentUser?.uid || 'sem-sessao', ws);

function loadSyncedHashes(ws: string): SyncedHashes | null {
  try {
    const raw = localStorage.getItem(syncedKey(ws)) ?? localStorage.getItem(legacySyncedKey(ws));
    return raw ? (JSON.parse(raw) as SyncedHashes) : null;
  } catch {
    return null;
  }
}

function saveSyncedHashes(ws: string, hashes: SyncedHashes) {
  try {
    localStorage.setItem(syncedKey(ws), JSON.stringify(hashes));
    localStorage.removeItem(legacySyncedKey(ws));
  } catch {
    // Storage full/unavailable: the next merge simply re-derives the baseline.
  }
}

// ---------- Reading ----------

function parseRecord(data: Record<string, unknown> | undefined): CloudRecord | null {
  if (!data || !RECORD_KINDS.includes(data.kind as RecordKind)) return null;
  if (typeof data.teamId !== 'string' || typeof data.entityId !== 'string') return null;
  return {
    kind: data.kind as RecordKind,
    teamId: data.teamId,
    entityId: data.entityId,
    data: (data.data as Record<string, unknown>) || {},
    updatedAt: typeof data.updatedAt === 'number' ? data.updatedAt : 0,
    updatedBy: typeof data.updatedBy === 'string' ? data.updatedBy : undefined,
    deleted: data.deleted === true
  };
}

const hasClubRecord = (records: Map<string, CloudRecord>) => {
  const club = records.get(CLUB_DOC_ID);
  return Boolean(club && !club.deleted);
};

const liveRecords = (records: Map<string, CloudRecord>): Map<string, LocalRecord> =>
  new Map([...records].filter(([, r]) => !r.deleted));

const isPermissionDenied = (err: unknown) => (err as { code?: string })?.code === 'permission-denied';

/** Mode of a club workspace, asking Firestore when not known yet. */
export async function resolveCloudMode(workspaceId?: string | null): Promise<CloudMode> {
  const ws = cleanWorkspaceId(workspaceId);
  const known = modeByWorkspace.get(ws);
  if (known && known !== 'unknown') return known;
  try {
    const snap = await getDoc(doc(db, 'club_workspace', ws, 'records', CLUB_DOC_ID));
    const mode: CloudMode = snap.exists() && snap.data()?.deleted !== true ? 'records' : 'legacy';
    modeByWorkspace.set(ws, mode);
    return mode;
  } catch (err) {
    if (isQuotaExceededError(err)) markQuotaExhausted(15);
    // Rules for records not published (permission denied) or offline: behave as before.
    return 'legacy';
  }
}

/** Club state assembled from the records sub-collection, or null when the club is not in records mode. */
export async function loadClubStateFromRecords(workspaceId?: string | null): Promise<AppState | null> {
  const ws = cleanWorkspaceId(workspaceId);
  try {
    const records = new Map<string, CloudRecord>();
    for (const q of recordQueries(ws)) {
      const snap = await readKeepingListen(q);
      snap.forEach((d) => {
        const r = parseRecord(d.data());
        if (r) records.set(d.id, r);
      });
    }
    if (!hasClubRecord(records)) {
      modeByWorkspace.set(ws, 'legacy');
      return null;
    }
    modeByWorkspace.set(ws, 'records');
    remoteByWorkspace.set(ws, records);
    return assembleState(liveRecords(records), { ...initialDefaultState, teams: [] }, getTeamScope(ws));
  } catch (err) {
    if (isQuotaExceededError(err)) markQuotaExhausted(15);
    return null;
  }
}

// ---------- Writing ----------

/**
 * Sends this device's changed records (and tombstones for deleted ones) to the cloud. Only records that differ
 * from the last synced version are written; the club record is always written last.
 */
export async function pushClubRecords(
  workspaceId: string | null | undefined,
  state: AppState,
  options: { authorId?: string; allowMassDelete?: boolean; migrating?: boolean } = {}
): Promise<CloudSyncResult> {
  const ws = cleanWorkspaceId(workspaceId);
  if (!auth.currentUser) return { success: false, message: 'Autenticação necessária para guardar na Nuvem.' };
  if (getFirestoreQuotaState().isExhausted) {
    return { success: false, isQuotaExceeded: true, message: 'Quota diária gratuita do Firebase atingida.' };
  }

  const synced = options.migrating ? {} : loadSyncedHashes(ws) || {};
  const remote = options.migrating ? new Map<string, CloudRecord>() : remoteByWorkspace.get(ws) || new Map();
  // F2.2: with a team scope, only this device's teams are written (never the club record nor other teams)
  const local = options.migrating ? extractRecords(state) : writableLocal(ws, extractRecords(state), remote);
  const now = Date.now();
  const author = options.authorId || auth.currentUser.uid;

  let pending = pendingRecordIds(local, synced);
  // F2.2: with a team scope, a record of another team is never deleted from here (e.g. after the access was narrowed)
  const scope = options.migrating ? null : getTeamScope(ws);
  // …and the club record is never sent from a device with a team scope (only who manages the club writes it)
  if (scope) {
    pending = pending.filter(
      (id) => id !== CLUB_DOC_ID && (local.has(id) || isClubLibraryId(id) || scope.has(teamOfRecordId(id, remote)))
    );
  }
  // VJ3: a session of the club library is removed only by who publishes
  if (!options.migrating && !publishesLibraryIn(ws)) {
    pending = pending.filter((id) => local.has(id) || !isClubLibraryId(id));
  }
  const deletions = pending.filter((id) => !local.has(id));
  const entityCount = Object.keys(synced).filter((id) => isRecordKey(id) && id !== CLUB_DOC_ID).length;
  // P0-09: the deletions held back are reported to the app (before, only the console said it)
  let blockedDeletions = 0;
  if (!options.allowMassDelete && isSuspiciousMassDelete(deletions.length, entityCount)) {
    console.warn(`Proteção de dados: ${deletions.length} registos por apagar ignorados (carregamento incompleto?).`);
    blockedDeletions = deletions.length;
    pending = pending.filter((id) => local.has(id));
  }

  const writes = pending
    .map((id) => [id, buildCloudWrite(id, local, remote.get(id), now, author)] as const)
    .filter((w): w is readonly [string, CloudRecord] => w[1] !== null)
    .sort(([a], [b]) => Number(a === CLUB_DOC_ID) - Number(b === CLUB_DOC_ID));

  const nextSynced: SyncedHashes = { ...synced };
  try {
    let batch = writeBatch(db);
    let ops = 0;
    let bytes = 0;
    let inBatch: Array<readonly [string, CloudRecord]> = [];
    const commit = async () => {
      if (ops === 0) return;
      await batch.commit();
      // Committed = confirmed by the server: this is now the cloud version of these records.
      const confirmed = remoteByWorkspace.get(ws) || new Map<string, CloudRecord>();
      inBatch.forEach(([id, rec]) => {
        confirmed.set(id, rec);
        setSynced(nextSynced, id, rec.deleted ? null : rec.data);
      });
      remoteByWorkspace.set(ws, confirmed);
      if (!options.migrating) saveSyncedHashes(ws, nextSynced);
      batch = writeBatch(db);
      ops = 0;
      bytes = 0;
      inBatch = [];
    };

    for (const write of writes) {
      const [id, rec] = write;
      const size = JSON.stringify(rec).length;
      // The club record goes in its own final batch: it marks the end of a migration.
      if (ops > 0 && (ops >= MAX_BATCH_WRITES || bytes + size > MAX_BATCH_BYTES || id === CLUB_DOC_ID)) await commit();
      batch.set(doc(db, 'club_workspace', ws, 'records', id), toPlainData(rec));
      ops++;
      bytes += size;
      inBatch.push(write);
    }
    await commit();

    if (options.migrating) saveSyncedHashes(ws, nextSynced);
    if (writes.some(([id]) => id === CLUB_DOC_ID)) modeByWorkspace.set(ws, 'records');
    return {
      success: true,
      message: `Nuvem atualizada (${writes.length} registos).`,
      ...(blockedDeletions ? { blockedDeletions } : {})
    };
  } catch (err) {
    if (isQuotaExceededError(err)) {
      markQuotaExhausted(15);
      return { success: false, isQuotaExceeded: true, message: 'Quota diária gratuita do Firebase atingida.' };
    }
    if (isPermissionDenied(err)) {
      return { success: false, message: 'Acesso recusado pelo Firestore (regras dos registos por publicar?).' };
    }
    return { success: false, message: (err as Error)?.message || 'Erro ao guardar na nuvem.' };
  }
}

/** One-off migration: uploads every record of the current state; the club record is written last. */
export async function migrateClubToRecords(workspaceId: string | null | undefined, state: AppState, authorId?: string) {
  return pushClubRecords(workspaceId, state, { authorId, migrating: true, allowMassDelete: true });
}

// ---------- Deleted records (recovery) ----------

interface DeletedRecord<T = Record<string, unknown>> {
  data: T;
  deletedAt: number;
  deletedBy?: string;
}

/**
 * Records of a team deleted in the cloud that still carry their last version (newest first). Only available
 * once the club uses per-record storage.
 */
export function getDeletedRecords<T = Record<string, unknown>>(
  workspaceId: string | null | undefined,
  kind: RecordKind,
  teamId: string
): DeletedRecord<T>[] {
  const remote = remoteByWorkspace.get(cleanWorkspaceId(workspaceId));
  if (!remote) return [];
  return [...remote.values()]
    .filter((r) => r.deleted && r.kind === kind && r.teamId === teamId && r.data && Object.keys(r.data).length > 0)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map((r) => ({ data: r.data as T, deletedAt: r.updatedAt, deletedBy: r.updatedBy }));
}

// ---------- Real-time ----------

interface ClubCloudHandlers {
  /** Current state on this device. */
  getLocal: () => AppState;
  /** Replace the state on this device with a merged/cloud version. */
  applyRemote: (state: AppState) => void;
  /** This device has changes the cloud does not have: save them. */
  requestPush: () => void;
  /** This device and the cloud are in sync. */
  onInSync: () => void;
  /** Rules allow records but the club is still in legacy mode: migrate. */
  requestMigration: () => void;
  onError?: (err: Error) => void;
}

interface LegacySnapshot {
  state: AppState;
  updatedAt: number;
}

/**
 * Listens to the legacy document AND the records sub-collection and keeps this device in sync in whichever mode
 * the club is. Waits until the mode is known before touching local data.
 */
export function subscribeToClubCloud(
  workspaceId: string | null | undefined,
  subscribeLegacy: (
    onSnapshot: (state: AppState | null, updatedAt: number) => void,
    onError: (err: Error) => void
  ) => Unsubscribe,
  h: ClubCloudHandlers
): Unsubscribe {
  const ws = cleanWorkspaceId(workspaceId);
  let legacy: LegacySnapshot | null | undefined; // undefined = not loaded yet, null = no legacy document
  let lastAppliedLegacy: LegacySnapshot | null = null;
  let recordsReady = false;
  let recordsBlocked = false;
  let migrationRequested = false;

  const handleLegacy = () => {
    if (legacy === undefined) return;
    if (legacy && legacy !== lastAppliedLegacy) {
      lastAppliedLegacy = legacy;
      const local = h.getLocal();
      if ((local.lastLocalMutationAt || 0) > (legacy.updatedAt || 0)) {
        h.requestPush(); // never let an older cloud copy overwrite newer local edits
      } else {
        h.applyRemote({ ...legacy.state, currentUser: local.currentUser });
        h.onInSync();
      }
    }
    if (!recordsBlocked && !migrationRequested && !getFirestoreQuotaState().isExhausted) {
      migrationRequested = true;
      h.requestMigration();
    }
  };

  const handleRecords = () => {
    const remote = remoteByWorkspace.get(ws) || new Map<string, CloudRecord>();
    let local = h.getLocal();
    let synced = loadSyncedHashes(ws);

    if (!synced) {
      // First time this device sees the club in records mode: use the legacy document (the state the cloud
      // agreed on when the club was migrated) as the baseline, so only real local edits count as changes.
      if (legacy === undefined) return; // wait for it
      if (legacy && (legacy.updatedAt || 0) >= (local.lastLocalMutationAt || 0)) {
        local = { ...legacy.state, currentUser: local.currentUser, lastLocalMutationAt: local.lastLocalMutationAt };
      }
      const baseline: SyncedHashes = {};
      if (legacy) extractRecords(legacy.state).forEach((r, id) => setSynced(baseline, id, r.data));
      synced = baseline;
    }

    const club = remote.get(CLUB_DOC_ID);
    const scope = getTeamScope(ws);
    // F2.2: with a team scope only its teams are known: records of other teams are left exactly as they are
    const knownTeamIds = scope
      ? new Set<string>([...scope, CLUB_RECORD_TEAM])
      : new Set<string>([
          CLUB_RECORD_TEAM,
          ...(local.teams || []).map((t) => t.id),
          ...(((club?.data as Partial<AppState>)?.teams || []) as Array<{ id: string }>).map((t) => t.id)
        ]);
    const result = mergeRecords({
      local: writableLocal(ws, extractRecords(local), remote),
      remote,
      synced,
      knownTeamIds,
      localMutationAt: local.lastLocalMutationAt || 0
    });
    saveSyncedHashes(ws, result.synced);
    if (result.changedLocally || local !== h.getLocal()) h.applyRemote(assembleState(result.records, local, scope));
    if (result.toPush.length > 0) h.requestPush();
    else h.onInSync();
  };

  const evaluate = () => {
    if (!recordsReady && !recordsBlocked) return; // mode not known yet
    if (modeByWorkspace.get(ws) === 'records') handleRecords();
    else handleLegacy();
  };

  // F2.2: a member with a team scope never reads the old single document (it holds every team's data; only who
  // manages the club may read it): it counts as "no legacy document"
  const scoped = Boolean(getTeamScope(ws));
  if (scoped) legacy = null;
  const unsubLegacy = scoped
    ? () => {}
    : subscribeLegacy(
        (state, updatedAt) => {
          legacy = state ? { state, updatedAt } : null;
          evaluate();
        },
        (err) => {
          // F2.3: only who manages the club reads the old single document; for the others it does not exist
          if (isPermissionDenied(err)) {
            legacy = null;
            evaluate();
            return;
          }
          h.onError?.(err);
        }
      );

  // One listener per query (the whole collection, or this device's teams in groups of 30 + the club record); the
  // records of all of them form the cloud copy.
  const queries = recordQueries(ws);
  const perQuery: Array<Map<string, CloudRecord> | null> = queries.map(() => null);
  const unsubs = queries.map((q, index) =>
    onSnapshot(
      q,
      // Also notified when a pending write is confirmed by the server (same data, hasPendingWrites → false).
      { includeMetadataChanges: true },
      (snap) => {
        // Writes still waiting for the server (e.g. offline) show up here immediately; they are not in the cloud
        // yet, so keep the last server version of those documents (otherwise they would look "saved").
        const previous = remoteByWorkspace.get(ws) || new Map<string, CloudRecord>();
        const records = new Map<string, CloudRecord>();
        snap.forEach((d) => {
          if (d.metadata.hasPendingWrites) {
            const confirmed = previous.get(d.id);
            if (confirmed) records.set(d.id, confirmed);
            return;
          }
          const r = parseRecord(d.data());
          if (r) records.set(d.id, r);
        });
        perQuery[index] = records;
        if (perQuery.some((m) => m === null)) return; // wait until every query has answered once
        const all = new Map<string, CloudRecord>();
        perQuery.forEach((m) => m!.forEach((r, id) => all.set(id, r)));
        remoteByWorkspace.set(ws, all);
        modeByWorkspace.set(ws, hasClubRecord(all) ? 'records' : 'legacy');
        recordsReady = true;
        evaluate();
      },
      (err) => {
        if (isQuotaExceededError(err)) markQuotaExhausted(30);
        // Permission denied = rules for the records sub-collection not published yet: keep working as before.
        console.warn(
          `Registos separados indisponíveis (${ws}): ${(err as { code?: string }).code || ''} ${err.message}`
        );
        recordsBlocked = true;
        if (modeByWorkspace.get(ws) !== 'records') modeByWorkspace.set(ws, 'legacy');
        evaluate();
      }
    )
  );

  return () => {
    unsubLegacy();
    unsubs.forEach((u) => u());
  };
}

// ---------- F3.2: the athletes' private records (double writing, phase 0) ----------
// Only in the clubs the platform Administrator switched on (system/dadosPrivados.clubesLigados, off by default).
// The sport profile (records/player) still holds everything and is the source; this keeps the private copies in
// club_workspace/{club}/private up to date from the devices that may write them. Never read here yet, so it costs
// no reads; a refused write never stops the saving of the records (its own batches, after them).

const PRIVATE_TTL = 10 * 60 * 1000;
// clubs: double writing on (F3.4); reading: the app reads the private copies (F3.5, only where writing is on)
let privateSwitch: { at: number; clubs: string[]; reading: string[] } | null = null;

const clubList = (v: unknown) => (Array.isArray(v) ? v.filter((c): c is string => typeof c === 'string') : []);

async function readPrivateSwitch(fresh: boolean) {
  if (!fresh && privateSwitch && Date.now() - privateSwitch.at < PRIVATE_TTL) return privateSwitch;
  const snap = await getDoc(doc(db, 'system', 'dadosPrivados'));
  const data = snap.exists() ? snap.data() : {};
  const clubs = clubList(data?.clubesLigados);
  // Reading needs the copies kept up to date: a club only reads where the double writing is on
  const reading = clubList(data?.clubesLeitura).filter((c) => clubs.includes(c));
  privateSwitch = { at: Date.now(), clubs, reading };
  return privateSwitch;
}

/** The clubs where the private records are kept (read again every 10 minutes). */
export async function privateDataClubs(fresh = false): Promise<string[]> {
  return (await readPrivateSwitch(fresh)).clubs;
}

/** F3.5 — The clubs where the app reads the private records (system/dadosPrivados.clubesLeitura, off by default). */
export async function privateReadClubs(fresh = false): Promise<string[]> {
  return (await readPrivateSwitch(fresh)).reading;
}

/** The platform Administrator switches the private records on or off for a club (off also stops the reading). */
export async function setPrivateDataClub(clubId: string, on: boolean): Promise<string[]> {
  const now = await readPrivateSwitch(true);
  const clubs = on ? [...new Set([...now.clubs, clubId])] : now.clubs.filter((c) => c !== clubId);
  const reading = now.reading.filter((c) => clubs.includes(c));
  await setDoc(doc(db, 'system', 'dadosPrivados'), {
    clubesLigados: clubs,
    clubesLeitura: reading,
    updatedAt: Date.now()
  });
  privateSwitch = { at: Date.now(), clubs, reading };
  return clubs;
}

/** F3.5 — The platform Administrator switches the reading of the private records on or off (needs writing on). */
export async function setPrivateReadClub(clubId: string, on: boolean): Promise<string[]> {
  const now = await readPrivateSwitch(true);
  if (on && !now.clubs.includes(clubId)) throw new Error('Ligue primeiro a cópia separada dos dados privados.');
  const reading = on ? [...new Set([...now.reading, clubId])] : now.reading.filter((c) => c !== clubId);
  await setDoc(doc(db, 'system', 'dadosPrivados'), {
    clubesLigados: now.clubs,
    clubesLeitura: reading,
    updatedAt: Date.now()
  });
  privateSwitch = { at: Date.now(), clubs: now.clubs, reading };
  return reading;
}

/**
 * F3.5 — Listens to the private records of these teams (the rules let a member read only the teams it works with,
 * so the query always names them, in groups of 30). Gives the live records; deleted ones are left out, so the
 * sport profile's values stay for them (see joinPrivateKeepingProfile).
 */
export function subscribeToPrivateRecords(
  workspaceId: string,
  teamIds: string[],
  onChange: (records: Map<string, LocalRecord>) => void
): Unsubscribe {
  const ws = cleanWorkspaceId(workspaceId);
  const ids = [...new Set(teamIds.filter((t) => t && t !== '*'))];
  if (!ids.length) {
    onChange(new Map());
    return () => {};
  }
  const parts: Array<Map<string, LocalRecord> | null> = [];
  const unsubs: Unsubscribe[] = [];
  for (let i = 0; i < ids.length; i += IN_LIMIT) {
    const index = parts.push(null) - 1;
    const q = query(collection(db, 'club_workspace', ws, 'private'), where('teamId', 'in', ids.slice(i, i + IN_LIMIT)));
    unsubs.push(
      onSnapshot(
        q,
        (snap) => {
          const records = new Map<string, LocalRecord>();
          snap.forEach((d) => {
            const r = d.data() as Record<string, unknown>;
            if (r.deleted === true || !PRIVATE_KINDS.includes(r.kind as PrivateKind)) return;
            if (typeof r.teamId !== 'string' || typeof r.entityId !== 'string' || !r.data) return;
            records.set(d.id, {
              kind: r.kind as never,
              teamId: r.teamId,
              entityId: r.entityId,
              data: r.data as Record<string, unknown>
            });
          });
          parts[index] = records;
          if (parts.some((p) => p === null)) return;
          const all = new Map<string, LocalRecord>();
          parts.forEach((p) => p!.forEach((r, id) => all.set(id, r)));
          onChange(all);
        },
        (err) => console.warn('Dados privados: leitura indisponível.', (err as { code?: string }).code || err.message)
      )
    );
  }
  return () => unsubs.forEach((u) => u());
}

const privateSyncedKey = (ws: string) => `bcv_priv_synced_${ws}`;
function loadPrivateSynced(ws: string): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(privateSyncedKey(ws)) || '{}') as Record<string, string>;
  } catch {
    return {};
  }
}
function savePrivateSynced(ws: string, synced: Record<string, string>) {
  try {
    localStorage.setItem(privateSyncedKey(ws), JSON.stringify(synced));
  } catch {
    /* written again next time */
  }
}

/**
 * Writes the private records that changed since this device last wrote them (tombstones for the ones that are now
 * empty or whose athlete or game is gone), only of the kinds this member may write and of the teams it works with.
 */
export async function pushPrivateRecords(
  workspaceId: string | null | undefined,
  state: AppState,
  kinds: PrivateKind[]
): Promise<{ success: boolean; written: number; message?: string }> {
  const ws = cleanWorkspaceId(workspaceId);
  if (!auth.currentUser || kinds.length === 0) return { success: true, written: 0 };
  const scope = getTeamScope(ws);
  const mine = (kind: string, teamId: string) => kinds.includes(kind as PrivateKind) && (!scope || scope.has(teamId));
  const local = new Map([...extractPrivateRecords(state)].filter(([, r]) => mine(r.kind, r.teamId)));
  const synced = loadPrivateSynced(ws);
  const now = Date.now();
  const author = auth.currentUser.uid;
  const writes: Array<[string, Record<string, unknown>, string | null]> = [];
  local.forEach((r, id) => {
    const hash = hashData(r.data);
    if (synced[id] !== hash)
      writes.push([
        id,
        {
          kind: r.kind,
          teamId: r.teamId,
          entityId: r.entityId,
          data: r.data,
          updatedAt: now,
          updatedBy: author,
          deleted: false
        },
        hash
      ]);
  });
  Object.keys(synced).forEach((id) => {
    if (local.has(id)) return;
    const [kind, teamId, ...rest] = id.split('__');
    if (!mine(kind, teamId)) return;
    writes.push([
      id,
      { kind, teamId, entityId: rest.join('__'), data: null, updatedAt: now, updatedBy: author, deleted: true },
      null
    ]);
  });
  const next = { ...synced };
  let written = 0;
  try {
    for (let i = 0; i < writes.length; i += MAX_BATCH_WRITES) {
      const batch = writeBatch(db);
      const part = writes.slice(i, i + MAX_BATCH_WRITES);
      part.forEach(([id, rec]) => batch.set(doc(db, 'club_workspace', ws, 'private', id), toPlainData(rec)));
      await batch.commit();
      part.forEach(([id, , hash]) => (hash ? (next[id] = hash) : delete next[id]));
      written += part.length;
      savePrivateSynced(ws, next);
    }
    return { success: true, written };
  } catch (err) {
    if (isQuotaExceededError(err)) markQuotaExhausted(15);
    return { success: false, written, message: (err as Error)?.message || 'Erro ao guardar os dados privados.' };
  }
}
