// The UAT checklist (PANT-4474, pantheon-v2#1102): words never stop work,
// they go to a checklist the owner goes through at UAT; only real decisions
// may stop work. The rule file's "What may stop work" section says so; this
// module scaffolds the checklist it names, one line per point.
//
// The file is the repo's own once it exists: Vulcan writes it only when it
// is missing and never overwrites it, whatever it holds.
import fs from 'node:fs';
import path from 'node:path';
import { ownerHolds, rulePaths, settingsLayers } from './rule-file.mjs';

/** Repo-relative path of the checklist; the rule file names the same path. */
export const UAT_CHECKLIST_PATH = 'docs/uat-checklist.md';

/** The states a checklist line can be in. */
export const UAT_STATES = ['open', 'approved', 'change wanted'];

/** Does this repo get a checklist? Only when the rule file carries the section. */
export function wantsUatChecklist(settings) {
  return ownerHolds('way_of_working', settingsLayers(settings));
}

/** The text of a fresh checklist: the header and an empty table. */
export function uatChecklistScaffold(settings) {
  const { rulePath } = rulePaths(settings);
  return [
    '# UAT checklist',
    '',
    `Things that never stop work (words, labels, copy, colours, spacing, icons, order of items, names of settings, defaults) land here instead of blocking a ticket, one line each. The owner goes through the open lines at UAT; a change wanted becomes a normal small ticket. See "What may stop work" in \`${rulePath}\`.`,
    '',
    `State is one of ${UAT_STATES.map((s) => `\`${s}\``).join(', ')}. Add new lines at the bottom.`,
    '',
    '| What to look at | Where | What was decided | PR  | State |',
    '| --------------- | ----- | ---------------- | --- | ----- |',
    ''
  ].join('\n');
}

/**
 * Write the checklist into the checkout at `dir` when it is missing. An
 * existing file is never touched. Returns { created: string[] } (repo-relative).
 */
export function scaffoldUatChecklist(dir, { settings } = {}) {
  if (!wantsUatChecklist(settings)) return { created: [] };
  const file = path.join(dir, UAT_CHECKLIST_PATH);
  if (fs.existsSync(file)) return { created: [] };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    fs.writeFileSync(file, uatChecklistScaffold(settings), { flag: 'wx' });
  } catch (error) {
    if (error.code === 'EEXIST') return { created: [] };
    throw error;
  }
  return { created: [UAT_CHECKLIST_PATH] };
}
