/**
 * P2-011 (E64, Dipak 29 Nov 2026): a cricket default reads as a forfeit (Law 16.3), like pickleball's,
 * not a disqualification — "Lions won (Tigers forfeited)".
 */
import { conductWords } from '../utils/matchRules';

test('cricket: forfeit', () => {
  expect(conductWords('cricket')).toEqual({ title: 'misconduct', out: 'forfeit', outPast: 'forfeited', short: 'forfeit' });
  expect(conductWords('badminton').outPast).toBe('disqualified'); // the others unchanged
  expect(conductWords('tennis').outPast).toBe('defaulted');
});
