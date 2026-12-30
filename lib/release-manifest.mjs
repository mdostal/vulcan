// The self-update standard's two formats (vulcan#64, PANT-4436, story su-01):
//
//   pantheon.release/v1        release.json, beside every release's files
//   pantheon.update-status/v1  what an installed copy says about its updates
//
// docs/self-update.md is the standard; schemas/release.v1.json and
// schemas/update-status.v1.json are the same rules as JSON Schema for other
// tools. This module is the one Vulcan's own checks call (maintain's update
// checks, the release guard). It needs no dependency.
//
// Both validators return { valid, errors }. Each error is
//   { reason, path, message }
// where `reason` is a stable name a caller can switch on (see RELEASE_REASONS
// and STATUS_REASONS) and `path` points into the document ('files[0].sha256').
// They never throw on bad input; they report every problem they find.
//
// Sosia's manifest (mdostal/sosia src/app/update.ts `Manifest`) is valid v1 as
// it is (grill G3): `surface`, `migrations` and `checks.gate_run` are optional.
// Fields a later v1 adds are ignored, as Sosia's own parser ignores them, so an
// older updater keeps reading a newer manifest.

export const RELEASE_SCHEMA = 'pantheon.release/v1';
export const UPDATE_STATUS_SCHEMA = 'pantheon.update-status/v1';

/** Every reason validateReleaseManifest() can give. */
export const RELEASE_REASONS = Object.freeze([
  'not_object',
  'missing_field',
  'bad_schema',
  'bad_product',
  'other_product',
  'bad_version',
  'bad_kind',
  'bad_commit',
  'bad_summary',
  'bad_changes',
  'bad_breaks',
  'bad_break',
  'breaking_without_breaks',
  'bad_min_from',
  'min_from_after_version',
  'bad_data_reversible',
  'bad_checks',
  'gate_not_passed',
  'bad_checks_steps',
  'bad_gate_run',
  'bad_breaking_versions',
  'breaking_version_after_version',
  'breaking_not_listed',
  'bad_files',
  'no_files',
  'bad_file_name',
  'duplicate_file',
  'bad_file_sha256',
  'bad_file_size',
  'bad_migrations',
  'bad_surface'
]);

/** Every reason validateUpdateStatus() can give. */
export const STATUS_REASONS = Object.freeze([
  'not_object',
  'missing_field',
  'bad_schema',
  'bad_updates',
  'bad_installed',
  'bad_latest',
  'bad_latest_kind',
  'bad_merged',
  'bad_last_result',
  'bad_outcome',
  'bad_how',
  'bad_time',
  'bad_notice',
  'bad_restore_point',
  'restore_point_expires_before_taken'
]);

export const RELEASE_KINDS = Object.freeze(['easy', 'breaking']);
export const UPDATE_OUTCOMES = Object.freeze(['ok', 'rolled_back', 'failed']);
export const UPDATE_HOWS = Object.freeze(['auto', 'confirmed']);
export const UPDATES_SWITCH = Object.freeze(['on', 'off']);

/** Snapshots are kept this many days, and always at least the newest (D5). */
export const RESTORE_RETENTION_DAYS = 14;

const VERSION = /^(\d+)\.(\d+)\.(\d+)$/;
const SHA256 = /^[0-9a-f]{64}$/;
const COMMIT = /^[0-9a-f]{7,64}$/;
const PRODUCT = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
// RFC 3339 date-time: a date, a time and a zone (Z or an offset).
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

const RELEASE_REQUIRED = Object.freeze([
  'schema',
  'product',
  'version',
  'kind',
  'commit',
  'summary',
  'changes',
  'breaks',
  'min_from',
  'data_reversible',
  'checks',
  'breaking_versions',
  'files'
]);

// Keys that must be present; latest, last_result, notice and restore_point
// may be null (never looked, never updated, nothing to say, no snapshot).
const STATUS_REQUIRED = Object.freeze([
  'schema',
  'updates',
  'installed',
  'latest',
  'last_result',
  'notice',
  'restore_point'
]);

export const RELEASE_REQUIRED_FIELDS = RELEASE_REQUIRED;
export const STATUS_REQUIRED_FIELDS = STATUS_REQUIRED;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const isText = (v) => typeof v === 'string' && v.trim().length > 0;
const isStrings = (v) => Array.isArray(v) && v.every((s) => typeof s === 'string');
const isVersion = (v) => typeof v === 'string' && VERSION.test(v);
const isTime = (v) => typeof v === 'string' && DATE_TIME.test(v) && !Number.isNaN(Date.parse(v));

/** <0, 0 or >0, like a sort comparator. Both must be 1.2.3 versions. */
export function compareVersions(a, b) {
  const x = VERSION.exec(a);
  const y = VERSION.exec(b);
  if (!x || !y) throw new TypeError(`not a 1.2.3 version: ${!x ? a : b}`);
  for (let i = 1; i <= 3; i += 1) {
    const d = Number(x[i]) - Number(y[i]);
    if (d !== 0) return d;
  }
  return 0;
}

