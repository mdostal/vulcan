// Makes the drawings answer when you press something. It shows the intended behaviour; nothing is saved anywhere.
(function () {
  const { esc, ic, LEVEL, bars, badge, LAYERS } = globalThis.V;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const done = (t) => `<div class="note n-done">${ic('tick')}<div><p><b>Saved.</b> ${t}</p></div></div>`;

  // Settings: one layer open at a time, edited and saved on its own.
  const read = (li) => ({
    c: $('[data-choice]', li).value,
    w: $('[data-why]', li).value.trim(),
    s: $('input[type=radio]:checked', li)?.value ?? null,
    d: $$('[data-detail]', li).map((x) => x.value).join('|')
  });
  const saved = new Map();
  const state = (li) => {
    const a = saved.get(li);
    const b = read(li);
    const changed = JSON.stringify(a) !== JSON.stringify(b);
    li.classList.toggle('changed', changed);
    $('.chg', li).hidden = !changed;
    $('[data-save]', li).disabled = !changed || !b.s || !b.c || b.c === 'Pick one';
    $('[data-was]', li).textContent = !changed
      ? 'Nothing has changed yet.'
      : a.s
        ? `Saved now: ${a.c}, ${LEVEL[a.s][0]}, ${a.w ? `“${a.w}”` : 'no reason written'}.`
        : 'Not chosen until you save.';
    if (changed) $('[data-status]', li).innerHTML = '';
  };
  // One ember button: it belongs to the layer that was touched last.
  const current = (li) => $$('[data-save]').forEach((b) => b.classList.toggle('go', li.contains(b)));
  const restore = (li) => {
    const v = saved.get(li);
    $('[data-choice]', li).value = v.c;
    $('[data-why]', li).value = v.w;
    $$('input[type=radio]', li).forEach((r) => (r.checked = r.value === v.s));
    v.d.split('|').forEach((x, i) => {
      const f = $$('[data-detail]', li)[i];
      if (f) f.value = x;
    });
  };
  const open = (li, on) => {
    if (on) current(li);
    $$('.layer.open').forEach((x) => x !== li && !x.classList.contains('changed') && open(x, false));
    li.classList.toggle('open', on);
    $('[data-edit]', li)?.setAttribute('aria-expanded', on);
    if (on && !saved.get(li).s) $('[data-status]', li).innerHTML = '';
  };
  const show = (li, v) => {
    const l = LAYERS.find((x) => x.id === li.dataset.layer);
    saved.set(li, v);
    li.classList.toggle('empty', !v.s);
    for (const c of $$(`[data-cell=${l.id}]`)) {
      c.className = `cell s-${v.s ?? 'not'}`;
      $('.cs', c).innerHTML = v.s ? bars(LEVEL[v.s][1]) + LEVEL[v.s][0] : 'Not chosen';
    }
    const rd = $('.rd', li)?.outerHTML ?? '';
    $('.lb', li).innerHTML = (v.s ? `<p class="ch">${esc(v.c)}</p><p class="why">${v.w ? `Why: ${esc(v.w)}` : 'No reason written.'}</p>` : '<p class="why">Vulcan writes and checks nothing here until you choose.</p>') + (v.s && v.s !== 'off' ? rd : '');
    $('.ls', li).innerHTML = badge(v.s);
    $('[data-edit]', li).firstChild.textContent = v.s ? 'Edit' : 'Choose';
    const all = [...saved.values()];
    const off = all.filter((x) => x.s === 'off').length;
    const not = all.filter((x) => !x.s).length;
    $('#count').textContent = `${all.length} layers: ${all.length - off - not} chosen, ${off} off, ${not} not chosen.`;
    state(li);
  };
  const ask = (name, to, yes) => {
    const d = $('#lower');
    $('h2', d).textContent = `Lower ${name} to ${to}?`;
    $('#lower-p').textContent = 'A repo that differs will no longer block. The next run writes the new rule into every repo.';
    $('[data-yes]', d).textContent = to === 'Not chosen' ? 'Mark as not chosen' : `Lower to ${to}`;
    $('[data-yes]', d).onclick = () => { d.close(); yes(); };
    $('[data-no]', d).onclick = () => d.close();
    d.showModal();
  };
  $$('[data-layer]').forEach((li) => {
    if (!$('[data-form]', li)) return;
    const name = $('.ln', li).textContent;
    saved.set(li, read(li));
    const save = () => {
      show(li, read(li));
      open(li, true);
      $('[data-status]', li).innerHTML = done('The next run uses this.');
    };
    $('[data-edit]', li).onclick = () => open(li, !li.classList.contains('open'));
    li.addEventListener('input', () => { current(li); state(li); });
    $('[data-cancel]', li).onclick = () => { restore(li); state(li); open(li, false); $('[data-edit]', li).focus(); };
    $('form', li).onsubmit = (e) => {
      e.preventDefault();
      const to = read(li).s;
      if (saved.get(li).s === 'required' && to !== 'required') ask(name, LEVEL[to][0], save);
      else save();
    };
    const un = $('[data-unchoose]', li);
    if (un) un.onclick = () => {
      const go = () => {
        $$('input[type=radio]', li).forEach((r) => (r.checked = false));
        $('[data-why]', li).value = '';
        show(li, { ...read(li), s: null });
        li.classList.remove('changed');
        open(li, false);
        $('[data-edit]', li).focus();
      };
      saved.get(li).s === 'required' ? ask(name, 'Not chosen', go) : go();
    };
  });
  // As drawn: the reason for the main language was typed and not saved.
  const ml = $('#main_language');
  if (ml) { $('[data-why]', ml).value = 'One set of tools for all repos.'; state(ml); }

  // The icon: bar and tab follow once it is saved.
  const icons = $('[data-icons]');
  if (icons) {
    let now = 'maker';
    const val = () => $('input:checked', icons).value;
    const btn = $('button', icons);
    icons.onchange = () => {
      btn.disabled = val() === now;
      $('[data-was]', icons).textContent = val() === now ? 'Nothing has changed yet.' : 'Changed, not saved.';
      $('[data-status]', icons).innerHTML = '';
    };
    icons.onsubmit = (e) => {
      e.preventDefault();
      now = val();
      $('#bar-icon').src = `../../brand/logo/${now}/favicon/app-icon.svg`;
      $('#tab-icon').href = `../../brand/logo/${now}/favicon/favicon.svg`;
      $$('.pick', icons).forEach((p) => ($('.now', p).hidden = $('input', p).value !== now));
      icons.onchange();
      $('[data-status]', icons).innerHTML = done(`Vulcan now shows ${now === 'maker' ? 'the maker' : 'the furnace'}.`);
    };
  }

  // Setup: the button says what it will do.
  $$('[name=set]').forEach((r) => (r.onchange = () => ($('.btn.go').textContent = `Continue with ${r.value === 'ours' ? 'Ours' : 'Plain'}`)));
  const walk = $('[data-walk]');
  if (walk) walk.addEventListener('input', () => ($('[data-keep]').textContent = 'Save choice and continue'));

  // Differences: two filters, both only hide rows.
  const filter = $('[data-filter]');
  if (filter) {
    const from = LAYERS.find((l) => l.id === new URLSearchParams(location.search).get('layer'));
    if (from) $('select', filter).value = from.n;
    const run = () => {
      const layer = $('select', filter).value;
      const mode = $('input:checked', filter).value;
      const rows = $$('.diffs tbody tr');
      rows.forEach((r) => (r.hidden = (layer !== 'All layers' && r.dataset.layer !== layer) || (mode === 'noreason' && r.dataset.reason === 'true') || (mode === 'required' && r.dataset.required !== 'true')));
      const n = rows.filter((r) => !r.hidden).length;
      $('#shown').textContent = n === 1 ? '1 difference shown.' : `${n} differences shown.`;
    };
    filter.onchange = run;
    run();
  }

  // Single fields: a change marks the field, and the field changed last holds the ember button.
  $$('[data-field]').forEach((f) => {
    const i = $('input', f);
    const b = $('button', f);
    const val = () => (i.type === 'checkbox' ? i.checked : i.value);
    let was = f.classList.contains('changed') ? null : val();
    const mark = (on) => { f.classList.toggle('changed', on); $('.chg', f).hidden = !on; b.disabled = !on; b.classList.toggle('go', on); };
    i.addEventListener('input', () => { $$('[data-field] .btn.go').forEach((x) => x.classList.remove('go')); mark(val() !== was); });
    b.onclick = () => { was = val(); mark(false); };
  });

  // Map: the picked repo is named in the panel.
  $$('.node').forEach((n) => (n.onclick = () => { $$('.node').forEach((x) => x.setAttribute('aria-pressed', x === n)); $('#ph').textContent = n.textContent; }));
})();
