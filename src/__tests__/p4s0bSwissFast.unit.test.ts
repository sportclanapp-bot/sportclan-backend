/**
 * Phase 4 scale fix 0b (12 Dec 2026): Swiss pairing froze the server. The pairing runs inside the
 * last `complete` of a round; on the scale run 256 players took 20 s (a second round over 150 s at
 * 100 % CPU) and 1000 players 75.7 s with /health dead for 74 s — every node of the bracket search
 * ran a fresh O(n³) matching on the whole rest of the field. Now: one matching per bracket, repaired
 * as the search pairs (utils/swissDutch). The pairings are EXACTLY the ones the old code made (FIDE
 * Dutch unchanged): fingerprints of whole events paired by the old code are checked below.
 */
import { createHash } from 'crypto';
import { swissSim } from './helpers/swissSim';
import { dutchWork } from '../utils/swissDutch';

/** Per round, the most: time (ms), matching steps, search nodes, pairs worked out from the rules. */
const run = (n: number, rounds: number, policy: 'elo' | 'white' | 'whiteish', seed: number) => {
  const w = { ms: 0, steps: 0, nodes: 0, rules: 0 };
  const zero = () => { dutchWork.steps = 0; dutchWork.nodes = 0; dutchWork.rules = 0; };
  zero();
  swissSim(n, rounds, seed, policy, { onRound: (_r, ms) => {
    w.ms = Math.max(w.ms, ms); w.steps = Math.max(w.steps, dutchWork.steps); w.nodes = Math.max(w.nodes, dutchWork.nodes); w.rules = Math.max(w.rules, dutchWork.rules); zero();
  } });
  return w;
};

/**
 * The bounds: what the fixed pairing needs (measured on this Mac: ≤ 0.3 s, 130 M steps, 37 k nodes a
 * round at 1000 players), with room for a loaded machine — far under the freeze (20 s to minutes).
 * Each part of the fix is held by one of them: a matching without its greedy start takes 6–60× the
 * steps; a search without the bracket's colour bound 470 k nodes (1.8 s); a repair without the colour
 * count 620 M steps (3.8 s); compatibility not kept works each pair out again (millions, not n²/2).
 */
describe('a round is paired quickly, never seconds', () => {
  test.each([
    // n, rounds, results, seed, ms, steps, nodes
    [128, 4, 'white', 1, 500, 5e6, 20e3],
    [256, 5, 'elo', 1, 1000, 20e6, 50e3],
    [256, 9, 'white', 1, 1000, 20e6, 50e3],
    [256, 9, 'whiteish', 5, 1000, 20e6, 50e3],
    [1000, 6, 'white', 1, 1500, 200e6, 100e3],
    [1000, 6, 'whiteish', 2, 1500, 200e6, 100e3],
    [1000, 4, 'elo', 1, 1500, 200e6, 100e3],
  ] as const)('%i players, %i rounds, results %s (seed %i): each round < %i ms', (n, rounds, policy, seed, ms, steps, nodes) => {
    const w = run(n, rounds, policy, seed);
    expect(w.steps).toBeLessThan(steps);
    expect(w.nodes).toBeLessThan(nodes);
    expect(w.rules).toBeLessThan(n * n); // each pair once a level (at most 3 levels, n²/2 each)
    expect(w.ms).toBeLessThan(ms);
  });
});

