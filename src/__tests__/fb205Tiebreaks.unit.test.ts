/**
 * FB-205 (football kit, 8 Dec 2026) · football's tie-break orders — "Head-to-head first" (the standard), "Goal difference first", "FIFA"
 * (fair play last) and "UEFA" (between the tied, ranked again) — on 2-way and 3-way ties (`standings.ts`). The expected order comes from a
 * second model (the same rules written as a recursive re-rank over plain tables) on random results, plus named hand cases.
 */
import { rankTeams, type GMatch } from '../utils/standings';
import { tiebreakPresetsFor } from '../utils/tournamentSettings';

const rng = (seed: number) => () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
const mt = (a: string, b: string, sa: number, sb: number): GMatch => ({ team_a_id: a, team_b_id: b, winner_team_id: sa > sb ? a : sb > sa ? b : null, status: 'completed', score_summary: { team_a_score: sa, team_b_score: sb } });
const preset = (key: string) => tiebreakPresetsFor('football').find((p) => p.key === key)!.order as string[];

describe('the presets are the orders football promises', () => {
  test('keys, labels and orders', () => {
    const ps = tiebreakPresetsFor('football');
    expect(ps.map((p) => [p.key, p.label])).toEqual([
      ['default', 'Head-to-head first'], ['local', 'Goal difference first'], ['fifa', 'FIFA (between them first, then overall, fair play)'], ['uefa', 'UEFA (goals between them first)'],
    ]);
    expect(preset('default')).toEqual(['head_to_head', 'score_diff', 'score_scored']);
    expect(preset('local')).toEqual(['score_diff', 'score_scored', 'head_to_head']);
    expect(preset('fifa')).toEqual(['head_to_head', 'h2h_score_diff', 'h2h_score_scored', 'score_diff', 'score_scored', 'fair_play']);
    expect(preset('uefa')).toEqual(['head_to_head', 'h2h_score_diff', 'h2h_score_scored', 'score_diff', 'score_scored']);
  });
});

describe('hand cases', () => {
  // X beat Y 1–0 and drew Z 0–0 (4 points); Y beat Z 5–0 (3 points, +1 from the organiser = 4). Level on points; X won between them, Y has the better goal difference.
  const two = [mt('X', 'Y', 1, 0), mt('X', 'Z', 0, 0), mt('Y', 'Z', 5, 0)];
  const adj = { adjust: new Map([['Y', 1]]) };
  test('2-way tie: head-to-head first puts X above Y; goal difference first puts Y above X', () => {
    expect(rankTeams(['X', 'Y', 'Z'], two, preset('default'), undefined, adj)).toEqual(['X', 'Y', 'Z']);
    expect(rankTeams(['X', 'Y', 'Z'], two, preset('local'), undefined, adj)).toEqual(['Y', 'X', 'Z']);
    expect(rankTeams(['X', 'Y', 'Z'], two, preset('fifa'), undefined, adj)).toEqual(['X', 'Y', 'Z']);
    expect(rankTeams(['X', 'Y', 'Z'], two, preset('uefa'), undefined, adj)).toEqual(['X', 'Y', 'Z']);
  });
  // Audit R1-1 (9 Dec 2026) · FIFA World Cup 2026 Regulations Art. 13: among the tied, points, then GOAL DIFFERENCE and GOALS
  // IN THE MATCHES BETWEEN THEM, before overall goal difference. A beat B 3–0, B beat C 1–0, C beat A 1–0 (3 points each between
  // them); each beat D: A 1–0, B 5–0, C 2–0. Between them: A +2, C 0, B −2 → A C B D. Overall: A +3, B +3, C +2 → A B C D (the old order).
  test('FIFA: goal difference between the tied comes before overall goal difference (Art. 13)', () => {
    const ms = [mt('A', 'B', 3, 0), mt('B', 'C', 1, 0), mt('C', 'A', 1, 0), mt('A', 'D', 1, 0), mt('B', 'D', 5, 0), mt('C', 'D', 2, 0)];
    expect(rankTeams(['A', 'B', 'C', 'D'], ms, preset('fifa'), undefined, { fairPlay: new Map() })).toEqual(['A', 'C', 'B', 'D']);
    expect(rankTeams(['A', 'B', 'C', 'D'], ms, preset('uefa'))).toEqual(['A', 'C', 'B', 'D']);
    expect(rankTeams(['A', 'B', 'C', 'D'], ms, preset('default'))).toEqual(['A', 'B', 'C', 'D']); // head-to-head points, then OVERALL
    // level between them on points and goal difference, split by goals between them: A beat B 2–1, B beat C 3–2, C beat A 1–0;
    const g = [mt('A', 'B', 2, 1), mt('B', 'C', 3, 2), mt('C', 'A', 1, 0), mt('A', 'D', 9, 0), mt('B', 'D', 1, 0), mt('C', 'D', 1, 0)];
    // between them: A 2–2, B 4–4, C 3–3 → goals B 4, C 3, A 2 → B C A (overall goal difference would put A first: +9)
    expect(rankTeams(['A', 'B', 'C', 'D'], g, preset('fifa'), undefined, { fairPlay: new Map() })).toEqual(['B', 'C', 'A', 'D']);
  });
  test('FIFA: level on everything → the fair-play points decide (less is worse)', () => {
    const ms = [mt('X', 'Y', 1, 1)];
    expect(rankTeams(['X', 'Y'], ms, preset('fifa'), undefined, { fairPlay: new Map([['X', -3], ['Y', -1]]) })).toEqual(['Y', 'X']);
    expect(rankTeams(['X', 'Y'], ms, preset('fifa'), undefined, { fairPlay: new Map([['X', 0], ['Y', -1]]) })).toEqual(['X', 'Y']);
    expect(rankTeams(['Y', 'X'], ms, preset('fifa'), undefined, { fairPlay: new Map() })).toEqual(['X', 'Y']); // nothing separates: the team id
    expect(rankTeams(['X', 'Y'], ms, preset('fifa'), undefined, { fairPlay: new Map([['X', -3], ['Y', -1]]), lots: [] })).toEqual(['Y', 'X']);
  });
});

