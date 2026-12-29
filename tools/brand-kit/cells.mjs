// Image models often draw a sheet of four logos where one was asked for. This finds the single logos in such a sheet.

/** Stretches of `true`, joined when the empty space between them is smaller than `gap`. */
function runs(filled, gap) {
  const out = [];
  let end = -Infinity;
  filled.forEach((f, i) => {
    if (!f) return;
    if (i - end > gap) out.push([i, i]);
    else out.at(-1)[1] = i;
    end = i;
  });
  return out;
}

/**
 * The boxes [left, top, right, bottom] of the logos in a picture. `solid(x, y)` says whether a pixel belongs to a logo.
 * Two by two and strips of three or more are cut. A mark of two parts beside each other stays whole.
 */
export function cells(width, height, solid) {
  const box = ([x0, y0, x1, y1]) => {
    const cols = Array(width).fill(0);
    const rows = Array(height).fill(0);
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++)
        if (solid(x, y)) {
          cols[x]++;
          rows[y]++;
        }
    return { cols: cols.map((n) => n > 1), rows: rows.map((n) => n > 1) };
  };
  const trim = (b) => {
    const { cols, rows } = box(b);
    return cols.includes(true) && rows.includes(true)
      ? [cols.indexOf(true), rows.indexOf(true), cols.lastIndexOf(true), rows.lastIndexOf(true)]
      : null;
  };
  const whole = trim([0, 0, width - 1, height - 1]);
  if (!whole) return [];
  const [, top, , bottom] = whole;
  const columns = runs(box(whole).cols, width * 0.025);
  const sizes = columns.map(([a, b]) => b - a + 1);
  const alike = Math.max(...sizes) < 1.8 * Math.min(...sizes);
  if (columns.length < 2 || !alike) return [whole];
  // the empty band nearest the middle of the height, in every column at once
  const bands = runs(box(whole).rows, height * 0.01);
  const middle = bands
    .slice(1)
    .map(([start], i) => ({
      from: bands[i][1],
      to: start,
      off: Math.abs((bands[i][1] + start) / 2 - (top + bottom) / 2)
    }))
    .sort((a, b) => a.off - b.off)[0];
  const split = columns.length === 2 && middle && middle.off < (bottom - top) * 0.15;
  if (!split && columns.length === 2) return [whole];
  const lines = split
    ? [
        [top, middle.from],
        [middle.to, bottom]
      ]
    : [[top, bottom]];
  return lines
    .flatMap(([y0, y1]) => columns.map(([x0, x1]) => trim([x0, y0, x1, y1])))
    .filter(Boolean);
}
