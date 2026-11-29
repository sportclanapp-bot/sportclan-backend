/**
 * E64-014 (E2E 64-team cricket knockout): the fixture editor put Kasba Peth Titans v Koregaon Kites
 * on Baner 2 at 8:00, where Pimpri Pirates v FC Road Flyers already played — saved silently. The
 * server still saves (a 2.19.0 app's save works as before) and now says so: the clash in `warnings`
 * (which every app shows) and in `clashes` (for the new editor, which asked first).
 */
import { fakeDb } from './helpers/fakeSupabase';
import fs from 'fs';
import path from 'path';
import { readOtherRepo, testWithOtherRepo } from './helpers/otherRepo';

let db = fakeDb();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async () => true), canManageTournament: jest.fn(async () => true) }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUsers: jest.fn(async () => undefined), matchAudienceIds: jest.fn(async () => []) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'cricket' })) }));
// eslint-disable-next-line import/first
import { updateFixtures, tournamentMatchMinutes } from '../controllers/tournaments.controller';
// eslint-disable-next-line import/first
import { groundClashes, clashTime } from '../utils/groundClash';

const T = '11111111-1111-4111-8111-111111111111';
const KASBA = '22222222-2222-4222-8222-222222222222';
const PIMPRI = '33333333-3333-4333-8333-333333333333';
const LATER = '44444444-4444-4444-8444-444444444444';
const EIGHT = '2026-12-05T02:30:00.000Z'; // Sat 5 Dec, 8:00 am IST
const at = (min: number) => new Date(Date.parse(EIGHT) + min * 60_000).toISOString();
const seed = (t: object = {}) => {
  db = fakeDb({
    tournaments: [{ id: T, created_by: 'org', sport_id: 'sp', format: 'knockout', status: 'ongoing', settings: {}, match_duration_minutes: 70, match_rules: null, ...t }],
    tournament_organisers: [{ tournament_id: T, user_id: 'org', role: 'organiser' }],
    matches: [
      { id: KASBA, tournament_id: T, status: 'scheduled', scheduled_at: EIGHT, ground_label: 'Kothrud A', team_a_name: 'Kasba Peth Titans', team_b_name: 'Koregaon Kites', voided_at: null },
      { id: PIMPRI, tournament_id: T, status: 'scheduled', scheduled_at: EIGHT, ground_label: 'Baner 2', team_a_name: 'Pimpri Pirates', team_b_name: 'FC Road Flyers', voided_at: null },
      { id: LATER, tournament_id: T, status: 'scheduled', scheduled_at: at(70), ground_label: 'Baner 2', team_a_name: 'Undri United', team_b_name: 'Kothrud Kings', voided_at: null },
    ],
  });
};
const call = async (u: Record<string, unknown>, id = KASBA) => {
  const res: any = { statusCode: 200, body: null };
  res.status = (c: number) => { res.statusCode = c; return res; };
  res.json = (b: unknown) => { res.body = b; return res; };
  await updateFixtures({ userId: 'org', params: { id: T }, body: { updates: [{ fixture_id: id, ...u }] } } as any, res);
  return res;
};
const row = (id: string) => db.t('matches').find((m) => m.id === id)!;
const MSG = 'Baner 2 already has Pimpri Pirates v FC Road Flyers at 8:00 am';

