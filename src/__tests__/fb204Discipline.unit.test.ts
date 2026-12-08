/**
 * FB-204 (football kit, 8 Dec 2026) · `disciplineRecords` / `bannedFrom` / `openBans`: yellows across matches, a second yellow, a red, the reset
 * after the groups, ban length, `covers` over fixture order, an unnamed card. The expected values come from a second model (a per-player
 * timeline) over random card logs, plus named hand cases.
 */
import { disciplineRecords, bannedFrom, openBans, banKeyOf, type DMatch, type DCard } from '../utils/discipline';

const rng = (seed: number) => () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
const card = (match_id: string, side: 'A' | 'B', kind: string, player_id?: string, extra: object = {}): DCard => ({ match_id, payload: { team_side: side, kind, ...(player_id ? { player_id } : {}), ...extra } });
const M = (id: string, a: string, b: string, played = true, knockout = false): DMatch => ({ id, team_a_id: a, team_b_id: b, played, knockout });

describe('hand cases', () => {
  const ms = [M('m1', 'T1', 'T2'), M('m2', 'T1', 'T3'), M('m3', 'T1', 'T4'), M('m4', 'T1', 'T2', false)];
  const rec = (cards: DCard[], rules: object = {}, ml = ms, ch?: never) => disciplineRecords(rules as never, ml, cards, ch);
  test('two yellows in separate matches = a one-match ban from the next fixture', () => {
    const r = rec([card('m1', 'A', 'yellow', 'p1'), card('m2', 'A', 'yellow', 'p1')]);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ yellows: 2, reds: 0, team_id: 'T1' });
    expect(r[0]!.bans).toEqual([{ key: banKeyOf('p1', 'm2'), matchId: 'm2', reason: '2 yellow cards', length: 1, covers: ['m3'] }]);
  });
  test('two yellows in ONE match is a second yellow (sent off): the red’s ban, no yellow accumulation', () => {
    const r = rec([card('m1', 'A', 'yellow', 'p1'), card('m1', 'A', 'yellow', 'p1'), card('m1', 'A', 'red', 'p1', { second_yellow: true }), card('m2', 'A', 'yellow', 'p1')]);
    expect(r[0]).toMatchObject({ reds: 1, yellows: 3 });
    expect(r[0]!.bans.map((b) => [b.matchId, b.reason, b.covers])).toEqual([['m1', 'sent off (second yellow)', ['m2']]]); // m1's yellows don't count, so m2's is the first
  });
  test('a straight red = redBanMatches; a yellow then a red in one match is the red’s ban only', () => {
    const r = rec([card('m1', 'A', 'yellow', 'p1'), card('m1', 'A', 'red', 'p1')], { redBanMatches: 2 });
    expect(r[0]!.bans).toEqual([{ key: banKeyOf('p1', 'm1'), matchId: 'm1', reason: 'red card', length: 2, covers: ['m2', 'm3'] }]);
    expect(r[0]).toMatchObject({ yellows: 1, reds: 1 });
  });
  test('a ban needs fixtures: the team’s next N fixtures, played or not; fewer left = owed', () => {
    const r = rec([card('m3', 'A', 'red', 'p1')], { redBanMatches: 3 });
    expect(r[0]!.bans[0]).toMatchObject({ length: 3, covers: ['m4'] }); // only one fixture after m3
    const open = openBans(r, new Set(['m1', 'm2', 'm3']));
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ remaining: ['m4'], left: 3, length: 3 }); // 1 fixture + 2 owed (the knockout isn't drawn)
    expect(openBans(r, new Set(['m1', 'm2', 'm3', 'm4']))[0]).toMatchObject({ remaining: [], left: 2 });
    expect(bannedFrom(r, 'm4')).toEqual([{ team_id: 'T1', user_id: 'p1', name: 'Player', reason: 'red card' }]);
    expect(bannedFrom(r, 'm3')).toEqual([]);
  });
  test('a card with no player named bans nobody; a typed name is kept by name, in any capitals; a guest id is the typed name', () => {
    expect(rec([card('m1', 'A', 'red'), card('m1', 'B', 'yellow')])).toEqual([]);
    const r = rec([card('m1', 'A', 'yellow', undefined, { player_name: 'Ravi K' }), card('m2', 'A', 'yellow', undefined, { player_name: ' ravi k ' })]);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ name: 'Ravi K', yellows: 2 });
    expect(r[0]!.bans).toHaveLength(1);
    const g = rec([card('m1', 'A', 'red', 'guest:abc', { player_name: 'Guest One' })]);
    expect(g[0]).toMatchObject({ user_id: null, name: 'Guest One' });
    expect(rec([card('m1', 'A', 'red', 'guest:abc')])).toEqual([]); // a guest with no name
  });
  test('turned off: yellowsForBan null → yellows never ban (reds still do)', () => {
    const r = rec([card('m1', 'A', 'yellow', 'p1'), card('m2', 'A', 'yellow', 'p1'), card('m3', 'A', 'red', 'p2')], { yellowsForBan: null });
    expect(r.find((x) => x.key === 'p1')!.bans).toEqual([]);
    expect(r.find((x) => x.key === 'p2')!.bans).toHaveLength(1);
  });
  test('an unplayed match’s cards count for nothing', () => {
    expect(rec([card('m4', 'A', 'red', 'p1')])).toEqual([]);
  });
  test('a ban lifted or reduced by the organiser', () => {
    const cards = [card('m1', 'A', 'red', 'p1')];
    const key = banKeyOf('p1', 'm1');
    const ch = (c: object) => [{ id: 'c', ban_key: key, reason: 'x', at: '', by: '', team_id: 'T1', name: '', ban_reason: '', length: 3, ...c }] as never;
    expect(rec(cards, { redBanMatches: 3 }, ms, ch({ kind: 'lift' }))[0]!.bans[0]).toMatchObject({ length: 0, covers: [], was: 3 });
    expect(openBans(rec(cards, { redBanMatches: 3 }, ms, ch({ kind: 'lift' })), new Set())).toEqual([]);
    expect(rec(cards, { redBanMatches: 3 }, ms, ch({ kind: 'reduce', matches: 1 }))[0]!.bans[0]).toMatchObject({ length: 1, covers: ['m2'], was: 3 });
    expect(rec(cards, { redBanMatches: 2 }, ms, ch({ kind: 'reduce', matches: 5 }))[0]!.bans[0]).toMatchObject({ length: 2 }); // never longer than the cards gave
  });
  test('resetAfterGroups wipes the yellows when the knockout starts', () => {
    const ml = [M('g1', 'T1', 'T2'), M('g2', 'T1', 'T3'), M('k1', 'T1', 'T2', true, true), M('k2', 'T1', 'T3', true, true)];
    const cards = [card('g1', 'A', 'yellow', 'p1'), card('k1', 'A', 'yellow', 'p1')];
    expect(disciplineRecords({ resetAfterGroups: true }, ml, cards).find((x) => x.key === 'p1')!.bans).toEqual([]);
    expect(disciplineRecords({ resetAfterGroups: false }, ml, cards).find((x) => x.key === 'p1')!.bans).toHaveLength(1);
  });
});

