/**
 * P2C-22 (Dipak, 1 Dec 2026) · the ICC "half-way" withdrawal rule: a team that
 * withdrew having played fewer than half its table matches has every result
 * deleted; half or more, its results stand. Walkovers (its own withdrawal's
 * included) and fixtures both sides had left are not "played".
 */
import { deletedWithdrawn, tableInputs, withdrawnRule, playedOnField, settingsRefusal, storedSettings } from '../utils/tournamentSettings';

const done = (a: string, b: string) => ({ team_a_id: a, team_b_id: b, status: 'completed', score_summary: {} });
const wo = (a: string, b: string) => ({ team_a_id: a, team_b_id: b, status: 'abandoned', score_summary: { walkover: true } });
const nr = (a: string, b: string) => ({ team_a_id: a, team_b_id: b, status: 'abandoned', score_summary: {} });
const both = (a: string, b: string) => ({ team_a_id: a, team_b_id: b, status: 'abandoned', score_summary: { withdrawnBoth: true } });

// W is in a 6-team league: 5 matches.
const league = (playedByW: number) => {
  const opp = ['A', 'B', 'C', 'D', 'E'];
  return opp.map((o, i) => (i < playedByW ? done('W', o) : wo('W', o)));
};

describe('P2C-22 half-way rule', () => {
  test('fewer than half played → deleted (2 of 5)', () => {
    expect([...deletedWithdrawn({ withdrawnResults: 'halfway' }, league(2), ['W'])]).toEqual(['W']);
  });
  test('exactly half or more played → kept (3 of 5; 2 of 4)', () => {
    expect(deletedWithdrawn({ withdrawnResults: 'halfway' }, league(3), ['W']).size).toBe(0);
    expect(deletedWithdrawn({ withdrawnResults: 'halfway' }, league(4).slice(0, 4).map((m, i) => (i < 2 ? m : wo('W', 'X' + i))), ['W']).size).toBe(0);
  });
  test('a no-result on the field counts as played; walkovers and both-withdrawn fixtures do not', () => {
    expect(playedOnField(nr('W', 'A'))).toBe(true);
    expect(playedOnField(wo('W', 'A'))).toBe(false);
    expect(playedOnField(both('W', 'A'))).toBe(false);
    expect(playedOnField({ status: 'scheduled' })).toBe(false);
    // 2 completed + 1 NR of 5 = 3 played → kept; the same with the NR a walkover → 2 → deleted
    const ms = [done('W', 'A'), done('W', 'B'), nr('W', 'C'), wo('W', 'D'), wo('W', 'E')];
    expect(deletedWithdrawn({ withdrawnResults: 'halfway' }, ms, ['W']).size).toBe(0);
    ms[2] = both('W', 'C');
    expect([...deletedWithdrawn({ withdrawnResults: 'halfway' }, ms, ['W'])]).toEqual(['W']);
  });
  test('each withdrawn team is judged on its own matches', () => {
    const ms = [...league(1), done('V', 'A'), done('V', 'B'), wo('V', 'C')];
    expect([...deletedWithdrawn({ withdrawnResults: 'halfway' }, ms, ['W', 'V'])]).toEqual(['W']);
  });
  test('no table match at all → deleted', () => {
    expect([...deletedWithdrawn({ withdrawnResults: 'halfway' }, [done('A', 'B')], ['W'])]).toEqual(['W']);
  });
  test('delete and keep are unchanged', () => {
    expect([...deletedWithdrawn({ withdrawnResults: 'delete' }, league(5), ['W'])]).toEqual(['W']);
    expect(deletedWithdrawn({ withdrawnResults: 'keep' }, league(0), ['W']).size).toBe(0);
    expect(deletedWithdrawn({}, league(0), ['W']).size).toBe(0);
    expect(deletedWithdrawn(null, league(0), ['W']).size).toBe(0);
  });
  test('tableInputs drops a deleted team and every match it is in; keeps a kept one', () => {
    const ms = [...league(2), done('A', 'B')];
    const out = tableInputs({ withdrawnResults: 'halfway' }, ['W', 'A', 'B', 'C', 'D', 'E'], ms, ['W']);
    expect(out.teamIds).toEqual(['A', 'B', 'C', 'D', 'E']);
    expect(out.matches).toEqual([done('A', 'B')]);
    const kept = tableInputs({ withdrawnResults: 'halfway' }, ['W', 'A'], league(3), ['W']);
    expect(kept.teamIds).toEqual(['W', 'A']);
    expect(kept.matches).toHaveLength(5);
  });
  test('settings: halfway is accepted and stored; others refused', () => {
    expect(settingsRefusal('cricket', 'league', { withdrawnResults: 'halfway' })).toBeNull();
    expect(settingsRefusal('cricket', 'league', { withdrawnResults: 'auto' })).not.toBeNull();
    expect((storedSettings({ withdrawnResults: 'halfway' } as any, { v: 1 } as any) as any).withdrawnResults).toBe('halfway');
    expect((storedSettings({ withdrawnResults: 'keep' } as any, { v: 1, withdrawnResults: 'halfway' } as any) as any).withdrawnResults).toBeUndefined();
    expect(withdrawnRule({ withdrawnResults: 'halfway' })).toBe('halfway');
    expect(withdrawnRule({ withdrawnResults: 'nonsense' })).toBe('keep');
  });
});
