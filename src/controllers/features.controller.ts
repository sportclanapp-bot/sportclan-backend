import { createInvite, tournamentName, personName } from '../utils/tournamentInvites'; // SEC-W-8
import { matchNamesForNotice } from '../utils/matchNames';
import { BOARD_PREVIEW } from '../utils/sportLeaders';
import { deleteMatching } from '../utils/softDelete';
import { allRows, selectAll, selectAllIn, pagedRead, pagedReadIn } from '../utils/selectAll';
import { rankExtrasFor } from '../utils/rankExtras';
import { applyDeciders } from './decider.controller';
import { sportBoards, type SportLeaderMatch, type Board } from '../utils/sportLeaders';
import { carromBoardCounts } from '../utils/carromCounts'; // CR-9 B
import { eventsAsStood } from '../utils/correctionMask'; // CR-9 B
import { hideTestFor, excludeTest, testUserIdSet } from '../utils/testContent';
import { Request, Response } from 'express';
import { logChange } from '../utils/tournamentChanges'; // F-R1-18 (P2C-8)
import { supabase } from '../utils/supabase';
import { tableInputs, pointsAdjustMap, type PointAdjustment } from '../utils/tournamentSettings';
import { qeMarks, finalMarks, tableQualifyingPlaces } from '../utils/qeMarks';
import { rootTournamentId } from '../utils/tournamentEvents';
import { sanitizeError } from '../utils/response';
import { activeSportIds } from '../utils/sports';
import { notifyUser, notifyUnlessBlocked, allowedRecipients, sendPushToUsers, matchAudienceIds } from '../utils/notify';
import { type BestPlacedWhy, rankTeams, rankTeamsDetailed, computeStats, pointsFor, bestPlacedAcrossGroups, openKnockoutPlaces, bestNextCount } from '../utils/standings';
import { settingsOf } from '../utils/tournamentSettings';
import { istDay, istDayStartIso } from '../utils/appTime';
import { formatTimeIst } from '../utils/scheduleFixtures';
import { fixtureSlotWords } from '../utils/fixtureSlot';
import { markNoticesNotCurrent, OFFICIAL_SEAT_NOTICES } from '../utils/staleNotices';
import { tellOrganisers } from '../utils/organiserNotices';
import { sportSlugOf } from '../utils/sportSlug';
import { REMINDER_LEAD_MS, REMINDER_TICK_MS, REMINDER_CATCHUP_MS, matchReminderBody } from '../utils/matchReminder';
import { isTournamentOrganiser } from '../utils/tournamentAuth';
import { countsForUser, countParticipantsByMatch } from '../utils/matchCounts';
import { plural } from '../utils/plural';
import { deletedIdSet, suspendedIdSet } from '../utils/activeUser';
import { blockedUserIds, targetUserHidden } from '../utils/blocks';
import { isUuid } from '../utils/uuid';
import { getSport, normSportSlug } from '../utils/sportCache';
import { sportTerms } from '../utils/sportTerms';
import { officialRoleLabel } from '../utils/officialRoleLabel';
import { LEADER_STATS, leaderUserIds, tournamentLeaders, type LeaderMatch, type StatsRow, type LeaderStat, ballBowled } from '../utils/tournamentLeaders';

// ────────────────────────────────────────────────────────────────────────────
// TOURNAMENT STANDINGS — points table with 3/1/0 scoring + NRR for cricket
// GET /tournaments/:id/standings
// ────────────────────────────────────────────────────────────────────────────

