/**
 * Stage 12 · CH2 · Swiss pairing the FIDE way (C.04.1 basic rules, C.04.3 the
 * Dutch system, revised 1 Feb 2026), for every sport that offers a Swiss.
 *
 * What it does, in FIDE's order of importance:
 * - Absolute: nobody meets the same opponent twice; nobody gets the pairing's
 *   bye twice (nor after a forfeit win); where the sport has colours, two
 *   players who both MUST have the same colour (colour difference beyond ±1, or
 *   the same colour the last two games) never meet — so nobody plays a colour
 *   three times running or reaches a difference of 3. Topscorers (over 50% of
 *   the possible points) are exempt when the last round is paired, as FIDE
 *   allows.
 * - The pairing's bye goes to the lowest-ranked eligible player whose leaving
 *   lets everyone else be paired.
 * - Score groups are paired from the top. Each bracket (the group plus anyone
 *   who floated down into it) makes as many pairs as it can while the rest of
 *   the field stays pairable; the rest float down to the next group.
 * - Within a bracket, the top half meets the bottom half by pairing number
 *   (the Dutch S1 v S2), with transpositions and exchanges tried in that order;
 *   among the pairings found, the best by FIDE's quality criteria is kept:
 *   fewest floaters → (last round, if asked) fewest same-club pairs → most
 *   colour preferences granted (absolute, then strong) → fewest players
 *   floating down (or up) two rounds running.
 * - Colours: both preferences granted; else the stronger one; else alternate
 *   from the last round they differed; else the higher-ranked player's; else
 *   the higher-ranked takes the initial colour on an odd pairing number.
 *
 * Feasibility ("can the rest still be paired?") is a maximum matching on the
 * compatibility graph (Edmonds' blossom), so a bracket never paints the field
 * into a corner. The search inside a bracket is bounded; on a pathological
 * field it keeps the best pairing found so far, which still meets every
 * absolute rule.
 *
 * Phase 4 scale fix 0b (12 Dec 2026): the scale run's 256- and 1000-player
 * events froze the server for 20 s to minutes — every node of the bracket
 * search ran a fresh O(n³) matching on the whole rest of the field (and again
 * for every number of pairs tried). The answers are unchanged (the same
 * pairings, exactly) but the work isn't: one matching per bracket is kept and
 * repaired as the search pairs two players (their old partners usually pair
 * each other, or swap with one pair; a full matching only when that fails,
 * after a cheap count of who must have one colour); a number of pairs the
 * bracket can't make, or that leaves those below unpairable on colours, isn't
 * searched; the matching starts greedy; compatibility is worked out once per
 * pair. dutchWork counts the work (tests hold it to a bound).
 */

export type DutchHistory = {
  /** Opponents met over the board (forfeits don't count as meetings). */
  opponents: Set<string>;
  /** Colours of games played, in order ('w' | 'b'); unplayed rounds are left out. */
  colours: Array<'w' | 'b'>;
  /** Had the pairing's bye, or won by forfeit (either bars a pairing bye). */
  noBye: boolean;
  /** Floated down / up in the previous round. */
  lastFloat: 'down' | 'up' | null;
};

export type DutchInput = {
  /** Everyone to pair this round, in pairing-number order (best seed first). */
  players: string[];
  points: Map<string, number>;
  history: Map<string, DutchHistory>;
  /** Pairing numbers (1 = top seed); defaults to the order of `players`. */
  tpn?: Map<string, number>;
  /** The sport has colours (chess). Elsewhere sides are only listed. */
  colours: boolean;
  /** The last round is being paired (topscorers' colour exemption; same-club avoidance). */
  lastRound: boolean;
  /** Points for a win (1 in chess), and rounds played so far, for "topscorer". */
  winPoints: number;
  roundsPlayed: number;
  /** Keep the same club / state apart in the last round (a quality criterion). */
  clubOf?: (id: string) => string | null;
  /** The colour board 1's top player takes when nothing else decides (default White). */
  initialColour?: 'w' | 'b';
};

export type DutchPair = { white: string; black: string };
export type DutchRound = { pairs: DutchPair[]; bye: string | null };

type Pref = { colour: 'w' | 'b' | null; strength: 0 | 1 | 2 | 3 }; // 3 absolute, 2 strong, 1 mild

