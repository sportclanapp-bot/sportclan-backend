/**
 * BG-P1 (board group, 16 Dec 2026; CH-102) · the Results CSV had no reason column for chess (the result sheet has one):
 * each played chess fixture on GET /tournaments/:id/bracket now carries how the game ended (the pad's / desk's result
 * reason: checkmate, resignation, timeout, an agreed draw…), as `chess_reason`; the app's export words it.
 */
import fs from 'fs';
import path from 'path';
import { chessReasonField } from '../controllers/tournaments.controller';

describe('BG-P1 · the chess result reason reaches the bracket', () => {
  test('a chess game: its reason; none recorded, or another sport: nothing', () => {
    expect(chessReasonField('chess', { chess: { reason: 'checkmate' } })).toEqual({ chess_reason: 'checkmate' });
    expect(chessReasonField('chess', { chess: { reason: 'draw_agreement' } })).toEqual({ chess_reason: 'draw_agreement' });
    expect(chessReasonField('chess', { chess: { reason: null } })).toEqual({});
    expect(chessReasonField('chess', null)).toEqual({});
    expect(chessReasonField('carrom', { chess: { reason: 'checkmate' } })).toEqual({});
  });
  test('getBracket sends it', () => {
    const src = fs.readFileSync(path.join(__dirname, '../controllers/tournaments.controller.ts'), 'utf8');
    const b = src.slice(src.indexOf('export async function getBracket'), src.indexOf('export async function joinByCode'));
    expect(b).toContain('...chessReasonField(slug, ss),');
  });
});
