/** P2C-13 (Dipak, 1 Dec 2026) · IPL play-offs after a league: settings, names, placings, the runner-up honour. */
jest.mock('../utils/supabase', () => ({ supabase: { from: jest.fn() } }));
import { settingsRefusal, storedSettings, changedDrawKey, playoffsOn, playoffsDrawn, playoffName } from '../utils/tournamentSettings';
import { playoffPlacings } from '../controllers/awards.controller';
import { runnerUpsFrom } from '../utils/honours';
import { tableQualifyingPlaces } from '../utils/qeMarks';

test('settings: IPL only, league / round robin only; drawn is the server’s; locked after the draw', () => {
  expect(settingsRefusal('cricket', 'league', { playoffs: { kind: 'ipl' } })).toBeNull();
  expect(settingsRefusal('cricket', 'round_robin', { playoffs: { kind: 'ipl' } })).toBeNull();
  expect(settingsRefusal('cricket', 'knockout', { playoffs: { kind: 'ipl' } })).not.toBeNull();
  expect(settingsRefusal('cricket', 'league', { playoffs: { kind: 'super8' } })).not.toBeNull();
  expect((storedSettings({ playoffs: { kind: 'ipl', drawn: true } } as any, { v: 1 } as any) as any).playoffs).toEqual({ kind: 'ipl' });
  expect((storedSettings({ playoffs: { kind: 'ipl' } } as any, { v: 1, playoffs: { kind: 'ipl', drawn: true } } as any) as any).playoffs).toEqual({ kind: 'ipl', drawn: true });
  expect((storedSettings({ playoffs: null } as any, { v: 1, playoffs: { kind: 'ipl' } } as any) as any).playoffs).toBeUndefined();
  expect(changedDrawKey({ v: 1, playoffs: { kind: 'ipl', drawn: true } } as any, { playoffs: { kind: 'ipl' } })).toBeNull();
  expect(changedDrawKey({ v: 1, playoffs: { kind: 'ipl' } } as any, { playoffs: null })).toBe('playoffs');
});

test('on / drawn / names / places', () => {
  expect(playoffsOn({ format: 'league', settings: { playoffs: { kind: 'ipl' } } })).toBe(true);
  expect(playoffsOn({ format: 'knockout', settings: { playoffs: { kind: 'ipl' } } })).toBe(false);
  expect(playoffsDrawn({ format: 'league', settings: { playoffs: { kind: 'ipl' } } })).toBe(false);
  expect(playoffsDrawn({ format: 'round_robin', settings: { playoffs: { kind: 'ipl', drawn: true } } })).toBe(true);
  expect([playoffName(1, 0), playoffName(1, 1), playoffName(2, 0), playoffName(3, 0)]).toEqual(['Qualifier 1', 'Eliminator', 'Qualifier 2', 'Final']);
  expect(tableQualifyingPlaces({ format: 'league', settings: { playoffs: { kind: 'ipl' } } })).toBe(4);
  expect(tableQualifyingPlaces({ format: 'league', settings: {} })).toBe(0);
});

const m = (round: number, no: number, a: string, b: string, w: string | null) => ({ id: `${round}${no}`, team_a_id: a, team_b_id: b, team_a_name: a, team_b_name: b, winner_team_id: w, status: w ? 'completed' : 'scheduled', round, match_no: no, group_label: null, voided_at: null, bracket: 'ko' });
test('placings: the Final, then Q2’s loser, then the Eliminator’s', () => {
  // league matchdays share round numbers with the play-offs (matchday 3, match 0 sits before the Final here)
  const lg = (round: number, no: number) => ({ ...m(round, no, 'L1', 'L2', 'L1'), bracket: null });
  const ms = [lg(1, 0), lg(1, 1), lg(2, 0), lg(3, 0), m(1, 0, 'P1', 'P2', 'P2'), m(1, 1, 'P3', 'P4', 'P3'), m(2, 0, 'P1', 'P3', 'P1'), m(3, 0, 'P2', 'P1', 'P1')];
  expect(playoffPlacings(ms as never).map((p) => [p.place, p.team_id])).toEqual([[1, 'P1'], [2, 'P2'], [3, 'P3'], [4, 'P4']]);
  expect(playoffPlacings([m(3, 0, 'P2', 'P1', null)] as never)).toEqual([]);
});

test('honours: a league’s play-off Final gives a runner-up; a league match never does', () => {
  const t = { id: 't', name: 'L', format: 'league', settings: { playoffs: { kind: 'ipl', drawn: true } }, champion_team_id: 'P1', end_date: null, start_date: null, updated_at: null };
  expect(runnerUpsFrom([{ tournament_id: 't', winner_team_id: 'P1', loser: 'P2', bracket: 'ko', third_place: false }], [t as never]).map((h) => h.team_id)).toEqual(['P2']);
  expect(runnerUpsFrom([{ tournament_id: 't', winner_team_id: 'P1', loser: 'P5', bracket: null, third_place: false }], [t as never])).toEqual([]);
  expect(runnerUpsFrom([{ tournament_id: 't', winner_team_id: 'P1', loser: 'P2', bracket: 'ko', third_place: false }], [{ ...t, settings: {} } as never])).toEqual([]);
});
