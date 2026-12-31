// Makes every logo file from source/*.json. The shapes are the owner's pick: colours may follow the
// ground, the shapes are never redrawn.
// Run: PLAYWRIGHT=/path/to/a/package.json/with/playwright node .pHive/brand/logo/build.mjs
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const at = (...p) => path.join(import.meta.dirname, ...p);
const write = (file, data) => fs.writeFileSync(at(file), data);
const INK = "#3a3532";
const GROUND = "#e6e4e0"; // cold ash
const LIGHT = { ash: GROUND, charcoal: INK, steel: "#3e6690", ember: "#c1440e", heat: "#f47b36" };
const DARK = {
  maker: { charcoal: "#ece8e2", steel: "#6f9bc8", ember: "#d9541a", heat: "#ff9a63" },
  furnace: {
    ash: "#ece8e2",
    charcoal: "#7b736b",
    steel: "#6f9bc8",
    ember: "#d9541a",
    heat: "#ff9a63",
  },
};
// In one colour the ember of the furnace is left open, or its eye and its fire would close up.
const OPEN = { maker: [], furnace: ["ash", "ember"] };

const { chromium } = createRequire(process.env.PLAYWRIGHT)("playwright");
const browser = await chromium.launch();
const page = await browser.newPage();
async function shot(html, width, height, file) {
  await page.setViewportSize({ width, height });
  await page.setContent(
    `<style>*{margin:0}body{width:${width}px;height:${height}px;overflow:hidden}svg{display:block}</style>${html}`,
    { waitUntil: "networkidle" },
  );
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: at(file), omitBackground: true });
}
const sized = (svg, width, height) =>
  svg.replace("<svg ", `<svg width="${width}" height="${height}" `);

for (const icon of ["maker", "furnace"]) {
  const mark = JSON.parse(fs.readFileSync(at(`source/${icon}.json`), "utf8"));
  const [w, h] = mark.box;
  const air = Math.round(h * 0.04);
  const box = [-air, -air, w + 2 * air, h + 2 * air];
  const square = (side) => [(w - side) / 2, (h - side) / 2, side, side];
  const small = square(Math.max(w, h) * 1.04);
  const tileBox = square(Math.max(w, h) * 1.28);

  const shapes = Object.entries(mark.shapes);
  const parts = (colours) =>
    shapes
      .filter(([name]) => colours[name])
      .map(([name, s]) => `<path fill="${colours[name]}" fill-rule="evenodd" d="${s.d}"/>`)
      .join("");
  const svg = (view, inner) =>
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${view.join(" ")}" role="img" aria-label="Vulcan">${inner}</svg>\n`;
  const one = (colour) =>
    Object.fromEntries(shapes.map(([n]) => [n, OPEN[icon].includes(n) ? null : colour]));
  const tile = (radius) => {
    const [x, y, side] = tileBox;
    const ground = `<rect x="${x}" y="${y}" width="${side}" height="${side}" rx="${side * radius}" fill="${GROUND}"/>`;
    return svg(tileBox, ground + parts(LIGHT));
  };

  write(`${icon}/color/logo-color.svg`, svg(box, parts(LIGHT)));
  write(`${icon}/color/logo-color-dark.svg`, svg(box, parts(DARK[icon])));
  write(`${icon}/mono/logo-black.svg`, svg(box, parts(one(INK))));
  write(`${icon}/mono/logo-white.svg`, svg(box, parts(one("#ffffff"))));
  write(`${icon}/favicon/app-icon.svg`, tile(0.2));
  const dark = shapes.map(([n]) => `.${n}{fill:${DARK[icon][n]}}`).join("");
  const following = shapes
    .map(([n, s]) => `<path class="${n}" fill="${LIGHT[n]}" fill-rule="evenodd" d="${s.d}"/>`)
    .join("");
  write(
    `${icon}/favicon/favicon.svg`,
    svg(small, `<style>@media (prefers-color-scheme:dark){${dark}}</style>${following}`),
  );

  const high = (width) => Math.round((width * box[3]) / box[2]);
  for (const [name, width] of [
    ["1x", 512],
    ["2x", 1024],
    ["3x", 1536],
  ]) {
    for (const [suffix, colours] of [
      ["", LIGHT],
      ["-dark", DARK[icon]],
    ]) {
      const html = sized(svg(box, parts(colours)), width, high(width));
      await shot(html, width, high(width), `${icon}/color/logo-color${suffix}@${name}.png`);
    }
  }
  await shot(
    sized(svg(box, parts(one(INK))), 512, high(512)),
    512,
    high(512),
    `${icon}/mono/logo-mono@1x.png`,
  );
  const sizes = [16, 32, 48];
  for (const n of sizes) {
    await shot(sized(svg(small, parts(LIGHT)), n, n), n, n, `${icon}/favicon/favicon-${n}.png`);
  }
  await shot(sized(tile(0), 180, 180), 180, 180, `${icon}/favicon/apple-touch-icon-180.png`);
  await shot(sized(tile(0.2), 1024, 1024), 1024, 1024, `${icon}/favicon/app-icon-1024.png`);
  await shot(sized(tile(0), 512, 512), 512, 512, `${icon}/social/avatar-square-512.png`);

  const font = `<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@700&family=IBM+Plex+Sans&display=swap">`;
  const share = (width, height, tall, name, line) => {
    const logo = sized(svg(box, parts(LIGHT)), Math.round((tall * box[2]) / box[3]), tall);
    const words = `<div><div style="font:700 ${name}px/1 'Space Grotesk'">Vulcan</div><div style="font:400 ${line}px/1.35 'IBM Plex Sans';margin-top:${line * 0.6}px;max-width:15em">You say once how your repos are made, and every one comes out that way.</div></div>`;
    return `${font}<div style="width:${width}px;height:${height}px;background:${GROUND};color:${INK};display:flex;align-items:center;justify-content:center;gap:${Math.round(tall * 0.16)}px">${logo}${words}</div>`;
  };
  await shot(share(1200, 630, 430, 130, 34), 1200, 630, `${icon}/social/social-1200x630.png`);
  await shot(share(1500, 500, 350, 116, 30), 1500, 500, `${icon}/social/social-1500x500.png`);

  // favicon.ico holds the three small PNGs as they are
  const images = sizes.map((n) => [n, fs.readFileSync(at(`${icon}/favicon/favicon-${n}.png`))]);
  const head = Buffer.alloc(6);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(images.length, 4);
  let offset = 6 + 16 * images.length;
  const entries = images.map(([n, data]) => {
    const e = Buffer.alloc(16);
    e[0] = e[1] = n;
    e.writeUInt16LE(1, 4);
    e.writeUInt16LE(32, 6);
    e.writeUInt32LE(data.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += data.length;
    return e;
  });
  write(
    `${icon}/favicon/favicon.ico`,
    Buffer.concat([head, ...entries, ...images.map(([, d]) => d)]),
  );
}
await browser.close();
