/**
 * BG-F1 (board group, 16 Dec 2026; reproduced on :4101 by test-plan/board-group/kit/bgf1_repro.mjs) · a chess rating
 * band judged the OVERALL chess rating (user_sport_profiles), not the rating at the tournament's speed
 * (user_chess_ratings): a rapid U-1400 event let in rapid 1500 / overall 1300 and refused rapid 1300 / overall 1500.
 * CH-005: the band, and the rating shown with an entry, is the speed's own. Every reader goes through
 * utils/tournamentRatings: singles / pairs entry (every path: self, organiser add, bulk add, late entry, replacement,
 * pair invites — playersRefusal), team entry (entryRefusal → categoryRefusalFor: captain entry, join code, organiser
 * add, approval, late fit, replacement), the entry check, the draw's re-check, the rating shown beside an entry
 * (GET /federation) and category prizes (sportclanRatings), seeding by rating and the ARO / TPR tie-breaks.
 * No games at the speed → the overall rating, as before (AD-BGF1); no rating at all → unrated, as before.
 */
import fs from 'fs';
import path from 'path';
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async (id: string) => ({ slug: id === 'S-CARROM' ? 'carrom' : 'chess', is_active: true })) }));
jest.mock('../utils/tournamentAuth', () => ({
  ...jest.requireActual('../utils/tournamentAuth'),
  isTournamentOrganiser: jest.fn(async (_t: string, u: string) => u === 'ORG'),
  isPairingsArbiter: jest.fn(async () => false),
}));
// eslint-disable-next-line import/first
import { playerRatingsFor, entryRatingsFor, tournamentSpeed } from '../utils/tournamentRatings';
// eslint-disable-next-line import/first
import { playersRefusal } from '../controllers/pairEntries.controller';
// eslint-disable-next-line import/first
import { categoryRefusalFor, entryCheck } from '../controllers/tournaments.controller';
// eslint-disable-next-line import/first
import { getFederation, sportclanRatings } from '../controllers/boardFederation.controller';
// eslint-disable-next-line import/first
import { rankExtrasFor } from '../utils/rankExtras';
// eslint-disable-next-line import/first
import { categoryProblem } from '../utils/tournamentSettings';

const T = 'aaaaaaaa-aaaa-4aaa-8aaa-00000000bf01';
const RAPID = { default: { drawAllowed: true, baseMinutes: 15, incrementSeconds: 10 } };
const res = () => { const r: any = { statusCode: 200, body: null }; r.status = (c: number) => { r.statusCode = c; return r; }; r.json = (b: unknown) => { r.body = b; return r; }; return r; };
// U1 rapid 1500 / overall 1300 · U2 rapid 1300 / overall 1500 · U3 no rapid games (blitz 1250; a voided rapid row) / overall 1500 · U4 unrated
const seed = (category: Record<string, unknown> | null = { maxRating: 1399 }, over: Record<string, unknown> = {}) => fakeDb({
  tournaments: [{ id: T, name: 'Rapid U-1400', status: 'upcoming', sport_id: 'S-CHESS', created_by: 'ORG', format: 'knockout', entry_kind: 'singles', fixtures_generated: false, max_teams: null, start_date: '2027-01-10', is_parent: false, parent_id: null, match_rules: RAPID, settings: { v: 1, ...(category ? { category } : {}) }, ...over }],
  users: [{ id: 'U1', name: 'Asha' }, { id: 'U2', name: 'Bina' }, { id: 'U3', name: 'Chetan' }, { id: 'U4', name: 'Dev' }],
  user_sport_profiles: [
    { user_id: 'U1', sport_id: 'S-CHESS', rating: 1300, matches_played: 9 },
    { user_id: 'U2', sport_id: 'S-CHESS', rating: 1500, matches_played: 9 },
    { user_id: 'U3', sport_id: 'S-CHESS', rating: 1500, matches_played: 9 },
  ],
  user_chess_ratings: [
    { user_id: 'U1', time_control: 'rapid', rating: 1500, matches_played: 6 },
    { user_id: 'U2', time_control: 'rapid', rating: 1300, matches_played: 6 },
    { user_id: 'U3', time_control: 'blitz', rating: 1250, matches_played: 6 },
    { user_id: 'U3', time_control: 'rapid', rating: 1200, matches_played: 0 },
  ],
  teams: [
    { id: 'TM1', name: 'Asha', sport_id: 'S-CHESS', kind: 'entry' }, { id: 'TM2', name: 'Bina', sport_id: 'S-CHESS', kind: 'entry' },
    { id: 'TM3', name: 'Chetan', sport_id: 'S-CHESS', kind: 'entry' }, { id: 'TM4', name: 'Dev', sport_id: 'S-CHESS', kind: 'entry' },
    { id: 'TMX', name: 'Asha and Bina', sport_id: 'S-CHESS', kind: 'team' },
  ],
  team_members: [
    { id: 'm1', team_id: 'TM1', user_id: 'U1', role: 'captain' }, { id: 'm2', team_id: 'TM2', user_id: 'U2', role: 'captain' },
    { id: 'm3', team_id: 'TM3', user_id: 'U3', role: 'captain' }, { id: 'm4', team_id: 'TM4', user_id: 'U4', role: 'captain' },
    { id: 'm5', team_id: 'TMX', user_id: 'U1', role: 'captain' }, { id: 'm6', team_id: 'TMX', user_id: 'U2', role: 'player' },
  ],
  tournament_entries: [
    { id: 'e1', tournament_id: T, team_id: 'TM1', status: 'approved' }, { id: 'e2', tournament_id: T, team_id: 'TM2', status: 'approved' },
    { id: 'e3', tournament_id: T, team_id: 'TM3', status: 'approved' }, { id: 'e4', tournament_id: T, team_id: 'TM4', status: 'approved' },
  ],
});
const tOf = () => db.t('tournaments')[0] as never;

