/**
 * CR-9 B (Dipak, 4 Dec 2026; built 11 Dec 2026) · what a carrom match's board results hold besides the score: slams
 * (Stage 13 · CR6: White — break to finish; Black — all the rest in the first turn) and queens covered (the board's
 * winner covered the queen), per side. One count for the rollup (the match summary) and for the leaderboards' read of a
 * match finished before the summary kept them.
 */
type Ev = { event_type: string; payload?: unknown };
type Side = 'A' | 'B';
export type CarromBoardCounts = { slams: Record<Side, number>; slamKinds: Record<Side, { white: number; black: number }>; queens: Record<Side, number> };

export function carromBoardCounts(events: ReadonlyArray<Ev>): CarromBoardCounts {
  const out: CarromBoardCounts = { slams: { A: 0, B: 0 }, slamKinds: { A: { white: 0, black: 0 }, B: { white: 0, black: 0 } }, queens: { A: 0, B: 0 } };
  for (const e of events) {
    const p = (e.payload ?? {}) as { kind?: unknown; team_side?: unknown; slam?: unknown; queen?: unknown };
    if (e.event_type !== 'score' || p.kind !== 'board') continue;
    const side: Side = p.team_side === 'B' ? 'B' : 'A'; // as the rollup reads a side
    if (p.slam === 'white' || p.slam === 'black') { out.slams[side] += 1; out.slamKinds[side][p.slam] += 1; }
    if (p.queen === true) out.queens[side] += 1;
  }
  return out;
}
