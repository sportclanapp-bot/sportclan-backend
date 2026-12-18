/**
 * BG-11 B (Dipak, 4 Dec 2026; built 11 Dec 2026) · prizes per category (categoryPrizes.ts), chess and carrom:
 *   GET  /tournaments/:id/prizes          the list, the suggested winners from the final table, the confirmed ones
 *   PUT  /tournaments/:id/prizes          { categories, one_prize_each? } — the organiser
 *   POST /tournaments/:id/prizes/confirm  { winners: [{ category, place, team_id | null }] } — the organiser
 * No money moves in the app: a prize is its label.
 */
import type { Request, Response } from 'express';
import { supabase } from '../utils/supabase';
import { allRows, selectAllIn } from '../utils/selectAll';
import { getSport, normSportSlug } from '../utils/sportCache';
import { writeSettings } from '../utils/settingsKeys';
import { isTournamentOrganiser } from '../utils/tournamentAuth';
import { rankTeamsDetailed, pointsFor } from '../utils/standings';
import { rankExtrasFor } from '../utils/rankExtras';
import { settingsOf, usesFedRatings, type CategoryPlayer } from '../utils/tournamentSettings';
import { federationOf } from '../utils/boardFederation';
import { ageReferenceDate } from '../utils/tournamentSettings';
import { dobPrivacyFor } from '../utils/privateAttrs'; // re-audit round 9 N7
import { prizesOf, prizesRefusal, storedPrizes, suggestPrizes, type PrizeCandidate, type PrizeWinner } from '../utils/categoryPrizes';
import { boardEntries, sportclanRatings } from './boardFederation.controller';
import { confirmedPrizeAwards, type PrizeAward } from '../utils/prizeAwards';

const BOARD = new Set(['chess', 'carrom']);
type TRow = { id: string; sport_id: string | null; format: string | null; status?: string | null; start_date?: string | null; settings: unknown; tiebreaker_rules?: unknown; match_rules?: unknown };

async function load(id: string): Promise<{ t: TRow; slug: string } | null> {
  const { data } = await supabase.from('tournaments').select('id, sport_id, format, status, start_date, settings, tiebreaker_rules, match_rules').eq('id', id).maybeSingle();
  if (!data) return null;
  return { t: data as TRow, slug: normSportSlug((await getSport(String((data as TRow).sport_id)))?.slug) };
}

/** The final table as the prizes read it: every entry's place (withdrawn last), those level on every tie-break, and whether play is over. */
async function finalTable(t: TRow, slug: string) {
  const entries = await boardEntries(t.id);
  const ms = ((await allRows(() => supabase.from('matches').select('id, round, team_a_id, team_b_id, winner_team_id, status, score_summary, group_label, bracket')
    .eq('tournament_id', t.id).is('voided_at', null))) ?? []) as Array<{ id: string; team_a_id: string | null; team_b_id: string | null; winner_team_id: string | null; status: string; bracket: string | null; round: number | null; score_summary: unknown }>;
  const table = ms.filter((m) => m.bracket !== 'ko');
  const ids = entries.map((e) => e.team_id);
  const played = table.filter((m) => m.status === 'completed' || m.status === 'abandoned');
  const detail = rankTeamsDetailed(ids, played as never[], (t.tiebreaker_rules ?? []) as never[], pointsFor(slug, t.settings), (await rankExtrasFor(t, played as Array<{ id: string }>, t.id))(''));
  const gone = new Set(entries.filter((e) => e.withdrawn).map((e) => e.team_id));
  const order = [...detail.order.filter((x) => !gone.has(x)), ...detail.order.filter((x) => gone.has(x))];
  const sw = settingsOf(t).swiss;
  const final = t.status === 'completed' || (table.length > 0 && !table.some((m) => m.team_b_id && m.status !== 'completed' && m.status !== 'abandoned') && (!sw || (sw.paired ?? 0) >= sw.rounds));
  return { entries, order, level: detail.level.map((cl) => cl.filter((x) => !gone.has(x))).filter((cl) => cl.length > 1), final };
}

