/**
 * Groups → knockout: no same-group rematch in the first knockout round.
 *
 * The qualifiers are seeded strongest-first by tier (every group winner, then
 * every runner-up, each tier ordered by points) and paired seed k against seed
 * (size + 1 − k). With two groups that pairs the better winner with the weaker
 * runner-up, and when that runner-up came from the winner's own group, the two
 * teams that had just played each other met again straight away (FORMATS,
 * 28 Sep, live). The comment on maybeSeedKnockout always promised
 * cross-pairing; this keeps that promise.
 *
 * A repair pass over the seeded round: where a match pairs two teams from one
 * group, its lower seed (the `b` side) is swapped with another match's lower
 * seed when that leaves both matches cross-group. The top seeds (`a` side) keep
 * their slots, so byes still fall on them. When no swap helps (for example one
 * group supplies every qualifier), the round is left as it was.
 */
export type Slot = { id: string; name: string } | null;

/**
 * How a bye moves to mend a clash: 'keepSlots' (E64 final 42, the default) — the clash's top seed keeps its slot with
 * the bye and its lower seed moves to the bye holder's slot; 'trade' (D-25 as first built, 30 Nov–1 Dec 2026) — the
 * clash's top seed and the holder trade slots. The same matches either way; only where they sit differs. 'trade' is
 * kept for a knockout whose first round was named at the draw (placeholders) before item 42 (L3 FC-N3), so its teams
 * land where those names said they would.
 */
export type ByeMove = 'keepSlots' | 'trade';

export function crossGroupFirstRound<T extends { a: Slot; b: Slot }>(
  round1: T[],
  groupOf: (teamId: string) => string | undefined,
  /** N-R7-S12: each team's seed (1 = best); a clash is repaired with the nearest lower seed first (a third swaps with a third). */
  seedOf?: (teamId: string) => number | undefined,
  byeMove: ByeMove = 'keepSlots',
): T[] {
  const out = round1.map((m) => ({ ...m }));
  const clash = (a: Slot, b: Slot) => !!a && !!b && groupOf(a.id) !== undefined && groupOf(a.id) === groupOf(b.id);
  const seed = (x: Slot) => (x && seedOf ? seedOf(x.id) ?? 0 : 0);
  for (let i = 0; i < out.length; i++) {
    if (!clash(out[i]!.a, out[i]!.b)) continue;
    const others = out.map((_, j) => j).filter((j) => j !== i);
    if (seedOf) others.sort((x, y) => Math.abs(seed(out[x]!.b) - seed(out[i]!.b)) - Math.abs(seed(out[y]!.b) - seed(out[i]!.b)) || x - y);
    for (const j of others) {
      if (!out[j]!.b) continue;
      if (!clash(out[i]!.a, out[j]!.b) && !clash(out[j]!.a, out[i]!.b)) {
        const tmp = out[i]!.b;
        out[i]!.b = out[j]!.b;
        out[j]!.b = tmp;
        break;
      }
    }
  }
  // E64 decisions D-25 (G2-004, Dipak 30 Nov 2026): a clash no swap of lower seeds can mend — typically after a
  // withdrawal, when the only other match is a bye (A1 v A2 while B1 has the bye) — is mended by moving the bye:
  // the clashing match's top seed takes the bye and the bye's holder plays the other team (A1 bye, B1 v A2). The
  // bye stays with a top seed: the lowest-seeded holder gives it up first, and only when that leaves both
  // matches clean. Nothing changes when no bye mends it. (L3 DA N1: the clash's two teams are of one group, so a
  // holder that clashes with one clashes with the other — giving the bye to the lower seed instead never helps.)
  // E64 final item 42 (Dipak, 1 Dec 2026; L3 DA N2): the move keeps the bracket's halves and quarters. The two
  // top seeds stay in their own slots — the clash's top seed keeps its slot, now a bye, and the clash's lower seed
  // moves to the bye holder's slot — so seeds 1 and 2 stay in opposite halves (they can meet only in the final) and
  // 1, 2, 3, 4 in four different quarters (no two before the semi-finals). Before, the clash's top seed moved into
  // the holder's slot and the holder into the clash's: seed 2 could land in seed 1's half, seed 3 in seed 1's
  // quarter. The matches drawn are the same as D-25's; only where they sit changed. Every `a` side (seeds 1 …
  // size/2 in the standard order, which holds every seed 1–4 in a bracket of 8 or more and 1–2 in one of 4) keeps
  // its slot through both passes, so keeping group mates apart never costs the seeds' separation here; if it ever
  // did (a top seed on a `b` side), group mates apart would come first — this pass never weighs the seeds.
  for (let i = 0; i < out.length; i++) {
    if (!clash(out[i]!.a, out[i]!.b)) continue;
    const plays = out[i]!.b;
    const byes = out.map((_, j) => j).filter((j) => j !== i && !!out[j]!.a && !out[j]!.b)
      .sort((x, y) => seed(out[y]!.a) - seed(out[x]!.a) || y - x); // the lowest-seeded bye holder first
    for (const j of byes) {
      if (clash(out[j]!.a, plays)) continue;
      if (byeMove === 'trade') { // as drawn before item 42: the top seed takes the holder's slot, the holder its
        const holder = out[j]!.a;
        out[j]!.a = out[i]!.a; out[i]!.a = holder;
        break;
      }
      out[j]!.b = plays; // the holder plays the clash's lower seed, in the holder's slot
      out[i]!.b = null; // the clash's top seed keeps its slot, now with the bye
      break;
    }
  }
  return out;
}