export function colourPreference(h: DutchHistory | undefined): Pref {
  const cs = h?.colours ?? [];
  if (!cs.length) return { colour: null, strength: 0 };
  const diff = cs.filter((c) => c === 'w').length - cs.filter((c) => c === 'b').length;
  const last = cs[cs.length - 1]!;
  const twoSame = cs.length >= 2 && cs[cs.length - 2] === last;
  if (diff < -1 || (twoSame && last === 'b')) return { colour: 'w', strength: 3 };
  if (diff > 1 || (twoSame && last === 'w')) return { colour: 'b', strength: 3 };
  if (diff === -1) return { colour: 'w', strength: 2 };
  if (diff === 1) return { colour: 'b', strength: 2 };
  return { colour: last === 'w' ? 'b' : 'w', strength: 1 };
}

/**
 * P4 scale 0b: how much work pairing has done — the matchings' loop steps, the bracket searches'
 * nodes, and how many times a pair's compatibility was worked out from the rules — counts, not a clock, so a test can hold the
 * work to a bound on any machine.
 */
export const dutchWork = { steps: 0, rules: 0, nodes: 0 };

/** Edmonds' blossom: a maximum matching on a general graph (n ≤ a few hundred). Returns mate[] (−1 unmatched). */
export function maxMatching(n: number, adj: boolean[][]): number[] {
  return matchCore(n, (i, j) => adj[i]![j]!);
}

/** The matching itself, the graph read through `has` (P4 scale 0b: no n×n table built per call). */
function matchCore(n: number, has: (i: number, j: number) => boolean): number[] {
  const mate = new Array<number>(n).fill(-1);
  const p = new Array<number>(n);
  const base = new Array<number>(n);
  const used = new Array<boolean>(n);
  const blossom = new Array<boolean>(n);
  const q: number[] = [];
  const lca = (a0: number, b0: number): number => {
    const seen = new Array<boolean>(n).fill(false);
    let a = a0; let b = b0;
    for (;;) { a = base[a]!; seen[a] = true; if (mate[a] === -1) break; a = p[mate[a]!]!; }
    for (;;) { b = base[b]!; if (seen[b]) return b; b = p[mate[b]!]!; }
  };
  const markPath = (v0: number, b: number, child0: number) => {
    let v = v0; let child = child0;
    while (base[v] !== b) {
      blossom[base[v]!] = blossom[base[mate[v]!]!] = true;
      p[v] = child; child = mate[v]!; v = p[mate[v]!]!;
    }
  };
  const findPath = (root: number): number => {
    dutchWork.steps += n;
    used.fill(false); p.fill(-1);
    for (let i = 0; i < n; i++) base[i] = i;
    used[root] = true; q.length = 0; q.push(root);
    let qh = 0;
    while (qh < q.length) {
      const v = q[qh++]!;
      dutchWork.steps += n;
      for (let to = 0; to < n; to++) {
        if (base[v] === base[to] || mate[v] === to || !has(v, to)) continue;
        if (to === root || (mate[to] !== -1 && p[mate[to]!] !== -1)) {
          dutchWork.steps += 3 * n;
          const cur = lca(v, to);
          blossom.fill(false);
          markPath(v, cur, to); markPath(to, cur, v);
          for (let i = 0; i < n; i++) {
            if (blossom[base[i]!]) { base[i] = cur; if (!used[i]) { used[i] = true; q.push(i); } }
          }
        } else if (p[to] === -1) {
          p[to] = v;
          if (mate[to] === -1) return to;
          used[mate[to]!] = true; q.push(mate[to]!);
        }
      }
    }
    return -1;
  };
  // P4 scale 0b: a greedy start — the fewest-choices player first, with the partner of fewest
  // choices — then augmenting paths only from who's left. The size found is the maximum either way.
  {
    dutchWork.steps += 2 * n * n;
    const deg = new Array<number>(n).fill(0);
    for (let i = 0; i < n; i++) { let d = 0; for (let j = 0; j < n; j++) if (j !== i && has(i, j)) d++; deg[i] = d; }
    const order = Array.from({ length: n }, (_, i) => i).sort((x, y) => deg[x]! - deg[y]! || x - y);
    for (const i of order) {
      if (mate[i] !== -1) continue;
      let pick = -1;
      for (let j = 0; j < n; j++) if (j !== i && mate[j] === -1 && (pick === -1 || deg[j]! < deg[pick]!) && has(i, j)) pick = j;
      if (pick !== -1) { mate[i] = pick; mate[pick] = i; }
    }
  }
  for (let i = 0; i < n; i++) {
    if (mate[i] !== -1) continue;
    const v = findPath(i);
    if (v === -1) continue;
    let u = v;
    while (u !== -1) { const pv = p[u]!; const ppv = mate[pv]!; mate[u] = pv; mate[pv] = u; u = ppv; }
  }
  return mate;
}