/** the second model: each player's timeline, match by match */
function model(rules: { y: number | null; ban: number; red: number; reset: boolean }, matches: DMatch[], cards: DCard[]) {
  const fixtures = (team: string) => matches.filter((m) => m.team_a_id === team || m.team_b_id === team).map((m) => m.id);
  const players = new Map<string, { team: string; yellows: number; reds: number; tally: number; bans: Array<{ matchId: string; length: number; covers: string[]; reason: string }> }>();
  let ko = false;
  for (const m of matches) {
    if (m.knockout && !ko) { ko = true; if (rules.reset) for (const p of players.values()) p.tally = 0; }
    if (!m.played) continue;
    const mine = cards.filter((c) => c.match_id === m.id);
    const keys = new Set<string>();
    for (const c of mine) {
      const p = c.payload!; const team = p.team_side === 'B' ? m.team_b_id! : m.team_a_id!;
      const id = typeof p.player_id === 'string' && !p.player_id.startsWith('guest:') ? p.player_id : null;
      const name = typeof p.player_name === 'string' ? p.player_name.trim().toLowerCase() : '';
      const key = id ?? (name ? `n:${team}:${name}` : null);
      if (key) keys.add(`${key}|${team}`);
    }
    for (const kt of keys) {
      const [key, team] = kt.split('|') as [string, string];
      const its = mine.filter((c) => {
        const p = c.payload!; const t = p.team_side === 'B' ? m.team_b_id! : m.team_a_id!;
        const id = typeof p.player_id === 'string' && !p.player_id.startsWith('guest:') ? p.player_id : null;
        const name = typeof p.player_name === 'string' ? p.player_name.trim().toLowerCase() : '';
        return t === team && (id ?? (name ? `n:${t}:${name}` : null)) === key;
      }).map((c) => c.payload!);
      const ys = its.filter((p) => p.kind === 'yellow').length;
      const reds = its.filter((p) => p.kind === 'red');
      const me = players.get(key) ?? { team, yellows: 0, reds: 0, tally: 0, bans: [] };
      const f = fixtures(team); const at = f.indexOf(m.id);
      const give = (len: number, reason: string) => { if (len > 0) me.bans.push({ matchId: m.id, length: len, covers: f.slice(at + 1, at + 1 + len), reason }); };
      if (reds.length) { me.reds++; me.yellows += reds.some((p) => p.second_yellow) ? 2 : ys; give(rules.red, reds.some((p) => p.second_yellow) ? 'sent off (second yellow)' : 'red card'); }
      else if (ys > 0) { me.yellows += ys; if (rules.y) { me.tally++; if (me.tally % rules.y === 0) give(rules.ban, `${rules.y} yellow cards`); } }
      players.set(key, me);
    }
  }
  return players;
}

