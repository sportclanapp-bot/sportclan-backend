/**
 * E64 FINAL FIXES · L3 FF-N1: net run rate (the 'score_rate' step) is not in the generic
 * per-row criterion table any more. It read the ROUNDED 3-decimal figure; both callers
 * stepped around it, but the next one that reached it the generic way would have ordered
 * by the rounded figure again. Now only the exact fractions (nrrRankKeys) order by it.
 */
import fs from 'fs';
import path from 'path';
import { computeStats, rankTeams } from '../utils/standings';

const SRC = fs.readFileSync(path.join(__dirname, '..', 'utils', 'standings.ts'), 'utf8');
/** The GLOBAL_CRITERION object literal's body. */
const table = (): string => {
  const at = SRC.indexOf('const GLOBAL_CRITERION');
  expect(at).toBeGreaterThan(-1);
  const open = SRC.indexOf('= {', at);
  return SRC.slice(open, SRC.indexOf('\n};', open));
};

it('the generic criterion table has no score_rate entry (no path to the rounded figure)', () => {
  expect(table()).toContain('score_diff: (s) => s.diff'); // it is the right block
  expect(table()).not.toMatch(/\bscore_rate\s*:/);
});

it('and NRR still orders the ladder: the exact rate, X (+1.26149…) above Y (+1.26146…), both shown +1.261', () => {
  const cm = (a: string, b: string, w: string, A: [number, number], B: [number, number]) => ({ team_a_id: a, team_b_id: b, winner_team_id: w, status: 'completed', overs: 20,
    score_summary: { A: { runs: A[0], score: A[0], balls: A[1], wickets: 3, all_out: false }, B: { runs: B[0], score: B[0], balls: B[1], wickets: 3, all_out: false } } });
  const ms = [cm('X', 'Z', 'X', [156, 112], [136, 115]), cm('Y', 'W', 'Y', [146, 115], [125, 118])] as never[];
  const pts = { win: 2, draw: 1, loss: 0 } as never;
  const t = computeStats(['W', 'X', 'Y', 'Z'], ms, undefined, pts);
  expect([t.get('X')!.nrr, t.get('Y')!.nrr]).toEqual([1.261, 1.261]);
  expect(rankTeams(['W', 'X', 'Y', 'Z'], ms, ['nrr', 'score_diff'], pts)).toEqual(['X', 'Y', 'W', 'Z']);
});
