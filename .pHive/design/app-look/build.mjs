// Writes the drawings: node .pHive/design/app-look/build.mjs
// Every page shares app.css, parts.js and app.js, so the screens cannot drift. Edit here, never in the .html files.
import { writeFileSync } from 'node:fs';
import './parts.js';
const { esc, ic, LEVEL, badge, diff, LAYERS } = globalThis.V;
const LOGO = '../../brand/logo';

const shell = (file, title, nav, band, main, cls = '') => {
  const link = (id, href, text) => `<li><a href="${href}"${nav === id ? ' aria-current="page"' : ''}>${text}</a></li>`;
  writeFileSync(
    new URL(file, import.meta.url),
    `<!doctype html>
<!-- Made by build.mjs. Do not edit. -->
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · Vulcan</title>
<link rel="icon" href="${LOGO}/maker/favicon/favicon.svg" id="tab-icon">
<link rel="stylesheet" href="app.css">
</head>
<body>
<a class="skip" href="#main">Skip to the content</a>
<header class="bar"><div class="in">
<a class="brand" href="4-workspaces.html"><img id="bar-icon" src="${LOGO}/maker/favicon/app-icon.svg" width="32" height="32" alt="Vulcan"><span aria-hidden="true">Vulcan</span></a>
<nav aria-label="Main"><ul>${link('ws', '4-workspaces.html', 'Workspaces')}${link('set', '1-settings.html', 'Settings')}${link('cfg', '7-config.html', 'Repo config')}</ul></nav>
</div></header>
<main id="main" tabindex="-1" class="${cls}">
<div class="band"><div class="in">${band}</div></div>
<div class="in body">
${main}
</div>
</main>
<script src="parts.js"></script><script src="app.js"></script>
</body>
</html>
`
  );
};

/* ---------- shared pieces ---------- */
const note = (kind, word, text, extra = '', role = '') =>
  `<div class="note n-${kind}"${role ? ` role="${role}"` : ''}>${ic({ done: 'tick', error: 'cross', info: 'info' }[kind])}<div><p><b>${word}</b> ${text}</p>${extra}</div></div>`;
const select = (id, opts, val, attrs = '') =>
  `<span class="sel"><select class="field" id="${id}" ${attrs}>${opts.map((o) => `<option${o === val ? ' selected' : ''}>${esc(o)}</option>`).join('')}</select></span>`;
const strict = (id, val) =>
  `<fieldset class="strict"><legend>How strict</legend>${Object.keys(LEVEL)
    .map((k) => `<label class="opt"><input type="radio" name="strict-${id}" value="${k}"${k === val ? ' checked' : ''} aria-describedby="m-${id}-${k}"><span class="ow">${badge(k)}</span><span class="hint" id="m-${id}-${k}">${LEVEL[k][2]}</span></label>`)
    .join('')}</fieldset>`;
const choice = (l, id = l.id) =>
  `<div class="f"><label class="fl" for="c-${id}">Choice</label>${l.o ? select(`c-${id}`, l.c ? l.o : ['Pick one', ...l.o], l.c, 'data-choice') : `<input class="field" id="c-${id}" value="${esc(l.c)}" data-choice>`}</div>`;
const why = (l, id = l.id) =>
  `<div class="f"><label class="fl" for="w-${id}">Why</label><input class="field" id="w-${id}" value="${esc(l.w)}" aria-describedby="wh-${id}" data-why><p class="hint" id="wh-${id}">One line. It is written into every repo's rule file.</p></div>`;
const details = (l) =>
  l.details
    ? `<fieldset class="details"><legend>Details</legend>${l.details.map(([k, n, v, o]) => `<div class="f"><label class="fl" for="d-${k}">${n}</label>${o ? select(`d-${k}`, o, v, `data-detail`) : `<input class="field mono" id="d-${k}" value="${v}" data-detail>`}</div>`).join('')}</fieldset>`
    : '';

// The rack: one mould for every layer. The fill is the strictness.
const rack = (layers, href) =>
  `<ol class="rack">${layers.map((l) => `<li><a class="cell s-${l.s ?? 'not'}" data-cell="${l.id}" href="${href(l)}"><span class="cn">${l.n}</span><span class="cs">${l.s ? globalThis.V.bars(LEVEL[l.s][1]) + LEVEL[l.s][0] : 'Not chosen'}</span></a></li>`).join('')}</ol>`;
const rackPhone = (layers, href) => `<div class="wide">${rack(layers, href)}</div><details class="narrow fold"><summary>16 layers at a glance</summary>${rack(layers, href)}</details>`;

