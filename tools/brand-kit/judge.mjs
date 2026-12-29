// Step 3: thirty judges score, then argue, then vote.
//   node judge.mjs --run=<folder> --sheets --pick=1g0,1o2,...   makes one shuffled sheet per judge (needs PLAYWRIGHT)
//   K=<Vercel AI Gateway key> node judge.mjs --run=<folder> --score   each judge scores alone, without names or numbers
//   K=... node judge.mjs --run=<folder> --argue   the five best: each judge reads the case for and against, answers, votes
//   node judge.mjs --run=<folder> --tally   panel.json and panel.md
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { args, browser, postJson, readJson, runDir, seeded, writeJson } from './shared.mjs';

export const DIMS = ['idea', 'distinct', 'small', 'craft', 'feel', 'own'];
const MODELS = ['anthropic/claude-sonnet-5.6', 'openai/gpt-6.2-sol', 'google/gemini-4-hydrogen'];
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const mean = (list) => list.reduce((a, b) => a + b, 0) / list.length;

export function shuffled(list, seed) {
  const random = seeded(seed);
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export function personas(text) {
  const list = [...text.matchAll(/^(\d+)\. \*\*(.+?)\*\* — (.+)$/gm)].map((m) => ({
    i: Number(m[1]),
    name: m[2],
    look: m[3]
  }));
  if (list.length !== 30) throw new Error(`30 personas are needed, found ${list.length}`);
  return list;
}

/** Scores and first votes to one table, best mean first. */
export function rank(ballots) {
  const ids = Object.keys(ballots[0].scores);
  return ids
    .map((id) => ({
      id,
      mean: mean(ballots.flatMap((b) => DIMS.map((d) => b.scores[id][d]))),
      first: ballots.filter((b) => b.top3[0] === id).length,
      top3: ballots.filter((b) => b.top3.includes(id)).length,
      worst: ballots.filter((b) => b.worst === id).length,
      dims: Object.fromEntries(DIMS.map((d) => [d, mean(ballots.map((b) => b.scores[id][d]))]))
    }))
    .sort((a, b) => b.mean - a.mean || b.first - a.first);
}

/** The last vote, one round at a time: the logo with the fewest first choices goes until one has more than half. */
export function runoff(rankings) {
  let left = [...new Set(rankings.flat())];
  const rounds = [];
  for (;;) {
    const votes = Object.fromEntries(left.map((id) => [id, 0]));
    for (const r of rankings) {
      const choice = r.find((id) => left.includes(id));
      if (choice) votes[choice]++;
    }
    rounds.push(votes);
    const order = [...left].sort((a, b) => votes[b] - votes[a]);
    const cast = Object.values(votes).reduce((a, b) => a + b, 0);
    if (votes[order[0]] * 2 > cast || order.length === 1) return { winner: order[0], rounds };
    const least = votes[order.at(-1)];
    const lowest = order.filter((id) => votes[id] === least);
    if (lowest.length === left.length) return { winner: null, tied: lowest, rounds };
    left = left.filter((id) => !lowest.includes(id));
  }
}

/**
 * The dark version of a mark, in place on RGBA pixels (PANT-4005). Without it
 * a black logo vanishes on the dark square and the judges mark it down for
 * that alone. When at least a tenth of the mark is dark, nearly grey ink
 * (black, charcoal), every nearly grey pixel has its lightness turned around:
 * the ink turns light and white counters turn dark, so the shape survives.
 * Colour stays, and a mark without dark ink stays as it is. Self-contained,
 * because the sheet page runs it from its source.
 */
export function darkInk(data) {
  const grey = (i) =>
    Math.max(data[i], data[i + 1], data[i + 2]) - Math.min(data[i], data[i + 1], data[i + 2]) <= 60;
  const dark = (i) =>
    Math.max(data[i], data[i + 1], data[i + 2]) + Math.min(data[i], data[i + 1], data[i + 2]) < 256;
  let seen = 0;
  let ink = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 128) continue;
    seen++;
    if (grey(i) && dark(i)) ink++;
  }
  if (!seen || ink * 10 < seen) return data;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 0 || !grey(i)) continue;
    data[i] = 255 - data[i];
    data[i + 1] = 255 - data[i + 1];
    data[i + 2] = 255 - data[i + 2];
  }
  return data;
}

