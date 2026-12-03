/** P2C-5 (Dipak, 1 Dec 2026: B) · moving a day's matches keeps their order, grounds and gaps; India time. */
jest.mock('../utils/supabase', () => ({ supabase: { from: jest.fn() } }));
import { planMove, istDay, istInstant } from '../controllers/reschedule.controller';

test('India-time day and instant', () => {
  expect(istDay('2026-12-04T19:00:00Z')).toBe('2026-12-05'); // 00:30 IST next day
  expect(istDay('2026-12-04T18:00:00Z')).toBe('2026-12-04');
  expect(new Date(istInstant('2026-12-10', '08:00')).toISOString()).toBe('2026-12-10T02:30:00.000Z');
});

test('the first at the new start, the rest the same gaps after it, in order', () => {
  const ms = [
    { id: 'b', scheduled_at: '2026-12-04T05:40:00Z' }, // 11:10 IST
    { id: 'a', scheduled_at: '2026-12-04T03:30:00Z' }, // 9:00
    { id: 'c', scheduled_at: '2026-12-04T03:30:00Z' }, // 9:00 (another ground)
  ];
  const p = planMove(ms, istInstant('2026-12-10', '08:00'));
  expect(p.map((x) => x.id)).toEqual(['a', 'c', 'b']);
  expect(p.map((x) => x.at)).toEqual(['2026-12-10T02:30:00.000Z', '2026-12-10T02:30:00.000Z', '2026-12-10T04:40:00.000Z']);
  expect(planMove([], 0)).toEqual([]);
});

// F-B-7 (badminton BM-103, 3 Dec 2026): the refusal for a day with nothing to move said "(and ground)" in every sport.
import { nothingToMoveWords } from '../controllers/reschedule.controller';
import fs from 'fs';
import path from 'path';
test('nothing to move: in the sport’s words (badminton courts; cricket keeps grounds)', () => {
  expect(nothingToMoveWords('badminton')).toBe('No match still to play on that day (and court).');
  expect(nothingToMoveWords('cricket')).toBe('No match still to play on that day (and ground).');
  expect(nothingToMoveWords('football')).toBe('No match still to play on that day (and pitch).');
  const src = fs.readFileSync(path.join(__dirname, '../controllers/reschedule.controller.ts'), 'utf8');
  expect(src).toContain("return res.status(409).json({ error: nothingToMoveWords(slug), code: 'NOTHING_TO_MOVE' });");
});
