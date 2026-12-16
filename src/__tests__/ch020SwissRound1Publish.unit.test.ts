/**
 * CH-020 (a) (Dipak, 16 Dec 2026) · round 1 of a checked Swiss waits on the Pairings desk until Publish:
 *  - Publish writes round 1 as the draw would have (the drafted boards, after any swap; timed from the start date;
 *    a requested round-1 bye as its row), and only then is round 1 "paired" (paired 1, the draft gone);
 *  - nobody but the desk sees the draft's pairs: every JSON payload keeps only the draft's round number;
 *  - a player approved while round 1 waits is paired into it (nobody has seen it); a later round's draft keeps the
 *    old rule (control);
 *  - "Make the draw again" clears a waiting round 1, and tells nobody (nobody saw a draw).
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUser: jest.fn(), notifyUsers: jest.fn(async () => undefined), matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async () => true), isPairingsArbiter: jest.fn(async () => false) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'chess' })) }));
jest.mock('../utils/sportSlug', () => ({ sportSlugOf: jest.fn(async () => 'chess') }));
jest.mock('../utils/entryLineups', () => ({ fillEntryLineups: jest.fn(async () => undefined) }));
// The fake database doesn't resolve a three-level json path, so the compare-and-set's narrow is left out here
// (the claim itself is the same code; the board kit checks it against Postgres).
jest.mock('../utils/settingsKeys', () => {
  const actual = jest.requireActual('../utils/settingsKeys');
  return { ...actual, writeSettings: (id: string, build: unknown, opts: Record<string, unknown> = {}) => actual.writeSettings(id, build, { ...opts, narrow: undefined }) };
});
// eslint-disable-next-line import/first
import { publishSwissRound } from '../controllers/swiss.controller';
// eslint-disable-next-line import/first
import { swissContext, swissRepairDraft } from '../controllers/tournaments.controller';
// eslint-disable-next-line import/first
import { redraw } from '../controllers/redraw.controller';
// (required inside its test, so the code before CH-020 fails that test alone, not the file)
const hideSwissDraftPairs = (v: unknown): unknown => (require('../middleware/hideSwissDraft.middleware') as { hideSwissDraftPairs: (x: unknown) => unknown }).hideSwissDraftPairs(v);
// eslint-disable-next-line import/first
import { notifyUsers } from '../utils/notify';

const T = '33333333-3333-4333-8333-333333333333';
const ORG = '44444444-4444-4444-8444-444444444444';
const p = (i: number) => `00000000-0000-4000-8000-0000000001${String(i).padStart(2, '0')}`;
const res = () => { const r: any = { statusCode: 200, body: null }; r.status = (c: number) => { r.statusCode = c; return r; }; r.json = (b: unknown) => { r.body = b; return r; }; return r; };
const entry = (i: number, status = 'approved') => ({ id: `e${i}`, tournament_id: T, team_id: p(i), status, seed: i, entered_at: `2026-12-0${i}T00:00:00Z`, club: null, team: { id: p(i), name: `Player ${i}` } });
// The draw drafted 1 v 4, 2 v 5, 3 v 6 (colours alternating); the arbiter then swapped board 1's colours.
const draft1 = { round: 1, pairs: [{ white: p(4), black: p(1) }, { white: p(5), black: p(2) }, { white: p(3), black: p(6) }], bye: null };
const seed = (sw: Record<string, unknown>, entries = [1, 2, 3, 4, 5, 6].map((i) => entry(i))) => {
  db = fakeDb({
    tournaments: [{ id: T, name: 'Pune Rapid', sport_id: 's', format: 'swiss', created_by: ORG, status: 'upcoming', fixtures_generated: true, entry_kind: 'singles', parent_id: null, is_parent: false,
      start_date: '2026-12-20', end_date: '2026-12-21', daily_start_time: '10:00', daily_end_time: '20:00', match_duration_minutes: 60, buffer_minutes: 10, ground_count: 3, ground_names: ['Board 1', 'Board 2', 'Board 3'],
      venue: 'Hall', city_id: null, match_rules: { default: { baseMinutes: 15, incrementSeconds: 10, drawAllowed: true } }, tiebreaker_rules: ['buchholz'],
      settings: { v: 1, swiss: { rounds: 5, check: true, paired: 0, tpn: [1, 2, 3, 4, 5, 6].map(p), ...sw } }, updated_at: '2026-12-16T00:00:00Z' }],
    tournament_entries: entries, matches: [], sports: [{ id: 's', slug: 'chess' }], swiss_bye_requests: [],
  });
};
const sw = () => db.t('tournaments')[0]!.settings.swiss;

test('Publish round 1: the drafted boards (the swap kept) become round 1, timed on the start date; then paired 1, no draft', async () => {
  seed({ draft: draft1 });
  const r = res();
  await publishSwissRound({ userId: ORG, params: { id: T }, body: {} } as any, r);
  expect([r.statusCode, r.body]).toEqual([200, { ok: true, round: 1 }]);
  const rows = db.t('matches').filter((m) => m.round === 1);
  expect(rows.map((m) => [m.team_a_id, m.team_b_id])).toEqual(draft1.pairs.map((x) => [x.white, x.black]));
  expect(rows.map((m) => m.team_a_name)).toEqual(['Player 4', 'Player 5', 'Player 3']);
  expect(rows.every((m) => m.status === 'scheduled' && String(m.scheduled_at).startsWith('2026-12-20'))).toBe(true); // the draw's schedule, not "after the last round"
  expect(rows[0]!.rules).toMatchObject({ baseMinutes: 15, incrementSeconds: 10 });
  expect(sw().paired).toBe(1);
  expect(sw().draft).toBeUndefined();
});

test('Publish round 1 with a requested round-1 bye: the bye row is written with the round', async () => {
  seed({ draft: { round: 1, pairs: [{ white: p(1), black: p(3) }, { white: p(4), black: p(2) }], bye: null }, requests: { [p(5)]: { 1: 'half' }, [p(6)]: { 1: 'zero' } } });
  const r = res();
  await publishSwissRound({ userId: ORG, params: { id: T }, body: {} } as any, r);
  expect(r.statusCode).toBe(200);
  const byes = db.t('matches').filter((m) => m.round === 1 && !m.team_b_id).map((m) => [m.team_a_id, m.score_summary?.bye_kind]).sort();
  expect(byes).toEqual([[p(5), 'half'], [p(6), 'zero']]);
});

test('no draft → nothing to publish (409), nothing written', async () => {
  seed({});
  const r = res();
  await publishSwissRound({ userId: ORG, params: { id: T }, body: {} } as any, r);
  expect([r.statusCode, r.body.code]).toEqual([409, 'NO_DRAFT']);
  expect(db.t('matches')).toHaveLength(0);
});

test('a player approved while round 1 waits is paired into round 1 (nobody has seen it)', async () => {
  seed({ draft: draft1 }, [...[1, 2, 3, 4, 5, 6].map((i) => entry(i)), entry(7)]);
  const ctx = await swissRepairDraft((await swissContext(T))!, T);
  const seated = [...ctx.sw.draft!.pairs.flatMap((x) => [x.white, x.black]), ...(ctx.sw.draft!.bye ? [ctx.sw.draft!.bye] : [])];
  expect(seated.sort()).toEqual([1, 2, 3, 4, 5, 6, 7].map(p).sort());
});

test('control: a later round\'s draft keeps the old rule (a player approved meanwhile comes in from the next round)', async () => {
  const d2 = { round: 2, pairs: [{ white: p(1), black: p(2) }, { white: p(3), black: p(4) }, { white: p(5), black: p(6) }], bye: null };
  seed({ paired: 1, draft: d2 }, [...[1, 2, 3, 4, 5, 6].map((i) => entry(i)), entry(7)]);
  const ctx = await swissRepairDraft((await swissContext(T))!, T);
  expect(ctx.sw.draft).toEqual(d2);
});

test('every payload keeps only a draft\'s round number — top level, nested, in lists; the rest untouched', () => {
  const t = { id: T, name: 'X', settings: { v: 1, swiss: { rounds: 5, paired: 0, tpn: ['a'], draft: draft1 } } };
  expect(hideSwissDraftPairs({ tournament: t })).toEqual({ tournament: { ...t, settings: { v: 1, swiss: { rounds: 5, paired: 0, tpn: ['a'], draft: { round: 1 } } } } });
  const list = hideSwissDraftPairs({ tournaments: [t, { id: 'y', settings: { v: 1 } }], events: [{ settings: { swiss: { draft: { round: 3, pairs: [], bye: 'z' } } } }] }) as any;
  expect(list.tournaments[0].settings.swiss.draft).toEqual({ round: 1 });
  expect(list.events[0].settings.swiss.draft).toEqual({ round: 3 });
  expect(JSON.stringify(list)).not.toContain(p(4));
  expect(t.settings.swiss.draft).toBe(draft1); // the object it was given is never changed (a cached row stays whole)
  const plain = { a: [1, { b: 'c' }], settings: { swiss: { rounds: 3, paired: 1 } } };
  expect(hideSwissDraftPairs(plain)).toBe(plain); // nothing to hide: the same object goes out
  const desk = { rounds: 5, paired: 0, draft: { round: 1, boards: [{ board: 1 }], bye: null, warnings: [] } };
  expect(hideSwissDraftPairs(desk)).toBe(desk); // the desk's own reply (no `swiss` key) is the desk's
});

const members = () => { for (const i of [1, 2, 3, 4, 5, 6]) db.t('team_members').push({ id: `tm${i}`, team_id: p(i), user_id: `u${i}`, role: 'captain' }); };
test('"Make the draw again" with round 1 waiting: the draft goes, nobody is told (nobody saw a draw)', async () => {
  seed({ draft: draft1 }); members();
  (notifyUsers as jest.Mock).mockClear();
  const r = res();
  await redraw({ userId: ORG, params: { id: T }, body: {} } as any, r);
  expect(r.statusCode).toBe(200);
  expect(sw().draft).toBeUndefined();
  expect(db.t('tournaments')[0]!.fixtures_generated).toBe(false);
  expect(notifyUsers).not.toHaveBeenCalled();
});

test('control: "Make the draw again" after a published round 1 still tells everyone entered', async () => {
  seed({ paired: 1 }); members();
  db.t('matches').push({ id: 'm1', tournament_id: T, round: 1, status: 'scheduled', team_a_id: p(1), team_b_id: p(4), team_a_name: 'Player 1', team_b_name: 'Player 4', score_summary: {}, voided_at: null });
  (notifyUsers as jest.Mock).mockClear();
  const r = res();
  await redraw({ userId: ORG, params: { id: T }, body: {} } as any, r);
  expect(r.statusCode).toBe(200);
  expect(notifyUsers).toHaveBeenCalledTimes(1);
  expect((notifyUsers as jest.Mock).mock.calls[0]![0]).toHaveLength(6);
});
