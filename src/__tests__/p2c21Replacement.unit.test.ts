/** P2C-21 (Dipak, 1 Dec 2026) · a replacement takes ONLY the withdrawn team's remaining fixtures; the half-way count keeps them. */
jest.mock('../utils/supabase', () => ({ supabase: { from: jest.fn() } }));
import { takeoverFixtures } from '../controllers/tournaments.controller';
import { deletedWithdrawn } from '../utils/tournamentSettings';

const m = (id: string, a: string, b: string, status: string, ss: object = {}, extra: object = {}) => ({ id, team_a_id: a, team_b_id: b, status, score_summary: ss, round: 0, group_label: null as string | null, voided_at: null as string | null, ...extra });

test('only what W never played on the field: scheduled, its withdrawal walkovers, fixtures both sides left', () => {
  const ms = [
    m('played', 'W', 'A', 'completed'),
    m('nr', 'W', 'B', 'abandoned'), // a rain no-result: played on the field
    m('wo-noshow', 'W', 'C', 'abandoned', { walkover: true }), // a no-show walkover before the withdrawal
    m('wo-withdrawal', 'W', 'D', 'abandoned', { walkover: true, withdrawal: true }),
    m('both', 'W', 'E', 'abandoned', { withdrawnBoth: true }),
    m('sched', 'F', 'W', 'scheduled'),
    m('void', 'W', 'G', 'scheduled', {}, { voided_at: '2026-12-01' }),
    m('other', 'A', 'B', 'scheduled'),
  ];
  expect(takeoverFixtures(ms, 'W', 'league').map((x) => x.id)).toEqual(['wo-withdrawal', 'both', 'sched']);
});

test('groups → knockout: group fixtures only', () => {
  const ms = [m('g', 'W', 'A', 'scheduled', {}, { group_label: 'A' }), m('ko', 'W', 'B', 'scheduled', {}, { round: 1 })];
  expect(takeoverFixtures(ms, 'W', 'groups_knockout').map((x) => x.id)).toEqual(['g']);
  expect(takeoverFixtures(ms, 'W', 'league').map((x) => x.id)).toEqual(['g', 'ko']);
});

test('half-way: the fixtures a replacement took still count in W’s total', () => {
  const played = [m('1', 'W', 'A', 'completed')]; // W played 1; R took its other 2
  const reps = [{ out: 'W', in: 'R', at: '', fixtures: 2 }];
  expect([...deletedWithdrawn({ withdrawnResults: 'halfway', replacements: reps }, played, ['W'])]).toEqual(['W']); // 1 of 3
  const two = [m('1', 'W', 'A', 'completed'), m('2', 'W', 'B', 'completed')];
  expect(deletedWithdrawn({ withdrawnResults: 'halfway', replacements: [{ out: 'W', in: 'R', at: '', fixtures: 1 }] }, two, ['W']).size).toBe(0); // 2 of 3
  // another team's replacement doesn't count for W
  expect(deletedWithdrawn({ withdrawnResults: 'halfway', replacements: [{ out: 'V', in: 'R', at: '', fixtures: 9 }] }, two, ['W']).size).toBe(0);
});
