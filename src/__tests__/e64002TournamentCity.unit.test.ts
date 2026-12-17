/**
 * E64-002 (E2E 64-team cricket knockout): a Pune organiser's tournament had no city (no field on the
 * form), so its 63 fixtures had none either and weren't Pune's nearby matches. The tournament now
 * takes a city from the list (its name stored with it); its fixtures (generated, added later) carry
 * it; a new city in Edit moves the matches still to be played; and the nearby list really shows them.
 * A tournament made without one (an older app) is as before: no city.
 */
import fs from 'fs';
import path from 'path';
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async () => true), canManageTournament: jest.fn(async () => true), logAdminAction: jest.fn() }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUsers: jest.fn(async () => undefined), notifyUser: jest.fn(async () => undefined), matchAudienceIds: jest.fn(async () => []) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'cricket' })) }));
jest.mock('../utils/sports', () => ({ ...jest.requireActual('../utils/sports'), validateSportForCreate: jest.fn(async () => null), activeSportIds: jest.fn(async () => null) }));
jest.mock('../utils/testContent', () => ({ ...jest.requireActual('../utils/testContent'), hideTestFor: jest.fn(async () => false) }));
// eslint-disable-next-line import/first
import { createTournament, updateTournament } from '../controllers/tournaments.controller';
// eslint-disable-next-line import/first
import { getNearbyMatches } from '../controllers/features.controller';

const PUNE = '11111111-1111-4111-8111-111111111111';
const MUMBAI = '22222222-2222-4222-8222-222222222222';
const T = '33333333-3333-4333-8333-333333333333';
const EV = '44444444-4444-4444-8444-444444444444';
const cities = [{ id: PUNE, name: 'Pune', state: 'Maharashtra' }, { id: MUMBAI, name: 'Mumbai', state: 'Maharashtra' }];
const res = () => {
  const r: any = { statusCode: 200, body: null, setHeader: jest.fn() };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  return r;
};
const create = async (body: object) => { const r = res(); await createTournament({ userId: 'org', body: { sport_id: 'sp', name: 'Pune Premier Cup', format: 'knockout', max_teams: 64, ...body }, headers: {}, params: {}, query: {} } as any, r); return r; };
const edit = async (body: object, id = T) => { const r = res(); await updateTournament({ userId: 'org', params: { id }, body, headers: {}, query: {} } as any, r); return r; };

describe('a new tournament takes a city from the list', () => {
  beforeEach(() => { db = fakeDb({ cities, tournaments: [] }); });
  test('stored with its id and name (the name from the list, whatever the app sent)', async () => {
    const r = await create({ city_id: PUNE, city: 'pune ' });
    expect(r.statusCode).toBe(200);
    expect([r.body.tournament.city_id, r.body.tournament.city]).toEqual([PUNE, 'Pune']);
  });
  test('an older app sends none: no city, as before', async () => {
    const r = await create({});
    expect(r.statusCode).toBe(200);
    expect([r.body.tournament.city_id, r.body.tournament.city]).toEqual([null, null]);
  });
  test('a city that isn\'t one is said (it was a 500 on the insert)', async () => {
    for (const city_id of ['nope', '55555555-5555-4555-8555-555555555555', 42]) {
      const r = await create({ city_id });
      expect([r.statusCode, r.body.code]).toEqual([400, 'INVALID_CITY']);
    }
    expect(db.t('tournaments')).toHaveLength(0);
  });
  test('a tournament made of events: every event takes its city', async () => {
    const r = await create({ city_id: PUNE, format: undefined, max_teams: undefined, events: [{ label: 'U14', format: 'knockout', max_teams: 8 }, { label: 'Open', format: 'knockout', max_teams: 16 }] });
    expect(r.statusCode).toBe(200);
    expect(r.body.tournament.events.map((e: any) => [e.city_id, e.city])).toEqual([[PUNE, 'Pune'], [PUNE, 'Pune']]);
  });
});

