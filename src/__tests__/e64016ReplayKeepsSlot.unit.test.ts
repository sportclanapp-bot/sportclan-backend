/**
 * E64-016 (E2E 64-team cricket knockout): "Replay the rest" set the fixture's time to the moment of
 * the decision — a Sat 5 Dec 11:30 fixture decided on 28 Nov read "Sat, 28 Nov · 11:03 pm". The match
 * now keeps its slot unless the organiser gives a new time (`at`); a time that isn't one is refused.
 * A casual match kept at its past slot is swept 48 h after the DECISION (Audit #57), not at once.
 */
import { fakeDb } from './helpers/fakeSupabase';

const id = (n: number) => `eeeeeeee-eeee-4eee-8eee-${String(n).padStart(12, '0')}`;
const T = id(1); const ORG = id(2); const M = id(10); const TA = id(20); const TB = id(21);
const SLOT = '2026-12-05T06:00:00.000Z'; // Sat 5 Dec, 11:30 am IST
const base = (extra: object = {}) => ({ id: M, sport_id: 'sp', tournament_id: T, created_by: ORG, status: 'live', round: 1, group_label: null, next_match_id: null, next_slot: null, winner_team_id: null, bracket: null, team_a_id: TA, team_b_id: TB, team_a_name: 'Tilak Road Tigers', team_b_name: 'Fatima Nagar Falcons', format: null, overs: 8, rules: null, score_summary: { A: { runs: 26, wickets: 1, balls: 14 }, B: { runs: 0, wickets: 0, balls: 0 } }, voided_at: null, scheduled_at: SLOT, ...extra });
let db = fakeDb({});
const mk = (m: object) => fakeDb({ matches: [m], tournaments: [{ id: T, created_by: ORG, parent_id: null }], tournament_organisers: [] });
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/sportCache', () => ({ getSport: jest.fn(async () => ({ slug: 'cricket' })), normSportSlug: (s: string) => s }));
jest.mock('../utils/knockout', () => ({ isKnockoutBracketMatch: jest.fn(async () => true) }));
jest.mock('../utils/abandonNote', () => ({ writeAbandonNotes: jest.fn(async () => undefined) }));
jest.mock('../controllers/tournaments.controller', () => ({ advanceTournamentWinner: jest.fn(async () => undefined), tournamentSettingsOf: jest.fn(async () => ({})) }));
const told: string[] = [];
jest.mock('../utils/notify', () => ({ notifyUsers: jest.fn(async (_ids: string[], n: { body: string }) => { told.push(n.body); }), matchAudienceIds: jest.fn(async () => ['u']), matchFollowerIds: jest.fn(async () => []) })); // P2-010: decide tells followers too

// eslint-disable-next-line import/first
import { decideMatch } from '../controllers/matchDecision.controller';
// eslint-disable-next-line import/first
import { replayDecidedSince, sweepUnplayedScheduledMatches } from '../controllers/matches.controller';

const run = async (body: object) => {
  const r: any = { statusCode: 200, body: null };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await decideMatch({ userId: ORG, params: { id: M }, body, query: {}, headers: {} } as any, r);
  return r;
};
const row = () => db.t('matches')[0]!;
beforeEach(() => { told.length = 0; });

describe('replay the rest', () => {
  test('no new time (as the 2.19.0 app sends it): the match keeps its slot, back to scheduled, score kept', async () => {
    db = mk(base());
    const r = await run({ decision: 'replay', reason: 'Heavy rain, ground waterlogged' });
    expect(r.statusCode).toBe(200);
    expect([row().status, row().scheduled_at, row().score_summary.A.runs]).toEqual(['scheduled', SLOT, 26]);
    expect(r.body.match.scheduled_at).toBe(SLOT);
    expect(row().score_summary.decision).toMatchObject({ kind: 'replay', reason: 'Heavy rain, ground waterlogged' });
    expect(told[0]).toBe('The match will be replayed from where it stopped — Heavy rain, ground waterlogged');
  });
  test('an empty time is the same as none', async () => {
    db = mk(base({ status: 'abandoned' }));
    expect((await run({ decision: 'replay', reason: 'Rain', at: '  ' })).statusCode).toBe(200);
    expect(row().scheduled_at).toBe(SLOT);
  });
  test('a match with no time yet stays without one ("to be rescheduled")', async () => {
    db = mk(base({ scheduled_at: null }));
    await run({ decision: 'replay', reason: 'Rain' });
    expect([row().status, row().scheduled_at]).toEqual(['scheduled', null]);
  });
  test('a new time: the match moves there, and everyone is told when', async () => {
    db = mk(base());
    const r = await run({ decision: 'replay', reason: 'Rain', at: '2026-12-05T11:50:00.000Z' });
    expect(r.statusCode).toBe(200);
    expect(row().scheduled_at).toBe('2026-12-05T11:50:00.000Z');
    expect(told[0]).toBe('The match will be replayed from where it stopped on Sat 5 Dec · 5:20 pm — Rain');
  });
  test('a time that isn\'t one is refused, and nothing changes', async () => {
    db = mk(base());
    for (const at of ['tomorrow', 42, { when: 'soon' }]) {
      const r = await run({ decision: 'replay', reason: 'Rain', at });
      expect([r.statusCode, r.body.code]).toEqual([400, 'BAD_TIME']);
    }
    expect([row().status, row().scheduled_at]).toEqual(['live', SLOT]);
  });
});

describe('the unplayed sweep counts a replay from the decision', () => {
  const ago = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
  test('a casual replay kept at its past slot waits 48 h from the decision; others are swept as before', async () => {
    db = fakeDb({ matches: [
      { id: 'replay-new', status: 'scheduled', scheduled_at: ago(200), tournament_id: null, score_summary: { decision: { kind: 'replay', at: ago(2) } } },
      { id: 'replay-old', status: 'scheduled', scheduled_at: ago(200), tournament_id: null, score_summary: { decision: { kind: 'replay', at: ago(50) } } },
      { id: 'never-played', status: 'scheduled', scheduled_at: ago(72), tournament_id: null, score_summary: {} },
      { id: 'no-summary', status: 'scheduled', scheduled_at: ago(72), tournament_id: null, score_summary: null },
    ] });
    expect(await sweepUnplayedScheduledMatches()).toEqual({ abandoned: 3 });
    const st = (x: string) => db.t('matches').find((m) => m.id === x)!.status;
    expect([st('replay-new'), st('replay-old'), st('never-played'), st('no-summary')]).toEqual(['scheduled', 'abandoned', 'abandoned', 'abandoned']);
  });
  test('replayDecidedSince', () => {
    const cut = '2026-11-27T00:00:00.000Z';
    expect(replayDecidedSince({ decision: { kind: 'replay', at: '2026-11-28T00:00:00.000Z' } }, cut)).toBe(true);
    expect(replayDecidedSince({ decision: { kind: 'replay', at: '2026-11-26T00:00:00.000Z' } }, cut)).toBe(false);
    expect(replayDecidedSince({ decision: { kind: 'stands', at: '2026-11-28T00:00:00.000Z' } }, cut)).toBe(false);
    expect(replayDecidedSince({ decision: { kind: 'replay', at: 'nope' } }, cut)).toBe(false);
    expect(replayDecidedSince({ decision: { kind: 'replay' } }, cut)).toBe(false);
    expect(replayDecidedSince(null, cut)).toBe(false);
  });
});