test('random card logs: records, bans, bannedFrom and openBans equal the model', () => {
  const r = rng(204);
  for (let n = 0; n < 120; n++) {
    const teams = ['T1', 'T2', 'T3', 'T4'];
    const matches: DMatch[] = [];
    let id = 0;
    for (let round = 0; round < 3; round++) for (let i = 0; i < 4; i += 2) { const ko = round === 2; matches.push(M(`m${id++}`, teams[i]!, teams[(i + 1 + round) % 4 === i ? (i + 2) % 4 : (i + 1 + round) % 4]!, r() < 0.8, ko)); }
    const cards: DCard[] = [];
    for (let i = 0; i < Math.floor(r() * 18); i++) {
      const m = matches[Math.floor(r() * matches.length)]!;
      const side = r() < 0.5 ? 'A' : 'B'; const who = `p${side}${Math.floor(r() * 3)}${side === 'A' ? m.team_a_id : m.team_b_id}`;
      const x = r(); const named = r() < 0.12 ? undefined : who;
      const extra = named ? {} : r() < 0.5 ? { player_name: `Nm${Math.floor(r() * 2)}` } : {};
      if (x < 0.6) cards.push(card(m.id, side, 'yellow', named, extra));
      else if (x < 0.85) cards.push(card(m.id, side, 'red', named, extra));
      else { cards.push(card(m.id, side, 'yellow', named, extra), card(m.id, side, 'red', named, { ...extra, second_yellow: true })); }
    }
    const rules = { yellowsForBan: [2, 3, null][n % 3] as number | null, banMatches: 1 + (n % 2), redBanMatches: 1 + (n % 3), resetAfterGroups: n % 2 === 0 };
    const got = disciplineRecords(rules, matches, cards);
    const want = model({ y: rules.yellowsForBan, ban: rules.banMatches, red: rules.redBanMatches, reset: rules.resetAfterGroups }, matches, cards);
    expect(got.map((g) => g.key).sort()).toEqual([...want.keys()].sort());
    for (const g of got) {
      const w = want.get(g.key)!;
      expect({ team: g.team_id, y: g.yellows, r: g.reds, bans: g.bans.map((b) => ({ matchId: b.matchId, length: b.length, covers: b.covers, reason: b.reason })) })
        .toEqual({ team: w.team, y: w.yellows, r: w.reds, bans: w.bans });
    }
    const played = new Set(matches.filter((m) => m.played).map((m) => m.id));
    for (const m of matches) {
      const exp = [...want.entries()].filter(([, p]) => p.bans.some((b) => b.covers.includes(m.id))).map(([k]) => k).sort();
      expect(bannedFrom(got, m.id).map((b) => got.find((g) => g.team_id === b.team_id && g.name === b.name && g.user_id === b.user_id)!.key).sort()).toEqual(exp);
    }
    const open = openBans(got, played);
    const expOpen = [...want.values()].flatMap((p) => p.bans.map((b) => b.covers.filter((c) => !played.has(c)).length + Math.max(0, b.length - b.covers.length))).filter((x) => x > 0);
    expect(open.map((o) => o.left).sort()).toEqual(expOpen.sort());
  }
});
