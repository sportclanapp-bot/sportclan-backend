/**
 * Board group · what the arbiter takes away from a chess / carrom tournament:
 *   GET /tournaments/:id/export/trf   CH-4 B · the TRF16 rating report of a finished individual chess Swiss (the
 *                                     organiser or an arbiter): text/plain as a .trf file, or ?format=json →
 *                                     { filename, file, warnings }; ?fed=XXX the tournament's federation code (IND).
 *   GET /tournaments/:id/rounds/:round/sheet   BG-9 B · one round's pairing and results sheet data (any signed-in
 *                                     viewer: it goes on the wall) — a Swiss's rounds (not the knockout after it),
 *                                     a league's / round robin's round; the app draws the PDF.
 */
import type { Request, Response } from 'express';
import { supabase } from '../utils/supabase';
import { selectAllIn, pagedRead } from '../utils/selectAll';
import { computeStats, rankTeams, withPointsAdjust, pointsFor } from '../utils/standings';
import { rankExtrasFor } from '../utils/rankExtras';
import { pointsAdjustMap } from '../utils/tournamentSettings';
import { stageRules } from '../utils/matchRules';
import { familyLookupIds } from '../utils/tournamentEvents';
import { federationOf } from '../utils/boardFederation';
import { buildTrf16, trfName, trfRoundCodes, trfStartNumbers, type TrfPlayer } from '../utils/trf16';
import { swissContext, swissLateOrder } from './tournaments.controller';
import { allRows } from '../utils/selectAll';
import { getSport, normSportSlug } from '../utils/sportCache';
import { settingsOf } from '../utils/tournamentSettings';
import { roundSheet } from '../utils/boardSheets';
import { swissProgress } from '../utils/swissFinished';
import { boardEntries, canRunBoards } from './boardFederation.controller';

/** A moment as its date in India (IST, UTC+5:30), 'YYYY-MM-DD'. */
const istDate = (iso: string | null | undefined): string | null => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? new Date(t + 330 * 60000).toISOString().slice(0, 10) : null;
};

/**
 * BG-S5 · A7 (board audit, 17 Dec 2026): a Swiss's starting numbers never move — the draw's pairing numbers, then every
 * late entrant who was paired (still in, or withdrawn since) in the order the desk numbers them (the seeding's). A late
 * entrant who withdraws keeps their number, and so does every later one. Used by the TRF and the round sheets.
 */
export async function swissStartOrder(tournamentId: string, settings: { seeding?: string | null; swiss?: { tpn?: string[] } | null }, ms: ReadonlyArray<{ team_a_id: string | null; team_b_id: string | null }>): Promise<{ fixed: string[]; late: string[] }> {
  const fixed = settings.swiss?.tpn ?? [];
  const pairedIds = new Set(ms.flatMap((m) => [m.team_a_id, m.team_b_id]).filter((x): x is string => !!x));
  const lateEver = (await allRows<{ team_id: string; seed: number | null; entered_at: string | null; status: string }>(() => supabase.from('tournament_entries')
    .select('team_id, seed, entered_at, status').eq('tournament_id', tournamentId).in('status', ['approved', 'withdrawn'])))
    .filter((e) => !fixed.includes(e.team_id) && (e.status === 'approved' || pairedIds.has(e.team_id)));
  return { fixed, late: swissLateOrder(settings, lateEver) };
}