/** n / rounds / seed / results / clubs (kept apart in the last round) → the old code's pairings, fingerprinted. */
const OLD: Record<string, string> = {
  '5/4/1/elo/0': '54cd36bb7cb9edb2',
  '5/4/7/elo/0': 'dffcd2afd2d625e0',
  '5/4/42/elo/0': '6ba3b842355fe941',
  '6/5/1/elo/0': 'ab224388dd134925',
  '6/5/7/elo/0': 'e4a73535f1072a2d',
  '6/5/42/elo/0': 'dad5949912e61b63',
  '7/6/1/elo/0': '8aa0266880b71b84',
  '7/6/7/elo/0': '74746e2ca258de0b',
  '7/6/42/elo/0': '5f80f0d9f61b324a',
  '8/7/1/elo/0': '3779917c4dd7a4a8',
  '8/7/7/elo/0': '2b99a67f108f9731',
  '8/7/42/elo/0': '953b793387ee72c3',
  '9/8/1/elo/0': '43c0b9fbd83c91b2',
  '9/8/7/elo/0': '517ba54841776a27',
  '9/8/42/elo/0': 'f1481e5260f0dcb7',
  '10/9/1/elo/0': '85942c20211ddda9',
  '10/9/7/elo/0': 'c04e4ef5cea9adde',
  '10/9/42/elo/0': 'f7149b92760edb52',
  '11/9/1/elo/0': '506dd52d698ab039',
  '11/9/7/elo/0': '122df36bc38825a9',
  '11/9/42/elo/0': 'd649d511c65221f6',
  '12/9/1/elo/0': '25b9dde09fe69b29',
  '12/9/7/elo/0': 'f16961445260d676',
  '12/9/42/elo/0': '8ce1433198a39b96',
  '13/9/1/elo/0': '3c8145f44a7e8877',
  '13/9/7/elo/0': '870442f1f549120e',
  '13/9/42/elo/0': '71ebe1d15b044a73',
  '15/9/1/elo/0': 'c0b9560054b38c8d',
  '15/9/7/elo/0': '6216d459fc329081',
  '15/9/42/elo/0': '65a7e10211b93272',
  '16/9/1/elo/0': '5491e9a8ee69b1c5',
  '16/9/7/elo/0': '4cd67807cd1d7610',
  '16/9/42/elo/0': '0eac3395342ea3b4',
  '20/9/1/elo/0': '98ed3273a26126b4',
  '20/9/7/elo/0': '05779c9b5304347f',
  '20/9/42/elo/0': 'c49006a1db229aaf',
  '21/9/1/elo/0': '8cf7b61aeba1081f',
  '21/9/7/elo/0': '40858db8016a54c1',
  '21/9/42/elo/0': 'ea2d01bac45318d9',
  '25/9/1/elo/0': '96a32add294f5e55',
  '25/9/7/elo/0': '7fe71259b1f5c9da',
  '25/9/42/elo/0': '18171d829bdd390d',
  '30/9/1/elo/0': 'f94fd0f9aa824e16',
  '30/9/7/elo/0': '4c67faa52f19f211',
  '30/9/42/elo/0': 'ee5299e58ae4db44',
  '31/9/1/elo/0': '38ef8a7ceec7311e',
  '31/9/7/elo/0': '900d8ae0107455f3',
  '31/9/42/elo/0': 'df93d49e449cfaf7',
  '40/9/1/elo/0': '15295283ac99ebcb',
  '40/9/7/elo/0': 'a12e111314ad8869',
  '40/9/42/elo/0': '9d8407ada4bd52cc',
  '41/9/1/elo/0': '61ae14982a0d22fb',
  '41/9/7/elo/0': 'd24f183b834d554d',
  '41/9/42/elo/0': 'c77d94bf45819d98',
  '50/9/1/elo/0': 'f4d8f4aefefbd61b',
  '50/9/7/elo/0': '0042f7e6b3666359',
  '50/9/42/elo/0': 'a1901d8b084d1c61',
  '64/9/1/elo/0': '8b021ef1d8fd6981',
  '64/9/7/elo/0': 'c1baa6b1b895a202',
  '64/9/42/elo/0': 'd109db6d19a9f74d',
  '6/5/1/white/0': '4d5f5df5d8b12379',
  '7/6/1/white/0': '51b2dc1c38e2a565',
  '8/7/1/white/0': 'a863c263fec96631',
  '10/7/1/white/0': '99cdea3941570a97',
  '11/7/1/white/0': 'cf347dce204635a1',
  '16/7/1/white/0': 'ea964ccca586329f',
  '17/7/1/white/0': '4058e4cfe19949cc',
  '24/7/1/white/0': 'a165c99d29282d79',
  '32/7/1/white/0': 'a3c2018078ad59b9',
  '10/7/5/elo/3': '81b19fba25ead271',
  '16/7/5/elo/3': '399e78ff0e94f6df',
  '21/7/5/elo/3': '1e374aef7edd039b',
  '30/7/5/elo/3': '332fe7155a677892',
  '96/5/1/white/0': '92883fe1c64d1266',
  '100/7/2/elo/0': '3372d4f6682b617b',
  '128/7/3/elo/0': '3eabeb7a36879c9e',
  '80/7/4/elo/4': '825f514fc75e6c52',
  '33/9/9/white/0': 'ae1fd55c49a8edc2',
  '65/9/11/elo/0': '3bf6af364e5d07e1',
  '48/9/2/elo/6': '6e2a9d657740fa0a',
  '60/6/3/white/5': 'f35793fd07fab8d4',
};

test('the same pairings as before, exactly (whole events, the old code’s fingerprints)', () => {
  const now: Record<string, string> = {};
  for (const k of Object.keys(OLD)) {
    const [n, r, seed, pol, clubs] = k.split('/');
    const sim = swissSim(Number(n), Number(r), Number(seed), pol as 'elo' | 'white', { clubs: Number(clubs) });
    now[k] = createHash('sha1').update(JSON.stringify(sim.rounds)).digest('hex').slice(0, 16);
  }
  expect(now).toEqual(OLD);
});