describe('Edit tournament: the city', () => {
  const seed = (t: object = {}) => {
    db = fakeDb({
      cities,
      tournaments: [{ id: T, created_by: 'org', status: 'upcoming', name: 'Pune Premier Cup', format: 'knockout', sport_id: 'sp', city_id: null, city: null, is_parent: false, parent_id: null, settings: {}, updated_at: '2026-11-28T00:00:00Z', ...t }],
      tournament_organisers: [{ tournament_id: T, user_id: 'org', role: 'organiser' }],
      matches: [
        { id: 'm-sched', tournament_id: T, status: 'scheduled', city_id: null, voided_at: null },
        { id: 'm-live', tournament_id: T, status: 'live', city_id: null, voided_at: null },
        { id: 'm-done', tournament_id: T, status: 'completed', city_id: null, voided_at: null },
        { id: 'm-void', tournament_id: T, status: 'scheduled', city_id: null, voided_at: '2026-11-20T00:00:00Z' },
        { id: 'm-other', tournament_id: 'other', status: 'scheduled', city_id: null, voided_at: null },
      ],
    });
  };
  const city = (id: string) => db.t('matches').find((m) => m.id === id)!.city_id;
  test('set: the tournament gets it with its name; the matches still to be played get it; played ones keep theirs', async () => {
    seed();
    const r = await edit({ city_id: PUNE });
    expect(r.statusCode).toBe(200);
    expect([db.t('tournaments')[0]!.city_id, db.t('tournaments')[0]!.city]).toEqual([PUNE, 'Pune']);
    expect(['m-sched', 'm-live', 'm-done', 'm-void', 'm-other'].map(city)).toEqual([PUNE, PUNE, null, null, null]);
  });
  test('changed, then cleared (the name goes too)', async () => {
    seed({ city_id: PUNE, city: 'Pune' });
    await edit({ city_id: MUMBAI });
    expect(db.t('tournaments')[0]!.city).toBe('Mumbai');
    expect(city('m-sched')).toBe(MUMBAI);
    await edit({ city_id: '' });
    expect([db.t('tournaments')[0]!.city_id, db.t('tournaments')[0]!.city]).toEqual([null, null]);
    expect(city('m-sched')).toBeNull();
  });
  test('a bad city is refused; nothing changes', async () => {
    seed();
    const r = await edit({ city_id: 'nope' });
    expect([r.statusCode, r.body.code]).toEqual([400, 'INVALID_CITY']);
    expect(db.t('tournaments')[0]!.city_id).toBeNull();
  });
  test('an edit that doesn\'t send the city (the 2.19.0 form) leaves it and the matches alone', async () => {
    seed({ city_id: PUNE, city: 'Pune' });
    db.t('matches')[0]!.city_id = MUMBAI;
    await edit({ venue: 'Balewadi' });
    expect([db.t('tournaments')[0]!.city_id, city('m-sched')]).toEqual([PUNE, MUMBAI]);
  });
  test('a tournament made of events: its events and their unplayed matches follow', async () => {
    seed({ is_parent: true });
    db.t('tournaments').push({ id: EV, created_by: 'org', status: 'upcoming', name: 'Pune Premier Cup · U14', format: 'knockout', sport_id: 'sp', city_id: null, city: null, is_parent: false, parent_id: T, settings: {} });
    db.t('matches').push({ id: 'm-ev', tournament_id: EV, status: 'scheduled', city_id: null, voided_at: null });
    await edit({ city_id: PUNE });
    expect(db.t('tournaments').find((t) => t.id === EV)!.city_id).toBe(PUNE);
    expect(city('m-ev')).toBe(PUNE);
  });
});

describe('the fixtures carry the tournament\'s city', () => {
  test('every fixture the draw / later rounds insert takes it (and a match added to the tournament)', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'controllers', 'tournaments.controller.ts'), 'utf8');
    // Each insert into matches builds its rows with the tournament's city (base.city_id / tournament.city_id / t.city_id).
    // (decision 2, 17 Dec 2026: insertDrawRows is the draws' one-statement write — it takes rows its callers built, checked below)
    const inserts = [...src.matchAll(/from\('matches'\)\.insert\(/g)].map((m) => m.index!).filter((at) => !src.slice(Math.max(0, at - 300), at).includes('async function insertDrawRows('));
    for (const at of [...src.matchAll(/await insertDrawRows\(/g)].map((m) => m.index!)) expect(src.slice(Math.max(0, at - 9000), at)).toMatch(/city_id: (base|tournament|t|ctx\.t)(\s+as any\))?\.city_id/);
    expect(inserts.length).toBeGreaterThan(5);
    for (const at of inserts) expect(src.slice(Math.max(0, at - 2600), at + 900)).toMatch(/city_id: (base|tournament|t|ctx\.t)(\s+as any\))?\.city_id/);
    const mc = fs.readFileSync(path.join(__dirname, '..', 'controllers', 'matches.controller.ts'), 'utf8');
    expect(mc).toContain("select('city_id').eq('id', tournament_id)");
    expect(mc).toContain('city_id: matchCityId,');
  });
});