/** the second model: points, then the order's steps; a still-tied group is ranked again from the top among themselves */
type Row = { id: string; pts: number; gd: number; gf: number };
function table(ids: string[], ms: GMatch[]): Map<string, Row> {
  const t = new Map(ids.map((id) => [id, { id, pts: 0, gd: 0, gf: 0 }]));
  for (const m of ms) {
    const a = t.get(m.team_a_id!); const b = t.get(m.team_b_id!); if (!a || !b) continue;
    const sa = m.score_summary.team_a_score as number; const sb = m.score_summary.team_b_score as number;
    a.gf += sa; b.gf += sb; a.gd += sa - sb; b.gd += sb - sa;
    if (sa > sb) a.pts += 3; else if (sb > sa) b.pts += 3; else { a.pts++; b.pts++; }
  }
  return t;
}
function model(ids: string[], all: GMatch[], steps: string[], fair: Map<string, number>): string[] {
  const overall = table(ids, all);
  const keyOf = (step: string, group: string[]): Map<string, number> => {
    const within = table(group, all.filter((m) => group.includes(m.team_a_id!) && group.includes(m.team_b_id!)));
    const g = (id: string) => within.get(id)!; const o = (id: string) => overall.get(id)!;
    const f: Record<string, (id: string) => number> = {
      points: (id) => o(id).pts, head_to_head: (id) => g(id).pts, h2h_score_diff: (id) => g(id).gd, h2h_score_scored: (id) => g(id).gf,
      score_diff: (id) => o(id).gd, score_scored: (id) => o(id).gf, fair_play: (id) => fair.get(id) ?? 0,
    };
    return new Map(group.map((id) => [id, f[step]!(id)]));
  };
  const order = ['points', ...steps];
  const rank = (group: string[], from: number): string[] => {
    if (group.length < 2) return group;
    if (from >= order.length) return [...group].sort();
    const k = keyOf(order[from]!, group);
    const levels = [...new Set(group.map((id) => k.get(id)!))].sort((x, y) => y - x);
    if (levels.length === 1) return rank(group, from + 1);
    return levels.flatMap((v) => rank(group.filter((id) => k.get(id) === v), 0));
  };
  return rank(ids, 0);
}

test.each(['default', 'local', 'fifa', 'uefa'])('random tables · %s equals the model', (key) => {
  const r = rng(205 + key.length);
  let ties3 = 0;
  for (let n = 0; n < 250; n++) {
    const size = 3 + Math.floor(r() * 3);
    const ids = Array.from({ length: size }, (_, i) => String.fromCharCode(65 + i));
    const ms: GMatch[] = [];
    for (let i = 0; i < size; i++) for (let j = i + 1; j < size; j++) if (r() < 0.9) ms.push(mt(ids[i]!, ids[j]!, Math.floor(r() * 3), Math.floor(r() * 3)));
    const fair = new Map(ids.map((id) => [id, -Math.floor(r() * 4)]));
    const steps = preset(key);
    const want = model(ids, ms, steps, fair);
    const got = rankTeams(ids, ms, steps, undefined, { fairPlay: fair });
    expect(got).toEqual(want);
    const pts = table(ids, ms); const top = Math.max(...[...pts.values()].map((x) => x.pts));
    if ([...pts.values()].filter((x) => x.pts === top).length >= 3) ties3++;
  }
  expect(ties3).toBeGreaterThan(5); // the run really contains 3-way ties
});
