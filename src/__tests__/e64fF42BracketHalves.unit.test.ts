/**
 * E64 final gaps · item 42 (Dipak, 1 Dec 2026: CHANGE). When a bye moves to keep group mates apart in knockout
 * round 1 (D-25), the top seeds stay apart too: seeds 1 and 2 can only meet in the final (opposite halves, any
 * bracket of 4 or more); in a bracket of 8 or more seeds 1, 2, 3 and 4 sit in four different quarters, so 1 / 3 and
 * 2 / 4 can't meet before the semi-finals. D-25's guarantees stay: no round-1 match between two teams of one group
 * (where a swap or a bye move can mend it) and the byes with the top seeds (the lowest-seeded holder gives its bye up
 * first). L3 DA N2: before, the clash's top seed moved into the bye holder's slot, so seed 2 could land in seed 1's
 * half and seed 3 in seed 1's quarter.
 */
import { crossGroupFirstRound, placeGroupTiersApart, type Slot } from '../utils/koFirstRound';

type M = { a: Slot; b: Slot };
const t = (id: string) => ({ id, name: id });

/** The standard bracket's slot order (1 v size, 1 and 2 in opposite halves), as the controller's seedSlotOrder. */
function order(size: number): number[] {
  let o = [1, 2];
  while (o.length < size) { const sum = o.length * 2 + 1; o = o.flatMap((s) => [s, sum - s]); }
  return o.slice(0, size);
}
/** The controller's seededRound1: seeds strongest first into the standard slots; a missing seed is a bye. */
function seeded(ids: string[], size: number): M[] {
  const slots = order(size).map((n) => (ids[n - 1] ? t(ids[n - 1]!) : null));
  return Array.from({ length: size / 2 }, (_, m) => ({ a: slots[2 * m] ?? null, b: slots[2 * m + 1] ?? null }));
}
const nextPow2 = (n: number) => { let s = 2; while (s < n) s *= 2; return s; };

/** Every guarantee, asserted on one drawn round. `ids` = the seeds strongest first. */
function checkAll(out: M[], ids: string[], groupOf: (id: string) => string | undefined, size: number) {
  const seedOf = new Map(ids.map((id, i) => [id, i + 1]));
  const placed = out.flatMap((m) => [m.a?.id, m.b?.id]).filter((x): x is string => !!x);
  // every team exactly once; as many byes as the bracket has empty places
  expect([...placed].sort()).toEqual([...ids].sort());
  expect(out.filter((m) => !!m.a !== !!m.b)).toHaveLength(size - ids.length);
  // the seeds: which match (bracket position) each of 1–4 sits in
  const matchOf = (seed: number) => out.findIndex((m) => (m.a && seedOf.get(m.a.id) === seed) || (m.b && seedOf.get(m.b.id) === seed));
  const region = (seed: number, parts: number) => Math.floor(matchOf(seed) / (out.length / parts));
  if (size >= 4 && ids.length >= 2) expect(region(1, 2)).not.toBe(region(2, 2)); // 1 and 2 meet only in the final
  if (size >= 8) {
    const quarters = [1, 2, 3, 4].filter((s) => s <= ids.length).map((s) => region(s, 4));
    expect(new Set(quarters).size).toBe(quarters.length); // 1, 2, 3, 4 in four different quarters
  }
  // byes stay with the top seeds: a team outside the top (size − n) seeds holds a bye only when the plain seeded
  // round pairs it with a group mate, and no more byes leave the top seeds than there are such clashes
  const nByes = size - ids.length;
  const clashes = seeded(ids, size).filter((m) => m.a && m.b && groupOf(m.a.id) !== undefined && groupOf(m.a.id) === groupOf(m.b.id)).length;
  const holders = out.filter((m) => !!m.a !== !!m.b).map((m) => (m.a ?? m.b)!.id);
  expect(holders.filter((h) => (seedOf.get(h) ?? 0) > nByes).length).toBeLessThanOrEqual(clashes);
}
const sameGroup = (out: M[], groupOf: (id: string) => string | undefined) =>
  out.filter((m) => m.a && m.b && groupOf(m.a.id) !== undefined && groupOf(m.a.id) === groupOf(m.b.id));