describe('BG-F1 · the speed and the ratings read', () => {
  test('the speed is the opening stage’s clock; another sport has none', async () => {
    db = seed();
    expect(await tournamentSpeed({ sport_id: 'S-CHESS', match_rules: RAPID, format: 'swiss' })).toBe('rapid');
    expect(await tournamentSpeed({ sport_id: 'S-CHESS', match_rules: { default: { baseMinutes: 5, incrementSeconds: 0 } }, format: 'round_robin' })).toBe('blitz');
    expect(await tournamentSpeed({ sport_id: 'S-CHESS', match_rules: { default: { baseMinutes: 90, incrementSeconds: 30 } } })).toBe('classical');
    // a knockout opens with its knockout stage; a league / Swiss with its group rounds
    const split = { group: { baseMinutes: 3, incrementSeconds: 2 }, knockout: { baseMinutes: 15, incrementSeconds: 10 } };
    expect(await tournamentSpeed({ sport_id: 'S-CHESS', match_rules: split, format: 'knockout' })).toBe('rapid');
    expect(await tournamentSpeed({ sport_id: 'S-CHESS', match_rules: split, format: 'swiss' })).toBe('blitz');
    expect(await tournamentSpeed({ sport_id: 'S-CARROM', match_rules: RAPID })).toBeNull();
    // a caller that didn't read the clock: it is read from the tournament
    expect(await tournamentSpeed({ id: T, sport_id: 'S-CHESS' })).toBe('rapid');
  });
  test('chess: the speed’s rating (with games at it), else the overall one; unrated stays unrated', async () => {
    db = seed();
    const r = await playerRatingsFor(tOf(), ['U1', 'U2', 'U3', 'U4'], { playedOnly: false });
    expect(r).toEqual(new Map([['U1', { rating: 1500, speed: 'rapid' }], ['U2', { rating: 1300, speed: 'rapid' }], ['U3', { rating: 1500, speed: null }]]));
    // carrom (no speeds): the overall rating, as before
    const c = await playerRatingsFor({ sport_id: 'S-CARROM' }, ['U1'], { playedOnly: false });
    expect(c.size).toBe(0); // U1 has no carrom profile
  });
  test('playedOnly: an overall rating with no games (the 1200 a saved profile holds) isn’t a rating', async () => {
    db = seed();
    db.t('user_sport_profiles').push({ user_id: 'U4', sport_id: 'S-CHESS', rating: 1200, matches_played: 0 });
    expect((await playerRatingsFor(tOf(), ['U4'], { playedOnly: true })).size).toBe(0);
    expect((await playerRatingsFor(tOf(), ['U4'], { playedOnly: false })).get('U4')).toEqual({ rating: 1200, speed: null });
  });
  test('an entry’s rating: its players’ average; at the speed only when every rating counted is', async () => {
    db = seed();
    db.t('team_members').push({ id: 'm8', team_id: 'TMZ', user_id: 'U1', role: 'captain' }, { id: 'm9', team_id: 'TMZ', user_id: 'U3', role: 'player' });
    const r = await entryRatingsFor(tOf(), ['TM1', 'TMX', 'TM3', 'TM4', 'TMZ'], { playedOnly: true });
    expect(r.get('TMZ')).toEqual({ rating: 1500, speed: null }); // rapid 1500 + overall 1500: not all at the speed
    expect(r.get('TM1')).toEqual({ rating: 1500, speed: 'rapid' });
    expect(r.get('TMX')).toEqual({ rating: 1400, speed: 'rapid' });
    expect(r.get('TM3')).toEqual({ rating: 1500, speed: null });
    expect(r.has('TM4')).toBe(false);
  });
  test('the band’s words name the rating judged; another sport’s are as before', () => {
    expect(categoryProblem({ maxRating: 1399 }, [{ name: 'Asha', rating: 1500, ratingAt: 'rapid' }], new Date())).toBe('This event is for players rated up to 1399, and Asha is rated 1500 (rapid).');
    expect(categoryProblem({ minRating: 1400 }, [{ name: 'Bina', rating: 1300, ratingAt: 'rapid' }], new Date())).toBe('This event is for players rated 1400 and up, and Bina is rated 1300 (rapid).');
    expect(categoryProblem({ maxRating: 1399 }, [{ name: 'Asha', rating: 1500 }], new Date())).toBe('This event is for players rated up to 1399, and Asha is rated 1500.');
  });
});