/**
 * Follow-up gap 4 (12 Dec 2026): the confirmed prizes for the awards poster and the certificates (GET /awards), with
 * each winning entry's name and players. [] when none are confirmed (no reads then).
 */
export async function prizeAwardsFor(tournamentId: string, settings: unknown): Promise<PrizeAward[]> {
  const list = prizesOf(settings);
  const won = [...new Set((list?.confirmed ?? []).map((w) => w.team_id).filter((x): x is string => !!x))];
  if (!list || !won.length) return [];
  const names = new Map((await boardEntries(tournamentId)).map((e) => [e.team_id, e.name]));
  const mem = (await selectAllIn(won, (c, f, to) => supabase.from('team_members').select('id, team_id, user_id').in('team_id', c).order('id').range(f, to))) as Array<{ team_id: string; user_id: string }>;
  const users = (await selectAllIn([...new Set(mem.map((m) => m.user_id))], (c, f, to) => supabase.from('users').select('id, name').in('id', c).order('id').range(f, to))) as Array<{ id: string; name: string | null }>;
  const userName = new Map(users.map((u) => [u.id, u.name ?? 'Player']));
  const players = new Map(won.map((tid) => [tid, mem.filter((m) => m.team_id === tid && userName.has(m.user_id)).map((m) => ({ id: m.user_id, name: userName.get(m.user_id)! }))]));
  return confirmedPrizeAwards(list, names, players);
}

/** GET /tournaments/:id/prizes */
export async function getPrizes(req: Request, res: Response) {
  if (!req.userId) return res.status(401).json({ error: 'Unauthorized' });
  const id = String(req.params.id);
  const x = await load(id);
  if (!x) return res.status(404).json({ error: 'Tournament not found' });
  const list = prizesOf(x.t.settings);
  const can_edit = await isTournamentOrganiser(id, req.userId);
  if (!list) return res.json({ categories: [], one_prize_each: true, suggested: [], confirmed: null, final: false, can_edit });
  const { entries, order, level, final } = await finalTable(x.t, x.slug);
  const names = new Map(entries.map((e) => [e.team_id, e.name]));
  // Each entry's players (gender, birth date — read here, never returned) and its rating in the tournament's ratings.
  const mem = (await selectAllIn(order, (c, f, to) => supabase.from('team_members').select('team_id, user_id').in('team_id', c).order('id').range(f, to))) as Array<{ team_id: string; user_id: string }>;
  const users = (await selectAllIn([...new Set(mem.map((m) => m.user_id))], (c, f, to) => supabase.from('users').select('id, name, gender, dob, show_dob').in('id', c).order('id').range(f, to))) as Array<{ id: string; name: string | null; gender: string | null; dob: string | null; show_dob?: boolean | null }>;
  const userOf = new Map(users.map((u) => [u.id, u]));
  const hidden = await dobPrivacyFor([req.userId], users.map((u) => u.id)); // re-audit round 9 N7: toward the viewer
  const fed = federationOf(x.t.settings);
  const app = usesFedRatings(x.t) ? null : await sportclanRatings(order, x.t); // BG-F1: chess at the tournament's speed
  const withdrawn = new Set(entries.filter((e) => e.withdrawn).map((e) => e.team_id));
  const candidates: PrizeCandidate[] = order.map((tid, i) => ({
    team_id: tid, name: names.get(tid) ?? 'Player', rank: i + 1, withdrawn: withdrawn.has(tid),
    rating: app ? app.get(tid) ?? null : fed[tid]?.rating ?? null,
    players: mem.filter((m) => m.team_id === tid).map((m) => userOf.get(m.user_id)).filter((u): u is NonNullable<typeof u> => !!u)
      .map((u): CategoryPlayer => ({ name: u.name ?? 'Player', gender: u.gender, dob: u.dob, ageUnchecked: hidden(u) })), // SEC-W-3b
  }));
  const on = ageReferenceDate(x.t); // SEC-W-3b: the frozen reference date
  const suggested = suggestPrizes(list.categories, list.onePrizeEach, candidates, level, on);
  const confirmed = list.confirmed ? list.confirmed.map((w) => ({ ...w, name: w.team_id ? names.get(w.team_id) ?? 'Player' : null })) : null;
  return res.json({
    categories: list.categories, one_prize_each: list.onePrizeEach, suggested, final,
    confirmed, confirmed_at: list.confirmed_at ?? null, can_edit,
  });
}

