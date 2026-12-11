/**
 * BG-11 B (Dipak, 4 Dec 2026; built 11 Dec 2026) · prizes per category: the organiser lists the prizes of each category
 * (Open, Best woman, Under-13, Below 1600, Unrated…), the server suggests the winners by the final rank, the organiser
 * confirms (and may change any). No money moves in the app: a prize is a label (and, if the organiser wants, its worth —
 * used only to hand out the bigger prize first).
 *   - one prize each (the usual rule, on by default): prizes go out biggest first (worth, then the order listed, then
 *     the place), each to the best-placed player who can have it and has none yet;
 *   - ties: the final rank already has the tie-breaks; players level on every tie-break are named beside the
 *     suggestion ("level with …") — how to split it is the organiser's (option C, automatic splitting, was not chosen);
 *   - withdrawn players get no prize; a team entry fits a category when every player does.
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'chess', is_active: true })) }));
jest.mock('../utils/tournamentAuth', () => ({
  ...jest.requireActual('../utils/tournamentAuth'),
  isTournamentOrganiser: jest.fn(async (_t: string, u: string) => u === 'ORG'),
  isPairingsArbiter: jest.fn(async () => false),
}));
// eslint-disable-next-line import/first
import { prizesRefusal, storedPrizes, suggestPrizes, type PrizeCandidate } from '../utils/categoryPrizes';
// eslint-disable-next-line import/first
import { getPrizes, setPrizes, confirmPrizes } from '../controllers/categoryPrizes.controller';
// eslint-disable-next-line import/first
import { settingsRefusal, storedSettings } from '../utils/tournamentSettings';

const ON = new Date('2026-12-05T00:00:00Z');
const cand = (team_id: string, rank: number, extra: Partial<PrizeCandidate> = {}): PrizeCandidate =>
  ({ team_id, name: team_id, rank, withdrawn: false, rating: null, players: [{ name: team_id, gender: 'male', dob: '1990-01-01' }], ...extra });

describe('BG-11 · the list', () => {
  const ok = { categories: [{ key: 'open', name: 'Open', prizes: [{ place: 1, label: '₹5,000 + trophy' }, { place: 2, label: '₹3,000' }] }] };
  test('a category: a name, who may win it, its prizes by place; any number of categories and prizes', () => {
    expect(prizesRefusal(ok)).toBeNull();
    const many = { categories: Array.from({ length: 60 }, (_, i) => ({ key: `c${i}`, name: `Cat ${i}`, prizes: Array.from({ length: 40 }, (_, p) => ({ place: p + 1, label: `P${p + 1}` })) })) };
    expect(prizesRefusal(many)).toBeNull(); // no caps
    expect(prizesRefusal({ categories: [{ key: 'w', name: 'Best woman', who: { gender: 'women', underAge: 13, maxRating: 1600, minRating: 1000 }, prizes: [{ place: 1, label: 'Medal', worth: 500 }] }] })).toBeNull();
    expect(prizesRefusal({ categories: [{ key: 'u', name: 'Unrated', who: { unrated: true }, prizes: [{ place: 1, label: 'Book' }] }] })).toBeNull();
    expect(prizesRefusal({ categories: [{ key: 'l', name: 'Best local', who: { entries: ['P1', 'P2'] }, prizes: [{ place: 1, label: 'Cup' }] }] })).toBeNull();
  });
  test('refused: no name, a repeated key or place, a place below 1, an empty label, a bad limit, worth not a whole number', () => {
    expect(prizesRefusal({ categories: [{ key: 'a', name: '', prizes: [{ place: 1, label: 'x' }] }] })?.code).toBe('BAD_PRIZES');
    expect(prizesRefusal({ categories: [{ key: 'a', name: 'A', prizes: [] }, { key: 'a', name: 'B', prizes: [] }] })?.error).toBe('Two categories have the same key.');
    expect(prizesRefusal({ categories: [{ key: 'a', name: 'A', prizes: [{ place: 1, label: 'x' }, { place: 1, label: 'y' }] }] })?.error).toBe('A: place 1 is listed twice.');
    expect(prizesRefusal({ categories: [{ key: 'a', name: 'A', prizes: [{ place: 0, label: 'x' }] }] })?.code).toBe('BAD_PRIZES');
    expect(prizesRefusal({ categories: [{ key: 'a', name: 'A', prizes: [{ place: 1, label: ' ' }] }] })?.code).toBe('BAD_PRIZES');
    expect(prizesRefusal({ categories: [{ key: 'a', name: 'A', who: { gender: 'kids' }, prizes: [] }] })?.code).toBe('BAD_PRIZES');
    expect(prizesRefusal({ categories: [{ key: 'a', name: 'A', who: { minRating: 1800, maxRating: 1600 }, prizes: [] }] })?.code).toBe('BAD_PRIZES');
    expect(prizesRefusal({ categories: [{ key: 'a', name: 'A', prizes: [{ place: 1, label: 'x', worth: 10.5 }] }] })?.code).toBe('BAD_PRIZES');
    expect(prizesRefusal({ categories: 'x' })?.code).toBe('BAD_PRIZES');
  });
  test('stored clean (trimmed, places in order); one prize each unless switched off; a server-owned settings key', () => {
    expect(storedPrizes({ categories: [{ key: ' open ', name: ' Open ', prizes: [{ place: 2, label: ' B ' }, { place: 1, label: 'A' }] }] }, null))
      .toEqual({ categories: [{ key: 'open', name: 'Open', who: {}, prizes: [{ place: 1, label: 'A' }, { place: 2, label: 'B' }] }], onePrizeEach: true });
    expect(storedPrizes({ categories: [], one_prize_each: false }, null).onePrizeEach).toBe(false);
    expect(settingsRefusal('chess', 'swiss', { prizes: { categories: [] } })).toBeNull();
    expect(storedSettings({ prizes: { categories: [] } }, { v: 1, prizes: { categories: [{ key: 'k' }] } } as never).prizes).toEqual({ categories: [{ key: 'k' }] });
  });
});

describe('BG-11 · the suggestion', () => {
  const open = { key: 'open', name: 'Open', who: {}, prizes: [{ place: 1, label: '₹5,000' }, { place: 2, label: '₹3,000' }, { place: 3, label: '₹2,000' }] };
  const women = { key: 'w', name: 'Best woman', who: { gender: 'women' as const }, prizes: [{ place: 1, label: '₹1,500' }, { place: 2, label: '₹1,000' }] };
  const field = [
    cand('A', 1), cand('B', 2, { players: [{ name: 'B', gender: 'female', dob: '1999-01-01' }] }), cand('C', 3), cand('D', 4, { players: [{ name: 'D', gender: 'female', dob: '2000-01-01' }] }),
    cand('E', 5, { players: [{ name: 'E', gender: 'female', dob: '2015-01-01' }], rating: null }), cand('F', 6, { withdrawn: true, players: [{ name: 'F', gender: 'female', dob: '1990-01-01' }] }),
  ];
  const pick = (s: ReturnType<typeof suggestPrizes>) => s.map((x) => `${x.category}${x.place}:${x.team_id ?? '-'}`);
  test('one prize each, in the order listed: B (2nd overall) takes Open 2nd; the women’s go to D and E', () => {
    expect(pick(suggestPrizes([open, women], true, field, [], ON))).toEqual(['open1:A', 'open2:B', 'open3:C', 'w1:D', 'w2:E']);
  });
  test('the bigger prize first by worth: Best woman 1st (₹6,000) is bigger than Open 2nd (₹3,000), so B takes it', () => {
    const o = { ...open, prizes: open.prizes.map((p, i) => ({ ...p, worth: [5000, 3000, 2000][i] })) };
    const w = { ...women, prizes: [{ place: 1, label: '₹6,000', worth: 6000 }, { place: 2, label: '₹1,000', worth: 1000 }] };
    expect(pick(suggestPrizes([o, w], true, field, [], ON))).toEqual(['open1:A', 'open2:C', 'open3:D', 'w1:B', 'w2:E']);
  });
  test('without one prize each, a player may take one in every category', () => {
    expect(pick(suggestPrizes([open, women], false, field, [], ON))).toEqual(['open1:A', 'open2:B', 'open3:C', 'w1:B', 'w2:D']);
  });
  test('no one left who fits: the prize stays open (null); withdrawn F never gets one', () => {
    const w3 = { ...women, prizes: [...women.prizes, { place: 3, label: 'x' }, { place: 4, label: 'y' }] };
    const s = suggestPrizes([w3], true, field, [], ON);
    expect(pick(s)).toEqual(['w1:B', 'w2:D', 'w3:E', 'w4:-']);
  });
  test('age (on the start date), rating band (the entry’s rating), unrated, a hand-picked list', () => {
    const u13 = { key: 'u13', name: 'Under-13', who: { underAge: 13 }, prizes: [{ place: 1, label: 'x' }] };
    const band = { key: 'b', name: 'Below 1600', who: { maxRating: 1599 }, prizes: [{ place: 1, label: 'x' }, { place: 2, label: 'y' }] };
    const unr = { key: 'u', name: 'Unrated', who: { unrated: true }, prizes: [{ place: 1, label: 'x' }] };
    const local = { key: 'l', name: 'Best local', who: { entries: ['D', 'C'] }, prizes: [{ place: 1, label: 'x' }] };
    const f2 = [cand('A', 1, { rating: 1900 }), cand('B', 2, { rating: 1500 }), cand('C', 3, { rating: 1600 }), cand('D', 4), cand('E', 5, { players: [{ name: 'E', gender: 'female', dob: '2015-01-01' }] })];
    expect(pick(suggestPrizes([u13, band, unr, local], true, f2, [], ON))).toEqual(['u131:E', 'b1:B', 'b2:-', 'u1:D', 'l1:C']);
  });
  test('a team entry fits only when every player does; a player with no birth date doesn’t fit an age prize', () => {
    const w = { key: 'w', name: 'Women’s team', who: { gender: 'women' as const }, prizes: [{ place: 1, label: 'x' }] };
    const teams = [cand('T1', 1, { players: [{ name: 'a', gender: 'female' }, { name: 'b', gender: 'male' }] }), cand('T2', 2, { players: [{ name: 'c', gender: 'female' }, { name: 'd', gender: 'female' }] })];
    expect(pick(suggestPrizes([w], true, teams, [], ON))).toEqual(['w1:T2']);
    const u13 = { key: 'u', name: 'U13', who: { underAge: 13 }, prizes: [{ place: 1, label: 'x' }] };
    expect(pick(suggestPrizes([u13], true, [cand('X', 1, { players: [{ name: 'X', gender: 'male', dob: null }] })], [], ON))).toEqual(['u1:-']);
  });
  test('level on every tie-break: named beside the suggestion for the organiser to settle', () => {
    const s = suggestPrizes([open], true, field, [['B', 'C']], ON);
    expect(s[1]).toMatchObject({ team_id: 'B', rank: 2, level_with: ['C'] });
    expect(s[2]).toMatchObject({ team_id: 'C', rank: 3, level_with: ['B'] });
    expect(s[0]!.level_with).toEqual([]);
  });
});

describe('BG-11 · the endpoints', () => {
  const T = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000b11';
  const res = () => { const r: any = { statusCode: 200, body: null }; r.status = (c: number) => { r.statusCode = c; return r; }; r.json = (b: unknown) => { r.body = b; return r; }; return r; };
  const game = (id: string, round: number, a: string, b: string, w: string | null) => ({ id, tournament_id: T, round, team_a_id: a, team_b_id: b, winner_team_id: w, status: 'completed', score_summary: {}, voided_at: null, bracket: null, group_label: null });
  const seed = (prizes: unknown = undefined) => fakeDb({
    tournaments: [{ id: T, sport_id: 'S-CHESS', format: 'swiss', start_date: '2026-12-05', created_by: 'ORG', tiebreaker_rules: [], settings: { v: 1, swiss: { rounds: 2, paired: 2 }, ...(prizes ? { prizes } : {}) } }],
    tournament_entries: ['P1', 'P2', 'P3', 'P4'].map((p, i) => ({ id: `e${i}`, tournament_id: T, team_id: p, status: 'approved', entered_at: String(i) })),
    teams: [{ id: 'P1', name: 'Asha' }, { id: 'P2', name: 'Bina' }, { id: 'P3', name: 'Chet' }, { id: 'P4', name: 'Diya' }],
    team_members: ['P1', 'P2', 'P3', 'P4'].map((p, i) => ({ id: `m${i}`, team_id: p, user_id: `U${i + 1}` })),
    users: [{ id: 'U1', name: 'Asha', gender: 'female', dob: '1995-01-01' }, { id: 'U2', name: 'Bina', gender: 'female', dob: '1996-01-01' }, { id: 'U3', name: 'Chet', gender: 'male', dob: '1990-01-01' }, { id: 'U4', name: 'Diya', gender: 'female', dob: '1991-01-01' }],
    // P1 2, P3 1, P2 1, P4 0
    matches: [game('g1', 1, 'P1', 'P2', 'P1'), game('g2', 1, 'P3', 'P4', 'P3'), game('g3', 2, 'P1', 'P3', 'P1'), game('g4', 2, 'P2', 'P4', 'P2')],
  });
  const list = { categories: [{ key: 'open', name: 'Open', prizes: [{ place: 1, label: 'Trophy' }, { place: 2, label: 'Medal' }] }, { key: 'w', name: 'Best woman', who: { gender: 'women' }, prizes: [{ place: 1, label: 'Medal' }] }] };
  test('the organiser lists them; anyone sees the list and the suggestion (by the final table: Asha, then Bina and Chet level on everything — Bina by entry order, named level)', async () => {
    db = seed();
    let r = res();
    await setPrizes({ userId: 'U1', params: { id: T }, body: list } as never, r);
    expect(r.statusCode).toBe(403);
    r = res();
    await setPrizes({ userId: 'ORG', params: { id: T }, body: list } as never, r);
    expect(r.statusCode).toBe(200);
    expect(db.t('tournaments')[0]!.settings.swiss).toEqual({ rounds: 2, paired: 2 }); // other keys kept
    r = res();
    await getPrizes({ userId: 'U3', params: { id: T } } as never, r);
    expect(r.body.categories.map((c: { key: string }) => c.key)).toEqual(['open', 'w']);
    expect(r.body.can_edit).toBe(false);
    expect(r.body.final).toBe(true);
    expect(r.body.suggested.map((s: { category: string; place: number; name: string | null }) => `${s.category}${s.place}:${s.name}`)).toEqual(['open1:Asha', 'open2:Bina', 'w1:Diya']);
    expect(r.body.suggested[1].level_with).toEqual(['Chet']);
    expect(r.body.confirmed).toBeNull();
  });
  test('the organiser confirms (changing one): stored with who and when; a player twice is refused with one prize each', async () => {
    db = seed(list);
    let r = res();
    await confirmPrizes({ userId: 'ORG', params: { id: T }, body: { winners: [{ category: 'open', place: 1, team_id: 'P1' }, { category: 'open', place: 2, team_id: 'P2' }, { category: 'w', place: 1, team_id: 'P2' }] } } as never, r);
    expect([r.statusCode, r.body.code]).toEqual([409, 'ONE_PRIZE_EACH']);
    r = res();
    await confirmPrizes({ userId: 'ORG', params: { id: T }, body: { winners: [{ category: 'open', place: 1, team_id: 'P1' }, { category: 'open', place: 2, team_id: 'P2' }, { category: 'w', place: 1, team_id: null }] } } as never, r);
    expect(r.statusCode).toBe(200);
    const stored = db.t('tournaments')[0]!.settings.prizes;
    expect(stored.confirmed).toEqual([{ category: 'open', place: 1, team_id: 'P1' }, { category: 'open', place: 2, team_id: 'P2' }, { category: 'w', place: 1, team_id: null }]);
    expect(stored.confirmed_by).toBe('ORG');
    r = res();
    await getPrizes({ userId: 'U3', params: { id: T } } as never, r);
    expect(r.body.confirmed.map((c: { name: string | null }) => c.name)).toEqual(['Asha', 'Bina', null]);
  });
  test('confirm refused: not the organiser, an unknown category / place, a player not in the event', async () => {
    db = seed(list);
    let r = res();
    await confirmPrizes({ userId: 'U1', params: { id: T }, body: { winners: [] } } as never, r);
    expect(r.statusCode).toBe(403);
    r = res();
    await confirmPrizes({ userId: 'ORG', params: { id: T }, body: { winners: [{ category: 'open', place: 9, team_id: 'P1' }] } } as never, r);
    expect([r.statusCode, r.body.code]).toEqual([400, 'BAD_PRIZES']);
    r = res();
    await confirmPrizes({ userId: 'ORG', params: { id: T }, body: { winners: [{ category: 'open', place: 1, team_id: 'NOPE' }] } } as never, r);
    expect([r.statusCode, r.body.code]).toEqual([400, 'BAD_PRIZES']);
  });
});
