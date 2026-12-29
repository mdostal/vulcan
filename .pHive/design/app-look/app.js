// Makes the drawings answer when you press something. It shows the intended behaviour; nothing is saved anywhere.
(function () {
  const { esc, ic, ABOUT, LEVEL, LAYERS } = globalThis.V;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const NONE = 'Vulcan writes and checks nothing here until you choose.';

  // A button that can't be used stays focusable, so nobody loses their place after a save.
  const able = (b, on) => (on ? b.removeAttribute('aria-disabled') : b.setAttribute('aria-disabled', 'true'));
  const isAble = (b) => b.getAttribute('aria-disabled') !== 'true';
  // The one place where Changed and Saved take turns. The word Saved is put in when it happens, so it is read out.
  const mark = (el, state, words = 'Saved') => {
    const m = $('.mark', el);
    if (m.dataset.mark === state) return;
    m.dataset.mark = state;
    if (state !== 'idle') $('[data-ok]', m).textContent = state === 'saved' ? words : '';
  };
  const say = (t) => ($('#say').textContent = t);
  // Badge: the same shapes stay in the page and only change class, so the bars fill one after the other.
  const setBadge = (b, s) => {
    b.className = `badge b-${s ?? 'not'}`;
    $$('rect', b).forEach((r, i) => r.classList.toggle('on', i < (LEVEL[s]?.[1] ?? 0)));
    $('.bw', b).textContent = LEVEL[s]?.[0] ?? 'Not chosen';
  };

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
    // The mould of the row follows the answer you are giving. The rack above keeps showing what is saved.
    li.classList.toggle('empty', !b.s);
    setBadge($('.ls .badge', li), b.s);
    able($('[data-save]', li), changed && b.s && b.c && b.c !== 'Pick one');
    if (changed) mark(li, 'changed');
    else if ($('.mark', li).dataset.mark === 'changed') mark(li, 'idle');
    $('[data-was]', li).textContent = a.s ? `Saved now: ${a.c}, ${LEVEL[a.s][0]}, ${a.w ? `“${a.w}”` : 'no reason written'}.` : 'Saved now: not chosen.';
    $('[data-about]', li).textContent = ABOUT[b.c] ?? '';
    word(li);
  };
  const word = (li) => ($('[data-word]', li).textContent = li.classList.contains('open') ? 'Close' : saved.get(li).s ? 'Edit' : 'Choose');
  // One ember button: it belongs to the layer that was touched last.
  const current = (li) => $$('[data-save]').forEach((b) => b.classList.toggle('go', li.contains(b)));
  const restore = (li) => {
    const v = saved.get(li);
    $('[data-choice]', li).value = v.c || ($('[data-choice]', li).tagName === 'SELECT' ? 'Pick one' : '');
    $('[data-why]', li).value = v.w;
    $$('input[type=radio]', li).forEach((r) => (r.checked = r.value === v.s));
    v.d.split('|').forEach((x, i) => {
      const f = $$('[data-detail]', li)[i];
      if (f) f.value = x;
    });
  };
  const put = (li, on) => {
    li.classList.toggle('open', on);
    $('[data-edit]', li).setAttribute('aria-expanded', on);
    if (!on && !li.classList.contains('changed')) mark(li, 'idle');
    word(li);
  };
  const open = (li, on) => {
    const at = li.getBoundingClientRect().top;
    if (on) {
      current(li);
      $$('.layer.open').forEach((x) => x !== li && !x.classList.contains('changed') && put(x, false));
    }
    put(li, on);
    // Another row may have closed above this one: scroll by the same amount before the next frame, so this one stays put.
    scrollBy({ top: li.getBoundingClientRect().top - at, behavior: 'instant' });
  };
  const show = (li, v) => {
    const id = li.dataset.layer;
    saved.set(li, v);
    const kind = `s-${v.s ?? 'not'}`;
    for (const c of $$(`[data-cell=${id}], [data-mini=${id}]`)) {
      c.className = `cell ${kind}`;
      const b = $('.badge', c);
      if (b) setBadge(b, v.s);
      if (!v.s || v.s === 'off') $('.dot', c)?.remove();
    }
    $('.lw', li).innerHTML = v.s ? `<p class="ch">${esc(v.c)}${ABOUT[v.c] ? `<span class="about">${ABOUT[v.c]}</span>` : ''}</p><p class="why">${v.w ? `Why: ${esc(v.w)}` : 'No reason written.'}</p>` : `<p class="why">${NONE}</p>`;
    if (!v.s || v.s === 'off') $('.rd', li)?.remove();
    const all = [...saved.values()];
    const off = all.filter((x) => x.s === 'off').length;
    const none = [...saved].filter(([, x]) => !x.s).map(([x]) => x.dataset.layer);
    $('#count').textContent = `${all.length} layers: ${all.length - off - none.length} chosen, ${off} off, ${none.length} not chosen.`;
    $('.opn h3').textContent = none.length === 1 ? '1 layer is not chosen' : `${none.length} layers are not chosen`;
    $('.opn').hidden = !none.length;
    $('#open-layers').innerHTML = none.map((x) => `<li><a class="lk" href="#${x}">${LAYERS.find((l) => l.id === x).n}</a></li>`).join('');
    state(li);
  };
  const dlg = $('#lower');
  const ask = (li, name, to, yes) => {
    const [kind, , repo] = LAYERS.find((x) => x.id === li.dataset.layer).d ?? [];
    $('h2', dlg).textContent = to === 'Not chosen' ? `Mark ${name} as not chosen?` : `Lower ${name} to ${to}?`;
    $('#lower-p').textContent = `A repo that differs will no longer block. ${kind === 'blocking' ? `${repo} blocks today, and that ends.` : kind ? `${repo} differs today and is already accepted, so nothing changes there.` : 'No repo differs today.'} The next run writes the new rule into every repo.`;
    $('[data-yes]', dlg).textContent = to === 'Not chosen' ? 'Mark as not chosen' : `Lower to ${to}`;
    // close() gives focus back to the button that opened it. That button stays focusable after the save.
    $('[data-yes]', dlg).onclick = () => { dlg.close(); yes(); };
    $('[data-no]', dlg).onclick = () => dlg.close();
    dlg.showModal();
  };
  $$('[data-layer]').forEach((li) => {
    if (!$('[data-form]', li)) return;
    const name = $('.ln', li).textContent;
    saved.set(li, read(li));
    state(li);
    const save = () => {
      show(li, read(li));
      mark(li, 'saved', 'Saved. The next run uses this.');
    };
    $('[data-edit]', li).onclick = () => open(li, !li.classList.contains('open'));
    li.addEventListener('input', () => { current(li); state(li); });
    $('[data-cancel]', li).onclick = () => { restore(li); state(li); open(li, false); $('[data-edit]', li).focus({ preventScroll: true }); };
    $('form', li).onsubmit = (e) => {
      e.preventDefault();
      if (!isAble($('[data-save]', li))) return;
      const to = read(li).s;
      if (saved.get(li).s === 'required' && to !== 'required') ask(li, name, LEVEL[to][0], save);
      else save();
    };
    const un = $('[data-unchoose]', li);
    if (un) un.onclick = () => {
      const go = () => {
        $$('input[type=radio]', li).forEach((r) => (r.checked = false));
        $('[data-why]', li).value = '';
        show(li, { ...read(li), s: null });
        open(li, false);
        $('[data-edit]', li).focus({ preventScroll: true });
        say(`${name} is not chosen now. Vulcan writes and checks nothing there.`);
      };
      saved.get(li).s === 'required' ? ask(li, name, 'Not chosen', go) : go();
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
    icons.onchange = () => { able(btn, val() !== now); mark(icons, val() === now ? 'idle' : 'changed'); };
    icons.onsubmit = (e) => {
      e.preventDefault();
      if (!isAble(btn)) return;
      now = val();
      $('#bar-icon').src = `../../brand/logo/${now}/favicon/app-icon.svg`;
      $('#tab-icon').href = `../../brand/logo/${now}/favicon/favicon.svg`;
      $$('.pick', icons).forEach((p) => ($('.now', p).hidden = $('input', p).value !== now));
      able(btn, false);
      mark(icons, 'saved', `Saved. Vulcan now shows ${now === 'maker' ? 'the maker' : 'the furnace'}.`);
    };
  }

  // Review on a phone: the layers that were kept are folded.
  if (matchMedia('(max-width: 760px)').matches) $('.kept')?.removeAttribute('open');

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

  // Single fields: the button shows on a change and stays while it has focus. The field changed last holds the ember one.
  $$('[data-field]').forEach((f) => {
    const i = $('input', f);
    const b = $('.fr .btn', f);
    const val = () => (i.type === 'checkbox' ? i.checked : i.value);
    let was = f.matches('.changed, .failed') ? null : val();
    if (!$('.mark', f)) return;
    i.addEventListener('input', () => {
      const on = val() !== was;
      $$('[data-field] .btn.go').forEach((x) => x.classList.remove('go'));
      f.classList.toggle('changed', on);
      able(b, on);
      b.classList.toggle('go', on);
      mark(f, on ? 'changed' : 'idle');
    });
    b.onclick = () => {
      if (!isAble(b)) return;
      was = val();
      f.classList.remove('changed');
      b.classList.remove('go');
      able(b, false);
      mark(f, 'saved');
    };
  });

  // Map: the picked repo is named in the panel.
  $$('.node').forEach((n) => (n.onclick = () => { $$('.node').forEach((x) => x.setAttribute('aria-pressed', x === n)); $('#ph').textContent = n.textContent; }));
})();