/**
 * Pair a Swiss round (not round 1 — see dutchFirstRound). In the last round,
 * with clubs to keep apart, same-club pairs are first ruled out entirely
 * (AICF nationals' rule); only if the round can't be paired that way are
 * they allowed again (and then kept as few as possible).
 */
export function dutchRound(inp: DutchInput): DutchRound {
  if (inp.lastRound && inp.clubOf) {
    const strict = pairOnce(inp, true);
    if (!strict.relaxed) return strict.round;
  }
  return pairOnce(inp, false).round;
}

function pairOnce(inp: DutchInput, hardClub: boolean): { round: DutchRound; relaxed: boolean } {
  const tpn = inp.tpn ?? new Map(inp.players.map((id, i) => [id, i + 1]));
  const pts = (id: string) => inp.points.get(id) ?? 0;
  const hist = (id: string) => inp.history.get(id);
  const maxPts = inp.roundsPlayed * inp.winPoints;
  const topscorer = (id: string) => inp.lastRound && pts(id) * 2 > maxPts;
  const pref = new Map(inp.players.map((id) => [id, colourPreference(hist(id))]));

  // Audit #62: rules are relaxed one at a time, in FIDE's order — level 0 all
  // rules; level 1 colours dropped; level 2 rematches allowed too. (It used to
  // drop both at once, so a rematch could be chosen when colours alone would do.)
  // P4 scale 0b: each pair's answer is worked out once a level (a flat table by player index).
  const index = new Map(inp.players.map((id, i) => [id, i]));
  const np = inp.players.length;
  const memos: Uint8Array[] = []; // per level, made when first asked: 0 unknown, 1 yes, 2 no
  const memoOf = (level: number) => (memos[level] ??= new Uint8Array(np * np));
  const compatible = (a: string, b: string, level = 0): boolean => {
    const ia = index.get(a); const ib = index.get(b);
    if (ia == null || ib == null) return compatibleRaw(a, b, level);
    const m = memoOf(level); const k = ia * np + ib;
    if (m[k]) return m[k] === 1;
    const v = compatibleRaw(a, b, level);
    m[k] = v ? 1 : 2; m[ib * np + ia] = v ? 1 : 2;
    return v;
  };
  /** `ids`' compatibility by position, straight from the table. */
  const hasOf = (ids: string[], level: number) => {
    const g = ids.map((id) => index.get(id) ?? -1);
    const m = memoOf(level);
    return (i: number, j: number): boolean => {
      const gi = g[i]!; const gj = g[j]!;
      if (gi < 0 || gj < 0) return compatibleRaw(ids[i]!, ids[j]!, level);
      const v = m[gi * np + gj];
      return v ? v === 1 : compatible(ids[i]!, ids[j]!, level);
    };
  };
  function compatibleRaw(a: string, b: string, level: number): boolean {
    dutchWork.rules++;
    if (a === b) return false;
    if (level < 2 && hist(a)?.opponents.has(b)) return false;
    if (hardClub) { const ca = inp.clubOf!(a); if (ca && ca === inp.clubOf!(b)) return false; }
    if (level < 1 && inp.colours) {
      const pa = pref.get(a)!; const pb = pref.get(b)!;
      if (pa.strength === 3 && pb.strength === 3 && pa.colour === pb.colour && !(topscorer(a) || topscorer(b))) return false;
    }
    return true;
  }
  /** The colour a player MUST have (absolute preference, not a topscorer), else null. */
  const mustHave = (id: string): 'w' | 'b' | null => { const pr = pref.get(id)!; return pr.strength === 3 && !topscorer(id) ? pr.colour : null; };
  /** A perfect matching of `ids` (each id to its partner), or null when there's none. */
  const matchingOf = (ids: string[], level: number): Map<string, string> | null => {
    if (ids.length % 2 === 1) return null;
    const mate = matchCore(ids.length, hasOf(ids, level));
    if (!mate.every((m) => m !== -1)) return null;
    return new Map(ids.map((id, i) => [id, ids[mate[i]!]!]));
  };
  const feasible = (ids: string[], level = 0): boolean => matchingOf(ids, level) !== null;

  // Ranking: points, then pairing number.
  const ranked = inp.players.slice().sort((a, b) => pts(b) - pts(a) || tpn.get(a)! - tpn.get(b)!);

  // The pairing's bye: the lowest-ranked eligible player whose leaving lets the rest pair.
  let bye: string | null = null;
  let pool = ranked;
  if (ranked.length % 2 === 1) {
    const order = ranked.slice().reverse();
    const eligible = order.filter((id) => !hist(id)?.noBye);
    for (const c of [...eligible, ...order.filter((id) => !eligible.includes(id))]) {
      const rest = ranked.filter((id) => id !== c);
      if (feasible(rest)) { bye = c; pool = rest; break; }
    }
    if (bye == null) { bye = eligible[0] ?? order[0]!; pool = ranked.filter((id) => id !== bye); }
  }
  // If nothing pairs without a repeat or a colour clash (a tiny field late on), relax in FIDE's order:
  // colours first, then repeats — the round is still made.
  const level = feasible(pool, 0) ? 0 : feasible(pool, 1) ? 1 : 2;
  const relaxed = level > 0;

  const groups: string[][] = [];
  for (const id of pool) {
    const g = groups[groups.length - 1];
    if (g && pts(g[0]!) === pts(id)) g.push(id); else groups.push([id]);
  }

  const pairs: Array<[string, string]> = [];
  let carry: string[] = [];
  for (let gi = 0; gi < groups.length; gi++) {
    const residents = groups[gi]!;
    const bracket = [...carry, ...residents];
    const lower = groups.slice(gi + 1).flat();
    const isLast = gi === groups.length - 1;
    const best = pairBracket(bracket, carry, lower, isLast);
    pairs.push(...best.pairs);
    carry = best.left;
  }
  if (carry.length) {
    // Shouldn't happen (the last bracket pairs everyone); pair the leftovers as they come.
    for (let i = 0; i + 1 < carry.length; i += 2) pairs.push([carry[i]!, carry[i + 1]!]);
  }
  return { round: { bye, pairs: pairs.map(([a, b]) => colourPair(a, b)) }, relaxed };

  function pairBracket(bracket: string[], mdps: string[], lower: string[], isLast: boolean): { pairs: Array<[string, string]>; left: string[] } {
    const ok = (a: string, b: string) => compatible(a, b, level);
    const n = bracket.length;
    // P4 scale 0b: one perfect matching of everyone still to pair (this bracket and below) proves the
    // rest pairable; the search repairs it as it pairs (null: level 2 needs none — everything pairs).
    const rest = level === 2 ? null : matchingOf([...bracket, ...lower], level);
    // Nothing pairs here or below: no number of pairs is possible (each search would refuse at its root).
    if (level !== 2 && !rest) return { pairs: [], left: bracket };
    // More pairs than the bracket can make among itself (151 who must have Black and 54 others make
    // at most 54), or than leave enough players to meet those below who must have one colour: not
    // searched (each such search would come back empty, after its whole node budget).
    const most = colourCap(bracket, lower);
    // Most pairs first; the last bracket must pair everyone.
    for (let want = Math.min(Math.floor(n / 2), most); want >= 0; want--) {
      if (isLast && want * 2 !== n) continue;
      const found = searchBracket(bracket, mdps, want, ok, rest);
      if (found) return found;
    }
    return { pairs: [], left: bracket };
  }

  /**
   * P4 scale 0b: players who MUST have one colour (absolute, not a topscorer) can't meet each other
   * while colours count (level 0): a pair holds at most one of them, so the bracket makes at most
   * (bracket − them) pairs; and in any pairing at most half of a group is them. `want` pairs in
   * the bracket take at most one of them each (two never meet), so the rest — the bracket's unpaired
   * and everyone below — still holds (those below + max(0, those in the bracket − want)) of them, in
   * (bracket + below − 2·want) players. The most pairs that leaves room for them (∞ when colours
   * don't count). Exact as a bound: a search for more could only come back empty.
   */
  function colourCap(bracket: string[], lower: string[]): number {
    if (!(level < 1 && inp.colours)) return Infinity;
    const B = bracket.length; const L = lower.length;
    let cap = Math.floor(B / 2);
    for (const c of ['w', 'b'] as const) {
      const inB = bracket.filter((id) => mustHave(id) === c).length;
      const inL = lower.filter((id) => mustHave(id) === c).length;
      cap = Math.min(cap, B - inB);
      while (cap >= 0 && 2 * (inL + Math.max(0, inB - cap)) > B + L - 2 * cap) cap--;
    }
    return cap;
  }

  /**
   * P4 scale 0b: `a` and `b` are paired — keep `mate` a perfect matching of the rest without them
   * (exact: true when one exists). Their partners usually pair each other, or swap into one pair;
   * else a full matching decides. Returns how to put `mate` back, or null (not pairable; unchanged).
   */
  function dropPair(mate: Map<string, string>, a: string, b: string, ok: (x: string, y: string) => boolean): (() => void) | null {
    const a2 = mate.get(a)!; const b2 = mate.get(b)!;
    const link = (x: string, y: string) => { mate.set(x, y); mate.set(y, x); };
    if (a2 === b) { mate.delete(a); mate.delete(b); return () => link(a, b); }
    mate.delete(a); mate.delete(b); mate.delete(a2); mate.delete(b2);
    const restore = () => { link(a, a2); link(b, b2); };
    if (ok(a2, b2)) { link(a2, b2); return () => { mate.delete(a2); mate.delete(b2); restore(); }; }
    for (const [x, y] of mate) {
      if (ok(a2, x) && ok(y, b2)) { link(a2, x); link(y, b2); return () => { link(x, y); mate.delete(a2); mate.delete(b2); restore(); }; }
    }
    const ids = [...mate.keys(), a2, b2];
    // More than half of them must have one colour: they can't all be paired (exact, and cheap — a
    // search that pairs too many others leaves this on every node it tries).
    if (level < 1 && inp.colours) {
      for (const c of ['w', 'b'] as const) if (2 * ids.filter((id) => mustHave(id) === c).length > ids.length) { restore(); return null; }
    }
    const m = matchingOf(ids, level);
    if (!m) { restore(); return null; }
    restore();
    const before = new Map(mate);
    mate.clear();
    for (const [x, y] of m) mate.set(x, y);
    return () => { mate.clear(); for (const [x, y] of before) mate.set(x, y); };
  }

  function searchBracket(bracket: string[], mdps: string[], want: number, ok: (a: string, b: string) => boolean, rest: Map<string, string> | null): { pairs: Array<[string, string]>; left: string[] } | null {
    // S1 = the top `want` players (MDPs first, as ranked), S2 the rest — Dutch order.
    const s1 = bracket.slice(0, want);
    const s2 = bracket.slice(want);
    let best: { pairs: Array<[string, string]>; left: string[]; q: number[] } | null = null;
    let tries = 0;
    const LIMIT = 400;
    const quality = (ps: Array<[string, string]>, left: string[]): number[] => {
      const sameClub = inp.lastRound && inp.clubOf ? ps.filter(([a, b]) => { const ca = inp.clubOf!(a); return !!ca && ca === inp.clubOf!(b); }).length : 0;
      let absMiss = 0; let strongMiss = 0; let mildMiss = 0;
      if (inp.colours) {
        for (const [a, b] of ps) {
          const c = colourPair(a, b);
          for (const [id, got] of [[c.white, 'w'], [c.black, 'b']] as const) {
            const pr = pref.get(id)!;
            if (pr.colour && pr.colour !== got) { if (pr.strength === 3) absMiss++; else if (pr.strength === 2) strongMiss++; else mildMiss++; }
          }
        }
      }
      // Floaters down again (left now, floated down last round) and up again (an MDP's opponent floated up last round).
      const downAgain = left.filter((id) => hist(id)?.lastFloat === 'down').length;
      const upAgain = ps.filter(([a, b]) => mdps.includes(a) && hist(b)?.lastFloat === 'up').length;
      // Score difference of MDP pairings (pair an MDP with the highest resident possible).
      const mdpGap = ps.reduce((sum, [a, b]) => sum + Math.abs(pts(a) - pts(b)), 0);
      // N-R7-S109 · FIDE C.04.3 C.7: the same number float down either way, so float the lowest scores
      // (highest first) — a 2-pointer left alone met a 0 two groups down while it could meet a 1.
      const floatPts = left.map(pts).sort((x, y) => y - x);
      return [sameClub, ...floatPts, mdpGap, absMiss, strongMiss, downAgain, upAgain, mildMiss];
    };
    const better = (x: number[], y: number[]) => { for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i]! < y[i]!; return false; };

    // Backtracking in Dutch order: the highest unpaired player is paired next. An S1 player
    // tries S2 from its own position onwards (transpositions), then the rest of S2, then
    // (exchanges) the lower S1 players; an S2 player the players below it. As a last resort
    // the player is left to float down (when fewer than all can pair here).
    const used = new Set<string>();
    const floated = new Set<string>();
    const cur: Array<[string, string]> = [];
    let nodes = 0;
    const s1Index = new Map(s1.map((id, k) => [id, k]));
    // Everyone not yet paired or floated must still be pairable — here or below: `rest` is kept a
    // perfect matching of them (checked as each pair is made; floating someone changes nobody's rest).
    const rec = (paired?: [string, string]): boolean => {
      if (tries > LIMIT || nodes > LIMIT * 10) return true;
      nodes++; dutchWork.nodes++;
      const undo = paired && rest ? dropPair(rest, paired[0], paired[1], ok) : null;
      if (paired && rest && !undo) return false;
      try { return step(); } finally { undo?.(); }
    };
    const step = (): boolean => {
      if (cur.length === want) {
        tries++;
        const left = bracket.filter((id) => !used.has(id));
        const q = quality(cur, left);
        if (!best || better(q, best.q)) best = { pairs: cur.slice(), left, q };
        // perfect: stop — every count 0 and the floaters are the bracket's lowest scores (N-R7-S109)
        const low = bracket.map(pts).sort((x, y) => x - y).slice(0, left.length).sort((x, y) => y - x);
        return q.every((v, i) => (i >= 1 && i <= left.length ? v === low[i - 1] : v === 0));
      }
      const a = bracket.find((id) => !used.has(id) && !floated.has(id));
      if (!a) return false;
      const k = s1Index.get(a);
      const order = k != null
        ? [...s2.slice(k), ...s2.slice(0, k), ...s1.slice(k + 1)]
        : bracket.slice(bracket.indexOf(a) + 1);
      for (const b of order) {
        if (used.has(b) || floated.has(b) || !ok(a, b)) continue;
        used.add(a); used.add(b); cur.push([a, b]);
        const stop = rec([a, b]);
        cur.pop(); used.delete(a); used.delete(b);
        if (stop) return true;
      }
      // Float `a` down instead (only while enough players remain to make the pairs wanted).
      const free = bracket.filter((id) => !used.has(id) && !floated.has(id)).length - 1;
      if (free >= 2 * (want - cur.length)) {
        floated.add(a);
        const stop = rec();
        floated.delete(a);
        if (stop) return true;
      }
      return false;
    };
    rec();
    // S1 members paired to each other (exchanges) can leave fewer than `want` pairs: count them.
    if (!best) return null;
    const b = best as { pairs: Array<[string, string]>; left: string[] };
    if (b.pairs.length !== want) return null;
    return { pairs: b.pairs, left: b.left };
  }

  function colourPair(a: string, b: string): DutchPair {
    if (!inp.colours) return tpn.get(a)! <= tpn.get(b)! ? { white: a, black: b } : { white: b, black: a };
    const pa = pref.get(a)!; const pb = pref.get(b)!;
    const higher = pts(a) > pts(b) || (pts(a) === pts(b) && tpn.get(a)! < tpn.get(b)!) ? a : b;
    const give = (whiteId: string): DutchPair => (whiteId === a ? { white: a, black: b } : { white: b, black: a });
    // E.1 both granted.
    if (pa.colour && pb.colour && pa.colour !== pb.colour) return give(pa.colour === 'w' ? a : b);
    if (pa.colour && !pb.colour) return give(pa.colour === 'w' ? a : b);
    if (pb.colour && !pa.colour) return give(pb.colour === 'w' ? b : a);
    if (pa.colour && pb.colour) {
      // E.2 the stronger preference (two absolutes: the wider colour difference).
      if (pa.strength !== pb.strength) return give((pa.strength > pb.strength ? pa : pb).colour === 'w' ? (pa.strength > pb.strength ? a : b) : (pa.strength > pb.strength ? b : a));
      if (pa.strength === 3) {
        const d = (id: string) => { const cs = hist(id)?.colours ?? []; return Math.abs(cs.filter((c) => c === 'w').length - cs.filter((c) => c === 'b').length); };
        if (d(a) !== d(b)) { const s = d(a) > d(b) ? a : b; return give(pref.get(s)!.colour === 'w' ? s : (s === a ? b : a)); }
      }
      // E.3 alternate from the most recent round their colours differed.
      const ca = hist(a)?.colours ?? []; const cb = hist(b)?.colours ?? [];
      for (let k = 1; k <= Math.min(ca.length, cb.length); k++) {
        const x = ca[ca.length - k]!; const y = cb[cb.length - k]!;
        if (x !== y) return give(x === 'b' ? a : b);
      }
      // E.4 the higher-ranked player's preference.
      return give(pref.get(higher)!.colour === 'w' ? higher : (higher === a ? b : a));
    }
    // E.5 nobody has a preference: the higher-ranked takes the initial colour on an odd pairing number.
    const init = inp.initialColour ?? 'w';
    const takesInit = tpn.get(higher)! % 2 === 1;
    const higherWhite = (init === 'w') === takesInit;
    return give(higherWhite ? higher : (higher === a ? b : a));
  }
}