function collector() {
  const errors = [];
  const add = (reason, path, message) => errors.push({ reason, path, message });
  return { errors, add };
}

/**
 * Checks a parsed release.json against pantheon.release/v1.
 * `options.product` ('owner/repo'), when given, must match the manifest's.
 */
export function validateReleaseManifest(doc, options = {}) {
  const { errors, add } = collector();
  if (!isObj(doc)) {
    add('not_object', '', 'The manifest is not a JSON object');
    return { valid: false, errors };
  }
  for (const k of RELEASE_REQUIRED) {
    if (!has(doc, k)) add('missing_field', k, `The manifest has no ${k}`);
  }
  const present = (k) => has(doc, k);

  if (present('schema') && doc.schema !== RELEASE_SCHEMA) {
    add('bad_schema', 'schema', `schema must be ${RELEASE_SCHEMA}`);
  }
  if (present('product')) {
    if (typeof doc.product !== 'string' || !PRODUCT.test(doc.product)) {
      add('bad_product', 'product', 'product must be owner/repo');
    } else if (options.product && doc.product !== options.product) {
      add('other_product', 'product', `The release is for ${doc.product}, not ${options.product}`);
    }
  }
  const versionOk = present('version') && isVersion(doc.version);
  if (present('version') && !versionOk) add('bad_version', 'version', 'version must be 1.2.3');
  if (present('kind') && !RELEASE_KINDS.includes(doc.kind)) {
    add('bad_kind', 'kind', `kind must be one of ${RELEASE_KINDS.join(', ')}`);
  }
  if (present('commit') && !(typeof doc.commit === 'string' && COMMIT.test(doc.commit))) {
    add('bad_commit', 'commit', 'commit must be a lowercase hex commit id');
  }
  if (present('summary') && typeof doc.summary !== 'string') {
    add('bad_summary', 'summary', 'summary must be a string');
  }
  if (present('changes') && !isStrings(doc.changes)) {
    add('bad_changes', 'changes', 'changes must be a list of strings');
  }

  if (present('breaks')) {
    if (!Array.isArray(doc.breaks)) {
      add('bad_breaks', 'breaks', 'breaks must be a list');
    } else {
      doc.breaks.forEach((b, i) => {
        const ok =
          isObj(b) && typeof b.area === 'string' && typeof b.what === 'string' && isText(b.plain);
        if (!ok) {
          add('bad_break', `breaks[${i}]`, 'Each break needs area, what and a plain sentence');
        }
      });
      if (doc.kind === 'breaking' && doc.breaks.length === 0) {
        add('breaking_without_breaks', 'breaks', 'A breaking release must say what breaks');
      }
    }
  }

  const minFromOk = present('min_from') && isVersion(doc.min_from);
  if (present('min_from') && !minFromOk) add('bad_min_from', 'min_from', 'min_from must be 1.2.3');
  if (versionOk && minFromOk && compareVersions(doc.min_from, doc.version) > 0) {
    add('min_from_after_version', 'min_from', 'min_from is newer than the release itself');
  }
  if (present('data_reversible') && typeof doc.data_reversible !== 'boolean') {
    add('bad_data_reversible', 'data_reversible', 'data_reversible must be true or false');
  }

  if (present('checks')) {
    const c = doc.checks;
    if (!isObj(c)) {
      add('bad_checks', 'checks', 'checks must be an object');
    } else {
      if (c.gate !== 'passed') {
        add(
          'gate_not_passed',
          'checks.gate',
          'checks.gate must be passed; nothing else is offered'
        );
      }
      if (!isStrings(c.steps)) {
        add('bad_checks_steps', 'checks.steps', 'checks.steps must be a list of strings');
      }
      if (has(c, 'gate_run') && !isText(c.gate_run)) {
        add('bad_gate_run', 'checks.gate_run', 'checks.gate_run must be a non-empty string');
      }
    }
  }

  if (present('breaking_versions')) {
    const bv = doc.breaking_versions;
    if (!Array.isArray(bv) || !bv.every(isVersion)) {
      add('bad_breaking_versions', 'breaking_versions', 'breaking_versions must be 1.2.3 versions');
    } else if (versionOk) {
      bv.forEach((v, i) => {
        if (compareVersions(v, doc.version) > 0) {
          add(
            'breaking_version_after_version',
            `breaking_versions[${i}]`,
            `${v} is newer than the release itself`
          );
        }
      });
      if (doc.kind === 'breaking' && !bv.includes(doc.version)) {
        add(
          'breaking_not_listed',
          'breaking_versions',
          'A breaking release must list its own version in breaking_versions'
        );
      }
    }
  }

  if (present('files')) {
    if (!Array.isArray(doc.files)) {
      add('bad_files', 'files', 'files must be a list');
    } else {
      if (doc.files.length === 0) add('no_files', 'files', 'A release ships at least one file');
      const seen = new Set();
      doc.files.forEach((f, i) => {
        const at = `files[${i}]`;
        if (!isObj(f)) {
          add('bad_files', at, 'Each file is an object with name, sha256 and size');
          return;
        }
        const nameOk = isText(f.name) && !/[/\\]/.test(f.name) && f.name !== '.' && f.name !== '..';
        if (!nameOk) {
          add('bad_file_name', `${at}.name`, 'A file name is a plain name, with no path');
        } else if (seen.has(f.name)) {
          add('duplicate_file', `${at}.name`, `${f.name} is listed twice`);
        } else {
          seen.add(f.name);
        }
        if (!(typeof f.sha256 === 'string' && SHA256.test(f.sha256))) {
          add('bad_file_sha256', `${at}.sha256`, 'sha256 must be 64 lowercase hex characters');
        }
        if (!(Number.isInteger(f.size) && f.size >= 0)) {
          add('bad_file_size', `${at}.size`, 'size must be a whole number of bytes');
        }
      });
    }
  }

  if (has(doc, 'migrations') && !isStrings(doc.migrations)) {
    add('bad_migrations', 'migrations', 'migrations must be a list of strings');
  }
  if (has(doc, 'surface') && !isText(doc.surface)) {
    add('bad_surface', 'surface', 'surface must name the surface file');
  }

  return { valid: errors.length === 0, errors };
}

