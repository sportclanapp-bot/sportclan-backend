/** R1 run F-R1-7 (COVERAGE_MATRIX RL-088): a moved match's team already playing at that time is named. */
import { teamClashes } from '../utils/groundClash';

const at = (hm: string) => `2026-12-06T${hm}:00+05:30`;
const m = (id: string, hm: string, a: string, b: string, extra: Record<string, unknown> = {}) => ({ id, scheduled_at: at(hm), ground_label: 'Ground 1', team_a_id: a, team_b_id: b, team_a_name: a.toUpperCase(), team_b_name: b.toUpperCase(), status: 'scheduled', ...extra });

test('a team in two matches inside the match length is named, with the other match and its time', () => {
  const moved = m('x', '09:00', 'k', 'b');
  const out = teamClashes(moved, [m('y', '09:30', 'k', 'c'), m('z', '10:05', 'k', 'd'), m('w', '09:00', 'e', 'f')], 65);
  expect(out).toEqual([{ id: 'x', with_id: 'y', message: 'K would also be playing K v C at 9:30 am' }]);
});

test('both teams of the moved match in the other one: one warning naming both', () => {
  expect(teamClashes(m('x', '09:00', 'k', 'b'), [m('y', '09:00', 'b', 'k')], 65).map((c) => c.message)).toEqual(['K and B would also be playing B v K at 9:00 am']);
});

test('played, voided or not-needed matches, and the match itself, never clash', () => {
  const moved = m('x', '09:00', 'k', 'b');
  const others = [m('x', '09:00', 'k', 'b'), m('p', '09:10', 'k', 'c', { status: 'completed' }), m('v', '09:10', 'k', 'c', { voided_at: '2026-12-01' }), m('n', '09:10', 'k', 'c', { not_needed: true }), m('a', '09:10', 'k', 'c', { status: 'abandoned' })];
  expect(teamClashes(moved, others, 65)).toEqual([]);
  expect(teamClashes({ ...moved, status: 'completed' }, [m('y', '09:30', 'k', 'c')], 65)).toEqual([]);
});

test('the boundary: exactly the match length apart is not a clash', () => {
  expect(teamClashes(m('x', '09:00', 'k', 'b'), [m('y', '10:05', 'k', 'c')], 65)).toEqual([]);
  expect(teamClashes(m('x', '09:00', 'k', 'b'), [m('y', '10:04', 'k', 'c')], 65)).toHaveLength(1);
});
