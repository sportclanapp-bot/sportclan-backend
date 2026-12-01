/**
 * E64 final F-a (audit #2 §5 / §8.1, D-24 hole a): the server refused a SHORT line-up, but scored a tournament
 * fixture with NO line-up at all (first ball 200, match live, fewest players 6). Scoring can't START now on a
 * tournament fixture whose side has no line-up or one below settings.minPlayers — 409 TOO_FEW_PLAYERS naming the
 * team — at every way it starts: the first play (POST /scoring/:id/event), the toss (PATCH /matches/:id/toss) and a
 * QR hand-off carrying the first play. Never a live match, a pre-play note, a casual match, a singles event, a
 * tournament without the rule.
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb({});
let mockSlug = 'football';
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), canOfficiateMatch: jest.fn(async () => true), isTournamentOrganiser: jest.fn(async () => true) }));
jest.mock('../utils/scoringLease', () => ({ ...jest.requireActual('../utils/scoringLease'), checkLease: jest.fn(async () => ({ ok: true })) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: mockSlug, is_active: true })) }));
jest.mock('../utils/sports', () => ({ ...jest.requireActual('../utils/sports'), isSportInactive: jest.fn(async () => false) }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUsers: jest.fn(async () => undefined), notifyUser: jest.fn(async () => undefined), notifyUnlessBlocked: jest.fn(async () => undefined), matchAudienceIds: jest.fn(async () => []) }));
let mockOps: unknown[] = [];
jest.mock('../utils/qrHandoff', () => ({
  ...jest.requireActual('../utils/qrHandoff'),
  verifyHandoff: jest.fn(async () => ({ ok: true, payload: { v: 1, m: 'dddddddd-dddd-4ddd-8ddd-000000000002', d: 'dev-1', u: 'dddddddd-dddd-4ddd-8ddd-000000000003', n: `n-${Math.random()}`, t: Date.now(), o: mockOps } })),
}));
// eslint-disable-next-line import/first
import { createEvent } from '../controllers/scoring.controller';
// eslint-disable-next-line import/first
import { setMatchTossHandler } from '../controllers/matches.controller';
// eslint-disable-next-line import/first
import { uploadHandoff } from '../controllers/qrHandoff.controller';

const id = (n: number) => `dddddddd-dddd-4ddd-8ddd-${String(n).padStart(12, '0')}`;
const T = id(1); const M = id(2); const ME = id(3); const TA = id(10); const TB = id(11);
const players = (side: 'A' | 'B', n: number, from: number, role: string | null = null) => Array.from({ length: n }, (_, i) => ({ id: id(5000 + from + i), match_id: M, user_id: id(from + i), team_side: side, role }));

const seed = (o: { settings?: object; parts?: object[]; status?: string; tournament?: boolean; entry_kind?: string; rules?: object | null } = {}) => {
  db = fakeDb({
    tournaments: [{ id: T, created_by: ME, parent_id: null, settings: { v: 1, ...(o.settings ?? { minPlayers: 6 }) }, fixtures_generated: true, format: 'league', entry_kind: o.entry_kind ?? 'team' }],
    tournament_organisers: [], tournament_hub_leases: [], tournament_squads: [],
    teams: [{ id: TA, name: 'Lions' }, { id: TB, name: 'Tigers' }],
    users: [{ id: ME, name: 'Priya', suspended_at: null, deleted_at: null }],
    match_events: [], match_participants: o.parts ?? [], qr_handoffs: [],
    matches: [{ id: M, sport_id: 's1', status: o.status ?? 'scheduled', created_by: ME, umpire_id: null, scorer_id: null, tournament_id: o.tournament === false ? null : T, team_a_id: TA, team_b_id: TB, team_a_name: null, team_b_name: null, is_ranked: false, round: 1, group_label: null, score_summary: {}, format: null, overs: null, rules: o.rules ?? null, voided_at: null, created_at: new Date(Date.now() - 3600e3).toISOString(), tie_toss: null }],
  });
  // the scoring RPC isn't in the fake: fall back to the plain insert (as before migration 049)
  const orig = db.client.rpc;
  (db.client as any).rpc = async (fn: string, args: any) => (fn === 'record_match_event' ? { data: null, error: { code: 'PGRST202' } } : orig(fn, args));
};
const resp = () => {
  const r: any = { statusCode: 200, body: null, setHeader: jest.fn(), set: jest.fn(), on: jest.fn() };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  return r;
};
const req = (extra: object) => ({ userId: ME, query: {}, headers: { 'x-device-id': 'dev-1' }, get: () => 'dev-1', header: () => 'dev-1', ...extra }) as never;
const kickoff = { event_type: 'note', payload: { kind: 'kickoff' } };
const firstPlay = async (body: object = kickoff) => { const r = resp(); await createEvent(req({ params: { matchId: M }, body }), r); return r; };
const toss = async () => { const r = resp(); await setMatchTossHandler(req({ params: { id: M }, body: { tossChoice: 'bat', tossWinnerSide: 'A', tossWinnerTeamId: TA } }), r); return r; };
const handoff = async () => {
  mockOps = [{ k: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001', s: 1, t: 'event', e: kickoff }];
  const r = resp(); await uploadHandoff(req({ params: { id: M }, body: { envelope: {} } }), r); return r;
};
const stored = () => db.t('match_events').length;
const status = () => db.t('matches')[0]!.status;

describe('scoring a tournament fixture needs each side\'s line-up at the fewest players', () => {
  beforeEach(() => { mockSlug = 'football'; });

  test('no line-up at all (fewest 6): the first play is refused, naming the team; nothing stored, still scheduled', async () => {
    seed();
    const r = await firstPlay();
    expect([r.statusCode, r.body?.code]).toEqual([409, 'TOO_FEW_PLAYERS']);
    expect(r.body.error).toBe('Lions has no line-up yet. This tournament needs at least 6 players a side. Set the line-up before scoring.');
    expect(stored()).toBe(0);
    expect(status()).toBe('scheduled');
  });

  test('a side below the fewest (Tigers 4 of 6; subs don\'t count) is refused by name', async () => {
    seed({ parts: [...players('A', 6, 100), ...players('B', 4, 200), ...players('B', 2, 300, 'sub')] });
    const r = await firstPlay();
    expect([r.statusCode, r.body?.code]).toEqual([409, 'TOO_FEW_PLAYERS']);
    expect(r.body.error).toBe('Tigers has 4 players in the line-up — this tournament needs at least 6 a side. Add players before scoring.');
    expect(stored()).toBe(0);
  });

  test('both sides at the fewest: the first play goes in and the match goes live', async () => {
    seed({ parts: [...players('A', 6, 100), ...players('B', 6, 200)] });
    const r = await firstPlay();
    expect([r.statusCode, r.body?.code]).toEqual([200, undefined]);
    expect(stored()).toBe(1);
    expect(status()).toBe('live');
  });

  test('a match already live is never stopped (a short line-up keeps scoring)', async () => {
    seed({ status: 'live', parts: players('A', 2, 100) });
    expect((await firstPlay({ event_type: 'score', payload: { team_side: 'A', kind: 'goal', points: 1 } })).statusCode).toBe(200);
    expect(stored()).toBe(1);
  });

  test('a pre-play note (warm-up) isn\'t a start, so it isn\'t refused', async () => {
    seed();
    expect((await firstPlay({ event_type: 'note', payload: { kind: 'warmup' } })).statusCode).toBe(200);
    expect(status()).toBe('scheduled');
  });

  test('out of scope: a casual match, a singles event, a tournament with no fewest players', async () => {
    seed({ tournament: false });
    expect((await firstPlay()).statusCode).toBe(200);
    seed({ entry_kind: 'singles' });
    expect((await firstPlay()).statusCode).toBe(200);
    seed({ settings: {} });
    expect((await firstPlay()).statusCode).toBe(200);
  });

  test('the toss (it starts a cricket match) is refused the same way; with both line-ups it goes live', async () => {
    mockSlug = 'cricket';
    seed({ parts: players('A', 6, 100) });
    const r = await toss();
    expect([r.statusCode, r.body?.code]).toEqual([409, 'TOO_FEW_PLAYERS']);
    expect(r.body.error).toBe('Tigers has no line-up yet. This tournament needs at least 6 players a side. Set the line-up before scoring.');
    expect(status()).toBe('scheduled');
    seed({ parts: [...players('A', 6, 100), ...players('B', 6, 200)] });
    expect((await toss()).statusCode).toBe(200);
    expect(status()).toBe('live');
  });

  test('a QR hand-off carrying the first play is refused whole: nothing applied', async () => {
    seed({ parts: players('A', 6, 100) });
    const r = await handoff();
    expect([r.statusCode, r.body?.code]).toEqual([409, 'TOO_FEW_PLAYERS']);
    expect(r.body.error).toBe('Tigers has no line-up yet. This tournament needs at least 6 players a side. Set the line-up before scoring. Nothing from this code was applied.');
    expect(stored()).toBe(0);
    expect(status()).toBe('scheduled');
  });

  test('a team tie counts the players its order names (each once), never more than the order can name', async () => {
    mockSlug = 'badminton';
    // S1 D1 S2 D2 S3: at most 7 different players a side; the rule says 8 → 7 are needed.
    const rules = { rubbers: 5 };
    const order = (side: 'A' | 'B', from: number) => [
      { id: id(6000 + from), match_id: M, user_id: id(from), team_side: side, role: 'tie:S1' },
      { id: id(6001 + from), match_id: M, user_id: id(from + 1), team_side: side, role: 'tie:D1' },
      { id: id(6002 + from), match_id: M, user_id: id(from + 2), team_side: side, role: 'tie:D1' },
      { id: id(6003 + from), match_id: M, user_id: id(from + 3), team_side: side, role: 'tie:S2' },
      { id: id(6004 + from), match_id: M, user_id: id(from + 4), team_side: side, role: 'tie:D2' },
      { id: id(6005 + from), match_id: M, user_id: id(from + 5), team_side: side, role: 'tie:D2' },
      { id: id(6006 + from), match_id: M, user_id: id(from + 6), team_side: side, role: 'tie:S3' },
    ];
    seed({ settings: { minPlayers: 8 }, rules, parts: [...order('A', 100), ...order('B', 200).slice(0, 4)] });
    const r = await firstPlay();
    expect([r.statusCode, r.body?.code]).toEqual([409, 'TOO_FEW_PLAYERS']);
    expect(r.body.error).toBe('Tigers has 4 players in the line-up — this tournament needs at least 7 a side. Add players before scoring.');
    seed({ settings: { minPlayers: 8 }, rules, parts: [...order('A', 100), ...order('B', 200)] });
    expect((await firstPlay()).statusCode).toBe(200);
  });
});