/** Checks a parsed update-status document against pantheon.update-status/v1. */
export function validateUpdateStatus(doc) {
  const { errors, add } = collector();
  if (!isObj(doc)) {
    add('not_object', '', 'The status is not a JSON object');
    return { valid: false, errors };
  }
  for (const k of STATUS_REQUIRED) {
    if (!has(doc, k)) add('missing_field', k, `The status has no ${k}`);
  }

  if (has(doc, 'schema') && doc.schema !== UPDATE_STATUS_SCHEMA) {
    add('bad_schema', 'schema', `schema must be ${UPDATE_STATUS_SCHEMA}`);
  }
  if (has(doc, 'updates') && !UPDATES_SWITCH.includes(doc.updates)) {
    add('bad_updates', 'updates', 'updates must be on or off');
  }
  if (has(doc, 'installed') && !isVersion(doc.installed)) {
    add('bad_installed', 'installed', 'installed must be 1.2.3');
  }
  if (has(doc, 'latest') && doc.latest !== null && !isVersion(doc.latest)) {
    add('bad_latest', 'latest', 'latest must be 1.2.3, or null when it never looked');
  }
  if (
    has(doc, 'latest_kind') &&
    doc.latest_kind !== null &&
    !RELEASE_KINDS.includes(doc.latest_kind)
  ) {
    add('bad_latest_kind', 'latest_kind', `latest_kind must be one of ${RELEASE_KINDS.join(', ')}`);
  }
  if (has(doc, 'merged') && doc.merged !== null && !isText(doc.merged)) {
    add('bad_merged', 'merged', 'merged must be a non-empty string such as dev@4b1d0aa');
  }

  const r = doc.last_result;
  if (has(doc, 'last_result') && r !== null) {
    if (!isObj(r)) {
      add('bad_last_result', 'last_result', 'last_result must be an object or null');
    } else {
      if (!isTime(r.at)) add('bad_time', 'last_result.at', 'last_result.at must be a date-time');
      if (!isVersion(r.from)) add('bad_last_result', 'last_result.from', 'from must be 1.2.3');
      if (!isVersion(r.to)) add('bad_last_result', 'last_result.to', 'to must be 1.2.3');
      if (!UPDATE_OUTCOMES.includes(r.outcome)) {
        add(
          'bad_outcome',
          'last_result.outcome',
          `outcome must be one of ${UPDATE_OUTCOMES.join(', ')}`
        );
      }
      if (!UPDATE_HOWS.includes(r.how)) {
        add('bad_how', 'last_result.how', `how must be one of ${UPDATE_HOWS.join(', ')}`);
      }
      if (has(r, 'why') && r.why !== null && typeof r.why !== 'string') {
        add('bad_last_result', 'last_result.why', 'why must be a string');
      }
    }
  }

  const n = doc.notice;
  if (has(doc, 'notice') && n !== null) {
    const ok =
      isObj(n) &&
      isVersion(n.version) &&
      typeof n.summary === 'string' &&
      typeof n.shown === 'boolean';
    if (!ok) add('bad_notice', 'notice', 'notice needs version, summary and shown (true or false)');
  }

  const p = doc.restore_point;
  if (has(doc, 'restore_point') && p !== null) {
    if (!isObj(p) || !isVersion(p.version)) {
      add('bad_restore_point', 'restore_point', 'restore_point needs a 1.2.3 version');
    }
    if (isObj(p)) {
      const takenOk = isTime(p.taken_at);
      const expiresOk = isTime(p.expires_at);
      if (!takenOk) add('bad_time', 'restore_point.taken_at', 'taken_at must be a date-time');
      if (!expiresOk) add('bad_time', 'restore_point.expires_at', 'expires_at must be a date-time');
      if (takenOk && expiresOk && Date.parse(p.expires_at) < Date.parse(p.taken_at)) {
        add(
          'restore_point_expires_before_taken',
          'restore_point.expires_at',
          'The restore point expires before it was taken'
        );
      }
    }
  }

  return { valid: errors.length === 0, errors };
}
