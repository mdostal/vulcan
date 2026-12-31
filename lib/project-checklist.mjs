// The 15 points of a repo's provisioning checklist, as the project map shows
// them (vs-22). Each is a boolean of lib/provision.mjs's probeState() result.
// A point is in place when its value is true, except the link conflict: there
// false is the good answer. The server counts with this list, so the count on
// every map node and the panel's own count agree (web/src/screens/ProjectMap.tsx
// keeps the same keys in the same order).

export const PROJECT_CHECKLIST_KEYS = [
  'repoExists',
  'hasDefaultBranch',
  'hasDevBranch',
  'hasBranchPolicy',
  'hasLocalCheckout',
  'hasVisionScaffold',
  'inMulticaRegistry',
  'inMeta',
  'hasBranding',
  'hasPantheonLink',
  'hasPantheonLinkConflict',
  'hasGodsYamlEntry',
  'hasMulticaProject',
  'hasDispatchAgent',
  'hasMnemosyneScope'
];

/** True when the point `key` of `state` is in place. */
export function isInPlace(key, value) {
  return key === 'hasPantheonLinkConflict' ? value === false : value === true;
}

/** `{ inPlace, total }` for one probeState() result. */
export function countInPlace(state) {
  const inPlace = PROJECT_CHECKLIST_KEYS.filter((key) => isInPlace(key, state?.[key])).length;
  return { inPlace, total: PROJECT_CHECKLIST_KEYS.length };
}
