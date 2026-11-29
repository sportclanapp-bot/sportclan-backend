/**
 * E64 · NEW-2 unblocked (Dipak, 29 Nov 2026: "follow the official Laws of Cricket"): obstructing the field,
 * handled the ball, hit the ball twice, timed out and "other" are NOT the bowler's wicket. They stay a team
 * wicket and the batter is out. Run-outs and retirements stay not credited, as before; bowled / caught / lbw /
 * stumped / hit wicket and the gully outs stay the bowler's.
 */
import { aggregateCricketPlayers } from '../controllers/scoring.controller';
import { bowlerCredited, sideTotals } from '../utils/cricketRules';

const BAT = 'bat-1'; const BOWL = 'bowl-1';
const wicket = (payload: Record<string, unknown>) => ({ event_type: 'wicket', payload: { team_side: 'A', batsman_id: BAT, batsman_name: 'Sam', bowler_id: BOWL, bowler_name: 'Bo', ...payload } });
const RARE = ['obstructing_the_field', 'handled_the_ball', 'hit_the_ball_twice', 'timed_out', 'other'];

test.each(RARE)('%s: not the bowler’s wicket, the batter is out, the team loses a wicket, no "b Bowler"', (kind) => {
  const ev = wicket({ wicket_type: kind, ...(kind === 'timed_out' ? { is_extra: true } : {}) });
  const p = aggregateCricketPlayers([ev]);
  expect(p[BOWL]!.bowl_wickets).toBe(0);
  expect(p[BAT]!.out).toBe(true);
  expect(p[BAT]!.dismissal_bowler).toBeUndefined();
  expect(sideTotals([ev] as never, 'A', 10).wickets).toBe(1);
});
test('the rule, kind by kind', () => {
  for (const k of [...RARE, 'run_out', 'retired_hurt', 'retired_out', 'retired_not_out']) expect([k, bowlerCredited(k)]).toEqual([k, false]);
  for (const k of ['bowled', 'caught', 'lbw', 'stumped', 'hit_wicket', 'hit_roof', 'one_tip_one_hand', 'six_and_out', '']) expect([k, bowlerCredited(k)]).toEqual([k, true]);
});
test('the bowler’s own wickets still count beside them', () => {
  const p = aggregateCricketPlayers([wicket({ wicket_type: 'bowled' }), wicket({ wicket_type: 'obstructing_the_field' }), wicket({ wicket_type: 'caught' })]);
  expect(p[BOWL]!.bowl_wickets).toBe(2);
});

// L3 review: the profile's fallback count (no stored innings stats) reads the same rule.
import fs from 'fs';
import path from 'path';
test('the profile fallback counts wickets taken with the shared rule', () => {
  const s = fs.readFileSync(path.join(__dirname, '../controllers/users.controller.ts'), 'utf8');
  expect(s).toContain('if (bowlerCredited(wt)) wkts++;');
  expect(s).not.toContain("if (wt !== 'runout' && wt !== 'retired' && wt !== 'retiredhurt' && wt !== 'retiredout' && wt !== 'retirednotout') wkts++;");
});
