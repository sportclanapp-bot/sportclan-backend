/** R1 run F-R1-1: a tournament plays on chosen days of the week (a weekend league). */
import { buildSchedule, type FixtureShape } from '../utils/scheduleFixtures';
import { settingsRefusal, storedSettings } from '../utils/tournamentSettings';

// 6 teams, a round robin of 15 fixtures over 5 rounds (team ids only matter for clashes)
const fx: FixtureShape[] = [];
for (let r = 1; r <= 5; r++) for (let n = 1; n <= 3; n++) fx.push({ round: r, match_no: n, team_a_id: `a${r}${n}`, team_b_id: `b${r}${n}` });
const cfg = { startDateYmd: '2026-12-07' /* a Monday */, endDateYmd: '2026-12-31', dailyStartMin: 9 * 60, dailyEndMin: 13 * 60, durationMin: 60, bufferMin: 0, groundCount: 1, groundNames: null, bounded: true };
const IST = 330 * 60_000;
const weekday = (iso: string) => new Date(Date.parse(iso) + IST).getUTCDay();

test('weekends only: every match on a Saturday or Sunday, 4 a day, the first on Sat 12 Dec', () => {
  const r = buildSchedule(fx, { ...cfg, playDays: [0, 6] });
  expect(r.ok).toBe(true);
  const at = [...(r as { assignments: Map<string, { scheduled_at: string }> }).assignments.values()].map((a) => a.scheduled_at).sort();
  expect(at.every((x) => [0, 6].includes(weekday(x)))).toBe(true);
  expect(new Date(Date.parse(at[0]!) + IST).toISOString().slice(0, 10)).toBe('2026-12-12');
  expect(new Set(at.map((x) => new Date(Date.parse(x) + IST).toISOString().slice(0, 10))).size).toBe(4); // 15 matches, 4 a day
});

test('every day (absent, or all 7) is as before: Monday first', () => {
  for (const playDays of [undefined, [0, 1, 2, 3, 4, 5, 6]]) {
    const r = buildSchedule(fx, { ...cfg, ...(playDays ? { playDays } : {}) }) as { ok: true; assignments: Map<string, { scheduled_at: string }> };
    const first = [...r.assignments.values()].map((a) => a.scheduled_at).sort()[0]!;
    expect(weekday(first)).toBe(1);
  }
});

test('too few play days in the dates: refused for capacity, as a short window is', () => {
  const r = buildSchedule(fx, { ...cfg, endDateYmd: '2026-12-13', playDays: [6] }); // one Saturday: 4 slots for 15
  expect(r.ok).toBe(false);
});

test('the unbounded fallback still fits everything on the play days', () => {
  const r = buildSchedule(fx, { ...cfg, bounded: false, endDateYmd: null, playDays: [3] }) as { ok: true; assignments: Map<string, { scheduled_at: string }> };
  expect(r.ok).toBe(true);
  expect([...r.assignments.values()].every((a) => weekday(a.scheduled_at) === 3)).toBe(true);
});

test('the setting: 1–7 distinct days 0–6; every day isn’t stored; stored sorted', () => {
  for (const bad of [[], [7], [1, 1], ['1'], 'sat', Array.from({ length: 8 }, (_, i) => i % 7)]) expect(settingsRefusal('cricket', 'round_robin', { playDays: bad })).not.toBeNull();
  expect(settingsRefusal('cricket', 'round_robin', { playDays: [6, 0] })).toBeNull();
  expect(storedSettings({ playDays: [6, 0] }).playDays).toEqual([0, 6]);
  expect(storedSettings({ playDays: [0, 1, 2, 3, 4, 5, 6] }).playDays).toBeUndefined();
  expect(storedSettings({ playDays: null }, { playDays: [0, 6] } as never).playDays).toBeUndefined();
});
