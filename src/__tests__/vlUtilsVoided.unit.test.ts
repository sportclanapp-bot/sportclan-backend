/**
 * Voided-live (b) · VL-012 / 013 / 014 / 015: a voided match counts nowhere — not in a team's record,
 * not as a lost final (runner-up honour, knockout or a league's play-off Final), and gets no line-up filled.
 */
import { fakeDb } from './helpers/fakeSupabase';

const V = '2026-12-08T06:00:00Z';
let db: ReturnType<typeof fakeDb>;
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
import { computeTeamRecord } from '../utils/teamRecord';
import { honoursOfTeams } from '../utils/honours';
import { fillEntryLineups } from '../utils/entryLineups';

const M = (o: Record<string, unknown>) => ({ tournament_id: null, next_match_id: null, group_label: null, bracket: null, third_place: false, voided_at: null, status: 'completed', ...o });

test('VL-012: a voided completed match is not in the team record', async () => {
  db = fakeDb({ matches: [
    M({ id: 'm1', team_a_id: 'x', team_b_id: 'y', winner_team_id: 'x' }),
    M({ id: 'm2', team_a_id: 'x', team_b_id: 'z', winner_team_id: 'z', voided_at: V }),
  ] });
  const r = await computeTeamRecord('x');
  expect([r.played, r.wins, r.losses]).toEqual([1, 1, 0]);
});

const TT = (o: Record<string, unknown>) => ({ id: 't1', name: 'Cup', event_label: null, format: 'knockout', settings: {}, champion_team_id: 'a', end_date: '2026-12-01', start_date: null, updated_at: null, status: 'completed', ...o });
const finalOf = (t: ReturnType<typeof TT>, o: Record<string, unknown> = {}) => M({ id: `f-${t.id}`, tournament_id: t.id, team_a_id: 'a', team_b_id: 'b', winner_team_id: 'a', t, ...o });

test('VL-013: a voided knockout final makes nobody runner-up', async () => {
  const t = TT({});
  db = fakeDb({ tournaments: [t], teams: [{ id: 'b', name: 'B' }], matches: [finalOf(t, { voided_at: V })] });
  expect((await honoursOfTeams(['b'])).filter((h) => h.place === 'runner_up')).toEqual([]);
  db.tables.matches[0]!.voided_at = null; // control: the same final, not voided
  expect((await honoursOfTeams(['b'])).map((h) => `${h.place} ${h.team_id}`)).toEqual(['runner_up b']);
});

test('VL-014: a voided league play-off Final makes nobody runner-up', async () => {
  const t = TT({ format: 'league', settings: { playoffs: { drawn: true } } });
  db = fakeDb({ tournaments: [t], teams: [{ id: 'b', name: 'B' }], matches: [finalOf(t, { bracket: 'ko', voided_at: V })] });
  expect((await honoursOfTeams(['b'])).filter((h) => h.place === 'runner_up')).toEqual([]);
  db.tables.matches[0]!.voided_at = null;
  expect((await honoursOfTeams(['b'])).map((h) => `${h.place} ${h.team_id}`)).toEqual(['runner_up b']);
});

test('VL-015: a voided fixture gets no line-up filled from the entries', async () => {
  db = fakeDb({
    tournaments: [{ id: 't1', entry_kind: 'singles' }],
    matches: [
      M({ id: 'ok', tournament_id: 't1', status: 'scheduled', team_a_id: 'a', team_b_id: 'b' }),
      M({ id: 'vd', tournament_id: 't1', status: 'scheduled', team_a_id: 'c', team_b_id: 'd', voided_at: V }),
    ],
    match_participants: [],
    team_members: ['a', 'b', 'c', 'd'].map((t) => ({ id: `tm-${t}`, team_id: t, user_id: `u-${t}`, role: 'captain' })),
  });
  await fillEntryLineups('t1');
  const got = db.tables.match_participants.map((p) => p.match_id);
  expect(got).toContain('ok');
  expect(got).not.toContain('vd');
});
