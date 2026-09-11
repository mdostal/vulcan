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

/**
 * Run the interactive north-star kickoff against a local checkout's
 * project-profile.yaml.
 *
 * For each of the 4 core questions (in order): the current value is looked
 * up in profile.north_star[key]. If it's anything other than the literal
 * string 'unknown', it's shown to the caller's `prompt` fn as `currentValue`
 * — already-answered fields are shown so the operator can choose to skip
 * re-answering them, but `prompt` is always invoked (it decides whether to
 * re-ask). Whatever `prompt` returns (including empty/unchanged) becomes the
 * new value. The whole profile is then written back via js-yaml — a full
 * read-modify-write, so every other field (project_name, type, etc.) is
 * preserved untouched.
 *
 * `prompt` is a plain injected async function `(questionObj, currentValue)
 * => answerString` — not real readline — so tests can fake it entirely. The
 * real CLI wiring (bin/vulcan.mjs) supplies a node:readline/promises-backed
 * implementation.
 */
export async function runKickoff({ local, prompt, readProfileFn = readProfile }) {
  const profile = readProfileFn(local);
  profile.north_star = profile.north_star || {};

  for (const question of northStarQuestions) {
    const currentValue = profile.north_star[question.key];
    const answer = await prompt(question, currentValue);
    profile.north_star[question.key] = answer;
  }

  const profilePath = path.join(local, PROJECT_PROFILE_RELPATH);
  fs.writeFileSync(profilePath, yaml.dump(profile));
  return profile;
}
