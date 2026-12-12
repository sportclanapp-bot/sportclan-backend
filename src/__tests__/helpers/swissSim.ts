/**
 * Phase 4 scale fix 0b: whole Swiss events simulated through the Dutch pairing, for timing and for
 * checking that a faster pairing gives exactly the pairings it gave before.
 * `policy`: 'elo' — results drawn from ratings (draws too, as stage12CH2Dutch); 'white' — White always
 * wins (the scale kit's: every 1-pointer wants Black in round 2, every 2-pointer MUST have Black in round 3);
 * 'whiteish' — White wins 80 %, draws 10 %, loses 10 %.
 */
import { dutchFirstRound, dutchRound, dutchHistory } from '../../utils/swissDutch';

export type SimGame = { round: number; white: string | null; black: string | null; bye?: boolean; winner?: string | null };

export function swissSim(n: number, rounds: number, seed: number, policy: 'elo' | 'white' | 'whiteish', opts: { clubs?: number; onRound?: (r: number, ms: number) => void } = {}) {
  let s = seed;
  const rnd = () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
  const players = Array.from({ length: n }, (_, i) => `p${String(i + 1).padStart(4, '0')}`);
  const strength = new Map(players.map((p, i) => [p, 2400 - i * (1000 / n)]));
  const club = (id: string) => (opts.clubs ? `c${Number(id.slice(1)) % opts.clubs}` : null);
  const games: SimGame[] = [];
  const points = new Map(players.map((p) => [p, 0]));
  const pointsAfter: Array<Map<string, number>> = [new Map(points)];
  const out: Array<{ pairs: Array<{ white: string; black: string }>; bye: string | null }> = [];
  const play = (round: number, r: { pairs: Array<{ white: string; black: string }>; bye: string | null }) => {
    out.push(r);
    for (const p of r.pairs) {
      let res: 'w' | 'd' | 'b' = 'w';
      if (policy === 'whiteish') { const x = rnd(); res = x < 0.8 ? 'w' : x < 0.9 ? 'd' : 'b'; } // White wins 80 %
      if (policy === 'elo') {
        const d = (strength.get(p.white)! - strength.get(p.black)!) / 400;
        const e = 1 / (1 + 10 ** -d);
        const x = rnd();
        res = x < e - 0.15 ? 'w' : x < e + 0.15 ? 'd' : 'b';
      }
      games.push({ round, white: p.white, black: p.black, winner: res === 'w' ? p.white : res === 'b' ? p.black : null });
      points.set(p.white, points.get(p.white)! + (res === 'w' ? 1 : res === 'd' ? 0.5 : 0));
      points.set(p.black, points.get(p.black)! + (res === 'b' ? 1 : res === 'd' ? 0.5 : 0));
    }
    if (r.bye) { games.push({ round, white: r.bye, black: null, bye: true }); points.set(r.bye, points.get(r.bye)! + 1); }
    pointsAfter.push(new Map(points));
  };
  play(1, dutchFirstRound(players, true));
  for (let r = 2; r <= rounds; r++) {
    const before = pointsAfter[r - 1]!;
    const history = dutchHistory(players, games, (id, round) => pointsAfter[round - 1]!.get(id) ?? 0);
    const t0 = performance.now();
    const next = dutchRound({ players, points: new Map(before), history, colours: true, lastRound: r === rounds, winPoints: 1, roundsPlayed: r - 1, ...(opts.clubs ? { clubOf: club } : {}) });
    opts.onRound?.(r, performance.now() - t0);
    play(r, next);
  }
  return { players, games, rounds: out };
}
