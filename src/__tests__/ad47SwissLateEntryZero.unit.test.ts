/**
 * AD-47 changed (Dipak, 4 Dec 2026): a late entrant to a Swiss scores 0 for each round it missed, by default; the
 * organiser's setting "Give late entrants half points for missed rounds" (settings.swiss.lateEntry = 'half') gives the
 * table's draw value instead. Every sport with a Swiss: chess (½), carrom, and the team Swiss of the racket sports
 * (table tennis with ITTF points: 1.5). L enters after round 2 was paired and has played nothing; rounds 1–2 are its missed rounds.
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
// eslint-disable-next-line import/first
import { swissContext, swissLateRounds, swissPairRound } from '../controllers/tournaments.controller';
// eslint-disable-next-line import/first
import { computeStats } from '../utils/standings';

const T = 'tad47';
const m = (id: string, round: number, a: string, b: string, w: string) => ({ id, tournament_id: T, team_a_id: a, team_b_id: b, winner_team_id: w, status: 'completed', voided_at: null, bracket: null, round, score_summary: {}, scheduled_at: null, match_no: Number(id) });
const ITTF = { win: 2, draw: 1.5, loss: 1, noResult: null, walkoverWin: null, walkoverLoss: 0, sets: null };

async function lateRow(slug: string, swissExtra: Record<string, unknown>, points?: Record<string, unknown>) {
  db = fakeDb({
    sports: [{ id: `s-${slug}`, slug }],
    tournaments: [{ id: T, name: 'Swiss', sport_id: `s-${slug}`, format: 'swiss', entry_kind: slug === 'chess' || slug === 'carrom' ? 'singles' : 'team', settings: { swiss: { rounds: 4, tpn: ['A', 'B', 'C', 'D'], paired: 2, ...swissExtra }, ...(points ? { points } : {}) }, tiebreaker_rules: [] }],
    tournament_entries: ['A', 'B', 'C', 'D', 'L'].map((x) => ({ tournament_id: T, team_id: x, status: 'approved', team: { name: x } })),
    matches: [m('1', 1, 'A', 'B', 'A'), m('2', 1, 'C', 'D', 'C'), m('3', 2, 'A', 'C', 'A'), m('4', 2, 'B', 'D', 'B')],
  });
  const ctx = (await swissContext(T))!;
  const { late, virtual } = swissLateRounds(ctx, 3);
  const stats = computeStats(ctx.scoreIds, [...ctx.ms, ...virtual] as never[], undefined, ctx.pts);
  const L = stats.get('L')!;
  return { kinds: late.filter((x) => x.team === 'L').map((x) => `${x.round}:${x.kind}`), points: L.points, played: L.played, drawn: L.drawn, ctx };
}

describe('AD-47 · a Swiss late entrant’s missed rounds', () => {
  it.each([['chess', undefined], ['carrom', undefined], ['table-tennis', ITTF], ['badminton', undefined]])('%s: 0 a missed round by default (not played, no points)', async (slug, pts) => {
    const r = await lateRow(slug, {}, pts as never);
    expect(r.kinds).toEqual(['1:zero', '2:zero']);
    expect([r.points, r.played, r.drawn]).toEqual([0, 0, 0]);
  });
  it('chess with the setting on: ½ a missed round (a draw: played, drawn)', async () => {
    const r = await lateRow('chess', { lateEntry: 'half' });
    expect(r.kinds).toEqual(['1:half', '2:half']);
    expect([r.points, r.played, r.drawn]).toEqual([1, 2, 2]);
  });
  it('table tennis (ITTF points 2 / 1.5 / 1) with the setting on: 1.5 a missed round', async () => {
    const r = await lateRow('table-tennis', { lateEntry: 'half' }, ITTF);
    expect(r.kinds).toEqual(['1:half', '2:half']);
    expect([r.points, r.played, r.drawn]).toEqual([3, 2, 2]);
  });
  it('the pairing of round 3 sees the same scores: by default L sits with the 0-point players', async () => {
    const { ctx } = await lateRow('chess', {});
    const { late } = swissPairRound(ctx, 3);
    expect(late.filter((x) => x.team === 'L').map((x) => x.kind)).toEqual(['zero', 'zero']);
  });
});

// eslint-disable-next-line import/first
import { changedDrawKey, settingsRefusal, storedSettings } from '../utils/tournamentSettings';
describe('AD-47 · the setting (server copy)', () => {
  it('can change after the draw (only the rounds are fixed); the server’s fields stay; off = no lateEntry', () => {
    const current = { v: 1, swiss: { rounds: 5, paired: 2, tpn: ['a', 'b'] } } as never;
    expect(changedDrawKey(current, { swiss: { rounds: 5, lateEntry: 'half' } })).toBeNull();
    expect(changedDrawKey(current, { swiss: { rounds: 6 } })).toBe('swiss');
    const on = storedSettings({ swiss: { rounds: 5, lateEntry: 'half' } } as never, current) as { swiss: Record<string, unknown> };
    expect(on.swiss).toMatchObject({ rounds: 5, paired: 2, tpn: ['a', 'b'], lateEntry: 'half' });
    expect((storedSettings({ swiss: { rounds: 5 } } as never, on as never) as { swiss: Record<string, unknown> }).swiss.lateEntry).toBeUndefined();
  });
  it.each(['chess', 'carrom'])('%s: half or nothing accepted, anything else refused', (sport) => {
    expect(settingsRefusal(sport, 'swiss', { v: 1, swiss: { rounds: 5, lateEntry: 'half' } } as never)).toBeNull();
    expect(settingsRefusal(sport, 'swiss', { v: 1, swiss: { rounds: 5, lateEntry: 'full' } } as never)?.error).toMatch(/score nothing or half a point/);
  });
});
