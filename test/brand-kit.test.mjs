import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cells } from '../tools/brand-kit/cells.mjs';
import { DIMS, darkInk, personas, rank, runoff, shuffled } from '../tools/brand-kit/judge.mjs';

const inside = (boxes) => (x, y) =>
  boxes.some(([l, t, r, b]) => x >= l && x <= r && y >= t && y <= b);

test('a sheet of four is cut into four, also when a mark has a gap in its height', () => {
  const four = [
    [10, 10, 80, 40],
    [30, 45, 60, 80],
    [120, 10, 190, 40],
    [140, 45, 170, 80],
    [10, 120, 80, 150],
    [30, 155, 60, 190],
    [120, 120, 190, 150],
    [140, 155, 170, 190]
  ];
  assert.deepEqual(cells(200, 200, inside(four)), [
    [10, 10, 80, 80],
    [120, 10, 190, 80],
    [10, 120, 80, 190],
    [120, 120, 190, 190]
  ]);
});

test('a sheet whose two rows do not line up is cut too', () => {
  const four = [
    [10, 10, 95, 80],
    [110, 10, 190, 80],
    [10, 110, 85, 190],
    [92, 110, 190, 190]
  ];
  assert.deepEqual(cells(200, 200, inside(four)), four);
});

test('a strip of four is cut, a mark of two halves is not', () => {
  const strip = [0, 50, 100, 150].map((x) => [x, 80, x + 40, 120]);
  assert.equal(cells(200, 200, inside(strip)).length, 4);
  const faces = [
    [20, 20, 90, 180],
    [110, 20, 180, 180]
  ];
  assert.deepEqual(cells(200, 200, inside(faces)), [[20, 20, 180, 180]]);
  assert.deepEqual(
    cells(200, 200, () => false),
    []
  );
});

test('specks in the background do not keep a sheet together', () => {
  const four = [
    [20, 20, 90, 90],
    [110, 20, 180, 90],
    [20, 110, 90, 180],
    [110, 110, 180, 180]
  ];
  const specks = [0, 40, 99, 100, 101, 199].map((n) => [n, n, n, n]);
  assert.equal(cells(200, 200, inside([...four, ...specks])).length, 4);
});

test('the runoff drops the last one until somebody has more than half', () => {
  const votes = [
    ...Array(4).fill(['a', 'b', 'c']),
    ...Array(3).fill(['b', 'c', 'a']),
    ...Array(2).fill(['c', 'b', 'a'])
  ];
  const r = runoff(votes);
  assert.equal(r.winner, 'b');
  assert.deepEqual(r.rounds, [
    { a: 4, b: 3, c: 2 },
    { a: 4, b: 5 }
  ]);
});

test('a tie is said to be a tie', () => {
  const r = runoff([
    ['a', 'b'],
    ['b', 'a']
  ]);
  assert.equal(r.winner, null);
  assert.deepEqual(r.tied.sort(), ['a', 'b']);
});

test('scores are averaged over judges and best comes first', () => {
  const all = (n) => Object.fromEntries(DIMS.map((d) => [d, n]));
  const t = rank([
    { scores: { a: all(4), b: all(8) }, top3: ['b'], worst: 'a' },
    { scores: { a: all(6), b: all(7) }, top3: ['a', 'b'], worst: 'a' }
  ]);
  assert.deepEqual(
    t.map((r) => [r.id, r.mean, r.first, r.top3, r.worst]),
    [
      ['b', 7.5, 1, 2, 0],
      ['a', 5, 1, 1, 2]
    ]
  );
});

test('every judge has an own order, and the same one each time', () => {
  const list = [...'abcdefgh'];
  assert.deepEqual(shuffled(list, 3), shuffled(list, 3));
  assert.notDeepEqual(shuffled(list, 3), shuffled(list, 4));
  assert.deepEqual([...shuffled(list, 3)].sort(), list);
  assert.throws(() => personas('1. **One** — looks.'), /30 personas/);
});

test('the dark version of a black mark turns its greys around and keeps colour', () => {
  const px = Uint8ClampedArray.from([
    0,
    0,
    0,
    255, // black ink
    40,
    44,
    42,
    255, // charcoal ink
    250,
    250,
    250,
    255, // white counter: turns dark, so the shape survives
    200,
    30,
    40,
    255, // red: colour, kept
    0,
    0,
    0,
    0 // transparent
  ]);
  assert.deepEqual(
    [...darkInk(px)],
    [255, 255, 255, 255, 215, 211, 213, 255, 5, 5, 5, 255, 200, 30, 40, 255, 0, 0, 0, 0]
  );
});

test('a mark without dark ink stays as it is on the dark square', () => {
  // Red with a white counter and one black speck in twenty: under a tenth.
  const pixels = [...Array(19).fill([200, 30, 40, 255]), [0, 0, 0, 255], [255, 255, 255, 255]];
  const px = Uint8ClampedArray.from(pixels.flat());
  assert.deepEqual([...darkInk(px)], pixels.flat());
  // The page runs it from its source, so it must not close over anything.
  const again = new Function(`return ${darkInk}`)();
  assert.deepEqual([...again(Uint8ClampedArray.from([0, 0, 0, 255]))], [255, 255, 255, 255]);
});