describe('item 42 · a moved bye keeps the top seeds apart', () => {
  test('8 teams, group C sends 3 (3, 4, 5): the bye moves to seed 4 and seeds 1 and 2 stay in opposite halves', () => {
    // Seeds: x1 (1, group X), y1 (2, Y), c1 c2 c3 (3, 4, 5, all group C — X and Y lost teams to withdrawals).
    // Plain seeding: x1 bye | c2 v c3 | y1 bye | c1 bye. c1 can't take c3 (same group), so y1 gives its bye up.
    const ids = ['x1', 'y1', 'c1', 'c2', 'c3'];
    const grp = (id: string) => id[0]!.toUpperCase();
    const seedOf = (id: string) => ids.indexOf(id) + 1;
    const out = crossGroupFirstRound(seeded(ids, 8), grp, seedOf);
    expect(sameGroup(out, grp)).toHaveLength(0);
    checkAll(out, ids, grp, 8);
    // the top seeds keep their slots: x1 first match, c2 (now a bye) second, y1 (now v c3) third, c1 fourth
    expect(out.map((m) => [m.a?.id ?? null, m.b?.id ?? null])).toEqual([['x1', null], ['c2', null], ['y1', 'c3'], ['c1', null]]);
  });

  test('8 teams, 3 groups, top 3 (B and C down to one team after withdrawals): L3 N2 — seed 3 gives its bye to seed 4 and keeps its own half', () => {
    // Seeds: the winners a1 b1 c1 (1–3), then A's runner-up and third a2, a3 (4, 5). Plain seeding:
    // a1 bye | a2 v a3 | (2) bye | (3) bye — group mates; the lowest-seeded bye holder (3) gives its bye up.
    const grp = (id: string) => id[0]!;
    const ids = placeGroupTiersApart([], [['a1', 'b1', 'c1'], ['a2'], ['a3']], grp, 8);
    const seedOf = (id: string) => ids.indexOf(id) + 1;
    const out = crossGroupFirstRound(seeded(ids, 8), grp, seedOf);
    expect(sameGroup(out, grp)).toHaveLength(0);
    checkAll(out, ids, grp, 8);
    // the standard halves: seeds 1 and 4 top, 2 and 3 bottom
    const half = (s: number) => Math.floor(out.findIndex((m) => m.a?.id === ids[s - 1] || m.b?.id === ids[s - 1]) / 2);
    expect([half(1), half(4), half(2), half(3)]).toEqual([0, 0, 1, 1]);
  });

  test('16 teams, 9 through: 3 seeds straight in + group A\'s top 6 — seeds 7…4 can\'t take A6, so seed 3 gives its bye up and stays out of seed 1\'s quarter', () => {
    // Plain seeding (16): d1 v - | A5 v A6 | A1 v - | A2 v - | d2 v - | A4 v - | d3 v - | A3 v - . Only A5 v A6 is
    // played and every lower bye holder is of group A, so the bye that mends it is d3's (seed 3).
    const grp = (id: string) => (id[0] === 'd' ? undefined : id[0]);
    const ids = placeGroupTiersApart(['d1', 'd2', 'd3'], [['A1'], ['A2'], ['A3'], ['A4'], ['A5'], ['A6']], grp, 16);
    const out = crossGroupFirstRound(seeded(ids, 16), grp, (id) => ids.indexOf(id) + 1);
    expect(sameGroup(out, grp)).toHaveLength(0);
    checkAll(out, ids, grp, 16);
    const quarter = (id: string) => Math.floor(out.findIndex((m) => m.a?.id === id || m.b?.id === id) / 2);
    expect(quarter('d1')).not.toBe(quarter('d3'));
    expect(out.find((m) => m.a?.id === 'd3' || m.b?.id === 'd3')).toMatchObject({ a: { id: 'd3' }, b: { id: 'A6' } });
    expect(out.find((m) => m.a?.id === 'A5')!.b).toBeNull();
  });

  test('16 teams from 5 groups (top 2, one group short of a runner-up): every guarantee', () => {
    const grp = (id: string) => id[0]!;
    // winners a1…e1, runners-up a2 b2 c2 d2 (e2 withdrew), and a third-placed a3 as best next
    const ids = placeGroupTiersApart([], [['a1', 'b1', 'c1', 'd1', 'e1'], ['a2', 'b2', 'c2', 'd2'], ['a3']], grp, 16);
    const out = crossGroupFirstRound(seeded(ids, 16), grp, (id) => ids.indexOf(id) + 1);
    expect(sameGroup(out, grp)).toHaveLength(0);
    checkAll(out, ids, grp, 16);
  });
});

