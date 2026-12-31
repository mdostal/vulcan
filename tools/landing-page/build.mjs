#!/usr/bin/env node
// Fills the generated parts of docs/index.html: the settings demo and the steps of a dry run. Both come from
// Vulcan's own code (renderRules, planProvision, settings/plain.yaml), so the page cannot promise something the
// product does not write.
//
//   node tools/landing-page/build.mjs           write docs/index.html
//   node tools/landing-page/build.mjs --check   exit 1 when it is out of date
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderRules } from '../../lib/rule-file.mjs';
import { LAYERS, STRICTNESS, effectiveSettings, shippedSettings } from '../../lib/settings.mjs';
import { planProvision } from '../../lib/provision.mjs';

const PAGE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'docs', 'index.html');
const SHOWN_LINES = 4;

/** The layers in the demo: each one changes the rule file. The words are the page's own, shorter than the app's. */
const DEMO = {
  git: ['dev-then-main-merge', 'trunk'],
  merge_gate: ['verify-local'],
  models_keys: ['env', 'none'],
  way_of_working: ['hive', 'own-process'],
  tickets: ['multica', 'github-issues'],
  memory: ['mnemosyne', 'repo-notes']
};

/** Labels the page words differently, for someone who has never heard of the tool. */
const PAGE_LABELS = {
  hive: 'The Hive plugin',
  multica: 'Multica, a ticket board',
  mnemosyne: 'Mnemosyne, a memory server'
};

/** Lines to show first where the opening ones say least about the choice. Each is the start of a real line. */
const SHOW_FIRST = {
  merge_gate: ['- **Dev merge gate:**', '- **`scripts/verify` is the one', '- **Enable the pre-push hook'],
  tickets: ['3. **Execute:**', '- **Task tracking'],
  memory: ['- **Memory (Mnemosyne):**']
};

/** What a dry run plans for a repo that does not exist yet, in plain words. */
const STEP_WORDS = {
  'create-github-repo': ['Create the repo on GitHub', 'your-name/my-repo'],
  'seed-default-branch': ['Make the first commit on main', 'so pull requests have a base'],
  'seed-dev-branch': ['Create a dev branch', 'where daily work goes'],
  'clone-local': ['Clone it to your computer', '~/code/my-repo'],
  'configure-branch-policy': ['Set how pull requests merge', 'merge commits only'],
  'setup-vision': ['Add a project profile', 'an outline for you to fill in']
};

const plain = shippedSettings('plain');
const startOf = (id) => plain.merged.layers[id];
const choiceOf = (row) => (row.not_chosen ? null : (row.choice ?? row.source));

const esc = (s) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/** One Markdown line of the rule file as inline HTML. */
const inline = (line) =>
  esc(line.replace(/^(?:[-*]|\d+\.) /, ''))
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/`(.+?)`/g, '<code>$1</code>');

