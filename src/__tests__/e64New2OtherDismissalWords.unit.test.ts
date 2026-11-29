/**
 * NEW-2 (E64 batch, 29 Nov 2026) · the pad now records obstructing the field, handled the ball, hit the
 * ball twice and timed out; the timeline and the scoring log name them ("OUT! X — timed out").
 */
import { wicketWords } from '../utils/commentary';
import { isKnownWicketType } from '../utils/cricketEventTypes';

test('the timeline says how', () => {
  expect(wicketWords('obstructing_the_field')).toBe('obstructing the field');
  expect(wicketWords('handled_the_ball')).toBe('handled the ball');
  expect(wicketWords('hit_the_ball_twice')).toBe('hit the ball twice');
  expect(wicketWords('timed_out')).toBe('timed out');
  expect(wicketWords('other')).toBe('');
});

test('the server already accepts every one of them', () => {
  for (const k of ['obstructing_the_field', 'handled_the_ball', 'hit_the_ball_twice', 'timed_out', 'other']) expect(isKnownWicketType(k)).toBe(true);
});