describe('BG-F1 · a rapid U-1400 band judges the rapid rating', () => {
  test('singles / pairs (playersRefusal: self entry, organiser add, bulk add, late entry, replacement, pair invites)', async () => {
    db = seed(undefined, { entry_kind: 'singles' });
    db.t('tournament_entries').length = 0; // nobody entered yet
    const t = tOf();
    const r1 = await playersRefusal(t, ['U1'], { asOrganiser: true });
    expect(r1?.body).toEqual({ error: 'This event is for players rated up to 1399, and Asha is rated 1500 (rapid).', code: 'CATEGORY' });
    expect(await playersRefusal(t, ['U2'], { asOrganiser: true })).toBeNull(); // overall 1500, rapid 1300: in
    const r3 = await playersRefusal(t, ['U3'], { asOrganiser: true }); // no rapid games: the overall rating, named as such
    expect(r3?.body.error).toBe('This event is for players rated up to 1399, and Chetan is rated 1500 (overall; no rapid games yet).');
    expect(await playersRefusal(t, ['U4'], { asOrganiser: true })).toBeNull(); // unrated: an "up to" band lets them in, as before
  });
  test('a "from" band: the rapid rating too; unrated refused, as before', async () => {
    db = seed({ minRating: 1400 });
    db.t('tournament_entries').length = 0;
    const t = tOf();
    expect(await playersRefusal(t, ['U1'], { asOrganiser: true })).toBeNull();
    expect((await playersRefusal(t, ['U2'], { asOrganiser: true }))?.body.error).toBe('This event is for players rated 1400 and up, and Bina is rated 1300 (rapid).');
    expect((await playersRefusal(t, ['U4'], { asOrganiser: true }))?.body.error).toBe('Dev has no rating in this sport yet (this event is for 1400 and up).');
  });
  test('teams (entryRefusal / the draw’s re-check: categoryRefusalFor) — every player on the roster', async () => {
    db = seed();
    const t = tOf();
    expect((await categoryRefusalFor({ maxRating: 1399 }, 'TM1', t)).why).toBe('This event is for players rated up to 1399, and Asha is rated 1500 (rapid).');
    expect((await categoryRefusalFor({ maxRating: 1399 }, 'TM2', t)).why).toBeNull();
    expect((await categoryRefusalFor({ maxRating: 1399 }, 'TMX', t)).why).toBe('This event is for players rated up to 1399, and Asha is rated 1500 (rapid).');
    expect((await categoryRefusalFor({ minRating: 1400 }, 'TMX', t)).why).toBe('This event is for players rated 1400 and up, and Bina is rated 1300 (rapid).');
    // CH-5 B: a typed federation rating still stands for every player's
    expect((await categoryRefusalFor({ maxRating: 1399 }, 'TM1', t, 1350)).why).toBeNull();
  });
  test('the entry check (the organiser’s picker / join by code) says the same', async () => {
    db = seed(undefined, { entry_kind: 'team' });
    db.t('tournament_entries').length = 0;
    db.t('team_members').push({ id: 'm7', team_id: 'TMY', user_id: 'U2', role: 'captain' });
    db.t('teams').push({ id: 'TMY', name: 'Bina’s team', sport_id: 'S-CHESS', kind: 'team' });
    const TMX = 'bbbbbbbb-bbbb-4bbb-8bbb-0000000000a1'; const TMY = 'bbbbbbbb-bbbb-4bbb-8bbb-0000000000a2';
    for (const r of db.t('teams')) if (r.id === 'TMX') r.id = TMX; else if (r.id === 'TMY') r.id = TMY;
    for (const r of db.t('team_members')) if (r.team_id === 'TMX') r.team_id = TMX; else if (r.team_id === 'TMY') r.team_id = TMY;
    for (const r of db.t('team_members')) if (r.team_id === TMX && r.user_id === 'U2') r.team_id = 'gone'; // TMX: Asha alone
    const out = res();
    await entryCheck({ userId: 'ORG', params: { id: T }, body: { team_ids: [TMX, TMY], as: 'organiser' } } as never, out);
    expect(out.body.teams).toEqual([
      { team_id: TMX, ok: false, code: 'CATEGORY', reason: 'This event is for players rated up to 1399, and Asha is rated 1500 (rapid).' },
      { team_id: TMY, ok: true, code: null, reason: null },
    ]);
  });
});

