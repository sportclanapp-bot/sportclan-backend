/**
 * CR-4 C (Dipak, 4 Dec 2026; built 11 Dec 2026) · a "Time" foul on the carrom pad only (no pad timer): the umpire calls
 * it when a stroke (or placing a due / penalty) takes more than 10 seconds — rules re-read 11 Dec 2026: "Time limit for
 * making a stroke by a player and for placing the due(s)/penalty(ies) will be 10 seconds". Server side: the foul event
 * may carry kind 'time' in carrom (a carrom foul with no kind is still the plain foul); it never scores (like every
 * carrom foul: a piece due); the timeline and the edit log say what it was. The pad's button is app work.
 */
import fs from 'fs';
import path from 'path';
import { foulKindRefusal, CARROM_FOUL_KINDS } from '../utils/foulKinds';
import { sportCommentary } from '../utils/commentary';
import { describeEvent } from '../utils/editLog';

test('carrom: a plain foul or a Time foul; a basketball kind is not a carrom foul', () => {
  expect(CARROM_FOUL_KINDS.map((k) => k.key)).toEqual(['time']);
  expect(foulKindRefusal('carrom', undefined)).toBeNull();
  expect(foulKindRefusal('carrom', null)).toBeNull();
  expect(foulKindRefusal('carrom', 'time')).toBeNull();
  expect(foulKindRefusal('carrom', 'technical')).toEqual({ error: 'That isn’t a kind of foul.', code: 'BAD_FOUL' });
});
test('other sports as before (basketball’s FIBA kinds); "time" isn’t one of theirs', () => {
  expect(foulKindRefusal('basketball', 'technical')).toBeNull();
  expect(foulKindRefusal('basketball', 'time')?.code).toBe('BAD_FOUL');
  expect(foulKindRefusal('football', 'time')?.code).toBe('BAD_FOUL');
});
test('the event check uses it (with the match’s sport)', () => {
  const src = fs.readFileSync(path.join(__dirname, '../controllers/scoring.controller.ts'), 'utf8');
  expect(src).toMatch(/foulKindRefusal\(slugF, payload\.kind\)/);
  expect(src).not.toMatch(/!FOUL_KINDS\.some\(\(k\) => k\.key === payload\.kind\)/);
});
test('the timeline and the edit log say it was a Time foul (a piece due); a plain foul reads as before', () => {
  const ctx = { sport: 'carrom', teamA: 'Strikers', teamB: 'Rebounds', period: 1 } as never;
  expect(sportCommentary('foul', { team_side: 'A', kind: 'time' }, ctx)).toBe('⏱ Time foul — Strikers (over 10 seconds; a piece due)');
  expect(sportCommentary('foul', { team_side: 'A' }, ctx)).toBe('🚫 Foul — Strikers (a piece due)');
  expect(describeEvent('foul', { team_side: 'B', kind: 'time' }, { sport: 'carrom', teamA: 'Strikers', teamB: 'Rebounds' } as never)).toBe('Rebounds time foul');
  expect(describeEvent('foul', { team_side: 'B' }, { sport: 'carrom', teamA: 'Strikers', teamB: 'Rebounds' } as never)).toBe('Rebounds foul');
});