/** PUT /tournaments/:id/prizes */
export async function setPrizes(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  const id = String(req.params.id);
  const x = await load(id);
  if (!x) return res.status(404).json({ error: 'Tournament not found' });
  if (!BOARD.has(x.slug)) return res.status(400).json({ error: 'Prizes by category are for chess and carrom.', code: 'NOT_BOARD_SPORT' });
  if (!(await isTournamentOrganiser(id, userId))) return res.status(403).json({ error: 'Only the organiser can list the prizes.', code: 'FORBIDDEN' });
  const bad = prizesRefusal(req.body);
  if (bad) return res.status(400).json(bad);
  const w = await writeSettings(id, (cur) => ({ ...cur, v: 1, prizes: storedPrizes(req.body, prizesOf(cur)) }), { columns: { updated_at: new Date().toISOString() } });
  if (!w.ok) return res.status(404).json({ error: 'Tournament not found' });
  return res.json({ ok: true, prizes: w.settings.prizes });
}

/** POST /tournaments/:id/prizes/confirm */
export async function confirmPrizes(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  const id = String(req.params.id);
  const x = await load(id);
  if (!x) return res.status(404).json({ error: 'Tournament not found' });
  if (!(await isTournamentOrganiser(id, userId))) return res.status(403).json({ error: 'Only the organiser can confirm the prizes.', code: 'FORBIDDEN' });
  const list = prizesOf(x.t.settings);
  if (!list) return res.status(409).json({ error: 'List the prizes first.', code: 'NO_PRIZES' });
  const winners = (req.body ?? {}).winners;
  if (!Array.isArray(winners)) return res.status(400).json({ error: 'Say who wins each prize.', code: 'BAD_PRIZES' });
  const entries = new Set((await boardEntries(id)).map((e) => e.team_id));
  const out: PrizeWinner[] = [];
  const seen = new Set<string>();
  for (const w of winners as Array<Record<string, unknown>>) {
    const cat = list.categories.find((c) => c.key === w?.category);
    if (!cat || !cat.prizes.some((p) => p.place === w.place)) return res.status(400).json({ error: 'That prize isn’t on the list.', code: 'BAD_PRIZES' });
    if (seen.has(`${cat.key}|${w.place}`)) return res.status(400).json({ error: `${cat.name}: place ${w.place} is given twice.`, code: 'BAD_PRIZES' });
    seen.add(`${cat.key}|${w.place}`);
    if (w.team_id != null && (typeof w.team_id !== 'string' || !entries.has(w.team_id))) return res.status(400).json({ error: 'A winner must be an entry of this tournament.', code: 'BAD_PRIZES' });
    out.push({ category: cat.key, place: w.place as number, team_id: (w.team_id as string | null) ?? null });
  }
  if (list.onePrizeEach) {
    const twice = out.map((w) => w.team_id).filter((tid, i, a): tid is string => !!tid && a.indexOf(tid) !== i)[0];
    if (twice) return res.status(409).json({ error: 'One prize each: a player is given two.', code: 'ONE_PRIZE_EACH', team_id: twice });
  }
  const at = new Date().toISOString();
  const w = await writeSettings(id, (cur) => {
    const p = prizesOf(cur);
    return p ? { ...cur, prizes: { ...p, confirmed: out, confirmed_at: at, confirmed_by: userId } } : null;
  }, { columns: { updated_at: at } });
  if (!w.ok) return res.status(409).json({ error: 'List the prizes first.', code: 'NO_PRIZES' });
  return res.json({ ok: true, confirmed: out, confirmed_at: at });
}
