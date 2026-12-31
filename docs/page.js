// The public page. Everything it shows is already in the HTML; this makes the settings and the dry run pressable.
const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];

/* ---- theme ---- */
const themeButtons = $$('[data-theme-button]');
const themes = ['auto', 'light', 'dark'];
const theme = () => document.documentElement.dataset.theme || 'auto';
const nameTheme = () => themeButtons.forEach((b) => (b.textContent = `Theme: ${theme()}`));
const nextTheme = () => {
  const next = themes[(themes.indexOf(theme()) + 1) % themes.length];
  if (next === 'auto') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = next;
  try {
    localStorage.setItem('vulcan-theme', next);
  } catch {
    // Private windows may refuse storage; the choice then lasts until the page closes.
  }
  nameTheme();
};
for (const b of themeButtons) b.addEventListener('click', nextTheme);
nameTheme();

/* ---- the settings demo ---- */
const layers = JSON.parse($('#demo-data').textContent);
const WORDS = { required: 'Required', preferred: 'Preferred' };
const HOLD = {
  required: 'If a repo differs, Vulcan’s check of it fails until it follows or you accept the difference.',
  preferred: 'If a repo differs, Vulcan says so. It is only advice.',
  open: 'Not chosen is not a no. Vulcan writes and checks nothing here until you choose.'
};
const start = () => Object.fromEntries(layers.map((l) => [l.id, { ...l.start }]));
let state = start();
let open = layers[0];

const choicesBox = $('[data-choices]');
const strictBox = $('[data-strictness]');
const rules = $('[data-rules]');
const more = $('[data-more]');
const status = $('[data-status]');
const strip = $('[data-strip]');
const reset = $('[data-reset]');
const chosen = (layer) => layer.choices.find((c) => c.id === state[layer.id].choice);

/** Only a change between empty and full moves. One fill replacing another is instant, so the words stay readable. */
function turn(el, next, empty) {
  const from = el.dataset.state;
  if (from === next) return;
  el.dataset.from = from;
  el.dataset.move = from === empty ? 'fill' : next === empty ? 'drain' : 'swap';
  el.dataset.state = next;
}

function paintMould(layer) {
  const button = $(`[data-layer="${layer.id}"]`);
  const choice = chosen(layer);
  turn(button, choice ? state[layer.id].strictness : 'open', 'open');
  $('.mould-choice', button).textContent = choice ? choice.label : 'Not chosen';
  $('.mould-word', button).textContent = choice ? WORDS[state[layer.id].strictness] : '';
}

function paintRules() {
  const choice = chosen(open);
  if (!choice) rules.innerHTML = '<li class="none">No lines about this. Pick one to fill it.</li>';
  else if (!choice.lines.length)
    rules.innerHTML = '<li class="none">Kept in your settings. This choice adds no line to the file yet.</li>';
  // The lines are made by tools/landing-page/build.mjs and are already escaped.
  else rules.innerHTML = choice.lines.map((l) => `<li>${l}</li>`).join('');
  const left = choice ? choice.more : 0;
  more.hidden = !left;
  more.textContent = left === 1 ? 'The file has one more line about this.' : `The file has ${left} more lines about this.`;
  $('[data-hold]').textContent = HOLD[choice ? state[open.id].strictness : 'open'];
}

/** Say it once to a screen reader, and on small screens in a strip, because the rule text is then below the fold. */
function tell(text) {
  reset.hidden = layers.every((l) => state[l.id].choice === l.start.choice && state[l.id].strictness === l.start.strictness);
  status.textContent = text;
  strip.hidden = false;
  $('[data-strip-text]').textContent = text;
}

function paintControls() {
  $('[data-layer-title]').textContent = open.title;
  $('[data-layer-about]').textContent = open.about;
  choicesBox.replaceChildren(
    ...[...open.choices, { id: '', label: 'Not chosen' }].map((c) => {
      const label = document.createElement('label');
      label.className = 'pick';
      const input = Object.assign(document.createElement('input'), { type: 'radio', name: 'choice', value: c.id });
      input.checked = c.id === (state[open.id].choice ?? '');
      const text = document.createElement('span');
      text.textContent = c.label;
      label.append(input, text);
      return label;
    })
  );
  paintStrictness();
}

