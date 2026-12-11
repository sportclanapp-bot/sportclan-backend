/**
 * CH-4 B (Dipak, 4 Dec 2026; built 11 Dec 2026) · a TRF16 file of a finished chess Swiss, for a rating report.
 * The layout is FIDE's "Format of TRF (Tournament Report File)" (TRF16, approved Elista 2015):
 *   player line 001:  1-3 "001" · 5-8 starting rank · 10 sex m/w · 11-13 title · 15-47 name "Lastname, Firstname" ·
 *                     49-52 FIDE rating · 54-56 federation · 58-68 FIDE number · 70-79 birth date YYYY/MM/DD ·
 *                     81-84 points "11.5" (the standings' points system) · 86-89 rank;
 *   each round r from 92 + 10(r − 1): 4 chars opponent's starting rank (0000 a bye / not paired) · +5 colour w/b/- ·
 *                     +7 result 1 = 0 (played), + − (forfeit), H F U Z (byes: half, full, pairing-allocated, zero);
 *   tournament lines: 012 name, 022 city, 032 federation, 042 / 052 dates, 062 players, 072 rated players,
 *                     092 type, 102 chief arbiter, 112 deputy (one line each), 122 time control,
 *                     132 round dates YY/MM/DD from column 92, every 10 columns.
 * Each line ends with CR (written CR LF). The expected lines are typed out here by hand, column by column.
 * BG-10's ID fills the FIDE number (digits only — a state number with letters is left out, with a warning); CH-5's
 * typed rating fills the rating (never the SportClan rating); the birth date is left blank (Q15: the organiser never
 * sees a player's birth date).
 */
import { buildTrf16, trfPlayerLine, trfRoundCodes, trfName, trfHeaderLines, type TrfPlayer } from '../utils/trf16';

describe('CH-4 · the player line, column by column', () => {
  const p: TrfPlayer = {
    start: 1, sex: 'm', title: null, name: 'Rao, Asha', rating: 1850, federation: 'IND', fideId: '25012345', points: 2.5, rank: 1,
    rounds: [{ opp: 3, colour: 'w', result: '1' }, { opp: 2, colour: 'b', result: '=' }, { opp: null, colour: '-', result: 'U' }],
  };
  test('the whole line, typed by hand', () => {
    const want = '001' + ' ' + '   1' + ' ' + 'm' + '   ' + ' ' + 'Rao, Asha' + ' '.repeat(24) + ' ' + '1850' + ' ' + 'IND' + ' ' + '   25012345' + ' '
      + ' '.repeat(10) + ' ' + ' 2.5' + ' ' + '   1' + '  ' + '   3 w 1  ' + '   2 b =  ' + '0000 - U';
    expect(trfPlayerLine(p)).toBe(want);
  });
  test('each field at its TRF16 columns (1-based, inclusive)', () => {
    const l = trfPlayerLine({ ...p, start: 12, sex: 'w', title: 'WIM', name: 'Iyer, Meera', rating: 2205, fideId: '5012345', points: 11.5, rank: 104 });
    const col = (a: number, b: number) => l.slice(a - 1, b);
    expect(col(1, 3)).toBe('001');
    expect(col(5, 8)).toBe('  12');
    expect(col(10, 10)).toBe('w');
    expect(col(11, 13)).toBe('WIM');
    expect(col(15, 47).trimEnd()).toBe('Iyer, Meera');
    expect(col(49, 52)).toBe('2205');
    expect(col(54, 56)).toBe('IND');
    expect(col(58, 68)).toBe('    5012345');
    expect(col(70, 79)).toBe('          ');
    expect(col(81, 84)).toBe('11.5');
    expect(col(86, 89)).toBe(' 104');
    expect(col(92, 95)).toBe('   3');
    expect(col(97, 97)).toBe('w');
    expect(col(99, 99)).toBe('1');
    expect(col(102, 105)).toBe('   2');
    expect(col(107, 107)).toBe('b');
    expect(col(109, 109)).toBe('=');
    expect(col(112, 115)).toBe('0000');
    expect(col(117, 117)).toBe('-');
    expect(col(119, 119)).toBe('U');
  });
  test('a missing rating / ID / sex / title / federation is blank; a long name is cut to 33', () => {
    const l = trfPlayerLine({ ...p, sex: null, rating: null, fideId: null, federation: null, name: 'A'.repeat(40), rounds: [] });
    expect(l).toBe('001    1     ' + ' ' + 'A'.repeat(33) + ' ' + '    ' + ' ' + '   ' + ' ' + ' '.repeat(11) + ' ' + ' '.repeat(10) + ' ' + ' 2.5' + ' ' + '   1');
  });
  test('points in the standings’ own system (3 / 1 / 0: "17.0")', () => {
    expect(trfPlayerLine({ ...p, points: 17, rounds: [] }).slice(80, 84)).toBe('17.0');
  });
});

