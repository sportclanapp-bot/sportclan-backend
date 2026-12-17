/**
 * Board audit round 2 · util reads nothing covered: a failed read throws ReadFailed, never the "absent" answer.
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUser: jest.fn(), notifyUsers: jest.fn(async () => undefined), notifyUnlessBlocked: jest.fn(), matchAudienceIds: jest.fn(async () => []) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ id: 's', slug: 'chess' })) }));
jest.mock('../controllers/tournaments.controller', () => ({ storeAwardsAtCompletion: jest.fn(async () => undefined) }));
// eslint-disable-next-line import/first
import { ReadFailed } from '../utils/mustRead';
// eslint-disable-next-line import/first
import { siblingsOf, enterInto, onKnockoutDecided, consolationWaiting } from '../utils/drawLinks';
// eslint-disable-next-line import/first
import { rankExtrasFor } from '../utils/rankExtras';
// eslint-disable-next-line import/first
import { sharedScheduleFor } from '../utils/sharedCourts';
// eslint-disable-next-line import/first
import { refuseEntryTeam, isTeamDisbanded } from '../utils/teamVisibility';
// eslint-disable-next-line import/first
import { trumpsFor } from '../utils/tieTrumps';
// eslint-disable-next-line import/first
import { familyIds } from '../utils/tournamentEvents';

const boom = { message: 'boom' };
type Q = { cols: string | null; ins: string[] };
/** Fail the n-th (1-based) select of `table` whose columns are `cols` (null: any). */
const failOn = (table: string, cols: string | null = null, n = 1) => {
  let seen = 0;
  return { fail: (t: string, op: string, q: Q) => (t === table && op === 'select' && (cols === null || q.cols === cols) && ++seen === n ? boom : null) };
};
const COLS = 'id, name, event_label, parent_id, status, settings, fixtures_generated';
const writes = () => db.log.filter((l) => l.op !== 'select');

const draw = (o: Record<string, unknown>) => ({ name: null, event_label: null, parent_id: 'p', status: 'ongoing', fixtures_generated: true, settings: {}, ...o });
const match = (o: Record<string, unknown>) => ({ round: 1, next_match_id: null, group_label: null, voided_at: null, status: 'completed', winner_team_id: null, team_a_id: null, team_b_id: null, third_place: false, ...o });

describe('linked draws', () => {
  test('siblingsOf: a failed read is never "no other events" (drawLinks.ts:35)', async () => {
    db = fakeDb({ tournaments: [draw({ id: 'a' }), draw({ id: 'b' })] }, failOn('tournaments', COLS));
    await expect(siblingsOf({ id: 'a', parent_id: 'p' })).rejects.toThrow(ReadFailed);
  });

  test('enterInto: a failed entry read enters nobody (drawLinks.ts:43)', async () => {
    db = fakeDb({ tournament_entries: [] }, failOn('tournament_entries', 'id, status'));
    await expect(enterInto('t', 'team', 'Q')).rejects.toThrow(ReadFailed);
    expect(db.t('tournament_entries')).toHaveLength(0);
    expect(writes()).toEqual([]);
  });

  const final = match({ id: 'f', tournament_id: 'q', team_a_id: 'a', team_b_id: 'b', winner_team_id: 'a' });
  const qual = (parent: string | null, opts = {}) => fakeDb({
    tournaments: [draw({ id: 'q', parent_id: parent, settings: { qualifying: { into: 'main', rounds: 1 } } }), draw({ id: 'main', parent_id: parent, fixtures_generated: false })],
    matches: [final], tournament_entries: [], team_members: [],
  }, opts);

  test('onKnockoutDecided: a failed read of the draw is never "not a qualifying draw" (drawLinks.ts:76)', async () => {
    db = qual(null, failOn('tournaments', COLS, 1));
    await expect(onKnockoutDecided(final as never)).rejects.toThrow(ReadFailed);
    expect(writes()).toEqual([]);
  });

  test('onKnockoutDecided: a failed main-draw read neither completes the qualifying draw nor loses the qualifier (drawLinks.ts:101)', async () => {
    db = qual('p');
    await onKnockoutDecided(final as never); // control
    expect(db.t('tournament_entries').map((e) => [e.tournament_id, e.team_id])).toEqual([['main', 'a']]);
    expect(db.t('tournaments')[0]!.status).toBe('completed');
    db = qual('p', failOn('tournaments', COLS, 3)); // 1: the draw · 2: its siblings · 3: the main draw
    await expect(onKnockoutDecided(final as never)).rejects.toThrow(ReadFailed);
    expect(db.t('tournaments')[0]!.status).toBe('ongoing');
    expect(db.t('tournament_entries')).toHaveLength(0);
  });

  test('onKnockoutDecided: a failed round-1 read is never "no round-1 bye" (drawLinks.ts:89)', async () => {
    const r2 = match({ id: 'r2', tournament_id: 'main', round: 2, next_match_id: 'x', team_a_id: 'a', team_b_id: 'b', winner_team_id: 'a' });
    const seed = (opts = {}) => fakeDb({
      tournaments: [draw({ id: 'main' }), draw({ id: 'cons', fixtures_generated: false, settings: { consolation: { from: 'main', kind: 'first_match' } } })],
      matches: [r2, match({ id: 'bye', tournament_id: 'main', team_a_id: 'b', winner_team_id: 'b' })], tournament_entries: [], team_members: [],
    }, opts);
    db = seed(); // control: b had a bye, so this is its first match
    await onKnockoutDecided(r2 as never);
    expect(db.t('tournament_entries').map((e) => [e.tournament_id, e.team_id])).toEqual([['cons', 'b']]);
    db = seed(failOn('matches', 'team_a_id, team_b_id'));
    await expect(onKnockoutDecided(r2 as never)).rejects.toThrow(ReadFailed);
    expect(db.t('tournament_entries')).toHaveLength(0);
  });

  test('consolationWaiting: a failed main-draw read is never "nothing to wait for" (drawLinks.ts:145)', async () => {
    const t = { id: 'cons', parent_id: 'p', settings: { consolation: { from: 'main', kind: 'first_round' } } };
    db = fakeDb({ tournaments: [draw({ id: 'main', fixtures_generated: false })], matches: [] });
    expect(await consolationWaiting(t)).toMatch(/Make the draw/);
    db = fakeDb({ tournaments: [draw({ id: 'main', fixtures_generated: false })], matches: [] }, failOn('tournaments', COLS));
    await expect(consolationWaiting(t)).rejects.toThrow(ReadFailed);
  });
});

