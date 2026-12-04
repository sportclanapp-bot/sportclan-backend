/** TT-152 (table tennis Phase 2, 4 Dec 2026) · TT_TIES: the ITTF orders, positions and first-to (the backend's copy). */
import { tieSpecOf, rulesRefusal, standardRules } from '../utils/matchRules';

const tt = (rubbers: number) => tieSpecOf('table-tennis', { ...standardRules('tabletennis'), players: null, rubbers } as never);
const ix = (l: string) => 'ABCXYZ'.indexOf(l) % 3 + 1;
const pos = (label: string) => { const m = /^([ABC]) v ([XYZ])$/.exec(label); return m ? { a: [ix(m[1]!)], b: [ix(m[2]!)] } : {}; };
// ITTF: the Corbillon Cup (5: A–X, B–Y, doubles, A–Y, B–X, first to 3) and the Swaythling Cup (9 singles, first to 5)
const CORBILLON = ['A v X', 'B v Y', 'Doubles', 'A v Y', 'B v X'];
const SWAYTHLING = ['A v X', 'B v Y', 'C v Z', 'B v X', 'A v Z', 'C v Y', 'B v Z', 'C v X', 'A v Y'];

test('TT-152: the Corbillon tie — its order, singles by position, the doubles a free pair, first to 3', () => {
  const s = tt(5)!;
  expect(s.rubbers.map((r) => r.label)).toEqual(CORBILLON);
  expect(s.rubbers.map((r) => [r.players, r.a ?? null, r.b ?? null])).toEqual(CORBILLON.map((l) => (l === 'Doubles' ? [2, null, null] : [1, pos(l).a, pos(l).b])));
  expect(s.win).toBe('first');
});

test('TT-152: the Swaythling tie — its order, every rubber a singles by position, first to 5', () => {
  const s = tt(9)!;
  expect(s.rubbers.map((r) => r.label)).toEqual(SWAYTHLING);
  expect(s.rubbers.map((r) => [r.players, r.a, r.b])).toEqual(SWAYTHLING.map((l) => [1, pos(l).a, pos(l).b]));
  expect(s.win).toBe('first');
  expect(Math.ceil(s.rubbers.length / 2)).toBe(5);
});

test('TT-152: only 5 or 9 rubbers make a table tennis standard tie', () => {
  for (const n of [5, 9]) expect(rulesRefusal('tabletennis', { ...standardRules('tabletennis'), players: null, rubbers: n } as never)).toBeNull();
  for (const n of [3, 4, 7]) expect(rulesRefusal('tabletennis', { ...standardRules('tabletennis'), players: null, rubbers: n } as never)?.field).toBe('rubbers');
});
