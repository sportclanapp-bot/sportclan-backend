/**
 * BG-S1..S6 (board group, 16 Dec 2026) · chess tie-breaks as FIDE C.07 (effective 1 March 2026) writes them, hand-worked.
 * Source read for each: handbook.fide.com/chapter/TieBreakRegulations032026 (art. 6, 15, 16).
 * Side A has White. `swiss(rounds, withdrawn)` is what rankExtrasFor hands a chess Swiss; `preset` a round robin.
 */
import { rankTeamsDetailed, rankTeams, pointsFor, fideExtraFor, type GMatch, type RankExtra } from '../utils/standings';

const pts = pointsFor('chess');
const g = (round: number, w: string, b: string, res: 'w' | 'b' | 'd', extra: Partial<GMatch> = {}): GMatch => ({
  round, team_a_id: w, team_b_id: b, winner_team_id: res === 'w' ? w : res === 'b' ? b : null, status: 'completed', score_summary: {}, ...extra,
});
const wo = (round: number, w: string, b: string, winner: 'w' | 'b'): GMatch => g(round, w, b, winner, { score_summary: { walkover: true } });
const bye = (round: number, p: string, kind?: 'half' | 'zero' | 'full'): GMatch => ({ round, team_a_id: p, team_b_id: null, winner_team_id: kind === 'zero' || kind === 'half' ? null : p, status: 'completed', score_summary: { bye: true, ...(kind ? { bye_kind: kind } : {}) } });
const swiss = (rounds: number, withdrawn: string[] = []): RankExtra => ({ fide: { pairing: 'swiss', rounds, withdrawn } });
const preset: RankExtra = { fide: { pairing: 'preset' } };
const value = (ids: string[], ms: GMatch[], rule: string, who: string, extra: RankExtra = {}) =>
  rankTeamsDetailed(ids, ms, [rule], pts, extra).tiebreaks.get(who)?.find((x) => x.key === rule)?.value;

describe('BG-S1 · 16.1.1: every round after a withdrawal is a zero-point bye (so a draw in the opponents’ tie-breaks, 16.3.2)', () => {
  // 2 rounds. R1 A–W 1-0, C–D ½. W withdraws. R2 A–C 1-0, D the pairing bye. A 2, W 0, C ½, D 1½.
  const ms = [g(1, 'A', 'W', 'w'), g(1, 'C', 'D', 'd'), g(2, 'A', 'C', 'w'), bye(2, 'D')];
  const ids = ['A', 'W', 'C', 'D'];
  it('BH A = W adjusted (0 + ½ for round 2) + C (½, his round 2 was a game) = 1', () => {
    expect(value(ids, ms, 'buchholz', 'A', swiss(2, ['W']))).toBe(1);
  });
  it('SB A = 1 × W ½ + 1 × C ½ = 1', () => {
    expect(value(ids, ms, 'sonneborn_berger', 'A', swiss(2, ['W']))).toBe(1);
  });
  it('only rounds paired so far, and never past the Swiss’s own number of rounds', () => {
    // 5 rounds declared, 2 paired: still only round 2 is a bye for W
    expect(value(ids, ms, 'buchholz', 'A', swiss(5, ['W']))).toBe(1);
  });
  it('a player who did not withdraw gets no rows for rounds not yet paired', () => {
    expect(value(ids, ms, 'buchholz', 'A', swiss(2, []))).toBe(0.5);
  });
});

