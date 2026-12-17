/**
 * Board audit round 1, A8 (17 Dec 2026) · a knockout chess game drawn over the board and decided by a tie-break
 * (Armageddon, or the organiser's call) reached the Results CSV as "0–1, <winner>, Stalemate": the fixture said only who
 * went through. The fixture now says it was decided by a tie-break (`chess_tiebreak`), so the export writes ½–½ with the
 * winner and how it was decided, as the result sheet does. Only chess; a game won over the board has none.
 */
import { chessReasonField } from '../controllers/tournaments.controller';

test('an Armageddon-decided game: its draw reason and the tie-break', () => {
  expect(chessReasonField('chess', { chess: { reason: 'stalemate' }, chess_tiebreak: { method: 'armageddon' } } as never)).toEqual({ chess_reason: 'stalemate', chess_tiebreak: 'armageddon' });
});
test('the organiser named the winner; an old row with no method', () => {
  expect(chessReasonField('chess', { chess: { reason: 'agreement' }, chess_tiebreak: { method: 'organiser' } } as never)).toEqual({ chess_reason: 'agreement', chess_tiebreak: 'organiser' });
  expect(chessReasonField('chess', { chess_tiebreak: { winner_side: 'A' } } as never)).toEqual({ chess_tiebreak: 'decided' });
});
test('control: a game won over the board has no tie-break; another sport has neither', () => {
  expect(chessReasonField('chess', { chess: { reason: 'checkmate' } } as never)).toEqual({ chess_reason: 'checkmate' });
  expect(chessReasonField('carrom', { chess: { reason: 'stalemate' }, chess_tiebreak: { method: 'armageddon' } } as never)).toEqual({});
});
