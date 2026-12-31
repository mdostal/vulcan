// Typed fetch client for server/index.mjs's HTTP API — one function per
// route that server exposes today (GET/POST /workspaces, GET
// /workspaces/:id, GET /workspaces/:id/status, POST /workspaces/:id/sync,
// GET /workspaces/:id/projects/:owner/:repo/status). Every type below is
// taken directly from that route's actual handler body plus the pure
// functions it calls (lib/workspace.mjs's createWorkspace/getWorkspace/
// computeWorkspaceChecklist, lib/workspace-sync.mjs's syncWorkspaceProjects,
// lib/provision.mjs's probeState) — not guessed.
//
// Base URL: `import.meta.env.VITE_API_URL ?? 'http://127.0.0.1:4200'`,
// matching server/index.mjs's own default PORT (4200) for its `npm run
// dev:server` entrypoint, which binds 127.0.0.1 explicitly (PANT-1316) —
// so the default uses the IPv4 literal, not `localhost` (which may resolve
// to ::1 first). Overridable per-environment via a `.env`'s
// VITE_API_URL, Vite's standard mechanism (see web/src/vite-env.d.ts).

const BASE_URL = (import.meta.env.VITE_API_URL as string | undefined) ?? 'http://127.0.0.1:4200';

// ---------------------------------------------------------------------
// Types — mirroring lib/workspace.mjs's createWorkspace() entry shape and
// computeWorkspaceChecklist()'s return shape exactly.
// ---------------------------------------------------------------------

/** computeWorkspaceChecklist()'s three derived statuses. has_adapters is
 *  set externally (POST /workspaces/:id/sync, via
 *  setWorkspaceChecklistField) to the literal string 'done' on any
 *  successful sync, or defaults to 'missing' — never 'pending-decision' in
 *  practice, but typed the same as the other three fields since nothing
 *  prevents a future write from using that value too. */
export type ChecklistStatus = 'done' | 'missing' | 'pending-decision';

/** GET /workspaces/:id/status's response body — computeWorkspaceChecklist()'s
 *  return value verbatim (lib/workspace.mjs). */
export interface Checklist {
  has_metadata: ChecklistStatus;
  has_branding: ChecklistStatus;
  has_vision: ChecklistStatus;
  has_adapters: ChecklistStatus;
}

export interface WorkspaceMetadata {
  description: string;
  created_at: string;
}

export interface WorkspaceBranding {
  logo_ref: string | null;
  primary_color: string | null;
}

export interface WorkspaceVision {
  goal: string;
  audience: string;
  expected_scale: string;
  pain_points: string;
}

/** A workspace entry as returned by GET /workspaces, GET /workspaces/:id,
 *  and POST /workspaces (201) — lib/workspace.mjs's createWorkspace()/
 *  getWorkspace() entry shape verbatim. */
export interface Workspace {
  id: string;
  name: string;
  metadata: WorkspaceMetadata;
  branding: WorkspaceBranding;
  vision: WorkspaceVision;
  projects: string[];
  checklist: Checklist;
}

/** One project's outcome from POST /workspaces/:id/sync's response array —
 *  lib/workspace-sync.mjs's syncWorkspaceProjects() return shape verbatim:
 *  Array<{repoSlug, ok, result?, error?}>. */
export interface SyncResult {
  repoSlug: string;
  ok: boolean;
  result?: unknown;
  error?: string;
}

/** GET /workspaces/:id/projects/:owner/:repo/status's response body —
 *  lib/provision.mjs's probeState() return shape verbatim (its one `return
 *  {...}` statement, see that function's body). */
export interface ProjectStatus {
  slug: string;
  repo: string;
  local: string;
  metaFile: string;
  repoExists: boolean;
  hasDefaultBranch: boolean;
  hasDevBranch: boolean;
  hasBranchPolicy: boolean;
  hasLocalCheckout: boolean;
  hasVisionScaffold: boolean;
  inMulticaRegistry: boolean;
  inMeta: boolean;
  metaEntry: unknown;
  hasBranding: boolean;
  brandingStatus: string;
  pantheonLinkPath: string | null;
  hasPantheonLink: boolean;
  hasPantheonLinkConflict: boolean;
  hasGodsYamlEntry: boolean;
  hasMulticaProject: boolean;
  hasDispatchAgent: boolean;
  hasMnemosyneScope: boolean;
}