export async function getTournamentStandings(req: Request, res: Response) {
  try {
    const { id } = req.params;
    const { data: tournament } = await supabase
      .from('tournaments')
      .select('id, sport_id, format, tiebreaker_rules, qualifiers_per_group, settings, fixtures_generated, status, champion_team_id')
      .eq('id', id)
      .maybeSingle();
    if (!tournament) return res.status(404).json({ error: 'Tournament not found' });
    // Q31: a finished decider match puts its winner first in the draw of lots (once) before the table is ranked.
    const decided = await applyDeciders(tournament as any).catch(() => null);
    if (decided) (tournament as any).settings = decided.settings;

    // SC-377: which entries belong in a points table.
    //   · 'pending'  — NOT an entrant yet. Fixtures are generated from approved
    //     entries only, so a queued team was rendering as a phantom P0 row for a
    //     tournament it might never be in.
    //   · 'withdrawn' — kept, because matches it ALREADY PLAYED really happened.
    //     Dropping it outright silently deleted its opponents' earned points:
    //     if A beat B and B then withdrew, A's win vanished from A's own row.
    //     Its unplayed fixtures are walkovers (abandoned) and never score, so a
    //     withdrawal still awards nothing for matches that won't happen.
    const entries = await allRows(() => supabase
      .from('tournament_entries')
      .select('team_id, group_label, status, seed, entered_at, team:teams!team_id(id, name, short_name)')
      .eq('tournament_id', id)
      .in('status', ['approved', 'withdrawn']));
    // Stage 9 · T16: a box league's table is this round's boxes (an entry's box is its group).
    const boxRound = tournament.format === 'box' ? (settingsOf(tournament as { settings?: unknown }).box?.round ?? 1) : null;

    // Get completed matches
    const allMatches = await allRows(() => supabase
      .from('matches')
      .select('id, team_a_id, team_b_id, winner_team_id, score_summary, status, overs, group_label, round, bracket')
      .eq('tournament_id', id)
      // BUILD 1.4: a walkover after a withdrawal is stored abandoned WITH a
      // winner; it's a win. (A no-winner abandon is skipped by computeStats.)
      .in('status', ['completed', 'abandoned'])
      .is('voided_at', null)); // SC-424: a voided fixture is not a played fixture · Oct 2026: every row
    // FORMATS (28 Sep): a groups → knockout table is the GROUP table. It counted
    // every completed match, so once the knockout began a team's semi-final and
    // final added to its group played/won/points, while the order (ranked on
    // group matches only) no longer matched the numbers beside it.
    const isKnockoutMatch = (m: any) => !m.group_label && Number(m.round) >= 1;
    const matches = tournament.format === 'groups_knockout'
      ? (allMatches ?? []).filter((m: any) => !isKnockoutMatch(m))
      : boxRound != null ? (allMatches ?? []).filter((m: any) => Number(m.round) === boxRound)
      // Stage 13 · CR9: a Swiss's table is its rounds, not the knockout after them.
      : tournament.format === 'swiss' ? (allMatches ?? []).filter((m: any) => m.bracket !== 'ko')
      // P2C-13: a league's table is its league matches, not the play-offs after it.
      : (tournament.format === 'league' || tournament.format === 'round_robin') ? (allMatches ?? []).filter((m: any) => m.bracket !== 'ko')
      : allMatches;

    // Check if cricket for NRR
    const { data: sport } = await supabase.from('sports').select('slug').eq('id', tournament.sport_id).maybeSingle();
    const isCricket = sport?.slug === 'cricket';
    // BUILD 1.6: chess scores 1 / ½ / 0, not football's 3 / 1 / 0.
    // BUILD 4.1: the tournament's points template when it has one.
    const pts = pointsFor(sport?.slug, (tournament as any).settings);

    // SC-376: the table is built by the SHARED computeStats — the same function
    // rankTeams uses. It used to be a second, hand-rolled tally living only in
    // this controller, which is how the display and the ranking came to disagree:
    // the column said NRR while the order was decided by `scored - conceded`.
    // One source of truth now produces both, so they cannot drift again.
    // Badminton gap 6: with withdrawnResults 'delete' (BWF GCR), a withdrawn
    // entry and every result it played leave the table.
    const tin = tableInputs((tournament as any).settings, (entries ?? []).map((e: any) => e.team_id).filter(Boolean),
      (matches ?? []) as any[], (entries ?? []).filter((e: any) => e.status === 'withdrawn').map((e: any) => e.team_id));
    const teamIds = tin.teamIds;
    const stats = computeStats(teamIds, tin.matches as any, undefined, pts);

    const adjustOf = pointsAdjustMap((tournament as { settings?: unknown }).settings); // P2C-12
    const table = new Map<string, {
      teamId: string; team: string; teamShort: string | null; groupLabel: string | null; withdrawn: boolean;
      played: number; won: number; lost: number; drawn: number; points: number;
      scored: number; conceded: number; diff: number; noResult: number;
      points_for: number; points_against: number; points_diff: number;
      nrr: number | null; runsScored: number; oversFaced: number; runsConceded: number; oversBowled: number;
    }>();
    for (const e of entries ?? []) {
      if (!teamIds.includes(e.team_id)) continue; // gap 6: deleted with its results
      if (boxRound != null && !e.group_label) continue; // T16: a newcomer waits for the next round's boxes
      if (tournament.format === 'groups_knockout' && (tournament as { fixtures_generated?: boolean }).fixtures_generated && !e.group_label) continue; // TT2: a seed straight into the knockout plays no group
      const t = e.team as any;
      const s = stats.get(e.team_id)!;
      // A withdrawn team that never played is a phantom row — it has no record
      // to preserve and is no longer in the competition. Drop it. One that did
      // play stays, flagged, so its results still stand for its opponents.
      if ((e as any).status === 'withdrawn' && s.played === 0) continue;
      table.set(e.team_id, {
        teamId: e.team_id, team: t?.name ?? 'TBD', teamShort: t?.short_name ?? null, groupLabel: e.group_label ?? null,
        withdrawn: (e as any).status === 'withdrawn',
        // P2C-12: the organiser's points adjustment is in the points, and shown beside them.
        played: s.played, won: s.won, lost: s.lost, drawn: s.drawn, points: s.points + (adjustOf.get(e.team_id) ?? 0),
        ...(adjustOf.get(e.team_id) ? { points_adjust: adjustOf.get(e.team_id) } : {}),
        scored: s.scored, conceded: s.conceded, diff: s.diff,
        points_for: s.rallyFor, points_against: s.rallyAgainst, points_diff: s.rallyDiff, // badminton gap 10: rally points
        noResult: s.noResult, // BUILD 4.1
        // NRR is a cricket column; other sports keep the null the FE renders as '—'.
        nrr: isCricket ? s.nrr : null,
        runsScored: s.runsScored, oversFaced: s.oversFaced,
        runsConceded: s.runsConceded, oversBowled: s.oversBowled,
      });
    }

    // SC-89: rank with the shared tiebreak ladder (points -> head-to-head ->
    // score-diff -> score-scored -> team_id), honouring configured
    // tiebreaker_rules — the SAME function the KO-qualification path uses, so
    // display and qualification always agree. Ranking is per group (teams only
    // play within their group); a single 'default' group for league formats.
    const tiebreakerRules = ((tournament as any).tiebreaker_rules ?? []) as any[];
    const rows = Array.from(table.values());
    const byGroup = new Map<string, typeof rows>();
    for (const row of rows) {
      const g = row.groupLabel ?? 'default';
      (byGroup.get(g) ?? byGroup.set(g, []).get(g)!).push(row);
    }
    const orderIndex = new Map<string, number>();
    let running = 0;
    // Stage 8 · F8: fair play (when the order uses it) and the organiser's draws of lots.
    const extraFor = await rankExtrasFor(tournament as { settings?: unknown; tiebreaker_rules?: unknown }, tin.matches as Array<{ id: string; team_a_id?: string | null; team_b_id?: string | null }>, id);
    const level: Array<{ group: string | null; team_ids: string[] }> = [];
    // A draw of lots matters only once a group has played out: a group with a
    // match still to play (or a team that never played) isn't reported level.
    const { data: pendingRows } = await pagedRead(() => supabase.from('matches').select('group_label, round')
      .eq('tournament_id', id).in('status', ['scheduled', 'live']).is('voided_at', null));
    const pendingGroups = new Set(((pendingRows ?? []) as Array<{ group_label: string | null; round: number | null }>)
      .filter((m) => tournament.format !== 'groups_knockout' || !!m.group_label || !(Number(m.round) >= 1))
      .map((m) => m.group_label ?? 'default'));
    const byLot: Array<{ group: string | null; team_ids: string[] }> = [];
    // FF-L3-N4: neighbours that show the same net run rate but were ordered by the exact rate.
    const nrrExactOrder: Array<{ group: string | null; team_ids: string[] }> = [];
    let bestNext: { place: number; count: number; skipped: string[]; cut: { in: string; out: string; by: string } | null } | null = null;
    for (const g of Array.from(byGroup.keys()).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))) { // T16: Box 10 after Box 9
      const groupRows = byGroup.get(g)!;
      // SC-377: a withdrawn team is out of the competition — it keeps its played
      // record (so its opponents keep the points they earned) but it cannot hold
      // a qualifying position, so it is ranked below the live field rather than
      // sitting mid-table on points it can no longer defend.
      //
      // Rank the WHOLE group first, then move the withdrawn rows to the bottom.
      // Ranking a pre-filtered list instead would hide the withdrawn team's
      // fixtures from computeStats — which only counts a match when both sides
      // are in the set it was given — so a team that had beaten the leaver would
      // be ranked as if that win never happened while the table still showed the
      // points. That is exactly the display-vs-ranking split SC-89 exists to
      // prevent, and it reordered a live 3-point team below a 0-point one.
      const withdrawnIds = new Set(groupRows.filter((r) => r.withdrawn).map((r) => r.teamId));
      const lotsKey = g === 'default' ? '' : g;
      const detail = rankTeamsDetailed(groupRows.map((r) => r.teamId), tin.matches as any[], tiebreakerRules, pts, extraFor(lotsKey));
      const ranked = detail.order;
      // Teams level on every tie-break, until the organiser records a draw of lots.
      const playedOut = !pendingGroups.has(g) && !(tournament.format !== 'groups_knockout' && pendingGroups.size > 0);
      for (const cl of detail.level) if (playedOut && cl.every((tid) => (stats.get(tid)?.played ?? 0) > 0) && cl.some((id) => !withdrawnIds.has(id))) level.push({ group: g === 'default' ? null : g, team_ids: cl.filter((id) => !withdrawnIds.has(id)) });
      for (const cl of detail.byLot) byLot.push({ group: g === 'default' ? null : g, team_ids: cl });
      if (isCricket) {
        for (const run of detail.byExactNrr) {
          const live = run.filter((tid) => !withdrawnIds.has(tid)); // a withdrawn team sits at the bottom, not next to them
          if (live.length > 1) nrrExactOrder.push({ group: g === 'default' ? null : g, team_ids: live });
        }
      }
      // N-R7-147: a chess table's tie-break values, in the order's steps.
      for (const r of groupRows) { const tb = detail.tiebreaks.get(r.teamId); if (tb) (r as any).tiebreaks = tb; }
      for (const id of ranked.filter((i) => !withdrawnIds.has(i))) orderIndex.set(id, running++);
      for (const id of ranked.filter((i) => withdrawnIds.has(i))) orderIndex.set(id, running++);
    }
    // Stage 9 · T16: a ladder is in its positions (seed, then newcomers by when they joined).
    if (tournament.format === 'ladder') {
      const ladder = (entries ?? []).filter((e: any) => e.status === 'approved')
        .sort((a: any, b: any) => (a.seed ?? Infinity) - (b.seed ?? Infinity) || String(a.entered_at ?? '').localeCompare(String(b.entered_at ?? '')) || String(a.team_id).localeCompare(String(b.team_id)));
      orderIndex.clear();
      ladder.forEach((e: any, i: number) => { orderIndex.set(e.team_id, i); const r = table.get(e.team_id); if (r) (r as any).position = i + 1; });
      for (const r of rows) if (!orderIndex.has(r.teamId)) orderIndex.set(r.teamId, ladder.length + 1);
      // N-R7-S111: no tie-break orders a ladder, so nobody on it is 'level on every
      // tie-break' and no draw of lots applies (its tab asked for one, OBS-C6-1).
      level.length = 0;
      byLot.length = 0;
    }
    const standings = rows.sort(
      (a, b) => (orderIndex.get(a.teamId) ?? 0) - (orderIndex.get(b.teamId) ?? 0),
    );

    // Mark the configured number of qualifiers per group (default 2).
    if (tournament.format === 'groups_knockout') {
      const qpg = Math.max(1, Number((tournament as any).qualifiers_per_group ?? 2));
      const seen = new Map<string, number>();
      for (const row of standings) {
        if (row.withdrawn) continue;   // SC-377: a withdrawn team cannot qualify
        const g = row.groupLabel ?? 'default';
        const n = seen.get(g) ?? 0;
        if (n < qpg) (row as any).qualified = true;
        seen.set(g, n + 1);
      }
      // BUILD 4.5: with best third places on, the best next-placed teams that
      // will fill the knockout's byes are in a qualifying place too.
      // Stage 8: or the number of them the organiser chose (bestNext), ranked by the same tie-break order.
      const st8 = settingsOf(tournament as { settings?: unknown });
      if (st8.bestThirds || st8.bestNext != null) {
        const byGroupLive = new Map<string, string[]>();
        for (const row of standings) {
          if (row.withdrawn) continue;
          const g = row.groupLabel ?? 'default';
          (byGroupLive.get(g) ?? byGroupLive.set(g, []).get(g)!).push(row.teamId);
        }
        const groups = Array.from(byGroupLive.keys()).sort().map((g) => byGroupLive.get(g)!);
        // D-22 (G2-001 + L3 DA S1 / N3): the seeds straight into the knockout make room for more best next-placed
        // teams. After the draw the knockout's own first round says how big it is (a seed who withdrew since leaves a
        // place to fill), less the group qualifiers and the seeds still in (counted only when seeds were set, as the
        // seeding does); before it, the number the draw will take.
        const directSet = (st8.directSeeds ?? 0) > 0;
        const approvedN = ((entries ?? []) as Array<{ status?: string }>).filter((e) => e.status === 'approved').length;
        let count: number;
        if ((tournament as { fixtures_generated?: boolean }).fixtures_generated && st8.bestNext == null) {
          const { count: ko1n } = await supabase.from('matches').select('id', { count: 'exact', head: true })
            .eq('tournament_id', id).eq('round', 1).is('group_label', null).is('bracket', null);
          const directIn = directSet ? ((entries ?? []) as Array<{ status?: string; group_label?: string | null }>).filter((e) => e.status === 'approved' && !e.group_label).length : 0;
          const qualifiers = groups.reduce((n, gr) => n + Math.min(gr.length, qpg), 0);
          // no more than the groups that have a team in the next place (as bestNextCount caps the organiser's number)
          count = Math.min(Math.max(0, (ko1n ?? 0) * 2 - qualifiers - directIn), groups.filter((gr) => gr.length > qpg).length);
        } else {
          count = bestNextCount(st8, groups.map((gr) => gr.length), qpg, directSet ? Math.min(st8.directSeeds ?? 0, Math.max(0, approvedN - 2)) : 0);
        }
        const why: BestPlacedWhy = {};
        const best = new Set(bestPlacedAcrossGroups(groups, qpg, count, stats, tiebreakerRules, { ...extraFor(''), matches: tin.matches as any, pts }, why)); // Stage 11 · PB7: groups of different sizes compared fairly
        for (const row of standings) if (best.has(row.teamId)) (row as any).qualified = true;
        // N-R7-S112: the screen says which rule decided between the groups (SPP1-CHS-082).
        if (count > 0) bestNext = { place: qpg + 1, count, skipped: why.skipped ?? [], cut: why.cut ?? null };
      }
    }

    // P2C-25 (Dipak, 1 Dec 2026): Q / E once certain, by points only (qeMarks); a finished group by its order.
    const st8q = settingsOf(tournament as { settings?: unknown });
    const qePlaces = tableQualifyingPlaces(tournament as { format?: string | null; qualifiers_per_group?: number | null; settings?: unknown });
    if (qePlaces > 0) {
      const left = await allRows(() => supabase.from('matches').select('team_a_id, team_b_id, group_label, round, bracket')
        .eq('tournament_id', id).in('status', ['scheduled', 'live']).is('voided_at', null));
      const tableLeft = ((left ?? []) as Array<{ team_a_id: string | null; team_b_id: string | null; group_label: string | null; round: number | null; bracket?: string | null }>)
        .filter((m) => tournament.format === 'groups_knockout' ? !!m.group_label : m.bracket !== 'ko' && m.bracket !== 'playoff');
      const remaining = new Map<string, number>();
      for (const m of tableLeft) for (const t of [m.team_a_id, m.team_b_id]) if (t) remaining.set(t, (remaining.get(t) ?? 0) + 1);
      const perMatch = Math.max(Number(pts.win ?? 0), Number((pts as { walkoverWin?: number | null }).walkoverWin ?? 0));
      const nextOn = tournament.format === 'groups_knockout' && !!(st8q.bestThirds || st8q.bestNext != null);
      const groupsOf = new Map<string, typeof standings>();
      for (const r of standings) (groupsOf.get(r.groupLabel ?? 'default') ?? groupsOf.set(r.groupLabel ?? 'default', []).get(r.groupLabel ?? 'default')!).push(r);
      const allDone = [...groupsOf.values()].every((g) => g.every((r) => !(remaining.get(r.teamId) ?? 0)));
      for (const [g, grows] of groupsOf) {
        const done = grows.every((r) => !(remaining.get(r.teamId) ?? 0));
        const live = grows.filter((r) => !r.withdrawn);
        const marks = done
          ? finalMarks(live.map((r) => r.teamId), qePlaces, {
            nextPlace: nextOn,
            nextDecided: nextOn && allDone ? new Set(live.filter((r, i) => i === qePlaces && (r as { qualified?: boolean }).qualified).map((r) => r.teamId)) : null,
            unsettled: new Set(level.filter((lv) => (lv.group ?? 'default') === g).flatMap((lv) => lv.team_ids)),
          })
          : qeMarks(grows.map((r) => ({ id: r.teamId, points: r.points, remaining: remaining.get(r.teamId) ?? 0, out: r.withdrawn })), qePlaces, perMatch, { nextPlace: nextOn });
        for (const r of grows) { const mk = marks.get(r.teamId); if (mk) (r as { mark?: string }).mark = mk; }
      }
    }

    // SC-25: the FE StandingsRow reads team_name / team_id, but the rows carry
    // team / teamId — so every row rendered a blank name. Alias both (keep the
    // originals for any other consumer).
    const aliased = standings.map((r) => ({
      ...r,
      team_name: (r as any).team,
      team_short_name: (r as any).teamShort, // migration 110
      team_id: (r as any).teamId,
    }));

    // SC-268: sport slug → the FE picks the secondary standings column
    // (NRR cricket · GD football/hockey · PD basketball · none for rally/carrom).
    if (tournament.format === 'ladder') nrrExactOrder.length = 0; // a ladder is in its positions, not ordered by run rate
    // P2C-12: every adjustment with its reason, for the note under the table (everyone sees it).
    const adjustments = ((settingsOf(tournament as { settings?: unknown }) as { pointAdjustments?: PointAdjustment[] }).pointAdjustments ?? [])
      .map((a) => ({ id: a.id, team_id: a.team_id, points: a.points, reason: a.reason, at: a.at }));
    return res.json({ standings: aliased, ...(adjustments.length ? { adjustments } : {}), isCricket, sportSlug: sport?.slug ?? null, level, by_lot: byLot, ...(nrrExactOrder.length ? { nrr_exact_order: nrrExactOrder } : {}), deciders: tournament.format === 'ladder' ? [] : decided?.view ?? [], ...(bestNext ? { best_next: bestNext } : {}) });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// ────────────────────────────────────────────────────────────────────────────
