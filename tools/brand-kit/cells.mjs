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
    // a few specks in the background are not a logo
    return {
      cols: cols.map((n) => n > 1 + (y1 - y0) * 0.006),
      rows: rows.map((n) => n > 1 + (x1 - x0) * 0.006)
    };
  };
  const trim = (b) => {
    const { cols, rows } = box(b);
    return cols.includes(true) && rows.includes(true)
      ? [cols.indexOf(true), rows.indexOf(true), cols.lastIndexOf(true), rows.lastIndexOf(true)]
      : null;
  };
  const whole = trim([0, 0, width - 1, height - 1]);
  if (!whole) return [];
  const [left, top, right, bottom] = whole;
  // the marks beside each other in one row, or nothing when they are too different to be a sheet
  const across = (y0, y1) => {
    const found = runs(box([left, y0, right, y1]).cols, width * 0.012);
    const sizes = found.map(([a, b]) => b - a + 1);
    return Math.max(...sizes) < 1.8 * Math.min(...sizes)
      ? found.map(([x0, x1]) => trim([x0, y0, x1, y1])).filter(Boolean)
      : [];
  };
  const bands = runs(box(whole).rows, height * 0.008);
  const middle = bands
    .slice(1)
    .map(([start], i) => ({
      from: bands[i][1],
      to: start,
      off: Math.abs((bands[i][1] + start) / 2 - (top + bottom) / 2)
    }))
    .sort((a, b) => a.off - b.off)[0];
  if (middle && middle.off < (bottom - top) * 0.15) {
    const rows = [across(top, middle.from), across(middle.to, bottom)];
    if (rows.every((r) => r.length === 2 || r.length === 3)) return rows.flat();
  }
  const strip = across(top, bottom);
  return strip.length > 2 ? strip : [whole];
}
