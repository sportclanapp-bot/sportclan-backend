/** Voided-live (b) · VL-P09: no kudos on a voided match, even one that had finished. */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/coins', () => ({ awardCoins: jest.fn(async () => undefined) }));
jest.mock('../utils/notify', () => ({ notifyUser: jest.fn(async () => undefined) }));
jest.mock('../utils/blocks', () => ({ ...jest.requireActual('../utils/blocks'), isBlockedBetween: jest.fn(async () => false) }));
// eslint-disable-next-line import/first
import { sendKudos } from '../controllers/kudos.controller';

const A = 'u-a'; const B = 'u-b';
const call = async (matchId: string) => {
  const r: any = { statusCode: 200, body: null };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await sendKudos({ userId: A, body: { toUserId: B, matchId } } as any, r);
  return r;
};
beforeEach(() => {
  const m = (id: string, voided_at: string | null) => ({ id, status: 'completed', voided_at, created_by: A, tournament_id: null, team_a_id: null, team_b_id: null, is_ranked: true });
  db = fakeDb({
    matches: [m('ok', null), m('vd', '2026-12-08T06:00:00Z')],
    match_participants: ['ok', 'vd'].flatMap((mid) => [{ match_id: mid, user_id: A, team_side: 'A' }, { match_id: mid, user_id: B, team_side: 'B' }]),
    match_availability: ['ok', 'vd'].flatMap((mid) => [A, B].map((u) => ({ match_id: mid, user_id: u, status: 'available' }))),
    kudos: [], users: [{ id: A, name: 'A' }, { id: B, name: 'B' }],
  });
});
test('VL-P09: kudos on a voided (completed) match are refused', async () => {
  expect((await call('vd')).body?.code).toBe('MATCH_NOT_FINISHED');
  expect(db.t('kudos')).toHaveLength(0);
});
test('control: the same match not voided takes kudos', async () => {
  expect((await call('ok')).statusCode).toBe(200);
});
