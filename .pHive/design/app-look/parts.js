// The small parts that every screen shares: icons, badges and the example data.
// Used twice: by build.mjs in Node to write the pages, and by app.js in the browser. No imports, so it opens from disk.
(function () {
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const P = {
    pencil: '<path d="M2 14l1-4 8-8 3 3-8 8z"/>',
    page: '<path d="M3 1.5h7l3 3v10H3z"/><path d="M5.5 7.5h5M5.5 10.5h5"/>',
    blank: '<path d="M3 1.5h7l3 3v10H3z"/>',
    octagon: '<path d="M5 1h6l4 4v6l-4 4H5l-4-4V5z"/><path d="M4.5 8h7"/>',
    tick: '<path d="M2.5 8.5l3.5 4 7.5-9"/>',
    cross: '<path d="M3 3l10 10M13 3L3 13"/>',
    info: '<circle cx="8" cy="8" r="6.5"/><path d="M8 7.2v4M8 4.6v.2"/>',
    question: '<circle cx="8" cy="8" r="6.5"/><path d="M6 6.4c0-1.2.9-1.9 2-1.9s2 .7 2 1.8c0 1.3-2 1.5-2 2.9M8 11.5v.1"/>',
    circle: '<circle cx="8" cy="8" r="5.5"/>',
    mould: '<rect x="2" y="3" width="12" height="10" rx="1" stroke-dasharray="2.6 2.2"/>',
    left: '<path d="M13 8H3M7 4L3 8l4 4"/>',
    right: '<path d="M3 8h10M9 4l4 4-4 4"/>'
  };
  const ic = (n) => `<svg class="ic" viewBox="0 0 16 16" aria-hidden="true">${P[n]}</svg>`;
  // The one sentence about blocking, and what it stops. Every screen uses these two.
  const BLOCKS = 'blocks until the repo follows it, or gives a reason and you accept it.';
  const STOPS = 'While a repo blocks, Vulcan’s check of that repo fails. Your setting stays as it is.';
  const LEVEL = {
    required: ['Required', 3, `Repos must use this. A difference ${BLOCKS}`],
    preferred: ['Preferred', 2, 'Repos should use this. A difference is advice and never blocks.'],
    allowed: ['Allowed', 1, 'Fine to use. A difference is only shown for information.'],
    off: ['Off', 0, 'You decided: Vulcan does nothing here.']
  };
  const bars = (n) =>
    `<svg class="bars" viewBox="0 0 17 14" aria-hidden="true">${[0, 1, 2].map((i) => `<rect class="${i < n ? 'on' : ''}" style="--i:${i}" x="${1 + i * 6}" y="1" width="3" height="12"/>`).join('')}</svg>`;
  // A badge always holds its three bars, also when they are hidden, so a change can fill them one after the other.
  const badge = (s) => `<span class="badge b-${s ?? 'not'}">${bars(LEVEL[s]?.[1] ?? 0)}<span class="bw">${LEVEL[s]?.[0] ?? 'Not chosen'}</span></span>`;
  const DIFF = { blocking: ['Blocking', 'octagon'], advisory: ['Advisory', 'page'], information: ['Information', 'info'] };
  // The page has lines when the repo wrote a reason, and is empty when it did not.
  const dic = (s, bare) => ic(s === 'advisory' && bare ? 'blank' : DIFF[s][1]);
  const diff = (s, bare) => `<span class="badge b-${s}">${dic(s, bare)}${DIFF[s][0]}</span>`;
  // Changed and Saved take turns in one place that is always there, so nothing jumps.
  const mark = (state = 'idle', idle = '', ok = '') =>
    `<span class="mark" data-mark="${state}"><span class="idle">${idle}</span><span class="chg">${ic('pencil')}Changed, not saved</span><span class="ok">${ic('tick')}<span role="status" data-ok>${state === 'saved' ? ok || 'Saved' : ''}</span></span></span>`;
  // What a short name stands for. The server sends it with the choice.
  const ABOUT = {
    'Product standard': 'A full interface, runs alone, ends as a download.',
    'Method read from the plan': 'Each plan says how its work is tested.',
    'Self-update standard': 'A product finds and installs its own new version.'
  };

  // Sixteen layers, as GET /settings would send them. Example data. s: strictness, null is not chosen.
  // d: a difference: status, words, repo, and whether its reason is missing.
  const LAYERS = [
    { id: 'way_of_working', n: 'Way of working', c: 'Hive plugin, skills by name', s: 'required', w: 'Every repo runs the same loop, so any agent can pick it up.', o: ['Hive plugin, skills by name'], ask: 'How work goes from a plan to a finished change.' },
    { id: 'tickets', n: 'Tickets', c: 'Multica', s: 'allowed', w: 'A small repo may keep its work somewhere else.', o: ['Multica', 'GitHub Issues'], d: ['information', '1 repo differs', 'example/tools'], ask: 'Where work is written down.' },
    { id: 'main_language', n: 'Main language', c: 'Node.js', s: 'preferred', w: '', o: ['Node.js', 'Python', 'Go', 'Rust'], d: ['advisory', '1 repo, reason given', 'example/planner'], ask: 'The language a new repo starts in.' },
    { id: 'when_python', n: 'When Python is right', c: '', s: null, w: '', ask: 'When a repo may start in Python instead.' },
    { id: 'programs_talk', n: 'How programs talk', c: 'HTTP on this computer, MCP for agents', s: 'preferred', w: 'Each product has to run alone. Plain HTTP needs nothing else running.', ask: 'How one product reaches another.' },
    { id: 'interface', n: 'Interface', c: 'Product standard', s: 'required', w: 'Everything a product holds can be seen and changed on a screen.', o: ['Product standard'], ask: 'What every product has to offer the person using it.' },
    { id: 'ui_framework', n: 'UI framework', c: 'React with Vite', s: 'preferred', w: 'One stack shares its tokens and checks. Next.js for full apps, Tauri on the desktop.', o: ['React with Vite', 'Next.js'], d: ['advisory', '1 repo, no reason written', 'example/notes', true], ask: 'What screens are built with.' },
    { id: 'local_store', n: 'Local store', c: 'SQLite', s: 'preferred', w: 'It needs no server.', o: ['SQLite', 'Files'], ask: 'Where a product keeps its own data.' },
    { id: 'tests', n: 'Tests', c: 'Method read from the plan', s: 'preferred', w: '', ask: 'How tests are written and run.' },
    { id: 'merge_gate', n: 'Merge gate', c: 'scripts/verify, then the Pantheon gate', s: 'required', w: 'The same check runs on your computer and at the merge.', d: ['blocking', '1 repo, no reason written', 'example/shop', true], ask: 'What has to pass before a change is merged.' },
    { id: 'git', n: 'Git', c: 'Into dev first, then main', s: 'required', w: 'Main always holds something that works.', d: ['advisory', '1 repo, accepted by you', 'example/site'], ask: 'Which branches there are and where a change goes.',
      details: [['branch_strategy', 'Branches', 'One for each story', ['One for each story', 'One for each epic']], ['default_pr_base', 'Pull requests go to', 'dev']] },
    { id: 'look_and_motion', n: 'Look and motion', c: 'Brand first, checked by Ariadne', s: 'preferred', w: 'A screen drawn before the brand gets drawn twice.', ask: 'What comes before the first screen.' },
    { id: 'models_keys', n: 'Models and keys', c: 'Keys from Portunus', s: 'required', w: 'No key is ever written in a repo.', o: ['Keys from Portunus', 'Keys from the environment'], d: ['blocking', '1 repo, waits for your yes', 'example/orders'], ask: 'Where keys come from.' },
    { id: 'memory', n: 'Memory', c: 'Mnemosyne', s: 'required', w: 'What one agent learned, the next one knows.', o: ['Mnemosyne'], ask: 'Where agents remember things between runs.' },
    { id: 'updates', n: 'Updates', c: 'Self-update standard', s: 'off', w: 'Updated by hand until the first release.', ask: 'How a product gets its new version.' },
    { id: 'licence', n: 'Licence', c: '', s: null, w: '', ask: 'The licence a new repo starts with.' }
  ];
  globalThis.V = { esc, ic, BLOCKS, STOPS, ABOUT, LEVEL, bars, badge, dic, diff, mark, LAYERS };
})();
