/**
 * Board audit round 2 (class sweep) · util reads a gate depends on fail CLOSED: a failed read throws ReadFailed,
 * never the "nothing there" answer, and the write behind the gate does not happen.
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUser: jest.fn(), notifyUsers: jest.fn(async () => undefined), notifyUnlessBlocked: jest.fn(), matchAudienceIds: jest.fn(async () => []) }));
// eslint-disable-next-line import/first
import { ReadFailed } from '../utils/mustRead';
// eslint-disable-next-line import/first
import { isKnockoutBracketMatch, superOverDecides } from '../utils/knockout';
// eslint-disable-next-line import/first
import { checkLease } from '../utils/scoringLease';
// eslint-disable-next-line import/first
import { isSportInactive } from '../utils/sports';
// eslint-disable-next-line import/first
import { __clearSportCacheForTests } from '../utils/sportCache';
// eslint-disable-next-line import/first
import { pendingRankedOpponent } from '../utils/singles';
// eslint-disable-next-line import/first
import { checkAndRecordDiscrepancy, checkResultBeforeRecording } from '../utils/discrepancy';
// eslint-disable-next-line import/first
import { viewerCanPlay } from '../utils/viewerCanPlay';
// eslint-disable-next-line import/first
import { recordDeltas } from '../utils/matchVoid';
// eslint-disable-next-line import/first
import { rankExtrasFor } from '../utils/rankExtras';
// eslint-disable-next-line import/first
import { familyIds } from '../utils/tournamentEvents';
// eslint-disable-next-line import/first
import { eventLimitRefusal } from '../utils/eventLimits';
// eslint-disable-next-line import/first
import { promoteWaitlist } from '../utils/waitlist';

const boom = { message: 'boom' };
const failOn = (table: string, col?: string) => ({ fail: (t: string, op: string, q: { cols: string | null }) => (t === table && op === 'select' && (!col || q.cols === col) ? boom : null) });
const writes = () => db.log.filter((l) => l.op !== 'select');

describe('knockout', () => {
  const seed = (format: string, opts = {}) => fakeDb({ tournaments: [{ id: 'T', format, settings: { tiedMatch: 'super_over' } }] }, opts);
  const match = { tournament_id: 'T', round: 1, group_label: null, bracket: null };
  test('control', async () => {
    db = seed('knockout');
    expect(await isKnockoutBracketMatch(match)).toBe(true);
    db = seed('league');
    expect(await superOverDecides(match, false)).toBe('league');
  });
  test('isKnockoutBracketMatch: a failed format read is never "not a knockout"', async () => {
    db = seed('knockout', failOn('tournaments'));
    await expect(isKnockoutBracketMatch(match)).rejects.toThrow(ReadFailed);
  });
  test('superOverDecides: a failed rule read is never "no super over"', async () => {
    db = seed('league', failOn('tournaments'));
    await expect(superOverDecides(match, false)).rejects.toThrow(ReadFailed);
  });
});

describe('scoring lease', () => {
  const seed = (opts = {}) => fakeDb({ match_scoring_leases: [], scoring_leases: [] }, opts);
  test('check: a failed lease read is never "no lease"', async () => {
    db = seed({ fail: (t: string, op: string) => (/lease/.test(t) && op === 'select' ? boom : null) });
    await expect(checkLease('m', 'u', 'd')).rejects.toThrow(ReadFailed);
    db = seed();
    expect((await checkLease('m', 'u', 'd')).ok).toBe(true);
  });
});

describe('inactive sport', () => {
  const seed = (opts = {}) => fakeDb({ sports: [{ id: 's-off', slug: 'kabaddi', is_active: false }] }, opts);
  test('isSportInactive: a failed read is never "active"', async () => {
    __clearSportCacheForTests();
    db = seed(failOn('sports'));
    await expect(isSportInactive('s-off')).rejects.toThrow(ReadFailed);
    __clearSportCacheForTests();
    db = seed();
    expect(await isSportInactive('s-off')).toBe(true);
  });
});

describe('ranked singles opponent', () => {
  const match = { id: 'm', is_ranked: true, team_a_id: null, team_b_id: null, created_by: 'u1', team_b_name: 'Bela' };
  const seed = (opts = {}) => fakeDb({ match_participants: [{ match_id: 'm', user_id: 'u1', team_side: 'A' }, { match_id: 'm', user_id: 'u2', team_side: 'B' }], match_availability: [] }, opts);
  test('control: not accepted is pending', async () => {
    db = seed();
    expect((await pendingRankedOpponent(match)).pending).toBe(true);
  });
  test('a failed line-up read is never "nothing pending"', async () => {
    db = seed(failOn('match_participants'));
    await expect(pendingRankedOpponent(match)).rejects.toThrow(ReadFailed);
  });
});

describe('result disagreements', () => {
  const seed = (opts = {}) => fakeDb({
    matches: [{ id: 'm', tournament_id: 'T', team_a_id: 'A', team_b_id: 'B', status: 'completed', winner_team_id: 'A', score_summary: { A: { score: 0 }, B: { score: 1 } } }],
    match_events: [{ id: 'e', match_id: 'm', event_type: 'score', payload: {} }],
    result_discrepancies: [{ id: 'open', match_id: 'm', resolved_at: null }],
  }, opts);
  test('control: the open row is updated, not doubled', async () => {
    db = seed();
    expect((await checkAndRecordDiscrepancy('m', 'result_op' as never)).disagrees).toBe(true);
    expect(db.t('result_discrepancies')).toHaveLength(1);
  });
  test('checkAndRecordDiscrepancy: a failed open-row read writes no second row', async () => {
    db = seed(failOn('result_discrepancies'));
    await expect(checkAndRecordDiscrepancy('m', 'result_op' as never)).rejects.toThrow(ReadFailed);
    expect(db.t('result_discrepancies')).toHaveLength(1);
    expect(writes()).toEqual([]);
  });
  test('checkResultBeforeRecording: a failed event count is never "no play to contradict"', async () => {
    db = seed(failOn('match_events'));
    await expect(checkResultBeforeRecording('m', 'A')).rejects.toThrow(ReadFailed);
    expect(writes()).toEqual([]);
  });
});

describe('viewerCanPlay', () => {
  const seed = (opts = {}) => fakeDb({ team_members: [{ team_id: 'A', user_id: 'u' }] }, opts);
  const match = { team_a_id: 'A', team_b_id: 'B' };
  test('a failed team read is never "not a player"', async () => {
    db = seed(failOn('team_members'));
    await expect(viewerCanPlay(match as never, 'u', [])).rejects.toThrow(ReadFailed);
    db = seed();
    expect(await viewerCanPlay(match as never, 'u', [])).toBe(true);
  });
});

describe('void: the reads before ratings are reversed', () => {
  const seed = (opts = {}) => fakeDb({
    matches: [{ id: 'm', sport_id: 's', status: 'completed', is_ranked: true, winner_team_id: 'A', team_a_id: 'A', team_b_id: 'B', score_summary: {} }],
    match_participants: [{ match_id: 'm', user_id: 'u1', team_side: 'A' }, { match_id: 'm', user_id: 'u2', team_side: 'B' }],
    rating_history: [{ match_id: 'm', user_id: 'u1', delta: 12 }, { match_id: 'm', user_id: 'u2', delta: -12 }],
  }, opts);
  test('control: both players have a delta', async () => {
    db = seed();
    expect(await recordDeltas('m')).toHaveLength(2);
  });
  test.each(['matches', 'match_participants', 'rating_history'])('a failed %s read is never "nothing / zero to reverse"', async (table) => {
    db = seed(failOn(table));
    await expect(recordDeltas('m')).rejects.toThrow(ReadFailed);
  });
});

describe('seeds and withdrawals', () => {
  const seed = (opts = {}) => fakeDb({ tournament_entries: [{ id: '1', tournament_id: 'T', team_id: 'B', seed: 1, status: 'approved' }] }, opts);
  const t = { format: 'league', sport_id: 's', tiebreaker_rules: [] };
  test('rankExtrasFor: a failed entries read is never "no seeds"', async () => {
    db = seed(failOn('tournament_entries'));
    await expect(rankExtrasFor(t as never, [], 'T')).rejects.toThrow(ReadFailed);
    db = seed();
    expect((await rankExtrasFor(t as never, [], 'T'))('')).toBeDefined();
  });
});

describe('the family of events', () => {
  const seed = (opts = {}) => fakeDb({ tournaments: [{ id: 'P', is_parent: true, parent_id: null }, { id: 'E1', parent_id: 'P' }, { id: 'E2', parent_id: 'P' }] }, opts);
  test('control', async () => {
    db = seed();
    expect((await familyIds('E1')).sort()).toEqual(['E1', 'E2', 'P']);
  });
  test('familyIds: a failed read is never "just this event"', async () => {
    db = seed(failOn('tournaments'));
    await expect(familyIds('E1')).rejects.toThrow(ReadFailed);
  });
});

describe('events per player', () => {
  const seed = (opts = {}) => fakeDb({
    tournaments: [{ id: 'P', settings: { eventLimits: { total: 1 } } }, { id: 'E1', parent_id: 'P', entry_kind: 'singles', status: 'upcoming', settings: {} }, { id: 'E2', parent_id: 'P', entry_kind: 'singles', status: 'upcoming', settings: {} }],
  }, opts);
  const t = { id: 'E1', parent_id: 'P', entry_kind: 'singles' };
  test.each(['settings', 'id, entry_kind, settings, status'])('eventLimitRefusal: a failed read of %s is never "no limit"', async (col) => {
    db = seed(failOn('tournaments', col));
    await expect(eventLimitRefusal(t as never, ['u'], new Map(), null)).rejects.toThrow(ReadFailed);
  });
});

describe('waitlist', () => {
  const seed = (opts = {}) => fakeDb({
    tournaments: [{ id: 'T', name: 'Cup', status: 'upcoming', max_teams: 1, settings: { v: 1, entry: 'open' }, fixtures_generated: false, created_by: 'o' }],
    tournament_entries: [{ id: '1', tournament_id: 'T', team_id: 'A', status: 'approved', entered_at: '2026-01-01' }, { id: '2', tournament_id: 'T', team_id: 'B', status: 'waitlisted', entered_at: '2026-01-02' }],
    teams: [{ id: 'B', name: 'B' }], team_members: [], tournament_organisers: [],
  }, opts);
  test('control: a full event promotes nobody', async () => {
    db = seed();
    expect(await promoteWaitlist('T')).toEqual([]);
  });
  test('a failed count is never "a place is free"', async () => {
    db = seed({ fail: (t: string, op: string, q: { cols: string | null }) => (t === 'tournament_entries' && op === 'select' && q.cols === 'id' ? boom : null) });
    await expect(promoteWaitlist('T')).rejects.toThrow(ReadFailed);
    expect(db.t('tournament_entries')[1]!.status).toBe('waitlisted');
  });
});