const form = (l) => `<form class="form" id="f-${l.id}" data-form novalidate>
<div class="two"><div>${choice(l)}${why(l)}${details(l)}</div>${strict(l.id, l.s)}</div>
<div class="acts"><button class="btn go" type="submit" data-save disabled>Save layer</button><button class="btn" type="button" data-cancel>Cancel</button>${l.s ? '<button class="btn txt" type="button" data-unchoose>Mark as not chosen</button>' : ''}<p class="hint" data-was>Nothing has changed yet.</p></div>
<div data-status role="status"></div></form>`;

const row = (l, { open = false } = {}) => `<li class="layer${l.s ? '' : ' empty'}${open ? ' open' : ''}" id="${l.id}" data-layer="${l.id}">
<h3 class="ln">${l.n}</h3>
<div class="lb">${l.s ? `<p class="ch">${esc(l.c)}</p><p class="why">${l.w ? `Why: ${esc(l.w)}` : 'No reason written.'}</p>` : '<p class="why">Vulcan writes and checks nothing here until you choose.</p>'}
${l.d ? `<p class="rd">${diff(l.d[0])}<a class="lk" href="3-differences.html?layer=${l.id}">${l.d[1]}</a></p>` : ''}</div>
<div class="ls">${badge(l.s)}</div>
<button class="btn le" type="button" aria-expanded="${open}" aria-controls="f-${l.id}" data-edit>${l.s ? 'Edit' : 'Choose'}<span class="sr"> ${l.n}</span></button>
<p class="chg" hidden>${ic('pencil')}Changed, not saved</p>
${form(l)}
</li>`;