// TOURNAMENT TOP PERFORMERS
// GET /tournaments/:id/top-performers
// ────────────────────────────────────────────────────────────────────────────

/** Cricket gap 2: the named accounts' names today, and which are deleted. */
async function leaderAccounts(ids: string[]): Promise<Record<string, { name: string | null; deleted: boolean }>> {
  if (ids.length === 0) return {};
  const { data } = await supabase.from('users').select('id, name, deleted_at').in('id', ids);
  return Object.fromEntries(((data ?? []) as Array<{ id: string; name: string | null; deleted_at: string | null }>)
    .map((u) => [u.id, { name: u.name, deleted: !!u.deleted_at }]));
}

/**
 * CR-9 B · a carrom match finished before its summary kept the queens covered (and the slams by kind): counted from its
 * board results (as they stood, under an open correction), once — a summary that has them is read as it is.
 */
async function fillCarromCounts(ms: Array<{ id: string; result_type?: string | null; score_summary?: SportLeaderMatch['score_summary'] }>): Promise<void> {
  const older = ms.filter((m) => m.score_summary && !m.score_summary.walkover && m.result_type !== 'walkover' && m.result_type !== 'awarded' && m.score_summary.queens == null);
  if (!older.length) return;
  const ids = older.map((m) => m.id);
  const rows = await eventsAsStood(await selectAllIn(ids, (c, f, to) => supabase.from('match_events').select('id, match_id, event_type, payload').eq('event_type', 'score').in('match_id', c).order('id').range(f, to)) as Array<{ match_id: string; event_type: string; payload: unknown }>,
    ids, (e) => e.event_type === 'score');
  for (const m of older) {
    const c = carromBoardCounts(rows.filter((e) => e.match_id === m.id));
    m.score_summary = { ...m.score_summary!, slams: c.slams, slam_kinds: c.slamKinds, queens: c.queens };
  }
}

/** Stage 8 · F6: cricket's boards in the generic shape. */
const CRICKET_BOARDS: Array<[LeaderStat, string, string, string]> = [
  ['runs', 'Most runs', 'run', 'runs'], ['wickets', 'Most wickets', 'wicket', 'wickets'], ['best_bowling', 'Best bowling', 'wicket', 'wickets'],
  ['sixes', 'Most sixes', 'six', 'sixes'], ['catches', 'Most catches', 'catch', 'catches'], ['player_of_tournament', 'Player of the tournament', 'pt', 'pts'],
];
export function cricketBoards(leaders: Record<LeaderStat, Array<{ user_id: string | null; name: string; team_id: string | null; team_name: string | null; value: number; detail: string }>>): Board[] {
  return CRICKET_BOARDS.map(([stat, title, one, many]) => ({ stat, title, one, many, kind: 'player' as const, rows: (leaders[stat] ?? []).map((r) => ({ user_id: r.user_id, team_id: r.team_id, name: r.name, team_name: r.team_name, value: r.value, detail: r.detail })) }));
}

/**
 * Stage 8 · F6 / F7: a tournament's leaderboards (and the matches they came
 * from) — for the Leaders tab and the computed awards. Null: no such tournament.
 */
export async function loadLeaders(id: string): Promise<null | {
  slug: string; topWins: Array<{ teamId: string; teamName: string; wins: number }>; performers: unknown[];
  leaders: ReturnType<typeof tournamentLeaders> | null; boards: Board[];
  played: Array<{ id: string; team_a_id: string | null; team_b_id: string | null }>; teamMap: Map<string, string>;
}> {
  const { data: tournament } = await supabase.from('tournaments').select('sport_id').eq('id', id).maybeSingle();
  if (!tournament) return null;
  const slug = normSportSlug((await getSport(String(tournament.sport_id)))?.slug);
  const cricket = slug === 'cricket';
  const matches = await allRows(() => supabase
    .from('matches')
    // Stage 8 · F6: every sport's boards read the score too (and its rollup).
    .select(cricket ? 'id, team_a_id, team_b_id, winner_team_id, status, players:score_summary->players' : 'id, team_a_id, team_b_id, winner_team_id, status, result_type, score_summary')
    .eq('tournament_id', id)
    // BUILD 1.4: a walkover (abandoned with a winner) is a win here too.
    .in('status', ['completed', 'abandoned'])
    // SC-428: a voided fixture doesn't count.
    .is('voided_at', null));
  // Audit #61: an abandoned match with no winner is a no-result — no draw, no
  // clean sheet, no stats; one with a winner (a walkover) counts only as a result.
  const played = ((matches ?? []) as unknown as Array<{ id: string; team_a_id: string | null; team_b_id: string | null; winner_team_id: string | null; status?: string; players?: LeaderMatch['players']; result_type?: string | null; score_summary?: SportLeaderMatch['score_summary'] }>)
    .filter((m) => m.status !== 'abandoned' || !!m.winner_team_id);
  const unplayed = (m: { status?: string }) => m.status === 'abandoned';
  const winCount = new Map<string, number>();
  // N-R7-S41: a bye (one side, no opponent) isn't a win.
  for (const m of played) if (m.winner_team_id && m.team_a_id && m.team_b_id) winCount.set(m.winner_team_id, (winCount.get(m.winner_team_id) ?? 0) + 1);
  const teamIds = Array.from(new Set([...winCount.keys(), ...played.flatMap((m) => [m.team_a_id, m.team_b_id]).filter((x): x is string => !!x)]));
  const teams = await selectAllIn(teamIds, (c, f, to) => supabase.from('teams').select('id, name').in('id', c).order('id').range(f, to));
  const teamMap = new Map<string, string>((teams ?? []).map((t: any) => [t.id, t.name]));
  const topWins = Array.from(winCount.entries())
    .map(([teamId, wins]) => ({ teamId, teamName: teamMap.get(teamId) ?? 'Unknown', wins }))
    .sort((a, b) => b.wins - a.wins)
    .slice(0, 3);
  if (!cricket) {
    const sm = played.map((m) => (unplayed(m)
      ? { id: m.id, team_a_id: m.team_a_id, team_b_id: m.team_b_id, winner_team_id: m.winner_team_id, result_type: 'walkover', score_summary: { walkover: true } }
      : { id: m.id, team_a_id: m.team_a_id, team_b_id: m.team_b_id, winner_team_id: m.winner_team_id, result_type: m.result_type ?? null, score_summary: m.score_summary ?? null }));
    if (slug === 'carrom') await fillCarromCounts(sm); // CR-9 B: a match finished before the summary kept queens
    const ids = [...new Set(sm.flatMap((m) => Object.keys(m.score_summary?.players ?? {})).filter((x) => !x.startsWith('guest:')))];
    const boards = sportBoards(slug, sm, Object.fromEntries(teamMap) as Record<string, string>, await leaderAccounts(ids));
    return { slug, topWins, performers: [], leaders: null, boards, played, teamMap };
  }
  const older = played.filter((m) => !unplayed(m) && (!m.players || Object.keys(m.players).length === 0)).map((m) => m.id);
  let statsRows: StatsRow[] = [];
  if (older.length) {
    // Oct 2026: every row (22 a match — an unpaged read stopped at about 45 matches).
    const rows = await selectAllIn(older, (c, f, to) => supabase
      .from('innings_stats')
      .select('match_id, user_id, team_id, runs, balls_faced, sixes, is_out, bowling_overs, bowling_runs, bowling_wickets, catches, runouts, stumpings, user:user_id (name)')
      .in('match_id', c).order('id').range(f, to));
    statsRows = ((rows ?? []) as any[]).map((r) => ({ ...r, name: (Array.isArray(r.user) ? r.user[0]?.name : r.user?.name) ?? null }));
  }
  // R1 run F-R1-11 (AD-16, ICC): a no-result match where play happened (a ball bowled) keeps its players' runs and
  // wickets — the result is still a no-result in the table; a walkover or a no-result before a ball adds nothing.
  const nrWithPlay = ((matches ?? []) as unknown as Array<{ id: string; team_a_id: string | null; team_b_id: string | null; winner_team_id: string | null; status?: string; players?: LeaderMatch['players'] }>)
    .filter((m) => m.status === 'abandoned' && ballBowled(m.players)); // P2C-28 (Dipak: A): any abandoned match with a ball bowled — a knockout one decided on a rule too
  const leaderMatches = [...played.filter((m) => !unplayed(m)), ...nrWithPlay].map((m) => ({ id: m.id, team_a_id: m.team_a_id, team_b_id: m.team_b_id, players: m.players ?? null }));
  const leaders = tournamentLeaders(leaderMatches, statsRows, Object.fromEntries(teamMap) as Record<string, string>, await leaderAccounts(leaderUserIds(leaderMatches, statsRows)));
  const performers = LEADER_STATS.flatMap((st) => leaders[st]);
  return { slug, topWins, performers, leaders, boards: cricketBoards(leaders), played, teamMap };
}

/**
 * GET /tournaments/:id/leaders/:stat?offset=&limit= — audit #78: one board,
 * a page at a time (everyone is on it). `limit` is a page size (1–100, 20 by
 * default), not a cap: has_more says whether to ask again.
 */