/** Every non-2xx route in server/index.mjs replies `{ error: string }`
 *  (its own setErrorHandler, and every route's explicit 400/404 replies). */
interface ErrorBody {
  error?: string;
}

// ---------------------------------------------------------------------
// hive.config.yaml types — GET/PATCH /config's shape (server/index.mjs).
// PATCH does a SHALLOW merge of the request body into the file's TOP-LEVEL
// keys only (`{ ...current, ...body }`): each top-level key's value is
// replaced WHOLESALE by whatever the body provides for it, never
// recursively merged into that key's own nested fields. So a caller that
// wants to change one nested field (e.g. developer.pr_style) without
// clobbering its siblings (commit_granularity, review_depth, notes) must
// send the WHOLE `developer` object back as the `developer` key — not just
// `{developer: {pr_style: next}}`. See Config.tsx for how this is honored.
//
// Fields below are typed loosely around hive.config.yaml's actual current
// top-level keys in this repo (see that file at the repo root) — a
// reasonably-typed shape, not exhaustive validation for keys nothing reads
// yet (e.g. meta_team). All fields are optional since GET /config on a
// freshly-created file (or one missing some blocks) has no guarantee every
// key is present.
// ---------------------------------------------------------------------

export interface HiveConfigMetrics {
  enabled?: boolean;
}

export interface HiveConfigExecution {
  default_methodology?: string;
}

export interface HiveConfigDeveloper {
  pr_style?: string;
  commit_granularity?: string;
  review_depth?: string;
  notes?: string | null;
}

export interface HiveConfigPlanning {
  collaborative_review?: boolean;
}

export interface HiveConfigPaths {
  state_dir?: string;
}

/** GET/PATCH /config's response body — yaml.load()'d hive.config.yaml
 *  verbatim (server/index.mjs). The index signature lets unknown top-level
 *  keys (e.g. meta_team, or anything a future story adds) round-trip
 *  through getConfig()/patchConfig() without being typed out here. */
export interface HiveConfig {
  metrics?: HiveConfigMetrics;
  execution?: HiveConfigExecution;
  developer?: HiveConfigDeveloper;
  planning?: HiveConfigPlanning;
  paths?: HiveConfigPaths;
  [key: string]: unknown;
}

// ---------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------

async function errorMessage(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as ErrorBody;
    if (body && typeof body.error === 'string') return body.error;
  } catch {
    /* non-JSON (or empty) error body — fall through to the plain status */
  }
  return `HTTP ${res.status}`;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE_URL}${path}`, init);
  if (!res.ok) {
    throw new Error(await errorMessage(res));
  }
  return (await res.json()) as T;
}

const JSON_HEADERS = { 'Content-Type': 'application/json' };

// ---------------------------------------------------------------------
// One function per server/index.mjs route
// ---------------------------------------------------------------------

/** GET /workspaces */
export async function listWorkspaces(): Promise<Workspace[]> {
  return request<Workspace[]>('/workspaces');
}

/** POST /workspaces — body {id, name, description?}, matching the route's
 *  own `const { id, name, description } = body` destructure. `description`
 *  is only included in the request body when provided (the server itself
 *  falls back to `description || ''` either way). */
export async function createWorkspace(
  id: string,
  name: string,
  description?: string
): Promise<Workspace> {
  return request<Workspace>('/workspaces', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ id, name, ...(description !== undefined ? { description } : {}) })
  });
}

/** GET /workspaces/:id — the server replies 404 with `{error}` for an
 *  unknown id; this resolves to `null` rather than throwing, per this
 *  story's explicit contract. Any OTHER non-2xx response still throws. */
export async function getWorkspace(id: string): Promise<Workspace | null> {
  const res = await fetch(`${BASE_URL}/workspaces/${encodeURIComponent(id)}`);
  if (res.status === 404) {
    return null;
  }
  if (!res.ok) {
    throw new Error(await errorMessage(res));
  }
  return (await res.json()) as Workspace;
}

/** GET /workspaces/:id/status */
export async function getWorkspaceStatus(id: string): Promise<Checklist> {
  return request<Checklist>(`/workspaces/${encodeURIComponent(id)}/status`);
}

/** POST /workspaces/:id/sync — body {adapter, pantheonHome?, workspace?},
 *  matching the route's own `const { adapter, pantheonHome, workspace } =
 *  body` destructure (only present `extra` fields are sent — the server
 *  itself only forwards pantheonHome/workspace when truthy). */
export async function syncWorkspace(
  id: string,
  adapter: string,
  extra?: { pantheonHome?: string; workspace?: string }
): Promise<SyncResult[]> {
  return request<SyncResult[]>(`/workspaces/${encodeURIComponent(id)}/sync`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ adapter, ...extra })
  });
}

/** PATCH /workspaces/:id — body `{metadata?, branding?, vision?}`, handed
 *  verbatim to the route (server/index.mjs's app.patch('/workspaces/:id', ...)
 *  passes request.body straight through to lib/workspace.mjs's
 *  patchWorkspace()). Each present sub-object (metadata/branding/vision) is
 *  SHALLOW-MERGED onto the existing one field-by-field — unspecified fields
 *  on that sub-object, and any omitted sub-object entirely, are left
 *  untouched (patchWorkspace()'s own `{ ...existing, ...patch }` merge).
 *  `projects`/`checklist` are never touchable through this route. Returns
 *  the full updated Workspace (the route's 200 body, getWorkspace() on the
 *  patched manifest) — same shape as GET /workspaces/:id. */
export async function patchWorkspace(
  id: string,
  updates: {
    metadata?: Partial<WorkspaceMetadata>;
    branding?: Partial<WorkspaceBranding>;
    vision?: Partial<WorkspaceVision>;
  }
): Promise<Workspace> {
  return request<Workspace>(`/workspaces/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: JSON_HEADERS,
    body: JSON.stringify(updates)
  });
}

