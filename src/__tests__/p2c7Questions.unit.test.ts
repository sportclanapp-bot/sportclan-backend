/** P2C-7 (Dipak, 1 Dec 2026) · a result can be questioned until 24 hours after it ended (finished, not voided). */
jest.mock('../utils/supabase', () => ({ supabase: { from: jest.fn() } }));
import { questionWindowOpen, QUESTION_HOURS, DECISIONS } from '../controllers/questions.controller';

const end = Date.parse('2026-12-01T10:00:00Z');
test('24 hours from the end; finished and not voided only', () => {
  expect(QUESTION_HOURS).toBe(24);
  expect(questionWindowOpen({ status: 'completed', completed_at: '2026-12-01T10:00:00Z' }, end + 23.9 * 3600_000)).toBe(true);
  expect(questionWindowOpen({ status: 'completed', completed_at: '2026-12-01T10:00:00Z' }, end + 24 * 3600_000)).toBe(true);
  expect(questionWindowOpen({ status: 'completed', completed_at: '2026-12-01T10:00:00Z' }, end + 24.1 * 3600_000)).toBe(false);
  expect(questionWindowOpen({ status: 'live', completed_at: '2026-12-01T10:00:00Z' }, end)).toBe(false);
  expect(questionWindowOpen({ status: 'completed', voided_at: '2026-12-01T11:00:00Z', completed_at: '2026-12-01T10:00:00Z' }, end)).toBe(false);
  expect(questionWindowOpen({ status: 'completed', completed_at: null, updated_at: '2026-12-01T10:00:00Z' }, end + 3600_000)).toBe(true);
  expect(questionWindowOpen({ status: 'completed' }, end)).toBe(false);
  expect([...DECISIONS]).toEqual(['stands', 'correct', 'replay']);
});