/** Round 1: top half v bottom half by pairing number; board 1's top player takes the initial colour, alternating down the boards. */
export function dutchFirstRound(players: string[], colours: boolean, initialColour: 'w' | 'b' = 'w'): DutchRound {
  const ps = players.slice();
  let bye: string | null = null;
  if (ps.length % 2 === 1) bye = ps.pop()!;
  const half = ps.length / 2;
  const pairs: DutchPair[] = [];
  for (let i = 0; i < half; i++) {
    const top = ps[i]!; const bottom = ps[i + half]!;
    const topWhite = !colours || ((i % 2 === 0) === (initialColour === 'w'));
    pairs.push(topWhite ? { white: top, black: bottom } : { white: bottom, black: top });
  }
  return { pairs, bye };
}

/**
 * Each player's history from the games so far (side A White). `games` are in
 * round order; byes and forfeits are unplayed (no colour, no meeting); a
 * pairing bye or a forfeit win bars another pairing bye. Floats: a player
 * paired with someone on fewer points floated down that round (and the other
 * up); the pairing bye counts as floating down.
 */
export function dutchHistory(
  players: string[],
  games: Array<{ round: number; white: string | null; black: string | null; bye?: boolean; byeKind?: string | null; forfeit?: boolean; winner?: string | null }>,
  pointsBefore: (id: string, round: number) => number,
): Map<string, DutchHistory> {
  const h = new Map<string, DutchHistory>(players.map((id) => [id, { opponents: new Set(), colours: [], noBye: false, lastFloat: null }]));
  const lastRound = Math.max(0, ...games.map((g) => g.round));
  const sorted = games.slice().sort((x, y) => x.round - y.round);
  for (const g of sorted) {
    if (g.bye) {
      const x = g.white ? h.get(g.white) : null;
      // The pairing's own bye (no kind) bars another; a bye asked for doesn't.
      if (x && !g.byeKind) { x.noBye = true; if (g.round === lastRound) x.lastFloat = 'down'; }
      continue;
    }
    if (!g.white || !g.black) continue;
    const w = h.get(g.white); const b = h.get(g.black);
    if (g.forfeit) {
      if (g.winner && h.get(g.winner)) h.get(g.winner)!.noBye = true;
      continue;
    }
    w?.opponents.add(g.black); b?.opponents.add(g.white);
    w?.colours.push('w'); b?.colours.push('b');
    if (g.round === lastRound) {
      const pw = pointsBefore(g.white, g.round); const pb = pointsBefore(g.black, g.round);
      if (w && b && pw !== pb) {
        (pw > pb ? w : b).lastFloat = 'down';
        (pw > pb ? b : w).lastFloat = 'up';
      }
    }
  }
  return h;
}
