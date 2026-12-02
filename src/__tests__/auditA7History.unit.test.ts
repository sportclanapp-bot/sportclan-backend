/**
 * Audit A7 (QUEUE 3, 2 Dec 2026) · P2C-8 B: the history's words for the changes it used to miss — the draw made again
 * (a fixture change everyone sees), the Watch live link (a setting) and a co-organiser added / removed.
 */
import { changeText, PUBLIC_KINDS } from '../utils/tournamentChanges';

const names = { match: () => null, team: () => 'A team' };
const row = (kind: string, before: unknown, after: unknown) => ({ kind, reason: null, before, after, closed_at: null, outcome: null, match_id: null });

describe('audit A7 · history lines', () => {
  it('the draw made again: how many fixtures it replaced, for everyone', () => {
    expect(changeText(row('draw_remade', { count: 6 }, null), names)).toBe('The draw was cleared to be made again: its 6 fixtures were removed');
    expect(changeText(row('draw_remade', { count: 1 }, null), names)).toBe('The draw was cleared to be made again: its 1 fixture was removed');
    expect(PUBLIC_KINDS.has('draw_remade')).toBe(true);
  });
  it('the Watch live link reads as words, the tournament’s and one match’s', () => {
    expect(changeText(row('settings_changed', null, { changes: [{ key: 'watch', before: null, after: 'https://youtube.com/live/x' }] }), names)).toBe('Settings changed: Watch live link none → youtube.com/live/x');
    const one = { match: () => ({ team_a_name: 'Camp Chargers', team_b_name: 'Wakad Warriors' }), team: () => 'A team' };
    expect(changeText({ ...row('settings_changed', null, { changes: [{ key: 'watch_match', before: 'https://a.in/1', after: null }] }), match_id: 'm1' }, one)).toBe('Camp Chargers v Wakad Warriors: Settings changed: Watch live link a.in/1 → none');
    // two long links on one club page still read differently (host … end)
    expect(changeText(row('settings_changed', null, { changes: [{ key: 'watch', before: 'https://www.facebook.com/someclubname/videos/1234567890123', after: 'https://www.facebook.com/someclubname/videos/9876543210987' }] }), names))
      .toBe('Settings changed: Watch live link facebook.com…/1234567890123 → facebook.com…/9876543210987');
  });
  it('a knockout fixture re-filled says why, unquoted', () => {
    const one = { match: () => ({ team_a_name: 'Y', team_b_name: 'P' }), team: () => 'A team' };
    expect(changeText({ ...row('fixture_changed', { team_a_name: 'X', team_b_name: 'P' }, { team_a_name: 'Y', team_b_name: 'P', cause: 'a group result was voided' }), match_id: 'k1' }, one)).toBe('Y v P: teams X v P → Y v P — after a group result was voided');
  });
  it('a co-organiser added and removed', () => {
    expect(changeText(row('official_changed', { role: 'co-organiser', name: null }, { role: 'co-organiser', name: 'Sneha Patil' }), names)).toBe('co-organiser none → Sneha Patil');
    expect(changeText(row('official_changed', { role: 'co-organiser', name: 'Sneha Patil' }, { role: 'co-organiser', name: null }), names)).toBe('co-organiser Sneha Patil → none');
  });
  it('A4/D2 review: the UPI details in words, not as code', () => {
    expect(changeText(row('settings_changed', null, { changes: [{ key: 'upi', before: { vpa: 'ab@ybl' }, after: { vpa: 'ab@ybl', qr: 'https://pub-x.r2.dev/q.png' } }] }), names)).toBe('Settings changed: UPI ab@ybl → ab@ybl · QR');
    expect(changeText(row('settings_changed', null, { changes: [{ key: 'upi', before: null, after: { qr: 'https://pub-x.r2.dev/q.png', payee: 'Ravi' } }] }), names)).toBe('Settings changed: UPI none → QR only');
  });
});
