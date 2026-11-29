/**
 * E64-010 (E2E cricket 64, 29 Nov 2026) · Kothrud Kings' entry was refused with "A player on this team is
 * already registered with Aundh Avengers…", and the captain had to guess among 8. It names the player now.
 */
import fs from 'fs';
import path from 'path';
import { rosterOverlapWords } from '../controllers/tournaments.controller';

test('names the player and the team, says what to do', () => {
  expect(rosterOverlapWords('Reyansh Shaikh', 'Aundh Avengers')).toBe('Reyansh Shaikh is already registered with Aundh Avengers in this tournament — a player can play for one team only. Ask Aundh Avengers’ captain, or take them off this team.');
  expect(rosterOverlapWords('Reyansh Shaikh', 'Kothrud Kings')).toContain('Ask Kothrud Kings’ captain');
  expect(rosterOverlapWords('Asha', 'Lonavala Tigers XI')).toContain('Ask Lonavala Tigers XI’s captain');
});

test('no name known: the old words', () => {
  expect(rosterOverlapWords(null, 'Aundh Avengers')).toBe('A player on this team is already registered with Aundh Avengers in this tournament.');
  expect(rosterOverlapWords(null, null)).toBe('A player on this team is already registered with another team in this tournament.');
});

test('every refusal path uses it, and sends the player id', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'controllers', 'tournaments.controller.ts'), 'utf8');
  expect(src.split('rosterOverlapWords(overlap.playerName, overlap.teamName), // E64-010').length - 1).toBe(2);
  expect(src).toContain('if (c) v.reason = rosterOverlapWords(u ? personOf.get(u) : null, nameOf.get(c)); // E64-010');
  expect(src).not.toContain('`A player on this team is already registered with ${overlap.teamName} in this tournament.`');
  expect(src.split("...(overlap.playerId ? { user_id: overlap.playerId } : {}),").length - 1).toBe(2);
});