describe('BG-S2 · 16.2.4 / 16.3.1: a forfeit loss counts as the loss it is, in the last round too', () => {
  // 2 rounds. R1 A–X 1-0, Y–Z ½. R2 A–Z ½, Y–X: X did not come (Y wins by walkover). A 1½, X 0, Y 1½, Z 1.
  const ms = [g(1, 'A', 'X', 'w'), g(1, 'Y', 'Z', 'd'), g(2, 'A', 'Z', 'd'), wo(2, 'Y', 'X', 'w')];
  const ids = ['A', 'X', 'Y', 'Z'];
  it('BH A = X 0 (not ½) + Z 1 = 1', () => {
    expect(value(ids, ms, 'buchholz', 'A', swiss(2))).toBe(1);
  });
  it('SB A = 1 × X 0 + ½ × Z 1 = ½', () => {
    expect(value(ids, ms, 'sonneborn_berger', 'A', swiss(2))).toBe(0.5);
  });
  it('16.2.3: a requested bye followed by a game counts as awarded (no draw adjustment) — BH A = B 1 + X ½ = 1½', () => {
    // R1 X asks for a zero bye, A–B 1-0; R2 A–X ½, B the pairing bye. X ½ (adjusted ½, not 1), B 1.
    const m2 = [bye(1, 'X', 'zero'), g(1, 'A', 'B', 'w'), g(2, 'A', 'X', 'd'), bye(2, 'B')];
    expect(value(['A', 'B', 'X'], m2, 'buchholz', 'A', swiss(2))).toBe(1.5);
  });
  it('the same with no FIDE reading handed in (a forfeit loss is never a draw)', () => {
    expect(value(ids, ms, 'buchholz', 'A')).toBe(1);
  });
});

describe('BG-S3 · 16.4: the dummy for a player’s own unplayed round is capped', () => {
  it('16.4.1 a forfeit: at the scheduled opponent’s adjusted score — Y’s walkover over X (0) adds 0; BH Y = Z 1 + 0 = 1', () => {
    const ms = [g(1, 'A', 'X', 'w'), g(1, 'Y', 'Z', 'd'), g(2, 'A', 'Z', 'd'), wo(2, 'Y', 'X', 'w')];
    expect(value(['A', 'X', 'Y', 'Z'], ms, 'buchholz', 'Y', swiss(2))).toBe(1);
  });
  it('16.4.2 the pairing’s bye: at a draw × the rounds — P on 3 after 3 rounds: the bye adds 1½, not 3', () => {
    // R1 P–Q 1-0, R–S ½; R2 P–S 1-0, Q–R 1-0; R3 P the bye, Q–S ½ (R absent: a zero bye). Q 1½, S 1, R ½.
    const ms = [g(1, 'P', 'Q', 'w'), g(1, 'R', 'S', 'd'), g(2, 'P', 'S', 'w'), g(2, 'Q', 'R', 'w'), bye(3, 'P'), g(3, 'Q', 'S', 'd'), bye(3, 'R', 'zero')];
    // BH P = Q 1½ + S 1 + min(3, ½ × 3) = 4
    expect(value(['P', 'Q', 'R', 'S'], ms, 'buchholz', 'P', swiss(3))).toBe(4);
    // SB P = 1 × 1½ + 1 × 1 + 1 × 1½ = 4
    expect(value(['P', 'Q', 'R', 'S'], ms, 'sonneborn_berger', 'P', swiss(3))).toBe(4);
  });
  it('the cap uses the Swiss’s rounds when handed in, else the rounds played', () => {
    const ms = [g(1, 'P', 'Q', 'w'), g(2, 'P', 'R', 'w'), bye(3, 'P'), g(1, 'R', 'S', 'd'), g(2, 'Q', 'S', 'd'), g(3, 'Q', 'R', 'd'), bye(3, 'S', 'zero')];
    // own 3; Swiss of 7 rounds: cap 3½ → the bye adds 3; no reading: 3 rounds → 1½
    const base = value(['P', 'Q', 'R', 'S'], ms, 'buchholz', 'P', swiss(3))!;
    expect(value(['P', 'Q', 'R', 'S'], ms, 'buchholz', 'P', swiss(7))! - base).toBe(1.5);
    expect(value(['P', 'Q', 'R', 'S'], ms, 'buchholz', 'P')).toBe(base);
  });
  it('a full-point bye asked for is not a voluntary unplayed round (16.1.2 / 16.2.1): the opponents count it as the win it is', () => {
    // R1 A–F 0-1, B–C ½; R2 F asks for a full-point bye, A–B ½, C a zero bye. F 2 (adjusted 2, not 1½), B 1. BH A = 2 + 1 = 3
    const ms = [g(1, 'A', 'F', 'b'), bye(2, 'F', 'full'), g(2, 'A', 'B', 'd'), g(1, 'B', 'C', 'd'), bye(2, 'C', 'zero')];
    expect(value(['A', 'B', 'C', 'F'], ms, 'buchholz', 'A', swiss(2))).toBe(3);
  });
  it('Median-1 cuts a voluntary unplayed round first (16.5), then the highest', () => {
    // 3 rounds. V: R1 V–A 1-0 (A 2 after), R2 V–B ½ (B ½), R3 V asks for a zero bye. own 1½: R3's dummy min(1½, 1½) = 1½ (VUR)
    const ms = [g(1, 'V', 'A', 'w'), g(2, 'V', 'B', 'd'), bye(3, 'V', 'zero'), g(1, 'B', 'C', 'b'), g(2, 'A', 'C', 'w'), g(3, 'A', 'B', 'w'), bye(3, 'C', 'half')];
    // A: 0 + 1 + 1 = 2, B: 0 + ½ + 0 = ½. Parts of V: A 2, B ½, dummy 1½ (VUR). Cut the VUR (1½) → {2, ½}, then the highest → ½
    expect(value(['V', 'A', 'B', 'C'], ms, 'buchholz_median', 'V', swiss(3))).toBe(0.5);
  });
});