/* ---------- 1 settings ---------- */
const by = (id) => LAYERS.find((l) => l.id === id);
{
  const icon = (id, name, text, on) => `<label class="pick"><input type="radio" name="icon" value="${id}"${on ? ' checked' : ''}><picture><source media="(prefers-color-scheme: dark)" srcset="${LOGO}/${id}/color/logo-color-dark.svg"><img src="${LOGO}/${id}/color/logo-color.svg" alt="" width="96" height="96"></picture><span><b>${name}</b><span class="hint">${text}</span><span class="now" ${on ? '' : 'hidden'}>${ic('tick')}In use now</span></span></label>`;
  shell(
    '1-settings.html',
    'Settings',
    'set',
    `<div class="bh"><div><h1>Settings</h1><p class="say">How every repo is made. You say it once, layer by layer.</p></div>
<dl class="facts"><div><dt>File</dt><dd class="mono">~/.vulcan/settings.yaml</dd></div><div><dt>Based on</dt><dd>Ours</dd></div></dl></div>
<p class="count" id="count">16 layers: 13 chosen, 1 off, 2 not chosen.</p>`,
    `<nav class="over" aria-label="Layers">${rackPhone(LAYERS, (l) => `#${l.id}`)}</nav>
<section class="strip" aria-labelledby="dh"><h2 id="dh">6 repos differ</h2><ul><li>${diff('blocking')} 1 repo</li><li>${diff('advisory')} 3 repos</li><li>${diff('information')} 2 repos</li></ul><a class="lk" href="3-differences.html">See repo differences</a></section>
<section aria-labelledby="lh"><h2 id="lh">Layers</h2><ol class="layers">${LAYERS.map((l) => row(l, { open: l.id === 'main_language' })).join('\n')}</ol></section>
<section class="appicon" aria-labelledby="ih"><h2 id="ih">Icon of this app</h2><p class="lead">Only how Vulcan looks to you. It is not a layer, and no repo sees it.</p>
<form data-icons><fieldset><legend class="sr">Icon</legend><div class="picks">${icon('maker', 'The maker', 'Vulcan at work, holding up the inside of his own helmet.', true)}${icon('furnace', 'The furnace', 'One eye and an open door: the Cyclops who worked his fire.', false)}</div></fieldset>
<p class="hint">The bar, the browser tab and the open window change when you save. The icon of the installed app stays the maker: it is part of the signed download.</p>
<div class="acts"><button class="btn" type="submit" disabled>Save icon</button><p class="hint" data-was>Nothing has changed yet.</p></div><div data-status role="status"></div></form></section>
<dialog class="dlg" id="lower" aria-labelledby="lower-h"><h2 id="lower-h"></h2><p id="lower-p"></p><div class="acts"><button class="btn go" type="button" data-yes></button><button class="btn" type="button" data-no autofocus>Keep Required</button></div></dialog>`,
    'settings'
  );
}

/* ---------- 2 setup ---------- */
// What each shipped set says. Ours: the owner's answers of 2026-12-28. Plain: design-discussion 4.1.
const OURS = LAYERS.map((l) => ({ ...l, ...({ tickets: { s: 'preferred', w: 'Every repo tracks its work on one board.' }, main_language: { w: 'One set of tools for all repos.' }, when_python: { c: 'When its libraries are better', s: 'allowed', w: 'Data, PDF and pictures. Nothing is rewritten for it.' }, updates: { s: 'preferred', w: 'Every product updates itself the same way.' } })[l.id] }));
const PLAIN = LAYERS.map((l) => {
  const p = { way_of_working: ['Hive plugin, skills by name', 'preferred'], interface: ['Product standard', 'required'], tests: ['Method read from the plan', 'preferred'], merge_gate: ['scripts/verify', 'preferred'], git: ['Into dev first, then main', 'preferred'], models_keys: ['Keys from the environment', 'preferred'], updates: ['Self-update standard', 'preferred'] }[l.id];
  return { ...l, c: p?.[0] ?? '', s: p?.[1] ?? null };
});
const mini = (set) => `<span class="mini" aria-hidden="true">${set.map((l) => `<span class="cell s-${l.s ?? 'not'}"><span>${l.n}</span></span>`).join('')}</span>`;
const walkBand = (h, say, now = 0) => `<h1>Set up settings</h1><p class="say">${say}</p>${now ? `<div class="prog"><p><b>${h}</b></p><ol aria-hidden="true">${LAYERS.map((l, i) => `<li class="${i + 1 === now ? 'here' : i + 1 > now ? '' : [4].includes(i + 1) ? 'skipped' : 'answered'}"></li>`).join('')}</ol></div>` : ''}`;
{
  const card = (id, name, text, count, set, on) => `<label class="setc"><span class="sh"><input type="radio" name="set" value="${id}"${on ? ' checked' : ''} aria-describedby="set-${id}"><b>${name}</b></span><span id="set-${id}"><span class="st">${text}</span><span class="sc">${count}</span></span>${mini(set)}</label>`;
  const cell = (l) => (l.s ? `<div><span class="ch">${esc(l.c)}</span>${badge(l.s)}</div>` : `<div>${badge(null)}</div>`);
  shell(
    '2-setup.html',
    'Set up settings',
    'set',
    walkBand('', 'Pick a set to start from. Then go through its 16 layers: keep each choice, change it or skip it. Nothing is saved until the end.'),
    `<form action="2b-setup-step.html" class="over"><fieldset><legend class="sr">Start from a set</legend><div class="sets">
${card('ours', 'Ours', 'The way we make our own repos: the hive plugin, Multica for tickets, Mnemosyne for memory, and scripts/verify with the Pantheon gate.', '15 layers chosen, 1 not chosen', OURS, true)}
${card('plain', 'Plain', 'For anyone without a Pantheon. Tickets, memory and the tools you build with are left open, so you pick your own.', '7 layers chosen, 9 not chosen', PLAIN, false)}
</div></fieldset>
<div class="acts sets-acts"><button class="btn go" type="submit">Continue with Ours</button><a class="btn" href="1-settings.html">Leave</a></div></form>
<details class="fold compare" open><summary>Compare the two sets</summary><table class="cmp"><caption class="sr">The two sets, layer by layer</caption><thead><tr><th scope="col">Layer</th><th scope="col">Ours</th><th scope="col">Plain</th></tr></thead><tbody>${OURS.map((l, i) => `<tr><th scope="row">${l.n}</th><td>${cell(l)}</td><td>${cell(PLAIN[i])}</td></tr>`).join('')}</tbody></table></details>`,
    'setup'
  );

  const st = { kept: ['tick', 'Kept'], changed: ['pencil', 'Changed'], skipped: ['mould', 'Not chosen'] };
  const did = ['kept', 'changed', 'kept', 'skipped', 'kept', 'kept'];
  const now = 7;
  const l = OURS[now - 1];
  const steps = `<ol class="steps">${OURS.map((x, i) => {
    const d = st[did[i]];
    const inner = `<span class="no">${i + 1}</span><span class="sn">${x.n}</span><span class="sw">${d ? ic(d[0]) + d[1] : i + 1 === now ? 'You are here' : '<span class="sr">Not reached yet</span>'}</span>`;
    return `<li class="${i + 1 === now ? 'here' : ''}">${d ? `<a href="#">${inner}</a>` : `<span${i + 1 === now ? ' aria-current="step"' : ''}>${inner}</span>`}</li>`;
  }).join('')}</ol>`;
  shell(
    '2b-setup-step.html',
    'Step 7 of 16: UI framework',
    'set',
    walkBand('Step 7 of 16', 'Starting from Ours. Nothing is saved until the end.', now),
    `<div class="walk over"><form class="card" action="2c-setup-review.html" data-walk><h2 tabindex="-1">${l.n}</h2><p class="lead">${l.ask}</p><p class="prefill">Our choice is filled in. Keep it, change it or skip it.</p>
<div class="two"><div>${choice(l, 'step')}${why(l, 'step')}${note('info', 'Good to know.', 'Seen in 4 repos: React. That is not a choice.')}</div>${strict('step', l.s)}</div>
<div class="acts walkacts"><button class="btn go" type="submit" data-keep>Keep and continue</button><button class="btn" type="button" aria-describedby="skiph">Skip this layer</button><button class="btn back" type="button">${ic('left')}Back</button><p class="hint" id="skiph">Skipping records “Not chosen”. You can choose later in Settings.</p></div></form>
<nav aria-label="Steps" class="rail"><div class="wide">${steps}</div><details class="narrow fold"><summary>All 16 steps</summary>${steps}</details></nav></div>`,
    'setup'
  );

  const did2 = Object.fromEntries(LAYERS.map((x) => [x.id, 'kept']));
  Object.assign(did2, { tickets: 'changed', updates: 'changed', when_python: 'skipped', licence: 'skipped' });
  const fin = LAYERS.map((x) => ({ ...x, w: x.w || by(x.id).w }));
  shell(
    '2c-setup-review.html',
    'Review your settings',
    'set',
    `<h1>Review</h1><p class="say">This is how every repo will be made. Nothing is saved yet.</p><p class="count">Based on Ours: 12 kept, 2 changed, 2 not chosen.</p>`,
    `<nav class="over" aria-label="Layers">${rackPhone(fin, (l) => `#r-${l.id}`)}</nav>
<h2>Every layer</h2><ol class="layers rev">${fin
      .map((x) => `<li class="layer${x.s ? '' : ' empty'}" id="r-${x.id}"><h3 class="ln">${x.n}</h3><div class="lb">${x.s ? `<p class="ch">${esc(x.c)}</p>` : '<p class="why">Vulcan writes and checks nothing here until you choose.</p>'}</div><p class="did d-${did2[x.id]}">${ic(st[did2[x.id]][0])}${did2[x.id] === 'skipped' ? 'Skipped' : st[did2[x.id]][1]}</p><div class="ls">${badge(x.s)}</div><a class="btn le" href="2b-setup-step.html">${x.s ? 'Edit' : 'Choose'}<span class="sr"> ${x.n}</span></a></li>`)
      .join('')}</ol>
<div class="savebar"><p>Saves one file, <span class="mono">~/.vulcan/settings.yaml</span>. No repo changes until the next run.</p><div class="acts"><button class="btn go" type="button">Save settings</button><a class="btn back" href="2b-setup-step.html">${ic('left')}Back</a></div></div>`,
    'setup'
  );
}

/* ---------- 3 differences ---------- */
const DIFFS = [
  ['blocking', 'example/shop', 'Merge gate', 'Its own script', 'scripts/verify, then the Pantheon gate', 'required', '', '7d0e4b1', '<b>No reason written.</b> It blocks until the repo follows the layer, or gives a reason and you accept it.'],
  ['advisory', 'example/planner', 'Main language', 'Python', 'Node.js', 'preferred', 'The planner needs libraries that exist only in Python.', 'a41c9e2', ''],
  ['advisory', 'example/site', 'Git', 'Straight to main', 'Into dev first, then main', 'required', 'One page, one author. A dev branch would always be the same as main.', '03fb77c', 'Accepted by you on 12 December.'],
  ['advisory', 'example/notes', 'UI framework', 'Svelte', 'React with Vite', 'preferred', '', 'e9d215a', '<b>No reason written.</b>'],
  ['information', 'example/tools', 'Tickets', 'GitHub Issues', 'Multica', 'allowed', 'Outside helpers can only see GitHub.', '5b8840d', ''],
  ['information', 'example/archive', 'Rule file', 'Its own file', 'The file Vulcan writes', '', '', 'c17f3e6', 'The repo wrote this file itself, so Vulcan does not replace it.']
];
const diffTable = (rows) => `<table class="diffs" role="table"><caption class="sr">Repos that differ from your settings</caption><thead role="rowgroup"><tr role="row">${['Status', 'Repo', 'Layer', 'The repo has', 'Your setting', 'Reason'].map((h) => `<th role="columnheader" scope="col">${h}</th>`).join('')}</tr></thead><tbody role="rowgroup">${rows
  .map(([s, repo, layer, theirs, ours, str, reason, sha, extra]) => `<tr role="row" class="r-${s}" data-status="${s}" data-required="${str === 'required'}" data-reason="${!!reason || layer === 'Rule file'}" data-layer="${layer}"><td role="cell">${diff(s)}</td><th role="rowheader" scope="row"><a class="lk mono" href="#">${repo}</a><span class="sha">at <span class="mono">${sha}</span></span></th><td role="cell" data-l="Layer"><span class="ly">${layer}</span></td><td role="cell" data-l="The repo has"><span class="ch">${theirs}</span></td><td role="cell" data-l="Your setting"><span>${ours}</span>${str ? `<span class="str">${badge(str)}</span>` : ''}</td><td role="cell" data-l="Reason">${reason ? `<p>“${esc(reason)}”</p>` : ''}${extra ? `<p class="${reason || layer === 'Rule file' ? 'why' : 'none'}">${extra}</p>` : ''}</td></tr>`)
  .join('')}</tbody></table>`;
shell(
  '3-differences.html',
  'Repo differences',
  'set',
  `<a class="up" href="1-settings.html">${ic('left')}Back to settings</a><h1>Repo differences</h1><p class="say">A repo may differ. Vulcan shows how and why, and leaves it alone.</p><p class="count">14 repos checked: 8 follow every layer, 6 differ.</p>`,
  `<form class="tools" data-filter><div class="f"><label class="fl" for="fl">Layer</label>${select('fl', ['All layers', ...DIFFS.map((d) => d[2])], 'All layers')}</div>
<fieldset class="seg"><legend class="fl">Show</legend><div>${[['all', 'All'], ['noreason', 'No reason'], ['required', 'Required only']].map(([v, t], i) => `<label><input type="radio" name="show" value="${v}"${i ? '' : ' checked'}><span>${t}</span></label>`).join('')}</div></fieldset>
<div class="chk"><p class="hint">Last checked today at 10:14</p><button class="btn" type="button">Check again</button></div></form>
<p class="sr" role="status" id="shown">6 differences shown.</p>
${diffTable(DIFFS)}
<section class="how" aria-labelledby="hh"><h2 id="hh">Changing one of these</h2><div class="cols"><div><h3>The repo gives its reason</h3><p>Write it in <span class="mono">.vulcan/settings.yaml</span> in that repo, with a pull request. Vulcan reads it once it is merged.</p></div><div><h3>You accept it</h3><p>For a Required layer, once the reason is there, on the command line:</p><p class="cmd"><code>vulcan settings accept-deviation example/shop merge_gate</code></p></div></div></section>`,
  'differences'
);

/* ---------- the four screens that exist: fields, actions and words stay ---------- */
const fr = (id, label, value, { changed = false, error = '' } = {}) =>
  `<div class="editable-field${changed ? ' changed' : ''}" data-field><label class="fl" for="${id}">${label}</label><div class="fr"><input class="field${error ? ' bad' : ''}" id="${id}" value="${esc(value)}"${error ? ` aria-invalid="true" aria-describedby="${id}-e"` : ''}><button class="btn${changed ? ' go' : ''}" type="button"${changed || error ? '' : ' disabled'}>Save</button></div><p class="chg"${changed ? '' : ' hidden'}>${ic('pencil')}Changed, not saved</p>${error ? `<p class="err" role="alert" id="${id}-e">${ic('cross')}<span>${error}</span></p>` : ''}</div>`;
const fc = (id, label, on) =>
  `<div class="editable-field check" data-field><div class="fr"><label class="tick" for="${id}"><input type="checkbox" id="${id}"${on ? ' checked' : ''}>${label}</label><button class="btn" type="button" disabled>Save</button></div><p class="chg" hidden>${ic('pencil')}Changed, not saved</p></div>`;
const CK = { done: ['Done', 'tick'], missing: ['Missing', 'circle'], pending: ['Pending decision', 'question'] };

const WS = [['Example studio', 'studio', 4], ['Harbour tools', 'harbour', 3], ['Garden planner', 'garden', 2], ['Reading room', 'reading', 1], ['Test bench', 'bench', 0]];
const wsList = (ws) => `<ul class="wss">${ws.map(([n, id, k]) => `<li><a href="5-workspace.html"><strong>${n}</strong> <span class="mono">(${id})</span></a> <span class="four"><i aria-hidden="true">${[0, 1, 2, 3].map((i) => `<b class="${i < k ? 'on' : ''}"></b>`).join('')}</i>${k}/4 complete</span></li>`).join('')}</ul>`;
const wsForm = (go = true) => `<form class="card"><h2>Create workspace</h2><div class="f"><label class="fl" for="workspace-id">ID</label><input class="field mono" id="workspace-id" required></div><div class="f"><label class="fl" for="workspace-name">Name</label><input class="field" id="workspace-name" required></div><div class="f"><label class="fl" for="workspace-description">Description (optional)</label><input class="field" id="workspace-description"></div><div class="acts"><button class="btn${go ? ' go' : ''}" type="submit">Create workspace</button></div></form>`;
shell('4-workspaces.html', 'Workspaces', 'ws', `<h1>Workspaces</h1><p class="say">Repos that belong together, with one look and one goal.</p>`, `<div class="split over"><section aria-label="All workspaces">${wsList(WS)}</section>${wsForm()}</div>`, 'workspaces');

const REPOS = ['example/shop', 'example/planner', 'example/site', 'example/notes'];
shell(
  '5-workspace.html',
  'Example studio',
  'ws',
  `<a class="up" href="4-workspaces.html">${ic('left')}Back to workspaces</a><h1>Example studio</h1><p class="say mono">ID: studio</p>`,
  `<div class="split over"><div class="stack">
<section class="card"><h2>Metadata</h2>${fr('workspace-description', 'Description', 'Everything the studio needs to plan, sell and show its work.')}</section>
<section class="card"><h2>Branding</h2>${fr('workspace-logo-ref', 'Logo ref', 'brand/logo.svg')}${fr('workspace-primary-color', 'Primary color', '')}</section>
<section class="card"><h2>Vision</h2>${fr('workspace-vision-goal', 'Goal', 'One place to see what is planned and what is sold.')}${fr('workspace-vision-audience', 'Audience', 'Two people who run a small studio, on a laptop and a phone.', { changed: true })}${fr('workspace-vision-expected-scale', 'Expected scale', 'A few hundred orders a month')}${fr('workspace-vision-pain-points', 'Pain points', 'The plan and the shop never agree.')}</section></div>
<div class="stack side">
<section class="card"><h2>Checklist</h2><ul class="checklist">${[['Metadata', 'done'], ['Branding', 'missing'], ['Vision', 'pending'], ['Adapters', 'done']].map(([n, s]) => `<li class="checklist-status checklist-status--${s}"><strong>${n}</strong><span>${ic(CK[s][1])}${CK[s][0]}</span></li>`).join('')}</ul></section>
<section class="card"><h2>Projects</h2><ul class="repos">${REPOS.map((r) => `<li class="mono">${r}</li>`).join('')}</ul><p><a class="lk" href="6-map.html">View project map ${ic('right')}</a></p></section>
<section class="card"><h2>Adapter Sync</h2><div class="f"><label class="fl" for="sync-adapter">Adapter</label>${select('sync-adapter', ['multica', 'pantheon', 'linear', 'jira'], 'linear')}</div><div class="f"><label class="fl" for="sync-pantheon-home">Pantheon home</label><input class="field mono" id="sync-pantheon-home"></div><div class="f"><label class="fl" for="sync-workspace">Multica workspace</label><input class="field mono" id="sync-workspace"></div><div class="acts"><button class="btn" type="button">Sync</button></div>
<ul class="sync">${REPOS.map((r, i) => `<li class="${i === 2 ? 'bad' : 'ok'}"><strong class="mono">${r}</strong><span class="w">${ic(i === 2 ? 'cross' : 'tick')}${i === 2 ? 'Failed' : 'OK'}</span>${i === 2 ? '<span class="msg">No project with this name in Linear.</span>' : ''}</li>`).join('')}</ul></section>
</div></div>`,
  'workspace'
);

const CHECKS = [['Repo exists', true], ['Has default branch', true], ['Has dev branch', true], ['Has branch policy', true], ['Has local checkout', true], ['Has vision scaffold', true], ['In Multica registry', true], ['In meta', true], ['Has branding', false], ['Has Pantheon link', true], ['Has Pantheon link conflict', false], ['Has gods.yaml entry', true], ['Has Multica project', false], ['Has dispatch agent', false], ['Has Mnemosyne scope', true]];
shell(
  '6-map.html',
  'Example studio: Project Map',
  'ws',
  `<a class="up" href="5-workspace.html">${ic('left')}Back to workspace</a><h1>Example studio: Project Map</h1><p class="say">Pick a repo to see what is in place.</p>`,
  `<div class="map over"><section class="canvas" aria-label="Projects"><svg class="dots" aria-hidden="true"><pattern id="dot" width="20" height="20" patternUnits="userSpaceOnUse"><circle cx="2" cy="2" r="1.2"/></pattern><rect width="100%" height="100%" fill="url(#dot)"/></svg><ul>${['example/shop', 'example/planner', 'example/site', 'example/notes', 'example/tools', 'example/archive'].map((r, i) => `<li><button type="button" class="node" aria-pressed="${i === 1}">${r}</button></li>`).join('')}</ul></section>
<aside class="card panel" aria-labelledby="ph"><h2 id="ph" class="mono" aria-live="polite">example/planner</h2><p class="hint"><span id="yes">11</span> of 15 in place.</p><ul class="fifteen">${CHECKS.map(([n, v]) => { const good = n.includes('conflict') ? !v : v; return `<li class="${good ? 'good' : 'open'}">${ic(good ? 'tick' : 'circle')}<strong>${n}</strong><span class="mono">${v}</span></li>`; }).join('')}</ul></aside></div>`,
  'mapp'
);

shell(
  '7-config.html',
  'Repo config',
  'cfg',
  `<h1>Repo config</h1><p class="say">What the hive does in this one repo, from its <span class="mono">hive.config.yaml</span>.</p><p class="count">What holds for every repo is in <a href="1-settings.html">Settings</a>.</p>`,
  `<div class="cfg over">
<section class="card"><h2>Metrics</h2>${fc('config-metrics-enabled', 'Enabled', true)}</section>
<section class="card"><h2>Execution</h2>${fr('config-execution-default-methodology', 'Default methodology', 'classic')}</section>
<section class="card"><h2>Developer</h2><div class="pairs">${fr('config-developer-pr-style', 'PR style', 'single-commit')}${fr('config-developer-commit-granularity', 'Commit granularity', 'medium')}${fr('config-developer-review-depth', 'Review depth', 'thorough', { changed: true })}${fr('config-developer-notes', 'Notes', '')}</div></section>
<section class="card"><h2>Planning</h2>${fc('config-planning-collaborative-review', 'Collaborative review', false)}</section></div>`,
  'config'
);

/* ---------- 8 states ---------- */
{
  const frame = (h, when, body, cls = '') => `<section class="state ${cls}"><div class="sth"><h2>${h}</h2><p class="hint">${when}</p></div><div class="frame">${body}</div></section>`;
  const G = by('git');
  shell(
    '8-states.html',
    'States',
    'set',
    `<h1>States</h1><p class="say">A sheet of the moments between. Each says what happened and what to do.</p>`,
    `<h2 class="part">Settings</h2>
${frame('Loading', 'While the settings are read. The bars light one after the other, and stand still with less motion.', `<p class="waiting" role="status"><svg class="bars" viewBox="0 0 17 14" aria-hidden="true"><rect x="1" y="1" width="3" height="12"/><rect x="7" y="1" width="3" height="12"/><rect x="13" y="1" width="3" height="12"/></svg>Loading settings…</p>`)}
${frame('No settings yet', 'The file does not exist. No layers are shown, and nothing is assumed.', `<div class="hollow"><h3 class="big">No settings yet</h3><p>There is no file at <span class="mono">~/.vulcan/settings.yaml</span>. Until there is one, Vulcan will not set up or change a repo.</p><div class="acts"><a class="btn go" href="2-setup.html">Set up settings</a><button class="btn" type="button">Use Ours as is</button><button class="btn" type="button">Use Plain as is</button></div></div>`)}
${frame('The server does not answer', 'Every screen, when nothing comes back.', note('error', 'Can’t reach the Vulcan server.', 'Start it, then try again.', '<p class="cmd"><code>npm run dev:server</code></p><div class="acts"><button class="btn" type="button">Try again</button></div>', 'alert'))}
${frame('The file can’t be read', 'The file is there, but it is not valid. Nothing can be edited until it is.', note('error', 'The settings file can’t be read.', '<span class="mono">~/.vulcan/settings.yaml</span>, line 14: <span class="mono">strictness</span> has to be required, preferred, allowed or off.', '<p>Correct that line, then load it again. Nothing was changed.</p><div class="acts"><button class="btn" type="button">Load again</button></div>', 'alert'))}
${frame('Read-only', 'The file can be read but not written. The layers stay readable, and every Edit button is gone.', note('info', 'Settings are read-only here.', 'The file belongs to another user. Change it on the computer it comes from.'))}
${frame('The file changed elsewhere', 'Saving came back with 412. What you typed stays until you load the new file.', `<div class="layer open changed solo"><h3 class="ln">Main language</h3><p class="chg">${ic('pencil')}Changed, not saved</p><div class="form"><div class="f"><label class="fl" for="s412">Why</label><input class="field" id="s412" value="One set of tools for all repos."></div>${note('error', 'Not saved.', 'The settings file was changed outside this screen, so saving now would undo that change.', '<p>Copy your text if you want to keep it, then load the current settings.</p>', 'alert')}<div class="acts"><button class="btn go" type="button">Load current settings</button><button class="btn" type="button" disabled>Save layer</button></div></div></div>`)}
${frame('A value is refused', 'Saving came back with 422. The message names the place and the rule, and never repeats the value.', `<div class="layer open changed solo"><h3 class="ln">Git</h3><p class="chg">${ic('pencil')}Changed, not saved</p><div class="form"><fieldset class="details"><legend>Details</legend><div class="f"><label class="fl" for="s422a">Branches</label>${select('s422a', G.details[0][3], G.details[0][2])}</div><div class="f"><label class="fl" for="s422b">Pull requests go to</label><input class="field mono bad" id="s422b" value="dev branch" aria-invalid="true" aria-describedby="s422e"><p class="err" id="s422e">${ic('cross')}<span>A branch name has no spaces.</span></p></div></fieldset>${note('error', 'Not saved.', '<span class="mono">layers.git.details.default_pr_base</span> has to be the name of a branch. Everything you typed is still here.', '', 'alert')}<div class="acts"><button class="btn go" type="button">Save layer</button><button class="btn" type="button">Cancel</button></div></div></div>`)}
${frame('Lowering a Required layer', 'Asked before saving. Escape and Keep Required both leave it as it is.', `<div class="shade"><div class="dlg" role="group" aria-labelledby="lowh"><h3 id="lowh">Lower Git to Preferred?</h3><p>A repo that differs will no longer block. 1 repo differs today: <span class="mono">example/site</span>. The next run writes the new rule into every repo.</p><div class="acts"><button class="btn go" type="button">Lower to Preferred</button><button class="btn" type="button">Keep Required</button></div></div></div>`)}
${frame('Saved', 'Stays beside the layer until you open another one.', note('done', 'Saved.', 'The next run uses this.'))}
<h2 class="part">Setup and differences</h2>
${frame('Leaving the setup', 'Asked when there are answers that are not saved.', `<div class="shade"><div class="dlg" role="group" aria-labelledby="leah"><h3 id="leah">Leave without saving?</h3><p>You answered 6 of 16 layers. No file is written, so next time you start again.</p><div class="acts"><button class="btn go" type="button">Keep going</button><button class="btn" type="button">Leave</button></div></div></div>`)}
${frame('No differences', 'A check ran and found nothing.', note('done', 'Every repo follows the settings.', '14 repos checked today at 10:14.'))}
${frame('Never checked', 'Not the same as no differences.', `<div class="blank"><h3 class="big">Not checked yet</h3><p>Vulcan has not looked at your repos, so it cannot say which ones differ.</p><div class="acts"><button class="btn go" type="button">Check the repos</button></div></div>`)}
${frame('Checking', 'The bar follows the repos that are done, never a timer.', `<div class="working"><p><b>Checking 14 repos.</b> 9 done, now <span class="mono">example/notes</span></p><progress max="14" value="9" aria-label="Repos checked"></progress></div>`)}
<h2 class="part">Workspaces, map and repo config</h2>
${frame('No workspaces yet', 'The form to create one is beside it.', `<div class="blank"><p class="big">No workspaces yet</p><p>Create the first one with the form on this page.</p></div>`)}
${frame('A list that did not load', 'The same pattern for workspaces, one workspace, a project’s status and the config.', note('error', 'Failed to load workspaces:', 'internal error', '<p>Reload the page to try again.</p>', 'alert'))}
${frame('No config in this repo', 'The file is not there.', `<div class="blank"><p class="big">Not configured yet — no hive.config.yaml found.</p><p>Vulcan writes this file when it sets up the repo.</p></div>`)}
${frame('One field did not save', 'The field keeps what you typed.', fr('sfail', 'Goal', 'One place to see what is planned and what is sold.', { error: 'network error. Your text is still here: save it again.' }))}
${frame('Syncing', 'The button waits until every project has answered.', `<div class="acts"><button class="btn" type="button" disabled>Syncing…</button><p class="waiting" role="status"><svg class="bars" viewBox="0 0 17 14" aria-hidden="true"><rect x="1" y="1" width="3" height="12"/><rect x="7" y="1" width="3" height="12"/><rect x="13" y="1" width="3" height="12"/></svg>Sync in progress…</p></div>`)}
${frame('No repo picked on the map', 'The panel before the first click.', `<p>Click a project node to see its status.</p>`)}`,
    'states'
  );
}
