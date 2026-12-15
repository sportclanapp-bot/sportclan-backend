/**
 * Team-group audit round 2 (AR2-X1, 16 Dec 2026) · TG-B02 "the slot length follows the match": with the match length
 * left EMPTY the scheduler works it out from the rules (slotMinutes → tournamentMatchMinutes → buildTournamentScheduleConfig).
 * Every number below is worked out here from the rules, never read back from slotMinutes:
 *   hockey (FIH, 4 × 15):  play 60 + the breaks 2 + 10 + 2 (quarter, half time, quarter) + 10 change-over = 84 → 85 (up to 5 min);
 *   basketball (FIBA 4 × 10): the clock stops, so 40 × 1.5 = 60 of real time + the breaks 2 + 15 + 2 + 10 = 89 → 90;
 *   volleyball best of 5 to 25: the sport's standard slot, 75 (the format the standard is measured on);
 *   volleyball best of 3 to 25: 75 × (expected sets 2 + 0.4 × 1) / (3 + 0.4 × 2) = 75 × 2.4 / 3.8 = 47.4 → 50.
 * The auditor's mutants AR2-B7 (slotMinutes counts no breaks) and AR2-B8 (basketball's stoppage factor 1) fail here.
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
// eslint-disable-next-line import/first
import { tournamentMatchMinutes, buildTournamentScheduleConfig } from '../controllers/tournaments.controller';
// eslint-disable-next-line import/first
import { slotMinutes } from '../utils/matchRules';

const up5 = (m: number) => Math.ceil(m / 5) * 5;
const HOCKEY = { periods: 4, periodMinutes: 15 };
const BASKETBALL = { periods: 4, periodMinutes: 10 };
const VOLLEYBALL5 = { bestOf: 5, target: 25, finalTarget: 15, winBy2: true };
const VOLLEYBALL3 = { bestOf: 3, target: 25, finalTarget: 15, winBy2: true };
const want = {
  hockey: up5(4 * 15 + (2 + 10 + 2) + 10),
  basketball: up5(4 * 10 * 1.5 + (2 + 15 + 2) + 10),
  volleyball5: 75,
  volleyball3: up5((75 * (2 + 0.4 * 1)) / (3 + 0.4 * 2)),
};

test('the rules worked out by hand: hockey 85, basketball 90, volleyball best of 5 75, best of 3 50', () => {
  expect(want).toEqual({ hockey: 85, basketball: 90, volleyball5: 75, volleyball3: 50 });
});

test('slotMinutes: the slot from the rules for each team sport', () => {
  expect(slotMinutes('hockey', HOCKEY)).toBe(want.hockey);
  expect(slotMinutes('basketball', BASKETBALL)).toBe(want.basketball);
  expect(slotMinutes('volleyball', VOLLEYBALL5)).toBe(want.volleyball5);
  expect(slotMinutes('volleyball', VOLLEYBALL3)).toBe(want.volleyball3);
});

test('tournamentMatchMinutes: the match length left empty → the slot from the rules; the organiser’s own number wins', () => {
  const t = (rules: object, mins: number | null = null) => ({ match_duration_minutes: mins, match_rules: { default: rules } });
  expect(tournamentMatchMinutes(t(HOCKEY), 'hockey')).toBe(want.hockey);
  expect(tournamentMatchMinutes(t(BASKETBALL), 'basketball')).toBe(want.basketball);
  expect(tournamentMatchMinutes(t(VOLLEYBALL5), 'volleyball')).toBe(want.volleyball5);
  expect(tournamentMatchMinutes(t(VOLLEYBALL3), 'volleyball')).toBe(want.volleyball3);
  expect(tournamentMatchMinutes(t(HOCKEY, 60), 'hockey')).toBe(60);
});

test('buildTournamentScheduleConfig: the scheduler’s slot = the rules’ length, + the buffer kept apart', () => {
  const cfg = (sport: string, rules: object) => buildTournamentScheduleConfig({ match_duration_minutes: null, buffer_minutes: 10, daily_start_time: '07:00', daily_end_time: '22:00', end_date: '2026-12-31', ground_count: 2, match_rules: { default: rules }, settings: {} }, '2026-12-25', undefined, sport);
  expect([cfg('hockey', HOCKEY).durationMin, cfg('hockey', HOCKEY).bufferMin]).toEqual([want.hockey, 10]);
  expect(cfg('basketball', BASKETBALL).durationMin).toBe(want.basketball);
  expect(cfg('volleyball', VOLLEYBALL5).durationMin).toBe(want.volleyball5);
  expect(cfg('volleyball', VOLLEYBALL3).durationMin).toBe(want.volleyball3);
});