describe('BG-F1 · the rating shown, prizes, seeding, tie-breaks', () => {
  test('beside an entry: the SportClan rating at the speed, and which speed it is', async () => {
    db = seed();
    const g = res();
    await getFederation({ userId: 'ORG', params: { id: T } } as never, g);
    const row = (tm: string) => g.body.entries.find((e: { team_id: string }) => e.team_id === tm);
    expect([row('TM1').sportclan_rating, row('TM1').sportclan_rating_speed]).toEqual([1500, 'rapid']);
    expect([row('TM2').sportclan_rating, row('TM2').sportclan_rating_speed]).toEqual([1300, 'rapid']);
    expect([row('TM3').sportclan_rating, row('TM3').sportclan_rating_speed]).toEqual([1500, null]);
    expect([row('TM4').sportclan_rating, row('TM4').sportclan_rating_speed]).toEqual([null, null]);
    expect(g.body.rating_speed).toBe('rapid');
  });
  test('category prizes read the same ratings (sportclanRatings)', async () => {
    db = seed();
    expect(await sportclanRatings(['TM1', 'TM2', 'TM4'], tOf())).toEqual(new Map([['TM1', 1500], ['TM2', 1300]]));
  });
  test('the ARO / TPR tie-breaks read the speed’s ratings', async () => {
    db = seed();
    const t = { ...(db.t('tournaments')[0] as Record<string, unknown>), tiebreaker_rules: ['aro'] };
    const ex = (await rankExtrasFor(t as never, [{ id: 'g1', team_a_id: 'TM1', team_b_id: 'TM2' }]))('');
    expect(ex.ratings).toEqual(new Map([['TM1', 1500], ['TM2', 1300]]));
  });
  test('wired: every band, the draw’s seeding and re-check, prizes and the shown rating read tournamentRatings — no overall-only read is left', () => {
    const src = (f: string) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
    const tc = src('controllers/tournaments.controller.ts');
    // Integration (board × p5-sec3): the draw passes drawT, the whole tournament row (match_rules: the speed) with its id
    expect(tc).toMatch(/const drawT = \{ \.\.\.\(tournament as [^)]*\), id: String\(id\) \}/);
    expect(tc).toMatch(/categoryRefusalFor\(drawCategory, t\.id, drawT as RatingTournament & typeof drawT,[^;]*typedBandRating\(tournament/);
    expect(tc).toMatch(/seeding === 'rating'\) \{[\s\S]{0,400}entryRatingsFor\(tournament as RatingTournament, rows\.map\(\(r\) => r\.team_id\), \{ playedOnly: true \}\)/);
    expect(tc).toMatch(/categoryRefusalFor\(category, teamId, t as RatingTournament & \{ id: string; start_date\?: string \| null; settings\?: unknown \}, undefined,/); // + p5-sec3's check
    expect(src('controllers/categoryPrizes.controller.ts')).toMatch(/sportclanRatings\(order, x\.t\)/);
    for (const f of ['controllers/tournaments.controller.ts', 'controllers/pairEntries.controller.ts', 'controllers/boardFederation.controller.ts', 'utils/rankExtras.ts']) {
      expect([f, /from\('user_sport_profiles'\)\.select\('user_id, rating(, matches_played)?'\)/.test(src(f))]).toEqual([f, false]);
    }
  });
});