function paintStrictness() {
  strictBox.disabled = !chosen(open);
  for (const input of $$('input', strictBox)) input.checked = !!chosen(open) && input.value === state[open.id].strictness;
}

function show(layer) {
  open = layer;
  for (const b of $$('.mould')) b.setAttribute('aria-pressed', String(b.dataset.layer === layer.id));
  paintControls();
  paintRules();
}

// Pressing a mould only opens it: an empty one is filled by a choice, never by looking at it.
for (const button of $$('.mould')) {
  button.addEventListener('click', () => {
    show(layers.find((l) => l.id === button.dataset.layer));
    tell(`${open.title}: ${chosen(open)?.label ?? 'Not chosen'}.`);
  });
}
choicesBox.addEventListener('change', (e) => {
  const now = state[open.id];
  now.choice = e.target.value || null;
  now.strictness = now.choice ? now.strictness || 'preferred' : null;
  paintMould(open);
  paintStrictness();
  paintRules();
  tell(now.choice ? `${open.title} is now ${chosen(open).label}.` : `${open.title} is not chosen.`);
});
strictBox.addEventListener('change', (e) => {
  state[open.id].strictness = e.target.value;
  paintMould(open);
  paintRules();
  tell(`${open.title} is now ${WORDS[e.target.value]}.`);
});

reset.addEventListener('click', () => {
  state = start();
  layers.forEach(paintMould);
  show(layers[0]);
  $('.mould').focus();
  tell('Back to the starting values.');
});

/* ---- dry run, real run, run it again ---- */
const RUNS = {
  dry: { state: 'planned', word: 'Planned', flag: '--dry', note: 'Nothing is made. Each step is an empty place, waiting.' },
  real: { state: 'done', word: 'Done', flag: '', note: 'Every step fills its place, in this order. If one fails, Vulcan says which.' },
  again: { state: 'kept', word: 'Already there', flag: '', note: 'Everything is there. Vulcan makes nothing twice; it only fetches the latest commits.' }
};
for (const input of $$('input[name="run"]')) {
  input.addEventListener('change', () => {
    const run = RUNS[input.value];
    $$('.step').forEach((step, i) => {
      step.style.setProperty('--wait', `${i * 24}ms`);
      turn(step, run.state, 'planned');
      // Running it again makes nothing, so nothing fills.
      if (run.state === 'kept') step.dataset.move = 'swap';
      $('.step-state', step).textContent = run.word;
    });
    $('[data-run-flag]').textContent = run.flag;
    $('[data-run-note]').textContent = run.note;
  });
}

/* ---- copy ---- */
for (const box of $$('.command, .copyable')) {
  const button = Object.assign(document.createElement('button'), { type: 'button', className: 'button copy' });
  button.setAttribute('aria-live', 'polite');
  const failed = Object.assign(document.createElement('p'), { className: 'small copy-failed' });
  failed.setAttribute('role', 'status');
  // Say which command, because the page has several Copy buttons.
  const about = ($('dt, h3', box.parentElement)?.textContent ?? 'Ask for this list').trim();
  const name = (word) => {
    button.textContent = word;
    button.setAttribute('aria-label', `${word}: ${about}`);
  };
  name('Copy');
  let timer;
  button.addEventListener('click', async () => {
    clearTimeout(timer);
    failed.textContent = '';
    try {
      await navigator.clipboard.writeText($('code', box).textContent);
      button.dataset.done = '';
      name('Copied');
      timer = setTimeout(() => {
        delete button.dataset.done;
        name('Copy');
      }, 2000);
    } catch {
      getSelection().selectAllChildren($('code', box));
      failed.textContent = 'Not copied. The text is selected, so you can copy it yourself.';
    }
  });
  box.append(button, failed);
}
