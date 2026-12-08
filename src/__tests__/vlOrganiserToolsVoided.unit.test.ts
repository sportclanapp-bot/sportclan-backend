/**
 * Voided-live (b) · VL-017 / 021 / 022: a voided match counts in no organiser tool — not in the shuttle
 * count, not moved by a postponement, not in the chess board prizes.
 */
import { fakeDb } from './helpers/fakeSupabase';

const V = '2026-12-08T06:00:00Z';
const T = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001';
const ORG = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000009';
let db = fakeDb();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/tournamentAuth', () => ({ isTournamentOrganiser: jest.fn(async () => true), userIsAdmin: jest.fn(async () => false) }));
jest.mock('../utils/tournamentEvents', () => ({ rootTournamentId: jest.fn(async (id: string) => id), familyIds: jest.fn(async (id: string) => [id]) }));
jest.mock('../utils/settingsKeys', () => ({ writeSettings: jest.fn(async () => undefined) }));
jest.mock('../utils/tournamentChanges', () => ({ logChange: jest.fn(async () => undefined) }));
jest.mock('../utils/notify', () => ({ notifyUsers: jest.fn(async () => undefined), matchAudienceIds: jest.fn(async () => []) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'chess' })) }));
// eslint-disable-next-line import/first
import { getShuttles } from '../controllers/shuttles.controller';
// eslint-disable-next-line import/first
import { postponeTournament } from '../controllers/reschedule.controller';
// eslint-disable-next-line import/first
import { getBoardPrizes } from '../controllers/boardPrizes.controller';

const run = async (fn: any, body: object = {}, query: object = {}) => {
  const r: any = { statusCode: 200, body: null };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId: ORG, params: { id: T }, body, query } as any, r);
  return r;
};

test('VL-017: a voided match’s shuttles are not counted', async () => {
  db = fakeDb({
    tournaments: [{ id: T, is_parent: false, sport: { slug: 'badminton' } }],
    matches: [
      { id: 'm1', tournament_id: T, voided_at: null, shuttles: { total: 3 } },
      { id: 'm2', tournament_id: T, voided_at: V, shuttles: { total: 5 } },
    ],
  });
  const r = await run(getShuttles);
  expect(r.body).toEqual({ total: 3, matches: 1 });
});

test('VL-021: postponing the tournament does not move a voided fixture', async () => {
  const at = '2026-12-20T04:00:00.000Z';
  const fx = (id: string, voided_at: string | null) => ({ id, tournament_id: T, status: 'scheduled', voided_at, scheduled_at: at, ground_label: null, team_a_id: null, team_b_id: null, team_a_name: null, team_b_name: null, called_at: null });
  db = fakeDb({
    tournaments: [{ id: T, status: 'upcoming', start_date: '2026-12-20', end_date: null, registration_deadline: null, settings: {} }],
    matches: [fx('ok', null), fx('vd', V)], tournament_entries: [],
  });
  const r = await run(postponeTournament, { days: 2 });
  expect(r.statusCode).toBe(200);
  const s = (id: string) => db.tables.matches.find((m) => m.id === id)!.scheduled_at;
  expect(s('ok')).toBe('2026-12-22T04:00:00.000Z');
  expect(s('vd')).toBe(at);
});

test('VL-022: a voided team-chess match is not in the board prizes', async () => {
  const rules = { tie: { rubbers: [{ key: 'b1', label: 'Board 1', players: 1 }, { key: 'b2', label: 'Board 2', players: 1 }], win: 'first' } };
  const tie = (id: string, voided_at: string | null, aOnB1: number) => ({ id, tournament_id: T, status: 'completed', voided_at, team_a_name: 'Rooks', team_b_name: 'Knights', rules,
    score_summary: { rubbers: [{ key: 'b1', unitsA: aOnB1, unitsB: 1 - aOnB1 }, { key: 'b2', unitsA: 0, unitsB: 1 }] } });
  db = fakeDb({
    tournaments: [{ id: T, sport_id: 's-chess', match_rules: null }],
    matches: [tie('ok', null, 1), tie('vd', V, 0)],
    match_participants: ['ok', 'vd'].flatMap((mid) => [
      { id: `${mid}1`, match_id: mid, user_id: 'ua', team_side: 'A', role: 'tie:b1' }, { id: `${mid}2`, match_id: mid, user_id: 'ub', team_side: 'B', role: 'tie:b1' },
    ]),
    users: [{ id: 'ua', name: 'Asha' }, { id: 'ub', name: 'Bela' }],
  });
  const r = await run(getBoardPrizes);
  const asha = r.body.boards.find((b: { board: string }) => b.board === 'Board 1').players.find((p: { name: string }) => p.name === 'Asha');
  expect([asha.games, asha.points]).toEqual([1, 1]);
});