const dataUrl = (f) => `data:image/png;base64,${fs.readFileSync(f).toString('base64')}`;

async function makeSheets(run, judges, picks) {
  const dir = path.join(run, 'panel');
  fs.mkdirSync(dir, { recursive: true });
  const images = Object.fromEntries(
    picks.map((id) => [id, dataUrl(path.join(run, 'marks', `${id}.png`))])
  );
  const b = await browser();
  const queue = [...judges];
  const work = async () => {
    const p = await b.newPage({ viewport: { width: 1500, height: 900 } });
    await p.setContent(
      `<style>body{margin:0;padding:16px;background:#fff;font:700 26px system-ui;display:grid;grid-template-columns:repeat(5,1fr);gap:14px}div{border:1px solid #ccc;padding:8px;text-align:center}.big{width:170px;height:170px;display:block;margin:auto}p{display:flex;justify-content:space-between;align-items:center;margin:8px 0 0}canvas{width:60px;height:60px;image-rendering:pixelated}i{background:#141716;padding:6px}i img{width:48px;display:block}.one{width:52px;filter:brightness(0)}</style>`
    );
    await p.addScriptTag({ content: `window.darkInk = ${darkInk}` });
    for (let j = queue.shift(); j; j = queue.shift()) {
      const { i } = j;
      const key = Object.fromEntries(shuffled(picks, i).map((id, n) => [LETTERS[n], id]));
      await p.evaluate(
        async ([key, images]) => {
          document.body.innerHTML = Object.entries(key)
            .map(
              ([l, id]) =>
                `<div>${l}<img class="big" src="${images[id]}"><p><img width="48" src="${images[id]}"><canvas width="18" height="18"></canvas><i><img src="${images[id]}"></i><img class="one" src="${images[id]}"></p></div>`
            )
            .join('');
          await Promise.all([...document.images].map((m) => m.decode()));
          for (const d of document.querySelectorAll('div')) {
            const big = d.querySelector('.big');
            const x = d.querySelector('canvas').getContext('2d');
            x.imageSmoothingQuality = 'high';
            x.drawImage(big, 0, 0, 18, 18);
            // On the dark square, the dark version of the mark: its ink turned light.
            const dark = document.createElement('canvas');
            dark.width = big.naturalWidth;
            dark.height = big.naturalHeight;
            const y = dark.getContext('2d');
            y.drawImage(big, 0, 0);
            const px = y.getImageData(0, 0, dark.width, dark.height);
            window.darkInk(px.data);
            y.putImageData(px, 0, 0);
            const onDark = d.querySelector('i img');
            onDark.src = dark.toDataURL();
            await onDark.decode();
          }
        },
        [key, images]
      );
      await p.screenshot({ path: path.join(dir, `sheet-${i}.png`), fullPage: true });
      writeJson(path.join(dir, `key-${i}.json`), key);
    }
  };
  await Promise.all([work(), work(), work(), work()]);
  await b.close();
}

async function ask(model, image, text) {
  const content = [
    { type: 'image_url', image_url: { url: dataUrl(image) } },
    { type: 'text', text }
  ];
  const r = await postJson(
    'https://ai-gateway.vercel.sh/v1/chat/completions',
    { authorization: `Bearer ${process.env.K}` },
    { model, max_tokens: 12000, messages: [{ role: 'user', content }] }
  );
  const s = r.choices[0].message.content;
  return JSON.parse(s.slice(s.indexOf('{'), s.lastIndexOf('}') + 1));
}

/** Asks every judge at once, keeps each answer as a file, and only asks the missing ones again. */
async function everybody(judges, dir, prefix, one) {
  const missing = judges.filter(({ i }) => !fs.existsSync(path.join(dir, `${prefix}-${i}.json`)));
  await Promise.all(
    missing.map(async (j) => {
      for (let t = 1; t <= 3; t++) {
        try {
          writeJson(path.join(dir, `${prefix}-${j.i}.json`), await one(j, MODELS[j.i % 3]));
          return;
        } catch (e) {
          if (t === 3) console.log(`error judge ${j.i}: ${e.message}`);
        }
      }
    })
  );
  const have = judges.filter(({ i }) => fs.existsSync(path.join(dir, `${prefix}-${i}.json`)));
  console.log(`${prefix}: ${have.length} of ${judges.length} judges`);
  if (have.length < judges.length) process.exitCode = 1;
  return have.map(({ i }) => readJson(path.join(dir, `${prefix}-${i}.json`)));
}

