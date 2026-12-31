// The public page. Everything it shows is already in the HTML; this makes the settings and the dry run pressable.
const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];

/* ---- theme ---- */
const themeButton = $('[data-theme-button]');
const themes = ['auto', 'light', 'dark'];
const theme = () => document.documentElement.dataset.theme || 'auto';
const nameTheme = () => (themeButton.textContent = `Theme: ${theme()}`);
themeButton.addEventListener('click', () => {
  const next = themes[(themes.indexOf(theme()) + 1) % themes.length];
  if (next === 'auto') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = next;
  try {
    localStorage.setItem('vulcan-theme', next);
  } catch {
    // Private windows may refuse storage; the choice then lasts until the page closes.
  }
  nameTheme();
});
nameTheme();

/* ---- the settings demo ---- */
const layers = JSON.parse($('#demo-data').textContent);
const WORDS = { required: 'Required', preferred: 'Preferred' };
const HOLD = {
  required: 'If a repo differs, Vulcan’s check of it fails until it follows or you accept the difference.',
  preferred: 'If a repo differs, Vulcan says so. It is only advice.',
  open: 'Not chosen is not a no. Vulcan writes and checks nothing here until you choose.'
};
const state = Object.fromEntries(layers.map((l) => [l.id, { ...l.start }]));
let open = layers[0];

const choicesBox = $('[data-choices]');
const strictBox = $('[data-strictness]');
const rules = $('[data-rules]');
const more = $('[data-more]');
const status = $('[data-status]');
const strip = $('[data-strip]');
const chosen = (layer) => layer.choices.find((c) => c.id === state[layer.id].choice);

function paintMould(layer) {
  const button = $(`[data-layer="${layer.id}"]`);
  const choice = chosen(layer);
  button.dataset.state = choice ? state[layer.id].strictness : 'open';
  $('.mould-choice', button).textContent = choice ? choice.label : 'Not chosen';
  $('.mould-word', button).textContent = choice ? WORDS[state[layer.id].strictness] : '';
}

function paintRules() {
  const choice = chosen(open);
  if (!choice) rules.innerHTML = '<li class="none">No line about this.</li>';
  else if (!choice.lines.length)
    rules.innerHTML = '<li class="none">Kept in your settings. This choice adds no line to the file yet.</li>';
  // The lines are made by tools/landing-page/build.mjs and are already escaped.
  else rules.innerHTML = choice.lines.map((l) => `<li>${l}</li>`).join('');
  const left = choice ? choice.more : 0;
  more.hidden = !left;
  more.textContent = left === 1 ? 'One more line follows in the real file.' : `${left} more lines follow in the real file.`;
  $('[data-hold]').textContent = HOLD[choice ? state[open.id].strictness : 'open'];
}

/** Say it once to a screen reader, and on small screens in a strip, because the rule text is then below the fold. */
function tell(text) {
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

for (const button of $$('.mould')) {
  button.addEventListener('click', () => {
    open = layers.find((l) => l.id === button.dataset.layer);
    for (const b of $$('.mould')) b.setAttribute('aria-pressed', String(b === button));
    // An empty mould is filled by the press; a filled one is only opened.
    if (!chosen(open)) state[open.id] = { choice: open.choices[0].id, strictness: 'preferred' };
    paintMould(open);
    paintControls();
    paintRules();
    tell(`${open.title}: ${chosen(open).label}.`);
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

/* ---- dry run, real run, run it again ---- */
const RUNS = {
  dry: { state: 'planned', word: 'Planned', flag: '--dry', note: 'Nothing is made. Each step is an empty place, waiting.' },
  real: { state: 'done', word: 'Done', flag: '', note: 'Every step fills its place, in this order. If one fails, Vulcan says which.' },
  again: { state: 'kept', word: 'Already there', flag: '', note: 'Everything is there, so there is nothing to do. Running it twice is safe.' }
};
for (const input of $$('input[name="run"]')) {
  input.addEventListener('change', () => {
    const run = RUNS[input.value];
    $$('.step').forEach((step, i) => {
      step.style.setProperty('--wait', `${i * 24}ms`);
      step.dataset.state = run.state;
      $('.step-state', step).textContent = run.word;
    });
    $('[data-run-flag]').textContent = run.flag;
    $('[data-run-note]').textContent = run.note;
  });
}

/* ---- copy ---- */
for (const box of $$('.command')) {
  const button = Object.assign(document.createElement('button'), { type: 'button', className: 'button copy', textContent: 'Copy' });
  button.setAttribute('aria-live', 'polite');
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText($('code', box).textContent);
      button.textContent = 'Copied';
    } catch {
      getSelection().selectAllChildren($('code', box));
      button.textContent = 'Selected';
    }
    setTimeout(() => (button.textContent = 'Copy'), 2000);
  });
  box.append(button);
}
