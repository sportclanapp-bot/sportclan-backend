/**
 * E64 decisions D-30 · stored text. A match between REGISTERED teams stores no names on its row (they're
 * attached when read), so two lines that are kept read "Team A vs Team B": the coin history's win-coins
 * line when a void takes the coins back (or a restore pays them again), and the match chat's name. New rows
 * name the teams; rows already stored are not rewritten.
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ notifyUser: jest.fn(), notifyUsers: jest.fn(), matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []) }));
jest.mock('../utils/chatPush', () => ({ pushChatMessage: jest.fn() }));
const ledger: Array<{ userId: string; key: string; coins: number; text: string }> = [];
jest.mock('../utils/coins', () => ({ ...jest.requireActual('../utils/coins'), awardCoins: jest.fn(async (userId: string, key: string, coins: number, text: string) => { ledger.push({ userId, key, coins, text }); return { ok: true }; }) }));
// eslint-disable-next-line import/first
import { reconcileWinCoins } from '../utils/winCoins';
// eslint-disable-next-line import/first
import { getMatchChat } from '../controllers/matches.controller';

const M = 'cccccccc-cccc-4ccc-8ccc-000000000001';
const ME = 'bbbbbbbb-bbbb-4bbb-8bbb-000000000001'; const P2 = 'bbbbbbbb-bbbb-4bbb-8bbb-000000000002';
const TA = 'dddddddd-dddd-4ddd-8ddd-000000000001'; const TB = 'dddddddd-dddd-4ddd-8ddd-000000000002';
const NAMES = 'Shivajinagar Strikers vs Deccan Daredevils';
const match = (extra: object = {}) => ({ id: M, created_by: ME, umpire_id: null, scorer_id: null, chat_id: null, status: 'completed', is_ranked: true, voided_at: new Date().toISOString(), winner_team_id: TA, team_a_id: TA, team_b_id: TB, team_a_name: null, team_b_name: null, score_summary: {}, ...extra });
function seed(m: object = {}, extra: Record<string, any[]> = {}) {
  db = fakeDb({
    matches: [match(m)],
    teams: [{ id: TA, name: 'Shivajinagar Strikers' }, { id: TB, name: 'Deccan Daredevils' }],
    match_participants: [{ id: 'p1', match_id: M, user_id: ME, team_side: 'A' }, { id: 'p2', match_id: M, user_id: P2, team_side: 'B' }],
    coin_events: [{ user_id: ME, event_type: `win_match_${M}`, coins: 5 }],
    users: [{ id: ME, coin_balance: 50, name: 'Rohan' }, { id: P2, coin_balance: 50, name: 'Amit' }],
    chats: [], chat_participants: [],
    ...extra,
  });
}
const res = () => { const r: any = { statusCode: 200 }; r.status = (c: number) => { r.statusCode = c; return r; }; r.json = (b: unknown) => { r.body = b; return r; }; return r; };
beforeEach(() => { ledger.length = 0; });

describe('the coin history line', () => {
  test('a void takes the win coins back: "Win coins taken back · <A> vs <B>"', async () => {
    seed();
    await reconcileWinCoins(M);
    expect(ledger).toEqual([expect.objectContaining({ userId: ME, coins: -5, text: `Win coins taken back · ${NAMES}` })]);
  });
  test('a restore pays them again: "Win coins back · <A> vs <B> (match restored)"', async () => {
    seed({ voided_at: null }, { coin_events: [{ user_id: ME, event_type: `win_match_${M}`, coins: 5 }, { user_id: ME, event_type: `win_match_${M}_adj_1`, coins: -5 }] });
    await reconcileWinCoins(M);
    expect(ledger).toEqual([expect.objectContaining({ userId: ME, coins: 5, text: `Win coins back · ${NAMES} (match restored)` })]);
  });
  test('typed names are used as typed', async () => {
    seed({ team_a_id: null, team_b_id: null, team_a_name: 'Camp XI', team_b_name: 'Hill Boys', winner_team_id: null, score_summary: { winner_side: 'A' } });
    await reconcileWinCoins(M);
    expect(ledger[0]?.text).toBe('Win coins taken back · Camp XI vs Hill Boys');
  });
});

describe('the match chat', () => {
  test('a new chat is named after the teams, not "Team A vs Team B Chat"', async () => {
    seed({ status: 'scheduled', voided_at: null });
    const r = res();
    await getMatchChat({ userId: ME, params: { id: M } } as never, r);
    expect(r.statusCode).toBe(200);
    expect(r.body.name).toBe(`${NAMES} Chat`);
    expect(db.t('chats')[0]!.name).toBe(`${NAMES} Chat`);
  });
  test('a chat made before keeps the name it was given (not rewritten)', async () => {
    seed({ status: 'scheduled', voided_at: null, chat_id: 'chat-1' }, { chats: [{ id: 'chat-1', name: 'Team A vs Team B Chat', is_group: true, deleted_at: null }] });
    const r = res();
    await getMatchChat({ userId: ME, params: { id: M } } as never, r);
    expect(r.statusCode).toBe(200);
    expect(db.t('chats')[0]!.name).toBe('Team A vs Team B Chat');
    expect(db.log.filter((l) => l.table === 'chats' && l.op === 'update')).toEqual([]);
  });
});