const who = (j) =>
  `You are one judge on a panel. Judge only as this person: ${j.name}. How they usually look at software: ${j.look} Here you judge logos: use this person's taste, needs and eyesight.`;

async function score(run, judges, about) {
  const dir = path.join(run, 'panel');
  return everybody(judges, dir, 'score', async (j, model) => {
    const key = readJson(path.join(dir, `key-${j.i}.json`));
    const letters = Object.keys(key);
    const a = await ask(
      model,
      path.join(dir, `sheet-${j.i}.png`),
      `${who(j)}

The product: ${about}

The picture has ${letters.length} logo candidates with letters ${letters.join(' ')}. The order is random and means nothing. For each: large on top; below, from left to right: at 48 px, at 18 px shown enlarged (a browser tab), on a dark background (a dark mark is shown with its greys turned around), and in one colour.

Score every letter from 1 to 10, using the whole range; no more than three may get the same score in one column:
idea: how well it says what the product is, without a caption
distinct: you would not mix it up with another company's logo
small: still itself at 48 and 18 px
craft: balance, clean shapes, works on dark and in one colour
feel: right for this product, nothing unpleasant or misread
own: you would be glad to see it on your computer every day
"sees" is what this person takes it for at first glance, at most 6 words, honest, also when it is awkward.

Answer with JSON only:
{"logos":{"A":{"sees":"","idea":0,"distinct":0,"small":0,"craft":0,"feel":0,"own":0}, ...every letter...},"top3":["","",""],"worst":"","for":"the best case for your first choice, at most 40 words","against":"the hardest thing to say against your first choice, at most 25 words"}`
    );
    const scores = {};
    for (const l of letters) {
      if (!DIMS.every((d) => a.logos?.[l]?.[d] >= 1 && a.logos[l][d] <= 10))
        throw new Error(`score of ${l}`);
      scores[key[l]] = a.logos[l];
    }
    if (
      a.top3?.length !== 3 ||
      new Set(a.top3).size !== 3 ||
      ![...a.top3, a.worst].every((l) => key[l])
    )
      throw new Error('top3 or worst');
    return {
      judge: j.name,
      model,
      scores,
      top3: a.top3.map((l) => key[l]),
      worst: key[a.worst],
      for: a.for,
      against: a.against
    };
  });
}

async function argue(run, judges, about, ballots) {
  const dir = path.join(run, 'panel');
  const finalists = rank(ballots)
    .slice(0, 5)
    .map((r) => r.id);
  const cases = Object.fromEntries(
    finalists.map((id) => [
      id,
      {
        for: ballots
          .filter((b) => b.top3[0] === id)
          .map((b) => b.for)
          .slice(0, 4),
        against: [
          ...ballots
            .filter((b) => b.top3[0] === id)
            .map((b) => b.against)
            .slice(0, 3),
          ...ballots
            .filter((b) => b.worst === id)
            .map((b) => `Somebody put it last. They see: ${b.scores[id].sees}`)
            .slice(0, 3)
        ],
        seen: ballots.map((b) => b.scores[id].sees)
      }
    ])
  );
  return everybody(judges, dir, 'vote', async (j, model) => {
    const key = readJson(path.join(dir, `key-${j.i}.json`));
    const letter = Object.fromEntries(Object.entries(key).map(([l, id]) => [id, l]));
    const mine = readJson(path.join(dir, `score-${j.i}.json`));
    const lines = shuffled(finalists, j.i + 100)
      .map(
        (id) =>
          `${letter[id]}\n  for: ${cases[id].for.join(' | ') || 'nobody put it first'}\n  against: ${cases[id].against.join(' | ') || 'nothing said'}\n  taken for: ${cases[id].seen.join('; ')}`
      )
      .join('\n');
    const a = await ask(
      model,
      path.join(dir, `sheet-${j.i}.png`),
      `${who(j)}

The product: ${about}

You scored these logos alone. Your first choice was ${letter[mine.top3[0]]}. Now the panel argues about the five best. What the others said, without names:
${lines}

Answer the strongest argument against your own view as this person would: hold your ground or change your mind, but not to be polite. Then rank the five, best first.
Answer with JSON only: {"answer":"at most 50 words","ranking":["","","","",""],"must_fix":"the one change your first choice needs, or empty"}`
    );
    const ranking = a.ranking?.map((l) => key[l]);
    if (
      ranking?.length !== 5 ||
      new Set(ranking).size !== 5 ||
      !ranking.every((id) => finalists.includes(id))
    )
      throw new Error('ranking');
    return {
      judge: j.name,
      model,
      before: mine.top3[0],
      ranking,
      answer: a.answer,
      must_fix: a.must_fix
    };
  });
}