describe('BG-S4 · art. 6 in a Swiss: games played over the board only, and the 6.3 rule for a group that has not all met', () => {
  it('6.1.1: two level players whose only meeting was a walkover are not split by it (wins decide)', () => {
    // 3 rounds. R1 W beats L by walkover, P–Q 1-0. R2 W–P ½, L–Q 1-0. R3 W–Q ½, L–P 1-0. W 2 (1 win), L 2 (2 wins).
    const ms = [wo(1, 'W', 'L', 'w'), g(1, 'P', 'Q', 'w'), g(2, 'W', 'P', 'd'), g(2, 'L', 'Q', 'w'), g(3, 'W', 'Q', 'd'), g(3, 'L', 'P', 'w')];
    expect(rankTeams(['W', 'L', 'P', 'Q'], ms, ['head_to_head', 'wins'], pts, swiss(3)).slice(0, 2)).toEqual(['L', 'W']);
  });
  it('6.3: A beat B, C met neither — nobody is sure to top the mini-table, so the next step (wins with Black) decides', () => {
    // R1 A–B 1-0, X–C 0-1, Y–Z 0-1; R2 A–Z 0-1, Y–B 0-1, C asks for a zero bye. A 1, B 1, C 1 (X 0, Y 0, Z 2).
    // Mini-table: A 1 (C still to meet), B 0 (could reach 1), C 0 → A is not sure to top it (1 is not more than 0 + 1).
    // Wins with Black: B 1, C 1, A 0 → B, C, then A (the old mini-table put A first).
    const ms = [g(1, 'A', 'B', 'w'), g(1, 'X', 'C', 'b'), g(1, 'Y', 'Z', 'b'), g(2, 'A', 'Z', 'b'), g(2, 'Y', 'B', 'b'), bye(2, 'C', 'zero')];
    expect(rankTeams(['A', 'B', 'C', 'X', 'Y', 'Z'], ms, ['head_to_head', 'wins_black'], pts, swiss(2)).slice(1, 4)).toEqual(['B', 'C', 'A']);
  });
  it('6.3 (board audit D lead): the second rank is placed on the same separate standings (the draw with the first counts), then art. 6 again', () => {
    // A–B ½, A beat C, A beat D, B beat C, B–D ½, C and D never met. Separate standings: A 2½ (all met), B 2, C 0 (+1 missing),
    // D ½ (+1 missing). A is sure first; B (2) is sure second over C (at most 1) and D (at most 1½); C and D then stay level.
    // (Reapplied to B, C, D without A's games, B's 1½ would not be sure over D's 1½: B would wrongly stay level with them.)
    // Everyone ends on 2½: C beats X1, X2 and draws X3; D beats X4, X5; B draws X6.
    const ms = [g(1, 'A', 'B', 'd'), g(2, 'C', 'A', 'b'), g(3, 'A', 'D', 'w'), g(4, 'B', 'C', 'w'), g(5, 'D', 'B', 'd'),
      g(1, 'C', 'X1', 'w'), g(2, 'X2', 'C', 'b'), g(3, 'C', 'X3', 'd'), g(1, 'D', 'X4', 'w'), g(2, 'X5', 'D', 'b'), g(3, 'B', 'X6', 'd')];
    const ids = ['C', 'D', 'B', 'A', 'X1', 'X2', 'X3', 'X4', 'X5', 'X6'];
    const r = rankTeamsDetailed(ids, ms, ['head_to_head'], pts, swiss(5));
    expect(r.order.filter((x) => ['A', 'B', 'C', 'D'].includes(x)).slice(0, 2)).toEqual(['A', 'B']);
    expect(r.level.some((l) => l.includes('B') && l.length > 1)).toBe(false); // B alone in second
    expect(r.level.some((l) => l.includes('C') && l.includes('D'))).toBe(true); // C and D still level
  });
  it('6.3: a player sure to top it (beat both others) is placed first even when the two others have not met', () => {
    // A beat B (R1) and C (R2), lost to Z (R3); B beat X, Y; C beat X, W. A, B, C on 2; B and C never met.
    const ms = [g(1, 'A', 'B', 'w'), g(1, 'C', 'X', 'w'), g(2, 'A', 'C', 'w'), g(2, 'B', 'X', 'w'), g(3, 'A', 'Z', 'b'), g(3, 'B', 'Y', 'w'), g(3, 'C', 'W', 'w')];
    expect(rankTeams(['A', 'B', 'C', 'X', 'Y', 'Z', 'W'], ms, ['head_to_head'], pts, swiss(3))[0]).toBe('A');
  });
  it('in a round robin a forfeit IS the direct encounter (15.2) — unchanged', () => {
    const ms = [wo(1, 'W', 'L', 'w'), g(1, 'P', 'Q', 'w'), g(2, 'W', 'P', 'd'), g(2, 'L', 'Q', 'w'), g(3, 'W', 'Q', 'd'), g(3, 'L', 'P', 'w')];
    expect(rankTeams(['W', 'L', 'P', 'Q'], ms, ['head_to_head', 'wins'], pts, preset).slice(0, 2)).toEqual(['W', 'L']);
  });
});

