/**
 * CH-5 B (Dipak, 4 Dec 2026; built 11 Dec 2026) · a typed FIDE / national rating per chess player (entry), beside the
 * app's own rating (A stays: the SportClan rating, labelled as its own). Usable for seeding and rating bands when the
 * tournament says so (settings.ratingSource 'federation'); NEVER recalculated — nothing a result does writes it.
 *   - stored with BG-10's ID (settings.federation[team].rating), a whole number 1–4000, chess only;
 *   - seeding 'rating' draws by it (unrated after the rated, in entry order — BD-7's rule);
 *   - a rating band: an entry isn't held to it before its rating is typed (entry time), a typed rating outside it
 *     is refused, and the draw checks every entry against it (unrated in a "from X" band: refused, as BD-7's);
 *   - the average rating of opponents (and CH-3's TPR) read it.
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
import { fedEntryRefusal, cleanFedEntry, federationOf, fedRatingOf, typedDrawRatings, typedBandRating } from '../utils/boardFederation';
// eslint-disable-next-line import/first
import { getFederation, setFederation } from '../controllers/boardFederation.controller';
// eslint-disable-next-line import/first
import { settingsRefusal, storedSettings, entryCategory, usesFedRatings } from '../utils/tournamentSettings';
// eslint-disable-next-line import/first
import { drawOrder } from '../utils/drawOrder';
// eslint-disable-next-line import/first
import { rankExtrasFor } from '../utils/rankExtras';

const T = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000c05';
const res = () => { const r: any = { statusCode: 200, body: null }; r.status = (c: number) => { r.statusCode = c; return r; }; r.json = (b: unknown) => { r.body = b; return r; }; return r; };
const seed = (settings: Record<string, unknown> = {}, over: Record<string, unknown> = {}) => fakeDb({
  tournaments: [{ id: T, sport_id: 'S-CHESS', created_by: 'ORG', settings: { v: 1, ...settings }, fixtures_generated: false, entry_kind: 'singles', ...over }],
  tournament_entries: [{ id: 'e1', tournament_id: T, team_id: 'P1', status: 'approved' }, { id: 'e2', tournament_id: T, team_id: 'P2', status: 'approved' }],
  teams: [{ id: 'P1', name: 'Asha' }, { id: 'P2', name: 'Bina' }],
  team_members: [{ id: 'm1', team_id: 'P1', user_id: 'U1', role: 'captain' }, { id: 'm2', team_id: 'P2', user_id: 'U2', role: 'captain' }],
  user_sport_profiles: [{ user_id: 'U1', sport_id: 'S-CHESS', rating: 1312, matches_played: 4 }],
});

describe('CH-5 · the typed rating', () => {
  test('a whole number 1–4000, chess only; null / "" clears; left out keeps', () => {
    expect(fedEntryRefusal('chess', { fed_rating: 1850 })).toBeNull();
    expect(fedEntryRefusal('chess', { fed_rating: 4000 })).toBeNull();
    expect(fedEntryRefusal('chess', { fed_rating: 4001 })?.code).toBe('BAD_FED_RATING');
    expect(fedEntryRefusal('chess', { fed_rating: 0 })?.code).toBe('BAD_FED_RATING');
    expect(fedEntryRefusal('chess', { fed_rating: 1850.5 })?.code).toBe('BAD_FED_RATING');
    expect(fedEntryRefusal('chess', { fed_rating: '1850' })?.code).toBe('BAD_FED_RATING');
    expect(fedEntryRefusal('carrom', { fed_rating: 1500 })).toEqual({ error: 'A typed rating is for chess.', code: 'BAD_FED_RATING' });
    expect(cleanFedEntry({ fed_rating: 1850 }, { id: '7' })).toEqual({ id: '7', rating: 1850 });
    expect(cleanFedEntry({ fed_rating: null }, { id: '7', rating: 1850 })).toEqual({ id: '7' });
    expect(cleanFedEntry({ fed_id: 'x' }, { rating: 1850 })).toEqual({ id: 'x', rating: 1850 });
    expect(fedRatingOf(federationOf({ federation: { P1: { rating: 2001 }, P2: { rating: 'x' } } }), 'P1')).toBe(2001);
    expect(fedRatingOf(federationOf({ federation: { P2: { rating: 'x' } } }), 'P2')).toBeNull();
  });
  test('the setting: ratingSource "federation" for chess only, kept and cleared by an edit', () => {
    expect(settingsRefusal('chess', 'swiss', { ratingSource: 'federation' })).toBeNull();
    expect(settingsRefusal('chess', 'swiss', { ratingSource: 'sportclan' })).toBeNull();
    expect(settingsRefusal('chess', 'swiss', { ratingSource: 'elo' })?.error).toBe('Ratings are the SportClan rating or the typed federation ratings.');
    expect(settingsRefusal('carrom', 'swiss', { ratingSource: 'federation' })?.error).toBe('Typed federation ratings are for chess.');
    expect(storedSettings({ ratingSource: 'federation' }, { v: 1 }).ratingSource).toBe('federation');
    expect(storedSettings({ ratingSource: 'sportclan' }, { v: 1, ratingSource: 'federation' } as never).ratingSource).toBeUndefined();
    expect(storedSettings({ seeding: 'rating' }, { v: 1, ratingSource: 'federation' } as never).ratingSource).toBe('federation');
    expect(usesFedRatings({ settings: { ratingSource: 'federation' } })).toBe(true);
    expect(usesFedRatings({ settings: {} })).toBe(false);
  });
  test('a band waits for the typed rating at entry time (age / gender still checked); the SportClan rating band as before', () => {
    const band = { maxRating: 1600, underAge: 14 };
    expect(entryCategory(band, { ratingSource: 'federation' } as never)).toEqual({ underAge: 14 });
    expect(entryCategory(band, {} as never)).toEqual(band);
    expect(entryCategory({ minRating: 1000 }, { ratingSource: 'federation' } as never)).toBeNull();
    expect(entryCategory(null, { ratingSource: 'federation' } as never)).toBeNull();
  });
  test('seeding by rating: typed ratings first (highest first), the unrated after in entry order', () => {
    const order = drawOrder([
      { team_id: 'A', entered_at: '1', rating: null }, { team_id: 'B', entered_at: '2', rating: 2100 },
      { team_id: 'C', entered_at: '3', rating: 1500 }, { team_id: 'D', entered_at: '0', rating: null },
    ], 'rating').map((e) => e.team_id);
    expect(order).toEqual(['B', 'C', 'D', 'A']);
  });
});

describe('CH-5 · the endpoints', () => {
  test('GET shows the typed rating and the SportClan rating side by side, each labelled as itself', async () => {
    db = seed({ ratingSource: 'federation', federation: { P1: { id: '25012345', rating: 1850 } } });
    const g = res();
    await getFederation({ userId: 'ORG', params: { id: T } } as never, g);
    expect(g.body.rating_source).toBe('federation');
    expect(g.body.entries[0]).toEqual({ team_id: 'P1', name: 'Asha', withdrawn: false, fed_id: '25012345', fed_rating: 1850, fed_title: null, fed_country: null, sportclan_rating: 1312, sportclan_rating_speed: null, pending: false, mine: false, can_edit: true }); // follow-up gaps 1–2: pending / mine / can_edit
    expect(g.body.entries[1]).toEqual({ team_id: 'P2', name: 'Bina', withdrawn: false, fed_id: null, fed_rating: null, fed_title: null, fed_country: null, sportclan_rating: null, sportclan_rating_speed: null, pending: false, mine: false, can_edit: true });
  });
  test('a typed rating outside the band is refused (with typed ratings in use); inside it is stored', async () => {
    db = seed({ ratingSource: 'federation', category: { maxRating: 1600 } });
    let r = res();
    await setFederation({ userId: 'ORG', params: { id: T, teamId: 'P1' }, body: { fed_rating: 1700 } } as never, r);
    expect(r.statusCode).toBe(400);
    expect(r.body).toEqual({ error: 'This event is for players rated up to 1600, and Asha is rated 1700.', code: 'CATEGORY' });
    r = res();
    await setFederation({ userId: 'ORG', params: { id: T, teamId: 'P1' }, body: { fed_rating: 1600 } } as never, r);
    expect(r.statusCode).toBe(200);
    expect(db.t('tournaments')[0]!.settings.federation).toEqual({ P1: { rating: 1600 } });
  });
  test('without typed ratings in use the band is the SportClan rating’s: a typed rating is just stored', async () => {
    db = seed({ category: { maxRating: 1600 } });
    const r = res();
    await setFederation({ userId: 'ORG', params: { id: T, teamId: 'P1' }, body: { fed_rating: 1700 } } as never, r);
    expect(r.statusCode).toBe(200);
  });
  test('ARO reads the typed ratings when the tournament uses them; else the SportClan ones', async () => {
    db = seed();
    const ms = [{ id: 'g1', team_a_id: 'P1', team_b_id: 'P2' }];
    const fedT = { settings: { ratingSource: 'federation', federation: { P1: { rating: 1850 }, P2: { rating: 1500 } } }, tiebreaker_rules: ['aro'], sport_id: 'S-CHESS' };
    expect((await rankExtrasFor(fedT, ms))('').ratings).toEqual(new Map([['P1', 1850], ['P2', 1500]]));
    const appT = { settings: { federation: { P1: { rating: 1850 } } }, tiebreaker_rules: ['aro'], sport_id: 'S-CHESS' };
    expect((await rankExtrasFor(appT, ms))('').ratings).toEqual(new Map([['P1', 1312]]));
  });
});

describe('CH-5 · never recalculated', () => {
  test('only the federation endpoint writes settings.federation (no result, rating or completion path does)', () => {
    const root = path.join(__dirname, '..');
    const files: string[] = [];
    const walk = (d: string) => { for (const f of fs.readdirSync(d)) { const p = path.join(d, f); if (fs.statSync(p).isDirectory()) { if (f !== '__tests__') walk(p); } else if (p.endsWith('.ts')) files.push(p); } };
    walk(root);
    const code = (f: string) => fs.readFileSync(f, 'utf8').split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).join('\n'); // comments out
    const writers = files.filter((f) => /federation:\s*(map|\{)/.test(code(f))).map((f) => path.relative(root, f));
    expect(writers).toEqual([path.join('controllers', 'boardFederation.controller.ts')]);
  });
});

describe('CH-5 · the draw', () => {
  const fedT = { settings: { ratingSource: 'federation', federation: { P1: { rating: 2100 }, P3: { id: 'x' } } } };
  test('seeding by rating reads the typed ratings (none typed = unrated) only when the tournament uses them', () => {
    expect(typedDrawRatings(fedT, ['P1', 'P2', 'P3'])).toEqual(new Map([['P1', 2100], ['P2', null], ['P3', null]]));
    expect(typedDrawRatings({ settings: { federation: { P1: { rating: 2100 } } } }, ['P1'])).toBeNull();
  });
  test('the band at the draw: the typed rating (null when none), undefined = the SportClan ratings', () => {
    expect(typedBandRating(fedT, 'P1')).toBe(2100);
    expect(typedBandRating(fedT, 'P2')).toBeNull();
    expect(typedBandRating({ settings: {} }, 'P1')).toBeUndefined();
  });
  test('wired: the draw seeds and bands by them; every entry path checks the entry category', () => {
    const tc = fs.readFileSync(path.join(__dirname, '../controllers/tournaments.controller.ts'), 'utf8');
    expect(tc).toMatch(/typedDrawRatings\(tournament/);
    expect(tc).toMatch(/categoryRefusalFor\(drawCategory,[^;]*typedBandRating\(tournament/);
    expect(tc.match(/const category = entryCategory\(/g)?.length).toBe(2);
    const pe = fs.readFileSync(path.join(__dirname, '../controllers/pairEntries.controller.ts'), 'utf8');
    expect(pe).toMatch(/const category = entryCategory\(/);
    // once results are in, the ratings in use are fixed (the table's ARO / TPR would move under people)
    expect(tc).toMatch(/'ratingSource' in incoming[\s\S]{0,200}tournamentHasResult[\s\S]{0,200}RATING_SOURCE_LOCKED/);
  });
});
