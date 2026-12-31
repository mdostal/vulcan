// Step 2: cut every candidate loose from its background and make the contact sheet for the person who decides.
// PLAYWRIGHT=<package.json> node prepare.mjs --run=<folder> [--whole]
// A sheet of several logos in one picture is cut into 1g0a, 1g0b, ...; --whole leaves every picture as it is.
import fs from 'node:fs';
import path from 'node:path';
import { args, browser, readJson, runDir } from './shared.mjs';

const run = runDir();
const { name, directions } = readJson(path.join(run, 'brief.json'));
const marks = path.join(run, 'marks');
fs.rmSync(marks, { recursive: true, force: true });
fs.mkdirSync(marks);
const raw = path.join(run, 'raw');
const all = fs
  .readdirSync(raw)
  .sort()
  .flatMap((d) =>
    fs
      .readdirSync(path.join(raw, d))
      .filter((f) => f.endsWith('.png'))
      .map((f) => ({ d, f: path.join(raw, d, f) }))
  );
// ids stay the same when more candidates come later: number, then the letter of the model, then its place
for (const c of all) {
  const [, dir, who] = c.d.match(/^(\d+)-(\w+)$/) ?? [];
  c.dir = dir ? Number(dir) : 0;
  c.id = dir
    ? `${dir}${{ gemini: 'g', gateway: 'o', xai: 'x' }[who]}${path.basename(c.f, '.png')}`
    : `${c.d}-${path.basename(c.f, '.png')}`;
}

const b = await browser();
/** Runs in the page: the colour of the corners becomes transparent, also inside the mark; every logo is trimmed. */
const cut = async ([src, cellsSource, sheets]) => {
  const { cells } = await import(cellsSource);
  const im = new Image();
  im.src = src;
  await im.decode();
  const c = document.createElement('canvas');
  c.width = im.width;
  c.height = im.height;
  const x = c.getContext('2d');
  x.fillStyle = '#fff';
  x.fillRect(0, 0, c.width, c.height);
  x.drawImage(im, 0, 0);
  const d = x.getImageData(0, 0, c.width, c.height);
  const a = d.data;
  const corners = [0, c.width - 1, c.width * (c.height - 1), c.width * c.height - 1].map((i) => [
    ...a.slice(i * 4, i * 4 + 3)
  ]);
  const bg = [0, 1, 2].map((k) => corners.map((q) => q[k]).sort((m, n) => m - n)[1]);
  // some models paint a light, speckled ground: then everything light and grey is ground
  const edge = Array.from({ length: c.width }, (_, n) => a[n * 4]);
  const speckled = Math.min(...bg) > 190 && Math.max(...edge) - Math.min(...edge) > 24;
  for (let i = 0; i < a.length; i += 4) {
    const rgb = [a[i], a[i + 1], a[i + 2]];
    const low = Math.min(...rgb);
    const far = speckled
      ? Math.max(200 - low, Math.max(...rgb) - low - 6)
      : Math.hypot(...rgb.map((v, k) => v - bg[k]));
    a[i + 3] = Math.max(0, Math.min(255, ((far - 18) / 34) * 255));
  }
  x.putImageData(d, 0, 0);
  const found = cells(c.width, c.height, (px, py) => a[(py * c.width + px) * 4 + 3] > 128);
  const all = [Math.min, Math.min, Math.max, Math.max].map((f, k) => f(...found.map((q) => q[k])));
  return (sheets || !found.length ? found : [all]).map(([l, t, r, u]) => {
    const o = document.createElement('canvas');
    o.width = o.height = 512;
    const k = 480 / (Math.max(r - l, u - t) + 1);
    const w = (r - l + 1) * k;
    const h = (u - t + 1) * k;
    const oc = o.getContext('2d');
    oc.imageSmoothingQuality = 'high';
    oc.drawImage(c, l, t, r - l + 1, u - t + 1, (512 - w) / 2, (512 - h) / 2, w, h);
    return o.toDataURL('image/png').split(',')[1];
  });
};
const cellsSource = `data:text/javascript;base64,${fs.readFileSync(new URL('cells.mjs', import.meta.url)).toString('base64')}`;
const queue = [...all];
const found = new Map();
await Promise.all(
  Array.from({ length: 4 }, async () => {
    const p = await b.newPage();
    for (let c = queue.shift(); c; c = queue.shift()) {
      const src = `data:image/png;base64,${fs.readFileSync(c.f).toString('base64')}`;
      const pngs = await p.evaluate(cut, [src, cellsSource, !args.whole]);
      if (!pngs.length) console.log(`empty ${c.id}`);
      found.set(
        c,
        pngs.map((png, n) => {
          const id = pngs.length > 1 ? `${c.id}${'abcdefgh'[n]}` : c.id;
          fs.writeFileSync(path.join(marks, `${id}.png`), Buffer.from(png, 'base64'));
          return { dir: c.dir, id };
        })
      );
    }
  })
);
await b.close();
const logos = all.flatMap((c) => found.get(c));

const esc = (s) => String(s).replace(/[&<>"]/g, (q) => `&#${q.charCodeAt(0)};`);
const card = (c) =>
  `<figure><img src="marks/${c.id}.png" alt=""><div><img src="marks/${c.id}.png" alt="" width="48"><img src="marks/${c.id}.png" alt="" width="18"><span><img src="marks/${c.id}.png" alt="" width="40"></span></div><figcaption>${c.id}</figcaption></figure>`;
const part = (n, title, text) => {
  const list = logos.filter((c) => c.dir === n);
  return list.length
    ? `<section><h2>${esc(title)}</h2><p>${esc(text)}</p><div class="g">${list.map(card).join('')}</div></section>`
    : '';
};
fs.writeFileSync(
  path.join(run, 'contact-sheet.html'),
  `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(name)}: logo candidates</title><style>body{font:16px/1.5 system-ui;margin:24px;background:#f4f4f2;color:#1b1b1a}h1,h2{line-height:1.2}section>p{max-width:46em}.g{display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:12px}figure{margin:0;background:#fff;border:1px solid #d8d8d4;border-radius:8px;padding:14px;text-align:center}figure>img{width:100%}figure div{display:flex;gap:12px;align-items:center;justify-content:center;margin:10px 0 4px}span{background:#141716;padding:6px;border-radius:6px;display:flex}figcaption{font-weight:700}</style><h1>${esc(name)}: logo candidates</h1><p>Large, then at 48 and 18 px and on dark. Name one by its number.</p>${directions.map((d, i) => part(i + 1, `${i + 1}. ${d.name}`, d.direction)).join('')}${part(0, 'Refined', 'Variants of a chosen one.')}</html>`
);
console.log(`${logos.length} logos from ${all.length} pictures, contact-sheet.html written`);
