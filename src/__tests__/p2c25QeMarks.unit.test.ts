/** P2C-25 (Dipak, 1 Dec 2026) · Q / E marks once certain, by points only (a tie on points counts against the team). */
import { qeMarks, finalMarks } from '../utils/qeMarks';

const t = (id: string, points: number, remaining: number, out = false) => ({ id, points, remaining, out });
const marks = (m: Map<string, string>) => Object.fromEntries([...m.entries()].sort());

test('group of 4, top 2 through, 2 points a win, 1 match left each', () => {
  // A 6 (most 8), B 4 (6), C 2 (4), D 0 (2)
  const m = qeMarks([t('A', 6, 1), t('B', 4, 1), t('C', 2, 1), t('D', 0, 1)], 2, 2);
  // A: only B can reach 6 → Q. B: A and C (most 4) can reach 4 → not certain. D: most 2 < A 6, B 4 → E. C: only A above its 4.
  expect(marks(m)).toEqual({ A: 'Q', D: 'E' });
});

test('a tie on points counts against the team (net run rate can’t make it certain)', () => {
  // B 4, C 2 with one match left: C can reach 4 = B → with A also able, B isn't certain
  const m = qeMarks([t('A', 4, 1), t('B', 4, 1), t('C', 2, 1), t('D', 0, 1)], 2, 2);
  expect(m.get('B')).toBeUndefined();
  expect(m.get('A')).toBeUndefined();
  expect(m.get('D')).toBe('E'); // most 2: A and B already have 4
  expect(m.get('C')).toBeUndefined(); // most 4 = A's and B's 4: a tie isn't certain either way
});

test('the best next-placed: one more team must be above before E', () => {
  const ts = [t('A', 6, 0), t('B', 6, 0), t('C', 2, 1), t('D', 0, 1)];
  expect(qeMarks(ts, 2, 2).get('C')).toBe('E'); // A, B above C's most 4
  expect(qeMarks(ts, 2, 2, { nextPlace: true }).get('C')).toBeUndefined(); // it may still be a best third
  expect(qeMarks(ts, 2, 2, { nextPlace: true }).get('D')).toBeUndefined(); // D most 2: only A, B above, C's 2 isn't more
  expect(qeMarks([t('A', 6, 0), t('B', 6, 0), t('C', 4, 0), t('D', 0, 1)], 2, 2, { nextPlace: true }).get('D')).toBe('E');
});

test('withdrawn teams take no place and get no mark; the adjusted points are what counts', () => {
  const m = qeMarks([t('W', 10, 0, true), t('A', 4, 1), t('B', 1, 1), t('C', 0, 1)], 1, 2);
  expect(m.has('W')).toBe(false);
  expect(m.get('A')).toBe('Q'); // B most 3, C most 2 < 4
  expect(m.get('C')).toBe('E');
});

test('no places → no marks; walkover points above a win are the most a match is worth', () => {
  expect(qeMarks([t('A', 9, 0)], 0, 2).size).toBe(0);
  expect(qeMarks([t('A', 6, 0), t('B', 3, 1)], 1, 3).get('A')).toBeUndefined(); // a match worth 3 (a walkover): B can reach 6
  expect(qeMarks([t('A', 6, 0), t('B', 3, 1)], 1, 2).get('A')).toBe('Q'); // worth 2: B's most is 5
});

test('finalMarks: places Q, the rest E; the next place waits for the best next-placed; teams level for lots unmarked', () => {
  expect(marks(finalMarks(['A', 'B', 'C', 'D'], 2))).toEqual({ A: 'Q', B: 'Q', C: 'E', D: 'E' });
  expect(marks(finalMarks(['A', 'B', 'C', 'D'], 2, { nextPlace: true }))).toEqual({ A: 'Q', B: 'Q', D: 'E' });
  expect(marks(finalMarks(['A', 'B', 'C', 'D'], 2, { nextPlace: true, nextDecided: new Set(['C']) }))).toEqual({ A: 'Q', B: 'Q', C: 'Q', D: 'E' });
  expect(marks(finalMarks(['A', 'B', 'C', 'D'], 2, { nextPlace: true, nextDecided: new Set() }))).toEqual({ A: 'Q', B: 'Q', C: 'E', D: 'E' });
  expect(marks(finalMarks(['A', 'B', 'C', 'D'], 2, { unsettled: new Set(['B', 'C']) }))).toEqual({ A: 'Q', D: 'E' });
});
