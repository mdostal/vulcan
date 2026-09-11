// Pure read/patch/serialize helpers for pantheon-v2's `pantheon.gods.yaml` —
// the manifest `register-gods-yaml` (lib/provision.mjs) patches via a real
// cross-repo PR. No side effects live here; all git/gh mechanics are in
// provision.mjs's 'register-gods-yaml' case, which calls these as pure steps
// (read -> check -> add -> serialize) around its own git plumbing.
//
// DOCUMENTED ASSUMPTION (no real pantheon-v2 gods.yaml sample exists
// anywhere in this repo to copy from — flagged explicitly per this story):
// the file is a top-level mapping with a single `gods:` key wrapping a flat
// list of entries, e.g.:
//
//   gods:
//     - name: some-repo
//       url: git@github.com:owner/some-repo.git
//
// chosen over a bare top-level list because every other Pantheon/Vulcan
// manifest this repo already touches (Dostal-Pantheon-Hive-v1/repos.yaml,
// via metaEntryYaml()/metaHasRepo() in lib/provision.mjs) uses the same
// `<key>: [ - name: ... ]` shape rather than a bare list at the document
// root — matching that established convention rather than inventing a new
// one. readGodsYaml() below tolerates a bare top-level list defensively (in
// case pantheon-v2 turns out to use that instead), normalizing it into the
// same `{ gods: [...] }` shape everything else here operates on.
//
// DOCUMENTED ASSUMPTION (canonical matching key): entries are matched/added
// by their `name` field (the repo's bare short name, e.g. "vulcan") — chosen
// to mirror repos.yaml's own `name:` field rather than introduce a second
// key convention (`repo`) across the two manifests Vulcan writes to.
import yaml from 'js-yaml';

/**
 * Parse `pantheon.gods.yaml`-shaped text into its parsed structure.
 * Empty/missing text parses to `{ gods: [] }` rather than throwing. Accepts
 * either the canonical `{ gods: [...] }` shape or a bare top-level list.
 */
export function readGodsYaml(yamlText) {
  const hasText = typeof yamlText === 'string' && yamlText.trim() !== '';
  const parsed = hasText ? yaml.load(yamlText) : undefined;
  if (Array.isArray(parsed)) return { gods: parsed };
  if (parsed && typeof parsed === 'object' && Array.isArray(parsed.gods)) return parsed;
  return { gods: [] };
}

/** True if an entry with a matching `name` already exists. */
export function hasGodEntry(parsed, repoName) {
  const list = parsed && Array.isArray(parsed.gods) ? parsed.gods : [];
  return list.some((entry) => entry && entry.name === repoName);
}

/**
 * Pure: returns a NEW parsed structure with `entry` appended to `gods`.
 * Never mutates `parsed` (or its `gods` array) in place — callers can keep
 * the original around (e.g. for a "before" diff) without it changing under
 * them.
 */
export function addGodEntry(parsed, entry) {
  const list = parsed && Array.isArray(parsed.gods) ? parsed.gods : [];
  return { ...(parsed && typeof parsed === 'object' ? parsed : {}), gods: [...list, entry] };
}

/** js-yaml dump back to text. */
export function serializeGodsYaml(parsed) {
  return yaml.dump(parsed && typeof parsed === 'object' ? parsed : { gods: [] });
}