function tally(run, judges) {
  const dir = path.join(run, 'panel');
  const all = (p) =>
    judges
      .map(({ i }) => path.join(dir, `${p}-${i}.json`))
      .filter((f) => fs.existsSync(f))
      .map(readJson);
  const ballots = all('score');
  const votes = all('vote');
  const table = rank(ballots);
  const end = votes.length ? runoff(votes.map((v) => v.ranking)) : null;
  const moved = votes.filter((v) => v.before !== v.ranking[0]).length;
  writeJson(path.join(run, 'panel.json'), {
    judges: ballots.length,
    votes: votes.length,
    table,
    runoff: end,
    moved
  });
  const cell = (s) =>
    String(s ?? '')
      .replace(/\|/g, '/')
      .replace(/\s+/g, ' ');
  const lines = [
    '# What the panel says',
    '',
    `${ballots.length} AI judges scored alone; ${votes.length} then argued and voted. They stand in for people and are not people. The owner decides.`,
    '',
    '| Logo | Score | Put first | In top 3 | Put last |',
    '| --- | --- | --- | --- | --- |',
    ...table.map((r) => `| ${r.id} | ${r.mean.toFixed(2)} | ${r.first} | ${r.top3} | ${r.worst} |`)
  ];
  if (end)
    lines.push(
      '',
      '## The vote after arguing',
      '',
      end.winner
        ? `**${end.winner}** wins. ${moved} of ${votes.length} judges changed their first choice.`
        : `A tie between ${end.tied.join(' and ')}.`,
      '',
      ...end.rounds.map(
        (r, i) =>
          `${i + 1}. ${Object.entries(r)
            .sort((a, b) => b[1] - a[1])
            .map(([id, n]) => `${id}: ${n}`)
            .join(', ')}`
      ),
      '',
      '| Judge | First choice before | After | What they said |',
      '| --- | --- | --- | --- |',
      ...votes.map(
        (v) => `| ${cell(v.judge)} | ${v.before} | ${v.ranking[0]} | ${cell(v.answer)} |`
      )
    );
  fs.writeFileSync(path.join(run, 'panel.md'), `${lines.join('\n')}\n`);
  console.log(
    lines.slice(4, end ? 4 + table.length + 8 + end.rounds.length : undefined).join('\n')
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const run = runDir();
  const { about } = readJson(path.join(run, 'brief.json'));
  const file = process.env.PERSONAS;
  if (!file) throw new Error("PERSONAS=<Ariadne's personas-30.md> is needed");
  const judges = personas(fs.readFileSync(file, 'utf8'));
  if (args.sheets) {
    const picks = args.pick.split(',');
    if (picks.length < 5 || picks.length > 20) throw new Error('5 to 20 logos can be judged');
    await makeSheets(run, judges, picks);
    console.log(`sheets for ${judges.length} judges`);
  }
  if (args.score) await score(run, judges, about);
  if (args.argue)
    await argue(
      run,
      judges,
      about,
      judges.map(({ i }) => readJson(path.join(run, 'panel', `score-${i}.json`)))
    );
  if (args.tally) tally(run, judges);
}