export async function getTournamentLeaderBoard(req: Request, res: Response) {
  try {
    const r = await loadLeaders(String(req.params.id));
    if (!r) return res.status(404).json({ error: 'Tournament not found' });
    const board = r.boards.find((b) => b.stat === String(req.params.stat));
    if (!board) return res.status(404).json({ error: 'No such board.', code: 'NO_BOARD' });
    const offset = Math.max(0, Math.floor(Number(req.query.offset ?? 0)) || 0);
    const limit = Math.min(100, Math.max(1, Math.floor(Number(req.query.limit ?? 20)) || 20));
    const rows = board.rows.slice(offset, offset + limit);
    return res.json({ board: { ...board, rows }, offset, total: board.rows.length, has_more: offset + rows.length < board.rows.length });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

export async function getTournamentTopPerformers(req: Request, res: Response) {
  try {
    const r = await loadLeaders(String(req.params.id));
    if (!r) return res.status(404).json({ error: 'Tournament not found' });
    // `topWins` stays for older apps; `leaders` is cricket's by stat (null for
    // other sports); Stage 8 · F6: `boards` is every sport's, generic.
    // Audit #78: each board's first rows and how many it holds; the app pages
    // the rest from GET /tournaments/:id/leaders/:stat. (Older apps get the
    // same first rows they always showed.)
    const head = <T,>(rows: T[]) => rows.slice(0, BOARD_PREVIEW);
    const leaders = r.leaders ? Object.fromEntries(Object.entries(r.leaders).map(([k, v]) => [k, head(v as unknown[])])) : null;
    const performers = LEADER_STATS.flatMap((st) => (leaders?.[st] as unknown[] | undefined) ?? []);
    return res.json({
      topWins: r.topWins, performers: r.leaders ? performers : r.performers, leaders,
      boards: r.boards.map((b) => ({ ...b, rows: head(b.rows), total: b.rows.length })),
    });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// ────────────────────────────────────────────────────────────────────────────
// TOURNAMENT OFFICIALS
// ────────────────────────────────────────────────────────────────────────────

// Must match the tournament_officials.role CHECK (migration 036). 'organiser'
// was listed here too, but the CHECK refuses it, so adding one passed this
// check and then 500'd on the insert. Organisers are co-organisers (064).
export const OFFICIAL_ROLES = ['umpire', 'referee', 'scorer', 'commentator', 'assistant', 'chief_referee', 'deputy_referee', 'pairings', 'sector', 'fair_play']; // Stage 8 · F11: + assistant (migration 125) · Stage 10 · TT12: + the tournament's referee and deputy (migration 134) · Stage 12 · CH11: + pairings, sector, fair-play arbiters (migration 138)

export async function addTournamentOfficial(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { user_id, role } = req.body || {};
    if (!user_id || !role) return res.status(400).json({ error: 'user_id and role required' });
    // Phase 3 B08-F11: a bad id or an unknown person 500'd, and the role took
    // any text (3000 characters, an object). The app offers these four.
    if (!isUuid(user_id)) return res.status(400).json({ error: 'user_id must be a valid person.' });
    if (typeof role !== 'string' || !OFFICIAL_ROLES.includes(role)) {
      return res.status(400).json({ error: `role must be one of: ${OFFICIAL_ROLES.join(', ')}` });
    }
    const id = await rootTournamentId(String(req.params.id)); // badminton gap 1: kept on the tournament

    const { data: tournament } = await supabase.from('tournaments').select('created_by, sport_id').eq('id', id).maybeSingle();
    if (!tournament) return res.status(404).json({ error: 'Tournament not found' });
    if (!(await isTournamentOrganiser(id, userId))) return res.status(403).json({ error: 'Only organiser can add officials' });
    // Stage 12 · CH11: the pairings / sector / anti-cheating arbiters only where the sport has them (chess).
    // E-076 (Round 6): likewise a deputy only where the sport has one (not volleyball, basketball,
    // hockey, football, cricket), and an assistant only where it has assistant officials (not carrom) —
    // the roles the app offers each sport.
    if (role === 'pairings' || role === 'sector' || role === 'fair_play' || role === 'deputy_referee' || role === 'assistant') {
      const slug = (await getSport((tournament as { sport_id?: string }).sport_id ?? ''))?.slug;
      const terms = sportTerms(slug);
      const has = role === 'deputy_referee' ? !!terms.deputyReferee
        : role === 'assistant' ? terms.assistants.length > 0
          : !!terms.deskRoles[role];
      if (!has) return res.status(400).json({ error: 'This sport doesn’t have that official.', code: 'ROLE_NOT_IN_SPORT' });
    }
    const { data: person } = await supabase.from('users').select('id').eq('id', user_id).is('deleted_at', null).maybeSingle();
    if (!person) return res.status(404).json({ error: 'User not found' });

    // Phase 5 security SEC-W-8 (S-21, Dipak 12 Dec 2026): naming someone else an official is an invitation they accept
    // (Invitations → Accept official role); the role is theirs only then. Never across a block. Naming yourself, and
    // the accepted invitation's replay, add it at once as before.
    const accepted = (req as { internal?: { acceptedInvite?: boolean } }).internal?.acceptedInvite === true;
    if (user_id !== userId && !accepted) {
      const { data: has } = await supabase.from('tournament_officials').select('id').eq('tournament_id', id).eq('user_id', user_id).eq('role', role).limit(1);
      if ((has ?? []).length) return res.json({ success: true, alreadyAdded: true });
      const slug = (await getSport((tournament as { sport_id?: string }).sport_id ?? ''))?.slug ?? null;
      const roleWords = officialRoleLabel(slug, role);
      const [tn, by] = await Promise.all([tournamentName(id), personName(userId)]);
      const inv = await createInvite({ kind: 'official', tournamentId: id, userId: user_id, invitedBy: userId, role,
        title: 'Be a tournament official?', body: `${by} asks you to be ${/^[AEIOU]/.test(roleWords) ? 'an' : 'a'} ${roleWords.toLowerCase()} for ${tn}. Accept or decline under Invitations.` });
      return res.status(inv.status).json(inv.body);
    }

    const { data, error } = await supabase
      .from('tournament_officials')
      .insert({ tournament_id: id, user_id, role })
      .select('*')
      .single();
    if (error?.code === '23505') return res.json({ success: true, alreadyAdded: true });
    if (error) return res.status(500).json({ error: sanitizeError(error) });
    { const { data: who } = await supabase.from('users').select('name').eq('id', user_id).maybeSingle(); await logChange({ tournament_id: String(id), kind: 'official_changed', actor_id: userId, after: { role, user_id, name: (who as { name?: string | null } | null)?.name ?? null } }); } // F-R1-18

    // Notify the assigned official (consent-by-notification; they can step down
    // via self-remove). Block-respecting, best-effort — never fail the assign.
    try {
      const { data: t } = await supabase.from('tournaments').select('name').eq('id', id).maybeSingle();
      // Audit #86: the role in the sport's words ("Chief arbiter", "Match referee"), not the stored key.
      const slug = (await getSport((tournament as { sport_id?: string }).sport_id ?? ''))?.slug ?? null;
      const roleWords = officialRoleLabel(slug, role);
      await notifyUnlessBlocked(userId, {
        userId: user_id,
        type: 'assigned_as_official',
        title: 'You’re a tournament official',
        body: `You were assigned as ${/^[AEIOU]/.test(roleWords) ? 'an' : 'a'} ${roleWords.toLowerCase()} for ${t?.name ?? 'a tournament'}.`,
        data: { tournamentId: id, actorId: userId, role },
      });
    } catch { /* best-effort */ }
    return res.json({ official: data });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

/**
 * Q40 (Dipak, 21 Nov 2026: A) · N-R6-E109: an official removed from a tournament (or stepping down)
 * comes off the umpire / scorer seat of every fixture not yet finished (scheduled or live) in it and
 * its events; the organiser names someone else. Finished fixtures keep who officiated them. Only when
 * no other official role of theirs in the tournament remains. Returns how many seats were cleared.
 */
export async function clearRemovedOfficialSeats(rootId: string, officialUserId: string): Promise<number> {
  return (await clearRemovedOfficialSeatList(rootId, officialUserId)).length;
}

/** E64-024: a fixture an official came off — which seat, its names, when and where. */
export type ClearedSeat = { match_id: string; seat: 'umpire' | 'scorer'; label: string; when: string | null };

/** Q40, as above — and (E64-024) the fixtures each seat came off, for the notices. */
async function clearRemovedOfficialSeatList(rootId: string, officialUserId: string): Promise<ClearedSeat[]> {
  const { data: still } = await supabase.from('tournament_officials').select('id')
    .eq('tournament_id', rootId).eq('user_id', officialUserId).limit(1);
  if ((still ?? []).length > 0) return [];
  const { data: events } = await pagedRead(() => supabase.from('tournaments').select('id').eq('parent_id', rootId));
  const family = [rootId, ...((events ?? []) as Array<{ id: string }>).map((e) => e.id)];
  const cleared: ClearedSeat[] = [];
  for (const seat of ['umpire_id', 'scorer_id'] as const) {
    const { data } = await supabase.from('matches').update({ [seat]: null })
      .in('tournament_id', family).eq(seat, officialUserId).in('status', ['scheduled', 'live'])
      .select('id, team_a_id, team_b_id, team_a_name, team_b_name, scheduled_at, ground_label');
    for (const m of (data ?? []) as Array<{ id: string; team_a_id?: string | null; team_b_id?: string | null; team_a_name?: string | null; team_b_name?: string | null; scheduled_at?: string | null; ground_label?: string | null }>) {
      cleared.push({
        match_id: m.id,
        seat: seat === 'umpire_id' ? 'umpire' : 'scorer',
        label: (await matchNamesForNotice(m)) ?? `${m.team_a_name || 'TBD'} vs ${m.team_b_name || 'TBD'}`,
        when: fixtureSlotWords(m.scheduled_at, m.ground_label),
      });
    }
  }
  return cleared;
}

/** E64-024: "the umpire for JM Road Jaguars vs TBD on Sun 6 Dec · 1:50 pm · Baner 1" (and "or 2 other matches"). */
export function seatsWords(seats: ClearedSeat[], officialWord: string): string {
  if (!seats.length) return '';
  const first = seats[0]!;
  const role = first.seat === 'umpire' ? officialWord.toLowerCase() : 'scorer';
  const rest = seats.length - 1;
  return `the ${role} for ${first.label}${first.when ? ` on ${first.when}` : ''}${rest > 0 ? ` or ${plural(rest, 'other match', 'other matches')}` : ''}`;
}

export async function removeTournamentOfficial(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { officialId } = req.params;
    const id = await rootTournamentId(String(req.params.id)); // badminton gap 1
    const { data: tournament } = await supabase.from('tournaments').select('created_by, name, sport_id').eq('id', id).maybeSingle();
    if (!tournament) return res.status(404).json({ error: 'Tournament not found' });

    // An official may STEP DOWN (self-remove), mirroring team self-leave; the
    // organiser may remove anyone.
    const { data: official } = await supabase
      .from('tournament_officials').select('user_id, role').eq('id', officialId).eq('tournament_id', id).maybeSingle();
    if (!official) return res.status(404).json({ error: 'Official not found' });
    const isOrganiser = await isTournamentOrganiser(id, userId);
    const isSelf = official.user_id === userId;
    if (!isOrganiser && !isSelf) {
      return res.status(403).json({ error: 'Only the organiser or the official themselves can remove' });
    }

    await deleteMatching('tournament_officials', (q) => q.eq('id', officialId).eq('tournament_id', id), userId, 'removed by an organiser'); // audit #25
    { const { data: who } = await supabase.from('users').select('name').eq('id', official.user_id).maybeSingle(); await logChange({ tournament_id: String(id), kind: 'official_changed', actor_id: userId, before: { role: official.role, user_id: official.user_id, name: (who as { name?: string | null } | null)?.name ?? null } }); } // F-R1-18
    const seats = await clearRemovedOfficialSeatList(id, official.user_id as string);
    // E64-024: the person taken off is told (and which fixture they won't officiate), the
    // notices that said they would are marked no longer current, and the organisers learn
    // which fixtures now have nobody (in the reply; and by a notice when an official steps down).
    const tName = (tournament as { name?: string | null }).name ?? 'the tournament';
    const officialWord = sportTerms(await sportSlugOf((tournament as { sport_id?: string | null }).sport_id)).official;
    const offId = official.user_id as string;
    try {
      await markNoticesNotCurrent(offId, ['assigned_as_official'], { tournamentId: id, role: String((official as { role?: string }).role ?? '') });
      for (const s of seats) await markNoticesNotCurrent(offId, OFFICIAL_SEAT_NOTICES, { matchId: s.match_id });
      if (!isSelf) {
        // Someone who keeps another role here is told only of the one they lost.
        const { data: kept } = await supabase.from('tournament_officials').select('id').eq('tournament_id', id).eq('user_id', offId).limit(1);
        const roleWords = officialRoleLabel(await sportSlugOf((tournament as { sport_id?: string | null }).sport_id), String((official as { role?: string }).role ?? '')).toLowerCase();
        await notifyUnlessBlocked(userId, {
          userId: offId,
          type: 'removed_as_official',
          title: 'You’re no longer an official',
          body: (kept ?? []).length
            ? `You’re no longer ${/^[aeiou]/.test(roleWords) ? 'an' : 'a'} ${roleWords} for ${tName}.`
            : `You’re no longer an official for ${tName}.${seats.length ? ` You won’t be ${seatsWords(seats, officialWord)}.` : ''}`,
          data: { tournamentId: id, ...(seats[0] ? { matchId: seats[0].match_id } : {}) },
        });
      } else if (seats.length) {
        const { data: me } = await supabase.from('users').select('name').eq('id', userId).maybeSingle();
        await tellOrganisers(id, userId, {
          type: 'removed_as_official',
          title: `${seats.length === 1 ? 'A fixture has' : `${plural(seats.length, 'fixture', 'fixtures')} have`} no ${seats.some((x) => x.seat === 'umpire') ? officialWord.toLowerCase() : 'scorer'}`,
          body: `${(me as { name?: string } | null)?.name ?? 'An official'} stepped down from ${tName}: ${seats.map((x) => x.label).join(', ')} ${seats.length === 1 ? 'has' : 'have'} nobody in that seat now. Name someone on the match: ${officialWord} & scorer.`,
          data: { tournamentId: id, matchId: seats[0]!.match_id },
        });
      }
    } catch { /* best-effort */ }
    return res.json({ success: true, fixtures_cleared: seats.length, unofficiated: seats });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

export async function getTournamentOfficials(req: Request, res: Response) {
  try {
    const id = await rootTournamentId(String(req.params.id)); // badminton gap 1: the tournament's officials
    // B08-F19: an unknown tournament is a 404, not an empty list.
    const { data: tournament } = await supabase.from('tournaments').select('id').eq('id', id).maybeSingle();
    if (!tournament) return res.status(404).json({ error: 'Tournament not found' });
    const { data, error } = await pagedRead(() => supabase
      .from('tournament_officials')
      .select('id, role, created_at, user:users!user_id(id, name, username, profile_picture_url, deleted_at)')
      .eq('tournament_id', id));
    if (error) return res.status(500).json({ error: sanitizeError(error) });
    // N-RWG1-15 (launch test plan): a deleted account isn't an official any more — it was offered as
    // 'Deleted User' to name as a match's umpire / scorer, and saving it failed.
    const live = ((data ?? []) as Array<{ user?: { deleted_at?: string | null } | null }>)
      .filter((o) => o.user && !o.user.deleted_at)
      .map((o) => ({ ...o, user: o.user ? (({ deleted_at: _gone, ...u }) => u)(o.user) : o.user }));
    return res.json({ officials: live });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// ────────────────────────────────────────────────────────────────────────────
// FEATURE 20 — Tournament Analytics
// GET /tournaments/:id/analytics
// ────────────────────────────────────────────────────────────────────────────

export async function getTournamentAnalytics(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { id } = req.params;
    const { data: t } = await supabase.from('tournaments').select('created_by').eq('id', id).maybeSingle();
    if (!t) return res.status(404).json({ error: 'Tournament not found' });
    if (!(await isTournamentOrganiser(id, userId))) return res.status(403).json({ error: 'Only the organiser can view analytics' });

    // SC-396: these were derived from `.length` of an UNBOUNDED select, so for a
    // tournament with more fixtures than PostgREST's implicit row cap the counts
    // were a page length and completion_percentage was computed off it. Counted
    // server-side instead — the same class as SC-370/SC-296.
    const [entriesRes, totalRes, completedRes, pendingRes] = await Promise.all([
      // B08-F14: the teams in it — withdrawn and pending rows made this read 6
      // beside the Overview's 4/4.
      supabase.from('tournament_entries').select('id', { count: 'exact', head: true }).eq('tournament_id', id).eq('status', 'approved'),
      // SC-428: a voided fixture is not a fixture for progress purposes either.
      supabase.from('matches').select('id', { count: 'exact', head: true }).eq('tournament_id', id).is('voided_at', null),
      supabase.from('matches').select('id', { count: 'exact', head: true }).eq('tournament_id', id).eq('status', 'completed').is('voided_at', null),
      supabase.from('matches').select('id', { count: 'exact', head: true }).eq('tournament_id', id).in('status', ['scheduled', 'live']).is('voided_at', null),
    ]);

    const completed = completedRes.count ?? 0;
    const totalMatches = totalRes.count ?? 0;

    return res.json({
      registrations_count: entriesRes.count ?? 0,
      matches_completed: completed,
      matches_pending: pendingRes.count ?? 0,
      // Guard the divisor, and report 0% (not 100%) for a tournament with no
      // fixtures — `|| 1` previously made 0/1 read as 0% by luck, not intent.
      completion_percentage: totalMatches > 0 ? Math.round((completed / totalMatches) * 100) : 0,
    });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// ────────────────────────────────────────────────────────────────────────────
// FEATURE 18 — Publish Scheduled Posts
// GET /dev/publish-scheduled-posts
// ────────────────────────────────────────────────────────────────────────────

export async function publishScheduledPosts(_req: Request, res: Response) {
  try {
    return res.json(await runPublishScheduledPosts());
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// ────────────────────────────────────────────────────────────────────────────
// FEATURE 1 — Season Recap
// GET /users/:id/season-recap
// ────────────────────────────────────────────────────────────────────────────

export async function getSeasonRecap(req: Request, res: Response) {
  const { id } = req.params;
  // B04-F2: hidden like the profile itself when the target is deleted or blocked.
  if (await targetUserHidden(id, req.userId)) return res.status(404).json({ error: 'User not found' });
  try {
    // Current season = last 90 days
    const since = new Date(Date.now() - 90 * 86400000).toISOString();

    const [profilesRes, matchesRes, giftsRecvRes, giftsSentRes, followsRes] = await Promise.all([
      supabase.from('user_sport_profiles')
        .select('sport_id, rating, matches_played, wins, losses, draws')
        .eq('user_id', id),
      // Oct 2026 sweep: one read stopped at 1000 rows (PostgREST's cap), and the
      // 90-day matches / W-L-D with it. Every page is read.
      selectAll((from, to) => supabase.from('match_participants')
        // SC-413: is_ranked is required to apply the SC-283 rule below.
        // SC-424: voided_at is selected so countsTowardRecord can exclude it.
        // F188/F189: the sides' names and the tournament, so it can tell a bye.
        .select('match_id, team_side, match:matches!inner(id, sport_id, status, is_ranked, winner_team_id, team_a_id, team_b_id, team_a_name, team_b_name, tournament_id, score_summary, created_at, voided_at)')
        .eq('user_id', id)
        .gte('match.created_at', since)
        .order('match_id', { ascending: true })
        .range(from, to)).then((data) => ({ data })),
      supabase.from('gift_transactions')
        .select('id', { count: 'exact', head: true })
        .eq('receiver_id', id)
        .gte('created_at', since),
      supabase.from('gift_transactions')
        .select('id', { count: 'exact', head: true })
        .eq('sender_id', id)
        .gte('created_at', since),
      supabase.from('follow_relationships')
        .select('id', { count: 'exact', head: true })
        .eq('following_id', id)
        .gte('created_at', since),
    ]);

    const profiles = profilesRes.data ?? [];

    // SC-320: derive W/L/D from the 90-day COMPLETED matches — NOT lifetime
    // user_sport_profiles totals. The card is "your last 90 days", so mixing a
    // lifetime win count with a 90-day match count let wins EXCEED totalMatches
    // (a visible lie). winner_side (set at completion) is authoritative; fall
    // back to winner_team_id → side for team matches that predate it. Missing
    // both (unscored / abandoned-as-completed) counts as a draw, not a phantom win.
    // SC-413: the recap counted EVERY completed participation, while
    // matches_played applies the SC-283 anti-farm rule (casual needs >=2 real
    // participants). That let a solo-vs-phantom match show as "1 match" in the
    // 90-day panel while the lifetime header — correctly — showed 0. Both now go
    // through countsTowardRecord, so the two cannot diverge again.
    const rows = (matchesRes.data ?? []) as any[];
    const participantCounts = await countParticipantsByMatch(
      rows.map((r) => r.match?.id).filter(Boolean),
    );

    let wins = 0, losses = 0, draws = 0, totalMatches = 0;
    for (const row of rows) {
      const m = row.match;
      // N-R4-9: counted for this person as the Profile counted it (the result's own list since Audit #56).
      if (!countsForUser(m, id, participantCounts.get(m?.id) ?? 0)) continue;
      totalMatches += 1;
      const ss = (m.score_summary ?? {}) as Record<string, any>;
      let winnerSide: 'A' | 'B' | null = ss.winner_side ?? null;
      if (!winnerSide && m.winner_team_id) {
        if (m.winner_team_id === m.team_a_id) winnerSide = 'A';
        else if (m.winner_team_id === m.team_b_id) winnerSide = 'B';
      }
      // N-R7-S113 (SPP1-CHS-083): a drawn knockout chess game decided by Armageddon or the
      // organiser was a draw (N-SPP1-CHS-4: rated and recorded so); the tie-break only says who went through.
      if (ss.chess_tiebreak) winnerSide = null;
      if (!winnerSide) draws += 1;
      else if (winnerSide === row.team_side) wins += 1;
      else losses += 1;
    }

    // Best sport = highest rating
    const best = profiles.reduce((a: any, b: any) =>
      (b.rating ?? 0) > (a?.rating ?? 0) ? b : a, profiles[0] ?? null);

    return res.json({
      recap: {
        totalMatches,
        wins,
        losses,
        draws,
        bestSportId: best?.sport_id ?? null,
        bestRating: best?.rating ?? 0,
        giftsReceived: giftsRecvRes.count ?? 0,
        giftsGiven: giftsSentRes.count ?? 0,
        followersGained: followsRes.count ?? 0,
        sportProfiles: profiles,
      },
    });
  } catch {
    return res.status(500).json({ error: 'Could not generate season recap' });
  }
}

// ────────────────────────────────────────────────────────────────────────────
// FEATURE 3 — Player of the Week
// GET /leaderboard/player-of-week
// ────────────────────────────────────────────────────────────────────────────

// B03 (V245, D3): two variants — what a real viewer sees (test accounts
// removed) and what a test account sees (everyone) — so a test player can
// neither leak into nor be missing from the other audience's cached answer.
// N-RWG4-15 (launch test plan): the cache held the finished strip, the same for
// everyone for 24 hours — a player the viewer blocked kept showing, and an account
// deleted today stayed up to a day (a tap opened 'This player doesn't exist'). It
// holds the scored CANDIDATES now; each request drops the viewer's blocks and any
// account deleted since, then picks the top per sport — so the next player takes
// the card.
type PotwCandidate = {
  user_id: string; sport_id: string; rating: number; wins: number; matches_played: number;
  score: number; matches_this_week: number | null; user: { id: string; name: string | null; username: string | null; profile_picture_url: string | null };
};
const potwCache = new Map<'real' | 'test', { data: PotwCandidate[]; at: number }>();
const POTW_TTL = 24 * 60 * 60 * 1000; // 24h

/**
 * Completed, unvoided matches finished since `since`, keyed "user:sport".
 * null when the read fails, so the strip still shows (without the count)
 * rather than going blank.
 */
async function matchesThisWeek(userIds: string[], since: string): Promise<Map<string, number> | null> {
  if (userIds.length === 0) return new Map();
  const { data, error } = await pagedReadIn(userIds, (c) => supabase
    .from('match_participants')
    .select('user_id, match:matches!inner(sport_id, status, voided_at, completed_at)')
    .in('user_id', c)
    .eq('match.status', 'completed')
    .is('match.voided_at', null)
    .gte('match.completed_at', since));
  if (error) return null;
  const out = new Map<string, number>();
  for (const r of (data ?? []) as unknown as Array<{ user_id: string; match: { sport_id: string } | null }>) {
    if (!r.match) continue;
    const k = `${r.user_id}:${r.match.sport_id}`;
    out.set(k, (out.get(k) ?? 0) + 1);
  }
  return out;
}

export async function getPlayerOfWeek(req: Request, res: Response) {
  const hide = await hideTestFor(req.userId);
  const cacheKey = hide ? 'real' : 'test';
  try {
    const cached = potwCache.get(cacheKey);
    let candidates: PotwCandidate[];
    if (cached && Date.now() - cached.at < POTW_TTL) {
      candidates = cached.data;
    } else {
      candidates = await potwCandidates(hide);
      // Nobody active yet is not kept — the first match this week shows at once.
      if (candidates.length > 0) potwCache.set(cacheKey, { data: candidates, at: Date.now() });
    }
    // N-RWG4-15: per viewer, on every read — their blocks (either way), and
    // accounts deleted since the list was built.
    const ids = [...new Set(candidates.map((c) => c.user_id))];
    const [blocked, deletedNow, suspendedNow] = await Promise.all([blockedUserIds(req.userId), deletedIdSet(ids), suspendedIdSet(ids)]); // Q19 + Q46: and suspended

    // Top per sport
    // Audit #110: one card per PERSON too — someone top in three sports showed
    // three times. They keep their best-scoring sport; the others go to that
    // sport's next player.
    const seen = new Set<string>();
    const shownPeople = new Set<string>();
    const top: PotwCandidate[] = [];
    for (const c of candidates) {
      if (blocked.has(c.user_id) || deletedNow.has(c.user_id) || suspendedNow.has(c.user_id)) continue;
      if (seen.has(c.sport_id) || shownPeople.has(c.user_id)) continue;
      seen.add(c.sport_id);
      shownPeople.add(c.user_id);
      top.push(c);
    }
    return res.json({
      players: top.slice(0, 11).map((c) => ({
        user: c.user,
        sport_id: c.sport_id,
        rating: c.rating,
        wins: c.wins,
        matches_played: c.matches_played,
        matches_this_week: c.matches_this_week,
        score: Math.round(c.score),
      })),
    });
  } catch {
    return res.status(500).json({ error: 'Could not compute player of the week' });
  }
}

/** N-RWG4-15: everyone who could take a card this week, best first (the shared, cached part). */
async function potwCandidates(hide: boolean): Promise<PotwCandidate[]> {
  const weekAgo = new Date(Date.now() - 7 * 86400000).toISOString();
  // Get profiles with recent activity
  const { data: profiles } = await supabase
    .from('user_sport_profiles')
    .select('user_id, sport_id, rating, wins, matches_played, last_match_at')
    .gte('last_match_at', weekAgo)
    .order('rating', { ascending: false })
    .limit(100);
  if (!profiles || profiles.length === 0) return [];

  // B03: test accounts come out BEFORE the per-sport pick, or a sport whose
  // top scorer is a test account would lose its card instead of showing the
  // best real player.
  const testIds = hide ? await testUserIdSet([...new Set(profiles.map((p) => p.user_id as string))]) : new Set<string>();

  // Score = wins×3 + matches_played×1 + rating×0.01
  // B02-F6: deleted accounts go before the per-sport pick too — dropped after
  // it, a sport whose top scorer had deleted their account lost its card.
  const profileIds = [...new Set(profiles.map((p) => p.user_id as string))];
  const [deletedIds, suspendedIds] = await Promise.all([deletedIdSet(profileIds), suspendedIdSet(profileIds)]); // Q19 + Q46
  const scored = profiles.filter((p) => !testIds.has(p.user_id as string) && !deletedIds.has(p.user_id as string) && !suspendedIds.has(p.user_id as string)).map((p) => ({
    ...p,
    score: (p.wins ?? 0) * 3 + (p.matches_played ?? 0) * 1 + (p.rating ?? 0) * 0.01,
  }));
  scored.sort((a, b) => b.score - a.score);

  // B04 (V001, D1): the card says "3 matches this week", so count them — the
  // profile's matches_played is all-time. Completed, unvoided matches that
  // finished in the last 7 days, per player and sport, from the line-ups
  // (the same rows that give match credit). A candidate with none this week
  // (last_match_at can move on a void) is not shown.
  const weekly = await matchesThisWeek([...new Set(scored.map((p) => p.user_id as string))], weekAgo);
  const inWeek = scored.filter((p) => !weekly || weekly.get(`${p.user_id}:${p.sport_id}`));

  // Enrich with user info
  const { data: users } = await supabase
    .from('users')
    .select('id, name, username, profile_picture_url')
    .in('id', [...new Set(inWeek.map((p) => p.user_id as string))])
    .is('deleted_at', null); // SC-78: exclude soft-deleted players
  const userMap = new Map((users ?? []).map((u: any) => [u.id, u]));

  // SC-78: drop players whose account is soft-deleted.
  return inWeek.filter((p) => userMap.has(p.user_id)).map((p) => ({
    user_id: p.user_id as string,
    sport_id: p.sport_id as string,
    rating: p.rating,
    wins: p.wins,
    matches_played: p.matches_played,
    score: p.score,
    matches_this_week: weekly?.get(`${p.user_id}:${p.sport_id}`) ?? null,
    user: userMap.get(p.user_id),
  }));
}

// ────────────────────────────────────────────────────────────────────────────
// FEATURE 6 — Nearby Matches
// GET /matches/nearby?city_id=X
// ────────────────────────────────────────────────────────────────────────────

/** E64-002: a scheduled match stays "nearby" this long after its start (DISCOVERY_GRACE_HOURS, SC-441). */
const NEARBY_GRACE_HOURS = 6;

export async function getNearbyMatches(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { city_id, sport_id } = req.query as Record<string, string | undefined>;
    // E64-002: a bad id is a 400 (it reached the query), and the Sport Hub asks for its own sport.
    if ((city_id && !isUuid(city_id)) || (sport_id && !isUuid(sport_id))) return res.status(400).json({ error: 'Invalid id', code: 'INVALID_ID' });

    // Resolve city: param or user's own city
    let cityId = city_id;
    if (!cityId) {
      const { data: u } = await supabase.from('users').select('city_id').eq('id', userId).maybeSingle();
      cityId = u?.city_id ?? undefined;
    }
    if (!cityId) return res.json({ today: [], thisWeek: [], thisMonth: [] });

    const now = new Date();
    // E64 final f: "today" is the IST calendar day (as SC-392's smart match). setHours(23, 59, 59, 999) was the
    // host's day: on Render (UTC) today ran to 05:29 IST tomorrow, and from 00:00 to 05:30 IST today's matches
    // fell into "this week".
    const endOfToday = new Date(Date.parse(istDayStartIso(now)) + 86400000 - 1);
    const endOfWeek = new Date(now.getTime() + 7 * 86400000);
    const endOfMonth = new Date(now.getTime() + 30 * 86400000);

    // E64-002: a tournament's fixtures carry its city now (63 for a 64-team draw). This read stopped at
    // 50, oldest first — a fixture left unplayed weeks ago took a place, and a day of 32 fixtures pushed
    // the rest out. Now every match of the next 30 days (past 1,000 rows), live ones whenever they began,
    // scheduled ones from the 6-hour grace on (as the other discovery lists, SC-441).
    const hideTest = await hideTestFor(userId);
    const cols = 'id, sport_id, tournament_id, team_a_name, team_b_name, scheduled_at, venue, ground_label, status, is_open, players_needed';
    const inCity = (status: string) => {
      let q = supabase.from('matches').select(cols).eq('city_id', cityId).eq('status', status).is('voided_at', null).lte('scheduled_at', endOfMonth.toISOString());
      if (sport_id) q = q.eq('sport_id', sport_id);
      return hideTest ? excludeTest(q) : q; // B03 (V245, D3)
    };
    const graceIso = new Date(now.getTime() - NEARBY_GRACE_HOURS * 3600_000).toISOString();
    let matches: Array<{ sport_id: string; scheduled_at: string | null }>;
    try {
      const [live, scheduled] = await Promise.all([
        allRows<{ sport_id: string; scheduled_at: string | null }>(() => inCity('live')),
        allRows<{ sport_id: string; scheduled_at: string | null }>(() => inCity('scheduled').gte('scheduled_at', graceIso)),
      ]);
      matches = [...live, ...scheduled].sort((a, b) => String(a.scheduled_at ?? '').localeCompare(String(b.scheduled_at ?? '')));
    } catch (error) {
      return res.status(500).json({ error: sanitizeError(error as never) });
    }

    // SC-335: drop matches in out-of-scope sports (kabaddi/athletics).
    const activeIds = await activeSportIds();
    const all = (matches ?? []).filter((m: { sport_id: string }) => !activeIds || activeIds.includes(m.sport_id));
    const today = all.filter((m) => m.scheduled_at && new Date(m.scheduled_at) <= endOfToday);
    const thisWeek = all.filter((m) => m.scheduled_at && new Date(m.scheduled_at) > endOfToday && new Date(m.scheduled_at) <= endOfWeek);
    const thisMonth = all.filter((m) => m.scheduled_at && new Date(m.scheduled_at) > endOfWeek && new Date(m.scheduled_at) <= endOfMonth);

    return res.json({ today, thisWeek, thisMonth });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// ────────────────────────────────────────────────────────────────────────────
// FEATURE 9 — Smart Match Notification
// GET /dev/trigger-smart-match-notifications
// ────────────────────────────────────────────────────────────────────────────

// SC-93: the IST calendar day now lives in ../utils/appTime (one source of
// truth). Kept as a thin alias so existing scheduled-job dedupe callers here
// stay unchanged.
export function istDateStr(d: Date = new Date()): string {
  return istDay(d);
}

// Atomically claim "we're sending <jobType> to <userId> on <sentOn>". Returns
// true if this call won the claim (safe to send), false if it was already sent
// (unique violation on notification_sends). This makes the scheduled jobs safe
// to double-fire (multi-instance / overlapping runs) without duplicate pushes.
async function claimNotificationSend(userId: string, jobType: string, sentOn: string): Promise<boolean> {
  const { error } = await supabase
    .from('notification_sends')
    .insert({ user_id: userId, job_type: jobType, sent_on: sentOn });
  if (!error) return true;
  if ((error as { code?: string }).code === '23505') return false; // already sent today
  // On an unexpected error, fail closed (don't send) so we never risk a storm.
  return false;
}

// SC-143: undo a claim when the notification send FAILED, so the user is retried
// on the next run instead of being permanently marked-sent-but-unnotified (the
// dedup would otherwise block the retry forever). Best-effort — a stuck claim only
// delays one retry, never double-sends.
async function releaseNotificationSend(userId: string, jobType: string, sentOn: string): Promise<void> {
  try {
    await supabase
      .from('notification_sends')
      .delete()
      .eq('user_id', userId)
      .eq('job_type', jobType)
      .eq('sent_on', sentOn);
  } catch { /* best effort */ }
}

// SC-141: grouped row-count for `col IN ids` (+ optional filter), tallied in JS. One
// bounded fetch replaces N per-user COUNT(head) round-trips. The sets here are small
// (recent activity / a ≤100-user chunk), well under the fetch cap.
async function groupCount(
  table: string,
  col: string,
  ids: string[],
  apply?: (q: any) => any,
): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  if (ids.length === 0) return counts;
  // Oct 2026: every row (a .limit above 1000 was silently 1000), ids in chunks.
  const data = await selectAllIn(ids, (c, f, to) => {
    let q: any = supabase.from(table).select(col).in(col, c);
    if (apply) q = apply(q);
    return q.order('id').range(f, to);
  });
  for (const r of (data ?? []) as any[]) {
    const k = r[col] as string;
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return counts;
}

type NotifRow = { user_id: string; type: string; title: string; body: string; data: Record<string, unknown> };

// SC-141: batch a per-user daily notification job in chunks. Per chunk: one dedup
// lookup -> bulk claim -> bulk insert (per-row fallback on failure) -> best-effort
// push. Preserves the notification_sends dedup (at-most-once/day), the SC-143 claim/
// release (a failed row releases ONLY its own claim so it retries), and per-user
// failure isolation (a chunk-insert failure falls back to per-row — one bad row can
// never lose the chunk).
async function batchNotify(opts: {
  users: { id: string }[];
  jobType: string;
  sentOn: string;
  pushTitle: string;
  prepare: (chunkUsers: { id: string }[]) => Promise<{ rows: NotifRow[]; userIds: string[]; bodies: Map<string, string> }>;
  chunkSize?: number;
}): Promise<{ sent: number }> {
  const CHUNK = opts.chunkSize ?? 100;
  let sent = 0;
  for (let i = 0; i < opts.users.length; i += CHUNK) {
    const chunk = opts.users.slice(i, i + CHUNK);
    const ids = chunk.map((u) => u.id);
    // Dedup: who already got this job today.
    const { data: existing } = await supabase
      .from('notification_sends').select('user_id')
      .eq('job_type', opts.jobType).eq('sent_on', opts.sentOn).in('user_id', ids);
    const already = new Set((existing ?? []).map((r) => r.user_id as string));
    const fresh = chunk.filter((u) => !already.has(u.id));
    if (fresh.length === 0) continue;

    const { rows, userIds, bodies } = await opts.prepare(fresh);
    if (rows.length === 0) continue;

    // Claim (bulk). The single daily cron isn't concurrent, so this is race-free in
    // practice; the UNIQUE(user_id, job_type, sent_on) is the backstop.
    const { error: claimErr } = await supabase.from('notification_sends')
      .insert(userIds.map((uid) => ({ user_id: uid, job_type: opts.jobType, sent_on: opts.sentOn })));
    if (claimErr) continue; // concurrent claim conflict — retried next run

    const okIds: string[] = [];
    const { error: insErr } = await supabase.from('notifications').insert(rows);
    if (insErr) {
      // SC-141/SC-143: per-row fallback so one bad row can't lose the chunk; release
      // the claim of any row that still fails so it retries next run.
      for (let k = 0; k < rows.length; k++) {
        const { error: e2 } = await supabase.from('notifications').insert(rows[k]);
        if (e2) await releaseNotificationSend(userIds[k], opts.jobType, opts.sentOn);
        else okIds.push(userIds[k]);
      }
      console.warn(`[${opts.jobType}] chunk insert failed, per-row fallback`, insErr.message); // eslint-disable-line no-console
    } else {
      okIds.push(...userIds);
    }
    sent += okIds.length;

    // Push (best-effort) — one token fetch for the chunk, only for created rows.
    await sendPushToUsers(okIds.map((uid) => ({ userId: uid, type: opts.jobType, title: opts.pushTitle, body: bodies.get(uid) ?? '' })));
  }
  return { sent };
}

// ── Job: publish due scheduled posts (idempotent — nulling scheduled_at) ──────
export async function runPublishScheduledPosts(): Promise<{ published: number }> {
  const now = new Date().toISOString();
  // SC-350: stamp created_at at PUBLISH time, not compose time. The feed is ordered
  // (and keyset-paginated) on created_at, so clearing scheduled_at alone published
  // the post into its composition slot — a post written today for tomorrow 9am went
  // live already a day deep in the feed, i.e. effectively invisible. Scheduling a
  // post means it enters the feed when it publishes.
  // Safe for the monthly cap: the 5/month count is IST-month over created_at, and
  // scheduling is Premium-only while Premium bypasses the cap entirely — so moving
  // created_at can't hand anyone a free slot.
  const { data, error } = await supabase
    .from('community_posts')
    .update({ scheduled_at: null, created_at: now })
    .lte('scheduled_at', now)
    .not('scheduled_at', 'is', null)
    .is('deleted_at', null) // hard-delete list #1: a scheduled post deleted before its time never goes out
    .select('id');
  if (error) throw new Error(error.message);
  return { published: data?.length ?? 0 };
}

// ── Job: smart-match notifications (deduped per user/day) ─────────────────────
export async function runSmartMatchNotifications(): Promise<{ sent: number }> {
  const threeDaysAgo = new Date(Date.now() - 3 * 86400000).toISOString();
  // SC-392: "today" here must be the IST calendar day, not the server's local
  // midnight. On a UTC host setHours(0,0,0,0) is 05:30 IST, so open matches
  // scheduled between 00:00 and 05:30 IST today fell OUTSIDE the window and were
  // never notified, while tomorrow's early-hours matches were pulled in. The
  // dedupe key beside this already used istDateStr(), so the IST-awareness was
  // only half applied. Same class as the heatmap/streak fixes.
  const today = new Date(istDayStartIso());
  const tomorrow = new Date(today.getTime() + 86400000);
  const sentOn = istDateStr();

  // SC-67 (set-based): the previous SC-66 fix reached every eligible user but did
  // it with a per-user match query paginated over ALL ~10k inactive users — O(N)
  // sequential round-trips, minutes per run, HTTP timeouts. Instead:
  //   (1) ONE query for today's open matches, reduced to one per city, so we only
  //       ever consider cities that actually have something to notify about;
  //   (2) ONE query for inactive (>3d, city-not-null) users IN those cities;
  //   (3) a bounded claim+notify (no per-user SELECT — the match comes from the
  //       in-memory map). Work is O(open-match-cities + candidates-in-them), not
  //       O(all inactive users). Dedupe (notification_sends) is unchanged.
  const { data: openMatches } = await pagedRead(() => supabase
    .from('matches')
    .select('id, team_a_id, team_a_name, venue, city_id')
    .eq('is_open', true)
    // F-08: a full pickup stays is_open (migration 095) — only nudge towards one
    // with a slot, that hasn't started.
    .gt('players_needed', 0)
    .eq('status', 'scheduled')
    .gte('scheduled_at', today.toISOString())
    .lt('scheduled_at', tomorrow.toISOString())
    .not('city_id', 'is', null));
  if (!openMatches || openMatches.length === 0) return { sent: 0 };

  // One representative open match per city.
  const matchByCity = new Map<string, { id: string; team_a_id: string | null; team_a_name: string | null; venue: string | null }>();
  for (const m of openMatches) {
    const cid = m.city_id as string | null;
    if (cid && !matchByCity.has(cid)) {
      matchByCity.set(cid, { id: m.id as string, team_a_id: (m.team_a_id as string | null) ?? null, team_a_name: (m.team_a_name as string | null) ?? null, venue: (m.venue as string | null) ?? null });
    }
  }
  const cityIds = [...matchByCity.keys()];
  if (cityIds.length === 0) return { sent: 0 };

  // Inactive, city'd users only in the cities that have a match today.
  const { data: candidates } = await pagedRead(() => supabase
    .from('users')
    .select('id, city_id, name')
    .lt('last_active_at', threeDaysAgo)
    .in('city_id', cityIds)
    .is('deleted_at', null)); // SC-140: never notify a soft-deleted account
  const cands = (candidates ?? []).filter(
    (u) => u.city_id && matchByCity.has(u.city_id as string),
  );
  if (cands.length === 0) return { sent: 0 };

  // BULK dedupe: one query for who already got smart_match today, then send to
  // the rest in a single bulk insert each — no per-user round-trips. This is
  // O(few queries) regardless of how many candidates a busy city has (the
  // per-user claim loop above was still minutes for a ~200-user city). The
  // notification_sends UNIQUE(user_id, job_type, sent_on) remains the source of
  // truth for the dedupe.
  const { data: sentRows } = await supabase
    .from('notification_sends')
    .select('user_id')
    .eq('job_type', 'smart_match')
    .eq('sent_on', sentOn)
    .in('user_id', cands.map((u) => u.id as string));
  const already = new Set((sentRows ?? []).map((r) => r.user_id as string));
  let toSend = cands.filter((u) => !already.has(u.id as string));
  // SC-140: prefs gate the ROW — drop users who turned off the 'matches' category.
  const smAllowed = new Set(await allowedRecipients(toSend.map((u) => u.id as string), 'smart_match'));
  toSend = toSend.filter((u) => smAllowed.has(u.id as string));
  if (toSend.length === 0) return { sent: 0 };

  // Claim (bulk). The single daily cron isn't concurrent, so a bulk insert of
  // the not-yet-sent rows is race-free in practice; the UNIQUE constraint is the
  // backstop. Abort the send if the claim fails so we never notify without a
  // recorded send.
  const { error: claimErr } = await supabase
    .from('notification_sends')
    .insert(toSend.map((u) => ({ user_id: u.id as string, job_type: 'smart_match', sent_on: sentOn })));
  if (claimErr) return { sent: 0 };

  // E64 decisions D-30: a registered team's match stores no name ("null is looking for players"):
  // the team's own name, read once for the matches being sent about.
  const hostName = new Map<string, string>();
  {
    const used = new Set(toSend.map((u) => u.city_id as string));
    const reps = [...matchByCity].filter(([c]) => used.has(c)).map(([, m]) => m);
    const want = [...new Set(reps.filter((m) => !(m.team_a_name ?? '').trim() && m.team_a_id).map((m) => m.team_a_id as string))];
    const teams = want.length ? await selectAllIn<{ id: string; name: string | null }>(want, (c, f, to) => supabase.from('teams').select('id, name').in('id', c).order('id').range(f, to)).catch(() => []) : [];
    const byId = new Map(teams.map((t) => [t.id, t.name]));
    for (const m of reps) {
      const n = (m.team_a_name ?? '').trim() || (m.team_a_id ? (byId.get(m.team_a_id) ?? '').trim() : '');
      if (n) hostName.set(m.id, n);
    }
  }

  const { error: insErr } = await supabase.from('notifications').insert(
    toSend.map((u) => {
      const m = matchByCity.get(u.city_id as string)!;
      return {
        user_id: u.id as string,
        type: 'smart_match',
        title: 'Match near you today!',
        body: `🎮 ${hostName.get(m.id) ?? 'A team'} is looking for players at ${m.venue ?? 'a venue nearby'}`,
        data: { matchId: m.id, screen: 'MatchDetail' },
      };
    }),
  );
  if (insErr) {
    // SC-143: the bulk send failed → release the WHOLE batch's claims so it's
    // retried next run instead of being permanently lost (claim-before-send).
    await supabase
      .from('notification_sends')
      .delete()
      .eq('job_type', 'smart_match')
      .eq('sent_on', sentOn)
      .in('user_id', toSend.map((u) => u.id as string));
    console.warn('[smart-match] bulk insert failed, released', toSend.length, 'claims:', insErr.message); // eslint-disable-line no-console
    return { sent: 0 };
  }
  return { sent: toSend.length };
}

// 15-MINUTE PRE-MATCH REMINDER SWEEP. The reminder LOGIC already existed but only
// fired from GET /users/me (app-open) — so a participant NOT in the app never got
// it. This dedicated sweep (wired to an in-process interval, like the
// scheduled-post publisher) makes it reliable: it scans matches starting in the
// next 15 minutes and notifies each match's PARTICIPANTS + assigned UMPIRE
// (in-app notification always lands; FCM push is best-effort — push delivery is a
// deferred launch gate). Idempotent via notification_sends: job_type
// 'match_reminder:<matchId>' + sent_on = the match's date → once per user/match.
//
// F007 (launch test plan): the sweep ran every 5 minutes over "the next 15", so
// the first sweep to see a match was 10–15 minutes before it. It now runs every
// minute (REMINDER_TICK_MS), so a reminder goes 14–15 minutes before. And a match
// whose reminder time fell while the (free) server was asleep was skipped for
// good once its start had passed: on waking, a match that has not started and
// was due no more than REMINDER_CATCHUP_MS ago is still reminded, saying it was
// due. The claim makes the catch-up safe to run any number of times, from the
// in-process timer or POST /jobs/match-reminders (an outside scheduler that also
// keeps the server awake — see LAUNCH-RUNBOOK).

export { REMINDER_LEAD_MS, REMINDER_TICK_MS, REMINDER_CATCHUP_MS, matchReminderBody };

export async function runMatchReminderSweep(): Promise<{ sent: number }> {
  const now = new Date();
  const until = new Date(now.getTime() + REMINDER_LEAD_MS);
  const since = new Date(now.getTime() - REMINDER_CATCHUP_MS); // F007: missed while asleep
  const { data: soon } = await pagedRead(() => supabase
    .from('matches')
    .select('id, team_a_name, team_b_name, team_a_id, team_b_id, scheduled_at, umpire_id, status')
    .gte('scheduled_at', since.toISOString())
    .lte('scheduled_at', until.toISOString())
    // V007 (visual review): a match that already started (live), or was voided,
    // does not "start in 15 minutes". Scheduled and not voided only.
    .eq('status', 'scheduled')
    .is('voided_at', null));
  if (!soon || soon.length === 0) return { sent: 0 };

  let sent = 0;
  for (const m of soon) {
    const matchDate = String(m.scheduled_at).slice(0, 10);
    // SC-272: the lineup UNION the entrant teams' members (+ the umpire). A
    // tournament fixture has no participants until scoring, so a pre-match
    // reminder — which fires BEFORE scoring — used to reach nobody. Same
    // composition gap as SC-270 (reschedule/cancel/abandon).
    const recipients = new Set<string>(await matchAudienceIds(m.id, m.team_a_id, m.team_b_id));
    if (m.umpire_id) recipients.add(m.umpire_id as string);
    for (const uid of recipients) {
      // Claim first — a UNIQUE(user_id, job_type, sent_on) violation means this
      // user was already reminded for this match (safe across restarts / ticks).
      const { error: claimErr } = await supabase
        .from('notification_sends')
        .insert({ user_id: uid, job_type: `match_reminder:${m.id}`, sent_on: matchDate });
      if (claimErr) continue;
      // SC-296 nit: include the IST kickoff time so two different matches
      // between similarly-named teams aren't indistinguishable in the list (the
      // "duplicate reminders" that weren't duplicates — Z-11).
      const kickoff = formatTimeIst(m.scheduled_at as string);
      await notifyUser({
        userId: uid,
        type: 'match_reminder',
        title: 'Match reminder',
        // Audit #89: the teams' names, not "Team A vs Team B" for a team match.
        body: matchReminderBody(await matchNamesForNotice(m), m.scheduled_at as string, now, kickoff),
        data: { matchId: m.id, screen: 'MatchDetail' },
      });
      sent++;
    }
  }
  return { sent };
}

export async function triggerSmartMatchNotifications(_req: Request, res: Response) {
  try {
    return res.json({ success: true, ...(await runSmartMatchNotifications()) });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// ────────────────────────────────────────────────────────────────────────────
// FEATURE 10 — Rating Milestone Check
// Called after ELO update in completeMatch. Checks if a user crossed a
// milestone boundary and fires a special notification.
// ────────────────────────────────────────────────────────────────────────────

const MILESTONES = [1000, 1100, 1200, 1300, 1400, 1500, 1800];

export async function checkRatingMilestone(
  userId: string,
  sportId: string,
  oldRating: number,
  newRating: number,
): Promise<void> {
  for (const m of MILESTONES) {
    if (oldRating < m && newRating >= m) {
      // Lookup sport name for the message
      const { data: sport } = await supabase
        .from('sports')
        .select('name')
        .eq('id', sportId)
        .maybeSingle();
      const sportName = sport?.name ?? 'your sport';
      // SC-223: single, pref-gated notification. Previously this did a direct
      // insert (ungated, bypassing the Milestones toggle) AND a notifyUser —
      // double-sending when the toggle was ON and leaking one when OFF.
      try {
        await notifyUser({
          userId,
          type: 'rating_milestone',
          title: `Rating milestone! 🎉`,
          body: `You crossed ${m} rating in ${sportName}! Amazing achievement!`,
          data: { milestone: String(m), sportId, screen: 'SportProfile' },
        });
      } catch { /* best effort */ }
      break; // only one milestone per update
    }
  }
}

// ────────────────────────────────────────────────────────────────────────────
// FEATURE 11 — Inactivity Re-engagement
// GET /dev/trigger-reengagement
// ────────────────────────────────────────────────────────────────────────────

export async function runReEngagement(): Promise<{ sent: number }> {
  const sevenDaysAgo = new Date(Date.now() - 7 * 86400000).toISOString();
  const sentOn = istDateStr();

  // SC-215: cooldown + rotation. Previously this deduped only per-day, so a
  // dormant user got "we miss you" EVERY day, and `.limit(200)` with no ordering
  // meant only the first ~200 dormant users were ever reached.
  //  • Cooldown: exclude anyone re-engaged within COOLDOWN_DAYS (notification_sends
  //    sent_on >= cutoff) → at most once per window, not daily.
  //  • Rotation: the cooldown itself rotates the pool (reached users drop out for
  //    the window), and we scan a window far wider than the batch so cooled users
  //    don't starve it — over the window the whole dormant pool gets reached.
  const COOLDOWN_DAYS = 7;
  const BATCH = 200;
  const cooldownCutoffOn = istDateStr(new Date(Date.now() - COOLDOWN_DAYS * 86400000));
  const { data: recent } = await pagedRead(() => supabase
    .from('notification_sends')
    .select('user_id')
    .eq('job_type', 'reengagement')
    .gte('sent_on', cooldownCutoffOn));
  const cooling = new Set((recent ?? []).map((r) => r.user_id as string));

  const { data: dormant } = await supabase
    .from('users')
    .select('id, name, city_id')
    .lt('last_active_at', sevenDaysAgo)
    .is('deleted_at', null) // SC-140: never notify a soft-deleted account
    .order('last_active_at', { ascending: true }) // most-dormant first
    .limit(BATCH * 12); // wide window so cooled users don't starve the batch
  const eligible = (dormant ?? []).filter((u) => !cooling.has(u.id as string)).slice(0, BATCH);

  // SC-140: prefs gate the ROW (one bulk lookup) — drop users who opted out.
  const reAllowed = new Set(await allowedRecipients(eligible.map((u) => u.id as string), 'reengagement'));
  const users = eligible.filter((u) => reAllowed.has(u.id as string)).map((u) => ({ id: u.id as string }));

  // SC-141: chunked bulk claim+insert (was a per-user loop with ~5 queries/user).
  return batchNotify({
    users, jobType: 'reengagement', sentOn, pushTitle: 'We miss you!',
    prepare: async (chunkUsers) => {
      const ids = chunkUsers.map((u) => u.id);
      const unread = await groupCount('notifications', 'user_id', ids, (q) => q.eq('read', false));
      const followers = await groupCount('follow_relationships', 'following_id', ids, (q) => q.gte('created_at', sevenDaysAgo));
      const rows: NotifRow[] = []; const userIds: string[] = []; const bodies = new Map<string, string>();
      for (const u of chunkUsers) {
        const un = unread.get(u.id) ?? 0; const nf = followers.get(u.id) ?? 0;
        const body = un > 0 ? `You have ${plural(un, 'unread notification', 'unread notifications')} in SportClan`
          : nf > 0 ? `${plural(nf, 'player', 'players')} followed you while you were away!`
          : `Your SportClan clan misses you! 🏆 See what's happening`;
        rows.push({ user_id: u.id, type: 'reengagement', title: 'We miss you!', body, data: { screen: 'HomeMain' } });
        userIds.push(u.id); bodies.set(u.id, body);
      }
      return { rows, userIds, bodies };
    },
  });
}

export async function triggerReEngagement(_req: Request, res: Response) {
  try {
    return res.json({ success: true, ...(await runReEngagement()) });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// ────────────────────────────────────────────────────────────────────────────
// FEATURE 2 — Weekly Digest
// GET /dev/trigger-weekly-digest
// ────────────────────────────────────────────────────────────────────────────

export async function runWeeklyDigest(): Promise<{ sent: number }> {
  const weekAgo = new Date(Date.now() - 7 * 86400000).toISOString();
  const monthAgo = new Date(Date.now() - 30 * 86400000).toISOString();
  const nowIso = new Date().toISOString();
  const sentOn = istDateStr();

  // Active users = logged in within 30 days.
  // Oct 2026: every active user (it stopped at 500).
  const activeUsers = await allRows(() => supabase
    .from('users')
    .select('id, name')
    .gte('last_active_at', monthAgo)
    .is('deleted_at', null)); // SC-140: never notify a soft-deleted account

  // SC-140: prefs gate the ROW (one bulk lookup).
  const dgAllowed = new Set(await allowedRecipients((activeUsers ?? []).map((u) => u.id as string), 'weekly_digest'));
  const users = (activeUsers ?? []).filter((u) => dgAllowed.has(u.id as string)).map((u) => ({ id: u.id as string }));

  // SC-141: chunked bulk claim+insert (was a per-user loop with ~5 queries/user).
  return batchNotify({
    users, jobType: 'weekly_digest', sentOn, pushTitle: 'Your weekly digest',
    prepare: async (chunkUsers) => {
      const ids = chunkUsers.map((u) => u.id);
      const followers = await groupCount('follow_relationships', 'following_id', ids, (q) => q.gte('created_at', weekAgo));
      // SC-216: "matches played this week". match_participants has NO timestamp,
      // so the all-time count mislabeled lifetime matches as weekly AND defeated
      // the zero-activity skip below (anyone who ever played got a digest). Count
      // via the match date instead — participations in matches whose scheduled_at
      // falls in the past week (bounded to <= now so future-scheduled don't count),
      // joined through the match_participants→matches FK.
      const matches = new Map<string, number>();
      {
        const mp = await selectAllIn(ids, (c, f, to) => supabase
          .from('match_participants')
          .select('user_id, matches!inner(scheduled_at)')
          .in('user_id', c)
          .gte('matches.scheduled_at', weekAgo)
          .lte('matches.scheduled_at', nowIso)
          .order('id').range(f, to));
        for (const r of (mp ?? []) as Array<{ user_id: string }>) {
          matches.set(r.user_id, (matches.get(r.user_id) ?? 0) + 1);
        }
      }
      const rows: NotifRow[] = []; const userIds: string[] = []; const bodies = new Map<string, string>();
      for (const u of chunkUsers) {
        const nf = followers.get(u.id) ?? 0; const mp = matches.get(u.id) ?? 0;
        if (nf === 0 && mp === 0) continue; // skip users with no weekly activity
        const body = `📊 Your week: +${plural(nf, 'follower', 'followers')}, ${plural(mp, 'match', 'matches')} played`;
        rows.push({ user_id: u.id, type: 'weekly_digest', title: 'Your weekly digest', body, data: { followers: nf, matches: mp } });
        userIds.push(u.id); bodies.set(u.id, body);
      }
      return { rows, userIds, bodies };
    },
  });
}

export async function triggerWeeklyDigest(_req: Request, res: Response) {
  try {
    return res.json({ success: true, ...(await runWeeklyDigest()) });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}