/** The lines of the rule file for the plain set with one layer changed. */
function ruleLines(id, choice) {
  const row = startOf(id);
  const same = choice !== null && choiceOf(row) === choice;
  const next =
    choice === null
      ? { not_chosen: true }
      : same
        ? row
        : { [LAYERS[id].keyless ? 'source' : 'choice']: choice, strictness: 'preferred', why: 'demo' };
  const owner = { schema_version: 1, base: 'plain', layers: { [id]: next } };
  const text = renderRules(effectiveSettings(owner, { baseName: 'plain' }));
  // Headings are left out: they are renumbered when a section appears or goes.
  return text.split('\n').filter((l) => l.trim() && !/^(#|>|\|)/.test(l));
}

/** What one choice puts in the rule file that is not there while the layer is not chosen. */
function writes(id, choice) {
  const open = new Set(ruleLines(id, null));
  const rank = (l) => {
    const i = (SHOW_FIRST[id] || []).findIndex((s) => l.startsWith(s));
    return i < 0 ? Infinity : i;
  };
  const added = ruleLines(id, choice).filter((l) => !open.has(l));
  const best = [...added].sort((a, b) => (rank(a) === rank(b) ? 0 : rank(a) - rank(b))).slice(0, SHOWN_LINES);
  // Picked by rank, shown in the order of the file.
  const lines = added.filter((l) => best.includes(l));
  return { lines: lines.map(inline), more: added.length - lines.length };
}

export function demoData() {
  return Object.entries(DEMO).map(([id, choices]) => {
    const spec = LAYERS[id];
    const row = startOf(id);
    return {
      id,
      title: spec.title,
      about: spec.about,
      start: { choice: choiceOf(row), strictness: row.strictness ?? null },
      choices: choices.map((c) => ({ id: c, label: PAGE_LABELS[c] ?? spec.labels[c].label, ...writes(id, c) }))
    };
  });
}

const plan = () =>
  planProvision(
    { slug: 'your-name/my-repo', repo: 'my-repo', repoExists: false, workingBranch: 'dev' },
    { settings: plain }
  );

/** The "plan" block exactly as `provision --dry` prints it. */
const rawPlan = () => `"plan": ${JSON.stringify(plan(), null, 2)}`;

export function planSteps() {
  return plan().map(({ step }) => {
    if (!STEP_WORDS[step]) throw new Error(`no words for the step "${step}"; add them to STEP_WORDS`);
    return { step, title: STEP_WORDS[step][0], detail: STEP_WORDS[step][1] };
  });
}

const WORD = { required: 'Required', preferred: 'Preferred', allowed: 'Allowed', off: 'Off' };
const bars = '<span class="bars" aria-hidden="true"><i></i><i></i><i></i></span>';

const mould = (layer, i) => {
  const chosen = layer.choices.find((c) => c.id === layer.start.choice);
  const state = chosen ? layer.start.strictness : 'open';
  return [
    `<li><button type="button" class="mould" data-layer="${layer.id}" data-state="${state}" aria-pressed="${i === 0}">`,
    `<span class="mould-name">${esc(layer.title)}</span>`,
    `<span class="mould-choice">${chosen ? esc(chosen.label) : 'Not chosen'}</span>`,
    `<span class="mould-hold">${bars}<span class="mould-word">${chosen ? WORD[layer.start.strictness] : ''}</span></span>`,
    '</button></li>'
  ].join('');
};

const radio = (group, value, label, checked) =>
  `<label class="pick"><input type="radio" name="${group}" value="${value}"${checked ? ' checked' : ''}><span>${esc(label)}</span></label>`;

const ruleItems = (choice) => choice.lines.map((l) => `<li>${l}</li>`).join('\n');

const moreWords = (n) => (n === 1 ? 'The file has one more line about this.' : `The file has ${n} more lines about this.`);

const step = (s) =>
  `<li class="step" data-state="planned"><span class="step-title">${esc(s.title)}</span>` +
  `<span class="step-detail">${esc(s.detail)}</span><code class="step-id">${s.step}</code>` +
  `<span class="step-state">Planned</span></li>`;

function parts() {
  const data = demoData();
  const first = data[0];
  const now = first.choices.find((c) => c.id === first.start.choice);
  return {
    rack: data.map(mould).join('\n'),
    choices: [
      ...first.choices.map((c) => radio('choice', c.id, c.label, c === now)),
      radio('choice', '', 'Not chosen', false)
    ].join('\n'),
    strictness: STRICTNESS.filter((s) => s === 'required' || s === 'preferred')
      .map((s) => radio('strictness', s, WORD[s], s === first.start.strictness))
      .join('\n'),
    rules: ruleItems(now),
    more: `<p class="rules-more" data-more${now.more ? '' : ' hidden'}>${moreWords(now.more)}</p>`,
    raw: `<pre tabindex="0"><code>${esc(rawPlan())}</code></pre>`,
    steps: planSteps().map(step).join('\n'),
    data: `<script type="application/json" id="demo-data">${JSON.stringify(data).replaceAll('<', '\\u003c')}</script>`
  };
}

/** docs/index.html with every generated part filled in. */
export function render(html) {
  return Object.entries(parts()).reduce((out, [name, body]) => {
    const re = new RegExp(`(<!-- made:${name} -->)[\\s\\S]*?(<!-- /made:${name} -->)`);
    if (!re.test(out)) throw new Error(`docs/index.html has no "made:${name}" part`);
    return out.replace(re, (_, a, b) => `${a}\n${body}\n${b}`);
  }, html);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const html = fs.readFileSync(PAGE, 'utf8');
  const next = render(html);
  if (process.argv.includes('--check')) {
    if (next !== html) {
      console.error('docs/index.html is out of date: run node tools/landing-page/build.mjs');
      process.exit(1);
    }
  } else fs.writeFileSync(PAGE, next);
}
