/**
 * Board audit round 1 (17 Dec 2026) · CH-020 (b) is claimed for EVERY Swiss — chess, carrom, and the team Swiss of
 * badminton, tennis, table tennis and pickleball — but was proved on chess / carrom only (B1), and its warning spoke
 * chess to a racket team tie (C1: "Round 2 · Board 3 · A v B", "this game", "neither player").
 *  - a racket team Swiss (one tie = one match row): "Round 2 · Tie 1 · …", "this tie’s old result", "Ties affected",
 *    "neither team has a later tie paired"; the server refuses its correction until the warning is seen, as chess;
 *  - team chess / team carrom (a match of boards): "Match N", "matches";
 *  - carrom doubles: "Board N", "neither pair"; singles chess / carrom unchanged ("Board N", "neither player");
 *  - a later game abandoned / cancelled is said so (it read "(not started)").
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb();
let mockSport = 'badminton';
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUser: jest.fn(), notifyUsers: jest.fn(async () => undefined), matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async (_t: string, u: string) => u === ORG) }));
jest.mock('../middleware/admin.middleware', () => ({ ...jest.requireActual('../middleware/admin.middleware'), isAdminUser: jest.fn(async () => false) }));
jest.mock('../utils/sportSlug', () => ({ sportSlugOf: jest.fn(async () => mockSport) }));
// eslint-disable-next-line import/first
import { correctionImpact, type ImpactMatch } from '../utils/swissCorrectionImpact';
// eslint-disable-next-line import/first
import { startCorrection } from '../controllers/matches.controller';

const ORG = '44444444-4444-4444-8444-444444444444';
const T = '33333333-3333-4333-8333-333333333333';
const now = new Date().toISOString();
const res = () => { const r: any = { statusCode: 200, body: null }; r.status = (c: number) => { r.statusCode = c; return r; }; r.json = (b: unknown) => { r.body = b; return r; }; return r; };
const g = (id: string, round: number, no: number, a: string, b: string | null, status = 'scheduled'): ImpactMatch & Record<string, unknown> => ({
  id, tournament_id: T, round, match_no: no, bracket: null, status, team_a_id: a, team_b_id: b, team_a_name: a.toUpperCase(), team_b_name: b ? b.toUpperCase() : 'BYE',
  score_summary: b ? {} : { bye: true }, winner_team_id: status === 'completed' ? a : null, voided_at: null, completed_at: now, sport_id: 's', created_by: ORG,
});
// Round 1: smashers beat drop shots (tie 1), net kings beat lobbers (tie 2). Round 2 paired: smashers v net kings, lobbers v drop shots.
const r1 = g('m1', 1, 0, 'smashers', 'dropshots', 'completed');
const later = [g('m2', 1, 1, 'netkings', 'lobbers', 'completed'), g('m3', 2, 0, 'smashers', 'netkings', 'live'), g('m4', 2, 1, 'lobbers', 'dropshots')];
const swissT = (entry_kind: string) => ({ format: 'swiss', entry_kind, settings: { v: 1, swiss: { rounds: 4, paired: 2 } }, tiebreaker_rules: ['buchholz'] });

describe('the warning in the event’s own words', () => {
  test.each(['badminton', 'tennis', 'table-tennis', 'tabletennis', 'pickleball'])('%s team Swiss: ties, teams', (sport) => {
    const x = correctionImpact(r1, swissT('team'), sport, [r1, ...later], (id) => id)!;
    expect(x.lines[0]).toBe('Round 2 is already paired, using this tie’s old result. Those pairings stay as they are — they are not paired again.');
    expect(x.lines[x.lines.length - 1]).toBe('Ties affected: Round 2 · Tie 1 · SMASHERS v NETKINGS (in play); Round 2 · Tie 2 · LOBBERS v DROPSHOTS (not started).');
    expect(x.lines.join(' ')).not.toMatch(/Board|game|player/);
  });
  test('a racket team tie with no later tie of either team paired: "neither team has a later tie paired"', () => {
    const x = correctionImpact(r1, swissT('team'), 'badminton', [r1, later[0]!, g('m5', 2, 0, 'netkings', 'lobbers')], (id) => id)!;
    expect(x.lines[x.lines.length - 1]).toBe('Ties affected: neither team has a later tie paired.');
  });
  test.each(['chess', 'carrom'])('team %s: matches (the boards are inside a match)', (sport) => {
    const x = correctionImpact(r1, swissT('team'), sport, [r1, ...later], (id) => id)!;
    expect(x.lines[0]).toContain('using this match’s old result');
    expect(x.lines[x.lines.length - 1]).toBe('Matches affected: Round 2 · Match 1 · SMASHERS v NETKINGS (in play); Round 2 · Match 2 · LOBBERS v DROPSHOTS (not started).');
  });
  test('carrom doubles: boards, pairs', () => {
    const x = correctionImpact(r1, swissT('doubles'), 'carrom', [r1, later[0]!, g('m5', 2, 0, 'netkings', 'lobbers')], (id) => id)!;
    expect(x.lines[x.lines.length - 1]).toBe('Games affected: neither pair has a later game paired.');
  });
  test('control: singles chess keeps its words', () => {
    const x = correctionImpact(r1, swissT('singles'), 'chess', [r1, ...later], (id) => id)!;
    expect(x.lines[x.lines.length - 1]).toBe('Games affected: Round 2 · Board 1 · SMASHERS v NETKINGS (in play); Round 2 · Board 2 · LOBBERS v DROPSHOTS (not started).');
    const y = correctionImpact(r1, swissT('singles'), 'chess', [r1, later[0]!, g('m5', 2, 0, 'netkings', 'lobbers')], (id) => id)!;
    expect(y.lines[y.lines.length - 1]).toBe('Games affected: neither player has a later game paired.');
  });
  test('C1: a later game abandoned or cancelled is said so, not "(not started)"', () => {
    const x = correctionImpact(r1, swissT('singles'), 'chess', [r1, later[0]!, g('m3', 2, 0, 'smashers', 'netkings', 'abandoned'), g('m4', 2, 1, 'lobbers', 'dropshots', 'cancelled')], (id) => id)!;
    expect(x.games.map((y) => y.status)).toEqual(['abandoned', 'cancelled']);
    expect(x.lines[x.lines.length - 1]).toBe('Games affected: Round 2 · Board 1 · SMASHERS v NETKINGS (abandoned); Round 2 · Board 2 · LOBBERS v DROPSHOTS (cancelled).');
  });
});

describe('B1 · the server refuses a racket team-Swiss correction until the warning is seen', () => {
  test.each(['badminton', 'tennis', 'table-tennis', 'tabletennis', 'pickleball'])('%s: 409 LATER_ROUNDS_PAIRED in its words; with later_rounds_ok it opens and keeps the warning', async (sport) => {
    mockSport = sport;
    db = fakeDb({
      tournaments: [{ id: T, name: 'Club Cup', sport_id: 's', created_by: ORG, ...swissT('team') }],
      matches: [r1, ...later].map((m) => ({ ...m })), tournament_changes: [], match_events: [], rating_history: [], users: [{ id: ORG, name: 'Org' }],
    }, { selectCols: true }); // the columns each read names (the entry kind must be read for "Tie")
    const no = res();
    await startCorrection({ userId: ORG, params: { id: 'm1' }, body: { reason: 'Rubber 2 was 21–19' } } as any, no);
    expect([no.statusCode, no.body.code]).toEqual([409, 'LATER_ROUNDS_PAIRED']);
    expect(no.body.error).toContain('Round 2 · Tie 1 · SMASHERS v NETKINGS (in play)');
    expect(db.t('tournament_changes')).toHaveLength(0);
    const yes = res();
    await startCorrection({ userId: ORG, params: { id: 'm1' }, body: { reason: 'Rubber 2 was 21–19', later_rounds_ok: true } } as any, yes);
    expect(yes.statusCode).toBe(200);
    expect(db.t('tournament_changes')[0]!.before.later[0]).toBe('Round 2 is already paired, using this tie’s old result. Those pairings stay as they are — they are not paired again.');
  });
});