/** GET /workspaces/:id/projects/:owner/:repo/status */
export async function getProjectStatus(
  workspaceId: string,
  owner: string,
  repo: string
): Promise<ProjectStatus> {
  return request<ProjectStatus>(
    `/workspaces/${encodeURIComponent(workspaceId)}/projects/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/status`
  );
}

/** GET /config — the server replies 404 with `{error}` when hive.config.yaml
 *  doesn't exist yet; this resolves to `null` rather than throwing, mirroring
 *  getWorkspace()'s own null-on-404 contract above (a genuinely missing
 *  resource, not an error the caller needs a message for). Any OTHER
 *  non-2xx response still throws. On success the server's own `yaml.load(text)
 *  || {}` means the body is never null, just possibly `{}`. */
export async function getConfig(): Promise<HiveConfig | null> {
  const res = await fetch(`${BASE_URL}/config`);
  if (res.status === 404) {
    return null;
  }
  if (!res.ok) {
    throw new Error(await errorMessage(res));
  }
  return (await res.json()) as HiveConfig;
}

/** PATCH /config — body handed verbatim to the route, which shallow-merges
 *  it onto hive.config.yaml's existing top-level keys (see HiveConfig's
 *  header comment above for the "send the whole sub-object" subtlety this
 *  implies for nested fields). Returns the full updated config (the route's
 *  200 body) — same shape as GET /config. */
export async function patchConfig(updates: Partial<HiveConfig>): Promise<HiveConfig> {
  return request<HiveConfig>('/config', {
    method: 'PATCH',
    headers: JSON_HEADERS,
    body: JSON.stringify(updates)
  });
}

/** GET /config/source's body (vs-22): the repo hive.config.yaml belongs to
 *  (owner/repo from its git remote, or its folder's name), the file's full
 *  path, and whether the file is there. */
export interface ConfigSource {
  repo: string;
  path: string;
  /** The path as the screen shows it, `~` for the home folder (vs-20). */
  shown_path?: string;
  exists: boolean;
}

/** GET /config/source */
export async function getConfigSource(): Promise<ConfigSource> {
  return request<ConfigSource>('/config/source');
}

/** One row of GET /workspaces/:id/projects/summary (vs-22): how many of the
 *  15 checklist points of a project are in place (lib/project-checklist.mjs),
 *  or why it could not be checked. */
export interface ProjectSummary {
  slug: string;
  inPlace?: number;
  total?: number;
  error?: string;
}

/** GET /workspaces/:id/projects/summary */
export async function getProjectSummary(workspaceId: string): Promise<ProjectSummary[]> {
  return request<ProjectSummary[]>(`/workspaces/${encodeURIComponent(workspaceId)}/projects/summary`);
}

// ---------------------------------------------------------------------
// Settings (vs-13) — server/settings-routes.mjs (vs-12). The screen draws
// every layer, label, choice list and strictness value from GET /settings;
// nothing here keeps its own copy of the layers.
// ---------------------------------------------------------------------