describe('PATCH /tournaments/:id/fixtures', () => {
  test('moved onto Baner 2 at 8:00: saved (as the 2.19.0 app expects), and the clash is said', async () => {
    seed();
    const r = await call({ ground_label: 'Baner 2' });
    expect(r.statusCode).toBe(200);
    expect(row(KASBA).ground_label).toBe('Baner 2');
    expect(r.body.updated).toBe(1);
    expect(r.body.warnings).toEqual([MSG]);
    expect(r.body.clashes).toEqual([{ id: KASBA, with_id: PIMPRI, ground: 'Baner 2', at: EIGHT, with_names: 'Pimpri Pirates v FC Road Flyers', message: MSG }]);
  });
  test('(L3 review) events of one tournament share its grounds: a sibling event\'s fixture there clashes', async () => {
    const PARENT = '55555555-5555-4555-8555-555555555555';
    const SIB = '66666666-6666-4666-8666-666666666666';
    seed({ parent_id: PARENT });
    db.t('tournaments').push({ id: PARENT, is_parent: true, parent_id: null, settings: {} }, { id: SIB, parent_id: PARENT, settings: {} });
    db.t('matches').push({ id: '77777777-7777-4777-8777-777777777777', tournament_id: SIB, status: 'scheduled', scheduled_at: EIGHT, ground_label: 'Kothrud B', team_a_name: 'Asha', team_b_name: 'Priya', voided_at: null });
    const r = await call({ ground_label: 'Kothrud B' });
    expect(r.statusCode).toBe(200);
    expect(r.body.warnings).toEqual(['Kothrud B already has Asha v Priya at 8:00 am']);
  });
  test('an overlapping slot on the same ground (any case) clashes; one a match length later doesn\'t', async () => {
    seed();
    expect((await call({ ground_label: 'baner 2 ', scheduled_at: at(30) })).body.clashes.map((c: any) => c.with_id)).toEqual([PIMPRI, LATER]);
    seed();
    expect((await call({ ground_label: 'Baner 2', scheduled_at: at(140) })).body.clashes).toBeUndefined();
    seed();
    expect((await call({ ground_label: 'Baner 2', scheduled_at: at(-70) })).body.clashes).toBeUndefined();
  });
  test('another ground, a played or voided fixture there, or no time: no clash, saved as before', async () => {
    seed();
    expect((await call({ ground_label: 'Kothrud B' })).body.warnings).toBeUndefined();
    seed();
    row(PIMPRI).status = 'completed';
    expect((await call({ ground_label: 'Baner 2' })).body.clashes).toBeUndefined();
    seed();
    row(PIMPRI).voided_at = '2026-12-01T00:00:00Z';
    expect((await call({ ground_label: 'Baner 2' })).body.clashes).toBeUndefined();
    seed();
    const r = await call({ ground_label: 'Baner 2', scheduled_at: null });
    expect([r.statusCode, row(KASBA).scheduled_at, r.body.clashes]).toEqual([200, null, undefined]);
  });
  test('the match length is the tournament\'s: 45 minutes apart clashes at 70, not at 40', async () => {
    seed();
    expect((await call({ ground_label: 'Baner 2', scheduled_at: at(115) })).body.clashes.map((c: any) => c.with_id)).toEqual([LATER]);
    seed({ match_duration_minutes: 40 });
    expect((await call({ ground_label: 'Baner 2', scheduled_at: at(115) })).body.clashes).toBeUndefined();
  });
  test('a team change only (no time, no ground): no clash check', async () => {
    seed();
    row(KASBA).ground_label = 'Baner 2';
    expect((await call({ team_a_name: 'Kasba XI' })).body.clashes).toBeUndefined();
  });
});

describe('groundClashes (shared with the app)', () => {
  const f = (id: string, o: object = {}) => ({ id, scheduled_at: EIGHT, ground_label: 'Baner 2', status: 'scheduled', team_a_name: 'A', team_b_name: 'B', ...o });
  test('words, TBD sides, live counts, a finished one doesn\'t', () => {
    expect(groundClashes(f('x'), [f('y', { team_a_name: null })], 60)[0]!.message).toBe('Baner 2 already has TBD v B at 8:00 am');
    expect(groundClashes(f('x'), [f('y', { status: 'live' })], 60)).toHaveLength(1);
    expect(groundClashes(f('x'), [f('y', { status: 'abandoned' }), f('z', { not_needed: true }), f('x')], 60)).toEqual([]);
    expect(groundClashes(f('x', { ground_label: '' }), [f('y')], 60)).toEqual([]);
    expect(groundClashes(f('x', { status: 'completed' }), [f('y')], 60)).toEqual([]);
    expect(clashTime('2026-12-05T07:30:00.000Z')).toBe('1:00 pm');
    expect(clashTime('2026-12-04T18:30:00.000Z')).toBe('12:00 am');
  });
  test('a long list: every clash found (no cap)', () => {
    const others = Array.from({ length: 2000 }, (_, i) => f(`o${i}`));
    expect(groundClashes(f('x'), others, 60)).toHaveLength(2000);
  });
  test('tournamentMatchMinutes: its own, else the sport\'s standard, else an hour', () => {
    expect(tournamentMatchMinutes({ match_duration_minutes: 70 }, 'cricket')).toBe(70);
    expect(tournamentMatchMinutes({ match_duration_minutes: null }, null)).toBe(60);
    expect(tournamentMatchMinutes({ match_duration_minutes: null }, 'football')).toBeGreaterThan(0);
  });
  testWithOtherRepo('byte-identical to the app\'s copy', () => {
    expect(fs.readFileSync(path.join(__dirname, '..', 'utils', 'groundClash.ts'), 'utf8')).toBe(readOtherRepo('src/utils/groundClash.ts'));
  });
});