/** GET /tournaments/:id/export/trf */
export async function exportTrf(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  const id = String(req.params.id);
  if (!(await canRunBoards(id, userId))) return res.status(403).json({ error: 'Only the organiser or an arbiter can export the rating report.', code: 'FORBIDDEN' });
  const fedCode = String(req.query.fed ?? 'IND').trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(fedCode)) return res.status(400).json({ error: 'A federation is its 3-letter code (like IND).', code: 'BAD_FED_COUNTRY' });
  const ctx = await swissContext(id);
  if (!ctx) return res.status(409).json({ error: 'A rating report is for a Swiss.', code: 'NOT_SWISS' });
  if (ctx.slug !== 'chess') return res.status(400).json({ error: 'A rating report is for chess.', code: 'NOT_CHESS' });
  if (ctx.ms.some((m) => Array.isArray(m.score_summary?.rubbers))) return res.status(400).json({ error: 'A rating report is for a Swiss of single players, not team matches.', code: 'TEAM_EVENT' });
  const rounds = ctx.sw.rounds;
  if (!swissProgress(ctx.sw, ctx.ms).finished) return res.status(409).json({ error: 'The Swiss isn’t finished — every round played first.', code: 'NOT_FINISHED' });

  const { data: tRow } = await supabase.from('tournaments').select('id, name, start_date, end_date, city_id, venue, settings, tiebreaker_rules, match_rules, sport_id').eq('id', id).maybeSingle();
  const t = (tRow ?? ctx.t) as Record<string, any>;
  const fed = federationOf(t.settings);
  const entries = await boardEntries(id);
  const nameOf = new Map(entries.map((e) => [e.team_id, e.name]));
  const withdrawn = new Set(entries.filter((e) => e.withdrawn).map((e) => e.team_id));
  const ids = ctx.scoreIds; // pairing numbers first, then those who withdrew
  // BG-S5 · A7 (board audit, 17 Dec 2026): a withdrawal never renumbers the field — the draw's numbers, then every late
  // entrant who was paired (still in or withdrawn since) in the desk's numbering order: a late entrant who withdraws
  // keeps their number and the later ones keep theirs.
  const startOrder = await swissStartOrder(id, ctx.settings as never, ctx.ms);
  const tpn = trfStartNumbers(startOrder.fixed, startOrder.late, ids);

  // The standings' points (their own system, the organiser's adjustments in) and the final order, withdrawn last.
  const stats = withPointsAdjust(computeStats(ids, ctx.ms as never[], undefined, ctx.pts), pointsAdjustMap(t.settings));
  const ranked = rankTeams(ids, ctx.ms as never[], (t.tiebreaker_rules ?? []) as never[], ctx.pts, (await rankExtrasFor(t, ctx.ms as Array<{ id: string }>, id))(''));
  const order = [...ranked.filter((x) => !withdrawn.has(x)), ...ranked.filter((x) => withdrawn.has(x))];
  const rankOf = new Map(order.map((x, i) => [x, i + 1]));

  // Sex from the player's profile (a single player's entry); the birth date is never read (Q15).
  const mem = (await selectAllIn(ids, (c, f, to) => supabase.from('team_members').select('team_id, user_id').in('team_id', c).order('id').range(f, to))) as Array<{ team_id: string; user_id: string }>;
  const users = (await selectAllIn([...new Set(mem.map((m) => m.user_id))], (c, f, to) => supabase.from('users').select('id, gender').in('id', c).order('id').range(f, to))) as Array<{ id: string; gender: string | null }>;
  const genderOf = new Map(users.map((u) => [u.id, u.gender]));
  const sexOf = (team: string): 'm' | 'w' | null => {
    const ms = mem.filter((m) => m.team_id === team);
    const g = ms.length === 1 ? genderOf.get(ms[0]!.user_id) : null;
    return g === 'male' ? 'm' : g === 'female' ? 'w' : null;
  };

  const warnings: string[] = [];
  const players: TrfPlayer[] = ids.map((x) => {
    const f = fed[x] ?? {};
    const name = nameOf.get(x) ?? ctx.nameOf.get(x) ?? 'Player';
    const digits = f.id && /^\d{1,11}$/.test(f.id) ? f.id : null;
    if (f.id && !digits) warnings.push(`${name}: “${f.id}” isn’t a FIDE ID (digits), so it’s left out.`);
    return {
      start: tpn.get(x)!, sex: sexOf(x), title: f.title ?? null, name: trfName(name), rating: f.rating ?? null, federation: f.country ?? null,
      fideId: digits, points: stats.get(x)?.points ?? 0, rank: rankOf.get(x) ?? ids.length, rounds: trfRoundCodes(tpn, x, ctx.ms as never[], rounds),
    };
  });
  const noId = players.filter((p) => !p.fideId).length;
  if (noId) warnings.push(`${noId} player${noId === 1 ? ' has' : 's have'} no FIDE ID.`);

  // Arbiters: the chief and the deputies (an event's are its tournament's).
  const fam = await familyLookupIds(id);
  const offs = ((await pagedRead(() => supabase.from('tournament_officials').select('user_id, role').in('tournament_id', fam).in('role', ['chief_referee', 'deputy_referee']))).data ?? []) as Array<{ user_id: string; role: string }>;
  const offNames = new Map(((await selectAllIn([...new Set(offs.map((o) => o.user_id))], (c, f, to) => supabase.from('users').select('id, name').in('id', c).order('id').range(f, to))) as Array<{ id: string; name: string | null }>).map((u) => [u.id, u.name ?? '']));
  const arb = (role: string) => [...new Set(offs.filter((o) => o.role === role).map((o) => offNames.get(o.user_id) ?? '').filter(Boolean))];
  const city = t.city_id ? (((await supabase.from('cities').select('name').eq('id', t.city_id).maybeSingle()).data as { name?: string } | null)?.name ?? null) : null;
  const clock = stageRules('chess', t.match_rules ?? null, 'group');
  const roundDates = Array.from({ length: rounds }, (_, i) => {
    const ds = ctx.ms.filter((m) => Number(m.round ?? 0) === i + 1 && m.team_b_id).map((m) => istDate(m.scheduled_at)).filter((d): d is string => !!d).sort();
    return ds[0] ?? null;
  });
  const file = buildTrf16({
    name: String(t.name ?? 'Tournament'), city: city ?? (t.venue ? String(t.venue) : null), federation: fedCode,
    start: t.start_date ?? null, end: t.end_date ?? null, players: ids.length, rated: players.filter((p) => p.rating != null).length,
    type: 'Individual: Swiss-System', chief: arb('chief_referee'), deputies: arb('deputy_referee'),
    timeControl: clock.baseMinutes != null ? `${clock.baseMinutes} min${clock.incrementSeconds ? ` + ${clock.incrementSeconds} sec a move` : ''}` : null,
    roundDates,
  }, players);
  const filename = `${String(t.name ?? 'tournament').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase() || 'tournament'}.trf`;
  if (req.query.format === 'json') return res.json({ filename, file, warnings });
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  return res.status(200).send(file);
}