export type Strictness = 'required' | 'preferred' | 'allowed' | 'off';

/** lib/settings.mjs's layerRow(): one layer. `open` is "not chosen yet". */
export interface SettingsLayer {
  layer: string;
  title: string;
  open: boolean;
  choice: string | null;
  strictness: Strictness | null;
  why: string | null;
  details: Record<string, string | boolean> | null;
  source: string;
}

/** PANT-4053: the plain words for one choice, source or detail value. */
export interface ChoiceWords {
  label: string;
  about?: string;
}

export interface SettingsDetailSpec {
  type: 'enum' | 'boolean';
  /** PANT-4053; absent from an older server. */
  label?: string;
  values: string[] | null;
  labels?: Record<string, ChoiceWords> | null;
  repo_may_override: boolean;
}

/** settings-routes.mjs's layerOptions(): what a layer may hold. */
export interface SettingsLayerOptions {
  layer: string;
  title: string;
  /** PANT-4053: the one line shown under the title; absent from an older server. */
  about?: string;
  keyless: boolean;
  choices: string[] | null;
  sources: string[] | null;
  /** PANT-4053: words for each choice (or source) id; absent from an older server. */
  labels?: Record<string, ChoiceWords>;
  strictness: Strictness[];
  details: Record<string, SettingsDetailSpec> | null;
}

export interface SettingsCounts {
  layers: number;
  chosen: number;
  open: number;
  by_strictness: Record<Strictness, number>;
}

/** GET /settings's body, plus the ETag a PATCH must send back as If-Match. */
export interface Settings {
  path: string;
  /** The path as the screen shows it, `~` for the home folder (vs-20). */
  shown_path?: string;
  exists: boolean;
  writable: boolean;
  source: string;
  base: string | null;
  schema_version: number;
  sha256: string | null;
  layers: SettingsLayer[];
  options: SettingsLayerOptions[];
  counts: SettingsCounts;
  /** vs-21: absent from an older server; read it as the maker. */
  app?: AppSettings;
  etag: string | null;
}

/** One layer change: only the fields that changed. `not_chosen: true` clears the layer. */
export interface SettingsLayerChange {
  choice?: string;
  strictness?: Strictness;
  why?: string;
  source?: string;
  refs?: string[];
  details?: Record<string, string | boolean>;
  not_chosen?: true;
  confirm_weaken?: string;
}

export interface SettingsPatchResult {
  layer: string;
  changed: boolean;
  weakened_required?: boolean;
  row: SettingsLayer;
  etag: string | null;
}

/** A settings route's refusal: `{errors: [{path, rule, message}]}`, with the HTTP status kept. */
export interface SettingsProblem {
  path: string;
  rule: string;
  message: string;
}

export class SettingsError extends Error {
  constructor(
    readonly status: number,
    readonly problems: SettingsProblem[]
  ) {
    super(problems.map((p) => p.message).join('; ') || `HTTP ${status}`);
    this.name = 'SettingsError';
  }
}

// S-22: writes carry the bearer token from $VULCAN_HOME/server-token. A web
// page cannot read that file, so the owner pastes it once when the server
// asks; it lives in this module's memory only, never in storage.
let settingsToken: string | null = null;

export function setSettingsToken(token: string | null): void {
  settingsToken = token && token.trim() ? token.trim() : null;
}

export function hasSettingsToken(): boolean {
  return settingsToken !== null;
}

async function settingsError(res: Response): Promise<SettingsError> {
  let problems: SettingsProblem[] = [];
  try {
    const body = (await res.json()) as { errors?: SettingsProblem[]; error?: string };
    if (Array.isArray(body?.errors)) problems = body.errors;
    else if (typeof body?.error === 'string') problems = [{ path: '', rule: 'error', message: body.error }];
  } catch {
    /* no JSON body: the status alone */
  }
  return new SettingsError(res.status, problems);
}

/** GET /settings. The ETag header, or the body's sha256 when the header can't be read. */
export async function getSettings(): Promise<Settings> {
  const res = await fetch(`${BASE_URL}/settings`);
  if (!res.ok) throw await settingsError(res);
  const body = (await res.json()) as Omit<Settings, 'etag'>;
  const etag = res.headers.get('ETag') ?? (body.sha256 ? `"${body.sha256}"` : null);
  return { ...body, etag };
}

