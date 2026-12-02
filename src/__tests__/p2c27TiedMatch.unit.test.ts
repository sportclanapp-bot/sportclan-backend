/**
 * P2C-27 (Dipak, 3 Dec 2026: A) · a tied cricket league match: a tie (the default, stored as nothing) or a super over
 * (settings.tiedMatch 'super_over') — cricket's, for a league, a round robin or groups.
 */
import { settingsRefusal, storedSettings, TIED_MATCH_FORMATS } from '../utils/tournamentSettings';
import { changeText } from '../utils/tournamentChanges';

describe('P2C-27 tied league match', () => {
  test('a super over is taken for cricket’s table formats', () => {
    for (const f of ['league', 'round_robin', 'groups_knockout']) expect(settingsRefusal('cricket', f, { tiedMatch: 'super_over' })).toBeNull();
    expect(settingsRefusal('cricket', 'league', { tiedMatch: 'tie' })).toBeNull();
    expect([...TIED_MATCH_FORMATS].sort()).toEqual(['groups_knockout', 'league', 'round_robin']);
  });
  test('refused: another sport, a format with no table matches, a value that isn’t one', () => {
    expect(settingsRefusal('football', 'league', { tiedMatch: 'super_over' })?.error).toBe('A super over for a tied match is cricket’s.');
    for (const f of ['knockout', 'swiss']) expect(settingsRefusal('cricket', f, { tiedMatch: 'super_over' })?.error).toBe('A super over for a tied league match is for a league, a round robin or groups.');
    expect(settingsRefusal('cricket', 'league', { tiedMatch: 'bowl_out' })?.error).toBe('A tied league match is a tie or goes to a super over.');
  });
  test('stored: only a super over; a tie (or null) takes it off', () => {
    expect(storedSettings({ tiedMatch: 'super_over' } as never, { v: 1 } as never)).toMatchObject({ tiedMatch: 'super_over' });
    expect(storedSettings({ tiedMatch: 'tie' } as never, { v: 1, tiedMatch: 'super_over' } as never)).not.toHaveProperty('tiedMatch');
    expect(storedSettings({ tiedMatch: null } as never, { v: 1, tiedMatch: 'super_over' } as never)).not.toHaveProperty('tiedMatch');
  });
  test('the history says it in words', () => {
    const n = { match: () => null, team: () => 'X' };
    const row = (before: unknown, after: unknown) => ({ kind: 'settings_changed', reason: null, before: null, after: { changes: [{ key: 'tiedMatch', before, after }] }, closed_at: null, outcome: null, match_id: null });
    expect(changeText(row(null, 'super_over') as never, n)).toBe('Settings changed: tied league match a tie → a super over');
    expect(changeText(row('super_over', null) as never, n)).toBe('Settings changed: tied league match a super over → a tie');
  });
});