test('rankExtrasFor: a failed format read is never "not a Swiss" (rankExtras.ts:75)', async () => {
  const seed = (opts = {}) => fakeDb({ tournaments: [{ id: 'T', format: 'swiss', sport_id: 's' }], tournament_entries: [] }, opts);
  const ms = [{ id: 'm', team_a_id: 'A', team_b_id: 'B' }];
  db = seed();
  expect((await rankExtrasFor({ tiebreaker_rules: [] }, ms, 'T'))('')).toBeDefined();
  db = seed(failOn('tournaments', 'format, sport_id'));
  await expect(rankExtrasFor({ tiebreaker_rules: [] }, ms, 'T')).rejects.toThrow(ReadFailed);
});

test('sharedScheduleFor: a failed read of the other events is never "courts free" (sharedCourts.ts:22)', async () => {
  db = fakeDb({ tournaments: [{ id: 'E2', parent_id: 'P', match_duration_minutes: 30 }], matches: [], team_members: [] }, failOn('tournaments', 'id, match_duration_minutes'));
  await expect(sharedScheduleFor({ id: 'E1', parent_id: 'P' }, ['A'], '2027-01-10', 60)).rejects.toThrow(ReadFailed);
});

test('refuseEntryTeam: a failed team read never lets the request through (teamVisibility.ts:49)', async () => {
  db = fakeDb({ teams: [{ id: 'E', kind: 'entry' }] }, failOn('teams', 'kind'));
  const res: any = {}; res.status = jest.fn(() => res); res.json = jest.fn(() => res);
  const next = jest.fn();
  await expect(refuseEntryTeam({ params: { id: 'E' } } as never, res, next)).rejects.toThrow(ReadFailed);
  expect(next).not.toHaveBeenCalled();
});

test('isTeamDisbanded: a failed read is never "no such team / not disbanded" (teamVisibility.ts:57)', async () => {
  db = fakeDb({ teams: [{ id: 'D', deleted_at: '2026-12-01T00:00:00Z' }] }, failOn('teams', 'deleted_at'));
  await expect(isTeamDisbanded('D')).rejects.toThrow(ReadFailed);
});

test('trumpsFor: a failed read is never "no trumps picked" (tieTrumps.ts:15)', async () => {
  db = fakeDb({ match_tie_trumps: [{ match_id: 'm', team_side: 'A', rubber_key: 'MS' }] }, failOn('match_tie_trumps'));
  await expect(trumpsFor('m')).rejects.toThrow(ReadFailed);
});

test('familyIds: a failed read of the events is never "a tournament with none" (tournamentEvents.ts:154)', async () => {
  db = fakeDb({ tournaments: [{ id: 'P', is_parent: true, parent_id: null }, { id: 'E1', parent_id: 'P' }] }, failOn('tournaments', 'id'));
  await expect(familyIds('P')).rejects.toThrow(ReadFailed);
});