/** PATCH /settings/layers/:layer with If-Match (S-26) and the bearer token (S-22). */
export async function patchSettingsLayer(
  layer: string,
  change: SettingsLayerChange,
  ifMatch: string
): Promise<SettingsPatchResult> {
  const headers: Record<string, string> = { ...JSON_HEADERS, 'If-Match': ifMatch };
  if (settingsToken) headers.Authorization = `Bearer ${settingsToken}`;
  const res = await fetch(`${BASE_URL}/settings/layers/${encodeURIComponent(layer)}`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify(change)
  });
  if (!res.ok) throw await settingsError(res);
  const body = (await res.json()) as Omit<SettingsPatchResult, 'etag'>;
  return { ...body, etag: res.headers.get('ETag') };
}

// App icon (vs-21) — GET/PATCH /settings/app. The owner's own preference for
// the app, kept beside the layers in the settings file but never a rule.
export type AppIconName = 'maker' | 'furnace';
export const APP_ICON_NAMES: readonly AppIconName[] = ['maker', 'furnace'];

export interface AppSettings {
  icon: AppIconName;
  icons: AppIconName[];
}

export interface AppIconPatchResult extends AppSettings {
  changed: boolean;
  sha256: string;
  etag: string | null;
}

/** GET /settings/app. Anything the screen can't use reads as the maker. */
export async function getAppSettings(): Promise<AppSettings> {
  const res = await fetch(`${BASE_URL}/settings/app`);
  if (!res.ok) throw await settingsError(res);
  const body = (await res.json()) as Partial<AppSettings>;
  const icon = APP_ICON_NAMES.includes(body.icon as AppIconName) ? (body.icon as AppIconName) : 'maker';
  return { icon, icons: [...APP_ICON_NAMES] };
}

/** PATCH /settings/app {icon} with If-Match (S-26) and the bearer token (S-22). */
export async function patchAppIcon(icon: AppIconName, ifMatch: string): Promise<AppIconPatchResult> {
  const headers: Record<string, string> = { ...JSON_HEADERS, 'If-Match': ifMatch };
  if (settingsToken) headers.Authorization = `Bearer ${settingsToken}`;
  const res = await fetch(`${BASE_URL}/settings/app`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ icon })
  });
  if (!res.ok) throw await settingsError(res);
  const body = (await res.json()) as Omit<AppIconPatchResult, 'etag'>;
  return { ...body, etag: res.headers.get('ETag') };
}

// ---------------------------------------------------------------------
// First-run setup (vs-14): the two shipped sets and the walk's one write.
// ---------------------------------------------------------------------

/** One layer record as a set (or the owner file) holds it. `{not_chosen: true}` is an open layer. */
export interface SettingsRecord {
  choice?: string;
  source?: string;
  refs?: string[];
  strictness?: Strictness;
  why?: string;
  details?: Record<string, string | boolean>;
  not_chosen?: true;
}

/** One walk step from GET /settings/sets: the set's record for the layer, in CLI order. */
export interface SettingsSetStep {
  layer: string;
  title: string;
  open: boolean;
  record: SettingsRecord;
}

/** A shipped set: its description is the set file's own header, so the app keeps no copy. */
export interface SettingsSet {
  name: string;
  description: string;
  counts: { layers: number; chosen: number; open: number };
  steps: SettingsSetStep[];
}

/** GET /settings/sets */
export async function getSettingsSets(): Promise<SettingsSet[]> {
  const res = await fetch(`${BASE_URL}/settings/sets`);
  if (!res.ok) throw await settingsError(res);
  return ((await res.json()) as { sets: SettingsSet[] }).sets;
}

export interface SettingsInitResult {
  path: string;
  base: string;
  sha256: string;
  layers: SettingsLayer[];
}

/** POST /settings/init with the bearer token (S-22): every layer's record, written once. */
export async function postSettingsInit(set: string, layers: Record<string, SettingsRecord>): Promise<SettingsInitResult> {
  const headers: Record<string, string> = { ...JSON_HEADERS };
  if (settingsToken) headers.Authorization = `Bearer ${settingsToken}`;
  const res = await fetch(`${BASE_URL}/settings/init`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ set, layers })
  });
  if (!res.ok) throw await settingsError(res);
  return (await res.json()) as SettingsInitResult;
}

