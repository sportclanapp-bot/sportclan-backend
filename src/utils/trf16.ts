/**
 * CH-4 B (Dipak, 4 Dec 2026; built 11 Dec 2026) · FIDE's Tournament Report File, TRF16 ("Format of TRF", approved
 * Elista 2015), for a finished individual chess Swiss: fixed columns, one line per record, each ending CR (written
 * CR LF). Pure: the controller (boardExports.controller) gathers the data.
 *   player 001:  1-3 id · 5-8 starting rank · 10 sex · 11-13 title · 15-47 name · 49-52 rating · 54-56 federation ·
 *                58-68 FIDE number · 70-79 birth date · 81-84 points (11.5) · 86-89 rank · rounds from 92, 10 apart:
 *                opponent (4, 0000 = bye / not paired) · colour (w / b / -) · result (1 = 0 + - W D L H F U Z).
 *   tournament:  012 name · 022 city · 032 federation · 042 / 052 dates · 062 players · 072 rated · 092 type ·
 *                102 chief arbiter · 112 deputy (each) · 122 time control · 132 round dates (YY/MM/DD from 92, 10 apart).
 */

export type TrfRound = { opp: number | null; colour: 'w' | 'b' | '-'; result: string };
export type TrfPlayer = {
  start: number; sex: 'm' | 'w' | null; title: string | null; name: string; rating: number | null; federation: string | null;
  fideId: string | null; points: number; rank: number; rounds: TrfRound[];
};
export type TrfHeader = {
  name: string; city: string | null; federation: string | null; start: string | null; end: string | null; players: number; rated: number;
  type: string; chief: string[]; deputies: string[]; timeControl: string | null; roundDates: Array<string | null>;
};

const right = (v: string, w: number) => (v.length >= w ? v.slice(-w) : ' '.repeat(w - v.length) + v);
const left = (v: string, w: number) => (v.length >= w ? v.slice(0, w) : v + ' '.repeat(w - v.length));
/** A date 'YYYY-MM-DD…' as 'YYYY/MM/DD' (or '' when there isn't one). */
const ymd = (d: string | null | undefined) => (d && /^\d{4}-\d{2}-\d{2}/.test(d) ? d.slice(0, 10).replace(/-/g, '/') : '');

/** "Lastname, Firstname": the last word first; one word, or a name already written with a comma, as it is. */
export function trfName(name: string): string {
  const n = name.trim().replace(/\s+/g, ' ');
  if (n.includes(',')) return n;
  const parts = n.split(' ');
  return parts.length < 2 ? n : `${parts[parts.length - 1]}, ${parts.slice(0, -1).join(' ')}`;
}

/**
 * BG-S5 · the starting numbers: the pairing numbers fixed at the draw (TRF16 cols 5-8, the number every round block names
 * an opponent by, mandatory for Pairing), never renumbered when a player withdraws; late entrants after them in the
 * order the desk numbered them; anyone else after that. `fixed`: the draw's order; `paired`: the desk's current order
 * (the fixed ones still in, then the late entrants); `all`: every player in the report.
 */
export function trfStartNumbers(fixed: readonly string[], paired: readonly string[], all: readonly string[]): Map<string, number> {
  const inReport = new Set(all);
  const order = [...new Set([...fixed.filter((x) => inReport.has(x)), ...paired.filter((x) => inReport.has(x)), ...all])];
  return new Map(order.map((x, i) => [x, i + 1]));
}

/** One player's 001 line (trailing blanks trimmed). */
export function trfPlayerLine(p: TrfPlayer): string {
  let l = '001 ' + right(String(p.start), 4) + ' ' + (p.sex ?? ' ') + right(p.title ?? '', 3) + ' ' + left(p.name, 33) + ' '
    + right(p.rating != null ? String(p.rating) : '', 4) + ' ' + left(p.federation ?? '', 3) + ' ' + right(p.fideId ?? '', 11) + ' '
    + left('', 10) + ' ' + right(p.points.toFixed(1), 4) + ' ' + right(String(p.rank), 4);
  for (const r of p.rounds) l += '  ' + right(r.opp != null ? String(r.opp) : '0000', 4) + ' ' + r.colour + ' ' + r.result;
  return l.trimEnd();
}

type Game = { round?: number | null; team_a_id: string | null; team_b_id: string | null; winner_team_id: string | null; status?: string | null; score_summary?: any };

/** Each round's code for one player, from the Swiss's games (side A had White). A round with no game: not paired (Z). */
export function trfRoundCodes(tpn: Map<string, number>, id: string, games: Game[], rounds: number): TrfRound[] {
  const out: TrfRound[] = [];
  for (let r = 1; r <= rounds; r++) {
    const g = games.find((m) => Number(m.round ?? 0) === r && (m.team_a_id === id || m.team_b_id === id));
    if (!g) { out.push({ opp: null, colour: '-', result: 'Z' }); continue; }
    const ss = g.score_summary ?? {};
    if (!g.team_b_id || ss.bye === true) {
      const k = ss.bye_kind;
      out.push({ opp: null, colour: '-', result: k === 'half' ? 'H' : k === 'zero' ? 'Z' : k === 'full' ? 'F' : 'U' });
      continue;
    }
    const white = g.team_a_id === id;
    const opp = tpn.get((white ? g.team_b_id : g.team_a_id)!) ?? null;
    const colour = white ? 'w' : 'b';
    const forfeit = ss.walkover === true || g.status === 'abandoned';
    let result: string;
    if (forfeit) result = g.winner_team_id === id ? '+' : '-'; // an abandoned game with no winner: a loss for both
    else result = g.winner_team_id === id ? '1' : g.winner_team_id ? '0' : '=';
    out.push({ opp, colour, result });
  }
  return out;
}

/** The tournament section (optional lines with nothing to say are left out). */
export function trfHeaderLines(h: TrfHeader): string[] {
  const out: string[] = [];
  const add = (code: string, v: string | number | null | undefined) => { if (v != null && String(v).trim() !== '') out.push(`${code} ${String(v).trim()}`); };
  add('012', h.name);
  add('022', h.city);
  add('032', h.federation);
  add('042', ymd(h.start));
  add('052', ymd(h.end));
  add('062', h.players);
  add('072', h.rated);
  add('092', h.type);
  for (const a of h.chief) add('102', a);
  for (const a of h.deputies) add('112', a);
  add('122', h.timeControl);
  if (h.roundDates.some((d) => !!ymd(d))) {
    let l = '132' + ' '.repeat(88);
    h.roundDates.forEach((d, i) => { l += (i ? '  ' : '') + left(ymd(d).slice(2), 8); });
    out.push(l.trimEnd());
  }
  return out;
}

/** The whole file: the tournament section, then the players by starting rank. */
export function buildTrf16(h: TrfHeader, players: TrfPlayer[]): string {
  const lines = [...trfHeaderLines(h), ...players.slice().sort((a, b) => a.start - b.start).map(trfPlayerLine)];
  return lines.map((l) => `${l}\r\n`).join('');
}
