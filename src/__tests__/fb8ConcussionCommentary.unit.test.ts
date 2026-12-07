/** FB-8 B (Dipak, 4 Dec 2026) · the timeline says a football concussion substitution (an injury sub with its label). */
import { sportCommentary } from '../utils/commentary';

const ctx = { sport: 'football', teamA: 'Lions', teamB: 'Tigers', period: 0, move: 0, clockSeconds: null, regulation: 2, periodMinutes: null } as never;

test('a concussion sub reads so; an injury sub and a sub unchanged', () => {
  expect(sportCommentary('sub', { team_side: 'A', player_name: 'Raju', off_name: 'Arjun', injury: true, concussion: true }, ctx)).toBe('🧠 Concussion sub — Lions: Raju on for Arjun');
  expect(sportCommentary('sub', { team_side: 'B', off_name: 'Arjun', injury: true, concussion: true }, ctx)).toBe('🧠 Concussion sub — Tigers: Arjun off');
  expect(sportCommentary('sub', { team_side: 'A', player_name: 'Raju', off_name: 'Arjun', concussion: true }, ctx)).toBe('🧠 Concussion sub — Lions: Raju on for Arjun'); // L3 review: without the injury flag too
  expect(sportCommentary('sub', { team_side: 'A', player_name: 'Raju', off_name: 'Arjun', injury: true }, ctx)).toBe('🩹 Injury sub — Lions: Raju on for Arjun');
  expect(sportCommentary('sub', { team_side: 'A', player_name: 'Raju', off_name: 'Arjun' }, ctx)).toBe('🔁 Substitution — Lions: Raju on for Arjun');
});