describe('CH-4 · names', () => {
  test('"Lastname, Firstname": the last word first; one word, or already with a comma, as it is', () => {
    expect(trfName('Asha Rao')).toBe('Rao, Asha');
    expect(trfName('Meera K Iyer')).toBe('Iyer, Meera K');
    expect(trfName('Magnus')).toBe('Magnus');
    expect(trfName('Rao, Asha')).toBe('Rao, Asha');
    expect(trfName('  Asha   Rao ')).toBe('Rao, Asha');
  });
});

describe('CH-4 · each round’s code from the games', () => {
  const tpn = new Map([['A', 1], ['B', 2], ['C', 3], ['D', 4]]);
  const g = (round: number, a: string, b: string | null, winner: string | null, ss: Record<string, unknown> = {}, status = 'completed') => ({ round, team_a_id: a, team_b_id: b, winner_team_id: winner, status, score_summary: ss });
  const ms = [
    g(1, 'A', 'C', 'A'), g(1, 'B', 'D', null),
    g(2, 'D', 'A', 'D', { walkover: true }), g(2, 'C', null, 'C', { bye: true }), g(2, 'B', null, null, { bye: true, bye_kind: 'half', requested: true }),
    g(3, 'A', 'B', 'B', {}, 'abandoned'), g(3, 'C', null, null, { bye: true, bye_kind: 'zero', late: true }),
  ];
  test('played (1 = 0, the colour by side: A is White), forfeit (+ −), byes (U H Z), not paired (0000 - Z)', () => {
    expect(trfRoundCodes(tpn, 'A', ms, 3)).toEqual([{ opp: 3, colour: 'w', result: '1' }, { opp: 4, colour: 'b', result: '-' }, { opp: 2, colour: 'w', result: '-' }]);
    expect(trfRoundCodes(tpn, 'B', ms, 3)).toEqual([{ opp: 4, colour: 'w', result: '=' }, { opp: null, colour: '-', result: 'H' }, { opp: 1, colour: 'b', result: '+' }]);
    expect(trfRoundCodes(tpn, 'C', ms, 3)).toEqual([{ opp: 1, colour: 'b', result: '0' }, { opp: null, colour: '-', result: 'U' }, { opp: null, colour: '-', result: 'Z' }]);
    expect(trfRoundCodes(tpn, 'D', ms, 3)).toEqual([{ opp: 2, colour: 'b', result: '=' }, { opp: 1, colour: 'w', result: '+' }, { opp: null, colour: '-', result: 'Z' }]);
  });
  test('a full-point bye asked for is F; an abandoned game with no winner is a forfeit loss for both', () => {
    const more = [g(1, 'A', null, 'A', { bye: true, bye_kind: 'full' }), g(1, 'B', 'C', null, {}, 'abandoned')];
    expect(trfRoundCodes(tpn, 'A', more, 1)).toEqual([{ opp: null, colour: '-', result: 'F' }]);
    expect(trfRoundCodes(tpn, 'B', more, 1)).toEqual([{ opp: 3, colour: 'w', result: '-' }]);
    expect(trfRoundCodes(tpn, 'C', more, 1)).toEqual([{ opp: 2, colour: 'b', result: '-' }]);
  });
});

