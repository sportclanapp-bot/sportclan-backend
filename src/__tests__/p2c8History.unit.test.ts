/** P2C-8 (Dipak, 1 Dec 2026: B) · the history's words; result and fixture changes are public, the rest organisers-only. */
jest.mock('../utils/supabase', () => ({ supabase: { from: jest.fn() } }));
import { changeText, PUBLIC_KINDS } from '../utils/tournamentChanges';

const n = { match: () => ({ team_a_name: 'Aundh', team_b_name: 'Baner' }), team: (id: string | null | undefined) => ({ t1: 'Kothrud', t2: 'Wakad' } as Record<string, string>)[id ?? ''] ?? 'A team' };
const r = (kind: string, more: object = {}) => ({ kind, reason: null, before: null, after: null, closed_at: '2026-12-01', outcome: null, match_id: 'm', ...more });

test('public: results and fixtures; organisers only: settings, questions, handover', () => {
  for (const k of ['result_correction', 'match_voided', 'match_restored', 'fixture_changed', 'running_late', 'points_adjust', 'points_adjust_removed', 'team_replaced', 'team_withdrawn', 'fixtures_moved', 'tournament_postponed']) expect(PUBLIC_KINDS.has(k as never)).toBe(true);
  for (const k of ['settings_changed', 'result_question', 'handover']) expect(PUBLIC_KINDS.has(k as never)).toBe(false);
});

test('the words', () => {
  expect(changeText(r('match_voided', { reason: 'Ineligible player' }) as never, n)).toBe('Aundh v Baner: voided (“Ineligible player”)');
  expect(changeText(r('match_restored') as never, n)).toBe('Aundh v Baner: restored (counts again)');
  expect(changeText(r('result_correction', { outcome: 'corrected', after: { result: 'Baner won by 4 runs' }, reason: 'missed sixes' }) as never, n)).toBe('Aundh v Baner: result corrected — now Baner won by 4 runs (“missed sixes”)');
  expect(changeText(r('result_correction', { closed_at: null }) as never, n)).toBe('Aundh v Baner: result being corrected');
  expect(changeText(r('fixture_changed', { before: { scheduled_at: '2026-12-12T03:30:00Z', ground_label: 'Ground 1' }, after: { scheduled_at: '2026-12-13T03:30:00Z', ground_label: 'Ground 2' } }) as never, n)).toBe('Aundh v Baner: 12 Dec, 9:00 am → 13 Dec, 9:00 am · Ground 1 → Ground 2');
  expect(changeText(r('running_late', { after: { minutes: 15, count: 1 } }) as never, n)).toBe('1 match moved 15 min later (running late)');
  expect(changeText(r('points_adjust', { after: { team_id: 't1', points: -5 }, reason: 'Ineligible player' }) as never, n)).toBe('Kothrud: −5 points (“Ineligible player”)');
  expect(changeText(r('points_adjust_removed', { before: { team_id: 't1', points: 1, reason: 'x' } }) as never, n)).toBe('Kothrud: the +1 point adjustment was taken off (“x”)');
  expect(changeText(r('team_replaced', { before: { out: 't1' }, after: { in: 't2', fixtures: 2 } }) as never, n)).toBe('Wakad took Kothrud’s place (2 matches to play)');
  expect(changeText(r('team_withdrawn', { after: { team_id: 't2' } }) as never, n)).toBe('Wakad withdrew');
  expect(changeText(r('settings_changed', { after: { keys: ['graceMinutes'] } }) as never, n)).toBe('Settings changed: grace time (min)');
  expect(changeText(r('result_question', { before: { team_id: 't2' }, reason: 'No. 7 batted twice', outcome: 'stands' }) as never, n)).toBe('Aundh v Baner: result questioned by Wakad (“No. 7 batted twice”) — decided: the result stands');
});

test('R1 phone run F-R1-18: entries, officials, awards and settings with before → after, organisers only', () => {
  for (const k of ['entry_added', 'entry_answered', 'entry_fee', 'official_changed', 'awards_changed']) expect(PUBLIC_KINDS.has(k as never)).toBe(false);
  expect(changeText(r('entry_added', { match_id: null, after: { team_id: 't1' } }) as never, n)).toBe('Kothrud added');
  expect(changeText(r('entry_added', { match_id: null, after: { team_id: 't1', how: 'applied' } }) as never, n)).toBe('Kothrud applied');
  expect(changeText(r('entry_added', { match_id: null, after: { team_id: 't1', how: 'waitlist' } }) as never, n)).toBe('Kothrud joined the waitlist');
  expect(changeText(r('entry_answered', { match_id: null, before: { status: 'pending' }, after: { team_id: 't2', status: 'approved' } }) as never, n)).toBe('Wakad: entry pending → approved');
  expect(changeText(r('entry_fee', { match_id: null, after: { team_id: 't2', paid: true, note: 'UPI' } }) as never, n)).toBe('Wakad: fee marked paid (UPI)');
  expect(changeText(r('official_changed', { before: { role: 'umpire', name: 'Sunil Bhave' }, after: { role: 'umpire', name: 'Imran Khan' } }) as never, n)).toBe('Aundh v Baner: umpire Sunil Bhave → Imran Khan');
  expect(changeText(r('official_changed', { match_id: null, after: { role: 'umpire', name: 'Imran Khan' } }) as never, { ...n, match: () => null })).toBe('umpire none → Imran Khan');
  expect(changeText(r('awards_changed', { match_id: null, before: { awards: [] }, after: { awards: ['Man of the Series · Sanket Mehta'] } }) as never, n)).toBe('Awards changed: none → Man of the Series · Sanket Mehta');
  expect(changeText(r('settings_changed', { match_id: null, after: { keys: ['max_teams', 'graceMinutes'], changes: [{ key: 'max_teams', before: 16, after: 17 }, { key: 'graceMinutes', before: null, after: 15 }] } }) as never, n)).toBe('Settings changed: max teams 16 → 17 · grace time (min) none → 15');
  // F-R1-26: a key with no label reads as words, never as code
  expect(changeText(r('settings_changed', { match_id: null, after: { keys: ['someNewKey'], changes: [{ key: 'someNewKey', before: 1, after: 2 }] } }) as never, n)).toBe('Settings changed: some new key 1 → 2');
});
