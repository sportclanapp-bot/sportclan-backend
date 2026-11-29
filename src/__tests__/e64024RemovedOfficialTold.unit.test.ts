/**
 * E64-024 · an official removed from a tournament wasn't told, and their "You're the
 * umpire" notice for the fixture still stood. Now: they hear they're no longer an
 * official (and which fixture they won't officiate, when and where); the notices
 * that named them are marked no longer current (never deleted); the organiser's
 * reply lists the fixtures left with nobody; an official who steps down leaves the
 * organisers a notice. A replaced umpire on the Umpire & scorer sheet gets the
 * same: the time and ground, and the old notice marked.
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/softDelete', () => ({
  deleteMatching: jest.fn(async (table: string, narrow: (q: any) => any) => {
    const { supabase } = jest.requireMock('../utils/supabase');
    const { data } = await narrow(supabase.from(table).select('id'));
    const ids = new Set((data ?? []).map((r: any) => r.id));
    db.tables[table] = db.tables[table].filter((r: any) => !ids.has(r.id));
    return { ids: [...ids], error: null };
  }),
}));
const told: Array<{ userId: string; type: string; title: string; body: string; data?: Record<string, string> }> = [];
jest.mock('../utils/notify', () => ({
  ...jest.requireActual('../utils/notify'),
  // a notice lands in the inbox as the real one does (so the order of marking vs. sending shows)
  notifyUser: jest.fn(async (n: any) => { told.push(n); db.tables.notifications.push({ id: `new-${told.length}`, user_id: n.userId, type: n.type, title: n.title, body: n.body, data: n.data ?? {} }); }),
  notifyUnlessBlocked: jest.fn(async (_a: string, n: any) => { told.push(n); }),
  notifyUsers: jest.fn(async () => undefined),
}));
jest.mock('../utils/tournamentChat', () => ({ syncTournamentChatMembers: jest.fn(), syncAfterSuccess: jest.fn(), canOpenTournamentChat: jest.fn(async () => false) }));
// eslint-disable-next-line import/first
import { removeTournamentOfficial } from '../controllers/features.controller';
// eslint-disable-next-line import/first
import { setMatchOfficials } from '../controllers/matches.controller';

const T = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001';
const ORG = 'bbbbbbbb-bbbb-4bbb-8bbb-000000000001';
const DEEPAK = 'bbbbbbbb-bbbb-4bbb-8bbb-000000000002';
const JOSEPH = 'bbbbbbbb-bbbb-4bbb-8bbb-000000000003';
const CO = 'bbbbbbbb-bbbb-4bbb-8bbb-000000000004';
const M1 = 'cccccccc-cccc-4ccc-8ccc-000000000001';
const M2 = 'cccccccc-cccc-4ccc-8ccc-000000000002';
const res = () => { const r: any = { statusCode: 200 }; r.status = (c: number) => { r.statusCode = c; return r; }; r.json = (b: unknown) => { r.body = b; return r; }; return r; };
// Sun 6 Dec 2026, 1:50 pm IST
const AT = '2026-12-06T08:20:00.000Z';
const fx = (id: string, extra: object = {}) => ({ id, tournament_id: T, sport_id: 'cr', created_by: ORG, status: 'scheduled', umpire_id: DEEPAK, scorer_id: null, team_a_id: null, team_b_id: null, team_a_name: 'JM Road Jaguars', team_b_name: 'TBD', scheduled_at: AT, ground_label: 'Baner 1', is_ranked: false, ...extra });

beforeEach(() => {
  told.length = 0;
  db = fakeDb({
    sports: [{ id: 'cr', slug: 'cricket' }],
    users: [{ id: ORG, name: 'Rohan', deleted_at: null }, { id: DEEPAK, name: 'Deepak Ranade', deleted_at: null }, { id: JOSEPH, name: 'Joseph Pinto', deleted_at: null }, { id: CO, name: 'Sneha', deleted_at: null }],
    tournaments: [{ id: T, parent_id: null, created_by: ORG, name: 'Pune Premier Gully Cup', sport_id: 'cr' }],
    tournament_officials: [{ id: 'o1', tournament_id: T, user_id: DEEPAK, role: 'umpire' }],
    tournament_organisers: [{ tournament_id: T, user_id: CO }],
    matches: [fx(M1)],
    match_officials: [],
    match_scoring_leases: [],
    notifications: [
      { id: 'n1', user_id: DEEPAK, type: 'match_official_assigned', title: 'You’re the umpire', body: '…', data: { matchId: M1, screen: 'MatchDetail' } },
      { id: 'n2', user_id: DEEPAK, type: 'match_official_assigned', title: 'You’re the umpire', body: '…', data: { matchId: M2, screen: 'MatchDetail' } },
      { id: 'n3', user_id: DEEPAK, type: 'assigned_as_official', title: 'You’re a tournament official', body: '…', data: { tournamentId: T, role: 'umpire' } },
      { id: 'n4', user_id: JOSEPH, type: 'match_official_assigned', title: 'You’re the umpire', body: '…', data: { matchId: M1 } },
    ],
  });
});
const notice = (id: string): any => db.tables.notifications.find((n: any) => n.id === id);

describe('E64-024 · removed from the officials', () => {
  test('the removed umpire is told which fixture they won’t officiate, with its time and ground', async () => {
    const r = res();
    await removeTournamentOfficial({ userId: ORG, params: { id: T, officialId: 'o1' } } as any, r);
    expect(r.statusCode).toBe(200);
    const n = told.find((x) => x.userId === DEEPAK)!;
    expect(n).toMatchObject({ type: 'removed_as_official', title: 'You’re no longer an official', data: { tournamentId: T, matchId: M1 } });
    expect(n.body).toBe('You’re no longer an official for Pune Premier Gully Cup. You won’t be the umpire for JM Road Jaguars vs TBD on Sun 6 Dec · 1:50 pm · Baner 1.');
  });

  test('the notices that named them are marked no longer current — kept, not deleted; others untouched', async () => {
    await removeTournamentOfficial({ userId: ORG, params: { id: T, officialId: 'o1' } } as any, res());
    expect(db.tables.notifications.filter((n: any) => n.id.startsWith('n'))).toHaveLength(4); // none deleted
    expect(notice('n1').data).toEqual({ matchId: M1, screen: 'MatchDetail', no_longer_current: 'true' });
    expect(notice('n3').data.no_longer_current).toBe('true');
    expect(notice('n2').data.no_longer_current).toBeUndefined(); // another match
    expect(notice('n4').data.no_longer_current).toBeUndefined(); // someone else's
  });

  test('the organiser’s reply names the fixture left with no umpire', async () => {
    const r = res();
    await removeTournamentOfficial({ userId: ORG, params: { id: T, officialId: 'o1' } } as any, r);
    expect(r.body).toMatchObject({ success: true, fixtures_cleared: 1 });
    expect(r.body.unofficiated).toEqual([{ match_id: M1, seat: 'umpire', label: 'JM Road Jaguars vs TBD', when: 'Sun 6 Dec · 1:50 pm · Baner 1' }]);
  });

  test('no fixtures: just that they’re no longer an official; several: "or N other matches"', async () => {
    db.tables.matches = [];
    await removeTournamentOfficial({ userId: ORG, params: { id: T, officialId: 'o1' } } as any, res());
    expect(told.find((x) => x.userId === DEEPAK)!.body).toBe('You’re no longer an official for Pune Premier Gully Cup.');
    beforeEachAgain();
    db.tables.matches = [fx(M1), fx(M2, { team_a_name: 'Aundh Avengers', team_b_name: 'Baner Blasters' }), fx('m3', { scorer_id: DEEPAK, umpire_id: null })];
    await removeTournamentOfficial({ userId: ORG, params: { id: T, officialId: 'o1' } } as any, res());
    expect(told.find((x) => x.userId === DEEPAK)!.body).toMatch(/You won’t be the umpire for .+ on Sun 6 Dec · 1:50 pm · Baner 1 or 2 other matches\.$/);
  });

  test('stepping down: they aren’t told of their own act; the organisers hear the fixture has no umpire', async () => {
    await removeTournamentOfficial({ userId: DEEPAK, params: { id: T, officialId: 'o1' } } as any, res());
    expect(told.filter((x) => x.userId === DEEPAK)).toEqual([]);
    const to = told.filter((x) => x.type === 'removed_as_official').map((x) => x.userId).sort();
    expect(to).toEqual([ORG, CO].sort());
    expect(told[0]!.body).toBe('Deepak Ranade stepped down from Pune Premier Gully Cup: JM Road Jaguars vs TBD has nobody in that seat now. Name someone on the match: Umpire & scorer.');
    expect(notice('n1').data.no_longer_current).toBe('true');
  });

  test('keeping another role: told only of the role lost; their fixtures stay', async () => {
    db.tables.tournament_officials.push({ id: 'o2', tournament_id: T, user_id: DEEPAK, role: 'scorer' });
    const r = res();
    await removeTournamentOfficial({ userId: ORG, params: { id: T, officialId: 'o1' } } as any, r);
    expect(told.find((x) => x.userId === DEEPAK)!.body).toBe('You’re no longer an umpire for Pune Premier Gully Cup.');
    expect(r.body.unofficiated).toEqual([]);
    expect(db.tables.matches[0].umpire_id).toBe(DEEPAK);
    expect(notice('n1').data.no_longer_current).toBeUndefined();
  });
});

describe('E64-024 · an umpire replaced on the Umpire & scorer sheet', () => {
  test('the replaced one hears it with the time and ground; their old notice is marked; the new one’s isn’t', async () => {
    const r = res();
    await setMatchOfficials({ userId: ORG, params: { id: M1 }, body: { umpire_id: JOSEPH }, header: () => undefined } as any, r);
    expect(r.statusCode).toBe(200);
    const gone = told.find((x) => x.userId === DEEPAK)!;
    expect(gone.type).toBe('match_official_removed');
    expect(gone.body).toBe('You’ve been taken off as umpire for JM Road Jaguars vs TBD on Sun 6 Dec · 1:50 pm · Baner 1. You can’t score it any more.');
    expect(notice('n1').data.no_longer_current).toBe('true');
    expect(notice('n4').data.no_longer_current).toBeUndefined();
  });

  test('moved from umpire to scorer in one save: the new scorer notice stays current', async () => {
    await setMatchOfficials({ userId: ORG, params: { id: M1 }, body: { umpire_id: JOSEPH, scorer_id: DEEPAK }, header: () => undefined } as any, res());
    const mine = db.tables.notifications.filter((n: any) => n.user_id === DEEPAK && n.data?.matchId === M1);
    expect(mine.map((n: any) => `${n.title}${n.data.no_longer_current ? ' (no longer current)' : ''}`).sort())
      .toEqual(['You’re the umpire (no longer current)', 'You’re no longer the umpire', 'You’re the scorer'].sort());
  });
});

function beforeEachAgain() {
  told.length = 0;
  db.tables.tournament_officials = [{ id: 'o1', tournament_id: T, user_id: DEEPAK, role: 'umpire' }];
}