/** The standard bracket's slot order for seeds 1…size (1 v size, 1 and 2 in opposite halves). */
function slotOrder(size: number): number[] {
  let order = [1, 2];
  while (order.length < size) {
    const sum = order.length * 2 + 1;
    const next: number[] = [];
    for (const s of order) { next.push(s); next.push(sum - s); }
    order = next;
  }
  return order.slice(0, Math.max(size, 1));
}

/**
 * Stage 10 · TT2 · the seeds in order, the group stage's qualifiers placed so a
 * group's runner-up (and its third, …) lands in the other half — then quarter —
 * of the draw from its group-mates (ITTF / BWF: group winner and runner-up in
 * opposite halves). `fixed` go first (seeds straight into the knockout, then
 * anyone already placed); each tier (the winners, the runners-up, …) keeps its
 * seed numbers, only who takes which number within the tier changes. Best
 * effort when the groups can't all be kept apart. Any size.
 */
export function placeGroupTiersApart(fixed: string[], tiers: string[][], groupOf: (id: string) => string | undefined, size: number): string[] {
  const order = slotOrder(size);
  const posOfSeed = new Map(order.map((s, i) => [s, i])); // seed number → bracket position
  const regionOf = (seed: number, parts: number) => Math.floor((posOfSeed.get(seed) ?? 0) / (size / parts));
  const placed: Array<{ id: string; seed: number }> = fixed.map((id, i) => ({ id, seed: i + 1 }));
  const out = [...fixed];
  for (const tier of tiers) {
    const left = [...tier];
    for (let k = 0; k < tier.length; k++) {
      const seed = out.length + 1;
      // The candidate that shares the fewest regions (half, then quarter) with its group-mates already placed.
      const cost = (id: string) => {
        const g = groupOf(id);
        if (g === undefined) return 0;
        const mates = placed.filter((p) => groupOf(p.id) === g);
        let c = 0;
        for (const p of mates) {
          if (regionOf(p.seed, 2) === regionOf(seed, 2)) c += 100;
          if (size >= 8 && regionOf(p.seed, 4) === regionOf(seed, 4)) c += 1;
        }
        return c;
      };
      let best = 0;
      for (let i = 1; i < left.length; i++) if (cost(left[i]!) < cost(left[best]!)) best = i;
      const id = left.splice(best, 1)[0]!;
      out.push(id);
      placed.push({ id, seed });
    }
  }
  return out;
}