describe('BG-S6 · 15.2: with pre-set pairings a forfeit is a game like any other (Sonneborn-Berger, Koya)', () => {
  // round robin of 4: R1 A beats B by walkover, C–D ½; R2 C beats A (Black), B–D 1-0; R3 D beats A (Black), B–C 1-0.
  // A 1, B 2, C 1½, D 1½.
  const ms = [wo(1, 'A', 'B', 'w'), g(1, 'C', 'D', 'd'), g(2, 'A', 'C', 'b'), g(2, 'B', 'D', 'w'), g(3, 'A', 'D', 'b'), g(3, 'B', 'C', 'w')];
  const ids = ['A', 'B', 'C', 'D'];
  it('SB A = 1 × B 2 = 2 (the forfeit win counts B’s score, not a dummy)', () => {
    expect(value(ids, ms, 'sonneborn_berger', 'A', preset)).toBe(2);
  });
  it('Koya A = 1: the point against B (on 2 of 3, over half) counts', () => {
    expect(value(ids, ms, 'koya', 'A', preset)).toBe(1);
  });
  it('in a Swiss the same forfeit is an unplayed round: the dummy has A’s own score (1, under B’s 2) → SB 1 (16.4)', () => {
    expect(value(ids, ms, 'sonneborn_berger', 'A', swiss(3))).toBe(1);
  });
});

describe('fideExtraFor · which events read FIDE’s way', () => {
  it('a chess Swiss (its rounds, the withdrawn); a chess round robin / league / groups; not other sports or knockouts', () => {
    expect(fideExtraFor({ sportSlug: 'chess', format: 'swiss', swissRounds: 7, withdrawn: ['W'] })).toEqual({ pairing: 'swiss', rounds: 7, withdrawn: ['W'] });
    expect(fideExtraFor({ sportSlug: 'chess', format: 'swiss', swissRounds: null })).toEqual({ pairing: 'swiss', rounds: null, withdrawn: [] });
    for (const f of ['round_robin', 'league', 'groups_knockout']) expect(fideExtraFor({ sportSlug: 'chess', format: f })).toEqual({ pairing: 'preset' });
    expect(fideExtraFor({ sportSlug: 'chess', format: 'knockout' })).toBeNull();
    expect(fideExtraFor({ sportSlug: 'carrom', format: 'swiss', swissRounds: 6 })).toBeNull();
  });
});