/** GET /tournaments/:id/rounds/:round/sheet */
export async function getRoundSheet(req: Request, res: Response) {
  if (!req.userId) return res.status(401).json({ error: 'Unauthorized' });
  const id = String(req.params.id);
  const round = Number(req.params.round);
  if (!Number.isInteger(round) || round < 1) return res.status(400).json({ error: 'A round is a whole number from 1.', code: 'BAD_ROUND' });
  const { data: t } = await supabase.from('tournaments').select('id, name, sport_id, format, settings').eq('id', id).maybeSingle();
  if (!t) return res.status(404).json({ error: 'Tournament not found' });
  const sport = normSportSlug((await getSport(String((t as { sport_id?: string }).sport_id)))?.slug);
  if (sport !== 'chess' && sport !== 'carrom') return res.status(400).json({ error: 'Round sheets are for chess and carrom.', code: 'NOT_BOARD_SPORT' });
  const settings = settingsOf(t as { settings?: unknown });
  // The rounds of the event's own table: a Swiss's / league's games, not a knockout played after them.
  const ms = ((await allRows(() => supabase.from('matches').select('id, round, match_no, team_a_id, team_b_id, winner_team_id, status, score_summary, group_label, bracket')
    .eq('tournament_id', id).is('voided_at', null))) ?? []) as Array<{ id: string; round: number | null; match_no: number | null; team_a_id: string | null; team_b_id: string | null; winner_team_id: string | null; status: string; score_summary: unknown; group_label: string | null; bracket: string | null }>;
  const table = ms.filter((m) => m.bracket !== 'ko');
  if (!table.some((m) => Number(m.round ?? 0) === round && m.team_a_id)) return res.status(404).json({ error: `Round ${round} isn’t paired yet.`, code: 'NO_ROUND' });
  const entries = await boardEntries(id);
  const names = new Map(entries.map((e) => [e.team_id, e.name]));
  const teamIds = [...new Set([...entries.map((e) => e.team_id), ...table.flatMap((m) => [m.team_a_id, m.team_b_id]).filter((x): x is string => !!x)])];
  // A Swiss's starting numbers: the draw's pairing numbers, late entrants after them as the desk numbers them — never
  // renumbered by a withdrawal (A7 sibling: the sheet used entry order and the current list).
  const order = settings.swiss ? await swissStartOrder(id, settings as never, table) : null;
  const sheet = roundSheet({
    sport, round, matches: table as never[], teamIds, names, pts: pointsFor(sport, (t as { settings?: unknown }).settings),
    startNo: order ? trfStartNumbers(order.fixed, order.late, teamIds) : null, fed: federationOf((t as { settings?: unknown }).settings),
  });
  return res.json({ tournament: { id, name: (t as { name?: string }).name ?? 'Tournament', sport, rounds: settings.swiss?.rounds ?? null }, ...sheet });
}
