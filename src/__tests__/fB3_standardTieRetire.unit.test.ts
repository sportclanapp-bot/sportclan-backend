/**
 * Badminton Phase 2 · F-B-3 (pair rows BM-M44 / BM-M69, 2 Dec 2026): a retirement in a STANDARD-order team tie
 * (badminton S1 D1 S2 / S1 D1 S2 D2 S3, stored as rules.rubbers; table tennis's Corbillon too) ended the whole tie for
 * the other team — the rubber-only rule (N-R7-S108) was gated on rules.tie (an own list) alone. playsTie is the gate.
 */
import { playsTie } from '../utils/tieCore';
import { rollupTieSpec } from '../controllers/scoring.controller';
import { standardRules, tieSpecOf } from '../utils/matchRules';

test('a standard order (rules.rubbers 3 / 5) plays a tie; so does an own list; a single match does not', () => {
  expect([playsTie({ rubbers: 3 }), playsTie({ rubbers: 5 }), playsTie({ tie: { rubbers: [], win: 'first' } })]).toEqual([true, true, true]);
  expect([playsTie({ rubbers: null }), playsTie({ rubbers: 0 }), playsTie({}), playsTie(null), playsTie(undefined)]).toEqual([false, false, false, false, false]);
});

test('in a standard badminton tie (S1 D1 S2) a retirement in S1 gives S1 only: 0–1, D1 next', () => {
  const rules = { ...standardRules('badminton'), bestOf: 1, rubbers: 3 };
  const spec = tieSpecOf('badminton', rules)!;
  const pt = (s: 'A' | 'B', n: number) => Array.from({ length: n }, () => ({ event_type: 'score', payload: { team_side: s } }));
  const t = rollupTieSpec('badminton', rules, spec, [...pt('A', 5), ...pt('B', 3), { event_type: 'note', payload: { kind: 'retire', team_side: 'A' } }], (p: any) => (p?.team_side === 'B' ? 'B' : 'A'));
  expect(t.results.map((r) => [r.key, r.winner])).toEqual([['S1', 'B']]);
  expect([t.tie.rubbersA, t.tie.rubbersB, t.tie.decided, t.rubber]).toEqual([0, 1, null, 2]);
});