describe('item 42 · property: random group layouts (uneven groups, withdrawals, seeds straight in)', () => {
  // A small deterministic generator (mulberry32), so a failure names its layout and re-runs the same.
  const rng = (seed: number) => () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let x = Math.imul(seed ^ (seed >>> 15), 1 | seed); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return ((x ^ (x >>> 14)) >>> 0) / 4294967296; };
  test('3000 layouts: no group mates in round 1 where D-25 mends it, top seeds apart, byes with the top seeds', () => {
    let bracketsWithMovedBye = 0;
    for (let run = 1; run <= 3000; run++) {
      const r = rng(run);
      const int = (lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1));
      const nGroups = int(1, 8);
      const quals = int(1, nGroups <= 2 ? 6 : 3);
      const labels = Array.from({ length: nGroups }, (_, i) => String.fromCharCode(65 + i));
      // each group's qualifiers after withdrawals: 0 … quals (a group can lose all but one)
      const left = new Map(labels.map((l) => [l, r() < 0.35 ? int(1, quals) : quals]));
      const shuffle = <X>(xs: X[]) => { const a = [...xs]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j]!, a[i]!]; } return a; };
      const tiers = Array.from({ length: quals }, (_, k) => shuffle(labels.filter((l) => left.get(l)! > k)).map((l) => `${l}${k + 1}`));
      const direct = Array.from({ length: r() < 0.25 ? int(1, 3) : 0 }, (_, i) => `#d${i}`);
      const n = direct.length + tiers.flat().length;
      if (n < 2) continue;
      const size = nextPow2(n);
      const groupOf = (id: string) => (id.startsWith('#') ? undefined : id[0]);
      const ids = placeGroupTiersApart(direct, tiers, groupOf, size);
      const out = crossGroupFirstRound(seeded(ids, size), groupOf, (id) => ids.indexOf(id) + 1);
      try {
        checkAll(out, ids, groupOf, size);
        // group mates apart: a clash is left only when nothing can mend it — no other match's lower seed swaps in
        // cleanly and no bye holder can play the clash's lower seed
        const clash = (x: Slot, y: Slot) => !!x && !!y && groupOf(x.id) !== undefined && groupOf(x.id) === groupOf(y.id);
        for (const m of sameGroup(out, groupOf)) {
          const swapMends = out.some((o) => o !== m && o.a && o.b && !clash(m.a, o.b) && !clash(o.a, m.b));
          const byeMends = out.some((o) => o !== m && o.a && !o.b && !clash(o.a, m.b));
          expect({ swapMends, byeMends }).toEqual({ swapMends: false, byeMends: false });
        }
      } catch (e) {
        throw new Error(`layout ${run} (groups ${[...left].map(([l, k]) => `${l}:${k}`).join(' ')}, direct ${direct.length}, size ${size}): ${(e as Error).message}`);
      }
      const byeHolders = (rs: M[]) => rs.filter((m) => m.a && !m.b).map((m) => m.a!.id).sort().join();
      if (byeHolders(out) !== byeHolders(seeded(ids, size))) bracketsWithMovedBye++;
    }
    expect(bracketsWithMovedBye).toBeGreaterThan(50); // the loop does reach the bye move, not only plain swaps
  });
});