describe('CH-4 · the tournament section and the file', () => {
  const header = {
    name: 'Pune Rapid Open', city: 'Pune', federation: 'IND', start: '2026-12-05', end: '2026-12-06', players: 2, rated: 1,
    type: 'Individual: Swiss-System', chief: ['R. Kulkarni'], deputies: ['S. Joshi', 'M. Shah'], timeControl: '15 min + 10 sec a move',
    roundDates: ['2026-12-05', '2026-12-05', null, '2026-12-06'],
  };
  test('the header lines, typed by hand', () => {
    expect(trfHeaderLines(header)).toEqual([
      '012 Pune Rapid Open',
      '022 Pune',
      '032 IND',
      '042 2026/12/05',
      '052 2026/12/06',
      '062 2',
      '072 1',
      '092 Individual: Swiss-System',
      '102 R. Kulkarni',
      '112 S. Joshi',
      '112 M. Shah',
      '122 15 min + 10 sec a move',
      '132' + ' '.repeat(88) + '26/12/05' + '  ' + '26/12/05' + '  ' + '        ' + '  ' + '26/12/06',
    ]);
    expect(trfHeaderLines(header).at(-1)!.slice(91, 99)).toBe('26/12/05'); // round 1 date at 92-99
    expect(trfHeaderLines(header).at(-1)!.slice(121, 129)).toBe('26/12/06'); // round 4 at 122-129
  });
  test('the file: header, then players by starting rank, each line ending CR LF; blank optional lines left out', () => {
    const players: TrfPlayer[] = [
      { start: 2, sex: null, title: null, name: 'B', rating: null, federation: null, fideId: null, points: 0, rank: 2, rounds: [{ opp: 1, colour: 'b', result: '0' }] },
      { start: 1, sex: null, title: null, name: 'A', rating: null, federation: null, fideId: null, points: 1, rank: 1, rounds: [{ opp: 2, colour: 'w', result: '1' }] },
    ];
    const f = buildTrf16({ ...header, chief: [], deputies: [], timeControl: null, city: null, roundDates: [] }, players);
    expect(f.split('\r\n')).toEqual([
      '012 Pune Rapid Open', '032 IND', '042 2026/12/05', '052 2026/12/06', '062 2', '072 1', '092 Individual: Swiss-System',
      trfPlayerLine(players[1]!), trfPlayerLine(players[0]!), '',
    ]);
    expect(trfPlayerLine(players[1]!)).toBe('001    1     ' + ' A' + ' '.repeat(32) + ' ' + '    ' + ' ' + '   ' + ' ' + ' '.repeat(11) + ' ' + ' '.repeat(10) + ' ' + ' 1.0' + ' ' + '   1' + '  ' + '   2 w 1');
  });
});

describe('CH-4 · the title and federation typed for the report', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { fedEntryRefusal, cleanFedEntry } = require('../utils/boardFederation') as typeof import('../utils/boardFederation');
  test('a FIDE title (chess only) and a 3-letter federation code, stored upper case; cleared by ""', () => {
    expect(fedEntryRefusal('chess', { fed_title: 'wim', fed_country: 'ind' })).toBeNull();
    expect(cleanFedEntry({ fed_title: 'wim', fed_country: ' ind ' }, null)).toEqual({ title: 'WIM', country: 'IND' });
    expect(fedEntryRefusal('chess', { fed_title: 'NM' })?.code).toBe('BAD_FED_TITLE');
    expect(fedEntryRefusal('carrom', { fed_title: 'GM' })?.code).toBe('BAD_FED_TITLE');
    expect(fedEntryRefusal('carrom', { fed_country: 'IND' })).toBeNull();
    expect(fedEntryRefusal('chess', { fed_country: 'INDIA' })?.code).toBe('BAD_FED_COUNTRY');
    expect(cleanFedEntry({ fed_title: '' }, { title: 'GM', id: '1' })).toEqual({ id: '1' });
  });
});