// ---------------------------------------------------------------------
// Repo differences (vs-15) — GET /settings/differences
// (server/settings-routes.mjs): lib/working-branch.mjs's settingsDifferences()
// report plus per-layer counts. Read-only: nothing here writes a repo
// override or accepts a deviation (that stays `vulcan settings
// accept-deviation`, B8/S-25).
// ---------------------------------------------------------------------

/** lib/settings.mjs's resolveRepoOverride() row: one override entry. A
 *  refused file gives one row with `layer: null` and the refusal in `status`. */
export interface SettingsDifferenceRow {
  layer: string | null;
  owner: string | null;
  repo: string | null;
  strictness: Strictness | 'open' | null;
  reason: string | null;
  status: string;
  /** accepted: the owner accepted this reason; waiting: a reason waits on
   *  accept-deviation; missing: no reason; given: nothing waits on it. */
  reason_state?: 'given' | 'missing' | 'waiting' | 'accepted';
  /** On an accepted deviation: the owner file's accepted_at (ISO 8601). */
  accepted_at?: string;
}

/** A maintain-shaped finding; `advisory` absent means it blocks. */
export interface SettingsDifferenceFinding {
  check: string;
  expected: string;
  actual: string;
  fixable: boolean;
  advisory?: boolean;
  detail: string;
}

/** One repo in the report. `error` is set when its override couldn't be read. */
export interface SettingsDifferenceRepo {
  slug: string;
  ref?: string;
  commit_sha?: string;
  error?: string;
  rows: SettingsDifferenceRow[];
  findings?: SettingsDifferenceFinding[];
  /** The repo's rule file against Vulcan's render (lib/known-outputs.mjs);
   *  `repo_owned` means the repo wrote it and Vulcan leaves it. */
  rule_file?: { path: string; state: 'missing' | 'current' | 'drifted' | 'repo_owned' };
  /** The choice (a keyless layer's source) each layer uses in this repo; null
   *  for an open layer. Absent when the repo's override couldn't be read. */
  choices?: Record<string, string | null>;
}

/** The header's numbers (lib/working-branch.mjs differenceTotals()). */
export interface SettingsDifferenceTotals {
  checked: number;
  follow: number;
  differ: number;
  block: number;
  unread: number;
}

/** Per layer id, how many repos use each choice (the walk's fleet hint). */
export type SettingsChoiceCounts = Record<string, Record<string, number>>;

export interface SettingsDifferences {
  ok: boolean;
  repos: SettingsDifferenceRepo[];
  totals?: SettingsDifferenceTotals;
  /** Repos that differ, per layer id. */
  counts: Record<string, number>;
  /** Repos that use each choice, per layer id. Repos that couldn't be read are left out. */
  choice_counts?: SettingsChoiceCounts;
}

/** GET /settings/differences. */
export async function getSettingsDifferences(): Promise<SettingsDifferences> {
  const res = await fetch(`${BASE_URL}/settings/differences`);
  if (!res.ok) throw await settingsError(res);
  return (await res.json()) as SettingsDifferences;
}

// PANT-4057: a check runs in the background on the server, one repo at a
// time, and its last report is kept until the server stops. Starting one
// writes nothing.

export interface DifferencesCheck {
  running: boolean;
  /** Repos in the check under way; null when none runs. */
  total: number | null;
  done: number | null;
  current: string | null;
  /** When the last check finished; null if none has since the server started. */
  checked_at: string | null;
  error: string | null;
}

export interface LastDifferences {
  checked_at: string | null;
  report: SettingsDifferences | null;
}

/** POST /settings/differences/check: start a check, or join the one under way. */
export async function startDifferencesCheck(): Promise<DifferencesCheck> {
  const res = await fetch(`${BASE_URL}/settings/differences/check`, { method: 'POST' });
  if (!res.ok) throw await settingsError(res);
  return (await res.json()) as DifferencesCheck;
}

/** GET /settings/differences/check */
export async function getDifferencesCheck(): Promise<DifferencesCheck> {
  const res = await fetch(`${BASE_URL}/settings/differences/check`);
  if (!res.ok) throw await settingsError(res);
  return (await res.json()) as DifferencesCheck;
}

/** GET /settings/differences/last: the last report, without checking again. */
export async function getLastDifferences(): Promise<LastDifferences> {
  const res = await fetch(`${BASE_URL}/settings/differences/last`);
  if (!res.ok) throw await settingsError(res);
  return (await res.json()) as LastDifferences;
}