describe('nearby matches find them', () => {
  const now = Date.now();
  const inH = (h: number) => new Date(now + h * 3600_000).toISOString();
  test('all 63 fixtures of a Pune draw in the next days (it stopped at 50, oldest first); old unplayed and other cities left out; live ones kept', async () => {
    db = fakeDb({
      users: [{ id: 'me', city_id: PUNE }],
      matches: [
        ...Array.from({ length: 63 }, (_, i) => ({ id: `fx${i}`, tournament_id: T, sport_id: 'sp', city_id: PUNE, status: 'scheduled', scheduled_at: inH(30 + i) })),
        ...Array.from({ length: 60 }, (_, i) => ({ id: `stale${i}`, tournament_id: 'old', sport_id: 'sp', city_id: PUNE, status: 'scheduled', scheduled_at: inH(-500 - i) })),
        { id: 'live-late', tournament_id: T, sport_id: 'sp', city_id: PUNE, status: 'live', scheduled_at: inH(-9) },
        { id: 'mumbai', tournament_id: 'x', sport_id: 'sp', city_id: MUMBAI, status: 'scheduled', scheduled_at: inH(40) },
        { id: 'done', tournament_id: T, sport_id: 'sp', city_id: PUNE, status: 'completed', scheduled_at: inH(-2) },
      ],
    });
    const r = res();
    await getNearbyMatches({ userId: 'me', query: {} } as any, r);
    expect(r.statusCode).toBe(200);
    const ids = [...r.body.today, ...r.body.thisWeek, ...r.body.thisMonth].map((m: any) => m.id);
    expect(ids.filter((x: string) => x.startsWith('fx'))).toHaveLength(63);
    expect(ids).toContain('live-late');
    expect(ids.some((x: string) => x.startsWith('stale') || x === 'mumbai' || x === 'done')).toBe(false);
    expect(r.body.today[0].id).toBe('live-late');
    expect(r.body.thisWeek[0].tournament_id).toBe(T);
  });
  test('past 1,000 rows', async () => {
    db = fakeDb({ users: [{ id: 'me', city_id: PUNE }], matches: Array.from({ length: 1500 }, (_, i) => ({ id: `m${String(i).padStart(4, '0')}`, sport_id: 'sp', city_id: PUNE, status: 'scheduled', scheduled_at: inH(30 + (i % 100)) })) }, { maxRows: 1000 });
    const r = res();
    await getNearbyMatches({ userId: 'me', query: {} } as any, r);
    expect(r.body.thisWeek.length + r.body.thisMonth.length + r.body.today.length).toBe(1500);
  });
});

describe('nearby for one sport (the Sport Hub\'s "Upcoming near you")', () => {
  const now = Date.now();
  const inH = (h: number) => new Date(now + h * 3600_000).toISOString();
  const CRICKET = '66666666-6666-4666-8666-666666666666';
  const FOOTBALL = '77777777-7777-4777-8777-777777777777';
  const seed = () => {
    db = fakeDb({
      users: [{ id: 'me', city_id: PUNE }],
      matches: [
        { id: 'fixture', tournament_id: T, sport_id: CRICKET, city_id: PUNE, status: 'scheduled', scheduled_at: inH(30), ground_label: 'Baner 2', voided_at: null },
        { id: 'casual', tournament_id: null, sport_id: CRICKET, city_id: PUNE, status: 'scheduled', scheduled_at: inH(50), ground_label: null, voided_at: null },
        { id: 'football', tournament_id: null, sport_id: FOOTBALL, city_id: PUNE, status: 'scheduled', scheduled_at: inH(40), voided_at: null },
        { id: 'voided', tournament_id: T, sport_id: CRICKET, city_id: PUNE, status: 'scheduled', scheduled_at: inH(35), voided_at: inH(-1) },
      ],
    });
  };
  const ask = async (query: object) => { const r = res(); await getNearbyMatches({ userId: 'me', query } as any, r); return r; };
  const idsOf = (r: any) => [...r.body.today, ...r.body.thisWeek, ...r.body.thisMonth].map((m: any) => m.id);
  test('sport_id: that sport\'s tournament fixtures and casual matches, with the ground; never a voided one', async () => {
    seed();
    const r = await ask({ sport_id: CRICKET });
    expect(idsOf(r)).toEqual(['fixture', 'casual']);
    expect(r.body.thisWeek[0].ground_label).toBe('Baner 2');
  });
  test('without sport_id (as before): every sport', async () => {
    seed();
    expect(idsOf(await ask({}))).toEqual(['fixture', 'football', 'casual']);
  });
  test('a bad id is a 400, not a 500', async () => {
    seed();
    expect((await ask({ sport_id: 'cricket' })).statusCode).toBe(400);
    expect((await ask({ city_id: 'pune' })).statusCode).toBe(400);
  });
  test('no city (none asked, none on the profile): nothing, as before', async () => {
    seed();
    db.t('users')[0]!.city_id = null;
    expect((await ask({ sport_id: CRICKET })).body).toEqual({ today: [], thisWeek: [], thisMonth: [] });
  });
});
