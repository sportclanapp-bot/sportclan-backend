/**
 * TD-2 (Dipak, 4 Dec 2026) · TT-064 / TT-150 — the server refuses the expedite rule once at least 18
 * points have been scored in the game (ITTF Law 2.15.2), 38 in a game to 21 (AD-42). Before: only
 * once both had target − 2, so 10-8 was let in.
 */
jest.mock('../utils/supabase', () => ({ supabase: { from: jest.fn(() => { throw new Error('no db in this test'); }) } }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'table-tennis' })) /* review #6: the server's own slug */ }));
// eslint-disable-next-line import/first
import { validateScoringEvent } from '../controllers/scoring.controller';
// eslint-disable-next-line import/first
import { expediteCutoff, expediteTooLate, standardRules } from '../utils/matchRules';

const match = (target: number, a: number, b: number) => ({ id: 'm1', status: 'live', sport_id: 's', tournament_id: null, team_a_id: null, team_b_id: null,
  rules: { ...standardRules('tabletennis'), target }, score_summary: { A: { points: a }, B: { points: b } } });
const note = { event_type: 'note', payload: { kind: 'expedite' } };

test('the figures: 18 to 11, 38 to 21', () => {
  expect([expediteCutoff(11), expediteCutoff(21), expediteCutoff(undefined)]).toEqual([18, 38, 18]);
  expect([expediteTooLate(11, 9, 8), expediteTooLate(11, 10, 8)]).toEqual([false, true]);
});

test.each([
  [11, 6, 4, true], [11, 9, 8, true], [11, 10, 8, false], [11, 8, 10, false], [11, 9, 9, false],
  [21, 18, 12, true], [21, 19, 18, true], [21, 20, 18, false], [21, 19, 19, false],
])('to %i at %i-%i: allowed %s', async (target, a, b, allowed) => {
  const r = await validateScoringEvent('m1', match(target, a, b) as never, note as never);
  if (allowed) expect(r).toBeNull();
  else expect([r?.status, r?.body.code, r?.body.error]).toEqual([409, 'EXPEDITE_TOO_LATE', `The expedite rule can’t come in once ${target === 21 ? 38 : 18} points have been scored in the game.`]);
});
