// Vulcan — `vulcan kickoff` interactive north-star command.
//
// setup-vision (lib/provision.mjs) scaffolds an EMPTY project-profile.yaml
// (structure only — every north_star field set to the literal string
// 'unknown'). Vulcan itself never authors that content. This module is the
// real, later, interactive step: it reads the scaffold, asks the human
// operator the 4 core north-star questions, and writes down their answers —
// a full read-modify-write that preserves every other field untouched.
import fs from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';

/** The relative path (under a repo's local checkout) of the project profile
 * kickoff reads/writes. Mirrors provision.mjs's VISION_SCAFFOLD_RELPATH. */
export const PROJECT_PROFILE_RELPATH = path.join('.pHive', 'project-profile.yaml');

/** The 4 core north-star questions, in the fixed order kickoff asks them.
 * Exported as data so callers/tests don't need to re-derive the list. */
export const northStarQuestions = [
  { key: 'goal', prompt: 'What is the overall goal of the product?' },
  { key: 'audience', prompt: 'Who is this for?' },
  { key: 'expected_scale', prompt: 'How many concurrent users are you expecting?' },
  { key: 'pain_points', prompt: 'What are your major pain points right now?' }
];

/** Read and parse `${local}/.pHive/project-profile.yaml`. Throws a clear,
 * specific error (not a raw ENOENT) if the scaffold doesn't exist yet — the
 * caller needs to run `vulcan provision` (or its `setup-vision` step) first. */
export function readProfile(local) {
  const profilePath = path.join(local, PROJECT_PROFILE_RELPATH);
  let raw;
  try {
    raw = fs.readFileSync(profilePath, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') {
      throw new Error(
        `no project-profile.yaml found at ${profilePath} — run \`vulcan provision\` ` +
          '(its setup-vision step) first to scaffold one before running `vulcan kickoff`'
      );
    }
    throw e;
  }
  return yaml.load(raw);
}

/** A north_star value a scan or scaffold left open: missing, empty or the
 * literal `unknown`. */
export function isUnanswered(v) {
  return v === undefined || v === null || (typeof v === 'string' && /^(unknown|)$/i.test(v.trim()));
}

/** Rewrite only the given north_star keys in the profile's text, so its
 * comments and layout survive. Returns null when a key's line can't be found
 * or the result doesn't parse to the expected values (the caller then dumps
 * the whole profile instead). */
export function replaceNorthStarValues(text, answers) {
  const lines = text.split('\n');
  const head = lines.findIndex((l) => /^north_star:\s*(#.*)?$/.test(l));
  if (head === -1) return null;
  let end = head + 1;
  while (end < lines.length && (lines[end].trim() === '' || /^\s/.test(lines[end]))) end++;
  for (const [key, value] of Object.entries(answers)) {
    const re = new RegExp(`^(\\s+)${key}:\\s*(['"]?)(?:unknown)?\\2(\\s+#.*)?\\s*$`, 'i');
    const i = lines.slice(head + 1, end).findIndex((l) => re.test(l));
    if (i === -1) return null;
    const [, indent, , comment = ''] = lines[head + 1 + i].match(re);
    lines[head + 1 + i] = `${indent}${key}: ${JSON.stringify(String(value))}${comment}`;
  }
  const out = lines.join('\n');
  let parsed;
  try {
    parsed = yaml.load(out);
  } catch {
    return null;
  }
  const ok = Object.entries(answers).every(([k, v]) => parsed?.north_star?.[k] === String(v));
  return ok ? out : null;
}

/**
 * Run the interactive north-star kickoff against a local checkout's
 * project-profile.yaml.
 *
 * PANT-3789: only the questions still open (`unknown`, empty or missing) are
 * asked; an answered field is never re-asked or rewritten unless `all` is
 * set (`vulcan kickoff --all`), in which case `prompt` sees the current value
 * and may return it unchanged. Nothing open means nothing is written. The
 * answers replace just their own lines, so the profile's comments and every
 * other field survive; when that isn't possible (no file, unusual layout)
 * the whole profile is written back via js-yaml.
 *
 * `prompt` is a plain injected async function `(questionObj, currentValue)
 * => answerString` — not real readline — so tests can fake it entirely. The
 * real CLI wiring (bin/vulcan.mjs) supplies a node:readline/promises-backed
 * implementation.
 */
export async function runKickoff({ local, prompt, readProfileFn = readProfile, all = false }) {
  const profile = readProfileFn(local);
  profile.north_star = profile.north_star || {};

  const answers = {};
  for (const question of northStarQuestions) {
    const currentValue = profile.north_star[question.key];
    if (!all && !isUnanswered(currentValue)) continue;
    const answer = await prompt(question, currentValue);
    if (answer !== currentValue) answers[question.key] = answer;
  }
  if (Object.keys(answers).length === 0) return profile;
  Object.assign(profile.north_star, answers);

  const profilePath = path.join(local, PROJECT_PROFILE_RELPATH);
  let text = null;
  try {
    text = replaceNorthStarValues(fs.readFileSync(profilePath, 'utf8'), answers);
  } catch {
    text = null;
  }
  fs.writeFileSync(profilePath, text ?? yaml.dump(profile));
  return profile;
}
