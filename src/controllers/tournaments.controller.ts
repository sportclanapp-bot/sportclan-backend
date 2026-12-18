import { randomUUID } from 'crypto';
import { logChange } from '../utils/tournamentChanges'; // P2C-8
import { writeCricketInningsStats } from './scoring.controller'; // P2C-28
import { inBackground } from '../utils/background';
import { matchSideNames } from '../utils/matchNames';
import { sportKeyOf, storedPoints, pointsPresetFor, type TournamentSettings, type Replacement, type PointAdjustment } from '../utils/tournamentSettings';
import { requestKeyOf, isUniqueClash } from '../utils/idempotency';
import { CODE_BUSY, insertWithFreshCode, randomCode } from '../utils/uniqueCode';
import { swissMaxRounds, swissDefaultTiebreaks } from '../utils/tournamentSettings';
import { deleteMatching, deleteWithReason } from '../utils/softDelete';
import { drawStarted } from './redraw.controller';
import { TEAM_DISBANDED, isTeamDisbanded } from '../utils/teamVisibility';
import { rankExtrasFor } from '../utils/rankExtras';
import { sportTerms } from '../utils/sportTerms';
import { sportSlugOf } from '../utils/sportSlug';
import { plural } from '../utils/plural';
import { hideTestFor, excludeTest } from '../utils/testContent';
import { syncTournamentChatMembers, syncAfterSuccess, canOpenTournamentChat } from '../utils/tournamentChat';
import { isTeamManager } from '../utils/teamAuth';
import { Request, Response } from 'express';
import { targetUserHidden, isBlockedBetween } from '../utils/blocks'; // E64-029 · BD-4
import { enteredPlayers, playersRefusal, makeEntryTeam, closePairInvites, loadTournament as loadPairTournament, isConfirmFit } from './pairEntries.controller'; // BD-4
import { supabase } from '../utils/supabase';
import { replacedMatchIds } from './matchReplace.controller';
import { statusAfterFixtures, shouldGoLive, ymd, ymdIn } from '../utils/tournamentStatus';

/**
 * F-52 · the other half: something has to start the tournament on the day.
 *
 * With the draw no longer flipping the status, an `upcoming` tournament would
 * sit at `upcoming` for ever. This is the hourly tick that starts it — on the
 * EXISTING in-process scheduler, beside the match sweepers, so no new Render
 * service is needed (decision D2).
 *
 * Only tournaments that have fixtures: a cup whose draw was never made is not
 * live, it is unstarted, and flipping it would swap one wrong badge for
 * another. Idempotent — the `.eq('status', 'upcoming')` on the write means a
 * second instance on the same tick, or an overlapping run, changes nothing.
 */
export async function sweepTournamentsDue(): Promise<{ started: number }> {
  const today = ymd(); // audit #77: India's date
  // Audit #79: every tournament due, a page at a time (it read only the first
  // 200 — and 200 with no draw yet would have kept the rest waiting for ever).
  const due = await allRows(() => supabase
    .from('tournaments')
    .select('id, status, start_date')
    .eq('status', 'upcoming')
    .not('start_date', 'is', null)
    .lte('start_date', today)
    .order('id'));

  let started = 0;
  for (const t of (due ?? []) as { id: string; status: string; start_date: string | null }[]) {
    const { count, error: countErr } = await supabase
      .from('matches')
      .select('id', { count: 'exact', head: true })
      .eq('tournament_id', t.id);
    if (countErr) continue; // board audit round 2 (class sweep): a failed read is never "no fixtures" — the next sweep tries again
    if (!shouldGoLive(t, (count ?? 0) > 0)) continue;
    const { error } = await supabase
      .from('tournaments')
      .update({ status: 'live' })
      .eq('id', t.id)
      .eq('status', 'upcoming');
    if (!error) { started += 1; await refreshParentOf(t.id); } // badminton gap 1
  }
  return { started };
}

/**
 * Board audit round 2 (17 Dec 2026, the S1 class) · the retry for a draw whose claim was put back. A draw claimed before
 * its games were written (the next Swiss round, a Swiss knockout, a league's IPL play-offs) is put back when the games
 * aren't written — but the result that started it was the round's last, so nothing else would try again. This hourly
 * tick (beside sweepTournamentsDue) runs the step again for an event whose games are all played and whose next draw
 * isn't there: a Swiss round not paired (and none waiting on the desk), a Swiss knockout not drawn — or marked drawn
 * with no knockout game — and a league's play-offs not drawn, or marked drawn with none. Idempotent (each step claims).
 */
export async function sweepStalledDraws(): Promise<{ retried: number }> {
  const rows = await allRows(() => supabase.from('tournaments').select('id, format, settings, status, fixtures_generated')
    .in('status', ['upcoming', 'live']).eq('fixtures_generated', true).in('format', ['swiss', 'league', 'round_robin', 'groups_knockout', 'knockout', 'box']).order('id'));
  let retried = 0;
  for (const t of rows as Array<{ id: string; format: string; settings: unknown }>) {
    try {
      const st = settingsOf(t);
      // Decision 2 (Dipak, 17 Dec 2026) · a draw interrupted between its games and its byes (a restart mid-draw): a
      // first-round bye still waiting is moved on now (every knockout: a draw, a Swiss's, the groups' once seeded).
      if (t.format === 'knockout' || t.format === 'groups_knockout' || t.format === 'swiss') retried += await resolveWaitingByes(t.id, t.format);
      if (t.format === 'box') {
        // a round claimed (box.round) whose games were never written — put back, so the next tap starts it
        const round = st.box?.round ?? 1;
        if (round < 2) continue;
        const games = await mustCount(supabase.from('matches').select('id', { count: 'exact', head: true }).eq('tournament_id', t.id).eq('round', round), 'the round\u2019s games');
        if (games > 0) { retried += await boxLabelsFromRound(t.id, round); continue; }
        const back = await writeSettings(t.id, (cur) => (cur.box?.round === round ? { ...cur, box: { ...cur.box, round: round - 1 } } : null), { columns: { updated_at: new Date().toISOString() }, narrow: (q) => q.eq('settings->box->>round', String(round)) });
        if (back.ok) retried += 1;
        continue;
      }
      if (t.format === 'swiss') {
        const sw = st.swiss;
        if (!sw || sw.draft) continue;
        // Decision 2: a round claimed ("paired") whose games were never written (a restart between the two) — put back,
        // so it is paired again (never skipped: the next pairing would have taken the round after it)
        const pairedNow = sw.paired ?? 1;
        // closing check B1 (the class): round 1 marked paired with no games (a publish whose put-back failed) is never
        // paired on from — it is drawn again by the organiser ("Make the draw again", the publish's answer said so)
        if (pairedNow === 1 && (await mustCount(supabase.from('matches').select('id', { count: 'exact', head: true }).eq('tournament_id', t.id).is('bracket', null).eq('round', 1), 'round 1\u2019s games')) === 0) continue;
        if (pairedNow >= 2) {
          const games = await mustCount(supabase.from('matches').select('id', { count: 'exact', head: true }).eq('tournament_id', t.id).is('bracket', null).eq('round', pairedNow), 'the round\u2019s games');
          if (games === 0) {
            const back = await writeSettings(t.id, (cur) => (cur.swiss && (cur.swiss.paired ?? 1) === pairedNow && !cur.swiss.draft ? { ...cur, swiss: { ...cur.swiss, paired: pairedNow - 1 } } : null), {
              columns: { updated_at: new Date().toISOString() }, narrow: (q) => q.eq('settings->swiss->>paired', String(pairedNow)).is('settings->swiss->draft', null),
            });
            if (!back.ok) continue;
            sw.paired = pairedNow - 1;
          }
        }
        const koDue = (sw.knockout ?? 0) >= 2 && (sw.paired ?? 0) >= sw.rounds;
        if (!((sw.paired ?? 0) < sw.rounds || koDue)) continue;
        if (sw.koDrawn) {
          const ko = await mustCount(supabase.from('matches').select('id', { count: 'exact', head: true }).eq('tournament_id', t.id).eq('bracket', 'ko'), 'the knockout');
          if (ko > 0) continue;
          await writeSettings(t.id, (cur) => { if (!cur.swiss?.koDrawn) return null; const { koDrawn: _was, ...rest } = cur.swiss; void _was; return { ...cur, swiss: rest }; }, { columns: { updated_at: new Date().toISOString() } });
        }
        if (await hasUnplayedFixtures(t.id)) continue;
        await swissAfterResult(t.id);
        retried += 1;
      } else if (t.format === 'knockout') {
        // a qualifying draw whose qualifier wasn't entered (enterInto threw): its last round decided, the draw not complete
        if (!st.qualifying) continue;
        const last = await allRows<{ id: string; tournament_id: string; round: number | null; winner_team_id: string | null; team_a_id: string | null; team_b_id: string | null; next_match_id: string | null; third_place: boolean | null }>(() => supabase.from('matches')
          .select('id, tournament_id, round, winner_team_id, team_a_id, team_b_id, next_match_id, third_place').eq('tournament_id', t.id).is('next_match_id', null).is('voided_at', null));
        if (!last.length || last.some((x) => !x.winner_team_id)) continue;
        for (const m of last) await onKnockoutDecided(m as never);
        retried += 1;
      } else if (t.format === 'groups_knockout') {
        // a knockout whose seeding was put back (a slot not saved): every group game finished, no first-round slot filled
        const open = await mustCount(supabase.from('matches').select('id', { count: 'exact', head: true }).eq('tournament_id', t.id).not('group_label', 'is', null)
          .not('status', 'in', '(completed,abandoned)').is('voided_at', null), 'the group games');
        if (open > 0) continue;
        const seeded = await mustCount(supabase.from('matches').select('id', { count: 'exact', head: true }).eq('tournament_id', t.id).is('group_label', null).is('bracket', null)
          .eq('round', 1).or('team_a_id.not.is.null,team_b_id.not.is.null'), 'the knockout');
        if (seeded > 0) { retried += await finishPartSeeding(t.id); continue; }
        await maybeSeedKnockout(t.id);
        retried += 1;
      } else if (playoffsOn(t)) {
        if (playoffsDrawn(t)) {
          const ko = await mustCount(supabase.from('matches').select('id', { count: 'exact', head: true }).eq('tournament_id', t.id).eq('bracket', 'ko'), 'the play-offs');
          if (ko > 0) continue;
          await writeSettings(t.id, (cur) => { if (!cur.playoffs?.drawn) return null; const { drawn: _was, ...rest } = cur.playoffs; void _was; return { ...cur, playoffs: rest } as TournamentSettings; }, { columns: { updated_at: new Date().toISOString() } });
        }
        if (await hasUnplayedFixtures(t.id)) continue;
        await crownLeagueChampion(t.id);
        retried += 1;
      }
    } catch (e) {
      console.warn('[sweep-draws] not retried', t.id, e instanceof Error ? e.message : e); // eslint-disable-line no-console
    }
  }
  return { retried };
}

/**
 * Closing check B1 (18 Dec 2026, decision 2) · the byes of a draw, settled: what is still to do. A bye is a match with one
 * side and a BYE (no team). Settled = every bye completed with its side as the winner, that side in the slot of the match
 * it leads to, a double elimination's BYE in its losers' slot (the bye's "loser"), a semi-final bye's BYE in the
 * third-place match, and a match of two BYEs cancelled with its BYE moved on. Read off the rows only (pure), so a draw
 * checks itself before it says "saved", and the hourly sweep finds a bye a draw left behind and moves it on.
 */
export type DrawByeRow = {
  id: string; status: string; round: number | null; match_no?: number | null; group_label?: string | null; bracket?: string | null; third_place?: boolean | null; voided_at?: string | null;
  team_a_id: string | null; team_b_id: string | null; team_a_name: string | null; team_b_name: string | null; winner_team_id: string | null;
  next_match_id: string | null; next_slot: string | null; loser_next_match_id?: string | null; loser_next_slot?: string | null;
};
export type DrawByeProblem = { kind: 'waiting' | 'not_moved_on' | 'loser_bye' | 'third_place_bye' | 'double_bye' | 'double_bye_not_moved_on'; id: string; words: string };
export const DRAW_BYE_COLS = 'id, status, round, match_no, group_label, bracket, third_place, voided_at, team_a_id, team_b_id, team_a_name, team_b_name, winner_team_id, next_match_id, next_slot, loser_next_match_id, loser_next_slot';
export function drawByeProblems(all: DrawByeRow[]): DrawByeProblem[] {
  const rows = all.filter((m) => !m.voided_at && !m.group_label);
  const byId = new Map(rows.map((m) => [m.id, m]));
  const byeSide = (m: DrawByeRow): 'a' | 'b' | 'both' | null => {
    const aBye = !m.team_a_id && m.team_a_name === 'BYE'; const bBye = !m.team_b_id && m.team_b_name === 'BYE';
    if (aBye && bBye) return 'both';
    if (aBye && m.team_b_id) return 'a';
    if (bBye && m.team_a_id) return 'b';
    return null;
  };
  const slotOf = (m: DrawByeRow, s: string | null) => (s === 'A' ? { id: m.team_a_id, name: m.team_a_name } : { id: m.team_b_id, name: m.team_b_name });
  const isByeSlot = (x: { id: string | null; name: string | null }) => !x.id && x.name === 'BYE';
  const words = (m: DrawByeRow) => `${m.team_a_name ?? 'TBD'} v ${m.team_b_name ?? 'TBD'}`;
  const out: DrawByeProblem[] = [];
  const third = rows.find((x) => x.third_place);
  for (const m of rows) {
    const side = byeSide(m);
    if (!side) continue;
    if (side === 'both') {
      if (m.status === 'scheduled') { out.push({ kind: 'double_bye', id: m.id, words: words(m) }); continue; }
      const nx = m.next_match_id ? byId.get(m.next_match_id) : undefined;
      if (m.status === 'cancelled' && nx && !isByeSlot(slotOf(nx, m.next_slot))) out.push({ kind: 'double_bye_not_moved_on', id: m.id, words: words(m) });
      continue;
    }
    const player = side === 'a' ? m.team_b_id : m.team_a_id;
    if (m.status === 'scheduled') { out.push({ kind: 'waiting', id: m.id, words: words(m) }); continue; }
    if (m.status !== 'completed' || m.winner_team_id !== player) continue; // a bye taken by a late team, a decided one: not a draw's bye now
    const nx = m.next_match_id ? byId.get(m.next_match_id) : undefined;
    if (nx && slotOf(nx, m.next_slot).id !== player) out.push({ kind: 'not_moved_on', id: m.id, words: words(m) });
    const ln = m.loser_next_match_id ? byId.get(m.loser_next_match_id) : undefined;
    if (ln && m.loser_next_slot && !isByeSlot(slotOf(ln, m.loser_next_slot))) out.push({ kind: 'loser_bye', id: m.id, words: words(m) });
    // BUILD 4.12: a semi-final bye has no loser — the third-place match reads BYE on its side (placeSemiLoser)
    if (third && nx && !nx.next_match_id && !nx.third_place && !m.loser_next_match_id && !isByeSlot(slotOf(third, (m.match_no ?? 0) % 2 === 0 ? 'A' : 'B'))) out.push({ kind: 'third_place_bye', id: m.id, words: words(m) });
  }
  return out;
}

/** Closing check B1 · a draw says "saved" only with its byes settled (read back; a failed read is no proof: it throws). */
async function assertDrawByesSettled(tournamentId: string, scope: (q: any) => any): Promise<void> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const rows = await allRows<DrawByeRow>(() => scope(supabase.from('matches').select(DRAW_BYE_COLS).eq('tournament_id', tournamentId)));
  const left = drawByeProblems(rows);
  if (left.length) throw new Error(`The draw’s byes weren’t all moved on (${left.map((p) => `${p.kind}: ${p.words}`).join('; ')}).`);
}

/**
 * Decision 2 (Dipak, 17 Dec 2026) · a knockout's byes that were never moved on — the draw's games were written, then the
 * server restarted before its byes went through — and (closing check B1, 18 Dec 2026) a bye marked done whose player never
 * reached the next match (a draw made before the bye's move on was checked): each is moved on now. Only an empty place is
 * filled, in a match not begun. Returns how many.
 */
async function resolveWaitingByes(tournamentId: string, format: string): Promise<number> {
  const rows = await allRows<DrawByeRow>(() => {
    const q = supabase.from('matches').select(DRAW_BYE_COLS).eq('tournament_id', tournamentId).is('group_label', null).is('voided_at', null);
    // a Swiss's knockout only (its rounds' byes are written decided)
    return format === 'swiss' ? q.eq('bracket', 'ko') : q;
  });
  const byId = new Map(rows.map((m) => [m.id, m]));
  const open = (id: string | null | undefined, slot: string | null | undefined) => {
    const x = id ? byId.get(id) : undefined;
    return !!x && x.status === 'scheduled' && !(slot === 'A' ? x.team_a_id : x.team_b_id);
  };
  let n = 0;
  for (const p of drawByeProblems(rows)) {
    const m = byId.get(p.id)!;
    if (p.kind === 'waiting') {
      // a player facing a BYE that was never played out (any round, either draw: a BYE in a place means that place is
      // settled) — moved on now
      await resolveMatchWinner(m.id, (m.team_a_id ?? m.team_b_id) as string, true);
    } else if (p.kind === 'third_place_bye') {
      // the bye's player is already in the final (the move on stops there): the third-place match's BYE is put directly
      await placeSemiLoser({ ...m, tournament_id: tournamentId } as unknown as SemiRow, m.winner_team_id as string, true);
    } else if (p.kind === 'not_moved_on' || p.kind === 'loser_bye') {
      if (p.kind === 'not_moved_on' && !open(m.next_match_id, m.next_slot)) continue; // a place already filled is never overwritten here
      if (p.kind === 'loser_bye' && !open(m.loser_next_match_id, m.loser_next_slot)) continue;
      await advanceTournamentWinner(m.id, { strict: true });
    } else if (p.kind === 'double_bye') {
      await drawWrite(true, supabase.from('matches').update({ status: 'cancelled' }).eq('id', m.id).eq('status', 'scheduled'), 'A match of two byes');
      if (m.next_match_id && m.next_slot) await placeDeTeam(m.next_match_id, m.next_slot as 'A' | 'B', null, null, true);
    } else if (p.kind === 'double_bye_not_moved_on') {
      if (!open(m.next_match_id, m.next_slot)) continue;
      await placeDeTeam(m.next_match_id!, m.next_slot as 'A' | 'B', null, null, true);
    }
    n += 1;
  }
  return n;
}

/**
 * Decision 2 · a box round whose games were written but whose boxes weren't moved (a restart between the two): each
 * entry's box is set from the round's own games. Returns how many entries moved.
 */
async function boxLabelsFromRound(tournamentId: string, round: number): Promise<number> {
  const games = await allRows<{ team_a_id: string | null; team_b_id: string | null; group_label: string | null }>(() => supabase.from('matches')
    .select('team_a_id, team_b_id, group_label').eq('tournament_id', tournamentId).eq('round', round).is('voided_at', null).order('id'));
  const boxOf = new Map<string, string>();
  for (const g of games) for (const x of [g.team_a_id, g.team_b_id]) if (x && g.group_label) boxOf.set(x, g.group_label);
  const ents = await allRows<{ id: string; team_id: string; group_label: string | null }>(() => supabase.from('tournament_entries')
    .select('id, team_id, group_label').eq('tournament_id', tournamentId).eq('status', 'approved').order('id'));
  let n = 0;
  for (const e of ents) {
    const box = boxOf.get(e.team_id);
    if (!box || box === e.group_label) continue;
    const { error } = await supabase.from('tournament_entries').update({ group_label: box }).eq('id', e.id);
    if (error) throw new Error(error.message);
    n += 1;
  }
  return n;
}

/**
 * Decision 2 · a groups → knockout whose seeding was interrupted part-way (a restart between its first-round writes): the
 * first-round matches left with no one in them are filled as the seeding plans them — only those (a seeded match is
 * never changed here: a withdrawal since, or a corrected group result, is the walkover / P2C-24 rule's). Returns how many.
 */
async function finishPartSeeding(tournamentId: string): Promise<number> {
  const ko1 = await allRows<{ id: string; team_a_id: string | null; team_b_id: string | null; status: string }>(() => supabase.from('matches')
    .select('id, team_a_id, team_b_id, status').eq('tournament_id', tournamentId).is('group_label', null).is('bracket', null).eq('round', 1).is('voided_at', null), 'match_no');
  const empty = ko1.filter((k) => !k.team_a_id && !k.team_b_id && k.status === 'scheduled');
  if (!empty.length) return 0;
  const plan = await maybeSeedKnockout(tournamentId, { plan: true });
  if (!plan) return 0;
  let n = 0;
  for (const k of empty) {
    const p = plan.find((x) => x.id === k.id);
    if (!p || (!p.a && !p.b)) continue; // planned empty too (a double bye)
    const { error } = await supabase.from('matches').update({
      team_a_id: p.a?.id ?? null, team_b_id: p.b?.id ?? null,
      team_a_name: p.a?.name ?? (p.b ? 'BYE' : 'TBD'), team_b_name: p.b?.name ?? (p.a ? 'BYE' : 'TBD'),
    }).eq('id', k.id).is('team_a_id', null).is('team_b_id', null).eq('status', 'scheduled');
    if (error) throw new Error(error.message);
    if (!!p.a?.id !== !!p.b?.id) await resolveMatchWinner(k.id, (p.a?.id ?? p.b?.id) as string, true); // closing check B1: checked all the way
    n += 1;
  }
  return n;
}

import { resolveSportId } from '../utils/sportId';
import { parsePagination, pageMeta, isRangeError } from '../utils/pagination';
import { sanitizeError } from '../utils/response';
import { validateSportForCreate } from '../utils/sports';
import { allRows, selectAll, selectAllIn, IN_CHUNK, pagedRead } from '../utils/selectAll';
import { backNext, backRoundName, backRounds, loserTarget, scheduleRound, deScheduleShape, backByes } from '../utils/doubleElim'; // Stage 11 · PB4; N-R7-253 the back draw on the schedule; N-R7-259 its byes
import { isValidTournamentFormat, TOURNAMENT_FORMATS, LIMITS, isCount, firstTooLong, firstInvalidUrl, firstDisallowedImageUrl } from '../utils/validation';
import { rankTeams, rankTeamsDetailed, computeStats, pointsFor, bestPlacedAcrossGroups, openKnockoutPlaces, bestNextCount, groupsKnockoutSize, withPointsAdjust, type PointsModel } from '../utils/standings';
import { placeGroupTiersApart, crossGroupFirstRound, type ByeMove } from '../utils/koFirstRound';
import { writeSettings } from '../utils/settingsKeys';
import { mustCount, mustRead, ReadFailed, READ_FAILED_BODY } from '../utils/mustRead'; // board audit round 2 (class sweep)
import { adjustmentImpactRead, laterRoundsGate, sameSwissFence } from '../utils/swissCorrectionImpact'; // board audit round 2 (the A2 race)
import { awardsProfanity } from '../utils/awardWords';
import { getSport, normSportSlug } from '../utils/sportCache';
import { entryRatingsFor, playerRatingsFor, ratingAtWords, tournamentSpeed, type RatingTournament } from '../utils/tournamentRatings'; // BG-F1
import { withWalkoverScore, walkoverScoreless } from '../utils/walkoverScore';
import { DEFAULT_OVERS } from '../utils/cricketRules';
import { legacyFromRules, rulesOf, stageRules, tournamentRulesRefusal, normalizeRules, STAGE_KEYS, SPORT_SLOT_MINUTES, slotMinutes, type MatchRules, type Stage } from '../utils/matchRules';
import { lengthKey } from '../utils/matchLength';
import { groundClashes, type GroundClash } from '../utils/groundClash';
import { groupsDrawRefusal, planGroups } from '../utils/groupsPlan';
import {
  buildSchedule, timeToMinutes, keyOf, formatSlotIst, absMinutesOf,
  type SchedulingConfig, type FixtureShape, type SlotAssign,
} from '../utils/scheduleFixtures';
import { isTournamentOrganiser, authorizeCarveout, logAdminAction, swissTakesLateEntries, swissDeskPeople, userIsAdmin } from '../utils/tournamentAuth';
import { escapeLike } from '../utils/likeSearch';
import { isUuid } from '../utils/uuid';
import { ENTRY_CAP_BODY, isEntryCapError } from '../utils/entryCap';
import { notifyUnlessBlocked, notifyUsers, matchAudienceIds } from '../utils/notify';
import { followFields, tournamentFollowerIds, notifyFollowers, teamFollowerIds } from '../utils/follows';
import { possessive } from '../utils/possessive';
import { TOURNAMENT_STATUSES, ALL_LIST_ORDER, bucketSlices, listStatusFilter, tournamentNameRefusal, tournamentDetailsRefusal } from '../utils/tournamentRules';
import { entryCategory } from '../utils/tournamentSettings'; // CH-5 B
import { typedBandRating, typedDrawRatings } from '../utils/boardFederation'; // CH-5 B
import { noteOrganiserCheck, eligibilityLocked, fitConfirmed, recordFit, askToConfirmFit, lockEligibility, fitPair, fitRecords, fitFor, ageDayToFreeze, freezeAgeDay } from '../utils/eligibilityLock';
import { createInvite, teamManagers, tournamentName, personName } from '../utils/tournamentInvites'; // SEC-W-8
import { hasAgeRule, ageReferenceDate, ageReferenceYmd, confirmFitWords } from '../utils/tournamentSettings';
import { dobPrivacyFor } from '../utils/privateAttrs'; // re-audit round 9 N7
import { settingsRefusal, storedSettings, settingsOf, tiebreakRefusal, storedTiebreaks, changedDrawKey, categoryProblem, eligibilityChanged, ELIGIBILITY_LOCKED, swissCreateRefusal, ladderCreateRefusal, swissRoundsProblem, tableInputs, withdrawnRule, deletedWithdrawn, pointsAdjustMap, pointAdjustRefusal, playoffsOn, playoffsDrawn, playoffName, amateurDeclarationRefusal, waitlistOn } from '../utils/tournamentSettings';
import { CONSOLATION_ONLY, consolationWaiting, drawLinkProblem, enterInto, luckyLosers, onKnockoutDecided, qualifyingPending } from '../utils/drawLinks';
import { promoteWaitlist } from '../utils/waitlist';
import { tellOrganisers } from '../utils/organiserNotices';
import { fixtureSlotWords } from '../utils/fixtureSlot';
import { drawOrder } from '../utils/drawOrder';
import { sharedScheduleFor } from '../utils/sharedCourts';
import { fillEntryLineups, doublesRulesSport } from '../utils/entryLineups';
import { eventLimitRefusal, eventLimitsRefusal, storedEventLimits } from '../utils/eventLimits';
import { separateClubsInGroups, separateClubsInRound1 } from '../utils/clubSeparation';
import { scheduleRefusal } from '../utils/scheduleFields';
import { swissFirstRound, type SwissRound } from '../utils/swiss';
import { dutchFirstRound, dutchRound, dutchHistory } from '../utils/swissDutch';
import { balanceColours, bergerRounds, seededGroupFixtures } from '../utils/groupOrder';
import { declineStaleByeRequests } from '../utils/swissByeRequests';
import { writeAbandonNotes } from '../utils/abandonNote';
import { BOX_DEFAULT, boxesOf, boxLabel, challengeProblem, ladderAfter, nextBoxOrder, reachOf } from '../utils/ladderBox';
import {
  SHARED_KEYS, EVENT_KEYS, eventsListRefusal, eventName, entryKindRefusal, eventLabelRefusal, refreshParentStatus, refreshParentOf,
  clientHas, eventsOf, ENTER_AN_EVENT, ENTER_AS_PLAYERS, familyIds, sameSharedValue, rootTournamentId,
} from '../utils/tournamentEvents';

/** A tournament's entry code (P4 scale 0a: inserted through insertWithFreshCode — a clash tries a fresh one). */
function generateEntryCode(): string {
  return randomCode(6);
}

/**
 * P4 scale 0a: events go in with one insert (all or nothing); a clash on any event's entry code
 * (another tournament made at the same moment) tries the whole insert again with fresh codes.
 */
function insertEventRows(rows: Array<Record<string, unknown>>) {
  return insertWithFreshCode<Array<Record<string, any>>>('entry_code', (i) => supabase.from('tournaments')
    .insert(i === 0 ? rows : rows.map((r) => ({ ...r, entry_code: generateEntryCode() })), { defaultToNull: false }).select('*'));
}

// POST /tournaments — Premium required (Change #6)
/** BUILD 2.4: stage rules as stored — each stage the organiser set, as full rules. */
function storedStageRules(sport: string, rules: unknown): Record<string, unknown> | null {
  if (!rules || typeof rules !== 'object') return null;
  const out: Record<string, unknown> = {};
  for (const k of STAGE_KEYS) {
    const v = (rules as Record<string, unknown>)[k];
    if (v && typeof v === 'object') out[k] = normalizeRules(sport, v);
  }
  return Object.keys(out).length > 0 ? out : null;
}

/**
 * BUILD 1.11 · `home_away` says what the format already decides: a league
 * plays each pair twice (home and away), a round robin once, and knockouts
 * are single ties (two-legged ties aren't offered). It was stored as sent and
 * never read, so `home_away: true` on a round robin promised a second leg
 * nobody would play. Stored from the format now; a value that contradicts it
 * is refused, pointing at the format.
 */
export function homeAwayFor(format: unknown): boolean {
  return String(format ?? '').toLowerCase() === 'league';
}
export function homeAwayRefusal(format: unknown, homeAway: unknown): { error: string; code: string } | null {
  if (homeAway === undefined || homeAway === null) return null;
  if (typeof homeAway !== 'boolean' || homeAway !== homeAwayFor(format)) {
    return {
      error: 'Home and away comes from the format: a league plays each pair twice, a round robin once. Knockout ties are one match.',
      code: 'HOME_AWAY_MISMATCH',
    };
  }
  return null;
}

/** BUILD 4.3 / 4.4: the groups a groups → knockout draw can have, and how many go through from each. */
// Oct 2026: no upper caps — at least 2 groups, at least 1 through (and no more than a group holds).
const GROUPS_MIN = 2;
const QUALIFIERS_MIN = 1;

/**
 * BUILD 4.3 / 4.4 · an edit's groups set-up: before the draw only, in range,
 * and still able to hold the tournament's teams. `row` is the stored tournament.
 */
function groupsEditRefusal(
  body: Record<string, unknown>,
  row: { fixtures_generated?: boolean; num_groups?: number | null; group_size?: number | null; qualifiers_per_group?: number | null; max_teams?: number | null; format?: string | null },
): { status: number; body: { error: string; code: string } } | null {
  const keys = ['num_groups', 'group_size', 'qualifiers_per_group'].filter((k) => k in body);
  if (keys.length === 0) return null;
  const same = keys.every((k) => (body[k] ?? null) === ((row as Record<string, unknown>)[k] ?? null));
  if (row.fixtures_generated && !same) {
    return { status: 409, body: { error: 'The groups are drawn, so their set-up can’t change.', code: 'GROUPS_LOCKED' } };
  }
  const int = (v: unknown) => (v === null ? null : Number(v));
  const ng = 'num_groups' in body ? int(body.num_groups) : row.num_groups ?? null;
  const gs = 'group_size' in body ? int(body.group_size) : row.group_size ?? null;
  const q = 'qualifiers_per_group' in body ? int(body.qualifiers_per_group) : row.qualifiers_per_group ?? 2;
  const bad = (error: string) => ({ status: 400, body: { error, code: 'BAD_GROUPS' } });
  if (ng !== null && !isCount(ng, GROUPS_MIN)) return bad(`Groups must be at least ${GROUPS_MIN}.`);
  if (gs !== null && !isCount(gs, 2)) return bad('group_size must be a whole number, at least 2');
  if (q === null || !isCount(q, QUALIFIERS_MIN)) return bad(`At least ${QUALIFIERS_MIN} team must go through from each group.`);
  if (gs !== null && q > gs) return bad('qualifiers_per_group cannot exceed group_size');
  const maxTeams = 'max_teams' in body ? Number(body.max_teams) : row.max_teams ?? null;
  if (row.format === 'groups_knockout' && ng !== null && maxTeams != null && maxTeams < ng * 2) {
    return { status: 400, body: { error: `${plural(ng, 'group')} need${ng === 1 ? 's' : ''} at least ${ng * 2} teams; max teams is ${maxTeams}.`, code: 'GROUPS_TOO_SMALL' } };
  }
  if (row.format === 'groups_knockout' && ng !== null && gs !== null && maxTeams != null && maxTeams > ng * gs) {
    return { status: 400, body: { error: `Max teams (${maxTeams}) is more than ${ng} groups of ${gs} can hold (${ng * gs}).`, code: 'GROUPS_TOO_SMALL' } };
  }
  return null;
}

type RowBuild = { refusal: Record<string, unknown> } | { row: Record<string, unknown> };

/** E64-002: a tournament's (and its events') unplayed matches take its city. */
export async function moveUnplayedMatchesToCity(tournamentId: string, isParent: boolean, cityId: string | null): Promise<void> {
  const ids = [tournamentId];
  if (isParent) {
    const evs = await allRows<{ id: string }>(() => supabase.from('tournaments').select('id').eq('parent_id', tournamentId));
    ids.push(...evs.map((e) => e.id));
  }
  for (let i = 0; i < ids.length; i += IN_CHUNK) {
    await supabase.from('matches').update({ city_id: cityId }).in('tournament_id', ids.slice(i, i + IN_CHUNK))
      .in('status', ['scheduled', 'live']).is('voided_at', null);
  }
}

/** E64-002: a city of the list by its id (null for one that isn't there). */
async function cityById(cityId: unknown): Promise<{ id: string; name: string } | null> {
  if (typeof cityId !== 'string' || !isUuid(cityId)) return null;
  const { data } = await supabase.from('cities').select('id, name').eq('id', cityId).maybeSingle();
  return (data as { id: string; name: string } | null) ?? null;
}

/**
 * A create body's checks and the row it inserts (everything but the entry code
 * and the creator). Badminton gap 1: the same checks make a tournament, the
 * parent of a tournament with events (`parent` — the events carry the format,
 * size and rules, so those aren't asked of it) and each event.
 */
async function tournamentRowFrom(body: Record<string, any>, kind: 'single' | 'parent' | 'event'): Promise<RowBuild> {
  const {
    sport_id,
    name,
    description,
    format,
    city_id,
    city,
    venue,
    start_date,
    end_date,
    entry_fee,
    max_teams,
    prize_pool,
    banner_url,
    logo_url,
    tiebreaker_rules,
    sport_metadata,
    sponsor_name,
    sponsor_logo_url,
    organiser_name,
    organiser_mobile,
    registration_deadline,
    daily_start_time,
    daily_end_time,
    match_duration_minutes,
    buffer_minutes,
    ground_count,
    ground_names,
    home_away,
    match_rules,
    num_groups,
    group_size,
    qualifiers_per_group,
    settings,
    entry_kind,
  } = body;
  const bad = (b: Record<string, unknown>): RowBuild => ({ refusal: b });
  if (!sport_id || !name || !format) {
    return bad({ error: 'sport_id, name, format are required' });
  }
  // Phase 3 B08-F11/F12: a real name, and dates/money/schedule numbers that
  // mean something — not "   ", {"a":1}, 'soon' or -5.
  const cBad = tournamentNameRefusal(name) ?? tournamentDetailsRefusal(body);
  if (cBad) return bad(cBad);
  // SC-95/96: bound name/description; validate image URLs (were unbounded/arbitrary).
  const tLong = firstTooLong({ name, description }, [['name', LIMITS.tournamentNameMax], ['description', LIMITS.descriptionMax]]);
  if (tLong) return bad({ error: `${tLong[0]} must be ${tLong[1]} characters or fewer` });
  const tBadUrl = firstDisallowedImageUrl({ banner_url, logo_url, sponsor_logo_url }, ['banner_url', 'logo_url', 'sponsor_logo_url']);
  if (tBadUrl) return bad({ error: `${tBadUrl} must be an uploaded image URL`, code: 'INVALID_IMAGE_URL' });
  // Audit A4 (P2C-17: "a UPI ID and/or a QR image"): the QR is a picture uploaded to SportClan, like the logos
  if (firstDisallowedImageUrl({ upi_qr: (body.settings as { upi?: { qr?: unknown } } | undefined)?.upi?.qr ?? null }, ['upi_qr'])) return bad({ error: 'The UPI QR must be a picture you upload.', code: 'INVALID_IMAGE_URL' });
  // Validate format (SC-37) — unknown enum previously 500'd on insert.
  if (!isValidTournamentFormat(format)) {
    return bad({ error: `Invalid format. Must be one of: ${TOURNAMENT_FORMATS.join(', ')}` });
  }
  // E64-002: the city is one from the list, stored with its name (a bad id failed the insert: a 500).
  // An event takes its tournament's, already checked.
  let cityName: string | null = city || null;
  if (kind !== 'event' && city_id != null && city_id !== '') {
    const found = await cityById(city_id);
    if (!found) return bad({ error: 'That city isn’t on the list. Pick it from the list.', code: 'INVALID_CITY' });
    cityName = found.name;
  }
  const parent = kind === 'parent';
  const haBad = parent ? null : homeAwayRefusal(format, home_away);
  if (haBad) return bad(haBad);
  // BUILD 2.4: the organiser's rules per stage, checked by the shared validator.
  const createSportSlug = normSportSlug((await getSport(String(sport_id)))?.slug);
  const mrBad = parent ? null : tournamentRulesRefusal(createSportSlug, match_rules);
  if (mrBad) return bad(mrBad);
  // BUILD 4.11: open entry is settings.entry. Apps before it send `is_open:
  // true` on every create with no choice behind it, so that field stays
  // ignored — honouring it would turn every older app's tournament open.
  // BUILD Stage 4: the tournament-wide settings, checked by the shared validator.
  const setBad = parent ? null : settingsRefusal(createSportSlug, format, settings);
  if (setBad) return bad(setBad);
  // E64 final L3 FC-N4: awards given here pass the same word check as on the awards screen (N-R7-S122).
  const createWords = parent ? [] : awardsProfanity((settings as { awards?: unknown } | null | undefined)?.awards);
  if (createWords.length) return bad({ error: 'PROFANITY_DETECTED', detected_words: createWords });
  // Stage 9 · T16: ladders and box leagues are for the one-on-one and pair sports.
  const lbBad = parent ? null : ladderCreateRefusal(createSportSlug, format);
  if (lbBad) return bad(lbBad);
  // BUILD 4.15: a Swiss is chess, with its rounds.
  if (!parent && format === 'swiss') {
    // Stage 12 · CH5: a team Swiss of team ties too (the tie is in the match rules).
    const mr = match_rules as { default?: { tie?: unknown; rubbers?: unknown } } | null | undefined;
    const swBad = swissCreateRefusal(createSportSlug, settings, { entryKind: entry_kind ?? 'team', ties: !!(mr?.default?.tie || mr?.default?.rubbers) });
    if (swBad) return bad(swBad);
    // Oct 2026: rounds up to one fewer than the players (no fixed top of 11).
    const players = Number.isInteger(Number(max_teams)) ? Number(max_teams) : null;
    const rBad = swissRoundsProblem((settings as { swiss?: { rounds?: unknown } }).swiss?.rounds, players);
    if (rBad) return bad({ error: rBad, code: 'INVALID_TOURNAMENT_SETTINGS' });
  }
  // BUILD 4.2: tie-break names are checked (they were stored as sent, and an
  // unknown one was silently skipped by the table).
  const tbBad = parent ? null : tiebreakRefusal(createSportSlug, tiebreaker_rules);
  if (tbBad) return bad(tbBad);
  // Badminton gap 2: who enters — a team, one player or a pair.
  const ekBad = parent ? null : entryKindRefusal(createSportSlug, entry_kind);
  if (ekBad) return bad(ekBad);
  // Badminton gap 3: how many events a player may enter (a tournament made of events).
  const elBad = parent ? eventLimitsRefusal(body.event_limits) : null;
  if (elBad) return bad(elBad);
  // Bound max_teams (SC-39) — 0/1/absurd values previously created degenerate
  // tournaments. A parent has no entries of its own, so no size.
  // Oct 2026: no upper cap — at least 2 (a draw needs two).
  const maxTeamsNum = Number(max_teams);
  if (!parent && !isCount(maxTeamsNum, LIMITS.tournamentMinTeams)) {
    return bad({ error: `max_teams must be a whole number, at least ${LIMITS.tournamentMinTeams}` });
  }
  // Validate the sport (unknown/malformed/deactivated → clean 400, not a 500).
  const sportErr = await validateSportForCreate(sport_id);
  if (sportErr) return bad({ error: sportErr });
  // Whitelist only string values in sport_metadata to avoid arbitrary
  // shape injection. Empty strings and __custom__ sentinel are dropped.
  const metadata: Record<string, string> = {};
  if (sport_metadata && typeof sport_metadata === 'object') {
    for (const [k, v] of Object.entries(sport_metadata)) {
      if (typeof v === 'string' && v && v !== '__custom__') {
        metadata[k] = v;
      }
    }
  }

  // SC-58: optional groups_knockout configuration (organizer-chosen group
  // count / size + qualifiers per group, incl. top-1). Validated here and only
  // persisted when provided, so the insert stays compatible even if migration
  // 038 (which adds these columns) has not been applied yet.
  const groupsConfigFields: Record<string, number> = {};
  const cfgInt = (v: unknown) => (v === undefined || v === null || parent ? null : Number(v));
  const ng = cfgInt(num_groups);
  if (ng !== null) {
    // BUILD 4.3: at least 2 groups (Oct 2026: no upper cap).
    if (!isCount(ng, GROUPS_MIN)) {
      return bad({ error: `Groups must be at least ${GROUPS_MIN}.`, code: 'BAD_GROUPS' });
    }
    groupsConfigFields.num_groups = ng;
  }
  const gs = cfgInt(group_size);
  if (gs !== null) {
    if (!isCount(gs, 2)) {
      return bad({ error: 'group_size must be a whole number, at least 2' });
    }
    groupsConfigFields.group_size = gs;
  }
  const qpg = cfgInt(qualifiers_per_group);
  if (qpg !== null) {
    // BUILD 4.4: at least 1 through from each group (Oct 2026: no upper cap).
    if (!isCount(qpg, QUALIFIERS_MIN)) {
      return bad({ error: `At least ${QUALIFIERS_MIN} team must go through from each group.`, code: 'BAD_GROUPS' });
    }
    groupsConfigFields.qualifiers_per_group = qpg;
  }
  // SC-110: for groups_knockout, qualifiers_per_group cannot exceed group_size
  // (you can't advance more teams from a group than the group contains).
  if (format === 'groups_knockout' && gs !== null && qpg !== null && qpg > gs) {
    return bad({ error: 'qualifiers_per_group cannot exceed group_size' });
  }
  // BUILD 4.3: every group needs 2 teams, so a group count the tournament
  // can't fill could never be drawn.
  if (format === 'groups_knockout' && ng !== null && maxTeamsNum < ng * 2) {
    return bad({ error: `${plural(ng, 'group')} need${ng === 1 ? 's' : ''} at least ${ng * 2} teams; max teams is ${maxTeamsNum}.`, code: 'GROUPS_TOO_SMALL' });
  }
  // BUILD 1.12: the group size is a cap — a tournament that takes more teams
  // than its groups can hold could never be drawn.
  if (format === 'groups_knockout' && ng !== null && gs !== null && maxTeamsNum > ng * gs) {
    return bad({
      error: `Max teams (${maxTeamsNum}) is more than ${ng} groups of ${gs} can hold (${ng * gs}).`,
      code: 'GROUPS_TOO_SMALL',
    });
  }

  return {
    row: {
      sport_id,
      name: String(name).trim(),
      description: description || null,
      format,
      city_id: city_id || null,
      city: cityName,
      venue: venue || null,
      start_date: start_date || null,
      end_date: end_date || null,
      entry_fee: entry_fee ?? 0,
      max_teams: parent ? null : max_teams ?? null,
      prize_pool: prize_pool ?? null,
      banner_url: banner_url || null,
      logo_url: logo_url || null,
      // BUILD 4.2; BUILD 4.15: a Swiss without its own order ranks on Buchholz, then Sonneborn-Berger, then wins.
      // N-FMT-2 (launch test plan): for CHESS. Any other sport's Swiss got chess's order too — one the
      // server refuses for that sport, and not the order its form shows: it takes the sport's own standard.
      tiebreaker_rules: !parent && Array.isArray(tiebreaker_rules) && tiebreaker_rules.length ? storedTiebreaks(tiebreaker_rules)
        : !parent && format === 'swiss' ? swissDefaultTiebreaks(createSportSlug) : [],
      sport_metadata: metadata,
      sponsor_name: sponsor_name || null,
      sponsor_logo_url: sponsor_logo_url || null,
      organiser_name: organiser_name || null,
      organiser_mobile: organiser_mobile || null,
      registration_deadline: registration_deadline || null,
      // Scheduling (feature): daily window + grounds + duration drive fixture
      // slotting at generate time. All optional — absent → sequential fallback.
      daily_start_time: daily_start_time || null,
      daily_end_time: daily_end_time || null,
      match_duration_minutes: match_duration_minutes ?? null,
      buffer_minutes: buffer_minutes ?? null,
      ground_count: ground_count ?? null,
      ground_names: Array.isArray(ground_names) && ground_names.length > 0 ? ground_names : null,
      home_away: homeAwayFor(format), // BUILD 1.11
      match_rules: parent ? null : storedStageRules(createSportSlug, match_rules), // BUILD 2.4
      // BUILD Stage 4; badminton gap 3: a parent's settings are its limit of events per player.
      settings: parent ? (storedEventLimits(body.event_limits) ? { v: 1, eventLimits: storedEventLimits(body.event_limits) } : null)
        : withNewPoints(createSportSlug, format, settings ? storedSettings(settings) : null),
      // Badminton gaps 1–2. Only written when they differ from the column
      // defaults, so a plain tournament's insert is exactly as before.
      ...(parent ? { is_parent: true } : {}),
      ...(!parent && typeof entry_kind === 'string' && entry_kind !== 'team' ? { entry_kind } : {}),
      ...groupsConfigFields,
    },
  };
}

/** A join code no tournament has (retrying a few times on a collision). */
async function freshEntryCode(): Promise<string> {
  let entry_code = generateEntryCode();
  for (let i = 0; i < 5; i++) {
    const { data: existing } = await supabase
      .from('tournaments')
      .select('id')
      .eq('entry_code', entry_code)
      .maybeSingle();
    if (!existing) break;
    entry_code = generateEntryCode();
  }
  return entry_code;
}

/**
 * Badminton gap 1: the rows for these events of `parent` — each event's own
 * settings over the parent's shared ones, checked like any tournament. Returns
 * the first refusal (naming the event) or the rows to insert.
 */
/** Oct 2026: `n` unused entry codes in one or two queries (it was one query per event). */
async function freshEntryCodes(n: number): Promise<string[]> {
  const out = new Set<string>();
  for (let round = 0; out.size < n && round < 6; round++) {
    const want = Array.from({ length: (n - out.size) * 2 }, generateEntryCode).filter((c) => !out.has(c));
    const found = await selectAllIn(want, (c, f, to) => supabase.from('tournaments').select('entry_code').in('entry_code', c).order('id').range(f, to)).catch(() => []);
    const taken = new Set((Array.isArray(found) ? found as Array<{ entry_code?: string }> : []).map((x) => x.entry_code));
    for (const c of want) if (!taken.has(c) && out.size < n) out.add(c);
  }
  return [...out];
}

async function eventRowsFor(
  parent: Record<string, any>,
  events: Array<Record<string, any>>,
  startOrder: number,
  probe = false,
): Promise<{ refusal: Record<string, unknown> } | { rows: Array<Record<string, unknown>> }> {
  const rows: Array<Record<string, unknown>> = [];
  // Oct 2026 (no caps — 100+ events): every event's row built at once, the codes in one go.
  const codes = probe ? [] : await freshEntryCodes(events.length);
  const builtAll = await Promise.all(events.map((ev) => {
    const label = String(ev.label).trim();
    const body: Record<string, any> = { sport_id: parent.sport_id };
    for (const k of SHARED_KEYS) body[k] = parent[k];
    for (const k of EVENT_KEYS) if (k in ev) body[k] = ev[k];
    body.entry_kind = ev.entry_kind;
    body.name = eventName(String(parent.name), label);
    if (body.format === undefined) body.format = parent.format;
    // An event without its own fee or prize takes the tournament's.
    if (body.entry_fee === undefined) body.entry_fee = parent.entry_fee;
    if (body.prize_pool === undefined) body.prize_pool = parent.prize_pool;
    return tournamentRowFrom(body, 'event');
  }));
  for (let i = 0; i < events.length; i++) {
    const label = String(events[i]!.label).trim();
    const built = builtAll[i]!;
    if ('refusal' in built) {
      const r = built.refusal as { error?: string };
      return { refusal: { ...built.refusal, error: `${label}: ${r.error ?? 'check this event'}`, event: label } };
    }
    rows.push({
      ...built.row,
      // Stage 13 follow-up (found testing a team event beside a singles one): rows go in one
      // insert, where a key one row leaves out is null for it — so a team event's entry kind
      // (left out as the column default) became null and the insert failed. Always written.
      entry_kind: (built.row as { entry_kind?: string }).entry_kind ?? 'team',
      sport_metadata: parent.sport_metadata ?? {},
      parent_id: parent.id,
      event_label: label,
      event_order: startOrder + i, // Oct 2026: no cap (needs the event_order CHECK dropped)
      created_by: parent.created_by,
      entry_code: probe ? null : codes[i] ?? await freshEntryCode(),
    });
  }
  return { rows };
}

/** Best-effort: the tournament's group chat, its creator in it as admin. */
async function createTournamentChat(name: string, userId: string): Promise<string | null> {
  try {
    const { data: chat } = await supabase
      .from('chats')
      .insert({ is_group: true, name: `${name} Chat`, created_by: userId })
      .select('id')
      .single();
    if (!chat) return null;
    await supabase.from('chat_participants').insert({ chat_id: chat.id, user_id: userId, role: 'admin' });
    return chat.id as string;
  } catch {
    return null; /* chat creation is best-effort */
  }
}

export async function createTournament(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    // SC-434: hosting a tournament used to need Premium. There are no tiers any
    // more — anyone signed in can run one.
    const body = (req.body || {}) as Record<string, any>;
    // Badminton gap 1: a tournament made of events. The parent takes the shared
    // details; each event its own format, size, category, rules and fee.
    const events = body.events;
    const withEvents = events !== undefined && events !== null;
    if (withEvents) {
      const evBad = eventsListRefusal(events);
      if (evBad) return res.status(400).json(evBad);
    }
    const parentBody = withEvents ? { ...body, format: body.format ?? events[0]?.format ?? 'knockout' } : body;
    const built = await tournamentRowFrom(parentBody, withEvents ? 'parent' : 'single');
    if ('refusal' in built) return res.status(400).json(built.refusal);
    // Each event is checked before anything is written.
    if (withEvents) {
      const probe = await eventRowsFor({ ...built.row, id: null, created_by: userId }, events, 0, true);
      if ('refusal' in probe) return res.status(400).json(probe.refusal);
    }

    // Audit #68: a retry after a timeout returns the tournament the first try made.
    const clientKey = requestKeyOf(req);
    const firstTry = async (): Promise<Record<string, any> | null> => {
      if (!clientKey) return null;
      const { data: t } = await supabase.from('tournaments').select('*').eq('created_by', userId).eq('client_key', clientKey).maybeSingle();
      if (!t) return null;
      if (!withEvents) return t as Record<string, any>;
      const { data: evs } = await pagedRead(() => supabase.from('tournaments').select('*').eq('parent_id', (t as { id: string }).id));
      return { ...t, events: [...((evs ?? []) as Array<Record<string, any>>)].sort((a, b) => (a.event_order ?? 0) - (b.event_order ?? 0)) };
    };
    const made = await firstTry();
    if (made) return res.json({ tournament: made, replayed: true });

    // P4 scale 0a: an entry-code clash (two made at once, or luck) is tried again with a fresh code.
    const { data: tournament, error, busy } = await insertWithFreshCode<Record<string, any>>('entry_code', () => supabase
      .from('tournaments')
      .insert({ ...built.row, entry_code: generateEntryCode(), created_by: userId, ...(clientKey ? { client_key: clientKey } : {}) })
      .select('*')
      .single());
    if (busy) return res.status(503).json(CODE_BUSY);
    if (error && clientKey && isUniqueClash(error)) {
      const same = await firstTry();
      if (same) return res.json({ tournament: same, replayed: true });
    }
    if (error || !tournament) return res.status(500).json({ error: sanitizeError(error) || 'Failed to create tournament' });

    // Board audit round 2 (the S1 class): the parent row (with the request's key) is what a retry replays — a tournament
    // made of events whose events aren't all written (a refusal, a throw) takes the parent back out, so the retry makes
    // it whole (never a replayed tournament with no events).
    // Closing check B1 (the class): the take-back checked — one that didn't land is said (never a 400 / 500 that reads as
    // "nothing was made" with the parent left for the retry to replay with no events)
    const PARENT_LEFT = { error: 'The tournament wasn’t fully made and couldn’t be taken back just now. If it shows with no events, delete it, then make it again.', code: 'EVENTS_NOT_SAVED', partial: true };
    const takeBackParent = async (): Promise<boolean> => { if (!withEvents) return true; const { error: dErr } = await supabase.from('tournaments').delete().eq('id', tournament.id); return !dErr; };
    try {
      // Auto-create tournament group chat (best-effort). Store the chat reference
      // on the tournament — a loose metadata link, there's no FK column for it.
      const metadata = (built.row.sport_metadata ?? {}) as Record<string, string>;
      const chatId = await createTournamentChat(String(built.row.name), userId);
      if (chatId) {
        await supabase.from('tournaments').update({ sport_metadata: { ...metadata, _chat_id: chatId } }).eq('id', tournament.id);
        (tournament as Record<string, unknown>).sport_metadata = { ...metadata, _chat_id: chatId };
      }

      // Per-day window overrides (optional).
      await upsertDayWindows(tournament.id, body.day_windows);

      if (withEvents) {
        // The events share the parent's chat (one chat for the whole tournament).
        const made = await eventRowsFor(tournament as Record<string, any>, events, 0);
        if ('refusal' in made) { if (!(await takeBackParent())) return res.status(503).json(PARENT_LEFT); return res.status(400).json(made.refusal); }
        // N-R7-104: one insert for every event; a key one event leaves out (e.g. qualifiers_per_group
        // set on the groups event only) takes the column default, not NULL. P4 scale 0a: an event entry-code clash
        // tries the whole insert again with fresh codes (insertEventRows), then 503 CODE_BUSY.
        const { data: eventRows, error: evErr, busy: evBusy } = await insertEventRows(made.rows);
        if (evErr || !eventRows) {
          // All or nothing: an event that won't insert takes the parent with it.
          if (!(await takeBackParent())) return res.status(503).json(PARENT_LEFT);
          if ((evErr as { code?: string } | null)?.code === '23514') return res.status(409).json({ error: 'A tournament can’t have more than 100 events yet. Try again later.', code: 'EVENTS_LIMIT_DB' });
          if (evBusy) return res.status(503).json(CODE_BUSY);
          return res.status(500).json({ error: sanitizeError(evErr) || 'Failed to create the events' });
        }
        const sorted = [...(eventRows as Array<Record<string, any>>)].sort((a, b) => (a.event_order ?? 0) - (b.event_order ?? 0));
        return res.json({ tournament: { ...tournament, events: sorted } });
      }
    } catch (e) {
      if (!(await takeBackParent().catch(() => false))) return res.status(503).json(PARENT_LEFT);
      throw e;
    }

    return res.json({ tournament });
  } catch (e) {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// POST /tournaments/:id/events — badminton gap 1: add events to a tournament
// made of events (before it's finished). Any organiser.
export async function addEvents(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { id } = req.params;
    const { data: parent } = await supabase.from('tournaments').select('*').eq('id', id).maybeSingle();
    if (!parent) return res.status(404).json({ error: 'Tournament not found' });
    if (!(await isTournamentOrganiser(id, userId))) return res.status(403).json({ error: 'Only the organiser can add events.' });
    if (!(parent as { is_parent?: boolean }).is_parent) {
      return res.status(409).json({ error: 'Events are added to a tournament made of events.', code: 'NOT_A_PARENT' });
    }
    if (parent.status === 'completed' || parent.status === 'cancelled') {
      return res.status(409).json({ error: parent.status === 'completed' ? 'This tournament is finished.' : 'This tournament was cancelled.', code: 'TOURNAMENT_FINISHED' });
    }
    const { data: existing } = await pagedRead(() => supabase.from('tournaments').select('event_label, event_order').eq('parent_id', id));
    const have = (existing ?? []) as Array<{ event_label: string | null; event_order: number | null }>;
    const events = (req.body || {}).events;
    const evBad = eventsListRefusal(events, have.map((e) => e.event_label ?? '').filter(Boolean));
    if (evBad) return res.status(400).json(evBad);
    const next = have.reduce((m, e) => Math.max(m, (e.event_order ?? -1) + 1), 0);
    const made = await eventRowsFor(parent as Record<string, any>, events, next);
    if ('refusal' in made) return res.status(400).json(made.refusal);
    const { data: rows, error, busy } = await insertEventRows(made.rows); // N-R7-104; P4 scale 0a
    if (busy) return res.status(503).json(CODE_BUSY);
    // Until migration 123 is applied the database refuses more than 100 events (no app cap).
    if ((error as { code?: string } | null)?.code === '23514') return res.status(409).json({ error: 'This tournament can’t take more events yet. Try again later.', code: 'EVENTS_LIMIT_DB' });
    if (error || !rows) return res.status(500).json({ error: sanitizeError(error) || 'Failed to add the events' });
    await refreshParentStatus(id);
    return res.json({ events: rows });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// GET /tournaments
export async function listTournaments(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { sport_id, city_id, mine, organiser } = req.query as Record<string, string | undefined>;
    // E64-029 (E2E cricket 64): `organiser=<user id>` lists the tournaments that person runs (made or co-organises),
    // for the "Organised" card on their profile — "Mine" for anyone. Hidden like their profile (blocked / deleted).
    if (organiser !== undefined && !isUuid(organiser)) return res.status(400).json({ error: 'organiser must be a valid user.' });
    if (organiser && organiser !== userId && await targetUserHidden(organiser, userId)) return res.json({ tournaments: [], ...pageMeta(0, parsePagination(req.query as Record<string, unknown>)), organiser });
    const orgId = mine === '1' ? userId : organiser ?? null;
    // Phase 3 B08-F6/F11: a bad city is a 400, not a 500; an unknown status is a
    // 400, and an older build's `registration` reads as `upcoming`.
    if (city_id !== undefined && !isUuid(city_id)) return res.status(400).json({ error: 'city_id must be a valid city.' });
    const status = listStatusFilter(req.query.status);
    if (status === 'bad') return res.status(400).json({ error: `status must be one of: ${TOURNAMENT_STATUSES.join(', ')}` });
    const resolvedSportId = await resolveSportId(sport_id);
    const p = parsePagination(req.query as Record<string, unknown>);
    const hide = mine === '1' ? false : await hideTestFor(userId);
    // Badminton gap 1: an app that knows events lists a tournament made of
    // events once (its events inside it); an older app gets each event as a
    // tournament of its own ("Open · Men's singles") and never the parent,
    // which it couldn't enter or draw.
    const grouped = clientHas(req, 'events');
    // The same filters for every query below (the list, and the "All" buckets).
    // N-RWG4-10 (launch test plan): "Mine" is every tournament this person organises — the ones they
    // made AND the ones they co-organise (an event's organisers are its parent's). It was created_by only.
    // E64 decisions D-29.6 (L3 G7 F-029-1): every co-organiser row, paged (it stopped at 1000).
    const coOrganised = orgId
      ? [...new Set((await allRows<{ tournament_id: string }>(() => supabase.from('tournament_organisers').select('id, tournament_id').eq('user_id', orgId)))
        .map((r) => r.tournament_id).filter((x) => isUuid(x)))]
      : [];
    // Everything but whose list it is.
    const scoped = (q: any, st: string | null) => {
      if (resolvedSportId) q = q.eq('sport_id', resolvedSportId);
      if (city_id) q = q.eq('city_id', city_id);
      if (st) q = q.eq('status', st);
      // B03 (V245, D3): test tournaments are hidden from real viewers' lists (E64-029: someone else's organised list too).
      if (mine !== '1' && hide) q = excludeTest(q);
      return grouped ? q.is('parent_id', null) : q.eq('is_parent', false);
    };
    const filtered = (q: any, st: string | null) => scoped(orgId ? q.eq('created_by', orgId) : q, st);
    // D2 (visual review): list cards show "🏆 <champion>" on a completed tournament.
    const COLS = '*, champion:teams!champion_team_id(id, name, short_name)';
    let rows: Array<Record<string, unknown>>;
    let count: number | null;
    if (orgId && coOrganised.length) {
      // D-29.6: made OR co-organised (or an event of one) — the ids went into one `.or(id.in.(…))` URL, which
      // fails long before 1,000 of them. Now: the made ones, and the co-organised ids in chunks (by id and by
      // parent), each read paged with only the columns the order needs; merged, ordered and paged here as the
      // database orders them; then the page's rows read whole.
      ({ rows, count } = await organisedPage(orgId, coOrganised, scoped, status, !status && mine !== '1', p, COLS, grouped));
    } else if (!status && mine !== '1') {
      // Profile & Settings tidy-up: "All" runs live → upcoming → completed →
      // cancelled (it led with the newest-made, often cancelled, tournament).
      // Within a bucket: live and completed by start date (latest first),
      // upcoming soonest first, cancelled newest-made first.
      const counts = Object.fromEntries(await Promise.all(ALL_LIST_ORDER.map(async (st) => {
        const { count: n, error: e } = await filtered(supabase.from('tournaments').select('id', { count: 'exact', head: true }), st);
        if (e && !isRangeError(e)) throw e;
        return [st, n ?? 0] as const;
      })));
      const slices = bucketSlices(counts, p.from, p.to);
      const parts = await Promise.all(slices.map(async (s) => {
        let q = filtered(supabase.from('tournaments').select(COLS), s.status);
        q = s.status === 'upcoming' ? q.order('start_date', { ascending: true, nullsFirst: false })
          : s.status === 'cancelled' ? q.order('created_at', { ascending: false })
          : q.order('start_date', { ascending: false, nullsFirst: false });
        const { data: d, error: e } = await q.order('created_at', { ascending: false }).order('id', { ascending: true }).range(s.from, s.to);
        if (e && !isRangeError(e)) throw e;
        return (d || []) as Array<Record<string, unknown>>;
      }));
      rows = parts.flat();
      count = ALL_LIST_ORDER.reduce((a, st) => a + (counts[st] ?? 0), 0);
    } else {
      const { data, error, count: c } = await filtered(
        supabase.from('tournaments').select(COLS, { count: 'exact' }).order('created_at', { ascending: false }).range(p.from, p.to),
        status,
      );
      if (error && !isRangeError(error)) return res.status(500).json({ error: sanitizeError(error) });
      rows = (data || []) as Array<Record<string, unknown>>;
      count = c ?? null;
    }
    if (grouped) await attachEventSummaries(rows);
    // E64-029: say whose list it is — an older server ignores `organiser` and answers every tournament.
    return res.json({ tournaments: rows, ...pageMeta(count, p), ...(organiser ? { organiser } : {}) });
  } catch (e) {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

type OrgLight = { id: string; status: string | null; start_date: string | null; created_at: string | null };

/** Nulls last, either way (PostgREST `nullsFirst: false`). */
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0); // byte order, as the database's ids and ISO dates
const byDate = (a: string | null, b: string | null, asc: boolean): number => {
  if (a == null || b == null) return a == null ? (b == null ? 0 : 1) : -1;
  return asc ? cmp(a, b) : cmp(b, a);
};
/** The list order the database gives (listTournaments): "All" in status buckets, else newest made first. */
export function organisedOrder(rows: OrgLight[], buckets: boolean): OrgLight[] {
  const tail = (a: OrgLight, b: OrgLight) => byDate(a.created_at, b.created_at, false) || cmp(a.id, b.id);
  if (!buckets) return [...rows].sort(tail);
  const rank = (st: string | null) => (ALL_LIST_ORDER as readonly string[]).indexOf(st ?? '');
  return rows.filter((r) => rank(r.status) >= 0).sort((a, b) => rank(a.status) - rank(b.status)
    || (a.status === 'upcoming' ? byDate(a.start_date, b.start_date, true) : a.status === 'cancelled' ? 0 : byDate(a.start_date, b.start_date, false))
    || tail(a, b));
}

/**
 * E64 decisions D-29.6: one page of the tournaments a person organises — made, co-organised, or an event of a
 * co-organised one — with no list of ids in one URL and no 1,000-row stop. Same rows, order and total as
 * the single query gave.
 */
async function organisedPage(
  orgId: string, coOrganised: string[], scoped: (q: any, st: string | null) => any, status: string | null,
  buckets: boolean, p: { from: number; to: number }, cols: string, grouped = false,
): Promise<{ rows: Array<Record<string, unknown>>; count: number }> {
  const LIGHT = 'id, status, start_date, created_at';
  const light = () => supabase.from('tournaments').select(LIGHT);
  const [made, byId, byParent] = await Promise.all([
    allRows<OrgLight>(() => scoped(light().eq('created_by', orgId), status)),
    selectAllIn<OrgLight>(coOrganised, (c, f, to) => scoped(light().in('id', c), status).order('id', { ascending: true }).range(f, to)),
    // L3 DC-9: an events-aware app lists top-level tournaments only (parent_id is null), so events are never read for it.
    grouped ? Promise.resolve([] as OrgLight[]) : selectAllIn<OrgLight>(coOrganised, (c, f, to) => scoped(light().in('parent_id', c), status).order('id', { ascending: true }).range(f, to)),
  ]);
  const all = new Map<string, OrgLight>();
  for (const r of [...made, ...byId, ...byParent]) all.set(r.id, r);
  const ordered = organisedOrder([...all.values()], buckets);
  const pageIds = ordered.slice(p.from, p.to + 1).map((r) => r.id);
  const full = pageIds.length
    ? await selectAllIn<Record<string, unknown>>(pageIds, (c, f, to) => (supabase.from('tournaments').select(cols) as any).in('id', c).order('id', { ascending: true }).range(f, to))
    : [];
  const byKey = new Map(full.map((r) => [r.id as string, r]));
  return { rows: pageIds.map((id) => byKey.get(id)).filter((r): r is Record<string, unknown> => !!r), count: ordered.length };
}

/** Badminton gap 1: each parent on a list page carries its events' labels and kinds. */
/** Exported for the unpaged-reads test. */
export async function attachEventSummaries(rows: Array<Record<string, unknown>>): Promise<void> {
  const parents = rows.filter((r) => r.is_parent).map((r) => r.id as string);
  if (parents.length === 0) return;
  const { data } = await pagedRead(() => supabase
    .from('tournaments')
    .select('id, parent_id, event_label, event_order, entry_kind, status')
    .in('parent_id', parents)
    .order('event_order', { ascending: true }));
  const byParent = new Map<string, Array<Record<string, unknown>>>();
  for (const e of (data ?? []) as Array<Record<string, unknown>>) {
    const k = e.parent_id as string;
    byParent.set(k, [...(byParent.get(k) ?? []), { id: e.id, label: e.event_label, entry_kind: e.entry_kind, status: e.status }]);
  }
  for (const r of rows) if (r.is_parent) { r.events = byParent.get(r.id as string) ?? []; r.events_count = (r.events as unknown[]).length; }
}

/** The entry columns the app reads (the fee only for an organiser). */
// Stage 9 · T12: the organiser sees when an "amateurs only" entry was declared (migration 129).
const entryCols = (organiser: boolean) => `id, team_id, status, seed, group_label, club, entered_at, entry_tag,${organiser ? ' fee_paid_at, fee_note, amateur_declared_at,' : ''} team:team_id (id, name, short_name, logo_url, sport_id)`;

export type EntrySummary = {
  approved: number; pending: number; withdrawn: number; rejected: number; total: number;
  /** Stage 9 · T13: entries waiting for a place (in the total too). */
  waitlisted: number;
  /** Organisers: approved entries marked paid. */
  fee_paid?: number;
  /** Groups → knockout: approved entries per group label (null = not placed), for the draw's check. */
  groups?: Array<{ label: string | null; count: number }>;
};

/** Oct 2026 · the counts behind the tournament page (no list needed). */
export async function entrySummary(tournamentId: string, organiser: boolean, groups: boolean): Promise<EntrySummary> {
  const count = async (status: string, extra?: (q: any) => any) => {
    let q: any = supabase.from('tournament_entries').select('id', { count: 'exact', head: true }).eq('tournament_id', tournamentId).eq('status', status);
    if (extra) q = extra(q);
    return ((await q).count ?? 0) as number;
  };
  const [approved, pending, withdrawn, rejected, waitlisted] = await Promise.all(['approved', 'pending', 'withdrawn', 'rejected', 'waitlisted'].map((st) => count(st)));
  const out: EntrySummary = { approved, pending, withdrawn, rejected, waitlisted, total: approved + pending + withdrawn + rejected + waitlisted };
  if (organiser) out.fee_paid = await count('approved', (q) => q.not('fee_paid_at', 'is', null));
  if (groups) {
    const rows = await allRows<{ group_label: string | null }>(() => supabase.from('tournament_entries').select('group_label').eq('tournament_id', tournamentId).eq('status', 'approved'));
    const by = new Map<string | null, number>();
    for (const r of rows) by.set(r.group_label ?? null, (by.get(r.group_label ?? null) ?? 0) + 1);
    out.groups = [...by].map(([label, c]) => ({ label, count: c }));
  }
  return out;
}

/** Oct 2026 · the entries the page needs without the list: the viewer's teams', and the champion's. */
async function keyEntries(tournamentId: string, userId: string, organiser: boolean, championTeamId: string | null): Promise<unknown[]> {
  // The viewer's teams' entries, joined in the database (a member of thousands
  // of teams no longer reads them all first), and the champion's.
  const [mine, champ] = await Promise.all([
    allRows<Record<string, unknown>>(() => supabase.from('tournament_entries')
      .select(`${entryCols(organiser)}, mem:teams!team_id!inner(m:team_members!inner(user_id))`)
      .eq('tournament_id', tournamentId).eq('mem.m.user_id', userId)),
    championTeamId
      ? supabase.from('tournament_entries').select(entryCols(organiser)).eq('tournament_id', tournamentId).eq('team_id', championTeamId).maybeSingle().then((r) => r.data as unknown as Record<string, unknown> | null)
      : Promise.resolve(null),
  ]);
  // N-R3-6 (launch test plan, found on the phone): the viewer's own entries say so — the app worked it out
  // by downloading every team the viewer is in (1,848 pages' worth for a busy captain), and showed
  // 'Apply to enter' to a captain already entered (or on the waitlist) until that finished, or for good.
  const out: Array<Record<string, unknown>> = mine.map(({ mem: _mem, ...e }) => ({ ...e, mine: true }));
  if (champ && !out.some((e) => e.id === champ.id)) out.push(champ);
  return out;
}

const ENTRY_PAGE_MAX = 100;

// GET /tournaments/:id/entries?status=approved|pending|withdrawn|rejected&offset=&limit=&q=
// Oct 2026 (Dipak: no full download) · one page of a tournament's entries, in
// the order the page shows them (seed, then entry time), with the total.
export async function getEntriesPage(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const id = String(req.params.id);
    if (!isUuid(id)) return res.status(404).json({ error: 'Tournament not found' });
    const { data: t } = await supabase.from('tournaments').select('id').eq('id', id).maybeSingle();
    if (!t) return res.status(404).json({ error: 'Tournament not found' });
    const status = String(req.query.status ?? 'approved');
    if (!['approved', 'pending', 'withdrawn', 'rejected', 'waitlisted'].includes(status)) return res.status(400).json({ error: 'Unknown status.', code: 'BAD_STATUS' });
    const offset = Math.max(0, Math.min(10_000_000, parseInt(String(req.query.offset ?? '0'), 10) || 0));
    const limit = Math.max(1, Math.min(ENTRY_PAGE_MAX, parseInt(String(req.query.limit ?? '50'), 10) || 50));
    const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 60) : '';
    const organiser = await isTournamentOrganiser(id, userId);
    // A name search goes through the team (an inner join, so the entry drops when it doesn't match).
    const cols = q ? entryCols(organiser).replace('team:team_id (', 'team:team_id!inner (') : entryCols(organiser);
    let query: any = supabase.from('tournament_entries').select(cols, { count: 'exact' }).eq('tournament_id', id).eq('status', status);
    if (q) query = query.ilike('team.name', `%${escapeLike(q)}%`);
    const { data, count, error } = await query
      .order('seed', { ascending: true, nullsFirst: false })
      .order('entered_at', { ascending: true })
      .order('id', { ascending: true })
      .range(offset, offset + limit - 1);
    if (error) return res.status(500).json({ error: sanitizeError(error) });
    const rows = (data ?? []) as unknown[];
    return res.json({ entries: rows, total: count ?? rows.length, has_more: offset + rows.length < (count ?? 0) });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// GET /tournaments/:id
export async function getTournament(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { id } = req.params;
    const { data: tournament, error } = await supabase
      .from('tournaments')
      .select('*')
      .eq('id', id)
      .maybeSingle();
    if (error || !tournament) return res.status(404).json({ error: 'Tournament not found' });
    // Item 17 (25 Nov 2026): the reads below were one after the other (11–12 trips); the ones that
    // don't need each other's answer go together.
    const paged = clientHas(req, 'entries_paged');
    const isParent = (tournament as { is_parent?: boolean }).is_parent === true;
    const parentId = isParent ? null : (tournament as { parent_id?: string | null }).parent_id ?? null;
    const readEntries = async (organiser: boolean): Promise<[unknown, unknown]> => (paged
      // Oct 2026 (Dipak: no full download): an app that pages entries gets the
      // counts and only the entries it needs here (the viewer's own, the
      // champion's); the list comes from GET /tournaments/:id/entries. An older
      // app gets every entry, as before.
      ? Promise.all([
        keyEntries(id, userId, organiser, (tournament as { champion_team_id?: string | null }).champion_team_id ?? null),
        entrySummary(id, organiser, (tournament as { format?: string }).format === 'groups_knockout'),
      ])
      : [await allRows(() => supabase
        .from('tournament_entries')
        // Phase 3 B08-F5: team_id too — the fixture editor keys its team chips on it.
        .select(`${entryCols(organiser)}`)
        .eq('tournament_id', id)), undefined]);
    const [{ organiser, entries, entry_summary }, { count: fixturesCount }, replaced, hasResult, can_open_chat, parentStatus, events, parentRow, follow] = await Promise.all([
      // Cricket gap 10 (5 Oct 2026): who has paid the entry fee is the organisers'
      // record — read only for them; nobody else gets the columns.
      isTournamentOrganiser(id, userId).then(async (org) => {
        const [e, sum] = await readEntries(org);
        return { organiser: org, entries: e as unknown[], entry_summary: sum };
      }),
      // SC-293: authoritative fixture count so the Overview's Quick Stats agrees
      // with the Bracket + Officials tabs. Was: the FE showed fixtures.length, but
      // fixtures are only fetched on the Bracket tab → the Overview (landing tab)
      // always showed "0 fixtures" even for a completed tournament with a full
      // bracket. Counted server-side here (same universe the bracket renders).
      supabase.from('matches').select('id', { count: 'exact', head: true }).eq('tournament_id', id),
      replacedMatchIds(id),
      tournamentHasResult(id),
      // B02 (N2): whether THIS viewer may open the tournament chat, so the app can
      // hide a button that would only answer 403. Signed-out viewers can't.
      canOpenTournamentChat(id, userId),
      // Badminton gap 1: a parent lists its events (status brought up to date);
      // an event names its tournament and its sibling events.
      isParent ? refreshParentStatus(id) : null,
      isParent || parentId ? eventsOf(isParent ? id : parentId!) : null,
      parentId ? supabase.from('tournaments').select('id, name, status, entry_code, settings').eq('id', parentId).maybeSingle() : null,
      // E64-023: whether the viewer follows it, and how many do (left out before migration 178).
      followFields('tournament', String(id), userId),
    ]);
    // N-R7-S124: a replaced fixture isn't one of the bracket's (its corrected copy is).
    (tournament as { fixtures_count?: number }).fixtures_count = Math.max(0, (fixturesCount ?? 0) - (fixturesCount ? replaced.size : 0));
    // BUILD 4.1: whether any result is in — the points and tie-breaks are fixed from then on.
    (tournament as { has_results?: boolean }).has_results = (fixturesCount ?? 0) > 0 ? hasResult : false;
    const family: Record<string, unknown> = {};
    if (isParent) {
      if (parentStatus) (tournament as { status?: string }).status = parentStatus;
      family.events = events;
    } else if (parentId) {
      family.parent = parentRow?.data ?? null;
      family.events = events;
    }
    // Audit #37: whether the viewer organises it (the creator or a co-organiser)
    // comes with the tournament, so a co-organiser's controls show at once.
    Object.assign(tournament as object, follow); // E64-023: is_following / follower_count
    // SEC-W-3: an organiser's edit screen says up front that who can play (age / birth date / gender) is fixed now
    if (organiser === true) (tournament as { eligibility_locked?: boolean }).eligibility_locked = await eligibilityLocked({ id: String(id), settings: (tournament as { settings?: unknown }).settings }).catch(() => false);
    return res.json({ tournament: { ...tournament, can_manage: organiser === true }, entries: entries || [], can_open_chat, ...family, ...(paged ? { entries_paged: true, entry_summary } : {}) });
  } catch (e) {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// POST /tournaments/:id/entries/direct — organiser directly adds a team (auto-approved)
// SC-240: a single player must not be rostered on two DIFFERENT teams in the
// same tournament (they'd have to play against themselves). Returns the name of
// a conflicting team if ANY member of `teamId`'s roster already belongs to
// another team already entered (pending/approved) in this tournament, else null.
// Bounded to 3 queries regardless of pool size (no N² roster cross-product):
// entering roster → other entered team ids → one overlap probe. Distinct teams
// that share NO players are allowed.
/**
 * E64-010 (E2E cricket 64): the refusal names the player, so the captain knows whom to ask about
 * ("Reyansh Shaikh is already registered with Aundh Avengers…"); it said "A player on this team…".
 */
export function rosterOverlapWords(playerName: string | null | undefined, teamName: string | null | undefined): string {
  const team = teamName || 'another team';
  return playerName
    ? `${playerName} is already registered with ${team} in this tournament — a player can play for one team only. Ask ${possessive(team)} captain, or take them off this team.`
    : `A player on this team is already registered with ${team} in this tournament.`;
}

/** Exported for the unpaged-reads test. */
export async function rosterOverlapConflict(
  tournamentId: string,
  teamId: string,
): Promise<{ teamName: string; playerName: string | null; playerId: string | null } | null> {
  const roster = await mustRead(pagedRead(() => supabase
    .from('team_members')
    .select('user_id')
    .eq('team_id', teamId)), 'the team\u2019s players');
  const userIds = Array.from(new Set((roster ?? []).map((m) => m.user_id).filter(Boolean)));
  if (userIds.length === 0) return null;

  const entries = await allRows(() => supabase
    .from('tournament_entries')
    .select('team_id')
    .eq('tournament_id', tournamentId)
    .in('status', ['pending', 'approved', 'waitlisted'])
    .neq('team_id', teamId));
  const otherTeamIds = Array.from(new Set((entries ?? []).map((e) => e.team_id).filter(Boolean)));
  if (otherTeamIds.length === 0) return null;

  // Oct 2026: any number of entered teams — checked a chunk at a time.
  let clash: { team_id: string; user_id?: string } | null = null;
  for (let i = 0; i < otherTeamIds.length && !clash; i += IN_CHUNK) {
    const data = await mustRead(supabase
      .from('team_members')
      .select('team_id, user_id') // E64-010: who
      .in('team_id', otherTeamIds.slice(i, i + IN_CHUNK))
      .in('user_id', userIds)
      .limit(1)
      .maybeSingle(), 'the other teams\u2019 players');
    clash = (data as { team_id: string; user_id?: string } | null) ?? null;
  }
  if (!clash) return null;
  const [{ data: clashTeam }, { data: player }] = await Promise.all([
    supabase.from('teams').select('name').eq('id', clash.team_id).maybeSingle(),
    clash.user_id ? supabase.from('users').select('name, username').eq('id', clash.user_id).maybeSingle() : Promise.resolve({ data: null }),
  ]);
  const p = player as { name?: string | null; username?: string | null } | null;
  return { teamName: clashTeam?.name ?? 'another team', playerName: p?.name || p?.username || null, playerId: clash.user_id ?? null };
}

// SC-316: when a team is approved into a tournament, re-evaluate the Tournament
// Veteran badge for every roster member (their approved-entry count moved).
// Best-effort — a badge failure never blocks the entry/approval.
/** Exported for the unpaged-reads test. */
export async function awardTournamentBadges(teamId: string): Promise<void> {
  try {
    const { awardBadgesSafe } = await import('./badges.controller');
    const { data: members } = await pagedRead(() => supabase
      .from('team_members')
      .select('user_id')
      .eq('team_id', teamId));
    for (const m of members || []) void awardBadgesSafe(m.user_id);
  } catch {
    /* best-effort */
  }
}

type EntryTournament = {
  id: string;
  name?: string | null;
  status?: string | null;
  sport_id?: string | null;
  max_teams?: number | null;
  registration_deadline?: string | null;
  fixtures_generated?: boolean | null;
  created_by?: string | null;
  settings?: unknown; // BUILD 4.11 open entry, 4.14 category
  start_date?: string | null; // BUILD 4.14 ages on the start date
  is_parent?: boolean | null; // badminton gap 1
  parent_id?: string | null;
  entry_kind?: string | null; // badminton gap 2
};
type EntryRefusal = { status: number; body: { error: string; code: string; /** SEC-W-3b: CONFIRM_FIT */ confirm_user_ids?: string[] } };
const ENTRY_TOURNAMENT_COLS = 'id, name, status, sport_id, max_teams, registration_deadline, fixtures_generated, created_by, settings, start_date, is_parent, parent_id, entry_kind, format, match_rules'; // BG-F1: match_rules = the chess speed a band reads

/**
 * Phase 3 · B08-F2/F4/F8/F9: the rules EVERY way into a tournament passes — a
 * captain's entry, the join code, the organiser's direct add and the approval.
 * The join code inserted straight away and skipped all of them (a team joined
 * after the draw, into a full cup, with a player already on another entered
 * team); no path refused a cancelled or finished tournament or a team of
 * another sport; direct add and approve could push past max_teams.
 *
 *  - `capCounts`: the entries that fill the cap. A captain's request counts
 *    pending ones too (a request holds a place); the organiser's direct add and
 *    approval count approved only.
 *  - `deadline`: the registration deadline binds captains, not the organiser.
 */
/**
 * BUILD 4.14 · why a team's roster doesn't fit a category (naming a player), or null.
 * BG-F1: a rating band reads the tournament's ratings (chess: the rating at its speed — utils/tournamentRatings).
 * Integration (board × p5-sec3): one function — board's tournament argument `t` (ratings at its speed, strict paged
 * roster read) and p5-sec3's verdict `{ why, confirm, pair }` (SEC-W-3b confirmations, ages on the reference date).
 */
export async function categoryRefusalFor(
  category: NonNullable<ReturnType<typeof settingsOf>['category']>, teamId: string,
  /** SEC-W-3b: ages on its frozen reference date (else the start date); confirmations are per tournament */
  t: RatingTournament & { id: string; start_date?: string | null; settings?: unknown },
  /** CH-5 B: the entry's typed federation rating stands for every player's (undefined: the SportClan ratings, as before). */
  typedRating?: number | null,
  /** SEC-W-3: an organiser's check (direct add) locks the limits when it meets a private birth date. SEC-W-3b (audit
   *  B1): `actor` — who is acting, the only player whose private birth date is read; anyone else's confirms. */
  check?: { actor?: string; organiser?: boolean; /** re-audit round 9 N7: who sees the outcome (the requester) */ viewer?: string },
): Promise<{ why: string | null; confirm: Array<{ id: string; name: string }>; /** SEC-W-3c: the pair they confirm, else null */ pair: string[] | null }> {
  const roster = await mustRead(pagedRead(() => supabase.from('team_members').select('user_id').eq('team_id', teamId)), 'the team\u2019s players');
  const ids = Array.from(new Set(((roster ?? []) as Array<{ user_id: string | null }>).map((m) => m.user_id).filter((x): x is string => !!x)));
  if (ids.length === 0) return { why: null, confirm: [], pair: null };
  const users = await selectAllIn(ids, (c, f, to) => supabase.from('users').select('id, name, username, gender, dob, show_dob').in('id', c).order('id').range(f, to));
  const ratings = new Map<string, number>();
  let read = new Map<string, { rating: number; speed: Awaited<ReturnType<typeof tournamentSpeed>> }>();
  let speed: Awaited<ReturnType<typeof tournamentSpeed>> = null;
  if (typedRating !== undefined) { if (typedRating != null) for (const u of ids) ratings.set(u, typedRating); } // CH-5 B
  else if (t.sport_id && (category.maxRating != null || category.minRating != null)) {
    // BG-F1: the rating at the tournament's speed (chess), else the overall one — any overall rating, as bands always read
    [read, speed] = await Promise.all([playerRatingsFor(t, ids, { playedOnly: false }), tournamentSpeed(t)]);
    for (const [u, r] of read) ratings.set(u, r.rating);
  }
  const rows = (users ?? []) as Array<{ id: string; name?: string | null; username?: string | null; gender?: string | null; dob?: string | null; show_dob?: boolean | null }>;
  const actor = check?.actor;
  const ageRule = hasAgeRule(category);
  const pair = fitPair(category, rows.map((u) => u.id)); // SEC-W-3c (re-audit B1-a): a pair's confirmation is for that pair
  const dobOf = (id: string) => rows.find((u) => u.id === id)?.dob ?? null; // B1-a-2 (re-audit round 4 B2): this one read, not another
  // re-audit round 9 N7: private toward whoever sees this outcome — decided in the one private-attribute module
  const hidden = await dobPrivacyFor([check?.viewer, actor], rows.map((u) => u.id));
  const confirmed = ageRule ? await fitConfirmed(t.id, rows.filter((u) => u.id !== actor && hidden(u)).map((u) => u.id), pair, dobOf) : new Set<string>();
  const players = rows.map((u) => {
    const priv = hidden(u) && u.id !== actor; // SEC-W-3 / 3b: the actor hears about their own birth date
    return { name: u.name || u.username || 'A player', gender: u.gender ?? null, dob: u.dob ?? null, rating: ratings.get(u.id) ?? null, ratingAt: ratingAtWords(speed, read.get(u.id)),
      dobPrivate: priv, isSelf: u.id === actor, ageUnchecked: ageRule && priv && !confirmed.has(u.id) };
  });
  if (check?.organiser || players.some((p) => p.ageUnchecked)) await noteOrganiserCheck(t, category, players);
  const why = categoryProblem(category, players, ageReferenceDate(t));
  if (why) return { why, confirm: [], pair: null };
  const me = actor ? rows.find((u) => u.id === actor) : undefined;
  if (ageRule && me && hidden(me)) await recordFit(t, me.id, pair, dobOf); // the actor's own check passed
  return { why: null, confirm: rows.filter((_, i) => players[i]!.ageUnchecked).map((u, ) => ({ id: u.id, name: u.name || u.username || 'A player' })), pair };
}

/** SEC-W-3b (audit B1): replayed from an accepted invitation, the person who accepted is the one acting (server-only). */
const fitActorOf = (req: Request): string | undefined => (req as { internal?: { fitActor?: string } }).internal?.fitActor;

async function entryRefusal(
  t: EntryTournament,
  teamId: string,
  opts: { capCounts: Array<'pending' | 'approved'>; deadline: boolean; overlap: boolean; allowFull?: boolean; replacement?: boolean; /** SEC-W-3: the organiser adding */ organiser?: string;
    /** SEC-W-3b (audit B1): who is acting (the only roster player whose private birth date is read); undefined = nobody's */ actor: string | undefined;
    /** re-audit round 9 N7: who sees the outcome (the requester) */ viewer?: string },
): Promise<EntryRefusal | null> {
  // Badminton gap 1: a tournament made of events is entered through an event.
  if (t.is_parent) return { status: 409, body: ENTER_AN_EVENT };
  // Stage 9 · T8: a consolation draw fills itself from the main draw (a captain can't enter it; the organiser can add).
  if (opts.deadline && settingsOf(t as { settings?: unknown }).consolation) return { status: 409, body: CONSOLATION_ONLY };
  if (t.status === 'completed' || t.status === 'cancelled') {
    return {
      status: 409,
      body: {
        error: t.status === 'completed' ? 'This tournament is finished.' : 'This tournament was cancelled.',
        code: 'TOURNAMENT_FINISHED',
      },
    };
  }
  if (opts.deadline && t.registration_deadline && new Date(t.registration_deadline) < new Date()) {
    return { status: 400, body: { error: 'Registration closed', code: 'REGISTRATION_CLOSED' } };
  }
  // SC-99: no new entries once the bracket is generated (they would never play).
  // Stage 9 · T16: a ladder or box league takes newcomers (the bottom rung / box).
  if (!opts.replacement && t.fixtures_generated && (t as { format?: string | null }).format !== 'ladder' && (t as { format?: string | null }).format !== 'box' && !swissTakesLateEntries(t as never)) { // Stage 12 · CH2: a Swiss takes late entries
    return { status: 409, body: { error: 'Registration is closed — the bracket has already been generated.', code: 'REGISTRATION_CLOSED' } };
  }
  const { data: team } = await supabase.from('teams').select('id, sport_id, kind').eq('id', teamId).maybeSingle();
  if (!team) return { status: 404, body: { error: 'Team not found', code: 'TEAM_NOT_FOUND' } };
  // Badminton gap 2: a singles or doubles event is entered by players (their
  // entry teams, made by the server), never by a club team.
  const playerEvent = t.entry_kind === 'singles' || t.entry_kind === 'doubles';
  if (playerEvent !== ((team as { kind?: string }).kind === 'entry')) {
    return { status: 409, body: playerEvent ? ENTER_AS_PLAYERS : { error: 'This tournament is entered by teams.', code: 'ENTER_AS_TEAM' } };
  }
  if (t.sport_id && team.sport_id && team.sport_id !== t.sport_id) {
    const { data: sport } = await supabase.from('sports').select('name').eq('id', t.sport_id).maybeSingle();
    const s = typeof sport?.name === 'string' ? sport.name.toLowerCase() : null;
    return {
      status: 400,
      body: {
        error: s ? `This is a ${s} tournament — enter a ${s} team.` : 'This tournament is for another sport — enter a team of its sport.',
        code: 'WRONG_SPORT',
      },
    };
  }
  // Stage 9 · T13: a full event with a waitlist takes the entry onto it (the caller decides where it lands).
  if (t.max_teams && !opts.allowFull) {
    const count = await mustCount(supabase
      .from('tournament_entries')
      .select('id', { count: 'exact', head: true })
      .eq('tournament_id', t.id)
      .in('status', opts.capCounts), 'the entries');
    if ((count ?? 0) >= t.max_teams) {
      return { status: 400, body: { error: 'Tournament is full', code: 'TOURNAMENT_FULL' } };
    }
  }
  // BUILD 4.14: every player on the team fits the tournament's category (CH-5: a typed-rating band waits for the typed rating).
  const category = entryCategory(settingsOf(t as { settings?: unknown }).category, settingsOf(t as { settings?: unknown }));
  if (category) {
    const { why, confirm, pair } = await categoryRefusalFor(category, teamId, t as RatingTournament & { id: string; start_date?: string | null; settings?: unknown }, undefined,
      { actor: opts.actor, organiser: !!opts.organiser, viewer: opts.viewer });
    if (why) return { status: 400, body: { error: why, code: 'CATEGORY' } };
    // SEC-W-3b (audit B1): roster players whose private birth date isn't the actor's to read confirm they fit first —
    // the same answer whatever their birth dates are. They're asked now; the team is entered again once they have.
    if (confirm.length) {
      const notAsked = await askToConfirmFit(t as { id: string; name?: string | null; start_date?: string | null; settings?: unknown }, confirm.map((c) => c.id), opts.actor ?? (t as { created_by?: string | null }).created_by ?? confirm[0]!.id, undefined, pair);
      if (notAsked) return notAsked; // F-1e
      return { status: 409, body: { error: `${confirmFitWords(confirm.map((c) => c.name))} Enter the team again once they have.`, code: 'CONFIRM_FIT', confirm_user_ids: confirm.map((c) => c.id) } };
    }
  }
  // Badminton gap 3: the tournament's limit of events per player (its roster).
  if (t.parent_id) {
    const roster = await allRows(() => supabase.from('team_members').select('user_id').eq('team_id', teamId));
    const ids = [...new Set(((roster ?? []) as Array<{ user_id: string }>).map((r) => r.user_id))];
    const ppl = await selectAllIn(ids, (c, f, to) => supabase.from('users').select('id, name, username').in('id', c).order('id').range(f, to));
    const lim = await eventLimitRefusal(t as { id: string; parent_id: string | null; entry_kind?: string | null; settings?: unknown }, ids,
      new Map(((ppl ?? []) as Array<{ id: string }>).map((u) => [u.id, u])), null);
    if (lim) return { status: lim.status, body: { error: lim.body.error, code: lim.body.code } };
  }
  // SC-240: no player may appear on two teams in the same tournament.
  if (opts.overlap) {
    const overlap = await rosterOverlapConflict(t.id, teamId);
    if (overlap) {
      return {
        status: 409,
        body: {
          error: rosterOverlapWords(overlap.playerName, overlap.teamName), // E64-010
          code: 'ROSTER_OVERLAP',
          ...(overlap.playerId ? { user_id: overlap.playerId } : {}),
        },
      };
    }
  }
  return null;
}

// GET /tournaments/code/:code — the tournament a join code names, so the app
// can offer only teams that can enter it (its sport; its category) before the
// captain picks one. 6 Oct 2026: join by code listed every team the captain had.
export async function tournamentByCode(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const code = String(req.params.code ?? '').trim().toUpperCase();
    if (!code || code.length > 20) return res.status(400).json({ error: 'That isn’t a join code.', code: 'BAD_CODE' });
    const { data: t } = await supabase
      .from('tournaments')
      .select('id, name, sport_id, status, format, entry_fee, settings, start_date, is_parent, parent_id, entry_kind, event_label')
      .eq('entry_code', code)
      .maybeSingle();
    if (!t) return res.status(404).json({ error: 'No tournament has that code. Check it with the organiser.', code: 'TOURNAMENT_NOT_FOUND' });
    const category = settingsOf(t as { settings?: unknown }).category ?? null;
    // Badminton gaps 1–2: a code for a tournament made of events lists them, to pick one.
    const fam = t as { is_parent?: boolean; parent_id?: string | null; entry_kind?: string; event_label?: string | null };
    const extra = fam.is_parent
      ? { is_parent: true, events: await eventsOf(String(t.id)) }
      : { entry_kind: fam.entry_kind ?? 'team', parent_id: fam.parent_id ?? null, event_label: fam.event_label ?? null };
    return res.json({ tournament: { id: t.id, name: t.name, sport_id: t.sport_id, status: t.status, format: t.format, entry_fee: t.entry_fee, start_date: t.start_date, category, ...extra } });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

type EntryOptionsTournament = EntryTournament & { name: string; format: string; entry_fee: number | null; start_date: string | null; settings?: unknown };

/**
 * The teams the caller can try to enter this tournament with — their own teams
 * of its sport, captain or co-captain, not disbanded — each with its verdict,
 * plus how many they run in other sports. Not paged: "my teams" is (100 a page),
 * so a captain of 127 teams was offered only the first page's.
 */
async function myEntryOptions(tour: EntryOptionsTournament, userId: string) {
  type Team = { id: string; name: string; sport_id: string | null; deleted_at: string | null; kind?: string | null };
  const memberships = await selectAll<{ team_id: string; role: string; team: Team | Team[] | null }>((from, to) => supabase
    .from('team_members').select('team_id, role, team:teams!team_id(id, name, sport_id, deleted_at, kind)')
    .eq('user_id', userId).order('team_id', { ascending: true }).range(from, to));
  const live = memberships
    .map((m) => ({ role: m.role, team: Array.isArray(m.team) ? m.team[0] : m.team }))
    // Badminton gap 2: a singles / doubles entry's hidden team is no team to enter with.
    .filter((m): m is { role: string; team: Team } => !!m.team && !m.team.deleted_at && m.team.kind !== 'entry');
  const runs = live.filter((m) => m.role === 'captain' || m.role === 'vice_captain');
  const ofSportAll = runs.filter((m) => !tour.sport_id || m.team.sport_id === tour.sport_id);
  // Every team, not the first 100 (Oct 2026 sweep): checked 100 at a time so
  // each query's id list stays short.
  const ofSport = ofSportAll;
  const verdicts: EntryVerdict[] = [];
  for (let i = 0; i < ofSport.length; i += 100) {
    verdicts.push(...await entryVerdicts(tour, ofSport.slice(i, i + 100).map((m) => m.team.id), false, userId));
  }
  const verdictOf = new Map(verdicts.map((v) => [v.team_id, v]));
  return {
    tournament: {
      id: tour.id, name: tour.name, sport_id: tour.sport_id, status: tour.status, format: tour.format,
      entry_fee: tour.entry_fee, start_date: tour.start_date, category: settingsOf(tour as { settings?: unknown }).category ?? null,
      // Badminton gaps 1–2: who enters, and the event's place.
      entry_kind: tour.entry_kind ?? 'team', parent_id: tour.parent_id ?? null,
    },
    teams: ofSport.map((m) => {
      const v = verdictOf.get(m.team.id);
      return { id: m.team.id, name: m.team.name, sport_id: m.team.sport_id, my_role: m.role, ok: v?.ok ?? true, code: v?.code ?? null, reason: v?.reason ?? null };
    }),
    // teams the caller runs in other sports — "this tournament is for another sport"
    other_sport_teams: runs.length - ofSportAll.length,
    // every team they're on, any role — "captain a team" vs "join a team first"
    member_teams: live.length,
  };
}

// GET /tournaments/code/:code/teams — join by code in one request: the
// tournament the code names and the caller's teams for it, each with its
// verdict. 7 Oct 2026: the app made two round trips (the lookup and "my teams",
// then the check), ~3.7 s on live.
export async function joinOptions(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const code = String(req.params.code ?? '').trim().toUpperCase();
    if (!code || code.length > 20) return res.status(400).json({ error: 'That isn’t a join code.', code: 'BAD_CODE' });
    const { data: t } = await supabase.from('tournaments').select(`${ENTRY_TOURNAMENT_COLS}, format, entry_fee`).eq('entry_code', code).maybeSingle();
    if (!t) return res.status(404).json({ error: 'No tournament has that code. Check it with the organiser.', code: 'TOURNAMENT_NOT_FOUND' });
    const out = await myEntryOptions(t as EntryOptionsTournament, userId);
    // Badminton gap 1: a tournament made of events is entered through one of them.
    if ((t as { is_parent?: boolean }).is_parent) return res.json({ ...out, is_parent: true, events: await eventsOf(String(t.id)) });
    return res.json(out);
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// GET /tournaments/:id/my-teams — the same for "Apply to enter" on the
// tournament's page (it used "my teams" — paged — and then the check).
export async function myTeamsForEntry(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { id } = req.params;
    if (!isUuid(id)) return res.status(404).json({ error: 'Tournament not found' });
    const { data: t } = await supabase.from('tournaments').select(`${ENTRY_TOURNAMENT_COLS}, format, entry_fee`).eq('id', id).maybeSingle();
    if (!t) return res.status(404).json({ error: 'Tournament not found' });
    return res.json(await myEntryOptions(t as EntryOptionsTournament, userId));
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

/** One entry verdict per team: can it enter, and if not, the entry's own reason. */
export type EntryVerdict = { team_id: string; ok: boolean; code: string | null; reason: string | null };

/**
 * The verdicts for these teams entering this tournament — the checks the entry
 * itself makes, in its order (as the captain asking, or as the organiser
 * adding). Shared by POST /:id/entry-check and GET /code/:code/teams.
 */
async function entryVerdicts(tournament: EntryTournament, ids: string[], asOrganiser: boolean, userId: string, late = false): Promise<EntryVerdict[]> {
  // 7 Oct 2026: every query is made once for all the teams (about eight, most
  // in parallel), and each team is then judged in memory by the entry's own
  // rules in the entry's order. One team at a time took ~0.45 s per team on
  // live (4.7 s for nine), and join by code waited for it.
  const t = tournament as EntryTournament & { settings?: unknown; start_date?: string | null };
  const id = t.id;
  const capCounts: Array<'pending' | 'approved'> = asOrganiser ? ['approved'] : ['pending', 'approved'];
  const category = entryCategory(settingsOf(t as { settings?: unknown }).category, settingsOf(t as { settings?: unknown })); // CH-5: a typed-rating band waits for the typed rating
  // Oct 2026: any number of teams (no cap) — the id lists in chunks, every row.
  const [roles, entered, teamRows, { count: taken }, rosterRows, liveEntries] = await Promise.all([
    selectAllIn(ids, (c, f, to) => supabase.from('team_members').select('team_id, role').eq('user_id', userId).in('team_id', c).order('team_id').range(f, to)),
    selectAllIn(ids, (c, f, to) => supabase.from('tournament_entries').select('team_id, status').eq('tournament_id', id).in('team_id', c).order('team_id').range(f, to)),
    selectAllIn(ids, (c, f, to) => supabase.from('teams').select('id, sport_id, deleted_at').in('id', c).order('id').range(f, to)),
    t.max_teams
      ? supabase.from('tournament_entries').select('id', { count: 'exact', head: true }).eq('tournament_id', id).in('status', capCounts)
      : Promise.resolve({ count: 0 }),
    selectAllIn(ids, (c, f, to) => supabase.from('team_members').select('team_id, user_id').in('team_id', c).order('id').range(f, to)),
    allRows(() => supabase.from('tournament_entries').select('team_id').eq('tournament_id', id).in('status', ['pending', 'approved', 'waitlisted'])),
  ]);
  const runs = new Set(((roles ?? []) as Array<{ team_id: string; role: string }>).filter((r) => r.role === 'captain' || r.role === 'vice_captain').map((r) => r.team_id));
  const live = new Map(((entered ?? []) as Array<{ team_id: string; status: string }>).map((e) => [e.team_id, e.status]));
  const teamById = new Map(((teamRows ?? []) as Array<{ id: string; sport_id: string | null; deleted_at: string | null }>).map((r) => [r.id, r]));
  const rosterOf = new Map<string, string[]>();
  for (const r of (rosterRows ?? []) as Array<{ team_id: string; user_id: string | null }>) {
    if (!r.user_id) continue;
    const list = rosterOf.get(r.team_id) ?? [];
    if (!list.includes(r.user_id)) list.push(r.user_id);
    rosterOf.set(r.team_id, list);
  }
  const enteredTeamIds = [...new Set(((liveEntries ?? []) as Array<{ team_id: string | null }>).map((e) => e.team_id).filter((x): x is string => !!x))];
  const allPlayers = [...new Set([...rosterOf.values()].flat())];
  const ratingsNeeded = !!category && !!t.sport_id && (category.maxRating != null || category.minRating != null);
  // Oct 2026: any number of teams and players — id lists in chunks, every row.
  const membersOfEntered = async () => {
    const out: Array<{ team_id: string; user_id: string }> = [];
    for (let i = 0; i < enteredTeamIds.length; i += IN_CHUNK) {
      const teamChunk = enteredTeamIds.slice(i, i + IN_CHUNK);
      out.push(...await selectAllIn<{ team_id: string; user_id: string }>(allPlayers, (c, f, to) => supabase.from('team_members').select('team_id, user_id').in('team_id', teamChunk).in('user_id', c).order('id').range(f, to)));
    }
    return { data: out };
  };
  const [{ data: enteredMembers }, { data: users }, profs, { data: sport }] = await Promise.all([
    enteredTeamIds.length && allPlayers.length
      ? membersOfEntered()
      : Promise.resolve({ data: [] }),
    category && allPlayers.length
      ? selectAllIn(allPlayers, (c, f, to) => supabase.from('users').select('id, name, username, gender, dob, show_dob').in('id', c).order('id').range(f, to)).then((data) => ({ data }))
      : Promise.resolve({ data: [] }),
    // BG-F1: the tournament's ratings (chess: at its speed, else overall), every row
    ratingsNeeded && allPlayers.length
      ? Promise.all([playerRatingsFor(t as RatingTournament, allPlayers, { playedOnly: false }), tournamentSpeed(t as RatingTournament)]).then(([data, speed]) => ({ data, speed }))
      : Promise.resolve({ data: new Map(), speed: null }),
    t.sport_id && ids.some((tid) => { const r = teamById.get(tid); return !!r?.sport_id && r.sport_id !== t.sport_id; })
      ? supabase.from('sports').select('name').eq('id', t.sport_id).maybeSingle()
      : Promise.resolve({ data: null }),
  ]);
  const userById = new Map(((users ?? []) as Array<{ id: string; name?: string | null; username?: string | null; gender?: string | null; dob?: string | null; show_dob?: boolean | null }>).map((u) => [u.id, u]));
  const ratingOf = new Map<string, number>();
  for (const [u, r] of profs.data) ratingOf.set(u, r.rating);
  const teamsOfPlayer = new Map<string, string[]>();
  for (const m of (enteredMembers ?? []) as Array<{ team_id: string; user_id: string }>) {
    teamsOfPlayer.set(m.user_id, [...(teamsOfPlayer.get(m.user_id) ?? []), m.team_id]);
  }
  const sportName = typeof (sport as { name?: unknown } | null)?.name === 'string' ? (sport as { name: string }).name.toLowerCase() : null;
  const on = ageReferenceDate(t); // SEC-W-3b: the frozen reference date
  // SEC-W-3b (audit B1): a private birth date of anyone but the one checking isn't read — those players confirm
  // they fit when the team is entered (the verdict says so, the same whatever their birth dates are)
  const ageRule = hasAgeRule(category);
  // SEC-W-3c (re-audit B1-a): under a combined-age rule a two-player roster needs the confirmation of that pair
  const hidden = category ? await dobPrivacyFor([userId], allPlayers.filter((u) => userById.has(u))) : () => true; // re-audit round 9 N7: toward the one checking
  const fitRecs = ageRule ? await fitRecords(id, allPlayers.filter((u) => u !== userId && hidden(userById.get(u)))) : new Map() as Awaited<ReturnType<typeof fitRecords>>;
  const clashIdOf = new Map<string, string>();
  const clashUserOf = new Map<string, string>(); // E64-010: the player on two teams
  const no = (teamId: string, code: string, reason: string) => ({ team_id: teamId, ok: false, code, reason });
  const organiserChecked: Array<{ dobPrivate?: boolean; isSelf?: boolean; ageUnchecked?: boolean }> = []; // SEC-W-3
  const unconfirmedOf = new Map<string, string[]>(); // SEC-W-3b
  const verdicts = ids.map((teamId) => {
    if (t.is_parent) return no(teamId, ENTER_AN_EVENT.code, ENTER_AN_EVENT.error);
    if (t.entry_kind === 'singles' || t.entry_kind === 'doubles') return no(teamId, ENTER_AS_PLAYERS.code, ENTER_AS_PLAYERS.error);
    if (!asOrganiser && !runs.has(teamId)) return no(teamId, 'NOT_CAPTAIN', 'Only the team’s captain or a co-captain can enter it.');
    const team = teamById.get(teamId);
    if (team?.deleted_at) return no(teamId, 'TEAM_DISBANDED', 'This team was disbanded.');
    const st = live.get(teamId);
    // N-R3R3B-1 (launch test plan): a team on the waitlist is entered too — it was offered again, and
    // entering it then failed ('This team is already entered in this tournament.').
    if (st === 'pending' || st === 'approved' || st === 'waitlisted') {
      return no(teamId, 'ALREADY_ENTERED', st === 'approved' ? 'Already in this tournament.'
        : st === 'waitlisted' ? 'Already entered — on the waitlist.'
        : asOrganiser ? 'Already entered — approve it under Entries.' : 'Already entered — waiting for the organiser.');
    }
    // entryRefusal's checks, in its order.
    if (t.status === 'completed' || t.status === 'cancelled') {
      return no(teamId, 'TOURNAMENT_FINISHED', t.status === 'completed' ? 'This tournament is finished.' : 'This tournament was cancelled.');
    }
    if (!asOrganiser && t.registration_deadline && new Date(t.registration_deadline) < new Date()) return no(teamId, 'REGISTRATION_CLOSED', 'Registration closed');
    if (t.fixtures_generated && !late && !swissTakesLateEntries(t as never)) return no(teamId, 'REGISTRATION_CLOSED', 'Registration is closed — the bracket has already been generated.'); // Stage 12 · CH2 · F-R1-16: a late entry draws again
    if (!team) return no(teamId, 'TEAM_NOT_FOUND', 'Team not found');
    if (t.sport_id && team.sport_id && team.sport_id !== t.sport_id) {
      return no(teamId, 'WRONG_SPORT', sportName ? `This is a ${sportName} tournament — enter a ${sportName} team.` : 'This tournament is for another sport — enter a team of its sport.');
    }
    if (t.max_teams && (taken ?? 0) >= t.max_teams && !waitlistOn(t as { settings?: unknown })) return no(teamId, 'TOURNAMENT_FULL', 'Tournament is full');
    const roster = rosterOf.get(teamId) ?? [];
    if (category && roster.length) {
      const pairOf = fitPair(category, roster.filter((u) => userById.has(u)));
      const players = roster.filter((u) => userById.has(u)).map((u) => {
        const x = userById.get(u)!;
        const priv = hidden(x) && u !== userId;
        return { name: x.name || x.username || 'A player', gender: x.gender ?? null, dob: x.dob ?? null, rating: ratingOf.get(u) ?? null, ratingAt: ratingAtWords(profs.speed, profs.data.get(u)), dobPrivate: priv, isSelf: u === userId, ageUnchecked: ageRule && priv && !fitFor(fitRecs, id, u, pairOf, (o) => userById.get(o)?.dob ?? null) }; // SEC-W-3 / 3b / 3c
      });
      if (asOrganiser || players.some((p) => p.ageUnchecked)) organiserChecked.push(...players);
      const why = categoryProblem(category, players, on);
      if (why) return no(teamId, 'CATEGORY', why);
      unconfirmedOf.set(teamId, players.filter((p) => p.ageUnchecked).map((p) => p.name));
    }
    // E64-010: the player too, so the reason can name them.
    const clashU = roster.find((u) => (teamsOfPlayer.get(u) ?? []).some((other) => other !== teamId));
    const clash = clashU ? (teamsOfPlayer.get(clashU) ?? []).find((other) => other !== teamId) : undefined;
    if (clash) { clashIdOf.set(teamId, clash); if (clashU) clashUserOf.set(teamId, clashU); return no(teamId, 'ROSTER_OVERLAP', '…'); }
    const waiting = unconfirmedOf.get(teamId) ?? [];
    if (waiting.length) return { team_id: teamId, ok: true, code: 'CONFIRM_FIT', reason: `${waiting.length === 1 ? `${waiting[0]} confirms` : `${waiting.length} players confirm`} they fit this event when it’s entered.` }; // re-audit round 10 N10-5: no claim the date is private (a blocked viewer's "private" date is shown to others)
    return { team_id: teamId, ok: true, code: null as string | null, reason: null as string | null };
  });
  const clashIds = [...new Set(clashIdOf.values())];
  if (clashIds.length) {
    const clashUsers = [...new Set(clashUserOf.values())];
    const [{ data: names }, { data: people }] = await Promise.all([
      supabase.from('teams').select('id, name').in('id', clashIds),
      clashUsers.length ? supabase.from('users').select('id, name, username').in('id', clashUsers) : Promise.resolve({ data: [] }),
    ]);
    const nameOf = new Map(((names ?? []) as Array<{ id: string; name: string | null }>).map((r) => [r.id, r.name]));
    const personOf = new Map(((people ?? []) as Array<{ id: string; name?: string | null; username?: string | null }>).map((u) => [u.id, u.name || u.username || null]));
    for (const v of verdicts) {
      const c = clashIdOf.get(v.team_id);
      const u = clashUserOf.get(v.team_id);
      if (c) v.reason = rosterOverlapWords(u ? personOf.get(u) : null, nameOf.get(c)); // E64-010
    }
  }
  if (organiserChecked.length) await noteOrganiserCheck(t as { id: string; settings?: unknown }, category, organiserChecked); // SEC-W-3
  return verdicts;
}

// POST /tournaments/:id/entry-check { team_ids, as: 'captain' | 'organiser' }
// Each team: can it enter, and if not, why — the same checks the entry itself
// runs (sport, category, full, closed, already entered, a player on two teams),
// so a picker can say so beside the team instead of the entry being refused.
// A captain asks about teams they run; an organiser about any team.
export async function entryCheck(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { id } = req.params;
    const body = (req.body ?? {}) as { team_ids?: unknown; as?: unknown; late?: unknown };
    const ids = Array.isArray(body.team_ids) ? body.team_ids.filter((x): x is string => typeof x === 'string' && isUuid(x)) : [];
    if (ids.length === 0) return res.status(400).json({ error: 'Send at least one team id.', code: 'BAD_TEAM_IDS' });
    const asOrganiser = body.as === 'organiser';
    const { data: tournament } = await supabase.from('tournaments').select(ENTRY_TOURNAMENT_COLS).eq('id', id).maybeSingle();
    if (!tournament) return res.status(404).json({ error: 'Tournament not found' });
    if (asOrganiser && !(await isTournamentOrganiser(id, userId))) return res.status(403).json({ error: 'Only the organiser can check teams to add.' });
    // F-R1-16: an organiser's late entry (the draw is made again with it) — judged as if not drawn yet
    const teams = await entryVerdicts(tournament as EntryTournament, ids, asOrganiser, userId, asOrganiser && body.late === true);
    return res.json({ teams });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

/**
 * Phase 5 security SEC-W-8 (S-21, Dipak 12 Dec 2026): an organiser entering (or late-adding, or putting in as a
 * replacement) a team they don't run sends its captain an entry invitation instead; the add replays when a captain /
 * co-captain accepts (req.internal.acceptedInvite, which no request body can set). Null = go ahead (the organiser
 * runs the team, or this is the accepted replay). `options` is what the accept replays (late entry, replacement).
 */
export async function entryInviteInstead(req: Request, tournamentId: string, teamId: string, organiserId: string, options?: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> } | null> {
  if ((req as { internal?: { acceptedInvite?: boolean } }).internal?.acceptedInvite === true) return null;
  if (await isTeamManager(teamId, organiserId)) return null;
  const mg = await teamManagers(teamId);
  if (!mg.captain) return { status: 409, body: { error: 'This team has no captain to accept the entry.', code: 'NO_CAPTAIN' } };
  const [{ data: team }, tn, by] = await Promise.all([
    supabase.from('teams').select('name').eq('id', teamId).maybeSingle(), tournamentName(tournamentId), personName(organiserId),
  ]);
  const teamWords = (team as { name?: string | null } | null)?.name ?? 'your team';
  const inv = await createInvite({ kind: 'entry', tournamentId, userId: mg.captain, invitedBy: organiserId, teamId, options: options ?? null, notify: mg.all,
    title: 'Tournament entry invitation', body: `${by} invites ${teamWords} to ${tn}. Accept or decline under Invitations.` });
  return inv.status === 200 ? { status: 200, body: { ...inv.body, entry: null } } : inv;
}

export async function directAddTeam(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    // B02 (V022, D7): the chat follows the entries and organisers.
    syncAfterSuccess(res, () => syncTournamentChatMembers(String(req.params.id)));
    const { id } = req.params;
    const { team_id } = req.body || {};
    if (!team_id) return res.status(400).json({ error: 'team_id is required' });
    if (!isUuid(team_id)) return res.status(400).json({ error: 'team_id must be a valid team.' }); // B08-F11
    // #6: an organiser can't add a disbanded team either.
    if (await isTeamDisbanded(team_id)) return res.status(410).json(TEAM_DISBANDED);

    const { data: tournament } = await supabase
      .from('tournaments')
      .select(ENTRY_TOURNAMENT_COLS)
      .eq('id', id)
      .maybeSingle();
    if (!tournament) return res.status(404).json({ error: 'Tournament not found' });
    // Operational action → any organiser (creator or co-organiser).
    if (!(await isTournamentOrganiser(id, userId))) {
      return res.status(403).json({ error: 'Only the organiser can directly add teams' });
    }

    const refusal = await entryRefusal(tournament as EntryTournament, team_id, { capCounts: ['approved'], deadline: false, overlap: false, organiser: userId, actor: fitActorOf(req) ?? userId, viewer: userId });
    if (refusal) return res.status(refusal.status).json(refusal.body);

    // Check not already entered. 6 Oct 2026: a rejected or withdrawn entry is
    // reopened as approved (as a captain's new entry reopens it); it used to be
    // refused as "already registered", with no way for the organiser to add it.
    const { data: existing } = await supabase
      .from('tournament_entries')
      .select('id, status')
      .eq('tournament_id', id)
      .eq('team_id', team_id)
      .maybeSingle();
    if (existing && existing.status !== 'rejected' && existing.status !== 'withdrawn') {
      return res.status(400).json({ error: 'Team already registered', code: 'ALREADY_ENTERED' });
    }

    // SC-240: no player may appear on two teams in the same tournament.
    const overlap = await rosterOverlapConflict(id, team_id);
    if (overlap) {
      return res.status(409).json({
        error: rosterOverlapWords(overlap.playerName, overlap.teamName), // E64-010
        code: 'ROSTER_OVERLAP',
        ...(overlap.playerId ? { user_id: overlap.playerId } : {}),
      });
    }
    // Phase 5 security SEC-W-8 (S-21): a team the organiser doesn't run is entered only when its captain says yes —
    // an invitation (entry) to the captain and co-captains; the entry is made when one of them accepts.
    const askCaptain = await entryInviteInstead(req, String(id), String(team_id), userId);
    if (askCaptain) return res.status(askCaptain.status).json(askCaptain.body);

    const { data, error } = existing
      ? await supabase
        .from('tournament_entries')
        .update({ status: 'approved', entered_at: new Date().toISOString() })
        .eq('id', existing.id)
        .select('*')
        .single()
      : await supabase
        .from('tournament_entries')
        .insert({ tournament_id: id, team_id, status: 'approved' })
        .select('*')
        .single();
    if (isEntryCapError(error)) return res.status(400).json(ENTRY_CAP_BODY); // F120: filled meanwhile
    if (error) return res.status(500).json({ error: sanitizeError(error) });
    void awardTournamentBadges(team_id); // SC-316: Tournament Veteran
    await logChange({ tournament_id: String(id), kind: 'entry_added', actor_id: userId, after: { team_id } }); // F-R1-18 (P2C-8)
    return res.json({ entry: data });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

/**
 * P2C-21 (Dipak, 1 Dec 2026) · a replacement team takes over a withdrawn team's place in a league or a group:
 * it plays ONLY the remaining fixtures — the withdrawn team's unplayed ones (its withdrawal's walkovers, made
 * scheduled again with the replacement in its slot). The withdrawn team's played results follow the withdrawal
 * choice (keep / delete / half-way — the half-way count keeps the fixtures taken over, `settings.replacements`).
 * Player stats stay with the players who played. Organisers only; not once a groups → knockout's knockout is drawn.
 * POST /tournaments/:id/entries/:entryId/replace { team_id }
 */
/**
 * AD-18 changed (Dipak, 2 Dec 2026) · a late team after the draw, before any match, is FITTED IN without remaking the
 * draw where it can be: a league / round robin adds only its fixtures; a knockout gives it a bye's place (no bye → said
 * so); groups put it in a group with the fewest teams and add only its fixtures (before the knockout). Its fixtures are
 * timed into free slots around the existing ones (grounds, the teams' other matches and rest kept). "Make the draw
 * again with it" stays the organiser's explicit choice (lateEntry mode 'redraw'). Logged in the History (public); the
 * late team and its new opponents are told. The team is checked as Add team checks it (the draw aside).
 */
const LATE_FITTING = new Set<string>(); // one late team at a time per tournament (D1 review M3; the server runs one instance)

export async function fitLateTeam(id: string, teamId: string, userId: string): Promise<{ status: number; body: Record<string, unknown> }> {
  if (LATE_FITTING.has(id)) return { status: 409, body: { error: 'Another late entry is being added — try again in a moment.', code: 'LATE_BUSY' } }; // review SF-4: any entry
  LATE_FITTING.add(id);
  try { return await fitLateTeamInner(id, teamId, userId); } finally { LATE_FITTING.delete(id); }
}

async function fitLateTeamInner(id: string, teamId: string, userId: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const { data: t } = await supabase.from('tournaments').select('*').eq('id', id).maybeSingle();
  if (!t) return { status: 404, body: { error: 'Tournament not found' } };
  const format = String((t as { format?: string | null }).format ?? '');
  const who = t.entry_kind === 'doubles' ? 'pair' : t.entry_kind === 'singles' ? 'player' : 'team'; // BD-2: the words follow who enters
  const settings = settingsOf(t as { settings?: unknown });
  if (!['league', 'round_robin', 'knockout', 'groups_knockout'].includes(format) || settings.doubleElim) {
    // a double-elimination back draw, Swiss / box / ladder: only a new draw can take it (D1 review M4). BD-2 (AD-27): a
    // singles / doubles event's late player or pair is fitted in as a team is (its line-ups filled once it is in)
    return { status: 409, body: { error: `This draw can’t take a late ${who} in its place — make the draw again with ${who === 'team' ? 'it' : 'them'}.`, code: 'FIT_FORMAT' } };
  }
  const refusal = await entryRefusal(t as EntryTournament, teamId, { capCounts: ['approved'], deadline: false, overlap: false, replacement: true, actor: userId, viewer: userId });
  if (refusal) return { status: refusal.status, body: refusal.body as Record<string, unknown> };
  const { data: existing } = await supabase.from('tournament_entries').select('id, status').eq('tournament_id', id).eq('team_id', teamId).maybeSingle();
  if (existing && existing.status !== 'rejected' && existing.status !== 'withdrawn') return { status: 400, body: { error: `${who === 'team' ? 'Team' : who === 'pair' ? 'Pair' : 'Player'} already registered`, code: 'ALREADY_ENTERED' } };
  const overlap = await rosterOverlapConflict(id, teamId);
  if (overlap) return { status: 409, body: { error: rosterOverlapWords(overlap.playerName, overlap.teamName), code: 'ROSTER_OVERLAP' } };
  const ms = (await allRows(() => supabase.from('matches')
    .select('id, round, match_no, group_label, team_a_id, team_b_id, team_a_name, team_b_name, status, winner_team_id, result_type, scheduled_at, ground_label, next_match_id, next_slot, voided_at, score_summary, bracket')
    .eq('tournament_id', id))) as Array<Record<string, any>>;
  if (drawStarted(ms as never)) return { status: 409, body: { error: `A match has started, so the draw is fixed. A ${who} can only take a withdrawn ${who}’s place now.`, code: 'DRAW_STARTED' } };
  const { data: team } = await supabase.from('teams').select('id, name').eq('id', teamId).maybeSingle();
  const name = (team as { name?: string } | null)?.name ?? `The late ${who}`;
  const ents = await mustRead(pagedRead(() => supabase.from('tournament_entries').select('team_id, group_label, seed').eq('tournament_id', id).eq('status', 'approved')), 'the entries');
  const entries = ((ents ?? []) as Array<{ team_id: string | null; group_label: string | null; seed: number | null }>).filter((e) => e.team_id && e.team_id !== teamId);
  const nameOf = new Map<string, string>();
  for (const m of ms) { if (m.team_a_id) nameOf.set(m.team_a_id, m.team_a_name); if (m.team_b_id) nameOf.set(m.team_b_id, m.team_b_name); }
  if (entries.some((e) => !nameOf.has(e.team_id!))) {
    const ids = entries.map((e) => e.team_id!).filter((x) => !nameOf.has(x));
    const rows = await selectAllIn<{ id: string; name: string }>(ids, (c, f, to) => supabase.from('teams').select('id, name').in('id', c).order('id').range(f, to));
    for (const r of rows) nameOf.set(r.id, r.name);
  }
  // the schedule: free slots around the fixtures already timed — grounds taken, each team's matches and rest kept, never
  // in the past, and (an event) the courts and players its sibling events hold
  const slug = await sportSlugOf((t as { sport_id: string }).sport_id);
  const startYmd = ((t as { start_date?: string | null }).start_date ?? ymd()) as string;
  const cfg = buildTournamentScheduleConfig(t as never, startYmd, await loadDayWindows(id), slug);
  const shared = await sharedScheduleFor(t as { id: string; parent_id?: string | null }, [teamId, ...entries.map((e) => e.team_id!)], startYmd, cfg.durationMin);
  const busyGrounds: Array<{ ground: string; start: number; end: number }> = [...(shared?.busyGrounds ?? [])];
  const playerBusy = new Map<string, Array<[number, number]>>(shared?.playerBusy ?? []);
  const playersOf = new Map<string, string[]>();
  for (const x of [teamId, ...entries.map((e) => e.team_id!)]) playersOf.set(x, [`team:${x}`, ...(shared?.playersOf.get(x) ?? [])]);
  const nowMin = absMinutesOf(new Date(Date.now() + 15 * 60_000).toISOString(), startYmd); // not before a quarter of an hour from now
  Object.assign(cfg, { busyGrounds, playersOf, playerBusy }); // filled below (busyOf) before any schedule is built
  if (nowMin > 0) playerBusy.set(`team:${teamId}`, [[-1e9, nowMin]]);
  const busyOf = (rows: Array<Record<string, any>>) => {
    for (const m of rows) {
      if (!m.scheduled_at || m.voided_at) continue;
      const start = absMinutesOf(m.scheduled_at, startYmd); const end = start + cfg.durationMin;
      if (m.ground_label) busyGrounds.push({ ground: m.ground_label, start, end });
      for (const x of [m.team_a_id, m.team_b_id]) if (x) playerBusy.set(`team:${x}`, [...(playerBusy.get(`team:${x}`) ?? []), [start, end]]);
    }
  };
  const rulesStage = (stage: Stage): Record<string, unknown> => {
    const rules = fixtureRulesFor(slug, (t as { match_rules?: unknown }).match_rules ?? null, stage, (t as { entry_kind?: string }).entry_kind);
    const legacy = legacyFromRules(slug, rules);
    return { format: legacy.format, ...(slug === 'cricket' ? { overs: legacy.overs } : {}), rules };
  };
  const maxRound = Math.max(0, ...ms.map((m) => Number(m.round ?? 0)));
  const maxNo = Math.max(0, ...ms.map((m) => Number(m.match_no ?? 0)));
  // no day hours (an unbounded schedule): the new fixtures go after the ones already there (D1 review: the horizon)
  if (!cfg.bounded) {
    const lastAt = ms.map((m) => m.scheduled_at).filter(Boolean).sort().pop();
    if (lastAt) cfg.startDateYmd = new Date(Date.parse(lastAt) + 330 * 60_000).toISOString().slice(0, 10);
  }
  const fallbackIso = new Date(`${cfg.startDateYmd}T00:00:00.000Z`).toISOString();
  const base = { sport_id: (t as { sport_id: string }).sport_id, tournament_id: id, venue: (t as { venue?: string | null }).venue ?? null, city_id: t.city_id ?? null, status: 'scheduled', score_summary: {}, created_by: userId, is_ranked: true };
  // home / away (or White) alternated, so the late team isn't always the same side (D1 review should-fix 8)
  const pair = (opp: string, i: number) => (i % 2 === 0 ? [teamId, opp] : [opp, teamId]);
  const named = (x: string) => (x === teamId ? name : nameOf.get(x) ?? null);
  let rows: Array<Record<string, any>> = []; let how: 'league' | 'group' | 'bye' = 'league'; let group: string | null = null; let opponents: string[] = [];
  if (format === 'league' || format === 'round_robin') {
    opponents = entries.map((e) => e.team_id!);
    const legs = format === 'league' ? 2 : 1;
    let k = 0;
    for (let leg = 0; leg < legs; leg++) for (const opp of opponents) {
      const [a, b] = leg === 0 ? pair(opp, k) : pair(opp, k + 1);
      rows.push({ ...base, team_a_id: a, team_b_id: b, team_a_name: named(a!), team_b_name: named(b!), round: maxRound + 1 + k, match_no: maxNo + 1 + k, ...rulesStage('group') });
      k++;
    }
  } else if (format === 'groups_knockout') {
    how = 'group';
    const size = new Map<string, number>();
    for (const e of entries) if (e.group_label) size.set(e.group_label, (size.get(e.group_label) ?? 0) + 1);
    group = [...size.entries()].sort((x, y) => x[1] - y[1] || x[0].localeCompare(y[0]))[0]?.[0] ?? null;
    if (!group) return { status: 409, body: { error: `There are no groups to put a late ${who} in — make the draw again with ${who === 'team' ? 'it' : 'them'}.`, code: 'NO_GROUPS' } };
    opponents = entries.filter((e) => e.group_label === group).map((e) => e.team_id!);
    const groupRound = Math.min(...ms.filter((m) => m.group_label).map((m) => Number(m.round ?? 0)));
    rows = opponents.map((opp, i) => { const [a, b] = pair(opp, i); return { ...base, team_a_id: a, team_b_id: b, team_a_name: named(a!), team_b_name: named(b!), round: Number.isFinite(groupRound) ? groupRound : 0, group_label: group, match_no: maxNo + 1 + i, ...rulesStage('group') }; });
  }
  let bye: Record<string, any> | null = null; let byeSlot: { scheduled_at: string; ground_label: string | null } | null = null;
  if (format === 'knockout') {
    how = 'bye';
    // the bye the weakest seed holding one has: the late team plays the lowest bye seed (D1 review should-fix 1)
    const seedOf = new Map(entries.map((e) => [e.team_id!, Number(e.seed ?? 0)]));
    const firstRound = Math.min(...ms.filter((m) => !m.voided_at && m.bracket !== 'back').map((m) => Number(m.round ?? 1)));
    bye = ms.filter((m) => !m.voided_at && Number(m.round ?? 1) === firstRound && !!m.team_a_id !== !!m.team_b_id)
      .sort((x, y) => (seedOf.get(y.team_a_id ?? y.team_b_id) ?? 0) - (seedOf.get(x.team_a_id ?? x.team_b_id) ?? 0) || Number(y.match_no ?? 0) - Number(x.match_no ?? 0))[0] ?? null;
    if (!bye) return { status: 409, body: { error: `There’s no bye left in the draw for a late ${who} — make the draw again with ${who === 'team' ? 'it' : 'them'}.`, code: 'NO_BYE' } };
    opponents = [(bye.team_a_id ?? bye.team_b_id) as string];
    // its match always gets a free slot (the bye row itself out of the busy list), ending — with the rest — before
    // the next-round match it feeds (D1 review M1)
    busyOf(ms.filter((m) => m.id !== bye!.id));
    const one = [{ round: 1, match_no: 1, team_a_id: teamId, team_b_id: opponents[0] }];
    const sched = applyScheduleToRows(one, cfg, fallbackIso);
    const at = (one[0] as Record<string, any>).scheduled_at as string | undefined;
    const nxt = bye.next_match_id ? ms.find((m) => m.id === bye!.next_match_id) : null;
    const rest = Number(cfg.restMin ?? 0);
    if (!sched.ok || !at || (nxt?.scheduled_at && Date.parse(at) + (cfg.durationMin + rest) * 60_000 > Date.parse(nxt.scheduled_at))) {
      return { status: 409, body: { error: `There’s no free time for ${who === 'team' ? 'its' : 'their'} match before the next round — make the draw again with ${who === 'team' ? 'it' : 'them'}.`, code: 'LATE_NO_ROOM' } };
    }
    byeSlot = { scheduled_at: at, ground_label: (one[0] as Record<string, any>).ground_label ?? null };
  } else {
    busyOf(ms);
  }
  if (rows.length) {
    const sched = applyScheduleToRows(rows, cfg, fallbackIso);
    if (!sched.ok) return { status: 409, body: { error: cfg.bounded ? `There’s no free time left in the tournament’s days for ${who === 'team' ? 'its matches' : 'their matches'} — add days, or make the draw again with ${who === 'team' ? 'it' : 'them'}.` : `${who === 'team' ? 'Its matches' : 'Their matches'} couldn’t be timed — make the draw again with ${who === 'team' ? 'it' : 'them'}.`, code: 'LATE_NO_ROOM' } };
    if (how === 'group') {
      const koFirst = ms.filter((m) => !m.group_label && m.scheduled_at && !m.voided_at).map((m) => Date.parse(m.scheduled_at)).sort((a, b) => a - b)[0];
      const rest = Number(cfg.restMin ?? 0);
      if (koFirst != null && rows.some((r) => Date.parse(r.scheduled_at) + (cfg.durationMin + rest) * 60_000 > koFirst)) {
        return { status: 409, body: { error: `There’s no free time before the knockout for ${who === 'team' ? 'its' : 'their'} group matches — make the draw again with ${who === 'team' ? 'it' : 'them'}.`, code: 'NO_ROOM_BEFORE_KO' } };
      }
    } else {
      // matchdays by time: each new match joins the existing round it is played in (or after the last) — should-fix 7
      const starts = new Map<number, number>();
      for (const m of ms) if (m.scheduled_at && !m.voided_at) { const r = Number(m.round ?? 0); const at = Date.parse(m.scheduled_at); if (!starts.has(r) || at < starts.get(r)!) starts.set(r, at); }
      const ordered = [...starts.entries()].sort((a, b) => a[1] - b[1]);
      for (const r of rows) { const at = Date.parse(r.scheduled_at); const hit = ordered.filter(([, s]) => s <= at).pop(); if (hit) r.round = hit[0]; }
    }
  }
  // the entry first (as Add team), then the draw's changes; a failed change takes the entry back (D1 review M2)
  const entryRow = { status: 'approved', entered_at: new Date().toISOString(), ...(group ? { group_label: group } : {}) };
  const { data: entry, error: eErr } = existing
    ? await supabase.from('tournament_entries').update(entryRow).eq('id', existing.id).select('*').single()
    : await supabase.from('tournament_entries').insert({ tournament_id: id, team_id: teamId, ...entryRow }).select('*').single();
  if (isEntryCapError(eErr)) return { status: 400, body: ENTRY_CAP_BODY as Record<string, unknown> };
  if (eErr || !entry) return { status: 500, body: { error: sanitizeError(eErr as never) } };
  // closing check B1 (the class): the take-back checked — false when the entry couldn't be put back (the answer says so)
  const undoEntry = async (): Promise<boolean> => { const { error } = await supabase.from('tournament_entries').update({ status: existing ? existing.status : 'rejected' }) /* review: never in, so not a withdrawal */.eq('id', (entry as { id: string }).id); return !error; };
  if (bye) {
    const side = bye.team_a_id ? 'b' : 'a';
    // the bye taken only if still a bye (a second late team at once finds it gone)
    const { data: took } = await supabase.from('matches').update({ [`team_${side}_id`]: teamId, [`team_${side}_name`]: name, status: 'scheduled', winner_team_id: null, result_type: null, score_summary: {}, ...byeSlot })
      .eq('id', bye.id).is(`team_${side}_id`, null).select('id');
    if (!took?.length) {
      if (!(await undoEntry())) return { status: 503, body: { error: `The draw changed meanwhile, and the late ${who} couldn’t be taken back out just now. Remove the entry, or try again in a minute.`, code: 'LATE_NOT_SAVED', partial: true } }; // closing check B1 (class)
      return { status: 409, body: { error: 'The draw changed meanwhile — try again.', code: 'LATE_BUSY' } };
    }
    // the bye's team had gone through: back out of the next round (no match has started), its line-up there too
    if (bye.next_match_id && bye.winner_team_id) {
      const col = bye.next_slot === 'A' ? 'team_a' : 'team_b';
      // Closing check B1 (the class: a follow-on write after a claim): the bye taken (the claim above) stands only with its
      // team out of the next round — else that team would sit in round 1 AND round 2. Not saved: the bye and the entry
      // go back as they were, and the organiser is told to try again.
      const { error: outErr } = await supabase.from('matches').update({ [`${col}_id`]: null, [`${col}_name`]: 'TBD' }).eq('id', bye.next_match_id).eq(`${col}_id`, bye.winner_team_id).eq('status', 'scheduled');
      const { error: lineupErr } = outErr ? { error: null } : await deleteMatching('match_participants', (q) => q.eq('match_id', bye!.next_match_id).eq('team_side', bye!.next_slot === 'A' ? 'A' : 'B'), userId, 'a late team took a bye: the next round waits for its winner');
      if (outErr || lineupErr) {
        const b0 = bye;
        const { error: backErr } = await supabase.from('matches').update({ [`team_${side}_id`]: null, [`team_${side}_name`]: 'BYE', status: b0.status, winner_team_id: b0.winner_team_id ?? null, result_type: b0.result_type ?? null, score_summary: b0.score_summary ?? {}, scheduled_at: b0.scheduled_at ?? null, ground_label: b0.ground_label ?? null })
          .eq('id', b0.id).eq(`team_${side}_id`, teamId);
        const { error: reErr } = outErr ? { error: null } : await supabase.from('matches').update({ [`${col}_id`]: b0.winner_team_id, [`${col}_name`]: nameOf.get(b0.winner_team_id) ?? 'Winner' }).eq('id', b0.next_match_id).is(`${col}_id`, null).eq('status', 'scheduled');
        const entryBack = await undoEntry();
        return backErr || reErr || !entryBack
          ? { status: 503, body: { error: `The late ${who} wasn’t fitted in, and the draw couldn’t all be put back just now. Make the draw again, or try again in a minute.`, code: 'LATE_NOT_SAVED', partial: true } }
          : { status: 503, body: { error: `The late ${who} wasn’t fitted in, so nothing changed. Try again.`, code: 'LATE_NOT_SAVED' } };
      }
      const nm = ms.find((m) => m.id === bye!.next_match_id);
      const other = nm ? (bye.next_slot === 'A' ? nm.team_b_id : nm.team_a_id) : null;
      if (other) opponents.push(other); // that match's other side is told its opponent is now to be decided
    }
  }
  if (rows.length) {
    const { error } = await supabase.from('matches').insert(rows.map((r) => ({ ...r, city_id: t.city_id ?? null }))).select('id'); // E64-002: the tournament's city
    if (error) {
      // closing check B1 (the class): the entry's take-back checked — never "nothing changed" with the entry left in
      if (!(await undoEntry())) return { status: 503, body: { error: `The new fixtures couldn’t be saved, and the late ${who} couldn’t be taken back out just now. Remove the entry, or try again in a minute.`, code: 'LATE_NOT_SAVED', partial: true } };
      return { status: 500, body: { error: 'The new fixtures couldn’t be saved.' } };
    }
  }
  if (t.entry_kind === 'singles' || t.entry_kind === 'doubles') await fillEntryLineups(id); // BD-2: a player event's line-ups are its entries' players
  inBackground(awardTournamentBadges(teamId), 'awardTournamentBadges'); // SC-316
  inBackground(syncTournamentChatMembers(id), 'syncTournamentChatMembers'); // the late team in the tournament's chat (should-fix 3)
  if ((t as { parent_id?: string | null }).parent_id) await refreshParentOf(id);
  const fixtures = how === 'bye' ? 1 : rows.length;
  await logChange({ tournament_id: id, kind: 'late_team_fitted', actor_id: userId, match_id: bye?.id ?? null, after: { team_id: teamId, how, fixtures, group } });
  try {
    // review: the late entry's own players hear it in their words ("You’re in"); the opponents, that it joins
    const own = await selectAllIn<{ user_id: string }>([teamId], (c, f, to) => supabase.from('team_members').select('user_id').in('team_id', c).order('id').range(f, to));
    const ownIds = [...new Set(own.map((m) => m.user_id))].filter((u) => u !== userId);
    if (ownIds.length) {
      await notifyUsers(ownIds, {
        type: 'tournament_updated', title: 'You’re in',
        body: how === 'bye' ? `${(t as { name?: string }).name ?? 'The tournament'}: you take a bye’s place — a first-round match.` : `${(t as { name?: string }).name ?? 'The tournament'}: you’re fitted in${group ? ` to group ${group}` : ''} — ${fixtures} match${fixtures === 1 ? '' : 'es'} to play.`,
        data: { tournamentId: id },
      }, { actorId: userId });
    }
    const mem = await selectAllIn<{ user_id: string }>(opponents, (c, f, to) => supabase.from('team_members').select('user_id').in('team_id', c).order('id').range(f, to));
    const ids = [...new Set(mem.map((m) => m.user_id))].filter((u) => u !== userId && !ownIds.includes(u));
    if (ids.length) {
      await notifyUsers(ids, {
        type: 'tournament_updated', title: t.entry_kind === 'doubles' ? 'A late pair joins' : t.entry_kind === 'singles' ? 'A late player joins' : 'A late team joins', // BD-2
        body: how === 'bye' ? `${(t as { name?: string }).name ?? 'Your tournament'}: ${name} takes a bye’s place — a new first-round match.` : `${(t as { name?: string }).name ?? 'Your tournament'}: ${name} joins${group ? ` group ${group}` : ''} — ${plural(fixtures, 'new match', 'new matches')}.`,
        data: { tournamentId: id },
      }, { actorId: userId });
    }
  } catch { /* best effort */ }
  // drawn: an older app that sent no mode reads this as done (D1 review should-fix 9)
  return { status: 200, body: { entry, fitted: { how, fixtures, group }, drawn: true } };
}

export const REPLACE_FORMATS = ['league', 'round_robin', 'groups_knockout'];

/** The withdrawn team's fixtures a replacement takes over: table fixtures it never played on the field. */
export function takeoverFixtures<M extends { team_a_id?: string | null; team_b_id?: string | null; status?: string | null; score_summary?: unknown; round?: number | null; group_label?: string | null; voided_at?: string | null }>(
  matches: M[], outId: string, format: string,
): M[] {
  return matches.filter((m) => {
    if (m.voided_at) return false;
    if (m.team_a_id !== outId && m.team_b_id !== outId) return false;
    if (format === 'groups_knockout' && !(m.group_label && Number(m.round ?? 0) === 0)) return false;
    const ss = (m.score_summary ?? {}) as { walkover?: unknown; withdrawal?: unknown; withdrawnBoth?: unknown };
    if (m.status === 'scheduled') return true;
    return m.status === 'abandoned' && ((!!ss.walkover && !!ss.withdrawal) || !!ss.withdrawnBoth);
  });
}

export async function replaceWithdrawnTeam(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { id, entryId } = req.params;
    let team_id: string | undefined = (req.body || {}).team_id;
    const { data: tournament } = await supabase.from('tournaments').select(ENTRY_TOURNAMENT_COLS).eq('id', id).maybeSingle();
    if (!tournament) return res.status(404).json({ error: 'Tournament not found' });
    if (!(await isTournamentOrganiser(String(id), userId))) return res.status(403).json({ error: `Only an organiser can replace a ${(tournament as { entry_kind?: string | null }).entry_kind === 'doubles' ? 'pair' : (tournament as { entry_kind?: string | null }).entry_kind === 'singles' ? 'player' : 'team'}.` });
    // BD-4 (badminton, AD-29): a singles / doubles event's place goes to an entry waiting for this event ({ entry_id }), or
    // to players picked ({ user_ids }: the same players as a waiting entry → that entry; else a new hidden entry team is
    // made once every check has passed). The rest is P2C-21 as for a team.
    const kind = (tournament as { entry_kind?: string | null }).entry_kind;
    const playerEvent = kind === 'singles' || kind === 'doubles';
    const who = kind === 'doubles' ? 'pair' : kind === 'singles' ? 'player' : 'team'; // review SF-4: the words follow who enters
    let newPlayers: string[] | null = null;
    if (playerEvent && !team_id) {
      const fromEntry = (req.body || {}).entry_id;
      const ids = Array.isArray((req.body || {}).user_ids) ? ((req.body.user_ids as unknown[]).filter((x): x is string => typeof x === 'string' && isUuid(x))) : [];
      let waiting: { team_id: string; status: string } | null = null;
      if (typeof fromEntry === 'string' && isUuid(fromEntry)) {
        const { data: w } = await supabase.from('tournament_entries').select('team_id, status').eq('id', fromEntry).eq('tournament_id', id).maybeSingle();
        waiting = (w as { team_id: string; status: string } | null) ?? null;
        if (!waiting || (waiting.status !== 'waitlisted' && waiting.status !== 'pending')) return res.status(400).json({ error: 'Pick an entry that is waiting for this event.', code: 'NOT_WAITING' });
      } else if (ids.length) {
        // the number of players (one / two different) is the entry rules' own check (playersRefusal, below)
        const inEvent = await enteredPlayers(String(id));
        const e0 = inEvent.get(ids[0]!);
        if (e0 && (e0.status === 'waitlisted' || e0.status === 'pending') && ids.every((x) => inEvent.get(x)?.entry_id === e0.entry_id)) {
          const count = await mustCount(supabase.from('team_members').select('user_id', { count: 'exact', head: true }).eq('team_id', e0.team_id), 'the pair');
          if ((count ?? 0) === ids.length) waiting = { team_id: e0.team_id, status: e0.status };
        }
        if (!waiting) newPlayers = ids;
      } else {
        return res.status(400).json({ error: kind === 'doubles' ? 'Pick the pair that takes the place.' : 'Pick the player who takes the place.', code: 'PLAYERS_REQUIRED' });
      }
      if (waiting) team_id = waiting.team_id;
    }
    if (!newPlayers && (!team_id || !isUuid(team_id))) return res.status(400).json({ error: 'Pick the team that takes the place.', code: 'TEAM_REQUIRED' });
    const format = String((tournament as { format?: string | null }).format ?? '');
    if (!REPLACE_FORMATS.includes(format)) {
      return res.status(409).json({ error: `A replacement ${who} takes a place in a league or a group.`, code: 'REPLACE_FORMAT' });
    }
    const { data: out } = await supabase.from('tournament_entries').select('id, team_id, status, group_label, seed, team:teams!team_id(name)')
      .eq('id', entryId).eq('tournament_id', id).maybeSingle();
    if (!out) return res.status(404).json({ error: 'Entry not found' });
    if (out.status !== 'withdrawn') return res.status(409).json({ error: `Only a withdrawn ${who} can be replaced.`, code: 'NOT_WITHDRAWN' });
    if (!newPlayers && out.team_id === team_id) return res.status(400).json({ error: 'Pick another team.', code: 'SAME_TEAM' });
    if (!newPlayers && await isTeamDisbanded(team_id!)) return res.status(410).json(TEAM_DISBANDED);
    if (!newPlayers) { // SEC-W-8: a replacement team the organiser doesn't run — its captain accepts first
      const askCaptain = await entryInviteInstead(req, String(id), String(team_id), userId, { replace: String(entryId) });
      if (askCaptain) return res.status(askCaptain.status).json(askCaptain.body);
    }
    if (format === 'groups_knockout') {
      const ko1 = await mustRead(pagedRead(() => supabase.from('matches').select('id, team_a_id, team_b_id').eq('tournament_id', id).is('group_label', null).is('bracket', null).eq('round', 1)), 'the knockout'); // round 2: never "not drawn" on a failed read
      if ((ko1 ?? []).some((k) => k.team_a_id || k.team_b_id)) {
        return res.status(409).json({ error: 'The knockout is drawn, so the groups are over.', code: 'KO_DRAWN' });
      }
    }
    const ms = await allRows(() => supabase.from('matches')
      .select('id, team_a_id, team_b_id, team_a_name, team_b_name, status, score_summary, round, group_label, voided_at, winner_team_id, result_type')
      .eq('tournament_id', id).or(`team_a_id.eq.${out.team_id},team_b_id.eq.${out.team_id}`));
    const take = takeoverFixtures((ms ?? []) as any[], out.team_id as string, format);
    if (take.length === 0) return res.status(409).json({ error: `That ${who} has no matches left to take over.`, code: 'NOTHING_LEFT' });

    let madeTeam: string | null = null; // BD-4: a hidden entry team made for picked players (taken back if a later check refuses)
    const takeBack = async () => { if (madeTeam) await supabase.from('teams').update({ deleted_at: new Date().toISOString() }).eq('id', madeTeam); };
    if (newPlayers) {
      const { data: outMembers } = await supabase.from('team_members').select('user_id').eq('team_id', out.team_id as string);
      const outIds = new Set(((outMembers ?? []) as Array<{ user_id: string }>).map((m) => m.user_id));
      if (newPlayers.every((x) => outIds.has(x))) return res.status(400).json({ error: `Pick someone other than ${(Array.isArray(out.team) ? out.team[0]?.name : (out.team as { name?: string } | null)?.name) ?? 'the withdrawn entry'}.`, code: 'SAME_TEAM' });
      for (const pid of newPlayers) {
        if (pid !== userId && (await isBlockedBetween(userId, pid))) return res.status(403).json({ error: 'You can’t add this player.', code: 'BLOCKED' });
      }
      const pt = await loadPairTournament(String(id));
      const bad = pt ? await playersRefusal(pt, newPlayers, { asOrganiser: true, organiser: userId, actor: userId, replacement: true, viewer: userId }) : { status: 404, body: { error: 'Tournament not found', code: 'NOT_FOUND' } };
      if (pt && bad && isConfirmFit(bad)) { // SEC-W-3b (audit B1): they confirm they fit first
        const notAsked = await askToConfirmFit(pt, bad.body.confirm_user_ids ?? [], userId, undefined, bad.body.confirm_pair ?? null); // SEC-W-3c: this pair
        if (notAsked) return res.status(notAsked.status).json(notAsked.body); // F-1e
        return res.status(409).json({ ...bad.body, error: `${bad.body.error} Make the replacement again once they have.` });
      }
      if (bad) return res.status(bad.status).json(bad.body);
      const made = await makeEntryTeam(tournament as { sport_id: string | null }, newPlayers, userId);
      if (!made.team) return made.busy ? res.status(503).json(CODE_BUSY) : res.status(500).json({ error: made.error ?? 'Couldn’t make the entry.' });
      madeTeam = made.team.id; team_id = made.team.id;
    }
    const refusal = await entryRefusal(tournament as EntryTournament, team_id!, { capCounts: ['approved'], deadline: false, overlap: false, replacement: true, actor: fitActorOf(req) ?? userId, viewer: userId });
    if (refusal) await takeBack();
    if (refusal) return res.status(refusal.status).json(refusal.body);
    const { data: existing } = await supabase.from('tournament_entries').select('id, status').eq('tournament_id', id).eq('team_id', team_id).maybeSingle();
    if (existing && existing.status === 'approved') return res.status(400).json({ error: `That ${who} is already in the tournament.`, code: 'ALREADY_ENTERED' });
    const overlap = await rosterOverlapConflict(String(id), team_id!);
    if (overlap) { await takeBack(); return res.status(409).json({ error: rosterOverlapWords(overlap.playerName, overlap.teamName), code: 'ROSTER_OVERLAP', ...(overlap.playerId ? { user_id: overlap.playerId } : {}) }); }

    const { data: inTeam } = await supabase.from('teams').select('id, name').eq('id', team_id).maybeSingle();
    const inName = (inTeam as { name?: string } | null)?.name ?? 'Team';
    const entryRow = { status: 'approved', group_label: out.group_label ?? null, seed: out.seed ?? null, entered_at: new Date().toISOString() };
    const { error: entryErr } = existing
      ? await supabase.from('tournament_entries').update(entryRow).eq('id', existing.id)
      : await supabase.from('tournament_entries').insert({ tournament_id: id, team_id, ...entryRow });
    if (isEntryCapError(entryErr)) { await takeBack(); return res.status(400).json(ENTRY_CAP_BODY); }
    if (entryErr) { await takeBack(); return res.status(500).json({ error: sanitizeError(entryErr) }); }

    const now = new Date().toISOString();
    const stillOut = new Set<string>();
    // Board audit round 2 (the S1 class): the approved entry is this replacement's claim (a retry finds ALREADY_ENTERED).
    // A take-over that isn't saved puts back the fixtures moved so far and the entry, so the organiser can try again.
    const moved: typeof take = [];
    try {
      for (const m of take) {
        const side = m.team_a_id === out.team_id ? 'a' : 'b';
        const other = side === 'a' ? m.team_b_id : m.team_a_id;
        if (other) {
          const oe = await mustRead(supabase.from('tournament_entries').select('status').eq('tournament_id', id).eq('team_id', other).maybeSingle(), 'the opponent\u2019s entry');
          if (oe?.status === 'withdrawn') stillOut.add(other as string);
        }
        const { error: moveErr } = await supabase.from('matches').update({
          [`team_${side}_id`]: team_id, [`team_${side}_name`]: inName,
          status: 'scheduled', winner_team_id: null, score_summary: {}, result_type: null, updated_at: now,
        }).eq('id', m.id).eq(`team_${side}_id`, out.team_id as string);
        if (moveErr) throw new Error(moveErr.message);
        moved.push(m);
      }
    } catch (e) {
      // closing check B1 (the class): every put-back checked — "nothing changed" only when it all went back
      let back = true;
      for (const m of moved) {
        const side = m.team_a_id === out.team_id ? 'a' : 'b';
        const { error: mErr } = await supabase.from('matches').update({ [`team_${side}_id`]: out.team_id, [`team_${side}_name`]: side === 'a' ? m.team_a_name : m.team_b_name,
          status: m.status, winner_team_id: (m as { winner_team_id?: string | null }).winner_team_id ?? null, score_summary: m.score_summary ?? {}, result_type: (m as { result_type?: string | null }).result_type ?? null }).eq('id', m.id).eq(`team_${side}_id`, team_id!);
        if (mErr) back = false;
      }
      const { error: eBack } = existing
        ? await supabase.from('tournament_entries').update({ status: existing.status }).eq('id', existing.id)
        : await supabase.from('tournament_entries').update({ status: 'rejected' }).eq('tournament_id', id).eq('team_id', team_id!).eq('status', 'approved');
      if (eBack) back = false;
      await takeBack();
      if (!back) return res.status(503).json({ error: `The ${who}\u2019s matches couldn\u2019t all be handed over, and what was handed over couldn\u2019t all be put back just now. Try the replacement again.`, code: 'REPLACE_NOT_SAVED', partial: true });
      if (e instanceof ReadFailed) return res.status(503).json({ ...READ_FAILED_BODY, code: e.code });
      return res.status(503).json({ error: `The ${who}\u2019s matches couldn\u2019t all be handed over, so nothing changed. Try again.`, code: 'REPLACE_NOT_SAVED' });
    }
    // review MUST-1 (BD-4): in a singles / doubles event the line-up is the entry's players — the withdrawn entry's
    // players come off each match taken over, and the new entry's are filled in
    if (playerEvent) {
      for (const m of take) {
        const side = m.team_a_id === out.team_id ? 'A' : 'B';
        await deleteMatching('match_participants', (qq) => qq.eq('match_id', m.id).eq('team_side', side), userId, 'a replacement took the withdrawn entry’s place');
      }
      await fillEntryLineups(String(id));
      const { data: inMembers } = await supabase.from('team_members').select('user_id').eq('team_id', team_id!);
      await closePairInvites(String(id), ((inMembers ?? []) as Array<{ user_id: string }>).map((x) => x.user_id));
    }
    // A fixture against a team that has also withdrawn goes to the replacement by walkover, as a withdrawal gives it.
    for (const other of stillOut) await walkoverOnWithdraw(String(id), other);

    await writeSettings(String(id), (cur) => ({
      ...cur, replacements: [...((cur as { replacements?: Replacement[] }).replacements ?? []), { out: out.team_id as string, in: team_id, at: now, fixtures: take.length, by: userId }],
    } as TournamentSettings), { columns: { updated_at: now } });

    syncAfterSuccess(res, () => syncTournamentChatMembers(String(id)));
    await logChange({ tournament_id: String(id), kind: 'team_replaced', actor_id: userId, before: { out: out.team_id }, after: { in: team_id, fixtures: take.length } }); // P2C-8
    try {
      const outName = (Array.isArray(out.team) ? out.team[0]?.name : (out.team as { name?: string } | null)?.name) ?? 'the withdrawn team';
      const { data: members } = await pagedRead(() => supabase.from('team_members').select('user_id').eq('team_id', team_id));
      await notifyUsers(((members ?? []) as Array<{ user_id: string }>).map((x) => x.user_id), {
        type: 'tournament_updated', title: playerEvent ? 'You’re in' : 'Your team is in', // BD-4: a player / pair
        body: `${inName} takes ${outName}’s place in ${(tournament as { name?: string }).name ?? 'the tournament'}: ${take.length} match${take.length === 1 ? '' : 'es'} to play.`,
        data: { tournamentId: id, teamId: team_id! },
      }, { actorId: userId });
    } catch { /* best effort */ }
    return res.json({ ok: true, fixtures: take.length, team_id, replaced: out.team_id });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

/**
 * P2C-12 (Dipak, 1 Dec 2026) · the organiser adds (+) or deducts (−) table points, with a reason everyone sees
 * (an ineligible player, a slow over rate, misconduct). Stored in settings.pointAdjustments; every table, the league
 * champion, the knockout seeding and best next-placed use it (rankExtrasFor). Not for a knockout; not once a
 * tournament is finished, nor once a groups → knockout's knockout is drawn (the groups are over).
 * POST /tournaments/:id/points-adjustments { team_id, points, reason } · DELETE /tournaments/:id/points-adjustments/:adjId
 */
async function pointsAdjustGuard(id: string, userId: string): Promise<{ status: number; body: Record<string, unknown> } | { t: { id: string; name?: string | null; format?: string | null; status?: string | null } }> {
  // round 2 (class b): a failed read is a 503, never "not found"
  const t = await mustRead(supabase.from('tournaments').select('id, name, format, status').eq('id', id).maybeSingle(), 'the tournament') as { id: string; name?: string | null; format?: string | null; status?: string | null } | null;
  if (!t) return { status: 404, body: { error: 'Tournament not found' } };
  if (!(await isTournamentOrganiser(id, userId))) return { status: 403, body: { error: 'Only an organiser can change table points.' } };
  if (!['league', 'round_robin', 'groups_knockout', 'swiss', 'box'].includes(String(t.format))) return { status: 409, body: { error: 'Points are adjusted on a table — this tournament has none.', code: 'NO_TABLE' } };
  if (t.status === 'completed' || t.status === 'cancelled') return { status: 409, body: { error: 'The tournament is finished, so its table is fixed.', code: 'TOURNAMENT_FINISHED' } };
  if (t.format === 'groups_knockout') {
    const ko1 = await mustRead(pagedRead(() => supabase.from('matches').select('team_a_id, team_b_id').eq('tournament_id', id).is('group_label', null).is('bracket', null).eq('round', 1)), 'the knockout draw');
    if ((ko1 ?? []).some((k) => k.team_a_id || k.team_b_id)) return { status: 409, body: { error: 'The knockout is drawn, so the group tables are fixed.', code: 'KO_DRAWN' } };
  }
  return { t };
}

export async function addPointsAdjustment(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const id = String(req.params.id);
    const { team_id, points, reason } = req.body || {};
    const g = await pointsAdjustGuard(id, userId);
    if (!('t' in g)) return res.status(g.status).json(g.body);
    if (!team_id || !isUuid(team_id)) return res.status(400).json({ error: 'Pick the team.', code: 'TEAM_REQUIRED' });
    const why = pointAdjustRefusal(points, reason);
    if (why) return res.status(400).json({ error: why, code: 'INVALID_ADJUSTMENT' });
    const { data: entry } = await supabase.from('tournament_entries').select('status, team:teams!team_id(name)').eq('tournament_id', id).eq('team_id', team_id).maybeSingle();
    if (!entry || (entry.status !== 'approved' && entry.status !== 'withdrawn')) return res.status(404).json({ error: 'That team isn’t on this tournament’s table.', code: 'NOT_ENTERED' });
    // Dipak, 17 Dec 2026 (decision 1): a mid-event adjustment in a Swiss with rounds paired on the table is asked first,
    // as a correction is (a failed read: 503, nothing saved)
    if (g.t.format === 'swiss') { const later = await laterRoundsGate(() => adjustmentImpactRead(id, team_id), req.body, 'points_adjust'); if (later) return res.status(later.status).json(later.body); }
    const adj: PointAdjustment = { id: randomUUID(), team_id, points: Number(points), reason: String(reason).trim(), at: new Date().toISOString(), by: userId };
    const w = await writeSettings(id, (cur) => ({ ...cur, pointAdjustments: [...((cur as { pointAdjustments?: PointAdjustment[] }).pointAdjustments ?? []), adj] } as TournamentSettings), { columns: { updated_at: adj.at } });
    if (!w.ok) return res.status(409).json({ error: 'The tournament changed meanwhile — try again.', code: 'CONFLICT' });
    await logChange({ tournament_id: id, kind: 'points_adjust', actor_id: userId, reason: adj.reason, after: { team_id, points: adj.points } }); // P2C-8
    // the team is told (best effort); the table moves at once
    try {
      const teamName = (Array.isArray(entry.team) ? entry.team[0]?.name : (entry.team as { name?: string } | null)?.name) ?? 'Your team';
      const { data: members } = await pagedRead(() => supabase.from('team_members').select('user_id').eq('team_id', team_id));
      const n = Number(points); const pts = `${Math.abs(n)} point${Math.abs(n) === 1 ? '' : 's'}`;
      await notifyUsers(((members ?? []) as Array<{ user_id: string }>).map((x) => x.user_id), {
        type: 'tournament_updated', title: n > 0 ? 'Points added' : 'Points deducted',
        body: `${teamName}: ${n > 0 ? '+' : '−'}${pts} in ${g.t.name ?? 'the tournament'} · ${adj.reason}`,
        data: { tournamentId: id, teamId: team_id },
      }, { actorId: userId });
    } catch { /* best effort */ }
    await refreshAfterTableChange(id); // before the answer: the table and any champion are current
    return res.json({ adjustment: adj });
  } catch (e) {
    if (e instanceof ReadFailed) return res.status(503).json({ ...READ_FAILED_BODY, code: e.code }); // never saved on a failed read
    return res.status(500).json({ error: 'Internal server error' });
  }
}

export async function removePointsAdjustment(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const id = String(req.params.id); const adjId = String(req.params.adjId);
    const g = await pointsAdjustGuard(id, userId);
    if (!('t' in g)) return res.status(g.status).json(g.body);
    if (g.t.format === 'swiss') {
      // Dipak, 17 Dec 2026 (decision 1): taking an adjustment off is asked about the same way (its team's games)
      const cur = await mustRead(supabase.from('tournaments').select('settings').eq('id', id).maybeSingle(), 'the adjustments');
      const was = (((cur as { settings?: { pointAdjustments?: PointAdjustment[] } } | null)?.settings?.pointAdjustments) ?? []).find((a) => a.id === adjId);
      const qk = req.query?.later_rounds_key ?? req.body?.later_rounds_key;
      const seen = { later_rounds_ok: req.body?.later_rounds_ok === true || req.query?.later_rounds_ok === '1', ...(typeof qk === 'string' ? { later_rounds_key: qk } : {}) }; // a DELETE: the query
      if (was) { const later = await laterRoundsGate(() => adjustmentImpactRead(id, was.team_id), seen, 'points_unadjust'); if (later) return res.status(later.status).json(later.body); }
    }
    let found = false; let gone: PointAdjustment | undefined;
    const w = await writeSettings(id, (cur) => {
      const list = (cur as { pointAdjustments?: PointAdjustment[] }).pointAdjustments ?? [];
      gone = list.find((a) => a.id === adjId);
      found = !!gone;
      if (!found) return null;
      const rest = list.filter((a) => a.id !== adjId);
      const out = { ...cur } as TournamentSettings & { pointAdjustments?: PointAdjustment[] };
      if (rest.length) out.pointAdjustments = rest; else delete out.pointAdjustments;
      return out;
    }, { columns: { updated_at: new Date().toISOString() } });
    if (!found) return res.status(404).json({ error: 'That adjustment isn’t there any more.', code: 'NOT_FOUND' });
    if (!w.ok) return res.status(409).json({ error: 'The tournament changed meanwhile — try again.', code: 'CONFLICT' });
    if (gone) await logChange({ tournament_id: id, kind: 'points_adjust_removed', actor_id: userId, before: { team_id: gone.team_id, points: gone.points, reason: gone.reason } }); // P2C-8
    await refreshAfterTableChange(id); // before the answer: the table and any champion are current
    return res.json({ ok: true });
  } catch (e) {
    if (e instanceof ReadFailed) return res.status(503).json({ ...READ_FAILED_BODY, code: e.code }); // never saved on a failed read
    return res.status(500).json({ error: 'Internal server error' });
  }
}

/** P2C-12: a league whose every fixture is played may now have another champion — the same check a last result runs. */
async function refreshAfterTableChange(id: string): Promise<void> {
  try { await crownLeagueChampion(id); } catch { /* best effort */ }
}

/**
 * A captain (or co-captain) enters their team: POST /:id/entries, and the join
 * code once it has named its tournament (B08-F2 — one routine, so the code can
 * never again skip a rule the entry form applies).
 */
async function enterTeam(tournamentId: string, teamId: unknown, userId: string, declaredAmateur: unknown = false): Promise<{ status: number; body: Record<string, unknown> }> {
  if (!teamId) return { status: 400, body: { error: 'team_id is required' } };
  if (!isUuid(teamId)) return { status: 400, body: { error: 'team_id must be a valid team.' } };
  // Hard-delete list #6: a disbanded team can't enter a tournament.
  if (await isTeamDisbanded(teamId)) return { status: 410, body: TEAM_DISBANDED as unknown as Record<string, unknown> };
  const { data: membership } = await supabase
    .from('team_members')
    .select('role')
    .eq('team_id', teamId)
    .eq('user_id', userId)
    .maybeSingle();
  // SC-267: a co-captain (vice_captain) may also enter the team into a tournament.
  if (membership?.role !== 'captain' && membership?.role !== 'vice_captain') {
    return { status: 403, body: { error: 'Only the team captain or a co-captain can enter a tournament' } };
  }

  const { data: tournament } = await supabase
    .from('tournaments')
    .select(ENTRY_TOURNAMENT_COLS)
    .eq('id', tournamentId)
    .maybeSingle();
  // B08-F11: an unknown tournament is a 404 (the insert used to 500 on the FK).
  if (!tournament) return { status: 404, body: { error: 'Tournament not found' } };

  // Checked before the reopen/insert so a re-entry after a rejection is
  // re-validated too.
  const waitOk = waitlistOn(tournament as { settings?: unknown });
  const refusal = await entryRefusal(tournament as EntryTournament, teamId, { capCounts: ['pending', 'approved'], deadline: true, overlap: true, allowFull: waitOk, actor: userId, viewer: userId });
  if (refusal) return refusal;
  // Stage 9 · T13: full — the entry waits on the waitlist, in order.
  let full = false;
  if (waitOk && tournament.max_teams) {
    const count = await mustCount(supabase.from('tournament_entries').select('id', { count: 'exact', head: true })
      .eq('tournament_id', tournamentId).in('status', ['pending', 'approved']), 'the entries');
    full = (count ?? 0) >= tournament.max_teams;
  }
  // Stage 9 · T12: an "amateurs only" event asks the captain to declare it.
  const amateurOnly = settingsOf(tournament as { settings?: unknown }).category?.amateurOnly === true;
  const notDeclared = amateurDeclarationRefusal(settingsOf(tournament as { settings?: unknown }).category, declaredAmateur);
  if (notDeclared) return { status: 400, body: notDeclared as unknown as Record<string, unknown> };

  // BUILD 4.11: an open tournament takes a captain's entry straight in (up to
  // max teams); otherwise it waits for the organiser, as before.
  const open = settingsOf(tournament as { settings?: unknown }).entry === 'open';
  const landing = full ? 'waitlisted' : open ? 'approved' : 'pending';

  // SC-83: a team may re-enter after a REJECTED/WITHDRAWN entry. Reopen the
  // existing row to `pending` with a single filtered UPDATE (atomic per
  // statement). A row that is already pending/approved is a clean 400 —
  // never a duplicate row and never a raw 500 from the unique constraint.
  // Notify the ORGANISER that a team requested entry (block-respecting,
  // best-effort). Fired for a fresh request AND a re-request (reopen).
  // E64-009: every organiser — the co-organisers share the work (they heard nothing).
  const notifyEntryRequested = async (entryRowId: string) => {
    // R1 phone run F-R1-18 (P2C-8): an entry made is in the organisers' history
    await logChange({ tournament_id: tournamentId, kind: 'entry_added', actor_id: userId, after: { team_id: teamId, how: full ? 'waitlist' : open ? 'open' : 'applied' } });
    try {
      const { data: team } = await supabase.from('teams').select('name').eq('id', teamId).maybeSingle();
      await tellOrganisers(tournamentId, userId, {
        type: 'entry_requested',
        title: 'New tournament entry',
        body: full
          ? `${team?.name ?? 'A team'} joined the waitlist for ${tournament.name ?? 'your tournament'}.`
          : open
            ? `${team?.name ?? 'A team'} entered ${tournament.name ?? 'your tournament'}.`
            : `${team?.name ?? 'A team'} requested to enter ${tournament.name ?? 'your tournament'}.`,
        data: { tournamentId, teamId, entryId: entryRowId },
      });
    } catch { /* best-effort */ }
  };

  const nowIso = new Date().toISOString();
  const { data: reopened } = await supabase
    .from('tournament_entries')
    .update({ status: landing, entered_at: nowIso, ...(amateurOnly ? { amateur_declared_at: nowIso } : {}) })
    .eq('tournament_id', tournamentId)
    .eq('team_id', teamId)
    .in('status', ['rejected', 'withdrawn'])
    .select('*')
    .maybeSingle();
  if (reopened) {
    await notifyEntryRequested(reopened.id);
    if (open && !full) void awardTournamentBadges(teamId as string);
    // Phase 5 security S-16: the organiser's fee record stays the organiser's (changeEntry strips it the same way).
    const { fee_paid_at: _fp, fee_marked_by: _fm, fee_note: _fn, ...entry } = reopened as Record<string, unknown>;
    return { status: 200, body: { entry } };
  }

  // No rejected/withdrawn row was reopened → either a live (pending/approved)
  // entry already exists, or there is no row yet.
  const { data: existing } = await supabase
    .from('tournament_entries')
    .select('status')
    .eq('tournament_id', tournamentId)
    .eq('team_id', teamId)
    .maybeSingle();
  if (existing) {
    return { status: 400, body: { error: 'This team is already entered in this tournament.', code: 'ALREADY_ENTERED' } };
  }

  const { data, error } = await supabase
    .from('tournament_entries')
    .insert({ tournament_id: tournamentId, team_id: teamId, status: landing, ...(amateurOnly ? { amateur_declared_at: nowIso } : {}) })
    .select('*')
    .single();
  if (error) {
    // Race backstop: a concurrent submit inserted first → unique violation.
    // The unique constraint guarantees no duplicate row; surface a clean 400,
    // never a 500.
    const code = (error as { code?: string }).code;
    if (code === '23505' || /duplicate|unique/i.test(error.message || '')) {
      return { status: 400, body: { error: 'This team is already entered in this tournament.', code: 'ALREADY_ENTERED' } };
    }
    if (isEntryCapError(error)) return { status: 400, body: ENTRY_CAP_BODY }; // F120: filled meanwhile
    return { status: 500, body: { error: sanitizeError(error) } };
  }
  await notifyEntryRequested(data.id);
  if (open) void awardTournamentBadges(teamId as string); // as an approval does
  return { status: 200, body: { entry: data } };
}

// POST /tournaments/:id/entries — captain enters their team
export async function createEntry(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    // B02 (V022, D7): the chat follows the entries and organisers.
    syncAfterSuccess(res, () => syncTournamentChatMembers(String(req.params.id)));
    const out = await enterTeam(String(req.params.id), (req.body || {}).team_id, userId, (req.body || {}).declared_amateur);
    return res.status(out.status).json(out.body);
  } catch (e) {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// PATCH /tournaments/:id/entries/:entryId
export async function updateEntry(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    // B02 (V022, D7): the chat follows the entries and organisers.
    syncAfterSuccess(res, () => syncTournamentChatMembers(String(req.params.id)));
    const out = await changeEntry(String(req.params.id), String(req.params.entryId), userId, req.body || {});
    return res.status(out.status).json(out.body);
  } catch (e) {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

type EntryChange = { status: number; body: Record<string, unknown> };

/**
 * One entry's change (approve / reject / withdraw / seed / group / club / fee / wild card).
 * E64-007: the PATCH above and each entry of a bulk approval run this same routine, so
 * fees, the waitlist, max teams, notifications and badges behave exactly as one by one.
 */
async function changeEntry(id: string, entryId: string, userId: string, body: Record<string, any>): Promise<EntryChange> {
  const { status, seed, group_label, club, fee_paid, fee_note, wild_card } = body;
  // Stage 9 · T7: a wild card is the organiser's (yes / no).
  if (wild_card !== undefined && typeof wild_card !== 'boolean') return { status: 400, body: { error: 'A wild card is yes or no.', code: 'BAD_WILD_CARD' } };
  // Cricket gap 10 (5 Oct 2026): the organiser keeps track of who has paid the
  // entry fee (cash / UPI, outside the app) — a yes/no and a short note.
  if (fee_paid !== undefined && typeof fee_paid !== 'boolean') {
    return { status: 400, body: { error: 'Paid is yes or no.', code: 'BAD_FEE_PAID' } };
  }
  if (fee_note !== undefined && fee_note !== null && !(typeof fee_note === 'string' && fee_note.trim().length <= 120)) {
    return { status: 400, body: { error: 'A payment note is up to 120 characters.', code: 'BAD_FEE_NOTE' } };
  }
  // BUILD 4.13: the entry's club / state (for keeping clubs apart in the draw).
  if (club !== undefined && club !== null && !(typeof club === 'string' && club.trim().length <= 60)) {
    return { status: 400, body: { error: 'A club is up to 60 characters.' } };
  }
  if (status && !['pending', 'approved', 'rejected', 'withdrawn'].includes(status)) {
    return { status: 400, body: { error: 'Invalid status' } };
  }
  // B08-F11: a seed is a whole number and a group a short label (text in the
  // integer column 500'd).
  if (seed !== undefined && seed !== null && !isCount(seed, 1)) {
    return { status: 400, body: { error: 'seed must be a whole number, 1 or more.' } };
  }
  if (group_label !== undefined && group_label !== null && !(typeof group_label === 'string' && group_label.trim().length >= 1 && group_label.trim().length <= 8)) {
    return { status: 400, body: { error: 'group_label must be a short label, like A.' } };
  }
  const { data: entry } = await supabase
    .from('tournament_entries')
    .select('id, tournament_id, team_id, status, entry_tag')
    .eq('id', entryId)
    .eq('tournament_id', id)
    .maybeSingle();
  if (!entry) return { status: 404, body: { error: 'Entry not found' } };

  const { data: tournament } = await supabase
    .from('tournaments')
    .select(ENTRY_TOURNAMENT_COLS)
    .eq('id', id)
    .maybeSingle();
  if (!tournament) return { status: 404, body: { error: 'Tournament not found' } };

  // Operational: any organiser (creator or co-organiser) may approve/reject/manage entries.
  const isCreator = await isTournamentOrganiser(id, userId);
  // SC-396: reimplemented utils/teamAuth.isTeamManager inline — and named the
  // result `isTeamCaptain` while actually computing MANAGER (captain OR
  // vice-captain), which is a misreading waiting to happen at the call site.
  // SC-267: a co-captain may also withdraw the team (operational).
  const isTeamManagerOfEntry = await isTeamManager(entry.team_id, userId);

  if (status === 'approved' || status === 'rejected') {
    if (!isCreator) return { status: 403, body: { error: 'Only the tournament organiser can approve/reject' } };
    // SC-99: can't approve a NEW team into the bracket after it's generated.
    // (reject stays allowed for pending cleanup; withdrawn → SC-88 walkover.)
    // B08-F4/F8/F9: nor into a finished tournament, past max_teams, or from
    // another sport — the same rules as every other way in.
    if (status === 'approved' && entry.status !== 'approved') {
      const refusal = await entryRefusal(tournament as EntryTournament, entry.team_id, { capCounts: ['approved'], deadline: false, overlap: false, actor: userId, viewer: userId });
      if (refusal) return { status: refusal.status, body: refusal.body };
    }
  } else if (status === 'withdrawn') {
    // SC-88: the team captain (self-withdraw) or the organiser may withdraw.
    if (!isTeamManagerOfEntry && !isCreator) {
      return { status: 403, body: { error: 'Only the team captain or organiser can withdraw' } };
    }
  } else {
    if (!isCreator) return { status: 403, body: { error: 'Forbidden' } };
  }
  // Audit #13: a captain withdrawing their team got past the check above and
  // could then also set the organiser-only fields (fee paid, seed, group,
  // club, fee note). Those stay the organiser's whatever else is sent.
  if (!isCreator && [seed, club, group_label, fee_paid, fee_note, wild_card].some((v) => v !== undefined)) {
    return { status: 403, body: { error: 'Only the organiser can change seeds, groups, clubs and fees.', code: 'ORGANISER_ONLY_FIELDS' } };
  }

  // BUILD 1.13: once the groups are drawn, a team's group is its fixtures'
  // group — moving it would split the table from the matches it played.
  if (group_label !== undefined && (tournament as { fixtures_generated?: boolean }).fixtures_generated) {
    return { status: 409, body: { error: 'The groups are already drawn, so a team can’t change group.', code: 'GROUPS_LOCKED' } };
  }
  // BUILD 4.6: the draw is made from the seeds, so they're fixed after it.
  if (seed !== undefined && (tournament as { fixtures_generated?: boolean }).fixtures_generated) {
    return { status: 409, body: { error: 'The draw is made, so seeds can’t change.', code: 'SEEDS_LOCKED' } };
  }
  const update: Record<string, any> = {};
  if (wild_card !== undefined) {
    if (!isCreator) return { status: 403, body: { error: 'Only the organiser gives wild cards.' } };
    if ((tournament as { fixtures_generated?: boolean }).fixtures_generated) return { status: 409, body: { error: 'The draw is made, so wild cards can’t change.', code: 'DRAW_MADE' } };
    const tag = (entry as { entry_tag?: string | null }).entry_tag ?? null;
    if (tag === 'Q' || tag === 'LL') return { status: 409, body: { error: tag === 'Q' ? 'This entry qualified.' : 'This entry is a lucky loser.', code: 'ENTRY_TAGGED' } };
    update.entry_tag = wild_card ? 'WC' : null;
  }
  if (status !== undefined) update.status = status;
  if (seed !== undefined) update.seed = seed;
  if (club !== undefined) update.club = typeof club === 'string' && club.trim() ? club.trim() : null;
  // Stored in capitals, as the draw reads it ("a" is group A).
  if (group_label !== undefined) update.group_label = typeof group_label === 'string' ? group_label.trim().toUpperCase() : group_label;
  // Gap 10 (organisers only: a request without a status needs an organiser, above).
  // F-R1-18: the fee as it was, for the history (read only when a fee is being marked)
  const feeWasPaid = fee_paid !== undefined ? !!((await supabase.from('tournament_entries').select('fee_paid_at').eq('id', entryId).maybeSingle()).data as { fee_paid_at?: string | null } | null)?.fee_paid_at : false;
  if (fee_paid !== undefined) {
    update.fee_paid_at = fee_paid ? new Date().toISOString() : null;
    update.fee_marked_by = fee_paid ? userId : null;
  }
  if (fee_note !== undefined) update.fee_note = typeof fee_note === 'string' && fee_note.trim() ? fee_note.trim() : null;

  const { data, error } = await supabase
    .from('tournament_entries')
    .update(update)
    .eq('id', entryId)
    .select('*')
    .single();
  if (isEntryCapError(error)) return { status: 400, body: ENTRY_CAP_BODY }; // F120: filled meanwhile
  if (error) return { status: 500, body: { error: sanitizeError(error) } };

  // SC-316: an approval moves the team's roster into a new tournament → re-check
  // the Tournament Veteran badge for each member. Best-effort.
  if (status === 'approved') void awardTournamentBadges(entry.team_id);

  // SC-88: a mid-bracket withdrawal must not orphan the opponent. Award any
  // unplayed match of the withdrawing team to its opponent by walkover and
  // advance them into the next slot. Best-effort — the entry is already
  // withdrawn; a walkover hiccup must not fail the request.
  if (status === 'withdrawn') {
    try { await walkoverOnWithdraw(id, entry.team_id); } catch { /* best-effort */ }
  }
  // N-R7-S106: a Swiss round waiting for the arbiter drops a player who left (best-effort; Publish checks again).
  // CH-020 (a): and an unpublished round 1 takes in a player approved meanwhile.
  if (((status === 'withdrawn' || status === 'rejected') && entry.status === 'approved') || (status === 'approved' && entry.status !== 'approved')) {
    try { const c = await swissContext(id); if (c) await swissRepairDraft(c, id); } catch { /* best-effort */ }
  }
  // E64-009: the organisers hear a team withdrew (whether it had paid, so they can refund) —
  // all of them but the one who withdrew it.
  if (status === 'withdrawn' && entry.status !== 'withdrawn') {
    await tellWithdrawn(tournament as { id: string; name?: string | null }, entry as WithdrawnEntry, userId);
  }
  // Stage 9 · T13: a place freed — the waitlist moves up (best-effort).
  // E64-009: whoever freed it isn't told of the move-up; the other organisers are.
  if ((status === 'withdrawn' || status === 'rejected') && (entry.status === 'pending' || entry.status === 'approved')) {
    try { await promoteWaitlist(id, userId); } catch { /* best-effort */ }
  }

  // Notify the team's managers when the organiser approves/rejects the entry
  // (block-respecting, best-effort). E64: a withdrawal is told too, to the managers who didn't make it.
  // E-080 (Round 6): the captain only, so a co-captain who entered the team (SC-267)
  // was never told; a pair's partner neither. Now the captain and every co-captain.
  // E64 (found while fixing E64-009): a team withdrawn by an organiser was never told — its managers hear it now
  // (never the person who withdrew it; a captain withdrawing tells their co-captains).
  const withdrawnNow = status === 'withdrawn' && entry.status !== 'withdrawn';
  if (status === 'approved' || status === 'rejected' || withdrawnNow) {
    try {
      // R1 run (F-R1-5, COVERAGE_MATRIX RL-047): a withdrawal reaches every player of the team, not only its
      // captains — the players lose their fixtures too. Approval and rejection stay with the captains.
      const membersQ = () => supabase.from('team_members').select('user_id').eq('team_id', entry.team_id);
      const { data: managers } = await pagedRead(() => (withdrawnNow ? membersQ() : membersQ().in('role', ['captain', 'vice_captain'])));
      const to = [...new Set(((managers ?? []) as Array<{ user_id: string | null }>).map((m) => m.user_id).filter((u): u is string => !!u && u !== userId))];
      if (to.length > 0) {
        const { data: team } = await supabase.from('teams').select('name').eq('id', entry.team_id).maybeSingle();
        const approved = status === 'approved';
        for (const managerId of to) {
          await notifyUnlessBlocked(userId, {
            userId: managerId,
            type: withdrawnNow ? 'entry_withdrawn' : approved ? 'entry_approved' : 'entry_rejected',
            title: withdrawnNow ? 'Withdrawn from a tournament' : approved ? 'Tournament entry approved' : 'Tournament entry rejected',
            body: withdrawnNow
              ? `${team?.name ?? 'Your team'} was withdrawn from ${tournament?.name ?? 'the tournament'}. Ask the organiser if this is a mistake.`
              : `${team?.name ?? 'Your team'} was ${approved ? 'approved for' : 'rejected from'} ${tournament?.name ?? 'the tournament'}.`,
            data: { tournamentId: id, teamId: entry.team_id, entryId },
          });
        }
      }
    } catch { /* best-effort */ }
  }
  if (withdrawnNow) await logChange({ tournament_id: id, kind: 'team_withdrawn', actor_id: userId, after: { team_id: entry.team_id } }); // P2C-8
  // F-R1-18 (P2C-8): an entry approved / rejected / moved, and a fee marked — the organisers' history
  if (status !== undefined && status !== 'withdrawn' && status !== entry.status) await logChange({ tournament_id: id, kind: 'entry_answered', actor_id: userId, before: { status: entry.status }, after: { team_id: entry.team_id, status } });
  if (fee_paid !== undefined && !!fee_paid !== feeWasPaid) await logChange({ tournament_id: id, kind: 'entry_fee', actor_id: userId, after: { team_id: entry.team_id, paid: !!fee_paid, note: typeof fee_note === 'string' ? fee_note.trim() || null : null } });
  // Gap 10: the payment record stays with the organisers (a captain withdrawing gets the rest).
  if (!isCreator && data) { delete (data as Record<string, unknown>).fee_paid_at; delete (data as Record<string, unknown>).fee_marked_by; delete (data as Record<string, unknown>).fee_note; }
  return { status: 200, body: { entry: data } };
}

type WithdrawnEntry = { id: string; team_id: string };

/** E64-009: "Ambegaon Aces withdrew from Pune Cup. It had paid ₹2,000 (cash): refund or keep it on Entries." */
async function tellWithdrawn(t: { id: string; name?: string | null }, entry: WithdrawnEntry, actorId: string): Promise<void> {
  try {
    const [{ data: team }, { data: fee }, { data: paid }] = await Promise.all([
      supabase.from('teams').select('name').eq('id', entry.team_id).maybeSingle(),
      supabase.from('tournaments').select('entry_fee').eq('id', t.id).maybeSingle(),
      // The payment record stays as it was when the team withdrew.
      supabase.from('tournament_entries').select('fee_paid_at, fee_note').eq('id', entry.id).maybeSingle(),
    ]);
    const amount = Number((fee as { entry_fee?: unknown } | null)?.entry_fee ?? 0);
    const rec = (paid ?? {}) as { fee_paid_at?: string | null; fee_note?: string | null };
    const feeWords = !(amount > 0) ? ''
      : rec.fee_paid_at
        ? ` It had paid ₹${amount.toLocaleString('en-IN')}${rec.fee_note ? ` (${rec.fee_note})` : ''}: refund or keep it on Entries.`
        : ' It hadn’t paid the entry fee.';
    await tellOrganisers(t.id, actorId, {
      type: 'entry_withdrawn',
      title: 'A team withdrew',
      body: `${(team as { name?: string } | null)?.name ?? 'A team'} withdrew from ${t.name ?? 'your tournament'}.${feeWords}`,
      data: { tournamentId: t.id, teamId: entry.team_id, entryId: entry.id },
    });
  } catch { /* best-effort */ }
}

type BulkApproveResult = { entry_id: string; result: 'approved' | 'waitlisted' | 'failed'; team_name?: string | null; error?: string; code?: string };

// POST /tournaments/:id/entries/approve { entry_ids } — organisers.
// E64-007: approve many pending entries in one request (no top on how many). Each
// runs the single ✓'s own routine (changeEntry), in the order sent. When the draw
// is full and the waitlist is on, the entry waits on the waitlist instead (as a
// captain's entry into a full draw does); otherwise it stays pending with the
// reason. Every entry gets its own result, so the app can say "58 approved ·
// 2 couldn't be: …".
export async function approveEntries(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const id = String(req.params.id);
    const raw = (req.body ?? {}).entry_ids;
    if (!Array.isArray(raw) || raw.length === 0 || !raw.every((x) => typeof x === 'string' && isUuid(x))) {
      return res.status(400).json({ error: 'Send entry_ids: the entries to approve.', code: 'BAD_ENTRY_IDS' });
    }
    const ids = [...new Set(raw as string[])];
    const { data: tournament } = await supabase.from('tournaments').select('id, name, settings').eq('id', id).maybeSingle();
    if (!tournament) return res.status(404).json({ error: 'Tournament not found', code: 'TOURNAMENT_NOT_FOUND' });
    if (!(await isTournamentOrganiser(id, userId))) return res.status(403).json({ error: 'Only the tournament organiser can approve/reject' });
    // B02 (V022, D7): the chat follows the entries — once for the whole batch.
    syncAfterSuccess(res, () => syncTournamentChatMembers(id));
    const waitOk = waitlistOn(tournament as { settings?: unknown });
    // The entries as they are now (a page of ids at a time).
    const rows = await selectAllIn(ids, (c, f, to) => supabase.from('tournament_entries')
      .select('id, team_id, status, team:team_id (name)').eq('tournament_id', id).in('id', c).order('id').range(f, to));
    const byId = new Map(((rows ?? []) as Array<{ id: string; team_id: string; status: string; team?: { name?: string | null } | null }>).map((r) => [r.id, r]));
    const results: BulkApproveResult[] = [];
    const NOT_PENDING: Record<string, string> = {
      approved: 'Already approved.', waitlisted: 'It’s on the waitlist.', withdrawn: 'It withdrew.', rejected: 'It was rejected.',
    };
    for (const entryId of ids) {
      const row = byId.get(entryId);
      const team_name = row?.team?.name ?? null;
      if (!row) { results.push({ entry_id: entryId, result: 'failed', error: 'Entry not found.', code: 'ENTRY_NOT_FOUND' }); continue; }
      if (row.status !== 'pending') {
        results.push({ entry_id: entryId, result: row.status === 'approved' ? 'approved' : 'failed', team_name, ...(row.status === 'approved' ? {} : { error: NOT_PENDING[row.status] ?? 'It isn’t waiting for approval.', code: 'NOT_PENDING' }) });
        continue;
      }
      let out: EntryChange;
      try { out = await changeEntry(id, entryId, userId, { status: 'approved' }); }
      catch { out = { status: 500, body: { error: 'Couldn’t approve it. Try again.' } }; }
      if (out.status === 200) { results.push({ entry_id: entryId, result: 'approved', team_name }); continue; }
      const code = (out.body as { code?: string }).code;
      if (code === 'TOURNAMENT_FULL' && waitOk) {
        // Full: it waits on the waitlist, in the order it came (only if still pending).
        const { data: moved } = await supabase.from('tournament_entries').update({ status: 'waitlisted' })
          .eq('id', entryId).eq('status', 'pending').select('id').maybeSingle();
        if (moved) {
          results.push({ entry_id: entryId, result: 'waitlisted', team_name });
          await tellWaitlisted(row.team_id, userId, team_name, (tournament as { name?: string | null }).name ?? null, id, entryId);
          continue;
        }
      }
      results.push({ entry_id: entryId, result: 'failed', team_name, error: String((out.body as { error?: unknown }).error ?? 'Couldn’t approve it.'), ...(code ? { code } : {}) });
    }
    const count = (r: BulkApproveResult['result']) => results.filter((x) => x.result === r).length;
    return res.json({ results, approved: count('approved'), waitlisted: count('waitlisted'), failed: count('failed') });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

/** E64-007: a pending entry put on the waitlist by a bulk approval (the draw was full) — its captain and co-captains hear. */
/** Exported for the unpaged-reads test. */
export async function tellWaitlisted(teamId: string, actorId: string, teamName: string | null, tournamentName: string | null, tournamentId: string, entryId: string): Promise<void> {
  try {
    const { data: managers } = await pagedRead(() => supabase.from('team_members').select('user_id').eq('team_id', teamId).in('role', ['captain', 'vice_captain']));
    const to = ((managers ?? []) as Array<{ user_id: string | null }>).map((m) => m.user_id).filter((u): u is string => !!u);
    await notifyUsers(to, {
      type: 'entry_waitlisted',
      title: `On the waitlist · ${tournamentName ?? 'the tournament'}`,
      body: `${teamName ?? 'Your team'} is on the waitlist: the draw is full. You’ll be told if a place opens.`,
      data: { tournamentId, teamId, entryId },
    }, { actorId });
  } catch { /* best-effort */ }
}

// PATCH /tournaments/:id — creator only
/** N-R7-S162: what an organiser is told when another organiser saved first. */
export const TOURNAMENT_CHANGED_WORDS = 'Another organiser changed this tournament since you opened it. Your changes weren’t saved.';

export async function updateTournament(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { id } = req.params;
    const { data: tournament } = await supabase
      .from('tournaments')
      .select('created_by, status, name, start_date, end_date, venue, city_id, format, fixtures_generated, sport_id, settings, tiebreaker_rules, sport_metadata, num_groups, group_size, qualifiers_per_group, max_teams, registration_deadline, parent_id, is_parent, event_label, entry_kind, daily_start_time, daily_end_time, match_duration_minutes, buffer_minutes, ground_count, ground_names, updated_at')
      .eq('id', id)
      .maybeSingle();
    if (!tournament) return res.status(404).json({ error: 'Tournament not found' });
    // N-R7-S162 (Step 2 B15, SIDE-X2-1 / RW-G6-083): two organisers editing at once — the later save
    // silently replaced the earlier one. An app that says when it opened the form (expected_updated_at)
    // is told the tournament changed since; it may then save again without it (its choice). Older apps
    // send nothing and keep last-save-wins.
    const expectedUpdatedAt = typeof req.body?.expected_updated_at === 'string' ? req.body.expected_updated_at : null;
    const storedUpdatedAt = (tournament as { updated_at?: string | null }).updated_at ?? null;
    if (expectedUpdatedAt && storedUpdatedAt && expectedUpdatedAt !== storedUpdatedAt && Date.parse(expectedUpdatedAt) !== Date.parse(storedUpdatedAt)) {
      return res.status(409).json({ error: TOURNAMENT_CHANGED_WORDS, code: 'TOURNAMENT_CHANGED' });
    }
    // Auth split: cancelling or force-completing a tournament is a CARVE-OUT
    // (creator OR admin, logged) — a co-organiser can't nuke the cup. Every other
    // edit (details/schedule/venue/window) is operational → any organiser
    // (creator or co-org). An admin editing a non-status field is NOT authorized
    // (narrow override set) and gets 403.
    // N3 (visual review): a finished tournament stays finished. There was no
    // transition rule, so any organiser could PATCH a completed or cancelled
    // tournament back to live — undoing the champion and the "locked in"
    // standings the Complete confirmation promised.
    if ((tournament.status === 'completed' || tournament.status === 'cancelled')
        && req.body?.status !== undefined && req.body.status !== tournament.status) {
      return res.status(409).json({
        error: tournament.status === 'completed'
          ? 'This tournament is finished and can’t be reopened.'
          : 'This tournament was cancelled and can’t be reopened.',
        code: 'TOURNAMENT_FINISHED',
      });
    }
    // F130 (launch test plan): a tournament with matches being (or already) played isn't 'upcoming' again —
    // any organiser could PATCH it back. Nothing played yet (a Start tapped by mistake) may still go back.
    if (req.body?.status === 'upcoming' && tournament.status === 'live') {
      const ids = await familyIds(id);
      const played = await mustCount(supabase.from('matches').select('id', { count: 'exact', head: true })
        .in('tournament_id', ids).is('voided_at', null).in('status', ['live', 'completed', 'abandoned']), 'the games played');
      if ((played ?? 0) > 0) {
        return res.status(409).json({ error: 'Matches have been played, so this tournament can’t go back to upcoming.', code: 'TOURNAMENT_STARTED' });
      }
    }
    const isTerminalStatusChange = req.body?.status === 'cancelled' || req.body?.status === 'completed';
    let carveoutViaAdmin = false;
    if (isTerminalStatusChange) {
      const auth = await authorizeCarveout(tournament.created_by, userId);
      if (!auth.ok) {
        return res.status(403).json({ error: 'Only the tournament creator (or a platform admin) can cancel or complete a tournament.' });
      }
      carveoutViaAdmin = auth.viaAdmin;
    } else if (!(await isTournamentOrganiser(id, userId))) {
      return res.status(403).json({ error: 'Only the organiser can update' });
    }
    // SC-95/96: same bounds on edit.
    const uLong = firstTooLong(req.body || {}, [['name', LIMITS.tournamentNameMax], ['description', LIMITS.descriptionMax]]);
    if (uLong) return res.status(400).json({ error: `${uLong[0]} must be ${uLong[1]} characters or fewer` });
    const uBadUrl = firstDisallowedImageUrl({ ...(req.body || {}), upi_qr: (req.body?.settings as { upi?: { qr?: unknown } } | undefined)?.upi?.qr ?? null }, ['banner_url', 'logo_url', 'sponsor_logo_url', 'upi_qr']); // audit A4: the UPI QR too
    if (uBadUrl) return res.status(400).json({ error: `${uBadUrl} must be an uploaded image URL`, code: 'INVALID_IMAGE_URL' });

    // SC-102: validate allowlisted status/max_teams/format on the edit path
    // (createTournament validates these but the edit path previously did not).
    // Present-only — an absent field is left untouched.
    const body = req.body || {};
    if (body.max_teams !== undefined) {
      const mt = Number(body.max_teams);
      if (!isCount(mt, LIMITS.tournamentMinTeams)) {
        return res.status(400).json({
          error: `max_teams must be a whole number, at least ${LIMITS.tournamentMinTeams}`,
        });
      }
    }
    // BUILD 1.2: the draw is built for the format — a knockout's bracket links,
    // a league's legs, the groups. Changing the format after fixtures exist left
    // those matches in place while crowning, draws and walkovers switched to the
    // new format's rules. The app never offered it; the API allowed it.
    if (body.format !== undefined && body.format !== (tournament as { format?: string }).format
        && (tournament as { fixtures_generated?: boolean }).fixtures_generated) {
      return res.status(409).json({
        error: 'The fixtures are already drawn for this format, so it can’t change.',
        code: 'FORMAT_LOCKED',
      });
    }
    // BUILD 4.15: turning a tournament into a Swiss needs chess and its rounds.
    if (body.format === 'swiss' && (tournament as { format?: string }).format !== 'swiss') {
      const slug = normSportSlug((await getSport(String((tournament as { sport_id?: string }).sport_id)))?.slug);
      const merged = { ...settingsOf(tournament as { settings?: unknown }), ...((body.settings ?? {}) as object) };
      const mr = (body.match_rules ?? (tournament as { match_rules?: unknown }).match_rules) as { default?: { tie?: unknown; rubbers?: unknown } } | null | undefined;
      const swBad = swissCreateRefusal(slug, merged, { entryKind: (tournament as { entry_kind?: string | null }).entry_kind ?? 'team', ties: !!(mr?.default?.tie || mr?.default?.rubbers) });
      if (swBad) return res.status(400).json(swBad);
    }
    if (body.format !== undefined && !isValidTournamentFormat(body.format)) {
      return res.status(400).json({
        error: `Invalid format. Must be one of: ${TOURNAMENT_FORMATS.join(', ')}`,
      });
    }
    // B08-F6: only the four statuses the column holds — 'registration' and
    // friends reached the CHECK constraint and came back as a 500.
    if (body.status !== undefined && !(TOURNAMENT_STATUSES as readonly unknown[]).includes(body.status)) {
      return res.status(400).json({
        error: `Invalid status. Must be one of: ${TOURNAMENT_STATUSES.join(', ')}`,
      });
    }
    // B08-F11/F12: an edit can't blank the name, end before it starts, charge a
    // negative fee or put text in a date/number column.
    const detailBad = ('name' in body ? tournamentNameRefusal(body.name) : null)
      ?? tournamentDetailsRefusal(body, { start_date: tournament.start_date, end_date: tournament.end_date, registration_deadline: (tournament as { registration_deadline?: string | null }).registration_deadline });
    if (detailBad) return res.status(400).json(detailBad);
    // B08-F8: max_teams can't go below the teams already approved.
    if (body.max_teams !== undefined) {
      const approvedCount = await mustCount(supabase
        .from('tournament_entries')
        .select('id', { count: 'exact', head: true })
        .eq('tournament_id', id)
        .eq('status', 'approved'), 'the approved entries');
      if ((approvedCount ?? 0) > Number(body.max_teams)) {
        return res.status(400).json({
          error: `${plural(approvedCount ?? 0, 'team is', 'teams are')} already approved — max teams can’t be lower than that.`,
          code: 'MAX_BELOW_APPROVED',
        });
      }
    }

    const allowedKeys = [
      'name',
      'description',
      'format',
      'city_id',
      'city',
      'venue',
      'start_date',
      'end_date',
      'entry_fee',
      'max_teams',
      'prize_pool',
      'banner_url',
      'status',
      'tiebreaker_rules',
      'sport_metadata',
      'sponsor_name',
      'sponsor_logo_url',
      'organiser_name',
      'organiser_mobile',
      'registration_deadline',
      'logo_url',
      'home_away',
      'match_rules', // BUILD 2.4
      'settings', // BUILD Stage 4
      'num_groups', // BUILD 4.3
      'group_size',
      'qualifiers_per_group', // BUILD 4.4
      'daily_start_time',
      'daily_end_time',
      'match_duration_minutes',
      'buffer_minutes',
      'ground_count',
      'ground_names',
      'event_label', // badminton gap 1
      'entry_kind', // badminton gap 2
    ];
    const update: Record<string, any> = {};
    for (const key of allowedKeys) {
      if (req.body && key in req.body) update[key] = req.body[key];
    }
    if (typeof update.name === 'string') update.name = update.name.trim();
    // Badminton 7.12: the schedule settings, when edited, are checked.
    {
      const sb = scheduleRefusal(update, tournament as Record<string, unknown>, normSportSlug((await getSport(String((tournament as { sport_id?: string }).sport_id)))?.slug));
      if (sb) return res.status(400).json(sb);
      if (Array.isArray(update.ground_names)) update.ground_names = update.ground_names.length ? (update.ground_names as string[]).map((x) => x.trim()) : null;
    }
    // Badminton gaps 1–2: what a tournament made of events, and an event, may change.
    const fam = tournament as { parent_id?: string | null; is_parent?: boolean | null; event_label?: string | null; entry_kind?: string | null };
    let parentRow: Record<string, unknown> | null = null;
    // E64 final L3 FC-S2: how this edit's settings are made from the stored ones (applied again to the settings as
    // they are when written, if another write landed since they were read).
    let buildSettings: ((cur: ReturnType<typeof settingsOf>) => ReturnType<typeof settingsOf>) | null = null;
    const settingsChanges: Array<{ key: string; before: unknown; after: unknown }> = []; // F-R1-18: before → after
    if (fam.is_parent) {
      // The events carry format, size, fee, category and rules — each its own.
      for (const k of EVENT_KEYS) delete update[k];
      // Badminton gap 3: the parent's own setting is the limit of events per player.
      if (req.body && 'event_limits' in req.body) {
        const elBad = eventLimitsRefusal(req.body.event_limits);
        if (elBad) return res.status(400).json(elBad);
        const limits = storedEventLimits(req.body.event_limits);
        const cur = ((tournament as { settings?: Record<string, unknown> | null }).settings ?? {}) as Record<string, unknown>;
        const withLimits = (c: Record<string, unknown>) => {
          const next: Record<string, unknown> = { v: 1, ...c };
          if (limits) next.eventLimits = limits; else delete next.eventLimits;
          return next;
        };
        update.settings = withLimits(cur);
        buildSettings = (c) => withLimits(c as Record<string, unknown>) as ReturnType<typeof settingsOf>;
      }
      delete update.event_label;
      delete update.entry_kind;
      if (update.status === 'completed' && tournament.status !== 'completed') {
        const evs = await mustRead(pagedRead(() => supabase.from('tournaments').select('status').eq('parent_id', id)), 'the events');
        if (((evs ?? []) as Array<{ status: string }>).some((e) => e.status !== 'completed' && e.status !== 'cancelled')) {
          return res.status(409).json({ error: 'Finish or cancel every event first.', code: 'EVENTS_UNFINISHED' });
        }
      }
    } else if (fam.parent_id) {
      const pr = await mustRead(supabase.from('tournaments').select(`name, ${SHARED_KEYS.join(', ')}`).eq('id', fam.parent_id).maybeSingle(), 'the tournament');
      parentRow = (pr ?? null) as Record<string, unknown> | null;
      // Shared things are set on the tournament for all its events; an older
      // app's edit form sends them back unchanged, which is fine.
      for (const k of SHARED_KEYS) {
        if (!(k in update)) continue;
        if (parentRow && !sameSharedValue(k, update[k], parentRow[k])) {
          return res.status(409).json({
            error: `Venue, dates, courts and schedule are set on ${String(parentRow.name ?? 'the tournament')} for all its events.`,
            code: 'SHARED_WITH_EVENTS', field: k,
          });
        }
        delete update[k];
      }
      if ('event_label' in update) {
        const lb = eventLabelRefusal(update.event_label);
        if (lb) return res.status(400).json(lb);
        const label = String(update.event_label).trim();
        const sibs = await mustRead(pagedRead(() => supabase.from('tournaments').select('id, event_label').eq('parent_id', fam.parent_id)), 'the other events');
        if (((sibs ?? []) as Array<{ id: string; event_label: string | null }>).some((x) => x.id !== id && (x.event_label ?? '').trim().toLowerCase() === label.toLowerCase())) {
          return res.status(400).json({ error: `There are two events called ${label}.`, code: 'DUPLICATE_EVENT' });
        }
        update.event_label = label;
        update.name = eventName(String(parentRow?.name ?? tournament.name ?? ''), label);
      }
    } else {
      delete update.event_label;
    }
    if ('entry_kind' in update) {
      if (update.entry_kind === fam.entry_kind) delete update.entry_kind;
      else {
        const slug = normSportSlug((await getSport(String((tournament as { sport_id?: string }).sport_id)))?.slug);
        const ek = entryKindRefusal(slug, update.entry_kind ?? 'team');
        if (ek) return res.status(400).json(ek);
        const anyEntries = await mustCount(supabase.from('tournament_entries').select('id', { count: 'exact', head: true }).eq('tournament_id', id).in('status', ['pending', 'approved', 'waitlisted']), 'the entries');
        if ((anyEntries ?? 0) > 0) return res.status(409).json({ error: 'Entries are in, so who enters (team, singles or doubles) can’t change.', code: 'ENTRY_KIND_LOCKED' });
        update.entry_kind = update.entry_kind ?? 'team';
      }
    }
    // BUILD 2.4: stage rules are copied onto fixtures at the draw, so they're
    // fixed once it's made; before, they're checked like create's.
    if ('match_rules' in update) {
      if ((tournament as { fixtures_generated?: boolean }).fixtures_generated) {
        return res.status(409).json({ error: 'The fixtures are already drawn with these match rules, so they can’t change.', code: 'RULES_LOCKED' });
      }
      const slug = normSportSlug((await getSport(String((tournament as { sport_id?: string }).sport_id)))?.slug);
      const bad = tournamentRulesRefusal(slug, update.match_rules);
      if (bad) return res.status(400).json(bad);
      update.match_rules = storedStageRules(slug, update.match_rules);
    }
    // BUILD 4.3 / 4.4: the groups set-up, editable until the draw.
    {
      const gBad = groupsEditRefusal(update, tournament as Parameters<typeof groupsEditRefusal>[1]);
      if (gBad) return res.status(gBad.status).json(gBad.body);
    }
    // Stage 4 fault fix: sport_metadata was written raw, so an edit replaced the
    // whole object and wiped the tournament chat's link (_chat_id). It's merged
    // now, string values only like create's, and keys starting "_" belong to
    // the server — an edit can neither set nor clear them. null or "" clears one.
    if ('sport_metadata' in update) {
      const incoming = update.sport_metadata;
      if (incoming !== null && (typeof incoming !== 'object' || Array.isArray(incoming))) {
        return res.status(400).json({ error: 'sport_metadata must be an object.' });
      }
      const merged: Record<string, unknown> = { ...(((tournament as { sport_metadata?: Record<string, unknown> }).sport_metadata) ?? {}) };
      for (const [k, v] of Object.entries((incoming ?? {}) as Record<string, unknown>)) {
        if (k.startsWith('_')) continue;
        if (v === null || v === '' || v === '__custom__') delete merged[k];
        else if (typeof v === 'string') merged[k] = v;
      }
      update.sport_metadata = merged;
    }
    // BUILD 4.2: tie-breaks are checked like create's and fixed once any result
    // stands (re-ordering a table people have played to is re-deciding it).
    if ('tiebreaker_rules' in update) {
      const slug = normSportSlug((await getSport(String((tournament as { sport_id?: string }).sport_id)))?.slug);
      const bad = tiebreakRefusal(slug, update.tiebreaker_rules);
      if (bad) return res.status(400).json(bad);
      const next = storedTiebreaks(update.tiebreaker_rules ?? []);
      const current = storedTiebreaks(((tournament as { tiebreaker_rules?: unknown[] }).tiebreaker_rules ?? []) as unknown[]);
      if (JSON.stringify(next) !== JSON.stringify(current) && (await tournamentHasResult(id!))) {
        return res.status(409).json({ error: 'Results are already in, so the tie-breaks can’t change.', code: 'TIEBREAKS_LOCKED' });
      }
      update.tiebreaker_rules = next;
    }
    // BUILD Stage 4: settings are checked like create's and merged over the
    // stored ones (an edit sends only what changes). The points template is
    // fixed once any result stands — a table can't be re-scored under people.
    // (A parent's settings are only its event limits, set above.)
    if ('settings' in update && !fam.is_parent) {
      const slug = normSportSlug((await getSport(String((tournament as { sport_id?: string }).sport_id)))?.slug);
      const fmt = 'format' in update ? update.format : (tournament as { format?: string }).format;
      const bad = settingsRefusal(slug, fmt, update.settings);
      if (bad) return res.status(400).json(bad);
      // E64 final L3 FC-N4: awards given in an edit pass the same word check as on the awards screen (N-R7-S122).
      const words = awardsProfanity((update.settings as { awards?: unknown } | null)?.awards);
      if (words.length) return res.status(400).json({ error: 'PROFANITY_DETECTED', detected_words: words });
      // Oct 2026: a Swiss's rounds against its size (one fewer than the players at most).
      const sw = (update.settings as { swiss?: { rounds?: unknown } } | null)?.swiss;
      if (sw && sw.rounds !== undefined) {
        const players = Number(update.max_teams ?? (tournament as { max_teams?: number | null }).max_teams);
        const rBad = swissRoundsProblem(sw.rounds, Number.isInteger(players) ? players : null);
        if (rBad) return res.status(400).json({ error: rBad, code: 'INVALID_TOURNAMENT_SETTINGS' });
      }
      const current = settingsOf(tournament as { settings?: unknown });
      const incoming = (update.settings ?? {}) as Record<string, unknown>;
      // Stage 9 · T7 / T8: a qualifying or consolation draw of another event — fixed once this draw is made.
      for (const k of ['qualifying', 'consolation'] as const) {
        if (!(k in incoming)) continue;
        if (JSON.stringify(incoming[k] ?? null) !== JSON.stringify(current[k] ?? null) && (tournament as { fixtures_generated?: boolean }).fixtures_generated) {
          return res.status(409).json({ error: 'The draw is made, so what it feeds can’t change.', code: 'DRAW_LOCKED' });
        }
        if (incoming[k]) {
          const why = await drawLinkProblem({ id: String(id), parent_id: (tournament as { parent_id?: string | null }).parent_id ?? null }, { [k]: incoming[k] });
          if (why) return res.status(400).json({ error: why, code: 'INVALID_TOURNAMENT_SETTINGS' });
        }
      }
      if ('points' in incoming && JSON.stringify(incoming.points ?? null) !== JSON.stringify(current.points ?? null)
          && (await tournamentHasResult(id!))) {
        return res.status(409).json({ error: 'Results are already in, so the points can’t change.', code: 'POINTS_LOCKED' });
      }
      // P2C-27: so is what a tied league match goes to (a tie, or a super over)
      if ('tiedMatch' in incoming && (incoming.tiedMatch === 'super_over') !== ((current as { tiedMatch?: unknown }).tiedMatch === 'super_over')
          && (await tournamentHasResult(id!))) {
        return res.status(409).json({ error: 'Results are already in, so what a tied match goes to can’t change.', code: 'TIED_MATCH_LOCKED' });
      }
      // CH-5 B: so are the ratings the table's average rating of opponents / TPR read (seeds stay as drawn).
      if ('ratingSource' in incoming && (incoming.ratingSource === 'federation') !== ((current as { ratingSource?: unknown }).ratingSource === 'federation')
          && (await tournamentHasResult(id!))) {
        return res.status(409).json({ error: 'Results are already in, so the ratings used can’t change.', code: 'RATING_SOURCE_LOCKED' });
      }
      // Badminton gap 6: so is what a withdrawal does to the table.
      if ('withdrawnResults' in incoming && withdrawnRule(incoming) !== withdrawnRule(current) // P2C-22: three rules now
          && (await tournamentHasResult(id!))) {
        return res.status(409).json({ error: 'Results are already in, so what a withdrawal does to the table can’t change.', code: 'WITHDRAWN_RULE_LOCKED' });
      }
      // BUILD 4.8: so is a walkover's score (walkovers already recorded keep theirs).
      if (changedDrawKey(current, incoming, ['walkoverScore']) && (await tournamentHasResult(id!))) {
        return res.status(409).json({ error: 'Results are already in, so the walkover score can’t change.', code: 'WALKOVER_LOCKED' });
      }
      // Phase 5 security SEC-W-3 (S-5): who can play by age, birth date or gender is fixed once an entry exists (or an
      // organiser's check has run the age limits against a private birth date) — no reading a birth date by moving it.
      if ('category' in incoming && eligibilityChanged(current.category, incoming.category as never)
          && (await eligibilityLocked({ id: String(id), settings: (tournament as { settings?: unknown }).settings }))) {
        return res.status(409).json(ELIGIBILITY_LOCKED);
      }
      // BUILD 4.5 (and the draw settings after it): fixed once the draw is made.
      const drawKey = changedDrawKey(current, incoming);
      if (drawKey && (tournament as { fixtures_generated?: boolean }).fixtures_generated) {
        return res.status(409).json({ error: 'The draw is made, so that setting can’t change.', code: 'SETTINGS_LOCKED', field: drawKey });
      }
      update.settings = storedSettings(incoming, current);
      buildSettings = (c) => storedSettings(incoming, c);
      // P2C-8 · F-R1-18: every settings change (before the draw too), with its values, for the organisers' history
      {
        const keys = Object.keys(incoming).filter((k) => k !== 'v' && JSON.stringify((incoming as Record<string, unknown>)[k] ?? null) !== JSON.stringify((current as Record<string, unknown>)[k] ?? null));
        if (keys.length) { settingsChanges.push(...keys.map((k) => ({ key: k, before: (current as Record<string, unknown>)[k] ?? null, after: (incoming as Record<string, unknown>)[k] ?? null }))); }
      }
    }
    // BUILD 1.11: home_away follows the format (a new one when it changes).
    {
      const fmt = 'format' in update ? update.format : (tournament as { format?: string }).format;
      const haBad = homeAwayRefusal(fmt, update.home_away);
      if (haBad) return res.status(400).json(haBad);
      if ('format' in update || 'home_away' in update) update.home_away = homeAwayFor(fmt);
    }
    // Empty strings in date/number/city columns mean "clear it", not a cast error.
    for (const k of ['start_date', 'end_date', 'registration_deadline', 'city_id', 'daily_start_time', 'daily_end_time', 'prize_pool']) {
      if (update[k] === '') update[k] = null; // BUILD 1.15: a cleared prize is no prize, not a cast error
    }
    // E64-002: a city from the list, with its name; cleared, the name goes too. (An event's was taken
    // out above — it's its tournament's.)
    if ('city_id' in update) {
      if (update.city_id == null) update.city = null;
      else {
        const found = await cityById(update.city_id);
        if (!found) return res.status(400).json({ error: 'That city isn’t on the list. Pick it from the list.', code: 'INVALID_CITY' });
        update.city = found.name;
      }
    }
    // SC-86: don't let a tournament be marked completed while matches are still
    // scheduled/live — that crowns a champion with an unplayed bracket.
    if (update.status === 'completed' && (await hasUnplayedFixtures(id))) {
      return res.status(409).json({
        error: 'Cannot complete a tournament while matches are still unplayed.',
        code: 'TOURNAMENT_INCOMPLETE',
      });
    }
    // V104 (visual review): the manual Complete path only changed the status,
    // so a tournament finished that way had no champion to show. Crown it the
    // same way the automatic paths do.
    let crownedChampion: { id: string; name: string | null } | null = null;
    if (update.status === 'completed' && tournament.status !== 'completed') {
      crownedChampion = await championOf(id);
      if (crownedChampion) update.champion_team_id = crownedChampion.id;
    }
    update.updated_at = new Date().toISOString();
    // N-R7-S162: with expected_updated_at the write only lands on the row this organiser read (a save
    // in between makes it miss: 409, never a silent overwrite).
    let data: Record<string, any> | null = null;
    let error: unknown = null;
    // SEC-W-3m (re-audit round 8 B2): a tournament's start date moves its events' too (shared details) — each locked,
    // age-limited event has its day frozen first, from the date it has now; one that can't be frozen stops the edit.
    if ((fam as { is_parent?: boolean }).is_parent && 'start_date' in update && String(update.start_date ?? '').slice(0, 10) !== String((tournament as { start_date?: string | null }).start_date ?? '').slice(0, 10)) {
      const evs = await selectAll<{ id: string; settings: unknown; start_date: string | null }>((f, t) => supabase.from('tournaments').select('id, settings, start_date').eq('parent_id', String(id)).order('id').range(f, t));
      for (const ev of evs) if (!(await freezeAgeDay(ev))) return res.status(503).json({ error: 'That didn’t go through just now — try again.', code: 'TRY_AGAIN' });
    }
    // SEC-W-3b (audit B1): ages are counted on a date frozen with the limits — the start date can still move, but once
    // the limits are locked it no longer moves the age limit (moving it a day at a time read a private birth date).
    if ('start_date' in update && String(update.start_date ?? '').slice(0, 10) !== String((tournament as { start_date?: string | null }).start_date ?? '').slice(0, 10)) {
      // SEC-W-3m (re-audit round 8 B2): the one rule every start-date writer uses (ageDayToFreeze)
      const frozen = await ageDayToFreeze({ id: String(id), settings: (tournament as { settings?: unknown }).settings, start_date: (tournament as { start_date?: string | null }).start_date ?? null });
      if (frozen) {
        const prev = buildSettings;
        buildSettings = (c) => { const b = prev ? prev(c) : c; return b.eligibilityAgeOn ? b : { ...b, eligibilityAgeOn: frozen }; };
        if (!('settings' in update)) update.settings = undefined; // written through writeSettings (the stored settings, rebuilt)
      }
    }
    if ('settings' in update && buildSettings) {
      // E64 final L3 FC-S2: the settings are written through writeSettings — built on the revision read with the
      // tournament, and when another write (picked awards, the computed winners stored at completion, a draw of
      // lots…) landed since, rebuilt on the settings as they are now, so this edit never drops its key.
      const { settings: _edit, ...columns } = update;
      void _edit;
      try {
        const w = await writeSettings<Record<string, any>>(String(id), buildSettings, {
          read: { settings: (tournament as { settings?: unknown }).settings, updated_at: storedUpdatedAt },
          columns,
          narrow: expectedUpdatedAt && storedUpdatedAt ? (q) => q.eq('updated_at', storedUpdatedAt) : undefined,
          select: '*',
        });
        data = w.ok ? w.row : null;
      } catch (e) { error = e; }
    } else {
      let write = supabase.from('tournaments').update(update).eq('id', id);
      if (expectedUpdatedAt && storedUpdatedAt) write = write.eq('updated_at', storedUpdatedAt);
      ({ data, error } = await write.select('*').maybeSingle());
    }
    if (error) return res.status(500).json({ error: sanitizeError(error as never) });
    if (!data) {
      return expectedUpdatedAt
        ? res.status(409).json({ error: TOURNAMENT_CHANGED_WORDS, code: 'TOURNAMENT_CHANGED' })
        : res.status(404).json({ error: 'Tournament not found' });
    }
    if (crownedChampion) {
      inBackground(notifyTournamentChampion(id, crownedChampion.id, crownedChampion.name, tournament.name ?? null), 'notifyTournamentChampion'); // audit #99
    }
    // E64 decisions D-29.4: completed by hand — its computed awards are stored once too.
    if (update.status === 'completed' && tournament.status !== 'completed' && !fam.is_parent) inBackground(storeAwardsAtCompletion(String(id)), 'storeAwardsAtCompletion');
    // E64-002: a new city goes to the matches still to be played (and its events' too), so they're
    // its nearby matches; a played one keeps the city it was played in.
    if ('city_id' in update && (update.city_id ?? null) !== ((tournament as { city_id?: string | null }).city_id ?? null)) {
      try { await moveUnplayedMatchesToCity(String(id), !!fam.is_parent, update.city_id ?? null); } catch { /* the tournament's own city is saved */ }
    }

    // Attribution: this cancel/complete was authorized ONLY by is_admin (not the
    // creator) → write the audit row. A creator/co-org doing it is NOT logged.
    if (carveoutViaAdmin) {
      void logAdminAction(userId, req.body?.status === 'cancelled' ? 'cancel_tournament' : 'force_complete_tournament',
        'tournament', id, `status → ${req.body?.status} on "${tournament.name ?? id}"`);
    }

    // Per-day window overrides (optional). An event plays in its tournament's.
    if (!fam.parent_id) await upsertDayWindows(id, req.body?.day_windows);

    // Badminton gap 1: the events follow their tournament's shared details and
    // name; cancelling the tournament cancels its unfinished events; an event's
    // status moves its tournament's.
    if (fam.is_parent) {
      try {
        const shared: Record<string, unknown> = {};
        for (const k of SHARED_KEYS) if (k in update) shared[k] = update[k];
        if (Object.keys(shared).length) await supabase.from('tournaments').update(shared).eq('parent_id', id);
        if (typeof update.name === 'string' && update.name !== tournament.name) {
          const { data: evs } = await pagedRead(() => supabase.from('tournaments').select('id, event_label').eq('parent_id', id));
          for (const ev of (evs ?? []) as Array<{ id: string; event_label: string | null }>) {
            await supabase.from('tournaments').update({ name: eventName(update.name, ev.event_label ?? '') }).eq('id', ev.id);
          }
        }
        if (update.status === 'cancelled' && tournament.status !== 'cancelled') {
          const { data: open } = await pagedRead(() => supabase.from('tournaments').select('id, name').eq('parent_id', id).in('status', ['upcoming', 'live']));
          for (const ev of (open ?? []) as Array<{ id: string; name: string | null }>) {
            await supabase.from('tournaments').update({ status: 'cancelled', updated_at: new Date().toISOString() }).eq('id', ev.id);
            try { await cancelTournamentSideEffects(ev.id, ev.name ?? null, userId); } catch { /* best-effort */ }
          }
        }
      } catch { /* best-effort */ }
    } else if (fam.parent_id && update.status !== undefined && update.status !== tournament.status) {
      await refreshParentOf(id);
    }

    // CHANGE NOTIF: a schedule/location change (start/end date, venue, or the
    // window/grounds that move fixtures) affects everyone entered — notify the
    // approved-team members. NOT description/banner/logo/sponsor/prize (noise).
    // Skipped on cancel (that has its own tournament_cancelled fan-out below).
    try {
      const scheduleKeys = ['start_date', 'end_date', 'venue', 'daily_start_time', 'daily_end_time', 'match_duration_minutes', 'buffer_minutes', 'ground_count'];
      const changed =
        update.status !== 'cancelled' &&
        scheduleKeys.some((k) => k in update && String(update[k] ?? '') !== String((tournament as any)[k] ?? ''));
      const dayWindowsChanged = Array.isArray(req.body?.day_windows) && req.body.day_windows.length > 0;
      if (changed || dayWindowsChanged) {
        await notifyTournamentUpdated(id, (data as any)?.name ?? tournament.name ?? null, userId);
      }
    } catch { /* best-effort */ }

    // SC-239: cancelling a tournament must not leave its bracket orphaned. On the
    // TRANSITION into 'cancelled' (from a non-cancelled status), abandon every
    // still-live/scheduled match and notify the registered entrants. Guarded on
    // the transition so a re-cancel is a no-op (no double-abandon, no double-
    // notify). Best-effort — the status change is already committed; a side-effect
    // hiccup must not fail the request.
    if (update.status === 'cancelled' && tournament.status !== 'cancelled') {
      try {
        await cancelTournamentSideEffects(id, tournament.name ?? null, userId);
      } catch { /* best-effort */ }
    }
    // Stage 9 · T13: a bigger draw (or no top) — the waitlist moves up (best-effort).
    if ('max_teams' in update && (update.max_teams == null || Number(update.max_teams) > Number(tournament.max_teams ?? 0))) {
      try { await promoteWaitlist(id, userId); } catch { /* best-effort */ }
    }
    // F-R1-18: the tournament's own fields too (name, dates, venue, max teams, fee, hours, grounds, tie-breaks…)
    for (const k of ['name', 'venue', 'start_date', 'end_date', 'registration_deadline', 'max_teams', 'entry_fee', 'daily_start_time', 'daily_end_time', 'match_duration_minutes', 'buffer_minutes', 'ground_count', 'ground_names', 'tiebreaker_rules', 'match_rules', 'sponsor_name', 'prize_pool']) {
      if (!(k in update)) continue;
      const was = (tournament as Record<string, unknown>)[k] ?? null; const now = update[k] ?? null;
      const day = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) && (k === 'start_date' || k === 'end_date') ? v.slice(0, 10) : v);
      if (JSON.stringify(day(was)) !== JSON.stringify(day(now))) settingsChanges.push({ key: k, before: day(was), after: day(now) });
    }
    if (settingsChanges.length) await logChange({ tournament_id: String(id), kind: 'settings_changed', actor_id: userId, public: false, after: { keys: settingsChanges.map((c) => c.key), changes: settingsChanges } }); // P2C-8 · F-R1-18
    return res.json({ tournament: data });
  } catch (e) {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// SC-239: side-effects of cancelling a tournament. (a) Abandon every scheduled/
// live match so no orphaned "LIVE" fixture survives the cancellation — no winner
// and nothing advances (the whole bracket is dead, unlike an SC-88 single-team
// walkover). (b) Fan out a 'tournament_cancelled' notification to the CAPTAIN of
// every registered (pending/approved) team — the same recipient model as the
// entry approve/reject notifications. Ungated by design (see PREF_CATEGORY /
// SC-233): a cancellation is a critical one-time status change, always delivered.
export async function cancelTournamentSideEffects(
  tournamentId: string,
  tournamentName: string | null,
  actorId: string,
): Promise<void> {
  const now = new Date().toISOString();
  // (a) Abandon live/scheduled matches. Idempotent: a re-run finds none left.
  // N-R7-S173: the live ones get the abandon line in their log (as the pad's Abandon writes), so a
  // later 'Replay the rest' stops the clock at it.
  const live = await allRows(() => supabase
    .from('matches')
    .select('id')
    .eq('tournament_id', tournamentId)
    .eq('status', 'live'));
  await supabase
    .from('matches')
    .update({ status: 'abandoned', updated_at: now })
    .eq('tournament_id', tournamentId)
    .in('status', ['scheduled', 'live']);
  if ((live ?? []).length) await writeAbandonNotes((live as Array<{ id: string }>).map((m) => ({ match_id: m.id })), actorId);
  // P2C-28 (Dipak: A): the play in a match the cancel ends counts in the players' profiles, as an abandon's
  for (const m of (live ?? []) as Array<{ id: string }>) { try { await writeCricketInningsStats(m.id); } catch { /* best effort */ } }

  // (b) Notify the captain of every still-registered team.
  const entries = await allRows(() => supabase
    .from('tournament_entries')
    .select('team_id')
    .eq('tournament_id', tournamentId)
    .in('status', ['pending', 'approved', 'waitlisted']));
  const teamIds = Array.from(new Set((entries ?? []).map((e) => e.team_id).filter(Boolean)));
  if (teamIds.length === 0) return;
  const captains = await selectAllIn(teamIds, (c, f, to) => supabase
    .from('team_members')
    .select('user_id')
    .in('team_id', c)
    .eq('role', 'captain').order('id').range(f, to));
  const captainIds = Array.from(new Set((captains ?? []).map((c) => c.user_id).filter(Boolean)));
  if (captainIds.length === 0) return;
  await notifyUsers(
    captainIds,
    {
      type: 'tournament_cancelled',
      title: 'Tournament cancelled',
      body: `${tournamentName ?? 'A tournament'} has been cancelled by the organiser.`,
      data: { tournamentId },
    },
    { actorId },
  );
}

// SC-253: announce the champion to everyone who played. Fanned out to ALL members
// of every APPROVED team, with a differentiated body — the winning team's members
// get "🏆 You won {tournament}!", everyone else "{champion} won {tournament}". The
// type `tournament_champion` is UNGATED (unmapped in PREF_CATEGORY, sibling of the
// ungated tournament_cancelled per SC-233): a one-time terminal result, always
// delivered. Called once, from advanceTournamentWinner's crown transition.
async function notifyTournamentChampion(
  tournamentId: string,
  championTeamId: string,
  championName: string | null,
  tournamentName: string | null,
): Promise<void> {
  const entries = await allRows(() => supabase
    .from('tournament_entries')
    .select('team_id')
    .eq('tournament_id', tournamentId)
    .eq('status', 'approved'));
  const teamIds = Array.from(new Set((entries ?? []).map((e) => e.team_id).filter(Boolean)));
  const members = teamIds.length === 0 ? [] : await selectAllIn(teamIds, (c, f, to) => supabase
    .from('team_members')
    .select('user_id, team_id')
    .in('team_id', c).order('id').range(f, to));
  // Partition into champion-team members vs. the rest. ROSTER_OVERLAP (SC-240)
  // guarantees a user is on at most one entered team per tournament, so these
  // two sets are disjoint.
  const champIds = Array.from(
    new Set((members ?? []).filter((mm) => mm.team_id === championTeamId).map((mm) => mm.user_id).filter(Boolean)),
  );
  const otherIds = Array.from(
    new Set((members ?? []).filter((mm) => mm.team_id !== championTeamId).map((mm) => mm.user_id).filter(Boolean)),
  );
  const tName = tournamentName ?? 'the tournament';
  const cName = championName ?? 'The winner';
  if (champIds.length > 0) {
    await notifyUsers(champIds, {
      type: 'tournament_champion',
      title: 'Champions! 🏆',
      body: `🏆 You won ${tName}!`,
      data: { tournamentId },
    });
  }
  if (otherIds.length > 0) {
    await notifyUsers(otherIds, {
      type: 'tournament_champion',
      title: 'Tournament complete',
      body: `${cName} won ${tName}.`,
      data: { tournamentId },
    });
  }
  // E64-023: and whoever follows the tournament (or the tournament it belongs to) — once, never a
  // player told above. A follower's copy minds their Matches switch (notifyFollowers).
  await notifyFollowers(await tournamentFollowerIds(tournamentId), [...champIds, ...otherIds], {
    type: 'tournament_champion',
    title: 'Tournament complete',
    body: `${cName} won ${tName}.`,
    data: { tournamentId },
  });
}

// CHANGE NOTIF: a tournament's schedule/venue changed → tell everyone entered
// (all members of every APPROVED team). Gated 'matches'. Actor (organiser) is
// filtered out. Only called for schedule/location edits (updateTournament), never
// for cosmetic ones.
async function notifyTournamentUpdated(
  tournamentId: string,
  tournamentName: string | null,
  actorId: string,
): Promise<void> {
  // Badminton gap 1: a tournament made of events tells everyone in any event, once.
  const ids = await familyIds(tournamentId);
  const entries = await allRows(() => supabase
    .from('tournament_entries')
    .select('team_id')
    .in('tournament_id', ids)
    .eq('status', 'approved'));
  const teamIds = Array.from(new Set((entries ?? []).map((e) => e.team_id).filter(Boolean)));
  if (teamIds.length === 0) return;
  const members = await selectAllIn(teamIds, (c, f, to) => supabase.from('team_members').select('user_id').in('team_id', c).order('id').range(f, to));
  const userIds = Array.from(new Set((members ?? []).map((m) => m.user_id).filter(Boolean)));
  if (userIds.length === 0) return;
  await notifyUsers(
    userIds,
    {
      type: 'tournament_updated',
      title: 'Tournament updated',
      body: `${tournamentName ? possessive(tournamentName) : 'A tournament’s'} schedule or venue changed — check the new details.`,
      data: { tournamentId },
    },
    { actorId },
  );
}

// ─── CO-ORGANISERS ──────────────────────────────────────────────────────────
// A co-organiser does every OPERATIONAL action; managing co-orgs and cancelling/
// completing the tournament stay creator-only (or admin, logged). added/removed
// by the CREATOR only (or admin, logged) so the creator can't be locked out; a
// co-organiser may always remove THEMSELVES (self-leave / decline).

// GET /tournaments/:id/organisers — the creator + co-organisers.
export async function getTournamentOrganisers(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const id = await rootTournamentId(String(req.params.id)); // badminton gap 1: kept on the tournament
    const { data: t } = await supabase
      .from('tournaments')
      .select('created_by, creator:users!created_by(id, name, username, profile_picture_url)')
      .eq('id', id).maybeSingle();
    if (!t) return res.status(404).json({ error: 'Tournament not found' });
    const { data: co } = await pagedRead(() => supabase
      .from('tournament_organisers')
      .select('user_id, role, created_at, user:users!user_id(id, name, username, profile_picture_url)')
      .eq('tournament_id', id)
      .order('created_at', { ascending: true }));
    return res.json({
      creator: (t as any).creator ?? { id: t.created_by },
      co_organisers: (co ?? []).map((c: any) => ({ ...c.user, role: c.role, since: c.created_at })),
    });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// POST /tournaments/:id/organisers { user_id } — creator OR admin (logged).
export async function addTournamentOrganiser(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    // B02 (V022, D7): the chat follows the entries and organisers.
    syncAfterSuccess(res, () => syncTournamentChatMembers(String(req.params.id)));
    const id = await rootTournamentId(String(req.params.id)); // badminton gap 1: kept on the tournament
    const { user_id } = req.body || {};
    if (!user_id || !isUuid(user_id)) return res.status(400).json({ error: 'A valid user_id is required.' });
    const { data: t } = await supabase.from('tournaments').select('created_by, name').eq('id', id).maybeSingle();
    if (!t) return res.status(404).json({ error: 'Tournament not found' });
    // Managing co-organisers is a CARVE-OUT: creator or admin only (NOT a co-org).
    const auth = await authorizeCarveout(t.created_by, userId);
    if (!auth.ok) return res.status(403).json({ error: 'Only the tournament creator can manage co-organisers.' });
    if (user_id === t.created_by) return res.status(400).json({ error: 'That user is already the tournament creator.' });
    const { data: target } = await supabase.from('users').select('id, name').eq('id', user_id).is('deleted_at', null).maybeSingle(); // audit #27: never a deleted account
    if (!target) return res.status(404).json({ error: 'User not found.' });
    // Phase 5 security SEC-W-8 (S-21): a co-organiser is asked first — an invitation they accept (never across a block);
    // they become one only then. The accepted invitation's replay adds them below.
    if (!(req as { internal?: { acceptedInvite?: boolean } }).internal?.acceptedInvite) {
      const { data: already } = await supabase.from('tournament_organisers').select('user_id').eq('tournament_id', id).eq('user_id', user_id).maybeSingle();
      if (already) return res.status(409).json({ error: 'That user is already a co-organiser.' });
      const inv = await createInvite({ kind: 'organiser', tournamentId: id, userId: user_id, invitedBy: userId,
        title: 'Co-organise a tournament?', body: `${await personName(userId)} asks you to co-organise "${t.name ?? 'a tournament'}". Accept or decline under Invitations.` });
      return res.status(inv.status).json(inv.body);
    }

    const { error: insErr } = await supabase
      .from('tournament_organisers')
      .insert({ tournament_id: id, user_id, added_by: userId });
    if (insErr && (insErr as { code?: string }).code === '23505') {
      return res.status(409).json({ error: 'That user is already a co-organiser.' });
    }
    if (insErr) return res.status(500).json({ error: sanitizeError(insErr) });

    // Conflict-of-interest SOFT WARNING: a co-org who is also a captain of a team
    // entered in THIS tournament. Allowed (community tournaments have playing
    // organisers) — surfaced, not blocked.
    let warning: string | undefined;
    const entries = await allRows(() => supabase
      .from('tournament_entries').select('team_id').eq('tournament_id', id).in('status', ['approved', 'pending']));
    const teamIds = (entries ?? []).map((e) => e.team_id);
    if (teamIds.length > 0) {
      const cap = await selectAllIn(teamIds as string[], (c, f, to) => supabase
        .from('team_members').select('team_id').eq('user_id', user_id).eq('role', 'captain').in('team_id', c).order('id').range(f, to));
      if (cap && cap.length > 0) {
        warning = `${target.name ?? 'This user'} captains a team competing in this tournament — heads up on the conflict of interest.`;
      }
    }

    if (auth.viaAdmin) {
      void logAdminAction(userId, 'add_co_organiser', 'tournament', id, `added ${target.name ?? user_id} as co-organiser`);
    }
    // Notify the new co-organiser (ungated — a responsibility, like added_to_team).
    void notifyUsers([user_id], {
      type: 'added_as_co_organiser',
      title: 'You’re a co-organiser',
      body: `You were added as a co-organiser of "${t.name ?? 'a tournament'}".`,
      data: { tournamentId: id },
    }, { actorId: userId });
    // audit A7 (P2C-8: officials and organisers — organisers-only history)
    await logChange({ tournament_id: id, kind: 'official_changed', actor_id: userId, before: { role: 'co-organiser', name: null }, after: { role: 'co-organiser', name: target.name ?? null } });

    return res.json({ success: true, warning });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// DELETE /tournaments/:id/organisers/:userId — creator OR admin (logged), OR self-leave.
export async function removeTournamentOrganiser(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    // B02 (V022, D7): the chat follows the entries and organisers.
    syncAfterSuccess(res, () => syncTournamentChatMembers(String(req.params.id)));
    const { userId: targetId } = req.params;
    const id = await rootTournamentId(String(req.params.id)); // badminton gap 1
    const { data: t } = await supabase.from('tournaments').select('created_by, name').eq('id', id).maybeSingle();
    if (!t) return res.status(404).json({ error: 'Tournament not found' });
    const isSelf = targetId === userId;
    let viaAdmin = false;
    if (!isSelf) {
      const auth = await authorizeCarveout(t.created_by, userId);
      if (!auth.ok) return res.status(403).json({ error: 'Only the tournament creator can remove a co-organiser.' });
      viaAdmin = auth.viaAdmin;
    }
    const { data: gone } = isUuid(targetId) ? await supabase.from('users').select('name').eq('id', targetId).maybeSingle() : { data: null };
    const del = await deleteMatching('tournament_organisers', (q) => q.eq('tournament_id', id).eq('user_id', targetId), userId, 'removed as co-organiser'); // audit #25
    if (del.error) return res.status(500).json({ error: 'The co-organiser couldn’t be removed. Try again.' }); // audit A7 review: it said success
    // audit A7 (P2C-8: organisers-only history) — only when someone was removed
    if (del.count > 0) await logChange({ tournament_id: id, kind: 'official_changed', actor_id: userId, before: { role: 'co-organiser', name: (gone as { name?: string | null } | null)?.name ?? 'someone' }, after: { role: 'co-organiser', name: null } });
    if (viaAdmin) void logAdminAction(userId, 'remove_co_organiser', 'tournament', id, `removed co-organiser ${targetId}`);
    return res.json({ success: true });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// POST /tournaments/:id/reassign-organiser { user_id } — hand the tournament to a
// new organiser. Creator OR admin (logged). The admin's ELEGANT escape hatch: a
// stranded tournament gets a real organiser with legitimate authority, rather
// than the admin running it.
export async function reassignTournamentOrganiser(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    // B02 (V022, D7): the chat follows the entries and organisers.
    syncAfterSuccess(res, () => syncTournamentChatMembers(String(req.params.id)));
    const id = await rootTournamentId(String(req.params.id)); // badminton gap 1: the whole tournament
    const { user_id } = req.body || {};
    if (!user_id || !isUuid(user_id)) return res.status(400).json({ error: 'A valid user_id is required.' });
    const { data: t } = await supabase.from('tournaments').select('created_by, name').eq('id', id).maybeSingle();
    if (!t) return res.status(404).json({ error: 'Tournament not found' });
    // Phase 5 security SEC-W-8 (S-21): platform admins only — a creator could make any account the organiser
    // without its say. The user path is the handover (offered, and accepted by the new organiser).
    const auth = { ok: await userIsAdmin(userId), viaAdmin: true };
    if (!auth.ok) return res.status(403).json({ error: 'Only SportClan support can reassign the organiser. Use Hand over the tournament: the new organiser accepts it.', code: 'USE_HANDOVER' });
    const { data: target } = await supabase.from('users').select('id, name').eq('id', user_id).is('deleted_at', null).maybeSingle(); // audit #27: never a deleted account
    if (!target) return res.status(404).json({ error: 'User not found.' });

    await supabase.from('tournaments').update({ created_by: user_id, updated_at: new Date().toISOString() }).eq('id', id);
    await supabase.from('tournaments').update({ created_by: user_id }).eq('parent_id', id); // its events
    // The new organiser can't also be a co-organiser (would be redundant).
    await deleteMatching('tournament_organisers', (q) => q.eq('tournament_id', id).eq('user_id', user_id), userId, 'became the main organiser'); // audit #25
    if (auth.viaAdmin) {
      void logAdminAction(userId, 'reassign_organiser', 'tournament', id, `organiser ${t.created_by} → ${target.name ?? user_id}`);
    }
    void notifyUsers([user_id], {
      type: 'added_as_co_organiser',
      title: 'You’re now the organiser',
      body: `You were made the organiser of "${t.name ?? 'a tournament'}".`,
      data: { tournamentId: id },
    }, { actorId: userId });
    return res.json({ success: true });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// GET /tournaments/:id/bracket — returns the knockout bracket grouped
// into named rounds. Infers the round-count from the total match count:
//   8 matches → Round of 16 → QF → SF → F (if we ever get there)
//   7 matches → QF (4) → SF (2) → F (1)
//   3 matches → SF (2) → F (1)
//   1 match  → F (1)
// Ordering within a round uses scheduled_at.

/** N-SPP2-5: how a fixture was decided when it wasn't played out (a walkover, a default, an award), else null. */
/**
 * N-R7-S64 (SP-FBL-180): how a played fixture was finished beyond its score — the shoot-out
 * ({ A, B }) and whether it went past regulation time (extra time / overtime). A final won 5–4 on
 * pens after extra time read 'beat Lions 1–1 in the final' on the champion card.
 */
export function fixtureFinish(slug: string | null, m: { status?: string | null; score_summary?: any; rules?: unknown; result_type?: string | null }): { shootout?: { A: number; B: number }; extra_time?: true } {
  if (m.status !== 'completed' || decidedBy(m)) return {};
  const ss = m.score_summary ?? {};
  const so = ss.shootout;
  const shootout = so && Number.isInteger(so.A) && Number.isInteger(so.B) && so.A !== so.B ? { A: so.A as number, B: so.B as number } : null;
  const regulation = rulesOf(slug, m).periods ?? null;
  const extra = Array.isArray(ss.periods) && regulation != null && regulation > 0 && ss.periods.length > regulation;
  return { ...(shootout ? { shootout } : {}), ...(extra ? { extra_time: true as const } : {}) };
}

export function decidedBy(m: { result_type?: string | null; score_summary?: any }): 'walkover' | 'default' | 'awarded' | null {
  const rt = m.result_type;
  if (rt === 'walkover' || rt === 'default' || rt === 'awarded') return rt;
  if (m.score_summary?.walkover === true) return 'walkover';
  if (m.score_summary?.defaulted) return 'default';
  return null;
}
/** BG-P1 (CH-102): how a chess game ended (checkmate, resignation, an agreed draw…), for the results export. */
/** A8 (board audit, 17 Dec 2026): and a knockout game drawn over the board, decided by a tie-break (Armageddon, or the
 *  organiser's call) — `chess_tiebreak` — so the export says ½–½ with the winner, as the result sheet does. */
export function chessReasonField(slug: string, ss: { chess?: { reason?: unknown }; chess_tiebreak?: { method?: unknown } | null } | null | undefined): { chess_reason?: string; chess_tiebreak?: 'armageddon' | 'organiser' | 'decided' } {
  if (slug !== 'chess') return {};
  const r = ss?.chess?.reason;
  const tb = ss?.chess_tiebreak;
  const m = tb && typeof tb === 'object' ? (tb.method === 'armageddon' || tb.method === 'organiser' ? tb.method : 'decided') : null;
  return { ...(typeof r === 'string' && r ? { chess_reason: r } : {}), ...(m ? { chess_tiebreak: m } : {}) };
}

/** N-R7-75: the bracket card's 'how it ended' — decided_by (walkover / default / awarded) or retired. */
/** N-R7-147 (SP-CHS-F02): a bye row says which bye it is — the pairing's (a win), a half-point,
 *  zero-point or full-point bye asked for, or absent — so the Rounds list can show what it scored. */
export function fixtureBye(m: { team_b_id?: string | null; score_summary?: any }): { bye?: 'pairing' | 'half' | 'zero' | 'full'; absent?: true } {
  const ss = m.score_summary ?? {};
  if (ss.bye !== true || m.team_b_id) return {};
  const kind = ss.bye_kind === 'half' || ss.bye_kind === 'zero' || ss.bye_kind === 'full' ? ss.bye_kind : 'pairing';
  return { bye: kind, ...(ss.absent === true ? { absent: true as const } : {}) };
}
export function decidedFields(m: { result_type?: string | null; score_summary?: any }): { decided_by?: 'walkover' | 'default' | 'awarded'; retired?: true } {
  const d = decidedBy(m);
  if (d) return { decided_by: d };
  return m.result_type === 'retired' || m.score_summary?.retired ? { retired: true } : {};
}
/** Audit A8: { matchId: [umpire, second umpire] } by name — every match (paged, no cap); a match with none is left out. */
export async function onFieldUmpires(ms: Array<{ id: string; umpire_id?: string | null }>): Promise<Record<string, string[]>> {
  const ids = ms.map((m) => m.id);
  const seconds = ids.length ? await selectAllIn<{ match_id: string; user_id: string }>(ids, (c, f, to) => supabase.from('match_officials').select('match_id, user_id').in('match_id', c).eq('role', 'umpire_2').is('removed_at', null).order('id').range(f, to)) : [];
  const people = [...new Set([...ms.map((m) => m.umpire_id).filter((u): u is string => !!u), ...seconds.map((x) => x.user_id)])];
  const names = new Map((people.length ? await selectAllIn<{ id: string; name: string | null }>(people, (c, f, to) => supabase.from('users').select('id, name').in('id', c).order('id').range(f, to)) : []).map((u) => [u.id, u.name ?? 'An umpire']));
  const out: Record<string, string[]> = {};
  for (const m of ms) {
    const list = [m.umpire_id, ...seconds.filter((x) => x.match_id === m.id).map((x) => x.user_id)].filter((u): u is string => !!u).map((u) => names.get(u) ?? 'An umpire');
    if (list.length) out[m.id] = [...new Set(list)];
  }
  return out;
}

export async function getBracket(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { id } = req.params;
    const { data: tournament } = await supabase
      .from('tournaments')
      .select('id, name, format, settings, sport_id')
      .eq('id', id)
      .maybeSingle();
    if (!tournament) return res.status(404).json({ error: 'Tournament not found' });
    const slug = normSportSlug((await getSport(String((tournament as { sport_id?: string }).sport_id)))?.slug); // N-R7-S64

    // N-R7-S146 (Step 2 B13, SCR-T-103): every fixture — a 48-team round robin has 1128 and an unpaged read
    // stopped at 1000, so its list said '950 left' (128 never shown). Read 1000 at a time, in a stable order.
    let error: unknown = null;
    const matchesAll = await selectAll<any>((from, to) => supabase
      .from('matches')
      // SC-428: voided_at travels so a voided fixture renders as Voided in the
      // fixtures list and the bracket, rather than as live or completed.
      // SC-433: next_match_id / next_slot say where each winner goes. The offline
      // hub needs them to show the next round locally — without them it would
      // have to guess a bracket shape the server would then disagree with.
      .select('id, team_a_name, team_b_name, team_a_id, team_b_id, score_summary, status, winner_team_id, scheduled_at, round, match_no, group_label, venue, ground_label, voided_at, next_match_id, next_slot, third_place, bracket, rules, loser_next_match_id, loser_next_slot, result_type, replaced_by, umpire_id')
      .eq('tournament_id', id)
      .order('round', { ascending: true })
      .order('match_no', { ascending: true })
      .order('scheduled_at', { ascending: true })
      .order('id', { ascending: true })
      .range(from, to)).catch((e: unknown) => { error = e; return null; });
    if (error || !matchesAll) return res.status(500).json({ error: sanitizeError(error as never) });
    // N-R7-S124: a replaced fixture (voided, its corrected copy in its place) isn't drawn — the copy is.
    // (read from this same query: replaced_by is set only on the voided original)
    const matches = (matchesAll ?? []).filter((m: any) => !m.replaced_by);

    // Group by the PERSISTED round (SC-23) — no more count-heuristic guessing.
    // round 0 = group stage (groups_knockout); 1..R = the bracket rounds.
    const byRound = new Map<number, any[]>();
    // BUILD 4.12: the third-place match shares the final's round; it's listed
    // as its own round after the Final. Older apps draw each listed round as a
    // bracket column joined to the next, so there the semis still lead to the
    // Final and the third-place match stands alone at the end (their champion
    // card still names the champion, from the entries).
    const thirdPlace = (matches ?? []).filter((m: any) => m.third_place && m.bracket !== 'ko');
    // Stage 11 · PB4: a double elimination's back draw, final and reset are listed after the main draw.
    const deRows = (matches ?? []).filter((m: any) => m.bracket && m.bracket !== 'ko');
    // Stage 13 · CR9: the knockout after a Swiss, listed after its rounds.
    const koRows = (matches ?? []).filter((m: any) => m.bracket === 'ko');
    for (const m of matches ?? []) {
      if ((m as any).third_place || (m as any).bracket) continue;
      const r = m.round ?? 1;
      if (!byRound.has(r)) byRound.set(r, []);
      byRound.get(r)!.push(m);
    }
    const roundKeys = Array.from(byRound.keys()).sort((a, b) => a - b);
    const count = roundKeys.length;
    // SC-373: the knockout names are only meaningful for a BRACKET. A round
    // robin or league puts its whole schedule in round 1, so the count-from-the-
    // end rule labelled every fixture list "Final" — a 6-fixture double round
    // robin displayed as a single round called "Final". Those formats have no
    // final; they have a fixture list.
    const fmtLc = ((tournament as any).format ?? 'knockout').toLowerCase();
    const isBracketFormat = fmtLc !== 'round_robin' && fmtLc !== 'league' && fmtLc !== 'swiss' && fmtLc !== 'ladder' && fmtLc !== 'box';
    // Stage 9 · T7: a qualifying draw's rounds are qualifying rounds.
    const qualifying = !!settingsOf(tournament as { settings?: unknown }).qualifying;
    const roundName = (r: number, idx: number): string => {
      if (r === 0) return 'Group Stage';
      if (fmtLc === 'swiss') return `Round ${r}`; // BUILD 4.15
      if (fmtLc === 'ladder') return 'Challenges'; // Stage 9 · T16
      if (fmtLc === 'box') return `Round ${r}`;
      if (qualifying && isBracketFormat) return idx === count - 1 ? 'Final qualifying round' : `Qualifying round ${r}`;
      if (!isBracketFormat) return count > 1 ? `Matchday ${r}` : 'Fixtures';
      const fromEnd = count - 1 - idx; // 0 = last round = final
      if (fromEnd === 0) return 'Final';
      // Audit #132: the app's words ("Semi-final"); 'Group Stage' stays as it is — 2.15.0 reads it as a key.
      if (fromEnd === 1) return 'Semi-final';
      if (fromEnd === 2) return 'Quarter-final';
      return `Round ${r}`;
    };

    const de = deRows.length > 0;
    const listed: Array<{ name: string; ms: any[]; bracket?: 'main' | 'back' | 'final' | 'ko' }> = roundKeys.map((r, idx) => {
      const name = roundName(r, idx);
      // Stage 11 · PB4: the main draw's rounds say so ("Main draw final").
      return de && r > 0 ? { name: name === 'Final' ? 'Main draw final' : name === 'Semi-final' ? 'Main draw semi-final' : name === 'Quarter-final' ? 'Main draw quarter-final' : `Main draw round ${r}`, ms: byRound.get(r)!, bracket: 'main' as const } : { name, ms: byRound.get(r)! };
    });
    if (thirdPlace.length) listed.push({ name: 'Third place', ms: thirdPlace });
    if (koRows.length && (fmtLc === 'league' || fmtLc === 'round_robin')) {
      // P2C-13: a league's play-offs, each match by its name (Qualifier 1, Eliminator, Qualifier 2, Final).
      for (const m of [...koRows].sort((a: any, b: any) => (Number(a.round) - Number(b.round)) || ((a.match_no ?? 0) - (b.match_no ?? 0)))) {
        listed.push({ name: playoffName(Number(m.round), m.match_no ?? 0), ms: [m], bracket: 'ko' });
      }
    } else if (koRows.length) {
      const koKeys = [...new Set(koRows.filter((m: any) => !m.third_place).map((m: any) => Number(m.round)))].sort((a, b) => a - b);
      koKeys.forEach((r, idx) => {
        const fromEnd = koKeys.length - 1 - idx;
        const name = fromEnd === 0 ? 'Final' : fromEnd === 1 ? 'Semi-final' : fromEnd === 2 ? 'Quarter-final' : `Knockout round ${r}`;
        listed.push({ name, ms: koRows.filter((m: any) => !m.third_place && Number(m.round) === r).sort((a: any, b: any) => (a.match_no ?? 0) - (b.match_no ?? 0)), bracket: 'ko' });
      });
      const koThird = koRows.filter((m: any) => m.third_place);
      if (koThird.length) listed.push({ name: 'Third place', ms: koThird, bracket: 'ko' });
    }
    if (de) {
      const mainRounds = roundKeys.filter((r) => r > 0).length;
      const backKeys = [...new Set(deRows.filter((m: any) => m.bracket === 'back').map((m: any) => Number(m.round)))].sort((a, b) => a - b);
      for (const r of backKeys) listed.push({ name: backRoundName(mainRounds, r), ms: deRows.filter((m: any) => m.bracket === 'back' && Number(m.round) === r).sort((a: any, b: any) => (a.match_no ?? 0) - (b.match_no ?? 0)), bracket: 'back' });
      const fin = deRows.filter((m: any) => m.bracket === 'final');
      if (fin.length) listed.push({ name: 'Final', ms: fin, bracket: 'final' });
      const reset = deRows.filter((m: any) => m.bracket === 'reset');
      if (reset.length) listed.push({ name: 'Reset final', ms: reset, bracket: 'final' });
    }
    const rounds = listed.map(({ name, ms, bracket }) => ({
      name,
      ...(bracket ? { bracket } : {}),
      matches: ms.map((m) => {
        const ss: any = m.score_summary ?? {};
        // N-R7-59: a best-of-N cricket series is scored in games won (2–1), not the last game's runs.
        const seriesTie = ss?.tie?.series === true ? ss.tie : null;
        const decided = decidedFields(m as any);
        // N-R7-S137 (SP-HOC-044): a walkover with no walkover score sends no score (not the abandoned match's live one).
        const noScore = walkoverScoreless(decided.decided_by, slug, (m as any).rules ?? {}, (tournament as { settings?: unknown }).settings);
        return {
          id: m.id,
          team_a_id: m.team_a_id,
          team_b_id: m.team_b_id,
          team_a_name: m.team_a_name,
          team_b_name: m.team_b_name,
          // V109 (visual review): the final's card showed no score. Cricket keeps
          // runs, football goals — read the same shapes the result screen does.
          score_a: noScore ? null : seriesTie ? Number(seriesTie.rubbersA ?? 0) : ss.team_a_score ?? ss?.A?.score ?? ss?.A?.runs ?? ss.goals_a ?? null,
          score_b: noScore ? null : seriesTie ? Number(seriesTie.rubbersB ?? 0) : ss.team_b_score ?? ss?.B?.score ?? ss?.B?.runs ?? ss.goals_b ?? null,
          // R1 run F-R1-13 (RL-078): a cricket innings as written ("73/4 (10)") and the match's result line, for the
          // results export (score_a stays the runs, for the bracket card and older apps)
          ...(slug === 'cricket' && !noScore && !seriesTie ? cricketScoreTexts(ss) : {}),
          // BD-3 (badminton, AD-28): a game sport's games as played, A–B ("21–15, 19–21, 21–18"), for the results export
          ...(slug !== 'cricket' && !noScore && !seriesTie && gamesText(ss) ? { games_text: gamesText(ss) } : {}),
          ...(typeof ss.result === 'string' && ss.result.trim() ? { result_line: ss.result.trim() } : {}),
          // BG-P1 (CH-102): how a chess game ended (checkmate, resignation, an agreed draw…), for the results export
          ...chessReasonField(slug, ss),
          winner_team_id: m.winner_team_id,
          status: m.status,
          // V109/SC-428: fetched above but dropped here, so a voided final never
          // showed as VOID in the bracket.
          voided_at: (m as any).voided_at ?? null,
          scheduled_at: m.scheduled_at,
          // SC-264: forward the scheduled slot so the bracket / fixture list can
          // render "date · time · Ground N". The SELECT already fetched these; the
          // response mapping was dropping ground_label/venue → the ground never
          // reached the FE (invisible on every getBracket-backed surface).
          ground_label: (m as any).ground_label ?? null,
          venue: (m as any).venue ?? null,
          ...((m as any).third_place ? { third_place: true } : {}), // BUILD 4.12
          ...((m as any).bracket === 'ko' ? { ko: true, next_match_id: (m as any).next_match_id ?? null } : {}), // Stage 13 · CR9: the knockout after a Swiss
          ...((m as any).bracket === 'reset' && m.status === 'cancelled' ? { not_needed: true } : {}), // Stage 11 · PB4: the reset final wasn't needed
          // N-SPP2-5 (launch test plan): a result not played out — the champion card said 'beat X 0–0'.
          ...decidedFields(m as any), // N-R7-75: and a retirement ('Retired (ret.)' on the card)
          ...fixtureFinish(slug, m as any), // N-R7-S64: '(5–4 pens)', 'After extra time'
          ...(de ? { next_match_id: (m as any).next_match_id ?? null } : {}), // Stage 11 · PB4: the back draw's lines follow the links
          ...((fmtLc === 'box' || fmtLc === 'groups_knockout') && m.group_label ? { group_label: m.group_label } : {}), // Stage 9 · T16: the match's box · N-R7-54: a groups stage's group
          // N-R7-147 (SP-CHS-F02): a bye row says which bye it is — the pairing's (a win), a half-point or zero-point bye asked for, absent — so the Rounds list can show what it scored.
          ...fixtureBye(m as any),
        };
      }),
    }));

    // Stage 9 · T7: wild cards, qualifiers and lucky losers, by team (the draw shows "WC", "Q", "LL").
    const { data: tagged } = await pagedRead(() => supabase.from('tournament_entries').select('team_id, entry_tag').eq('tournament_id', id).not('entry_tag', 'is', null));
    const tags = Object.fromEntries(((tagged ?? []) as Array<{ team_id: string; entry_tag: string }>).map((e) => [e.team_id, e.entry_tag]));
    // N-R7-376 (SIDE-C7-1): who withdrew — the app leaves a withdrawn semi-finalist who lost on a walkover off the podium.
    const { data: wd } = await pagedRead(() => supabase.from('tournament_entries').select('team_id').eq('tournament_id', id).eq('status', 'withdrawn'));
    const withdrawn = ((wd ?? []) as Array<{ team_id: string | null }>).map((e) => e.team_id).filter((x): x is string => !!x);
    // Audit A8 (P2C-4 A: the order of play lists "ground, time, teams, umpire"): each match's on-field umpires by name —
    // the match's umpire, then a second umpire — only when asked (?officials=1), so the bracket everyone reads stays as it was.
    const umpires = String(req.query?.officials ?? '') === '1' ? await onFieldUmpires(matchesAll as Array<{ id: string; umpire_id?: string | null }>) : null;
    return res.json({ tournament: { id: tournament.id, name: tournament.name, format: tournament.format, qualifying: !!settingsOf(tournament as { settings?: unknown }).qualifying, ...(de ? { double_elim: true } : {}) }, rounds, tags, withdrawn, ...(umpires ? { umpires } : {}) });
  } catch (e) {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// POST /tournaments/join  { entry_code, team_id }
export async function joinByCode(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { entry_code, team_id, declared_amateur } = req.body || {};
    if (!entry_code || !team_id) return res.status(400).json({ error: 'entry_code and team_id are required' });
    if (typeof entry_code !== 'string' || entry_code.trim().length > 20) {
      return res.status(400).json({ error: 'That doesn’t look like a join code.', code: 'INVALID_CODE' });
    }
    const { data: tournament } = await supabase
      .from('tournaments')
      .select('id')
      .eq('entry_code', entry_code.trim().toUpperCase())
      .maybeSingle();
    if (!tournament) return res.status(404).json({ error: 'No tournament uses that code. Check it and try again.', code: 'INVALID_CODE' });
    // B08-F2: the code only names the tournament — the entry itself is the same
    // routine as the entry form, with every rule and the organiser's notification.
    syncAfterSuccess(res, () => syncTournamentChatMembers(String(tournament.id)));
    const out = await enterTeam(String(tournament.id), team_id, userId, declared_amateur) /* N-INV1-R2-3: the amateur declaration too */;
    if (out.status !== 200) return res.status(out.status).json(out.body);
    return res.json({ ...out.body, tournament_id: tournament.id });
  } catch (e) {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

const FIXTURE_STATUSES = ['scheduled', 'live', 'completed'];

// PATCH /tournaments/:id/fixtures — bulk-update scheduled match times.
// Only the tournament creator can modify, and only scheduled matches.
export async function updateFixtures(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { id } = req.params;
    // Accept either `{ matches: [...] }` (legacy) or `{ updates: [...] }` (frontend).
    // Each item can use `id` or `fixture_id` as the identifier.
    const items = req.body?.updates ?? req.body?.matches;
    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: 'updates array is required' });
    }

    const { data: tournament } = await supabase
      .from('tournaments')
      .select('created_by, sport_id, match_duration_minutes, match_rules')
      .eq('id', id)
      .maybeSingle();
    if (!tournament) return res.status(404).json({ error: 'Tournament not found' });
    // Operational → any organiser (creator or co-organiser).
    if (!(await isTournamentOrganiser(id, userId))) {
      return res.status(403).json({ error: 'Only the organiser can update fixtures' });
    }

    const results: any[] = [];
    const blocked: string[] = [];
    const warnings: string[] = []; // SC-scheduling: soft team-double-book warnings (never block)
    // E64-014: a fixture put on a ground another fixture holds at that time (saved, and said).
    const clashes: GroundClash[] = [];
    let family: string[] | null = null; // L3 review: the events sharing these grounds
    let lengthMin: number | null = null;
    const matchMinutes = async (): Promise<number> => {
      if (lengthMin == null) lengthMin = tournamentMatchMinutes(tournament, normSportSlug((await getSport(String((tournament as { sport_id?: string }).sport_id)))?.slug));
      return lengthMin;
    };
    // B08-F10: an item the server did not apply says why. It used to be dropped
    // silently — the modal closed as if it had saved.
    const skipped: Array<{ id: string | null; reason: string }> = [];
    // CHANGE NOTIF: collect affected participants across the whole call, then send
    // ONE batched notification per user (dragging 12 fixtures ≠ 12×N pings).
    const RESCHED_KEYS = ['scheduled_at', 'ground_label', 'venue', 'team_a_id', 'team_b_id'];
    const affectedByUser = new Map<string, Array<{ matchId: string; slot: string }>>();
    for (const upd of items) {
      // B08-F11: `[null]` and friends 500'd.
      if (!upd || typeof upd !== 'object') { skipped.push({ id: null, reason: 'Not a fixture update.' }); continue; }
      const fixtureId = upd.id ?? upd.fixture_id;
      if (!fixtureId) continue;
      const skip = (reason: string) => { skipped.push({ id: typeof fixtureId === 'string' ? fixtureId : null, reason }); };
      if (!isUuid(fixtureId)) { skip('That fixture isn’t in this tournament.'); continue; }
      if (upd.status !== undefined && !FIXTURE_STATUSES.includes(upd.status)) { skip('status must be scheduled, live or completed.'); continue; }
      if (upd.scheduled_at && !(typeof upd.scheduled_at === 'string' && Number.isFinite(Date.parse(upd.scheduled_at)))) {
        skip('scheduled_at must be a date and time.'); continue;
      }
      if (('team_a_id' in upd && upd.team_a_id !== null && !isUuid(upd.team_a_id))
          || ('team_b_id' in upd && upd.team_b_id !== null && !isUuid(upd.team_b_id))) {
        skip('That team isn’t in this tournament.'); continue;
      }
      const { data: cur } = await supabase
        .from('matches')
        .select('id, status, team_a_id, team_b_id, winner_team_id, next_match_id, next_slot')
        .eq('id', fixtureId)
        .eq('tournament_id', id)
        .maybeSingle();
      if (!cur) { skip('That fixture isn’t in this tournament.'); continue; }

      const patch: Record<string, any> = {};
      if (upd.scheduled_at) patch.scheduled_at = upd.scheduled_at;
      // Audit #67: clearing the time unschedules a fixture (it has no time yet).
      else if (upd.scheduled_at === null) patch.scheduled_at = null;
      if (upd.venue) patch.venue = upd.venue;
      if (upd.ground_label !== undefined) patch.ground_label = upd.ground_label; // scheduling: move a match to another ground
      // B08-F5: a team moves with its name. The id changed on its own, so the
      // card kept showing the old team while the fixture pointed at another.
      let badTeam = false;
      for (const side of ['a', 'b'] as const) {
        const idKey = `team_${side}_id`;
        if (!(idKey in upd)) continue;
        patch[idKey] = upd[idKey];
        if (upd[idKey] === null) { patch[`team_${side}_name`] = null; continue; }
        const { data: team } = await supabase.from('teams').select('name').eq('id', upd[idKey]).maybeSingle();
        if (!team) { badTeam = true; break; }
        // N-RWD3-7 (launch test plan): only a team entered in this tournament — any team in the app was
        // taken, and its members got 'Match rescheduled' pushes from a tournament they never entered.
        const { data: entered } = await supabase.from('tournament_entries').select('team_id')
          .eq('tournament_id', String(id)).eq('team_id', upd[idKey]).eq('status', 'approved').maybeSingle();
        if (!entered) { badTeam = true; break; }
        patch[`team_${side}_name`] = team.name;
      }
      if (badTeam) { skip('That team isn’t in this tournament.'); continue; }
      if (upd.team_a_name && !('team_a_id' in upd)) patch.team_a_name = upd.team_a_name;
      if (upd.team_b_name && !('team_b_id' in upd)) patch.team_b_name = upd.team_b_name;
      const sideA = 'team_a_id' in patch ? patch.team_a_id : cur.team_a_id;
      const sideB = 'team_b_id' in patch ? patch.team_b_id : cur.team_b_id;
      // N-R7-S54: a team never plays itself (the editor greys the other side's chip; the API took it).
      if (sideA && sideA === sideB) { skip('A team can’t play itself — pick two different teams.'); continue; } // E64 final (L3 FB-N6): no "Team A"
      // B08-F10: the winner is one of the two teams in the match — a stranger was
      // accepted and advanced into the final. `null` clears a result: the match
      // goes back to scheduled and, below, its winner leaves the next round.
      let clearing = false;
      if ('winner_team_id' in upd) {
        if (upd.winner_team_id === null) {
          patch.winner_team_id = null;
          clearing = !!cur.winner_team_id;
          if (clearing && upd.status === undefined) patch.status = 'scheduled';
        } else if (!isUuid(upd.winner_team_id) || (upd.winner_team_id !== sideA && upd.winner_team_id !== sideB)) {
          skip('The winner must be one of the two teams in this match.'); continue;
        } else {
          patch.winner_team_id = upd.winner_team_id;
        }
      }
      if (upd.status) patch.status = upd.status;
      if (Object.keys(patch).length === 0) continue;

      const settingWinner = 'winner_team_id' in patch || patch.status === 'completed';

      // SC-23: once a winner has advanced into the next round and that match has
      // started, don't let the organizer rewrite this result out from under it.
      if (settingWinner && cur.next_match_id) {
        const child = await mustRead(supabase
          .from('matches')
          .select('status')
          .eq('id', cur.next_match_id)
          .maybeSingle(), 'the next round');
        if (child && child.status !== 'scheduled') {
          blocked.push(fixtureId);
          continue;
        }
      }

      // Capture old schedule fields for change detection (notify only on a REAL
      // change, not on a no-op re-save of the same value).
      const touchesResched = RESCHED_KEYS.some((k) => k in patch);
      let oldResched: any = null;
      if (touchesResched) {
        const { data: o } = await supabase
          .from('matches')
          .select('scheduled_at, ground_label, venue, team_a_id, team_b_id')
          .eq('id', fixtureId)
          .eq('tournament_id', id)
          .maybeSingle();
        oldResched = o;
      }

      // Allow updates even when status isn't 'scheduled' if explicitly setting
      // a new status or a result (e.g. organizer marking 'completed' for an
      // offline match, or clearing one).
      // P2C-8: the fixture as it was, for the history ("12 Dec 9:00 → 13 Dec 9:00").
      const { data: wasRow } = await supabase.from('matches').select('scheduled_at, ground_label, team_a_name, team_b_name, winner_team_id, status').eq('id', fixtureId).maybeSingle();
      let query = supabase
        .from('matches')
        .update(patch)
        .eq('id', fixtureId)
        .eq('tournament_id', id);
      if (!('status' in upd) && !('winner_team_id' in upd)) {
        // N-R7-257: a LIVE fixture may move court / time (lights fail mid-set) — only a pure
        // move (a new time, court or venue; no teams, no clearing the time) keeps its score and status.
        const pureMove = Object.keys(patch).every((k) => k === 'scheduled_at' || k === 'ground_label' || k === 'venue')
          && patch.scheduled_at !== null;
        if (pureMove) query = query.in('status', ['scheduled', 'live']);
        else query = query.eq('status', 'scheduled');
      }
      const { data, error } = await query.select('*').maybeSingle();
      if (error || !data) {
        // eslint-disable-next-line no-console
        if (error) console.error('[fixtures] update failed', fixtureId, error.message); // was silent (BUILD 2.1 harness)
        skip(error ? 'Couldn’t save this fixture. Try again.' : 'Only a fixture that hasn’t started can be moved.');
        continue;
      }
      results.push(data);
      { // P2C-8: what changed, before → after
        const keys = ['scheduled_at', 'ground_label', 'team_a_name', 'team_b_name', 'winner_team_id'].filter((k) => k in patch || (k.startsWith('team_') && (('team_a_id' in patch) || ('team_b_id' in patch))));
        const before: Record<string, unknown> = {}; const after: Record<string, unknown> = {};
        for (const k of keys) { before[k] = (wasRow as Record<string, unknown> | null)?.[k] ?? null; after[k] = (data as Record<string, unknown>)[k] ?? null; }
        if (keys.some((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]))) await logChange({ tournament_id: String(id), kind: 'fixture_changed', actor_id: userId, match_id: fixtureId, before, after });
      }
      // CHANGE NOTIF: collect who needs to know this fixture moved.
      if (touchesResched && oldResched) {
        const changed = RESCHED_KEYS.some((k) => String(oldResched[k] ?? '') !== String((data as any)[k] ?? ''));
        if (changed) {
          // SC-270: the ENTRANT TEAMS' members UNION any lineup already set,
          // deduped (matchAudienceIds). Participants-only reached NOBODY on a
          // pre-match reschedule (the normal case) — a bracket fixture has no
          // participants until scoring.
          const recipients = await matchAudienceIds(fixtureId, data.team_a_id, data.team_b_id);
          const slot = formatSlotIst(data.scheduled_at, data.ground_label);
          for (const uid of recipients) {
            const arr = affectedByUser.get(uid) ?? [];
            arr.push({ matchId: fixtureId, slot });
            affectedByUser.set(uid, arr);
          }
        }
      }
      // Scheduling: a manual slot move can create a team double-book. SOFT-WARN
      // (the organiser knows their ground) — never block. A clash = another
      // match of this tournament at the SAME scheduled_at sharing a team.
      if (patch.scheduled_at && data.scheduled_at && (data.team_a_id || data.team_b_id)) {
        const siblings = await allRows(() => supabase
          .from('matches')
          .select('id, team_a_id, team_b_id, team_a_name, team_b_name')
          .eq('tournament_id', id)
          .eq('scheduled_at', data.scheduled_at)
          .neq('id', fixtureId));
        const teamIds = new Set([data.team_a_id, data.team_b_id].filter(Boolean));
        for (const s of siblings ?? []) {
          const clashId = [s.team_a_id, s.team_b_id].find((t) => t && teamIds.has(t));
          if (clashId) {
            const name = clashId === data.team_a_id ? data.team_a_name : data.team_b_name;
            warnings.push(`${name ?? 'A team'} is now double-booked at this time (also in ${s.team_a_name} vs ${s.team_b_name}).`);
          }
        }
      }
      // E64-014: a move onto a ground another fixture of this tournament holds at that time (their
      // slots overlap: they start less than a match length apart). SOFT, like the team double-book:
      // saved — an older app's save works as before — and said in `warnings` (every app shows them)
      // and `clashes` (the new editor asked "Save anyway?" first, so it doesn't say it twice).
      if (('scheduled_at' in patch || 'ground_label' in patch) && data.scheduled_at && data.ground_label) {
        try {
          const len = await matchMinutes();
          const t0 = Date.parse(String(data.scheduled_at));
          // L3 review: a tournament made of events shares its grounds — every event of the family is checked.
          family ??= await familyIds(id);
          const fam = family;
          const near = await allRows(() => supabase
            .from('matches')
            .select('id, scheduled_at, ground_label, status, voided_at, team_a_name, team_b_name')
            .in('tournament_id', fam)
            .neq('id', fixtureId)
            .gt('scheduled_at', new Date(t0 - len * 60_000).toISOString())
            .lt('scheduled_at', new Date(t0 + len * 60_000).toISOString()));
          for (const c of groundClashes(data, near, len)) { clashes.push(c); warnings.push(c.message); }
        } catch { /* a warning only — the move is saved */ }
      }
      if (clearing) {
        // B08-F10: take the old winner back out of the next round while that
        // match hasn't started (SC-23 above refused it otherwise).
        if (cur.next_match_id) {
          try {
            const slotIdCol = cur.next_slot === 'A' ? 'team_a_id' : 'team_b_id';
            const slotNameCol = cur.next_slot === 'A' ? 'team_a_name' : 'team_b_name';
            await supabase
              .from('matches')
              .update({ [slotIdCol]: null, [slotNameCol]: null })
              .eq('id', cur.next_match_id)
              .eq(slotIdCol, cur.winner_team_id)
              .eq('status', 'scheduled');
          } catch { /* best effort */ }
        }
      } else if (settingWinner) {
        // Propagate the winner into the bracket (SC-23) / auto-complete (SC-24).
        try {
          await advanceTournamentWinner(fixtureId);
        } catch {
          /* best effort */
        }
      }
    }

    // CHANGE NOTIF: one batched match_rescheduled per affected user. >1 match →
    // a summary; exactly 1 → the specific "moved to …" line. Gated 'matches',
    // actor filtered. Best-effort.
    for (const [uid, arr] of affectedByUser) {
      const body = arr.length === 1
        ? `Your match moved to ${arr[0]!.slot}.`
        : `${arr.length} of your matches were rescheduled — check the new times.`;
      const data: Record<string, string> = arr.length === 1
        ? { matchId: arr[0]!.matchId, screen: 'MatchDetail' }
        : { tournamentId: id };
      void notifyUsers([uid], { type: 'match_rescheduled', title: 'Match rescheduled', body, data }, { actorId: userId });
    }

    // B08-F10: one fixture from the editor — say plainly why it didn't save.
    if (items.length === 1 && results.length === 0) {
      if (skipped.length === 1) return res.status(400).json({ error: skipped[0]!.reason, code: 'FIXTURE_NOT_SAVED' });
      if (blocked.length === 1) {
        return res.status(409).json({ error: 'The next round has already started, so this result can’t change.', code: 'NEXT_ROUND_STARTED' });
      }
    }
    return res.json({
      updated: results.length,
      fixtures: results,
      blocked: blocked.length ? blocked : undefined,
      warnings: warnings.length ? warnings : undefined,
      clashes: clashes.length ? clashes : undefined, // E64-014
      skipped: skipped.length ? skipped : undefined,
    });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// GET /tournaments/:id/chat — returns the tournament's group chat ID.
// Creates the chat lazily if it wasn't created at tournament-creation time
// (e.g. tournaments created before this feature shipped).
export async function getTournamentChat(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    // E-079 (Round 6): one chat for a tournament and all its events — an event's page opens the
    // tournament's chat (it made a second chat for the event).
    const id = await rootTournamentId(String(req.params.id));
    const { data: tournament } = await supabase
      .from('tournaments')
      .select('id, name, sport_metadata, created_by')
      .eq('id', id)
      .maybeSingle();
    if (!tournament) return res.status(404).json({ error: 'Tournament not found' });

    // N2 (visual review): this used to add ANY caller as a member, so anyone
    // with a tournament id could read its chat. Only the organisers and the
    // players of approved teams may open it (decision D7). B08-F19: asked
    // BEFORE anything is written — a refused stranger used to create the chat
    // (and repoint _chat_id) on the way to the 403.
    if (!(await canOpenTournamentChat(id, userId))) {
      return res.status(403).json({
        error: 'Only this tournament’s organisers and players can open its chat.',
        code: 'NOT_IN_TOURNAMENT',
      });
    }

    // Check if a chat already exists via sport_metadata._chat_id
    const meta: Record<string, unknown> = (tournament.sport_metadata as Record<string, unknown>) ?? {};
    let chatId: string | null = (meta._chat_id as string) ?? null;

    if (chatId) {
      // Verify the chat still exists
      const { data: existing } = await supabase.from('chats').select('id').eq('id', chatId).is('deleted_at', null).maybeSingle();
      if (!existing) chatId = null;
    }

    if (!chatId) {
      // Create the chat on-demand
      const { data: chat } = await supabase
        .from('chats')
        .insert({ is_group: true, name: `${tournament.name} Chat`, created_by: tournament.created_by })
        .select('id')
        .single();
      if (!chat) return res.status(500).json({ error: 'Could not create tournament chat' });
      chatId = chat.id;
      await supabase.from('chat_participants').insert({ chat_id: chatId, user_id: tournament.created_by, role: 'admin' });
      // Persist the reference
      await supabase.from('tournaments').update({ sport_metadata: { ...meta, _chat_id: chatId } }).eq('id', id);
    }

    // For those allowed in, the sync makes sure they — and everyone else who
    // belongs — are in it.
    await syncTournamentChatMembers(id);

    return res.json({ chat_id: chatId, name: `${tournament.name} Chat`, conversationId: chatId });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// POST /tournaments/:id/generate-fixtures
// ─── Bracket engine (SC-23) ──────────────────────────────────────────────────

type TeamSlot = { id: string; name: string };
interface BracketBase {
  sport_id: string;
  tournament_id: string;
  venue: string | null;
  city_id: string | null;
  created_by: string;
  // Fallback timestamp for any bracket slot the scheduler didn't cover (should
  // not happen — the schedule is computed over the full bracket shape).
  fallbackStartIso: string;
  /** BUILD 1.3: per-match settings every fixture carries (cricket: overs). */
  fixtureDefaults?: Record<string, unknown>;
  /** BUILD 2.4: per-stage fixture fields (the bracket's last round is the final). */
  stageDefaults?: (stage: Stage) => Record<string, unknown>;
}

function nextPow2(n: number): number {
  let p = 1;
  while (p < n) p *= 2;
  return p;
}

// (SC-378) The old index-order buildRound1 lived here. Direct knockout now uses
// seededRound1 below — the same standard bracket as the groups→KO path — so
// pairings and byes follow seed order instead of array position.

// Standard single-elimination seed slot order for a bracket of `size` (a power
// of two). Returns the seed NUMBER (1-indexed, 1 = strongest) that belongs in
// each slot, arranged so seed 1 and seed 2 land in opposite halves and top
// seeds meet as late as possible. e.g. size 8 → [1,8,4,5,2,7,3,6].
function seedSlotOrder(size: number): number[] {
  let order = [1, 2];
  while (order.length < size) {
    const sum = order.length * 2 + 1;
    const next: number[] = [];
    for (const s of order) {
      next.push(s);
      next.push(sum - s);
    }
    order = next;
  }
  return order;
}

// SC-58: seed `seeds` (STRONGEST FIRST) into a bracket of nextPow2(seeds.length)
// using the standard seeding order, so byes fall on the TOP seeds (fair) instead
// of on arbitrary array indices. Match m pairs slot 2m vs slot 2m+1; a slot whose
// seed number exceeds the real field is a bye, and because seed 1 sits opposite
// the highest (missing) seed numbers, the strongest teams receive the byes.
function seededRound1(
  seeds: TeamSlot[],
  koSize: number,
): Array<{ a: TeamSlot | null; b: TeamSlot | null }> {
  const order = seedSlotOrder(koSize);
  const slots: (TeamSlot | null)[] = order.map((seedNo) => seeds[seedNo - 1] ?? null);
  const round1: Array<{ a: TeamSlot | null; b: TeamSlot | null }> = [];
  for (let m = 0; m < koSize / 2; m++) {
    round1.push({ a: slots[2 * m] ?? null, b: slots[2 * m + 1] ?? null });
  }
  return round1;
}

/**
 * N-R7-149 (SP-CHS-F01): until the groups are played, the knockout's first round
 * names its places from the groups — 'Winner A' v 'Runner-up B', 'Winner B' v
 * 'Runner-up A' — drawn the way maybeSeedKnockout will draw the real teams (tiers
 * kept apart, then cross-paired); the seeds straight through by name. A place the
 * best next-placed teams fill reads 'Best next-placed'; an empty one 'BYE'.
 */
export function groupKnockoutPlaceholders(labels: string[], quals: number, koSize: number, direct: TeamSlot[] = [], bestNext = false, byeMove: ByeMove = 'keepSlots'): Array<{ a: string; b: string }> {
  const word = (r: number) => (r === 0 ? 'Winner' : r === 1 ? 'Runner-up' : r === 2 ? '3rd' : `${r + 1}th`);
  const groupOf = (id: string) => (id.startsWith('ph:') ? id.split(':')[1] : undefined);
  const tiers = Array.from({ length: quals }, (_, r) => labels.map((l) => `ph:${l}:${r}`));
  const nameOf = new Map<string, string>(direct.map((d) => [d.id, d.name]));
  for (const tier of tiers) for (const id of tier) { const [, l, r] = id.split(':'); nameOf.set(id, `${word(Number(r))} ${l}`); }
  const ordered = placeGroupTiersApart(direct.map((d) => d.id), tiers, groupOf, koSize);
  const seeds: TeamSlot[] = ordered.map((id) => ({ id, name: nameOf.get(id) ?? 'TBD' }));
  const seedNo = new Map(seeds.map((x, i) => [x.id, i + 1]));
  const r1 = crossGroupFirstRound(seededRound1(seeds, koSize), groupOf, (id) => seedNo.get(id), byeMove);
  const empty = bestNext ? 'Best next-placed' : 'BYE';
  return r1.map((m) => ({ a: m.a?.name ?? (m.b ? empty : 'TBD'), b: m.b?.name ?? (m.a ? empty : 'TBD') }));
}

// SC-58: groups_knockout config. group_size / num_groups / qualifiers_per_group
// were hardcoded (4 / derived / top-2), which made top-1-per-group and custom
// group counts impossible and forced index-seeded byes. These knobs live on the
// tournaments row (migration 038). Read defensively so the controller still runs
// (with the old defaults) if the migration hasn't been applied yet.
interface GroupsConfig {
  numGroups: number | null;
  groupSize: number | null;
  qualifiersPerGroup: number;
}
async function getGroupsConfig(tournamentId: string): Promise<GroupsConfig> {
  try {
    const { data, error } = await supabase
      .from('tournaments')
      .select('num_groups, group_size, qualifiers_per_group')
      .eq('id', tournamentId)
      .maybeSingle();
    // Board audit round 2 (class sweep): a failed read is never "2 go through" (the knockout seeded on a guess)
    if (error) throw new ReadFailed('the groups set-up', error);
    if (!data) return { numGroups: null, groupSize: null, qualifiersPerGroup: 2 };
    const d = data as { num_groups?: number | null; group_size?: number | null; qualifiers_per_group?: number | null };
    return {
      numGroups: d.num_groups ?? null,
      groupSize: d.group_size ?? null,
      qualifiersPerGroup: Math.max(1, Number(d.qualifiers_per_group ?? 2)),
    };
  } catch (e) {
    throw e instanceof ReadFailed ? e : new ReadFailed('the groups set-up', e as { message?: string });
  }
}

// Insert a full single-elimination bracket (all rounds up front), linking each
// match to its parent via next_match_id/next_slot so winners can advance.
// `round1` gives the explicit round-1 matchups (length = bracketSize/2); later
// rounds are created as TBD. Rounds are inserted final→first so a child's
// next_match_id references an already-created parent. Returns the ids of round-1
// matches that are byes (one real team) so the caller can auto-resolve them.
/** A fixture's rules at the draw: its stage's; a doubles event's are 2 a side (badminton gap 7). */
export function fixtureRulesFor(sport: string | null | undefined, tournamentRules: unknown, stage: Stage, entryKind: string | null | undefined) {
  let rules = stageRules(sport, tournamentRules, stage);
  // Stage 11 · PB9: a knockout fixture can't end level — at the buzzer the next point wins.
  if (stage !== 'group' && (rules as { timedLevel?: string }).timedLevel === 'draw') rules = { ...rules, timedLevel: 'next_point' } as typeof rules;
  if (entryKind === 'doubles' && doublesRulesSport(sport) && !(rules as { rubbers?: unknown }).rubbers && !(rules as { tie?: unknown }).tie) return { ...rules, players: 2 } as typeof rules; // Stage 9 · T3: a tie names its own singles / doubles
  return rules;
}

/** Badminton gap 4: a knockout round's stage — the final, the quarter- and semi-finals ("from the quarter-finals"), or an earlier round. */
export function knockoutStage(round: number, roundsCount: number): Stage {
  if (round === roundsCount) return 'final';
  return roundsCount - round <= 2 ? 'qf' : 'knockout';
}

/** N-R7-252 · a round-1 bye's date: the round's first real match (no court); none → the draw's fallback. */
export function byeSlot(
  round1: Array<{ a: TeamSlot | null; b: TeamSlot | null }>,
  slotFor: (round: number, matchNo: number) => { scheduled_at: string; ground_label: string } | undefined,
): { scheduled_at: string; ground_label: string | null } | undefined {
  const times = round1.flatMap((p, m) => (!!p.a?.id === !!p.b?.id ? [slotFor(1, m)?.scheduled_at] : [])).filter((x): x is string => !!x).sort();
  return times[0] ? { scheduled_at: times[0], ground_label: null } : undefined;
}

/**
 * Decision 2 (Dipak, 17 Dec 2026) · a draw is all or nothing: its games are written in ONE statement — Postgres saves a
 * multi-row insert whole or not at all, and checks the links between its rows (next match, loser's next match) at its
 * end — so a failed or interrupted draw never leaves part of a bracket. Each game's id is made here, so the links are
 * known before anything is written.
 */
async function insertDrawRows(rows: Array<Record<string, unknown>>): Promise<void> {
  if (!rows.length) return;
  // The rows differ in their keys (group games have no pre-assigned id, knockout games their links): PostgREST sends the union of
  // the keys and a key a row lacks as null (ids, is_ranked: NOT NULL) — so a missing key takes the column's default instead.
  const { error } = await supabase.from('matches').insert(rows, { defaultToNull: false }).select('id');
  if (error) throw new Error(error.message);
}

async function insertSingleElim(
  base: BracketBase,
  round1: Array<{ a: TeamSlot | null; b: TeamSlot | null }>,
  slotFor: (round: number, matchNo: number) => { scheduled_at: string; ground_label: string } | undefined,
  thirdPlace = false,
  maxRounds: number | null = null,
  /** Stage 11 · PB4: more columns for a main-draw match (a double elimination's loser links; the main final's link to the final). */
  rowExtra: ((round: number, matchNo: number, roundsCount: number) => Record<string, unknown>) | null = null,
  /** Decision 2: the rows are added here (a bigger draw writes them with its own); none → written here, in one statement. */
  collect: Array<Record<string, unknown>> | null = null,
): Promise<{ byeMatchIds: string[]; byeWinner: Record<string, string> }> {
  const all: Array<Record<string, unknown>> = collect ?? [];
  const bracketSize = round1.length * 2;
  // Stage 9 · T7: a qualifying draw stops after its rounds; each last-round winner qualifies.
  const fullRounds = Math.max(1, Math.round(Math.log2(bracketSize)));
  const roundsCount = Math.min(fullRounds, maxRounds ?? Infinity);
  if (maxRounds != null) thirdPlace = false;
  const withThird = hasThirdPlace(thirdPlace, roundsCount);
  const created: Record<string, string> = {}; // `${round}:${matchNo}` -> id

  for (let r = roundsCount; r >= 1; r--) {
    const matchesInRound = bracketSize / Math.pow(2, r);
    const rows: any[] = [];
    for (let m = 0; m < matchesInRound; m++) {
      const nextId = r < roundsCount ? created[`${r + 1}:${Math.floor(m / 2)}`] : null;
      const nextSlot = r < roundsCount ? (m % 2 === 0 ? 'A' : 'B') : null;
      const a = r === 1 ? round1[m].a : null;
      const b = r === 1 ? round1[m].b : null;
      let aName = 'TBD';
      let bName = 'TBD';
      if (r === 1) {
        aName = a?.name ?? (b ? 'BYE' : 'TBD');
        bName = b?.name ?? (a ? 'BYE' : 'TBD');
      }
      // BUILD 4.12: the schedule has the final second in its round (bracketShape).
      // N-R7-252: a bye has no slot of its own: it is dated with its round's
      // first match (as a Swiss bye is) and has no court.
      const isBye = r === 1 && !!a?.id !== !!b?.id;
      const slot = isBye ? byeSlot(round1, slotFor) : slotFor(r, r === roundsCount && withThird ? 1 : m);
      const rowId = randomUUID(); // decision 2: made here, so the draw is written in one statement
      created[`${r}:${m}`] = rowId;
      rows.push({
        id: rowId,
        sport_id: base.sport_id,
        tournament_id: base.tournament_id,
        team_a_id: a?.id ?? null,
        team_b_id: b?.id ?? null,
        team_a_name: aName,
        team_b_name: bName,
        scheduled_at: slot?.scheduled_at ?? base.fallbackStartIso,
        ground_label: slot?.ground_label ?? null,
        venue: base.venue,
        city_id: base.city_id,
        status: 'scheduled',
        score_summary: {},
        created_by: base.created_by,
        round: r,
        match_no: m,
        next_match_id: nextId,
        next_slot: nextSlot,
        // SC-251: tournament matches are real ranked games — each bracket match
        // attributes ELO / matches_played / W-L to its lineup on completion.
        // Was omitted here → defaulted false → tournament play earned nothing on
        // the ladder while runs/MVP (ungated) still accrued (the split bug).
        // Forward-only: existing fixtures are untouched (never rewrite settled ELO).
        is_ranked: true,
        // N-R7-87: the stage from the whole bracket — a qualifying draw (capped rounds) has no final, so its last round isn't one.
        ...(base.stageDefaults ? base.stageDefaults(knockoutStage(r, fullRounds)) : (base.fixtureDefaults ?? {})),
        ...(rowExtra ? rowExtra(r, m, roundsCount) : {}), // Stage 11 · PB4
      });
    }
    all.push(...rows);
    // BUILD 4.12: the third-place match sits in the final's round, flagged, with
    // no next match; the semi-final losers fill it (advanceTournamentWinner).
    if (r === roundsCount && withThird) {
      const slot = slotFor(r, 0);
      all.push({
        id: randomUUID(),
        sport_id: base.sport_id,
        tournament_id: base.tournament_id,
        team_a_id: null,
        team_b_id: null,
        team_a_name: 'TBD',
        team_b_name: 'TBD',
        scheduled_at: slot?.scheduled_at ?? base.fallbackStartIso,
        ground_label: slot?.ground_label ?? null,
        venue: base.venue,
        city_id: base.city_id,
        status: 'scheduled',
        score_summary: {},
        created_by: base.created_by,
        round: r,
        match_no: 1,
        next_match_id: null,
        next_slot: null,
        third_place: true,
        is_ranked: true,
        ...(base.stageDefaults ? base.stageDefaults('qf') : (base.fixtureDefaults ?? {})), // gap 4: played with the semi-finals
        ...(rowExtra ? rowExtra(r, 1, roundsCount) : {}), // Stage 13 · CR9: the Swiss knockout's mark
      });
    }
  }
  if (!collect) await insertDrawRows(all); // decision 2: the whole bracket, or nothing

  const byeMatchIds: string[] = [];
  const byeWinner: Record<string, string> = {}; // closing check B1: each bye's player, from the draw itself
  for (let m = 0; m < round1.length; m++) {
    const { a, b } = round1[m];
    if (!!a?.id !== !!b?.id) { byeMatchIds.push(created[`1:${m}`]); byeWinner[created[`1:${m}`]] = (a?.id ?? b?.id) as string; }
  }
  return { byeMatchIds, byeWinner };
}

/**
 * Stage 11 · PB4 · a double-elimination draw (utils/doubleElim): the reset
 * final, the final and the back draw first (top down, so each knows where its
 * winner goes), then the main draw with each match's loser link and the main
 * final leading to the final's A slot. Back-draw places a bye leaves empty are
 * filled with "BYE" as the main draw's byes resolve (advanceDoubleElim).
 * Back-draw, final and reset times follow the main final, a round's gap apart;
 * their courts are the organiser's to set (the fixture editor).
 */
async function insertDoubleElim(
  base: BracketBase,
  round1: Array<{ a: TeamSlot | null; b: TeamSlot | null }>,
  slotFor: (round: number, matchNo: number) => { scheduled_at: string; ground_label: string } | undefined,
  byes?: Map<string, 'bye' | 'empty'>,
  /** Decision 2: the rows are added here (groups + knockout write them together); none → written here, in one statement. */
  collect: Array<Record<string, unknown>> | null = null,
): Promise<{ byeMatchIds: string[]; byeWinner: Record<string, string> }> {
  const all: Array<Record<string, unknown>> = collect ?? [];
  const k = Math.max(1, Math.round(Math.log2(round1.length * 2)));
  // The back draw, the final and the reset follow the main draw: each back round
  // a round's gap after the main final's slot (courts left to the organiser).
  const finalAt = slotFor(k, 0)?.scheduled_at; const firstAt = slotFor(1, 0)?.scheduled_at;
  const gap = finalAt && firstAt && k > 1 ? (Date.parse(finalAt) - Date.parse(firstAt)) / (k - 1) : 0;
  const after = (steps: number): string => (finalAt && gap > 0 ? new Date(Date.parse(finalAt) + steps * gap).toISOString() : base.fallbackStartIso);
  // N-R7-253: when the schedule holds the back draw, the final and the reset
  // (deScheduleShape), each takes its own court and time in the day hours.
  const deSlotOwn = (round: number, matchNo: number, bracket: 'back' | 'final' | 'reset') => slotFor(scheduleRound(k, bracket, round), bracket === 'back' ? matchNo : 0);
  // N-R7-259: a back-draw bye (or an empty place) has no slot of its own: it is dated with the first
  // played back-draw match from its round on, and has no court.
  const counts0 = backRounds(k);
  const byeSlotFrom = (round: number): { scheduled_at: string; ground_label: null } | undefined => {
    for (let r = round; r <= counts0.length; r++) {
      const ts = Array.from({ length: counts0[r - 1]! }, (_, m) => (byes?.has(`${r}:${m}`) ? undefined : deSlotOwn(r, m, 'back')?.scheduled_at)).filter((x): x is string => !!x).sort();
      if (ts[0]) return { scheduled_at: ts[0], ground_label: null };
    }
    const f = deSlotOwn(0, 0, 'final'); return f ? { scheduled_at: f.scheduled_at, ground_label: null } : undefined;
  };
  const deSlot = (round: number, matchNo: number, bracket: 'back' | 'final' | 'reset') => (bracket === 'back' && byes?.has(`${round}:${matchNo}`) ? byeSlotFrom(round) : deSlotOwn(round, matchNo, bracket));
  const shell = (round: number, matchNo: number, bracket: 'back' | 'final' | 'reset', stage: Stage, next: { id: string; slot: 'A' | 'B' } | null) => ({
    sport_id: base.sport_id, tournament_id: base.tournament_id, team_a_id: null, team_b_id: null, team_a_name: 'TBD', team_b_name: 'TBD',
    scheduled_at: deSlot(round, matchNo, bracket)?.scheduled_at ?? after(bracket === 'back' ? round : bracket === 'final' ? 2 * (k - 1) + 1 : 2 * (k - 1) + 2), ground_label: deSlot(round, matchNo, bracket)?.ground_label ?? null, venue: base.venue, city_id: base.city_id, status: 'scheduled', score_summary: {},
    created_by: base.created_by, round, match_no: matchNo, next_match_id: next?.id ?? null, next_slot: next?.slot ?? null, is_ranked: true, bracket,
    ...(base.stageDefaults ? base.stageDefaults(stage) : (base.fixtureDefaults ?? {})),
  });
  // decision 2: each game's id made here; the whole draw is written in one statement (below)
  const one = (row: Record<string, unknown>): string => { const rowId = randomUUID(); all.push({ id: rowId, ...row }); return rowId; };
  one(shell(k + 2, 0, 'reset', 'final', null));
  const finalId = one(shell(k + 1, 0, 'final', 'final', null));
  const back: Record<string, string> = {}; // `${round}:${matchNo}` → id
  const counts = backRounds(k);
  for (let r = counts.length; r >= 1; r--) {
    const rows = Array.from({ length: counts[r - 1]! }, (_, m) => {
      const nx = backNext(k, r, m);
      const next = nx.bracket === 'final' ? { id: finalId, slot: nx.slot } : { id: back[`${nx.round}:${nx.matchNo}`]!, slot: nx.slot };
      return shell(r, m, 'back', r === counts.length ? 'qf' : 'knockout', next);
    });
    rows.forEach((row, m) => { back[`${r}:${m}`] = one(row); });
  }
  const out = await insertSingleElim(base, round1, slotFor, false, null, (r, m, roundsCount) => {
    const t = loserTarget(k, r, m);
    const loserId = t.bracket === 'final' ? finalId : back[`${t.round}:${t.matchNo}`];
    return {
      loser_next_match_id: loserId ?? null, loser_next_slot: loserId ? t.slot : null,
      // N-R7-S171: the main draw's last match isn't the final (the Final and the Reset are): it plays the
      // rounds before the final, as the back-draw final does, not the final stage's rules.
      ...(r === roundsCount ? { next_match_id: finalId, next_slot: 'A', ...(base.stageDefaults ? base.stageDefaults('qf') : {}) } : {}),
    };
  }, all);
  if (!collect) await insertDrawRows(all); // decision 2: the whole double-elimination draw, or nothing
  return out;
}

/**
 * Stage 11 · PB4 · a decided match of a double-elimination draw: its loser drops
 * into the back draw (a main-draw match), its winner moves on; a slot a bye
 * left empty reads "BYE", and a match with one team and a BYE goes to that
 * team without play (two BYEs: it isn't played, and its BYE moves on). The
 * final: the main-draw side wins it — champion, the reset isn't needed
 * (cancelled); the back-draw side wins — both have lost once, the reset final
 * is filled. The reset crowns its winner. A withdrawn team drops in as a BYE.
 */
type DeRow = { id: string; tournament_id: string; winner_team_id: string | null; next_match_id: string | null; next_slot: string | null; team_a_id: string | null; team_b_id: string | null; team_a_name: string | null; team_b_name: string | null; bracket?: string | null; loser_next_match_id?: string | null; loser_next_slot?: string | null };
async function advanceDoubleElim(m: DeRow, strict = false): Promise<void> {
  const winnerId = m.winner_team_id;
  const nameOf = (id: string | null) => (id && id === m.team_a_id ? m.team_a_name : id && id === m.team_b_id ? m.team_b_name : null);
  const loserId = winnerId === m.team_a_id ? m.team_b_id : winnerId === m.team_b_id ? m.team_a_id : null;
  if (m.bracket === 'final') {
    const { data: reset } = await supabase.from('matches').select('id, status').eq('tournament_id', m.tournament_id).eq('bracket', 'reset').maybeSingle();
    if (winnerId && winnerId === m.team_a_id) {
      // The main draw's winner hadn't lost: the champion. The reset isn't played.
      if (reset && (reset as { status: string }).status === 'scheduled') await supabase.from('matches').update({ status: 'cancelled' }).eq('id', (reset as { id: string }).id);
      await completeBracketIfDone(m.tournament_id, m);
    } else if (winnerId && reset) {
      // Both have lost once: the reset final, the same sides.
      await supabase.from('matches').update({ team_a_id: m.team_a_id, team_b_id: m.team_b_id, team_a_name: m.team_a_name ?? 'TBD', team_b_name: m.team_b_name ?? 'TBD', status: 'scheduled' })
        .eq('id', (reset as { id: string }).id).in('status', ['scheduled', 'cancelled']);
    }
    return;
  }
  if (m.bracket === 'reset') { if (winnerId) await completeBracketIfDone(m.tournament_id, m); return; }
  if (!winnerId) return;
  if (m.loser_next_match_id && m.loser_next_slot) {
    const gone = loserId ? await withdrawnTeamIds(m.tournament_id) : [];
    const drop = loserId && !gone.includes(loserId) ? loserId : null;
    await placeDeTeam(m.loser_next_match_id, m.loser_next_slot as 'A' | 'B', drop, drop ? nameOf(drop) : null, strict);
  }
  if (m.next_match_id && m.next_slot) await placeDeTeam(m.next_match_id, m.next_slot as 'A' | 'B', winnerId, nameOf(winnerId), strict);
}

/**
 * Closing check B1 (18 Dec 2026, decision 2) · a bye's move on is part of its draw. In a draw (`strict`: the draw, a
 * Swiss's knockout, the knockout seeded after the groups, the hourly repair) a failed read or write on the way throws, so
 * the draw is taken back whole (or the repair tried again) — never "saved" with a bye left behind. A result recorded
 * later (not strict) moves on as before.
 */
const DRAW_ROW_COLS = 'id, tournament_id, status, team_a_id, team_b_id, team_a_name, team_b_name, next_match_id, next_slot';
async function drawRead<T>(strict: boolean, q: PromiseLike<{ data: T; error: unknown }>, what: string): Promise<T> {
  const { data, error } = await q;
  if (error && strict) throw new ReadFailed(what, error as { message?: string });
  return data;
}
async function drawWrite(strict: boolean, q: PromiseLike<{ error: unknown }>, what: string): Promise<void> {
  const { error } = await q;
  if (error && strict) throw new Error(`${what} wasn’t saved (${(error as { message?: string }).message ?? 'error'}).`);
}

/** Put a team (or, null, a BYE) in a slot of a double-elimination match, then play out a bye there. */
async function placeDeTeam(matchId: string, slot: 'A' | 'B', teamId: string | null, name: string | null, strict = false): Promise<void> {
  const row = await drawRead(strict, supabase.from('matches').select(DRAW_ROW_COLS).eq('id', matchId).maybeSingle(), 'the next match');
  if (!row) return;
  await placeDeTeamInner(row, slot, teamId, name, strict);
  // N-R7-S40: the side already waiting there has withdrawn (it lost once, then withdrew while this
  // opponent wasn't known) — it becomes a BYE, as a withdrawn loser does when it drops in after
  // withdrawing, so the arriving side goes on without play.
  const now = await drawRead(strict, supabase.from('matches').select(DRAW_ROW_COLS).eq('id', matchId).maybeSingle(), 'the next match');
  const tId = (row as { tournament_id?: string | null }).tournament_id;
  const otherSlot: 'A' | 'B' = slot === 'A' ? 'B' : 'A';
  const other = teamId && tId && now && (now as { status: string }).status === 'scheduled' ? (otherSlot === 'B' ? (now as { team_b_id: string | null }).team_b_id : (now as { team_a_id: string | null }).team_a_id) : null;
  if (other && tId) {
    const gone = await drawRead(strict, supabase.from('tournament_entries').select('team_id').eq('tournament_id', tId).eq('team_id', other).eq('status', 'withdrawn').maybeSingle(), 'the waiting side’s entry');
    if (gone) await placeDeTeamInner(now, otherSlot, null, null, strict);
  }
}

async function placeDeTeamInner(row: unknown, slot: 'A' | 'B', teamId: string | null, name: string | null, strict = false): Promise<void> {
  const r = row as { id: string; status: string; team_a_id: string | null; team_b_id: string | null; team_a_name: string | null; team_b_name: string | null; next_match_id: string | null; next_slot: string | null };
  const col = slot === 'A' ? 'a' : 'b';
  const had = r[`team_${col}_id`];
  if (had === teamId && (teamId || r[`team_${col}_name`] === 'BYE')) return;
  if (had && r.status !== 'scheduled') return; // started: frozen (as SC-87)
  await drawWrite(strict, supabase.from('matches').update({ [`team_${col}_id`]: teamId, [`team_${col}_name`]: teamId ? name ?? 'Winner' : 'BYE' }).eq('id', r.id), 'A place in the next match');
  const a = col === 'a' ? teamId : r.team_a_id; const b = col === 'b' ? teamId : r.team_b_id;
  const aBye = col === 'a' ? !teamId : !r.team_a_id && r.team_a_name === 'BYE';
  const bBye = col === 'b' ? !teamId : !r.team_b_id && r.team_b_name === 'BYE';
  if (a && bBye) { await resolveMatchWinner(r.id, a, strict); return; }
  if (b && aBye) { await resolveMatchWinner(r.id, b, strict); return; }
  if (aBye && bBye) {
    // Nobody to play: not played, and the BYE moves on.
    await drawWrite(strict, supabase.from('matches').update({ status: 'cancelled' }).eq('id', r.id).eq('status', 'scheduled'), 'A match of two byes');
    if (r.next_match_id && r.next_slot) await placeDeTeam(r.next_match_id, r.next_slot as 'A' | 'B', null, null, strict);
  }
}

// Mark a bye/decided match completed and propagate its winner forward.
async function resolveMatchWinner(matchId: string, winnerTeamId: string, strict = false): Promise<void> {
  // Decision 2 (Dipak, 17 Dec 2026): a bye not moved on is said (a draw then takes its games back out) — never a draw
  // reported made with its byes still waiting
  const { error } = await supabase.from('matches').update({ status: 'completed', winner_team_id: winnerTeamId }).eq('id', matchId);
  if (error) throw new Error(`The bye wasn’t moved on (${error.message}).`);
  // Closing check B1: and its player into the next match — every read and write on the way checked in a draw
  await advanceTournamentWinner(matchId, { strict });
}

// Propagate a resolved match's winner into its parent fixture slot; complete the
// tournament when the final resolves; seed the KO stage when a group stage ends.
// Idempotent (only fills an empty slot) so it's safe to call from every
// completion path (completeMatch / updateFixtures / updateMatch). SC-23/24.
// SC-86: a tournament may only be crowned/completed once the whole bracket is
// played — no match still scheduled or live. Used by both completion paths
// (auto-complete on final result + manual updateTournament status change) so a
// champion can never be crowned with an unplayed match (phantom champion).
/** BUILD 4.8 · a tournament's settings (for a fixture's walkover), or null. */
export async function tournamentSettingsOf(tournamentId: string | null | undefined): Promise<unknown> {
  if (!tournamentId) return null;
  const { data } = await supabase.from('tournaments').select('settings').eq('id', tournamentId).maybeSingle();
  return (data as { settings?: unknown } | null)?.settings ?? null;
}

/** BUILD 4.1 · whether any fixture has a result (completed, abandoned or given a winner), voided ones aside. */
async function tournamentHasResult(tournamentId: string): Promise<boolean> {
  const count = await mustCount(supabase
    .from('matches').select('id', { count: 'exact', head: true })
    .eq('tournament_id', tournamentId).is('voided_at', null)
    .or('status.in.(completed,abandoned),winner_team_id.not.is.null'), 'the results');
  return (count ?? 0) > 0;
}

async function hasUnplayedFixtures(tournamentId: string): Promise<boolean> {
  const count = await mustCount(supabase
    .from('matches')
    .select('id', { count: 'exact', head: true })
    .eq('tournament_id', tournamentId)
    .in('status', ['scheduled', 'live'])
    // FORMATS (28 Sep): a voided fixture is not going to be played. Counting it
    // kept a round robin whose last fixture was voided "live" forever, with no
    // champion (found on live: P3 FMT Football RR 5).
    .is('voided_at', null), 'the games still to play');
  return (count ?? 0) > 0;
}

// SC-255: crown the champion of a round_robin / league tournament — the STANDINGS
// LEADER, not whoever won the last match. Called from advanceTournamentWinner on
// every RR/league completion; no-ops until the whole schedule is played
// (hasUnplayedFixtures). Uses the SAME rankTeams ladder as the KO qualification
// path (maybeSeedKnockout) and the standings display, so they always agree. The
// team_id terminator in rankTeams guarantees a single deterministic ordered[0]
// even on a genuine tie — so a completed tournament always has a champion, never
// null. Independent of the completing match's winner, so a DRAWN last match still
// crowns the leader (the old crown branch's `if (!winnerId) return` stranded it).
// Idempotent via the .eq('status','live') CAS + read-back (SC-253 pattern) →
// notify exactly once.
/** BUILD 1.6: the points a result earns in this tournament's sport (chess 1 / ½ / 0); BUILD 4.1: its points template when it has one. */
async function tournamentPoints(t: { sport_id?: unknown; settings?: unknown } | null | undefined): Promise<PointsModel> {
  return pointsFor(normSportSlug((await getSport(t?.sport_id as string))?.slug), t?.settings);
}

/**
 * V104 · who won this tournament, by the same rules the automatic crowning
 * uses: the standings leader for round robin / league, otherwise the winner of
 * the final (the bracket match with no next match and no group). Null when
 * there is no decided, unvoided final.
 */
export async function championOf(tournamentId: string): Promise<{ id: string; name: string | null } | null> {
  const t = await mustRead(supabase
    .from('tournaments').select('format, tiebreaker_rules, sport_id, settings').eq('id', tournamentId).maybeSingle(), 'the tournament');
  const fmt = (t as any)?.format;
  // Stage 9 · T16: a ladder's top rung; a box league's top box winner (its latest round).
  if (fmt === 'ladder') {
    const top = (await ladderOrder(tournamentId))[0];
    return top ? { id: top.team_id, name: top.name } : null;
  }
  if (fmt === 'box') {
    const tables = await boxTables(tournamentId, t as { settings?: unknown; tiebreaker_rules?: unknown; sport_id?: string });
    const top = tables[0]?.[0];
    if (!top) return null;
    const { data: tm } = await supabase.from('teams').select('name').eq('id', top).maybeSingle();
    return { id: top, name: (tm as { name?: string } | null)?.name ?? null };
  }
  // Stage 13 · CR9: a Swiss that fed a knockout is won in its final.
  const swissKo = (fmt === 'swiss' && !!settingsOf(t as { settings?: unknown }).swiss?.koDrawn) || playoffsDrawn(t as { format?: string; settings?: unknown }); // P2C-13: so is a league with play-offs
  if (((fmt === 'round_robin' || fmt === 'league') && !swissKo) || (fmt === 'swiss' && !swissKo)) { // BUILD 4.15: a Swiss is won on the table
    // Audit #53: the same teams as the table — approved AND withdrawn (a
    // withdrawn team's played games still count for its opponents); a
    // withdrawn team is never the champion.
    const entries = await allRows(() => supabase
      .from('tournament_entries').select('team_id, status, team:teams!team_id(id, name, short_name)')
      .eq('tournament_id', tournamentId).in('status', ['approved', 'withdrawn']));
    const teamIds = Array.from(new Set((entries ?? []).map((e) => e.team_id as string).filter(Boolean)));
    const gone = new Set((entries ?? []).filter((e) => e.status === 'withdrawn').map((e) => e.team_id as string));
    if (teamIds.length === 0) return null;
    // Oct 2026: every match (a 64-team league has 2016; an unpaged read stops at 1000).
    const matches = await allRows(() => supabase
      .from('matches').select('id, team_a_id, team_b_id, winner_team_id, status, score_summary, overs, round')
      .eq('tournament_id', tournamentId).is('voided_at', null));
    // Badminton gap 6: a withdrawn player's results deleted (BWF GCR), when the tournament says so.
    const tin = tableInputs((t as any)?.settings, teamIds, (matches ?? []) as any[], await withdrawnTeamIds(tournamentId));
    // Stage 8 · F8: fair play and a draw of lots decide a dead heat at the top too.
    const extraFor = await rankExtrasFor((t ?? {}) as { settings?: unknown; tiebreaker_rules?: unknown }, tin.matches as Array<{ id: string }>, tournamentId);
    const detail = rankTeamsDetailed(
      tin.teamIds, tin.matches, ((t as any)?.tiebreaker_rules ?? []) as any[], await tournamentPoints(t as any), extraFor(''),
    );
    const leader = detail.order.find((id) => !gone.has(id));
    if (!leader) return null;
    if (topStillLevel(detail.level, leader, gone)) return null; // N-R7-S143: no champion until the lots are drawn
    const e = (entries ?? []).find((x) => x.team_id === leader);
    return { id: leader, name: ((e?.team as any)?.name as string) ?? null };
  }
  const { data: finals } = await supabase
    .from('matches')
    .select('winner_team_id, team_a_id, team_b_id, team_a_name, team_b_name, round, third_place')
    .eq('tournament_id', tournamentId)
    .is('next_match_id', null)
    .is('group_label', null)
    .or(swissKo ? 'bracket.eq.ko' : 'bracket.is.null,bracket.neq.ko') // Stage 13 · CR9
    // BUILD 1.4: a final decided by a withdrawal walkover is abandoned WITH a
    // winner — it still crowns.
    .in('status', ['completed', 'abandoned'])
    .is('voided_at', null)
    .not('winner_team_id', 'is', null)
    .order('round', { ascending: false })
    .limit(3);
  // BUILD 4.12: the third-place match has no next match either — it never crowns.
  const f = (finals ?? []).find((r) => !(r as { third_place?: boolean }).third_place);
  if (!f?.winner_team_id) return null;
  const name = f.winner_team_id === f.team_a_id ? f.team_a_name : f.winner_team_id === f.team_b_id ? f.team_b_name : null;
  return { id: f.winner_team_id as string, name: (name as string) ?? null };
}

/**
 * Decision 27 Sep 2026: voiding a final clears the champion — the tournament
 * then reads "No champion · the final was voided"; restoring the final crowns
 * the winner again. Called after a match's voided_at changes. Only a completed
 * bracket tournament's final matters: championOf already ignores voided
 * matches, so re-deriving it gives the right answer both ways. League /
 * round-robin standings are out of scope here (no single final).
 */
export async function recrownAfterVoidChange(matchId: string): Promise<void> {
  try {
    const { data: m } = await supabase
      .from('matches').select('tournament_id, next_match_id, group_label, bracket').eq('id', matchId).maybeSingle();
    if (!m?.tournament_id) return;
    const { data: t } = await supabase
      .from('tournaments').select('status, format, champion_team_id').eq('id', m.tournament_id).maybeSingle();
    if (!t) return;
    // FORMATS (28 Sep): voiding the last fixture still to play finishes that
    // stage, but only a completed result used to move a competition on. So a
    // round robin or league whose remaining fixture was voided never crowned,
    // and a group stage never seeded its knockout. Both checks wait for every
    // unvoided fixture, so they're no-ops until the void really was the last.
    if (t.status === 'upcoming' || t.status === 'live') {
      if (m.group_label) await maybeSeedKnockout(m.tournament_id as string);
      else if ((t.format === 'league' || t.format === 'round_robin') && (m as { bracket?: string | null }).bracket !== 'ko') await crownLeagueChampion(m.tournament_id as string); // P2C-13: not its play-offs
      else if (t.format === 'swiss' && (m as { bracket?: string | null }).bracket !== 'ko') await swissAfterResult(m.tournament_id as string); // BUILD 4.15 · Stage 13 · CR9: not its knockout
      // Audit #75: a voided (or restored) ladder challenge puts the ladder right; a box waits for its next round.
      else if (t.format === 'ladder') await ladderAfterResult({ id: matchId, tournament_id: m.tournament_id as string, team_a_id: null, team_b_id: null, winner_team_id: null });
      else if (t.format === 'box') { /* nothing moves until the organiser's next round */ }
      // BUILD 4.12: voiding the third-place match (or the final) can leave the
      // bracket finished — complete it then, as a completion would.
      else if (!m.next_match_id) await completeBracketIfDone(m.tournament_id as string);
      return;
    }
    // E64 decisions L3 DC-1: a completed tournament's results changed (a match voided, restored or cancelled):
    // its stored computed awards are worked out again, whatever kind of match it was.
    if (t.status === 'completed') await storeAwardsAtCompletion(m.tournament_id as string);
    if (m.next_match_id || m.group_label) return;
    if (t.status !== 'completed') return;
    if (((t.format === 'league' || t.format === 'round_robin') || t.format === 'swiss') && (m as { bracket?: string | null }).bracket !== 'ko') return; // P2C-13: a league's play-off match re-crowns as a bracket
    const champ = await championOf(m.tournament_id as string);
    const next = champ?.id ?? null;
    if (next === (t.champion_team_id ?? null)) return;
    await supabase.from('tournaments').update({ champion_team_id: next }).eq('id', m.tournament_id);
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error('[tournaments] recrown after void failed', matchId, e instanceof Error ? e.message : e);
  }
}

/** Badminton gap 6: the teams withdrawn from this tournament (their results may be deleted from tables). */
async function withdrawnTeamIds(tournamentId: string): Promise<string[]> {
  const data = await allRows(() => supabase.from('tournament_entries').select('team_id').eq('tournament_id', tournamentId).eq('status', 'withdrawn'));
  return ((data ?? []) as Array<{ team_id: string }>).map((e) => e.team_id);
}

/** N-R7-S143: the leader is in a cluster still level on every tie-break (no draw of lots yet) with another team still in. */
export function topStillLevel(level: string[][], leader: string, gone: Set<string>): boolean {
  return level.some((cl) => cl.includes(leader) && cl.filter((id) => !gone.has(id)).length > 1);
}

export async function crownLeagueChampion(tournamentId: string): Promise<void> {
  if (await hasUnplayedFixtures(tournamentId)) return;
  // Audit #53: the table's teams (approved AND withdrawn — a withdrawn team's
  // played games still count for its opponents); never crown a withdrawn team.
  const entries = await allRows(() => supabase
    .from('tournament_entries')
    .select('team_id, status, team:teams!team_id(id, name, short_name)')
    .eq('tournament_id', tournamentId)
    .in('status', ['approved', 'withdrawn']));
  const teamIds = Array.from(new Set((entries ?? []).map((e) => e.team_id).filter(Boolean)));
  const goneIds = new Set((entries ?? []).filter((e) => e.status === 'withdrawn').map((e) => e.team_id as string));
  if (teamIds.length === 0) return;
  const nameOf: Record<string, string> = {};
  for (const e of entries ?? []) nameOf[e.team_id as string] = (e.team as any)?.name ?? 'Team';

  const matches = await allRows(() => supabase
    .from('matches')
    .select('id, team_a_id, team_b_id, winner_team_id, status, score_summary, overs, round')
    .eq('tournament_id', tournamentId)
    .is('voided_at', null)); // SC-424: a voided fixture is not a played fixture · Oct 2026: every row
  const trow = await mustRead(supabase
    .from('tournaments').select('tiebreaker_rules, sport_id, settings, format').eq('id', tournamentId).maybeSingle(), 'the tournament\u2019s rules');
  const tiebreakerRules = ((trow as any)?.tiebreaker_rules ?? []) as any[];
  const pts = await tournamentPoints(trow as any);
  // P2C-13: once its play-offs are drawn, a league is won in the Final (completeBracketIfDone).
  if (playoffsDrawn(trow as { format?: string; settings?: unknown })) return;

  // N-R7-202 (SP-CRM-136): nothing counted (every fixture a no-result: abandoned with no winner) —
  // the table is all 0 and the team-id terminator would crown someone. No champion; the league stays
  // live until a fixture counts (deciding the abandoned one crowns as before).
  const counts = (matches ?? []).some((x: any) => x.status === 'completed' || (x.status === 'abandoned' && x.winner_team_id));
  if (!counts) return;
  const tin = tableInputs((trow as any)?.settings, teamIds as string[], (matches ?? []) as any[], await withdrawnTeamIds(tournamentId)); // gap 6
  const detail = rankTeamsDetailed(tin.teamIds, tin.matches, tiebreakerRules, pts, (await rankExtrasFor((trow ?? {}) as { settings?: unknown; tiebreaker_rules?: unknown }, tin.matches as Array<{ id: string }>, tournamentId))('')); // Stage 8 · F8
  const championId = detail.order.find((id) => !goneIds.has(id));
  if (!championId) return;
  // N-R7-S143 (SIDE-A1-1): the top place still level on every tie-break waits for the organiser's
  // draw of lots — the team-id order the table shows "until lots are drawn" isn't a result. The
  // league stays live; recording the lots (setLots) crowns it.
  if (topStillLevel(detail.level, championId, goneIds)) return;
  // P2C-13 (Dipak, 1 Dec 2026): a league with IPL play-offs draws them from its top 4 (4 teams still in or more);
  // a place in the top 4 still level on every tie-break waits for the organiser's draw of lots.
  if (playoffsOn(trow as { format?: string; settings?: unknown })) {
    const live = detail.order.filter((id) => !goneIds.has(id));
    if (live.length >= 4) {
      const top4 = live.slice(0, 4);
      if (detail.level.some((cl) => { const c = cl.filter((id) => !goneIds.has(id)); return c.length > 1 && c.some((id) => top4.includes(id)); })) return;
      await seedPlayoffs(tournamentId, top4, nameOf);
      return;
    }
  }

  const { data: crowned } = await supabase
    .from('tournaments')
    .update({ status: 'completed', champion_team_id: championId, updated_at: new Date().toISOString() })
    .eq('id', tournamentId)
    // B08-F7: a draw made before the start date leaves the tournament
    // `upcoming` (F-52); results recorded then must still crown it.
    .in('status', ['upcoming', 'live'])
    .select('id, name')
    .maybeSingle();
  if (crowned) {
    await notifyTournamentChampion(tournamentId, championId, nameOf[championId] ?? null, crowned.name ?? null);
    await refreshParentOf(tournamentId); // badminton gap 1
    await storeAwardsAtCompletion(tournamentId); // E64 decisions D-29.4
  }
}

/**
 * BUILD 4.15 · a Swiss round's match rows: white is side A. A bye is a
 * completed one-player match, marked `bye`, worth a win — the table counts it
 * (standings.ts), and older apps list it like a knockout bye.
 */
function swissRoundRows(
  round: SwissRound, roundNo: number, nameOf: Map<string, string>,
  base: { sport_id: unknown; tournament_id: string; venue: unknown; city_id: unknown; created_by: string; fixtureDefaults: Record<string, unknown> },
  // Stage 12 · CH2: byes asked for this round (half / zero / absent), and late entrants' missed rounds.
  extra: { requested?: Array<{ team: string; kind: SwissByeKind }>; late?: Array<{ team: string; round: number; kind: 'half' | 'zero' }> } = {},
): any[] {
  const rows: any[] = round.pairs.map((p, i) => ({
    sport_id: base.sport_id, tournament_id: base.tournament_id,
    team_a_id: p.white, team_b_id: p.black,
    team_a_name: nameOf.get(p.white) ?? 'Player', team_b_name: nameOf.get(p.black) ?? 'Player',
    venue: base.venue, city_id: base.city_id, status: 'scheduled', score_summary: {}, created_by: base.created_by,
    round: roundNo, match_no: i, is_ranked: true, ...base.fixtureDefaults,
  }));
  if (round.bye) {
    rows.push({
      sport_id: base.sport_id, tournament_id: base.tournament_id,
      team_a_id: round.bye, team_b_id: null,
      team_a_name: nameOf.get(round.bye) ?? 'Player', team_b_name: 'BYE',
      venue: base.venue, city_id: base.city_id, status: 'completed', winner_team_id: round.bye,
      score_summary: { bye: true, A: { score: 1 }, B: { score: 0 }, result: `${nameOf.get(round.bye) ?? 'Player'} has a bye (a win)` },
      created_by: base.created_by, round: roundNo, match_no: round.pairs.length, is_ranked: false, ...base.fixtureDefaults,
    });
  }
  // Stage 12 · CH2: a bye asked for — half a point, none, or absent (none) — and a late entrant's missed rounds.
  const byeRow = (team: string, r: number, kind: 'half' | 'zero', words: string, more: Record<string, unknown>) => ({
    sport_id: base.sport_id, tournament_id: base.tournament_id,
    team_a_id: team, team_b_id: null, team_a_name: nameOf.get(team) ?? 'Player', team_b_name: 'BYE',
    venue: base.venue, city_id: base.city_id, status: 'completed', winner_team_id: null,
    score_summary: { bye: true, bye_kind: kind, ...more, A: { score: kind === 'half' ? 0.5 : 0 }, B: { score: 0 }, result: words },
    created_by: base.created_by, round: r, match_no: 900 + rows.length, is_ranked: false, ...base.fixtureDefaults,
  });
  for (const q of extra.requested ?? []) {
    const nm = nameOf.get(q.team) ?? 'Player';
    rows.push(q.kind === 'half' ? byeRow(q.team, roundNo, 'half', `${nm} takes a half-point bye`, { requested: true })
      : q.kind === 'absent' ? byeRow(q.team, roundNo, 'zero', `${nm} is absent this round (no points)`, { requested: true, absent: true })
        : byeRow(q.team, roundNo, 'zero', `${nm} takes a zero-point bye`, { requested: true }));
  }
  for (const l of extra.late ?? []) {
    const nm = nameOf.get(l.team) ?? 'Player';
    rows.push(byeRow(l.team, l.round, l.kind, `${nm} joined late (round ${l.round}: ${l.kind === 'half' ? 'half a point' : 'no points'})`, { late: true }));
  }
  return rows;
}

/** Stage 12 · CH2 · a bye a player asks for (or the arbiter records): half a point, none, or absent (none). */
export type SwissByeKind = 'half' | 'zero' | 'absent';

/**
 * Stage 12 · CH2 · everything a Swiss round is paired from: the tournament, its
 * entries in pairing-number order (fixed at the draw, late entrants after),
 * every result so far, and who asked for a bye.
 */
/** The order late entrants are numbered in (after the draw's numbers): the seeding's, as the desk pairs them. */
export function swissLateOrder<T extends { team_id: string; seed?: number | null; entered_at?: string | null }>(settings: { seeding?: string | null }, late: T[]): string[] {
  return drawOrder(late as never[], settings.seeding === 'random' ? null : settings.seeding === 'rating' ? 'manual' : (settings.seeding ?? null) as never).map((e) => (e as T).team_id);
}

export async function swissContext(tournamentId: string) {
  const { data: t } = await supabase
    .from('tournaments').select('id, name, sport_id, venue, city_id, created_by, settings, tiebreaker_rules, match_rules, match_duration_minutes, buffer_minutes, format, entry_kind, daily_start_time, daily_end_time, ground_count')
    .eq('id', tournamentId).maybeSingle();
  if (!t) return null;
  const settings = settingsOf(t as { settings?: unknown });
  const sw = settings.swiss;
  if (!sw) return null;
  const entries = (await allRows(() => supabase
    .from('tournament_entries').select('team_id, seed, entered_at, club, team:teams!team_id(id, name, short_name)')
    .eq('tournament_id', tournamentId).eq('status', 'approved'))) as Array<{ team_id: string; seed?: number | null; entered_at?: string | null; club?: string | null; team?: { name?: string } | null }>;
  // Pairing numbers: fixed at the draw (settings.swiss.tpn); late entrants after, by the seeding.
  const fixed = (sw.tpn ?? []).filter((id) => entries.some((e) => e.team_id === id));
  // BD-7: a rating draw's order is its written seeds (late entrants have none: entry time)
  const rest = swissLateOrder(settings, entries.filter((e) => !fixed.includes(e.team_id)));
  const ids = [...fixed, ...rest];
  const nameOf = new Map(entries.map((e) => [e.team_id, e.team?.name ?? 'Player']));
  const clubOfTeam = new Map(entries.map((e) => [e.team_id, e.club?.trim() || null]));
  const ms = ((await allRows(() => supabase
    // Stage 13 · CR9: the Swiss rounds only (not the knockout after them).
    .from('matches').select('id, team_a_id, team_b_id, winner_team_id, status, score_summary, scheduled_at, overs, round, match_no')
    .eq('tournament_id', tournamentId).is('voided_at', null).is('bracket', null))) ?? []) as Array<{ id: string; team_a_id: string | null; team_b_id: string | null; winner_team_id: string | null; status: string; score_summary: any; scheduled_at: string | null; round: number | null; match_no?: number | null }>;
  // N-R7-125: allRows pages by id, so put the games back in board order (round, then match_no):
  // the desk's current boards are read straight off this list.
  ms.sort((a, b) => (Number(a.round ?? 0) - Number(b.round ?? 0)) || (Number(a.match_no ?? Number.MAX_SAFE_INTEGER) - Number(b.match_no ?? Number.MAX_SAFE_INTEGER)));
  const pts = await tournamentPoints(t as any);
  const slug = normSportSlug((await getSport(t.sport_id as string))?.slug);
  // Audit #58: scores and pairing history count a withdrawn player's games too
  // (their opponents earned those points); only `ids` are paired.
  const gone = (await withdrawnTeamIds(tournamentId)).filter((id) => !ids.includes(id));
  const scoreIds = [...ids, ...gone];
  return { t, settings, sw, ids, scoreIds, nameOf, clubOf: (id: string) => clubOfTeam.get(id) ?? null, ms, pts, slug, colours: slug === 'chess' };
}

/**
 * Stage 12 · CH2 · pair round `roundNo` the FIDE way (utils/swissDutch): the
 * byes asked for and late entrants' missed rounds first, then everyone else.
 */
/** Stage 12 · CH2: late entrants' missed rounds before `roundNo` (0 or ½ each), and the rows they score as. */
export function swissLateRounds(ctx: NonNullable<Awaited<ReturnType<typeof swissContext>>>, roundNo: number) {
  const playedRounds = new Map<string, Set<number>>();
  for (const m of ctx.ms) for (const id of [m.team_a_id, m.team_b_id]) if (id && m.round != null) (playedRounds.get(id) ?? playedRounds.set(id, new Set()).get(id)!).add(Number(m.round));
  const late = roundNo > 1 ? ctx.ids.flatMap((id) => {
    const had = playedRounds.get(id) ?? new Set<number>();
    return Array.from({ length: roundNo - 1 }, (_, i) => i + 1).filter((r) => !had.has(r)).map((r) => ({ team: id, round: r, kind: (ctx.sw.lateEntry === 'half' ? 'half' : 'zero') as 'half' | 'zero' }));
  }) : [];
  const virtual: GMatchRow[] = late.map((l) => ({ team_a_id: l.team, team_b_id: null, winner_team_id: null, status: 'completed', round: l.round, score_summary: { bye: true, bye_kind: l.kind } }));
  return { late, virtual };
}

export function swissPairRound(ctx: NonNullable<Awaited<ReturnType<typeof swissContext>>>, roundNo: number) {
  const reqs = ctx.sw.requests ?? {};
  const requested = ctx.ids.flatMap((id) => { const k = reqs[id]?.[String(roundNo)]; return k ? [{ team: id, kind: k as SwissByeKind }] : []; });
  const playedRounds = new Map<string, Set<number>>();
  for (const m of ctx.ms) for (const id of [m.team_a_id, m.team_b_id]) if (id && m.round != null) (playedRounds.get(id) ?? playedRounds.set(id, new Set()).get(id)!).add(Number(m.round));
  // A late entrant: approved after the draw, nothing in the rounds before this one.
  const late = roundNo > 1 ? ctx.ids.flatMap((id) => {
    const had = playedRounds.get(id) ?? new Set<number>();
    return Array.from({ length: roundNo - 1 }, (_, i) => i + 1).filter((r) => !had.has(r)).map((r) => ({ team: id, round: r, kind: (ctx.sw.lateEntry === 'half' ? 'half' : 'zero') as 'half' | 'zero' }));
  }) : [];
  const virtual: GMatchRow[] = late.map((l) => ({ team_a_id: l.team, team_b_id: null, winner_team_id: null, status: 'completed', round: l.round, score_summary: { bye: true, bye_kind: l.kind } }));
  const all = [...(ctx.ms as GMatchRow[]), ...virtual];
  const pool = ctx.ids.filter((id) => !requested.some((q) => q.team === id));
  if (roundNo === 1) return { round: dutchFirstRound(pool, ctx.colours), requested, late };
  const upTo = (r: number) => computeStats(ctx.scoreIds, all.filter((m) => Number(m.round ?? 0) <= r) as never[], undefined, ctx.pts); // audit #58
  const cache = new Map<number, ReturnType<typeof upTo>>();
  const pointsAfter = (r: number) => (cache.get(r) ?? cache.set(r, upTo(r)).get(r)!);
  const before = pointsAfter(roundNo - 1);
  const history = dutchHistory(ctx.scoreIds, all.map((m) => ({ // audit #58
    round: Number(m.round ?? 0), white: m.team_a_id, black: m.team_b_id, bye: m.score_summary?.bye === true,
    byeKind: m.score_summary?.bye_kind ?? null, forfeit: m.score_summary?.walkover === true || (m.status === 'abandoned' && !!m.winner_team_id), winner: m.winner_team_id,
  })), (id, r) => pointsAfter(r - 1).get(id)?.points ?? 0);
  const round = dutchRound({
    players: pool, tpn: new Map(ctx.ids.map((id, i) => [id, i + 1])), points: new Map(pool.map((id) => [id, before.get(id)?.points ?? 0])),
    history, colours: ctx.colours, lastRound: roundNo === ctx.sw.rounds, winPoints: ctx.pts.win, roundsPlayed: roundNo - 1,
    ...(ctx.settings.separateClubs ? { clubOf: ctx.clubOf } : {}),
  });
  return { round, requested, late };
}
type GMatchRow = { team_a_id: string | null; team_b_id: string | null; winner_team_id: string | null; status: string; round: number | null; score_summary: any };

/**
 * N-R7-S106: a round drafted for the arbiter ('check each round') that holds a player who is no
 * longer an approved entry (withdrawn or rejected after the draft was made) is paired again, so
 * Publish never seats them. A draft of approved players only is left exactly as it is (swaps kept).
 */
export async function swissRepairDraft(ctx: NonNullable<Awaited<ReturnType<typeof swissContext>>>, tournamentId: string) {
  const d = ctx.sw.draft;
  if (!d) return ctx;
  const seated = [...d.pairs.flatMap((p) => [p.white, p.black]), ...(d.bye ? [d.bye] : [])];
  // CH-020 (a): round 1 waiting unpublished — a player approved meanwhile (not on a requested bye) is paired in it too,
  // as nobody has seen it yet (a later round's draft keeps the old rule: they come in from the next round).
  const unseated = d.round === 1 && ctx.ids.some((id) => !seated.includes(id) && !ctx.sw.requests?.[id]?.['1']);
  if (seated.every((id) => ctx.ids.includes(id)) && !unseated) return ctx;
  const again = swissPairRound(ctx, d.round);
  const sw = { ...ctx.sw, draft: { round: d.round, pairs: again.round.pairs, bye: again.round.bye } };
  // E64 final L3 FC-S2: the settings as stored now, with this draft (a settings write never drops another's key).
  const w = await writeSettings(tournamentId, (cur) => ({ ...cur, swiss: sw }), {
    columns: { updated_at: new Date().toISOString() }, narrow: (q) => sameSwissFence(q.eq('settings->swiss->draft->>round', String(d.round)), ctx.sw), // round 2: not over a correction's save
  });
  const settings = w.ok ? w.settings : { ...ctx.settings, swiss: sw };
  return { ...ctx, settings, sw };
}

/**
 * Stage 12 · CH2 · write a paired round (and its byes) as match rows, timed after the round before. A4 sibling (board
 * audit, 17 Dec 2026): false when the rows could not be written (the caller puts the round back), true otherwise.
 */
export async function swissInsertRound(ctx: NonNullable<Awaited<ReturnType<typeof swissContext>>>, roundNo: number, paired: ReturnType<typeof swissPairRound>): Promise<boolean> {
  const rules = stageRules(ctx.slug, (ctx.t as { match_rules?: unknown }).match_rules ?? null, 'group');
  const legacy = legacyFromRules(ctx.slug, rules);
  const rows = swissRoundRows(paired.round, roundNo, ctx.nameOf, {
    sport_id: ctx.t.sport_id, tournament_id: ctx.t.id as string, venue: ctx.t.venue ?? null, city_id: ctx.t.city_id ?? null,
    created_by: ctx.t.created_by as string, fixtureDefaults: { format: legacy.format, rules },
  }, { requested: paired.requested, late: paired.late });
  const lastAt = Math.max(...ctx.ms.map((m) => (m.scheduled_at ? Date.parse(m.scheduled_at) : 0)), Date.now());
  const gap = (Number((ctx.t as any).match_duration_minutes ?? 60) + Number((ctx.t as any).buffer_minutes ?? 10)) * 60000;
  // Audit #77: inside the day's hours (IST) — not at night; past them, the next morning.
  const at = withinPlayingHours(lastAt + gap, buildTournamentScheduleConfig(ctx.t, ymd(new Date(lastAt + gap)), undefined, ctx.slug));
  for (const r of rows) r.scheduled_at = new Date(at).toISOString();
  if (rows.length) {
    const { error } = await supabase.from('matches').insert(rows).select('id');
    if (error) return false;
  }
  // Stage 12 follow-up: requests still waiting for this round can't be met now (once it is written).
  await declineStaleByeRequests(ctx.t.id as string, roundNo).catch(() => 0);
  return true;
}

/**
 * CH-020 (a) (Dipak, 16 Dec 2026) · round 1 of a checked Swiss, published from the Pairings desk: its rows exactly as
 * the draw would have written them — the draw's rules ('group' stage), the tournament's schedule from its start date
 * (its day hours, courts and the courts / players its sibling events hold), a bye at the first board's time. Built
 * before the round is claimed, so a schedule that no longer fits refuses the publish and changes nothing.
 */
export async function swissFirstRoundRows(ctx: NonNullable<Awaited<ReturnType<typeof swissContext>>>, paired: ReturnType<typeof swissPairRound>): Promise<{ ok: true; rows: any[] } | { ok: false; error: string }> {
  const id = ctx.t.id as string;
  const { data: t } = await supabase.from('tournaments')
    .select('id, sport_id, venue, city_id, start_date, end_date, created_by, daily_start_time, daily_end_time, match_duration_minutes, buffer_minutes, ground_count, ground_names, match_rules, settings, parent_id, entry_kind')
    .eq('id', id).maybeSingle();
  if (!t) return { ok: false, error: 'Tournament not found' };
  const startDateYmd = ((t as { start_date?: string | null }).start_date ?? ymd()) as string;
  const fallbackStartIso = new Date(`${startDateYmd}T00:00:00.000Z`).toISOString();
  const schedCfg = buildTournamentScheduleConfig(t as never, startDateYmd, await loadDayWindows(id), await sportSlugOf((t as { sport_id: string }).sport_id));
  const shared = await sharedScheduleFor(t as { id: string; parent_id?: string | null }, ctx.ids, startDateYmd, schedCfg.durationMin);
  if (shared) Object.assign(schedCfg, shared);
  const rules = fixtureRulesFor(ctx.slug, (t as { match_rules?: unknown }).match_rules ?? null, 'group', (t as { entry_kind?: string }).entry_kind);
  const legacy = legacyFromRules(ctx.slug, rules);
  const fixtureDefaults = { format: legacy.format, ...(ctx.slug === 'cricket' ? { overs: legacy.overs } : {}), rules };
  const rows = swissRoundRows(paired.round, 1, ctx.nameOf, {
    sport_id: (t as { sport_id: unknown }).sport_id, tournament_id: id, venue: (t as { venue?: unknown }).venue ?? null, city_id: (t as { city_id?: unknown }).city_id ?? null,
    created_by: (t as { created_by: string }).created_by, fixtureDefaults,
  }, { requested: paired.requested });
  const sched = applyScheduleToRows(rows.filter((r) => !r.score_summary?.bye), schedCfg, fallbackStartIso);
  if (!sched.ok) return { ok: false, error: sched.error };
  for (const r of rows) if (r.score_summary?.bye) r.scheduled_at = rows.find((x) => !x.score_summary?.bye)?.scheduled_at ?? fallbackStartIso;
  return { ok: true, rows };
}

/**
 * Stage 13 · CR9 · after the last Swiss round: the top N of the table (by its
 * points and tie-breaks, as the champion would have been picked) play a seeded
 * knockout — 1 v N, 2 v N−1…, byes to the top seeds when N isn't a power of 2,
 * the third-place match when the tournament has one. Its matches are marked
 * bracket 'ko' (migration 140) and play the knockout stages' rules (a 90-minute
 * final…). Drawn once (a CAS on settings.swiss.koDrawn); the final crowns.
 */
/** Board audit round 2 (the A2 race): a Swiss round game still to finish, as this read of the table sees it. */
function swissRoundOpen(ctx: NonNullable<Awaited<ReturnType<typeof swissContext>>>): boolean {
  return ctx.ms.some((m) => m.status === 'scheduled' || m.status === 'live');
}

async function swissSeedKnockout(tournamentId: string): Promise<void> {
  const ctx = await swissContext(tournamentId);
  if (!ctx || ctx.sw.koDrawn || swissRoundOpen(ctx)) return;
  const claim = await writeSettings(tournamentId, (cur) => ({ ...cur, swiss: { ...ctx.sw, koDrawn: true } }), {
    columns: { updated_at: new Date().toISOString() },
    // Board audit round 2 (A2 race): not over a correction's save that began after this pairing read the table.
    narrow: (q) => sameSwissFence(q.is('settings->swiss->koDrawn', null), ctx.sw),
  });
  if (!claim.ok) return;
  // Board audit round 2 · S1 (the A4 class): the claim is put back when the knockout isn't fully written — the games
  // written so far are taken out and "drawn" is cleared, so the next try (a result, the hourly sweep) draws it whole.
  try {
    await swissDrawKnockout(tournamentId, ctx);
  } catch (e) {
    await undoClaimedDraw(tournamentId, (q) => q.eq('tournament_id', tournamentId).eq('bracket', 'ko'), ctx.t.created_by as string | null,
      'Swiss knockout not fully written: taken out to be drawn again',
      (cur) => { if (!cur.swiss?.koDrawn) return null; const { koDrawn: _was, ...rest } = cur.swiss; void _was; return { ...cur, swiss: rest }; });
    await drawNotSavedNotice(tournamentId, 'The knockout'); // decision 2: said plainly, with the retry
    throw e;
  }
}

/**
 * Decision 2 (Dipak, 17 Dec 2026) · a draw made on its own (a last result drew the knockout / the play-offs) that wasn't
 * saved: nothing of it is kept, and the organisers are told so — it is drawn again within the hour (sweepStalledDraws),
 * or at once by a result corrected, voided or entered.
 */
async function drawNotSavedNotice(tournamentId: string, what: 'The knockout' | 'The play-offs'): Promise<void> {
  const were = what === 'The play-offs' ? 'weren’t' : 'wasn’t';
  await tellOrganisers(tournamentId, null, {
    type: 'tournament_updated', title: `${what} ${were} drawn`,
    body: `${what} couldn’t be saved just now, so nothing changed. ${what === 'The play-offs' ? 'They are' : 'It is'} drawn again automatically within the hour.`,
    data: { tournamentId },
  }).catch(() => undefined);
}

/** Board audit round 2 (S1 class) · a draw claimed before its games were written, put back: the rows written so far
 *  out (archived with the reason, as a redraw does), then the claim cleared (only while it still stands). Never throws. */
async function undoClaimedDraw(tournamentId: string, rows: ((q: any) => any) | null, by: string | null, reason: string, unclaim: (cur: TournamentSettings) => TournamentSettings | null): Promise<void> { // eslint-disable-line @typescript-eslint/no-explicit-any
  try { const d = rows ? await deleteMatching('matches', rows, by, reason) : null; if (d?.error) throw new Error(d.error); } catch (e) { console.error('[draw] partial rows not taken out', tournamentId, e instanceof Error ? e.message : e); } // eslint-disable-line no-console
  try { await writeSettings(tournamentId, unclaim, { columns: { updated_at: new Date().toISOString() } }); } catch (e) { console.error('[draw] claim not put back', tournamentId, e instanceof Error ? e.message : e); } // eslint-disable-line no-console
}

async function swissDrawKnockout(tournamentId: string, ctx: NonNullable<Awaited<ReturnType<typeof swissContext>>>): Promise<void> {
  const trow = ctx.t as { settings?: unknown; tiebreaker_rules?: unknown; match_rules?: unknown; entry_kind?: string | null };
  // Audit #58/#54: ranked on the table's teams (withdrawn players' games count); a withdrawn player isn't seeded.
  const tin = tableInputs(trow.settings, ctx.scoreIds, ctx.ms as any[], await withdrawnTeamIds(tournamentId));
  const ordered = rankTeams(tin.teamIds, tin.matches, ((trow.tiebreaker_rules ?? []) as any[]), ctx.pts, (await rankExtrasFor(trow as { settings?: unknown; tiebreaker_rules?: unknown }, tin.matches as Array<{ id: string }>, tournamentId))(''))
    .filter((id) => ctx.ids.includes(id));
  const top = ordered.slice(0, Math.min(ctx.sw.knockout ?? 0, ordered.length));
  if (top.length < 2) { await crownLeagueChampion(tournamentId); return; }
  const seeds: TeamSlot[] = top.map((id) => ({ id, name: ctx.nameOf.get(id) ?? 'Player' }));
  const round1 = seededRound1(seeds, nextPow2(seeds.length));
  const stageDefaults = (stage: Stage): Record<string, unknown> => {
    const rules = fixtureRulesFor(ctx.slug, trow.match_rules ?? null, stage, trow.entry_kind);
    const legacy = legacyFromRules(ctx.slug, rules);
    return { format: legacy.format, ...(ctx.slug === 'cricket' ? { overs: legacy.overs } : {}), rules };
  };
  // Timed after the last Swiss round, a round's gap apart; courts are the organiser's to set.
  const lastAt = Math.max(...ctx.ms.map((m) => (m.scheduled_at ? Date.parse(m.scheduled_at) : 0)), Date.now());
  const gap = (Number((ctx.t as any).match_duration_minutes ?? 60) + Number((ctx.t as any).buffer_minutes ?? 10)) * 60000;
  const base: BracketBase = {
    stageDefaults, fixtureDefaults: stageDefaults('knockout'),
    sport_id: ctx.t.sport_id as string, tournament_id: tournamentId, venue: (ctx.t as any).venue ?? null, city_id: (ctx.t as any).city_id ?? null,
    created_by: ctx.t.created_by as string, fallbackStartIso: new Date(lastAt + gap).toISOString(),
  };
  const thirdPlace = !!ctx.settings.thirdPlace;
  const { byeMatchIds, byeWinner } = await insertSingleElim(base, round1, () => undefined, thirdPlace, null, (r) => ({ bracket: 'ko', scheduled_at: new Date(lastAt + r * gap).toISOString() }));
  // Closing check B1 (decision 2): each bye moved on with every read and write checked, then the knockout read back — a
  // bye left behind throws, and swissSeedKnockout takes the whole knockout back out to be drawn again
  for (const byeId of byeMatchIds) await resolveMatchWinner(byeId, byeWinner[byeId]!, true);
  await assertDrawByesSettled(tournamentId, (q) => q.eq('bracket', 'ko'));
  await notifyUsers([ctx.t.created_by as string], { type: 'tournament_updated', title: 'The knockout is drawn', body: `The top ${top.length} of the Swiss go through.`, data: { tournamentId } }).catch(() => undefined);
}

/**
 * P2C-13 (Dipak, 1 Dec 2026) · IPL play-offs after a league: Qualifier 1 (1st v 2nd; the winner to the Final, the
 * loser to Qualifier 2), the Eliminator (3rd v 4th; the winner to Qualifier 2), Qualifier 2 (to the Final) and the
 * Final. Drawn once (a CAS on settings.playoffs.drawn), as the knockout's matches (bracket 'ko'): round 1 Q1
 * (match_no 0) and the Eliminator (1), round 2 Qualifier 2, round 3 the Final. Played with the knockout stage's
 * rules (the Final with the final's), timed after the league's last match, a slot apart.
 */
export async function seedPlayoffs(tournamentId: string, top4: string[], nameOf: Record<string, string>): Promise<void> {
  const claim = await writeSettings(tournamentId, (cur) => ({ ...cur, playoffs: { kind: 'ipl', drawn: true } } as TournamentSettings), {
    columns: { updated_at: new Date().toISOString() }, narrow: (q) => q.is('settings->playoffs->drawn', null),
  });
  if (!claim.ok) return;
  // Board audit round 2 (S1 class, every sport's league incl. cricket's IPL play-offs): the claim is put back when the
  // play-offs aren't fully written — the matches written so far out, "drawn" cleared, so the next try draws all four.
  const made: string[] = [];
  try {
    await insertPlayoffs(tournamentId, top4, nameOf, made);
  } catch (e) {
    await undoClaimedDraw(tournamentId, made.length ? (q) => q.in('id', made) : null, null,
      'IPL play-offs not fully written: taken out to be drawn again',
      (cur) => { if (!cur.playoffs?.drawn) return null; const { drawn: _was, ...rest } = cur.playoffs; void _was; return { ...cur, playoffs: rest } as TournamentSettings; });
    await drawNotSavedNotice(tournamentId, 'The play-offs'); // decision 2: said plainly, with the retry
    throw e;
  }
}

/** Exported for the unpaged-reads test. */
export async function insertPlayoffs(tournamentId: string, top4: string[], nameOf: Record<string, string>, made: string[]): Promise<void> {
  const { data: t, error: tErr } = await supabase.from('tournaments')
    .select('id, name, sport_id, venue, city_id, created_by, match_rules, entry_kind, match_duration_minutes, buffer_minutes').eq('id', tournamentId).maybeSingle();
  if (tErr || !t) throw new Error(tErr?.message ?? 'Tournament not found');
  const slug = normSportSlug((await getSport(t.sport_id as string))?.slug);
  const stage = (st: Stage): Record<string, unknown> => {
    const rules = fixtureRulesFor(slug, (t as { match_rules?: unknown }).match_rules ?? null, st, (t as { entry_kind?: string | null }).entry_kind);
    const legacy = legacyFromRules(slug, rules);
    return { format: legacy.format, ...(slug === 'cricket' ? { overs: legacy.overs } : {}), rules };
  };
  const { data: last } = await supabase.from('matches').select('scheduled_at').eq('tournament_id', tournamentId).is('voided_at', null)
    .order('scheduled_at', { ascending: false }).limit(1).maybeSingle();
  const lastAt = Math.max(last?.scheduled_at ? Date.parse(last.scheduled_at as string) : 0, Date.now());
  const gap = (Number((t as any).match_duration_minutes ?? 60) + Number((t as any).buffer_minutes ?? 10)) * 60000;
  const row = (round: number, matchNo: number, a: string | null, b: string | null, st: Stage, extra: Record<string, unknown> = {}) => ({
    sport_id: t.sport_id, tournament_id: tournamentId, team_a_id: a, team_b_id: b,
    team_a_name: a ? nameOf[a] ?? 'Team' : 'TBD', team_b_name: b ? nameOf[b] ?? 'Team' : 'TBD',
    scheduled_at: new Date(lastAt + gap * (round + matchNo)).toISOString(), ground_label: null, venue: t.venue ?? null, city_id: t.city_id ?? null,
    status: 'scheduled', score_summary: {}, created_by: t.created_by, round, match_no: matchNo, bracket: 'ko', is_ranked: true, ...stage(st), ...extra,
  });
  // Decision 2 (Dipak, 17 Dec 2026; cricket's IPL play-offs are live): the four matches in ONE statement — all four or
  // none (they were written one at a time: an error or a restart between them left part of the play-offs).
  const rows: Array<Record<string, unknown>> = [];
  const ins = (r: Record<string, unknown>): string => { const rowId = randomUUID(); rows.push({ id: rowId, ...r }); return rowId; };
  const finalId = ins(row(3, 0, null, null, 'final'));
  const q2Id = ins(row(2, 0, null, null, 'qf', { next_match_id: finalId, next_slot: 'B' }));
  ins(row(1, 0, top4[0], top4[1], 'qf', { next_match_id: finalId, next_slot: 'A', loser_next_match_id: q2Id, loser_next_slot: 'A' }));
  ins(row(1, 1, top4[2], top4[3], 'qf', { next_match_id: q2Id, next_slot: 'B' }));
  made.push(...rows.map((r) => r.id as string)); // taken out again if anything after fails (seedPlayoffs)
  await insertDrawRows(rows);
  try {
    const { data: members } = await pagedRead(() => supabase.from('team_members').select('user_id').in('team_id', top4));
    const ids = [...new Set([t.created_by as string, ...((members ?? []) as Array<{ user_id: string }>).map((x) => x.user_id)])];
    await notifyUsers(ids, { type: 'tournament_updated', title: 'The play-offs are drawn', body: `${t.name ?? 'The league'}: ${nameOf[top4[0]] ?? '1st'} v ${nameOf[top4[1]] ?? '2nd'} in Qualifier 1, ${nameOf[top4[2]] ?? '3rd'} v ${nameOf[top4[3]] ?? '4th'} in the Eliminator.`, data: { tournamentId } });
  } catch { /* best effort */ }
}

/**
 * N-R7-130 (Step 2 · SCR-T-192): a player in the top N withdraws after the last Swiss round. The
 * knockout is drawn at once (swissSeedKnockout), so the withdrawal used to hand the next seed a
 * walkover and the next player on the table never moved in. While no knockout game has been played
 * or begun (a bye doesn't count, as for a redraw), the knockout is cleared (soft-deleted with a
 * reason, as redraw does) and drawn again from the table without them: seeds 1st, 3rd, 4th, 5th.
 * Once a knockout game is under way the old rule stands (a walkover). Returns true when it redrew.
 */
async function swissKnockoutRedrawOnWithdraw(tournamentId: string, teamId: string): Promise<boolean> {
  const { data: t } = await supabase.from('tournaments').select('id, format, settings, created_by').eq('id', tournamentId).maybeSingle();
  if (!t || (t as { format?: string }).format !== 'swiss') return false;
  const settings = settingsOf(t as { settings?: unknown });
  const sw = settings.swiss;
  if (!sw?.koDrawn) return false;
  const ko = ((await allRows(() => supabase.from('matches')
    .select('id, status, team_a_id, team_b_id, team_a_name, team_b_name, score_summary, voided_at')
    .eq('tournament_id', tournamentId).eq('bracket', 'ko'))) ?? []) as Array<Parameters<typeof drawStarted>[0][number]>;
  if (ko.length === 0 || !ko.some((m) => !m.voided_at && (m.team_a_id === teamId || m.team_b_id === teamId))) return false;
  if (drawStarted(ko)) return false;
  const { error } = await deleteMatching('matches', (q) => q.in('id', ko.map((m) => m.id)), (t as { created_by?: string | null }).created_by ?? null, 'unplayed Swiss knockout drawn again after a withdrawal');
  if (error) return false;
  // Board audit round 2 (S1 class): "drawn" is cleared from the settings as stored now (another write's keys kept) and
  // must land — else the Swiss would read "drawn" with no knockout (the hourly sweep draws it again: sweepStalledDraws).
  const cleared = await writeSettings(tournamentId, (cur) => { if (!cur.swiss) return null; const { koDrawn: _was, ...rest } = cur.swiss; void _was; return { ...cur, swiss: rest }; }, { columns: { updated_at: new Date().toISOString() } });
  if (!cleared.ok) throw new Error('The knockout was taken out but not marked to be drawn again.');
  await swissSeedKnockout(tournamentId);
  return true;
}

/**
 * BUILD 4.15 · after a Swiss result: once the round is finished, pair the next
 * one (a CAS on settings.swiss.paired, so two results landing together pair it
 * once), or — after the last round — crown the standings leader.
 */
export async function swissAfterResult(tournamentId: string): Promise<void> {
  if (await hasUnplayedFixtures(tournamentId)) return;
  const ctx = await swissContext(tournamentId);
  if (!ctx) return;
  // Board audit round 2 (the A2 race): a game this read finds unfinished — a correction being saved has just reopened
  // it — means the round isn't over: nothing is paired from the old result (the correction's result pairs it).
  if (swissRoundOpen(ctx)) return;
  const sw = ctx.sw;
  const paired = sw.paired ?? 1;
  if (sw.draft) return; // Stage 12 · CH2: the next round waits for the arbiter to publish it
  // Stage 13 · CR9: the top N go on to a knockout; its final crowns the champion.
  if (paired >= sw.rounds) { if (sw.knockout && sw.knockout >= 2) await swissSeedKnockout(tournamentId); else await crownLeagueChampion(tournamentId); return; }
  // Claim the next round.
  const next = paired + 1;
  const result = swissPairRound(ctx, next);
  // Stage 12 · CH2: "check pairings before publishing" — keep it as a draft for the arbiter.
  const swNext = sw.check
    ? { ...sw, draft: { round: next, pairs: result.round.pairs, bye: result.round.bye } }
    : { ...sw, paired: next };
  const claim = await writeSettings(tournamentId, (cur) => ({ ...cur, swiss: swNext }), {
    columns: { updated_at: new Date().toISOString() },
    narrow: (q) => sameSwissFence(q.eq('settings->swiss->>paired', String(paired)).is('settings->swiss->draft', null), sw), // round 2: the fence
  });
  if (!claim.ok) return;
  if (sw.check) {
    // Tell the organisers and the pairings arbiters the round is ready to check (E-062 / E-067,
    // Round 6: the co-organisers too, and an event's arbiters, who are kept on its tournament).
    const who = await swissDeskPeople(tournamentId);
    await notifyUsers(who, { type: 'tournament_updated', title: `Round ${next} pairings are ready`, body: 'Check them, swap if needed, then publish.', data: { tournamentId } }).catch(() => undefined);
    return;
  }
  // A4 sibling (board audit): the round's games not written → "paired" goes back, so the next result pairs it again
  // (a Swiss is never left paired with no games for the round).
  if (!(await swissInsertRound(ctx, next, result))) {
    await writeSettings(tournamentId, (cur) => ({ ...cur, swiss: { ...(cur.swiss ?? sw), paired } }), {
      columns: { updated_at: new Date().toISOString() }, narrow: (q) => q.eq('settings->swiss->>paired', String(next)),
    }).catch(() => undefined);
    // eslint-disable-next-line no-console
    console.error('[swiss] round not written; paired put back', tournamentId, next);
  }
}

export async function advanceTournamentWinner(matchId: string, opts: { strict?: boolean } = {}): Promise<void> {
  // E64 decisions L3 DC-1: a result recorded (or corrected, or decided) in a tournament that had already
  // completed changes its leader boards — its stored computed awards are worked out again. (A tournament
  // this result completes stores them where it's crowned.)
  const { data: tm } = await supabase.from('matches').select('tournament_id').eq('id', matchId).maybeSingle();
  const tid = (tm as { tournament_id?: string } | null)?.tournament_id ?? null;
  const { data: before } = tid ? await supabase.from('tournaments').select('status').eq('id', tid).maybeSingle() : { data: null };
  const moved = await advanceTournamentWinnerInner(matchId, !!opts.strict);
  if (tid && (before as { status?: string } | null)?.status === 'completed') await storeAwardsAtCompletion(tid);
  // Badminton gap 7: whoever moved on is in the next fixture's line-up.
  // P4 scale 0c: not when the result moved nobody into a fixture (a league with fixtures still to
  // play) — it read every fixture still to play and its line-ups on every result: a singles league's
  // 4032 fixtures made each result 0.5–0.9 s (a team league's 0.1 s).
  if (tid && moved !== false) await fillEntryLineups(tid);
}

/** Advances what this result decides. false: nobody moved into a fixture (its line-ups need no filling). */
async function advanceTournamentWinnerInner(matchId: string, strict = false): Promise<boolean | void> {
  // Closing check B1: in a draw (`strict`) a failed read here is never "nothing to move on" (drawRead / drawWrite)
  const m = await drawRead(strict, supabase
    .from('matches')
    .select('id, tournament_id, winner_team_id, next_match_id, next_slot, group_label, round, match_no, team_a_id, team_b_id, team_a_name, team_b_name, third_place, bracket, loser_next_match_id, loser_next_slot')
    .eq('id', matchId)
    .maybeSingle(), 'the bye');
  if (!m || !m.tournament_id) return;

  // Group-stage match → the group stage may now be complete; seed the KO.
  if (m.group_label) {
    await maybeSeedKnockout(m.tournament_id);
    return;
  }

  // SC-255: round_robin / league have no bracket and no Final. The old
  // `if (m.round == null) return` guard NEVER fired (fixture-gen sets round=1 on
  // these — it always has), so they fell into the Final-crown branch below and
  // crowned whichever match COMPLETED LAST, not the standings leader. Route them
  // to a standings-based crown instead (leaving `round` alone — it's load-bearing
  // for maybeSeedKnockout / getBracket). Bracket formats (knockout,
  // groups_knockout) don't match here and fall through to the unchanged logic.
  const fmtRow = await drawRead(strict, supabase
    .from('tournaments').select('format, settings').eq('id', m.tournament_id).maybeSingle(), 'the draw\u2019s format');
  const fmt = (fmtRow as any)?.format;
  if ((fmt === 'round_robin' || fmt === 'league') && (m as { bracket?: string | null }).bracket !== 'ko') { // P2C-13: a play-off match advances as a bracket
    // P4 scale 0c: fixtures still to play — nobody is crowned and no play-off drawn (crownLeagueChampion waits too).
    if (await hasUnplayedFixtures(m.tournament_id)) return false;
    await crownLeagueChampion(m.tournament_id);
    return;
  }
  // Stage 9 · T16: a ladder challenge moves the winner up; a box match waits for the organiser's next round.
  if (fmt === 'ladder') { await ladderAfterResult(m as LadderMatch); return; }
  if (fmt === 'box') return false; // P4 scale 0c: nothing moves until the organiser's next round
  // BUILD 4.15: a Swiss pairs its next round, or crowns after the last.
  // Stage 13 · CR9: a match of the knockout after the Swiss advances as a bracket.
  if (fmt === 'swiss' && (m as { bracket?: string | null }).bracket !== 'ko') {
    await swissAfterResult(m.tournament_id);
    return;
  }
  // Defensive: a non-bracket match with no round somehow reaching here has no
  // linkage to advance.
  if (m.round == null) return;
  // Stage 11 · PB4: a double-elimination draw moves losers as well as winners.
  if (settingsOf(fmtRow as { settings?: unknown }).doubleElim && (fmt === 'knockout' || fmt === 'groups_knockout')) {
    await advanceDoubleElim(m as DeRow, strict);
    return;
  }

  const winnerId = m.winner_team_id;
  // No winner yet (e.g. a draw not decided) → the bracket waits; the organizer
  // can set a winner via the fixture editor, which re-fires this.
  if (!winnerId) return;

  // Stage 9 · T7 / T8: a qualifier goes through to the main draw; a first-round
  // loser to the consolation draw. A qualifying draw's last round crowns nobody.
  try {
    if ((await onKnockoutDecided(m as never)).final) return;
  } catch { /* best effort: the bracket still advances */ }

  if (!m.next_match_id) {
    // The final — or (BUILD 4.12) the third-place match, which has no next
    // match either. Whichever is decided last completes the tournament; only
    // the final crowns.
    await completeBracketIfDone(m.tournament_id, (m as { third_place?: boolean }).third_place ? null : m);
    return;
  }

  const winnerName =
    winnerId === m.team_a_id ? m.team_a_name : winnerId === m.team_b_id ? m.team_b_name : null;
  const slotIdCol = m.next_slot === 'A' ? 'team_a_id' : 'team_b_id';
  const slotNameCol = m.next_slot === 'A' ? 'team_a_name' : 'team_b_name';
  const parent = await drawRead(strict, supabase
    .from('matches')
    .select(`id, ${slotIdCol}, status`)
    .eq('id', m.next_match_id)
    .maybeSingle(), 'the next match');
  if (!parent) return;
  const existing = (parent as any)[slotIdCol];
  if (existing) {
    // SC-87 (Option B — cascade): the child slot is already advanced. Allow a
    // re-record to OVERWRITE it with the corrected winner, but only while the
    // child match is still scheduled — a scheduled child has no winner, so the
    // cascade is bounded to this one level (nothing deeper to re-seed). Once the
    // child has started, the result is frozen (SC-23 blocks the re-record
    // upstream; this is the defensive mirror). No-op if the winner is unchanged.
    if (existing === winnerId) return;
    if ((parent as any).status !== 'scheduled') return;
  }
  // Fill an empty slot (first record) OR overwrite it in-place with the new
  // winner (same slot, swapped team — never a duplicate).
  await drawWrite(strict, supabase
    .from('matches')
    .update({ [slotIdCol]: winnerId, [slotNameCol]: winnerName ?? 'Winner' })
    .eq('id', m.next_match_id), 'The bye\u2019s player in the next match');
  // BUILD 4.12: a semi-final's loser goes to the third-place match.
  await placeSemiLoser(m as SemiRow, winnerId, strict);
  // P2C-13: Qualifier 1's loser goes to Qualifier 2 (its loser_next link); a withdrawn one gives it a walkover.
  const ln = m as { loser_next_match_id?: string | null; loser_next_slot?: string | null };
  if (ln.loser_next_match_id && (fmt === 'league' || fmt === 'round_robin')) {
    const loserId = winnerId === m.team_a_id ? m.team_b_id : winnerId === m.team_b_id ? m.team_a_id : null;
    const loserName = loserId === m.team_a_id ? m.team_a_name : m.team_b_name;
    if (loserId) {
      const col = ln.loser_next_slot === 'A' ? 'team_a' : 'team_b';
      await supabase.from('matches').update({ [`${col}_id`]: loserId, [`${col}_name`]: loserName ?? 'Team' }).eq('id', ln.loser_next_match_id).eq('status', 'scheduled');
      const { data: lgone } = await supabase.from('tournament_entries').select('team_id').eq('tournament_id', m.tournament_id).eq('team_id', loserId).eq('status', 'withdrawn').maybeSingle();
      if (lgone) await walkoverOnWithdraw(m.tournament_id, loserId);
    }
  }
  // F117: the side already waiting there has withdrawn — the arriving winner takes it by walkover.
  const next = await drawRead(strict, supabase.from('matches').select('team_a_id, team_b_id, status').eq('id', m.next_match_id).maybeSingle(), 'the next match');
  const other = next && next.status === 'scheduled' ? (m.next_slot === 'A' ? next.team_b_id : next.team_a_id) as string | null : null;
  if (other) {
    const gone = await drawRead(strict, supabase.from('tournament_entries').select('team_id')
      .eq('tournament_id', m.tournament_id).eq('team_id', other).eq('status', 'withdrawn').maybeSingle(), 'the waiting side\u2019s entry');
    if (gone) await walkoverOnWithdraw(m.tournament_id, other);
  }
  // E64-025: the winners hear their next match — who, when and where (a bye's winner isn't told;
  // it hasn't played). Best-effort: the bracket has moved on whatever happens here.
  if (m.team_a_id && m.team_b_id) {
    try { await tellThroughToNext(m as NextNoticeFrom, winnerId, winnerName ?? null); } catch { /* best-effort */ }
  }
}

/**
 * E64 decisions D-29.4 (L3 G7 F-028-1): a tournament that has just completed stores its computed award
 * winners once (honours.controller · storeComputedAwards), so a profile never recomputes leader boards.
 * Best-effort: a profile works them out once itself when nothing is stored. Imported when needed
 * (honours → awards → this file).
 */
export async function storeAwardsAtCompletion(tournamentId: string): Promise<void> {
  try {
    const { storeComputedAwards } = await import('./honours.controller');
    await storeComputedAwards(tournamentId);
  } catch (err) {
    console.warn('[awards] storing a completed tournament\'s computed awards failed:', tournamentId, (err as Error)?.message); // eslint-disable-line no-console
  }
}

type NextNoticeFrom = { id: string; tournament_id: string; next_match_id: string | null; next_slot: string | null };

/**
 * E64-025 · after a knockout win: "Through to the Quarter-final · Hadapsar Hawks v Lonavala Lions ·
 * Sun 6 Dec · 5:20 pm · Baner 1" to the winning team's players (and captain). When the other side
 * isn't decided yet it says whose winner they'll meet; when it is (the second team to arrive), the
 * team already waiting hears its opponent too. The final's winner is the champion (its own notice).
 */
async function tellThroughToNext(m: NextNoticeFrom, winnerId: string, winnerName: string | null): Promise<void> {
  if (!m.next_match_id) return;
  const { data: next } = await supabase.from('matches')
    .select('id, tournament_id, round, status, team_a_id, team_b_id, team_a_name, team_b_name, scheduled_at, ground_label, bracket, third_place, voided_at')
    .eq('id', m.next_match_id).maybeSingle();
  // Taken by walkover meanwhile (the other side withdrew): that win sends its own notice.
  if (!next || next.status !== 'scheduled' || (next as { voided_at?: string | null }).voided_at) return;
  const mine = m.next_slot === 'A' ? 'a' : 'b';
  const theirs = mine === 'a' ? 'b' : 'a';
  if ((next as Record<string, unknown>)[`team_${mine}_id`] !== winnerId) return; // overwritten meanwhile
  const [{ data: t }, { data: top }] = await Promise.all([
    supabase.from('tournaments').select('name, settings').eq('id', m.tournament_id).maybeSingle(),
    // The bracket's last round (its final), among the same bracket's matches.
    (() => {
      let q: any = supabase.from('matches').select('round').eq('tournament_id', m.tournament_id).is('group_label', null).is('voided_at', null);
      q = (next as { bracket?: string | null }).bracket ? q.eq('bracket', (next as { bracket: string }).bracket) : q.is('bracket', null);
      return q.order('round', { ascending: false }).limit(1).maybeSingle();
    })(),
  ]);
  const tName = (t as { name?: string | null } | null)?.name ?? 'the tournament';
  const qualifying = !!settingsOf(t as { settings?: unknown }).qualifying;
  const round = Number((next as { round?: number | null }).round ?? 0);
  const lastRound = Math.max(round, Number((top as { round?: number | null } | null)?.round ?? round));
  const stage = knockoutRoundWords(lastRound - round, round, qualifying);
  const slot = fixtureSlotWords((next as { scheduled_at?: string | null }).scheduled_at, (next as { ground_label?: string | null }).ground_label);
  const meId = winnerId;
  const meStored = ((next as Record<string, unknown>)[`team_${mine}_name`] as string | null) ?? null;
  const meName = winnerName ?? meStored ?? 'Your team';
  // D-29.3: the followers' copy names the team (a bracket placeholder is no name).
  // L3 DC-5: both sides' names as the followers read them — the typed or stored name, else the registered
  // team's (looked up: a team match stores none). "A team" only when neither can be found.
  const looked = await matchSideNames(next as never).catch(() => ({ a: null, b: null }));
  const meThird = winnerName?.trim() || looked[mine] || 'A team';
  const otherThird = looked[theirs];
  const otherId = ((next as Record<string, unknown>)[`team_${theirs}_id`] as string | null) ?? null;
  const otherName = ((next as Record<string, unknown>)[`team_${theirs}_name`] as string | null) ?? null;
  const where = slot ? ` · ${slot}` : '';
  const membersOf = async (teamId: string) => {
    const rows = await allRows<{ user_id: string | null }>(() => supabase.from('team_members').select('user_id').eq('team_id', teamId));
    return rows.map((r) => r.user_id).filter((x): x is string => !!x);
  };
  const data = { tournamentId: m.tournament_id, matchId: next.id as string };
  // E64-023 + E64-025: the team's members hear its next match in the team's own words ("Your … opponent",
  // "We'll tell you…"). E64 decisions D-29.3 (L3 G7 F-023-3): followers have no opponent — they get one
  // third-person copy per fixture ("Hadapsar Hawks through to the Semi-final · Pune Cup"), never a second
  // one for following both sides, and never one on top of a member's notice (a member of either side is
  // told as a member only).
  type Notice = { type: string; title: string; body: string; data: Record<string, string> };
  const told: string[] = [];
  const tellMembers = async (teamId: string, payload: Notice) => {
    const members = await membersOf(teamId);
    told.push(...members);
    await notifyUsers(members, payload);
  };
  const tellFollowers = async (teamIds: string[], body: string) => {
    try {
      await notifyFollowers(await teamFollowerIds(teamIds), told, {
        type: 'match_next_round', title: `${meThird} through to the ${stage} · ${tName}`, body, data,
      });
    } catch { /* best-effort */ }
  };
  if (otherId) {
    await tellMembers(meId, {
      type: 'match_next_round', title: `Through to the ${stage} · ${tName}`,
      body: `${meName} v ${otherName ?? 'your opponent'}${where}.`, data,
    });
    // The team that was waiting now knows its opponent.
    await tellMembers(otherId, {
      type: 'match_next_round', title: `Your ${stage} opponent · ${tName}`,
      body: `${otherName ?? 'Your team'} v ${meName}${where}.`, data,
    });
    // L3 DC-5: the opponent is known here (its slot is filled), so it is never "still to be decided".
    await tellFollowers([meId, otherId], `${meThird} v ${otherThird ?? 'their opponent'}${where}.`);
    return;
  }
  // Not decided yet: whose winner — the match feeding the other place.
  const { data: feeder } = await supabase.from('matches').select('id, team_a_name, team_b_name, team_a_id, team_b_id')
    .eq('next_match_id', next.id).eq('next_slot', theirs.toUpperCase()).neq('id', m.id).is('voided_at', null).limit(1).maybeSingle();
  const fa = (feeder as { team_a_name?: string | null } | null)?.team_a_name;
  const fb = (feeder as { team_b_name?: string | null } | null)?.team_b_name;
  const known = (x: string | null | undefined) => !!x && x !== 'TBD' && x !== 'BYE';
  const opp = known(fa) && known(fb) ? `the winner of ${fa} v ${fb}` : 'an opponent still to be decided';
  await tellMembers(meId, {
    type: 'match_next_round', title: `Through to the ${stage} · ${tName}`,
    body: `${meName} v ${opp}${where}. We’ll tell you when your opponent is decided.`, data,
  });
  await tellFollowers([meId], `${meThird} v ${opp}${where}.`);
}

/** E64-025: the round a knockout match is in, as a notice says it ("Quarter-final", "Round of 16"). */
export function knockoutRoundWords(fromEnd: number, round: number, qualifying = false): string {
  if (qualifying) return fromEnd <= 0 ? 'final qualifying round' : `qualifying round ${round}`;
  if (fromEnd <= 0) return 'Final';
  if (fromEnd === 1) return 'Semi-final';
  if (fromEnd === 2) return 'Quarter-final';
  return `Round of ${2 ** (fromEnd + 1)}`;
}

type SemiRow = { tournament_id: string; next_match_id: string | null; match_no: number | null; team_a_id: string | null; team_b_id: string | null; team_a_name: string | null; team_b_name: string | null };

/**
 * BUILD 4.12 · when a semi-final (a match whose next match is the final) is
 * decided, its loser takes a slot in the tournament's third-place match — the
 * first semi's in A, the second's in B. Like the winner's slot (SC-87), a
 * re-decided semi overwrites it while that match is still scheduled. A loser
 * who has withdrawn gives its opponent a walkover once both are there.
 */
async function placeSemiLoser(m: SemiRow, winnerId: string, strict = false): Promise<void> {
  if (!m.next_match_id) return;
  const final = await drawRead(strict, supabase
    .from('matches').select('id, next_match_id, third_place').eq('id', m.next_match_id).maybeSingle(), 'the next match');
  if (!final || final.next_match_id || (final as { third_place?: boolean }).third_place) return;
  const tps = await allRows(() => supabase
    .from('matches').select('id, status, team_a_id, team_b_id, team_a_name, team_b_name, third_place')
    .eq('tournament_id', m.tournament_id).is('next_match_id', null).is('group_label', null));
  const tp = (tps ?? []).find((x) => (x as { third_place?: boolean }).third_place) as Record<string, any> | undefined;
  if (!tp) return;
  // A bye semi (one team) has no loser: its slot is a BYE.
  const loserId = winnerId === m.team_a_id ? m.team_b_id : winnerId === m.team_b_id ? m.team_a_id : null;
  const loserName = loserId ? (loserId === m.team_a_id ? m.team_a_name : m.team_b_name) : 'BYE';
  const slot = (m.match_no ?? 0) % 2 === 0 ? 'a' : 'b';
  const oth = slot === 'a' ? 'b' : 'a';
  const current = tp[`team_${slot}_id`] ?? null;
  if (current === loserId && (loserId || tp[`team_${slot}_name`] === 'BYE')) return;
  if (current && tp.status !== 'scheduled') return; // started: frozen, as SC-87
  await drawWrite(strict, supabase.from('matches').update({ [`team_${slot}_id`]: loserId, [`team_${slot}_name`]: loserName ?? 'Loser' }).eq('id', tp.id), 'A place in the third-place match');
  const otherId = (tp[`team_${oth}_id`] ?? null) as string | null;
  const otherBye = !otherId && tp[`team_${oth}_name`] === 'BYE';
  // One side a bye → the other takes third without playing.
  if (loserId && otherBye) { await resolveMatchWinner(tp.id, loserId, strict); return; }
  if (!loserId && otherId) { await resolveMatchWinner(tp.id, otherId, strict); return; }
  if (!loserId || !otherId) return;
  // A withdrawn team can't play for third: its opponent takes it by walkover.
  const { data: gone } = await supabase
    .from('tournament_entries').select('team_id').eq('tournament_id', m.tournament_id)
    .in('team_id', [loserId, otherId]).eq('status', 'withdrawn');
  const withdrawn = (gone ?? [])[0]?.team_id as string | undefined;
  if (withdrawn) await walkoverOnWithdraw(m.tournament_id, withdrawn);
}

/**
 * The final and (BUILD 4.12) any third-place match are both decided and the
 * rest of the bracket played → complete the tournament and crown the final's
 * winner. SC-24 / SC-86 / SC-253: only with the whole bracket played, once
 * (the status CAS), notifying on the real transition only.
 */
type FinalRow = { winner_team_id: string | null; team_a_id: string | null; team_b_id: string | null; team_a_name: string | null; team_b_name: string | null };
async function completeBracketIfDone(tournamentId: string, knownFinal: FinalRow | null = null): Promise<void> {
  if (await hasUnplayedFixtures(tournamentId)) return;
  // The final that was just decided, or — when the third-place match was — the final, looked up.
  let final: FinalRow | undefined = knownFinal ?? undefined;
  if (!final) {
    // Oct 2026: the top three rounds are enough to find the final (a league's
    // thousands of unlinked matches no longer get read here).
    const { data: rows } = await supabase
      .from('matches')
      .select('winner_team_id, team_a_id, team_b_id, team_a_name, team_b_name, round, third_place, bracket, status')
      .eq('tournament_id', tournamentId)
      .is('next_match_id', null)
      .is('group_label', null)
      .is('voided_at', null)
      .order('round', { ascending: false })
      .limit(40);
    // Stage 13 · CR9: after a Swiss, the knockout's final (not a Swiss round's last match).
    // Audit #74: a double elimination's reset final that wasn't needed is
    // cancelled — the final before it decides, so it's passed over.
    // P2C-13: a league's play-offs — its rounds can be far below a long league's matchdays, so the knockout's own rows.
    const { data: koRows } = await supabase.from('matches')
      .select('winner_team_id, team_a_id, team_b_id, team_a_name, team_b_name, round, third_place, bracket, status')
      .eq('tournament_id', tournamentId).eq('bracket', 'ko').is('next_match_id', null).is('voided_at', null).order('round', { ascending: false }).limit(10);
    const list = ((Array.isArray(koRows) && koRows.length ? koRows : Array.isArray(rows) ? rows : []) as Array<FinalRow & { third_place?: boolean; bracket?: string | null; status?: string }>)
      .filter((r) => r.status !== 'cancelled');
    const ko = list.filter((r) => r.bracket === 'ko');
    final = (ko.length ? ko : list).find((r) => !r.third_place) as FinalRow | undefined;
  }
  const winnerId = final?.winner_team_id as string | null | undefined;
  if (!final || !winnerId) return;
  const championName =
    winnerId === final.team_a_id ? final.team_a_name : winnerId === final.team_b_id ? final.team_b_name : null;
  const { data: crowned } = await supabase
    .from('tournaments')
    .update({ status: 'completed', champion_team_id: winnerId, updated_at: new Date().toISOString() })
    .eq('id', tournamentId)
    .in('status', ['upcoming', 'live']) // B08-F7, as in crownLeagueChampion
    .select('id, name')
    .maybeSingle();
  if (crowned) {
    await notifyTournamentChampion(tournamentId, winnerId, championName as string | null, crowned.name ?? null);
    await refreshParentOf(tournamentId); // badminton gap 1
    await storeAwardsAtCompletion(tournamentId); // E64 decisions D-29.4
  }
}

// SC-88: when a team withdraws mid-tournament, resolve its unplayed matches so
// the opponent isn't stranded. Each scheduled/live match the team is in is
// awarded to the opponent by WALKOVER (status=abandoned, winner=opponent) and
// the opponent advances via advanceTournamentWinner (SC-87 cascade). A walkover
// is a forfeit, not a played match, so NO ELO is applied (abandon +
// advanceTournamentWinner never touch user_sport_profiles). If the match has no
// valid opponent (empty slot, or the opponent has ALSO withdrawn) the match is
// abandoned with no winner and nothing advances.
export async function walkoverOnWithdraw(tournamentId: string, teamId: string): Promise<void> {
  // N-R7-130: a Swiss's knockout not begun yet is drawn again without the player who left.
  if (await swissKnockoutRedrawOnWithdraw(tournamentId, teamId)) return;
  const matches = await allRows(() => supabase
    .from('matches')
    .select('id, team_a_id, team_b_id, status, sport_id, format, overs, rules, score_summary')
    .eq('tournament_id', tournamentId)
    .in('status', ['scheduled', 'live'])
    // Audit #73: a voided fixture isn't going to be played — no walkover for it.
    .is('voided_at', null)
    .or(`team_a_id.eq.${teamId},team_b_id.eq.${teamId}`));
  const now = new Date().toISOString();
  for (const mt of matches ?? []) {
    const opponentId = mt.team_a_id === teamId ? mt.team_b_id : mt.team_a_id;
    let opponentWithdrawn = false;
    if (opponentId) {
      const oppEntry = await mustRead(supabase
        .from('tournament_entries')
        .select('status')
        .eq('tournament_id', tournamentId)
        .eq('team_id', opponentId)
        .maybeSingle(), 'the opponent\u2019s entry');
      opponentWithdrawn = oppEntry?.status === 'withdrawn';
    }
    // F117 (launch test plan): the opponent isn't known yet (the other semi isn't played). Abandoning
    // the final now left it abandoned for good — the other semi's winner filled a slot of a match
    // that was over, and nobody was crowned. It stays scheduled; whoever arrives gets the walkover
    // (advanceTournamentWinnerInner, below).
    if (!opponentId) continue;
    if (opponentWithdrawn) {
      // No one to advance — abandon the match, leave the next slot empty. P2C-22: marked, so the
      // half-way rule doesn't count it as a no-result played on the field.
      await supabase.from('matches').update({ status: 'abandoned', score_summary: { ...((mt.score_summary as object) ?? {}), withdrawnBoth: true }, updated_at: now }).eq('id', mt.id);
      if (mt.status === 'live') await writeAbandonNotes([{ match_id: mt.id }], null); // N-R7-S173
      if (mt.status === 'live') { try { await writeCricketInningsStats(mt.id); } catch { /* best effort */ } } // P2C-28: its play counts
      continue;
    }
    // Walkover: opponent wins the forfeited match and advances. BUILD 3.21: a
    // football walkover goes down as 3–0 / 5–0.
    const slug = normSportSlug((await getSport(mt.sport_id as string))?.slug);
    // BUILD 4.8: the tournament's walkover score, when it has one.
    // P2C-21: marked as the withdrawal's own walkover, so a replacement team can take the fixture over.
    const ss = withWalkoverScore(slug, rulesOf(slug, mt), { ...(mt.score_summary as object ?? {}), walkover: true, withdrawal: true }, opponentId === mt.team_a_id ? 'A' : 'B', await tournamentSettingsOf(tournamentId));
    await supabase
      .from('matches')
      .update({ status: 'abandoned', winner_team_id: opponentId, score_summary: ss, updated_at: now })
      .eq('id', mt.id);
    // N-R7-S173: a live match given away gets the abandon line with who goes through (as the pad's
    // walkover writes); it can still be decided 'Replay the rest' (N-R7-S151), and the clock stops at it.
    if (mt.status === 'live') {
      const { data: members } = await supabase.from('team_members').select('user_id').eq('team_id', opponentId);
      await writeAbandonNotes([{ match_id: mt.id, walkover_side: opponentId === mt.team_a_id ? 'A' : 'B', walkover_one: (members ?? []).length === 1 }], null);
      try { await writeCricketInningsStats(mt.id); } catch { /* best effort */ } // P2C-28: the play before the withdrawal counts
    }
    await advanceTournamentWinner(mt.id);
  }
}

// When every group-stage match is complete, seed the knockout round-1 slots from
// the group standings (top 2 per group, cross-paired to avoid an immediate
// same-group rematch). Idempotent. SC-23 (groups→KO transition).
/**
 * E64 final L3 FC-N3: which bye move a groups → knockout first round was named with at the draw. Item 42 changed where
 * a moved bye sits; a draw made before it shows the old places (for one group plus seeds straight in). When the
 * stored names are the old layout's and not the new one's, the teams are placed the old way, so what the draw showed
 * holds; otherwise (the same either way, a later draw, names that match neither) the new way.
 */
export function drawnByeMove(ko1: Array<{ team_a_name?: string | null; team_b_name?: string | null }>, labels: string[], quals: number, koSize: number, direct: TeamSlot[], bestNext: boolean): ByeMove {
  const now = groupKnockoutPlaceholders(labels, quals, koSize, direct, bestNext, 'keepSlots');
  const old = groupKnockoutPlaceholders(labels, quals, koSize, direct, bestNext, 'trade');
  const shows = (ph: Array<{ a: string; b: string }>) => ph.length === ko1.length && ph.every((p, i) => (ko1[i]?.team_a_name ?? '') === p.a && (ko1[i]?.team_b_name ?? '') === p.b);
  return shows(old) && !shows(now) ? 'trade' : 'keepSlots';
}

export type KoPlan = Array<{ id: string; a: TeamSlot | null; b: TeamSlot | null }>;
export async function maybeSeedKnockout(
  tournamentId: string,
  /** P2C-24: `plan` works out the first round without writing (even when it's already seeded); `override` changes
   *  group matches for the plan — null leaves one out (a void), an object changes or brings one back (a restore / an edit). */
  opts: { plan?: boolean; override?: Map<string, Record<string, unknown> | null> } = {},
): Promise<KoPlan | null> {
  const groupMatches = await allRows(() => supabase
    .from('matches')
    .select('id, status, winner_team_id, team_a_id, team_b_id, score_summary, overs')
    .eq('tournament_id', tournamentId)
    .eq('round', 0)
    // SC-424: a voided group fixture neither blocks seeding nor seeds a team. Oct 2026: every row.
    .is('voided_at', null));
  // P2C-24: the plan for a group result about to change.
  if (opts.override && opts.override.size) {
    for (const [mid, ov] of opts.override) {
      const i = groupMatches.findIndex((g) => g.id === mid);
      if (ov === null) { if (i >= 0) groupMatches.splice(i, 1); continue; }
      if (i >= 0) groupMatches[i] = { ...groupMatches[i], ...ov } as typeof groupMatches[number];
      else {
        const { data: back } = await supabase.from('matches').select('id, status, winner_team_id, team_a_id, team_b_id, score_summary, overs').eq('id', mid).eq('round', 0).maybeSingle();
        if (back) groupMatches.push({ ...back, ...ov } as typeof groupMatches[number]);
      }
    }
  }
  if (!groupMatches || groupMatches.length === 0) return null;
  // BUILD 1.4: an abandoned group match is finished too (a no-result or a
  // walkover). Waiting for it to complete held the knockout back forever.
  if (groupMatches.some((g) => g.status !== 'completed' && g.status !== 'abandoned')) return null;

  const ko1 = await allRows(() => supabase
    .from('matches')
    .select('id, match_no, team_a_id, team_b_id, team_a_name, team_b_name')
    .eq('tournament_id', tournamentId)
    .is('group_label', null)
    .is('bracket', null) // Stage 11 · PB4: not the back draw's first round
    .eq('round', 1), 'match_no');
  if (!ko1 || ko1.length === 0) return null;
  if (!opts.plan && ko1.some((k) => k.team_a_id || k.team_b_id)) return null; // already seeded (P2C-24: a plan reads past it)

  const entries = await allRows(() => supabase
    .from('tournament_entries')
    .select('team_id, group_label, club, status, team:teams!team_id(id, name, short_name)')
    .eq('tournament_id', tournamentId)
    .not('group_label', 'is', null)
    // Audit #54: the groups' teams, as on the table (a pending or rejected entry isn't in the draw).
    .in('status', ['approved', 'withdrawn']));
  // Audit #54: a withdrawn team stays in its group's ranking (its games count),
  // but never takes a knockout place — the next team in the group goes through.
  const outIds = new Set(((entries ?? []) as Array<{ team_id: string; status?: string }>).filter((e) => e.status === 'withdrawn').map((e) => e.team_id));

  // SC-58: deterministic standings (wins desc, then team id — NEVER DB row
  // order) + config-driven qualifiers per group + a properly SEEDED bracket so
  // byes fall on the strongest qualifiers instead of arbitrary array indices.
  const cfg = await getGroupsConfig(tournamentId);
  const qualsPerGroup = cfg.qualifiersPerGroup;
  // Board audit round 2 (class sweep): a failed read never seeds the knockout on the default rules
  const trow = await mustRead(supabase
    .from('tournaments').select('tiebreaker_rules, sport_id, settings').eq('id', tournamentId).maybeSingle(), 'the tournament\u2019s rules');
  const tiebreakerRules = ((trow as any)?.tiebreaker_rules ?? []) as any[];
  const pts = await tournamentPoints(trow as any);

  const nameOf: Record<string, string> = {};
  const groupTeams: Record<string, string[]> = {};
  // Badminton gap 6: with withdrawnResults 'delete', a withdrawn entry leaves its group and its results go.
  // P2C-22: with 'halfway', only one that played fewer than half its group matches.
  const goneIds = deletedWithdrawn((trow as any)?.settings, groupMatches as any[],
    ((entries ?? []) as Array<{ team_id: string; status?: string }>).filter((e) => e.status === 'withdrawn').map((e) => e.team_id));
  for (const e of entries ?? []) {
    if (goneIds.has(e.team_id as string)) continue;
    const label = (e.group_label as string) ?? '?';
    const tid = e.team_id as string;
    nameOf[tid] = (e.team as any)?.name ?? 'Team';
    (groupTeams[label] ??= []).push(tid);
  }
  const labels = Object.keys(groupTeams).sort();
  const tableMatches = goneIds.size
    ? groupMatches.filter((m) => !goneIds.has((m as { team_a_id?: string }).team_a_id ?? '') && !goneIds.has((m as { team_b_id?: string }).team_b_id ?? ''))
    : groupMatches;

  // SC-89: rank each group with the full tiebreak ladder (points -> head-to-head
  // -> score-diff -> score-scored -> team_id), honouring the tournament's
  // configured tiebreaker_rules when set. team_id terminator = no strand.
  const globalStats = withPointsAdjust(computeStats(Object.keys(nameOf), tableMatches, undefined, pts), pointsAdjustMap((trow as any)?.settings)); // P2C-12
  const ptsOf = (id: string) => globalStats.get(id)?.points ?? 0;

  // ranks[r] = every team that finished position r (0-based) in its group.
  const ranks: Array<Array<{ id: string; name: string }>> = [];
  // Stage 8 · F8: fair play (when the order uses it) and each group's draw of lots.
  const extraFor = await rankExtrasFor((trow ?? {}) as { settings?: unknown; tiebreaker_rules?: unknown }, tableMatches as Array<{ id: string; team_a_id?: string | null; team_b_id?: string | null }>, tournamentId);
  // N-R7-S1 (SCR-T-S03): a group whose qualifying places are still level on every
  // tie-break waits for the organiser's draw of lots (setLots seeds it then) —
  // the team-id order the table shows "until lots are drawn" isn't a result.
  const bestNextOn = (() => { const s0 = settingsOf(trow as { settings?: unknown }); return !!(s0.bestThirds || s0.bestNext != null); })();
  for (const label of labels) {
    const detail = rankTeamsDetailed(groupTeams[label], tableMatches, tiebreakerRules, pts, extraFor(label));
    const live = detail.order.filter((id) => !outIds.has(id));
    const places = new Set(live.slice(0, qualsPerGroup + (bestNextOn ? 1 : 0)));
    if (detail.level.some((cl) => { const c = cl.filter((id) => !outIds.has(id)); return c.length > 1 && c.every((id) => (globalStats.get(id)?.played ?? 0) > 0) && c.some((id) => places.has(id)); })) return null; // as the table's "level" note
  }
  const rankedGroups: string[][] = []; // N-R7-S12: each group's order, to rank a tier across the groups
  for (const label of labels) {
    const orderedIds = rankTeams(groupTeams[label], tableMatches, tiebreakerRules, pts, extraFor(label)).filter((id) => !outIds.has(id)); // audit #54
    rankedGroups.push(orderedIds);
    for (let r = 0; r < qualsPerGroup; r++) {
      const id = orderedIds[r];
      if (id) (ranks[r] ??= []).push({ id, name: nameOf[id] ?? 'Team' });
    }
  }
  // Seed strongest-first across groups: within a rank tier, order by points then
  // team_id so byes fall on the strongest qualifiers.
  const tierCmp = (a: { id: string }, b: { id: string }) =>
    ptsOf(b.id) - ptsOf(a.id) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  // Stage 10 · TT2: the seeds who skipped the groups come first (in seed order),
  // then each tier — placed so a group's qualifiers land in opposite halves.
  const directSeeds = settingsOf(trow as { settings?: unknown }).directSeeds ?? 0;
  const direct = directSeeds > 0 ? (await allRows<{ team_id: string; seed: number | null; entered_at: string | null; team: { name?: string } | null }>(() => supabase
    .from('tournament_entries').select('team_id, seed, entered_at, team:teams!team_id(name)')
    .eq('tournament_id', tournamentId).eq('status', 'approved').is('group_label', null)
    .order('seed', { ascending: true, nullsFirst: false }).order('entered_at', { ascending: true }).order('team_id', { ascending: true })))
    : [];
  for (const d of direct) nameOf[d.team_id] = d.team?.name ?? 'Team';
  const groupOfId = new Map<string, string>();
  for (const label of labels) for (const tid of groupTeams[label]) groupOfId.set(tid, label);
  const orderedIds = placeGroupTiersApart(
    direct.map((d) => d.team_id),
    // N-R7-S12 (SPP1-TEN-117): a tier in the order the best-placed teams across the groups are ranked
    // (points, difference, scored per game played, then the tie-breaks that compare teams from
    // different groups) — by points alone a winner with a worse difference could take the bye.
    ranks.map((tier, r) => { const ids = (tier ?? []).map((t) => t.id); const best = bestPlacedAcrossGroups(rankedGroups, r, ids.length, globalStats, tiebreakerRules, { ...extraFor(''), matches: tableMatches, pts }).filter((id) => ids.includes(id)); return best.length === ids.length ? best : (tier ?? []).slice().sort(tierCmp).map((t) => t.id); }),
    (tid) => groupOfId.get(tid),
    ko1.length * 2,
  );
  const seeds: TeamSlot[] = orderedIds.map((tid) => ({ id: tid, name: nameOf[tid] ?? 'Team' }));
  // BUILD 4.5: the best next-placed teams across the groups fill the byes —
  // the lowest seeds, so they meet the group winners.
  // Stage 8: or the number the organiser chose (bestNext), ranked by the same tie-break order.
  const st8 = settingsOf(trow as { settings?: unknown });
  if (st8.bestThirds || st8.bestNext != null) {
    const open = ko1.length * 2 - seeds.length;
    // D-22 (+ L3 DA S1): "fill the byes" fills the drawn bracket's own open places (its size was fixed at the draw,
    // seeds straight through included) — a seed who withdrew since leaves a place to fill, not a bye. The
    // organiser's number (bestNext) stays as it was.
    const count = st8.bestNext != null ? Math.min(open, bestNextCount(st8, labels.map((l) => groupTeams[l].length), qualsPerGroup)) : Math.max(0, open);
    const ranked = labels.map((label) => rankTeams(groupTeams[label], tableMatches, tiebreakerRules, pts, extraFor(label)).filter((id) => !outIds.has(id))); // audit #54
    for (const id of bestPlacedAcrossGroups(ranked, qualsPerGroup, count, globalStats, tiebreakerRules, { ...extraFor(''), matches: tableMatches, pts })) seeds.push({ id, name: nameOf[id] ?? 'Team' });
  }
  if (seeds.length < 2) return null;
  // FORMATS (28 Sep): cross-pair, so group mates don't meet straight away.
  const groupOfTeam = new Map<string, string>();
  for (const label of labels) for (const id of groupTeams[label]) groupOfTeam.set(id, label);
  const seedNo = new Map(seeds.map((x, i) => [x.id, i + 1])); // N-R7-S12: a clash swaps with the nearest lower seed
  // E64 final L3 FC-N3: a first round named at the draw before item 42 (its stored places match the old bye move,
  // not the new) gets its teams where those names said; any other draw follows item 42. Stored rows aren't rewritten.
  const byeMove = drawnByeMove(ko1 as Array<{ team_a_name?: string | null; team_b_name?: string | null }>, labels, qualsPerGroup, ko1.length * 2,
    direct.map((d) => ({ id: d.team_id, name: nameOf[d.team_id] ?? 'Team' })), bestNextOn);
  const crossed = crossGroupFirstRound(seededRound1(seeds, ko1.length * 2), (id) => groupOfTeam.get(id), (id) => seedNo.get(id), byeMove);
  // BUILD 4.13: and same-club qualifiers apart, without undoing the cross-pairing.
  const clubOfTeam = new Map((entries ?? []).map((e: { team_id: string; club?: string | null }) => [e.team_id, e.club ?? null]));
  const round1 = settingsOf(trow as { settings?: unknown }).separateClubs
    ? separateClubsInRound1(crossed, (tid) => clubOfTeam.get(tid) ?? null, (x, y) => groupOfTeam.get(x) === groupOfTeam.get(y))
    : crossed;

  if (opts.plan) return ko1.map((k, i) => ({ id: k.id as string, a: round1[i]?.a ?? null, b: round1[i]?.b ?? null }));
  // Board audit round 2 (the S1 class): a seeded slot is this draw's claim ("already seeded" above). Closing check B1
  // (18 Dec 2026, decision 2): the seeding is all or nothing — its slots AND its byes (each moved on with every read and
  // write checked, then the knockout read back). Anything that fails puts the whole knockout back as it was before this
  // seeding (its place names; no bye decided), the organisers are told, and the next result or the hourly sweep seeds it
  // whole — never part-seeded, never a bye left behind and read as done.
  const before = await allRows<KoSnap>(() => supabase.from('matches').select(KO_SNAP_COLS).eq('tournament_id', tournamentId).is('group_label', null));
  try {
    for (let m = 0; m < ko1.length; m++) {
      const mu = round1[m] ?? { a: null, b: null };
      await drawWrite(true, supabase
        .from('matches')
        .update({
          team_a_id: mu.a?.id ?? null,
          team_b_id: mu.b?.id ?? null,
          team_a_name: mu.a?.name ?? (mu.b ? 'BYE' : 'TBD'),
          team_b_name: mu.b?.name ?? (mu.a ? 'BYE' : 'TBD'),
        })
        .eq('id', ko1[m].id), 'A knockout place');
    }
    for (let m = 0; m < ko1.length; m++) {
      const mu = round1[m] ?? { a: null, b: null };
      if (!!mu.a?.id !== !!mu.b?.id) await resolveMatchWinner(ko1[m].id, (mu.a?.id ?? mu.b?.id) as string, true);
    }
    await assertDrawByesSettled(tournamentId, (q) => q.is('group_label', null));
  } catch (e) {
    const back = await putKnockoutBack(tournamentId, before);
    await drawNotSavedNotice(tournamentId, 'The knockout'); // decision 2: said plainly, with the retry
    throw new Error(`The knockout wasn\u2019t seeded (${e instanceof Error ? e.message : String(e)}); ${back ? 'put back to be seeded again' : 'not all put back just now (the hourly sweep finishes it)'}.`);
  }
  return null;
}

/** Closing check B1 · the knockout's rows as they stood before a seeding (what a failed seeding puts back). */
type KoSnap = { id: string; status: string; team_a_id: string | null; team_b_id: string | null; team_a_name: string | null; team_b_name: string | null; winner_team_id: string | null };
const KO_SNAP_COLS = 'id, status, team_a_id, team_b_id, team_a_name, team_b_name, winner_team_id';
/** Each knockout row a failed seeding changed, back as it was. true when every one landed (each write checked). */
async function putKnockoutBack(tournamentId: string, before: KoSnap[]): Promise<boolean> {
  try {
    const now = new Map((await allRows<KoSnap>(() => supabase.from('matches').select(KO_SNAP_COLS).eq('tournament_id', tournamentId).is('group_label', null))).map((r) => [r.id, r]));
    let ok = true;
    for (const b of before) {
      const n = now.get(b.id);
      if (!n || (['status', 'team_a_id', 'team_b_id', 'team_a_name', 'team_b_name', 'winner_team_id'] as const).every((k) => n[k] === b[k])) continue;
      const { error } = await supabase.from('matches').update({ status: b.status, team_a_id: b.team_a_id, team_b_id: b.team_b_id, team_a_name: b.team_a_name, team_b_name: b.team_b_name, winner_team_id: b.winner_team_id }).eq('id', b.id);
      if (error) ok = false;
    }
    if (!ok) console.error('[draw] a failed knockout seeding not all put back', tournamentId); // eslint-disable-line no-console
    return ok;
  } catch (e) {
    console.error('[draw] a failed knockout seeding not put back', tournamentId, e instanceof Error ? e.message : e); // eslint-disable-line no-console
    return false;
  }
}

/**
 * P2C-24 (Dipak, 1 Dec 2026) · a group result corrected after the knockout is drawn: what it changes in the first
 * round. `override` is the change (see maybeSeedKnockout). Each first-round match whose teams would differ is
 * listed; the change is refused when one of them has started (a bye that already moved its team on counts as
 * started once the match it fed has started). Not seeded yet → nothing to change (the draw seeds as before).
 */
export async function knockoutChangeFor(tournamentId: string, override?: Map<string, Record<string, unknown> | null>, baseOverride?: Map<string, Record<string, unknown> | null>):
  Promise<{ seeded: boolean; plan: KoPlan | null; changed: string[]; refusal: string | null }> {
  const ko1 = (await allRows(() => supabase.from('matches')
    .select('id, team_a_id, team_b_id, team_a_name, team_b_name, status, winner_team_id, next_match_id, next_slot, voided_at')
    .eq('tournament_id', tournamentId).is('group_label', null).is('bracket', null).eq('round', 1), 'match_no')) as Array<Record<string, any>>;
  const seeded = ko1.some((k) => k.team_a_id || k.team_b_id);
  if (!seeded) return { seeded, plan: null, changed: [], refusal: null };
  // The change's own effect: the first round planned without it and with it (a withdrawal since the draw, or
  // anything else that already moved the knockout, is in both and so changes nothing here).
  const before = await maybeSeedKnockout(tournamentId, { plan: true, override: baseOverride }); // P2C-6: a match being corrected, as it stood
  const plan = await maybeSeedKnockout(tournamentId, { plan: true, override });
  const started = async (k: Record<string, any>) => {
    const bye = !!k.team_a_id !== !!k.team_b_id;
    if (!bye) return k.status !== 'scheduled' && k.status !== 'cancelled' && !k.voided_at;
    if (!k.next_match_id) return false;
    const nx = await mustRead(supabase.from('matches').select('status, voided_at').eq('id', k.next_match_id).maybeSingle(), 'the next round');
    return !!nx && nx.status !== 'scheduled' && nx.status !== 'cancelled' && !nx.voided_at;
  };
  const changed: string[] = [];
  for (const k of ko1) {
    const p = plan?.find((x) => x.id === k.id); const q = before?.find((x) => x.id === k.id);
    if ((p?.a?.id ?? null) === (q?.a?.id ?? null) && (p?.b?.id ?? null) === (q?.b?.id ?? null)) continue;
    if (await started(k)) return { seeded, plan, changed, refusal: 'This changes who plays a knockout match that has started, so it can’t change now.' };
    changed.push(k.id as string);
  }
  return { seeded, plan, changed, refusal: null };
}

/** P2C-24 · re-fill the changed first-round matches (a bye's moved team taken back first); both sides are told. */
export async function applyKnockoutChange(tournamentId: string, change: { plan: KoPlan | null; changed: string[] }, actorId: string | null = null, cause = 'a group result changed'): Promise<void> {
  // Closing check B1 (the class: a follow-on write's error ignored): the re-fill is all or nothing — each write checked, a
  // bye moved on with every step checked; anything that fails puts the knockout back as it was and says so (throws)
  const before = change.changed.length ? await allRows<KoSnap>(() => supabase.from('matches').select(KO_SNAP_COLS).eq('tournament_id', tournamentId).is('group_label', null)) : [];
  try {
    await applyKnockoutChangeRows(tournamentId, change);
  } catch (e) {
    const back = await putKnockoutBack(tournamentId, before);
    if (back && e instanceof ReadFailed) throw e; // a failed read, all put back: its route answers 503 READ_FAILED as before
    throw new Error(`The knockout wasn\u2019t changed (${e instanceof Error ? e.message : String(e)})${back ? '' : '; not all put back just now'}.`);
  }
  await tellKnockoutChange(tournamentId, change, before, actorId, cause);
}

async function applyKnockoutChangeRows(tournamentId: string, change: { plan: KoPlan | null; changed: string[] }): Promise<void> {
  for (const id of change.changed) {
    const k = await mustRead(supabase.from('matches').select('id, team_a_id, team_b_id, team_a_name, team_b_name, status, winner_team_id, next_match_id, next_slot').eq('id', id).maybeSingle(), 'the knockout match');
    if (!k) continue;
    // a bye that moved its team on: take it back out of the next round (that match hasn't started — checked)
    if (!!k.team_a_id !== !!k.team_b_id && k.next_match_id && k.winner_team_id) {
      const col = k.next_slot === 'A' ? 'team_a' : 'team_b';
      await drawWrite(true, supabase.from('matches').update({ [`${col}_id`]: null, [`${col}_name`]: 'TBD' }).eq('id', k.next_match_id).eq(`${col}_id`, k.winner_team_id).eq('status', 'scheduled'), 'The bye\u2019s team, out of the next round,');
    }
    const p = change.plan?.find((x) => x.id === id);
    const a = p?.a ?? null; const b = p?.b ?? null;
    await drawWrite(true, supabase.from('matches').update({
      team_a_id: a?.id ?? null, team_b_id: b?.id ?? null,
      team_a_name: a?.name ?? (b ? 'BYE' : 'TBD'), team_b_name: b?.name ?? (a ? 'BYE' : 'TBD'),
      status: 'scheduled', winner_team_id: null, score_summary: {}, result_type: null,
    }).eq('id', id), 'A knockout match\u2019s new teams');
    if (!!a?.id !== !!b?.id) await resolveMatchWinner(id, (a?.id ?? b?.id) as string, true);
  }
}

/** P2C-24 · audit A7: each knockout match whose teams changed is logged, and both sides are told (after the change stands). */
/** Exported for the unpaged-reads test. */
export async function tellKnockoutChange(tournamentId: string, change: { plan: KoPlan | null; changed: string[] }, before: KoSnap[], actorId: string | null, cause: string): Promise<void> {
  for (const id of change.changed) {
    const k = before.find((x) => x.id === id);
    if (!k) continue;
    const was = [k.team_a_id, k.team_b_id].filter(Boolean) as string[];
    const p = change.plan?.find((x) => x.id === id);
    const a = p?.a ?? null; const b = p?.b ?? null;
    // audit A7 (P2C-8 B): the knockout fixture's teams changed — a fixture change everyone sees
    // (the cause in its own field, not as a quoted reason — it isn't the organiser's words; nothing logged if the names stand)
    const was2 = { team_a_name: (k as { team_a_name?: string | null }).team_a_name ?? null, team_b_name: (k as { team_b_name?: string | null }).team_b_name ?? null };
    const now2 = { team_a_name: a?.name ?? (b ? 'BYE' : 'TBD'), team_b_name: b?.name ?? (a ? 'BYE' : 'TBD') };
    if (was2.team_a_name !== now2.team_a_name || was2.team_b_name !== now2.team_b_name) {
      await logChange({ tournament_id: tournamentId, kind: 'fixture_changed', actor_id: actorId, match_id: id, before: was2, after: { ...now2, cause } });
    }
    const now = [a?.id, b?.id].filter(Boolean) as string[];
    const told = [...new Set([...was, ...now])];
    try {
      const { data: members } = told.length ? await pagedRead(() => supabase.from('team_members').select('user_id').in('team_id', told)) : { data: [] };
      await notifyUsers(((members ?? []) as Array<{ user_id: string }>).map((x) => x.user_id), {
        type: 'tournament_updated', title: 'The knockout changed',
        body: `A corrected group result changed this knockout match: ${a?.name ?? 'TBD'} v ${b?.name ?? (a ? 'a bye' : 'TBD')}.`,
        data: { tournamentId, matchId: id },
      });
    } catch { /* best effort */ }
  }
}


// Auto-generates match fixtures from approved entries. Supports:
//   knockout → single elimination bracket, all rounds linked (any team count)
//   round_robin/league → every team plays every other (N*(N-1)/2 matches)
//   groups_knockout → round-robin groups (round 0) + a linked KO bracket seeded
//                     from group standings once the group stage completes
//
// SCHEDULING: every fixture is placed into a real slot (date + time + ground) by
// the round-aware greedy scheduler (utils/scheduleFixtures) from the tournament's
// date range, daily window, ground count, and match duration. If the organiser
// didn't set the scheduling fields, a graceful fallback (single ground, sequential
// from start_date) keeps generation working. Forward-only: the scheduler only
// affects newly generated fixtures; completion/crown logic never reads
// scheduled_at, so existing flows are undisturbed.

// Build the scheduler config from the tournament row. When the daily window /
// duration aren't set, fall back to an unbounded single-ground sequential
// schedule so create still works. end_date absent (but window set) → single day.
/**
 * Audit #77: a start time moved inside the playing hours (IST): before the day
 * starts → that morning; too late to finish → the next morning.
 */
export function withinPlayingHours(ms: number, cfg: { dailyStartMin: number; dailyEndMin: number; durationMin: number }): number {
  const IST = 330 * 60_000;
  const local = new Date(ms + IST);
  const minute = local.getUTCHours() * 60 + local.getUTCMinutes();
  const dayStartUtc = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) - IST;
  if (minute < cfg.dailyStartMin) return dayStartUtc + cfg.dailyStartMin * 60_000;
  if (minute + cfg.durationMin > cfg.dailyEndMin) return dayStartUtc + 86_400_000 + cfg.dailyStartMin * 60_000;
  return ms;
}

/**
 * Audit #80 (Dipak): a NEW football tournament with a table and no points of
 * its own gets the sport's template written down (a shoot-out win 2, a loss 1),
 * so it keeps those points for good. Tournaments made before keep theirs: one
 * with no stored points still reads the old default (a shoot-out win is a win).
 */
export function withNewPoints(slug: string | null | undefined, format: string | null | undefined, settings: TournamentSettings | null): TournamentSettings | null {
  if (sportKeyOf(slug) !== 'football' || settings?.points) return settings;
  if (!['league', 'round_robin', 'groups_knockout', 'swiss'].includes(String(format ?? ''))) return settings;
  return { ...(settings ?? { v: 1 }), points: storedPoints(pointsPresetFor('football')) };
}

/** E64-014: a tournament's match length, as the scheduler reads it — its own, else its format's, else its sport's standard, else an hour. */
export function tournamentMatchMinutes(t: { match_duration_minutes?: unknown; match_rules?: unknown }, sportSlug: string | null | undefined): number {
  const fromFormat = sportSlug ? slotMinutes(sportSlug, (t.match_rules as { default?: Partial<MatchRules> } | null)?.default ?? null) : null;
  return Number(t.match_duration_minutes) || fromFormat || (sportSlug ? SPORT_SLOT_MINUTES[lengthKey(sportSlug)] : null) || 60;
}

export function buildTournamentScheduleConfig(
  t: any,
  startDateYmd: string,
  dayWindows?: Map<string, { startMin: number; endMin: number }>,
  sportSlug?: string | null,
): SchedulingConfig {
  // Stage 8 · F14: an unnamed area is "Pitch 2" / "Court 2" / "Board 2" by sport (cricket: "Ground 2", as before).
  const areaWord = sportSlug ? sportTerms(sportSlug).area : undefined;
  // Stage 9 · T14: no match length set — the format's (a pro set is short, best
  // of 5 long), else the sport's standard, else an hour.
  const fromFormat = sportSlug ? slotMinutes(sportSlug, (t.match_rules as { default?: Partial<MatchRules> } | null)?.default ?? null) : null;
  const duration = Number(t.match_duration_minutes) || fromFormat || (sportSlug ? SPORT_SLOT_MINUTES[lengthKey(sportSlug)] : null) || null;
  const hasWindow = !!(t.daily_start_time && t.daily_end_time && duration);
  if (!hasWindow) {
    // Oct 2026 (Dipak): no day hours — still across every court / ground the
    // organiser set (it put everything on Ground 1), with their match length and
    // gap when given, 9 am to 9 pm assumed. The app tells the organiser to add
    // day hours for a realistic schedule.
    return {
      startDateYmd, endDateYmd: null,
      dailyStartMin: 9 * 60, dailyEndMin: 21 * 60,
      durationMin: Math.max(1, duration ?? 60),
      bufferMin: Math.max(0, Number(t.buffer_minutes ?? 10)),
      groundCount: Math.max(1, Number(t.ground_count ?? 1) || 1),
      groundNames: Array.isArray(t.ground_names) ? (t.ground_names as string[]) : null,
      bounded: false,
      restMin: settingsOf(t).restMinutes ?? 0, // BUILD 4.9
      ...(settingsOf(t).playDays ? { playDays: settingsOf(t).playDays } : {}), // F-R1-1
      ...(areaWord ? { areaWord } : {}),
    };
  }
  return {
    startDateYmd,
    endDateYmd: (t.end_date as string) ?? startDateYmd,
    dailyStartMin: timeToMinutes(t.daily_start_time, 9 * 60),
    dailyEndMin: timeToMinutes(t.daily_end_time, 21 * 60),
    durationMin: Math.max(1, duration ?? 60),
    bufferMin: Math.max(0, Number(t.buffer_minutes ?? 10)),
    groundCount: Math.max(1, Number(t.ground_count ?? 1)),
    groundNames: Array.isArray(t.ground_names) ? (t.ground_names as string[]) : null,
    bounded: true,
    dayWindows: dayWindows && dayWindows.size > 0 ? dayWindows : undefined,
    restMin: settingsOf(t).restMinutes ?? 0, // BUILD 4.9
    ...(settingsOf(t).playDays ? { playDays: settingsOf(t).playDays } : {}), // F-R1-1
    ...(areaWord ? { areaWord } : {}),
  };
}

// Load per-day window overrides (tournament_days) into a Map<'YYYY-MM-DD', {startMin,endMin}>.
// Read defensively so generation still runs if migration 063 hasn't been applied.
/** Exported for the unpaged-reads test. */
export async function loadDayWindows(tournamentId: string): Promise<Map<string, { startMin: number; endMin: number }>> {
  const map = new Map<string, { startMin: number; endMin: number }>();
  try {
    // Badminton gap 1: an event plays in its tournament's day windows.
    const { data: own } = await supabase.from('tournaments').select('parent_id').eq('id', tournamentId).maybeSingle();
    const windowsOf = (own as { parent_id?: string | null } | null)?.parent_id || tournamentId;
    const { data } = await pagedRead(() => supabase
      .from('tournament_days')
      .select('day_date, start_time, end_time')
      .eq('tournament_id', windowsOf));
    for (const row of data ?? []) {
      const ymd = String(row.day_date).slice(0, 10);
      map.set(ymd, {
        startMin: timeToMinutes(row.start_time, 9 * 60),
        endMin: timeToMinutes(row.end_time, 21 * 60),
      });
    }
  } catch {
    // table missing / read error → no overrides (single-window behavior).
  }
  return map;
}

// Persist per-day window overrides (tournament_days). Accepts an array of
// { day_date, start_time, end_time }; upserts by (tournament_id, day_date).
// Only rows that DIFFER from the default need to be sent (the FE does this).
async function upsertDayWindows(tournamentId: string, rows: any): Promise<void> {
  if (!Array.isArray(rows) || rows.length === 0) return;
  const valid = rows
    .filter((r) => r && r.day_date && r.start_time && r.end_time)
    .map((r) => ({
      tournament_id: tournamentId,
      day_date: String(r.day_date).slice(0, 10),
      start_time: r.start_time,
      end_time: r.end_time,
    }));
  if (valid.length === 0) return;
  try {
    await supabase.from('tournament_days').upsert(valid, { onConflict: 'tournament_id,day_date' });
  } catch {
    // best-effort; table may not exist until migration 063 is applied.
  }
}

// Fixture shape of a single-elim bracket (round 1 carries the real round-1
// matchups; later rounds are TBD). Mirrors insertSingleElim's round numbering.
export function bracketShape(round1: Array<{ a: TeamSlot | null; b: TeamSlot | null }>, thirdPlace = false, maxRounds: number | null = null): FixtureShape[] {
  const bracketSize = round1.length * 2;
  // Stage 9 · T7: a qualifying draw stops after its rounds (no third place).
  const roundsCount = Math.min(Math.max(1, Math.round(Math.log2(bracketSize))), maxRounds ?? Infinity);
  if (maxRounds != null) thirdPlace = false;
  const shape: FixtureShape[] = [];
  for (let r = roundsCount; r >= 1; r--) {
    const matchesInRound = bracketSize / Math.pow(2, r);
    for (let m = 0; m < matchesInRound; m++) {
      const a = r === 1 ? round1[m].a : null;
      const b = r === 1 ? round1[m].b : null;
      // N-R7-252 (Step 2 B10, SPP2-VOL-008): a bye is decided at the draw — it
      // takes no court time, so the real round-1 matches start first.
      if (r === 1 && !!a?.id !== !!b?.id) continue;
      // BUILD 4.12: with a third-place match the final is scheduled second in
      // its round (it's played last), the third-place match first — see
      // finalSlotKey / thirdPlaceSlotKey.
      shape.push({ round: r, match_no: r === roundsCount && hasThirdPlace(thirdPlace, roundsCount) ? 1 : m, team_a_id: a?.id ?? null, team_b_id: b?.id ?? null });
    }
  }
  if (hasThirdPlace(thirdPlace, roundsCount)) shape.push({ round: roundsCount, match_no: 0, team_a_id: null, team_b_id: null });
  return shape;
}

/** BUILD 4.12: a third-place match needs semi-finals (a bracket of 4 or more). */
function hasThirdPlace(on: boolean, roundsCount: number): boolean {
  return on && roundsCount >= 2;
}

// Compute the schedule from a set of match rows and assign scheduled_at +
// ground_label to each in place. Returns {ok:false,error} on a capacity failure.
function applyScheduleToRows(
  rows: any[], cfg: SchedulingConfig, fallbackIso: string,
): { ok: true } | { ok: false; error: string } {
  const shape: FixtureShape[] = rows.map((r) => ({
    round: r.round, match_no: r.match_no, team_a_id: r.team_a_id, team_b_id: r.team_b_id,
  }));
  const sched = buildSchedule(shape, cfg);
  if (!sched.ok) return { ok: false, error: sched.error };
  for (const r of rows) {
    const slot = sched.assignments.get(keyOf(r.round, r.match_no));
    r.scheduled_at = slot?.scheduled_at ?? fallbackIso;
    r.ground_label = slot?.ground_label ?? null;
  }
  return { ok: true };
}

/**
 * SC-48's claim, given back. B08-F3: a schedule that didn't fit answered 400
 * but kept the claim — fixtures_generated true, no fixtures — so the next try
 * said "already generated", entries were refused, and the app hid Generate and
 * Add team. Every early return after the claim releases it.
 */
async function releaseFixtureClaim(tournamentId: string): Promise<void> {
  // Closing check B1 (the class: a follow-on write's error ignored): the take-back is checked too — one that didn't land
  // throws, so the draw answers "couldn't all be taken back" (partial), never "nothing changed"
  await drawWrite(true, supabase.from('tournaments').update({ fixtures_generated: false }).eq('id', tournamentId), 'The draw\u2019s claim, given back,');
  // BD-7 review SF-2: a random / rating draw writes its order as seeds before the fixtures — a draw that fails takes them back
  const t = await mustRead(supabase.from('tournaments').select('settings').eq('id', tournamentId).maybeSingle(), 'the draw\u2019s settings');
  const seeding = settingsOf(t as { settings?: unknown }).seeding;
  if (seeding === 'random' || seeding === 'rating') await drawWrite(true, supabase.from('tournament_entries').update({ seed: null }).eq('tournament_id', tournamentId), 'The seeds, taken back,');
}

export async function generateFixtures(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  // Board audit round 2 (the S1 class): the games this draw writes — taken out again when it fails part-way, so a retry
  // never finds half a draw beside the new one.
  let drawnHere: { before: Set<string> | null } | null = null; // set once THIS request holds the claim
  try {
    const { id } = req.params;
    const { data: tournament } = await supabase
      .from('tournaments')
      .select('id, status, sport_id, format, city_id, venue, start_date, end_date, created_by, daily_start_time, daily_end_time, match_duration_minutes, buffer_minutes, ground_count, ground_names, match_rules, settings, is_parent, parent_id, entry_kind')
      .eq('id', id)
      .maybeSingle();
    if (!tournament) return res.status(404).json({ error: 'Tournament not found' });
    if (!(await isTournamentOrganiser(id, userId))) {
      return res.status(403).json({ error: 'Only the organiser can generate fixtures' });
    }
    // Badminton gap 1: each event is drawn on its own.
    if ((tournament as { is_parent?: boolean }).is_parent) {
      return res.status(409).json({ error: 'Make the draw for each event.', code: 'DRAW_PER_EVENT' });
    }
    // Badminton gap 7: a singles / doubles event's fixtures take their players as line-ups.
    syncAfterSuccess(res, () => fillEntryLineups(String(id)));
    // …and its tournament's status follows (the draw can make an event live).
    if ((tournament as { parent_id?: string | null }).parent_id) syncAfterSuccess(res, () => refreshParentOf(String(id)));
    // B08-F4: a draw on a cancelled (or finished) tournament wrote a fresh status
    // over it — "cancelled" came back as "upcoming" with a fixture scheduled.
    if (tournament.status === 'cancelled' || tournament.status === 'completed') {
      return res.status(409).json({
        error: tournament.status === 'cancelled' ? 'This tournament was cancelled.' : 'This tournament is finished.',
        code: 'TOURNAMENT_FINISHED',
      });
    }

    // SC-378: approved entries in a DETERMINISTIC order. There was no ORDER BY
    // at all, so the row order was whatever Postgres happened to return — the
    // same tournament could bracket differently on two generations, and byes
    // fell on arbitrary teams. Order: the organiser's explicit `seed` when set
    // (1 = strongest), then entry time, then team_id as the terminator so the
    // sequence is total and repeatable.
    const fetched = await allRows(() => supabase
      .from('tournament_entries')
      .select('id, team_id, seed, entered_at, group_label, club, team:teams!team_id(id, name, short_name)')
      .eq('tournament_id', id)
      .eq('status', 'approved')
      .order('seed', { ascending: true, nullsFirst: false })
      .order('entered_at', { ascending: true })
      .order('team_id', { ascending: true }));
    // BUILD 4.6: the tournament's seeding — entry time, a random draw, or the
    // organiser's seeds (absent: seeds when set, then entry time, as above).
    const seeding = settingsOf(tournament as { settings?: unknown }).seeding ?? null;
    // BUILD 4.12: the semi-final losers play for third place.
    const thirdPlace = !!settingsOf(tournament as { settings?: unknown }).thirdPlace;
    const doubleElim = !!settingsOf(tournament as { settings?: unknown }).doubleElim; // Stage 11 · PB4
    // Stage 9 · T7: a qualifying draw's rounds; a main draw waits for its qualifying draws.
    const qualRounds = settingsOf(tournament as { settings?: unknown }).qualifying?.rounds ?? null;
    const pendingQ = await qualifyingPending(tournament as { id: string; parent_id: string | null });
    if (pendingQ.length) return res.status(409).json({ error: `Finish the qualifying first (${pendingQ.join(', ')}): the qualifiers go into this draw.`, code: 'QUALIFYING_PENDING' });
    // Stage 9 · T8: a consolation draw waits for its losers.
    const consWait = await consolationWaiting(tournament as { id: string; parent_id: string | null; settings: unknown });
    if (consWait) return res.status(409).json({ error: consWait, code: 'CONSOLATION_WAITING' });
    // BUILD 4.13: keep same-club entries apart (their club label).
    const separateClubs = !!settingsOf(tournament as { settings?: unknown }).separateClubs;
    const clubOfTeam = new Map((fetched ?? []).map((e: { team_id: string; club?: string | null }) => [e.team_id, e.club ?? null]));
    const clubOf = (tid: string) => clubOfTeam.get(tid) ?? null;
    // BD-7 (AD-32): by rating — each entry's players' rating in this sport (a pair / team: the average of those with
    // one); an entry with none follows the rated ones, in entry order. The order is written down as the seeds, below.
    const typedSeeds = seeding === 'rating' ? typedDrawRatings(tournament as { settings?: unknown }, ((fetched ?? []) as Array<{ team_id: string }>).map((r) => r.team_id)) : null;
    if (typedSeeds) {
      // CH-5 B: by the typed federation ratings, as typed; none typed = unrated (after the rated, in entry order).
      for (const r of (fetched ?? []) as Array<{ team_id: string; rating?: number | null }>) r.rating = typedSeeds.get(r.team_id) ?? null;
    } else if (seeding === 'rating') {
      const rows = (fetched ?? []) as Array<{ team_id: string; rating?: number | null }>;
      // review SF-1: rated = has played in this sport (a profile saved for preferences alone holds the 1200 default);
      // BG-F1: chess seeds by the rating at the tournament's speed (else the overall one)
      const ratingOf = await entryRatingsFor(tournament as RatingTournament, rows.map((r) => r.team_id), { playedOnly: true });
      for (const r of rows) r.rating = ratingOf.get(r.team_id)?.rating ?? null;
    }
    const entries = drawOrder((fetched ?? []) as Array<{ id: string; team_id: string; seed?: number | null; entered_at?: string | null; group_label?: string | null; team?: unknown }>, seeding);
    const teams = (entries ?? []).map((e: any) => ({
      id: e.team_id,
      name: (e.team as any)?.name ?? 'TBD',
    }));
    // BUILD 1.13: the group the organiser put each team in, if any.
    const groupEntries = (entries ?? []).map((e: any) => ({ id: e.team_id as string, label: (e.group_label as string | null) ?? null }));

    if (teams.length < 2) {
      return res.status(400).json({ error: 'At least 2 approved teams required' });
    }
    // BUILD 4.14: a team's roster can change after it entered — the draw checks
    // every team against the category again, naming who no longer fits.
    const drawCategory = settingsOf(tournament as { settings?: unknown }).category;
    if (drawCategory) {
      const drawT = { ...(tournament as { start_date?: string | null; settings?: unknown; name?: string | null }), id: String(id) }; // SEC-W-3b
      for (const t of teams) {
        // BG-F1: drawT is the whole tournament row (sport_id, match_rules, format: the speed a band reads) with its id
        const { why, confirm, pair } = await categoryRefusalFor(drawCategory, t.id, drawT as RatingTournament & typeof drawT,
          typedBandRating(tournament as { settings?: unknown }, t.id), { actor: userId, organiser: true }); // CH-5 B: the typed rating
        if (why) return res.status(400).json({ error: `${t.name}: ${why}`, code: 'CATEGORY' });
        // SEC-W-3b (audit B1): a player who joined since and whose birth date is private confirms they fit first
        if (confirm.length) {
          const notAsked = await askToConfirmFit(drawT, confirm.map((c) => c.id), userId, undefined, pair); // SEC-W-3c: this pair
          if (notAsked) return res.status(notAsked.status).json(notAsked.body); // F-1e
          return res.status(409).json({ error: `${t.name}: ${confirmFitWords(confirm.map((c) => c.name))} Make the draw once they have.`, code: 'CONFIRM_FIT', confirm_user_ids: confirm.map((c) => c.id) });
        }
      }
    }
    // BUILD 1.10: a group of one has no matches and the knockout never seeds.
    if (String(tournament.format ?? '').toLowerCase() === 'groups_knockout') {
      const why = groupsDrawRefusal(groupEntries.slice(Math.min(settingsOf(tournament as { settings?: unknown }).directSeeds ?? 0, Math.max(0, groupEntries.length - 2))), await getGroupsConfig(id)); // TT2: the seeds straight through play no group
      if (why) return res.status(400).json({ error: why, code: 'GROUPS_TOO_SMALL' });
    }

    // SC-48: DB-level atomic claim to prevent the fixture-generation RACE. The
    // old "count existing matches" guard let two concurrent requests both see 0
    // and both generate (→ duplicated fixtures). Postgres serializes concurrent
    // UPDATEs on the same row, so exactly ONE request flips
    // fixtures_generated false→true and gets a row back; the losers get 0 rows
    // and are rejected. The flag is reset in the catch below if generation
    // itself fails, so a genuine error still allows a retry.
    const nowIso = new Date().toISOString();
    const { data: claim, error: claimErr } = await supabase
      .from('tournaments')
      .update({ fixtures_generated: true, updated_at: nowIso })
      .eq('id', id)
      .eq('fixtures_generated', false)
      .select('id');
    if (claimErr) return res.status(500).json({ error: sanitizeError(claimErr) });
    if (!claim || claim.length === 0) {
      // SC-128: the claim failed → fixtures_generated is already true. Normally that
      // means the bracket exists (→ 409). BUT a HARD crash between this claim and the
      // match-insert can leave fixtures_generated=true with ZERO matches — a stuck
      // tournament (every retry → 409 forever, no bracket). Recover ONLY that case.
      const matchCount = await mustCount(supabase // round 2 (class sweep): a failed count is not "no bracket"
        .from('matches')
        .select('id', { count: 'exact', head: true })
        .eq('tournament_id', id), 'the draw\u2019s games');
      if ((matchCount && matchCount > 0) || String(tournament.format) === 'ladder' // T16: a ladder is set with no matches
        || (String(tournament.format) === 'swiss' && settingsOf(tournament as { settings?: unknown }).swiss?.draft)) { // CH-020 (a): a checked Swiss's round 1 waits as a draft
        // Real bracket exists — genuinely already generated.
        return res.status(409).json({ error: 'Fixtures already generated for this tournament.' });
      }
      // 0 matches could also be a CONCURRENT in-progress generation (claimed, not yet
      // inserted — SC-48). Distinguish by staleness: a normal generation inserts within
      // ~1s, so flag=true + 0 matches + a >60s-old timestamp = genuinely crash-stuck.
      // The updated_at CAS also SERIALIZES concurrent recoveries: exactly one wins the
      // refresh, the rest see a fresh timestamp → 409. No new duplicate-bracket race.
      const staleBefore = new Date(Date.now() - 60_000).toISOString();
      const { data: recover } = await supabase
        .from('tournaments')
        .update({ updated_at: nowIso })
        .eq('id', id)
        .eq('fixtures_generated', true)
        .lt('updated_at', staleBefore)
        .select('id');
      if (!recover || recover.length === 0) {
        // In-progress generation (fresh timestamp) or another recovery already won.
        return res.status(409).json({ error: 'Fixtures already generated for this tournament.' });
      }
      // Won the stuck-state recovery (flag already true, 0 matches, stale) → regenerate.
    }
    drawnHere = { before: null };
    drawnHere.before = new Set((await allRows<{ id: string }>(() => supabase.from('matches').select('id').eq('tournament_id', id))).map((m) => m.id));

    // BUILD 4.6: a random draw is written down as seeds 1…N, so the order it
    // made can be seen (and explained) after the draw.
    if (seeding === 'random' || seeding === 'rating') { // BD-7: a rating order is written down as seeds too
      for (let i = 0; i < entries.length; i++) {
        await drawWrite(true, supabase.from('tournament_entries').update({ seed: i + 1 }).eq('id', entries[i]!.id), 'A seed of the draw'); // closing check B1 (class)
      }
    }

    const startDateYmd = (tournament.start_date ?? ymd()) as string; // audit #77: India's date
    const fallbackStartIso = new Date(`${startDateYmd}T00:00:00.000Z`).toISOString();
    const dayWindows = await loadDayWindows(id);
    const schedCfg = buildTournamentScheduleConfig(tournament, startDateYmd, dayWindows, await sportSlugOf(tournament.sport_id));
    // Badminton gap 3: an event shares its tournament's courts and players with
    // the other events — the slots they hold are taken, and a player's matches
    // across events are kept apart with the rest between them.
    const sharedSched = await sharedScheduleFor(tournament as { id: string; parent_id?: string | null }, entries.map((e) => String(e.team_id)), startDateYmd, schedCfg.durationMin);
    if (sharedSched) Object.assign(schedCfg, sharedSched);
    const format = (tournament.format ?? 'knockout').toLowerCase();
    // BUILD 1.3: tournament cricket fixtures had no overs, so they played the
    // 20-over default while NRR never knew the quota (the ICC all-out rule
    // charges a bowled-out side its full overs). They now carry it.
    const sportSlug = normSportSlug((await getSport(tournament.sport_id as string))?.slug);
    // BUILD 2.4: each fixture takes its stage's rules — the organiser's
    // tournaments.match_rules (group / knockout / final, falling back to
    // default), else the sport's standard — with format / overs in step for
    // older apps. (BUILD 1.3's T20 / 20 is cricket's standard.)
    const tournamentRules = (tournament as { match_rules?: unknown }).match_rules ?? null;
    const stageDefaults = (stage: Stage): Record<string, unknown> => {
      const rules = fixtureRulesFor(sportSlug, tournamentRules, stage, (tournament as { entry_kind?: string }).entry_kind);
      const legacy = legacyFromRules(sportSlug, rules);
      return { format: legacy.format, ...(sportSlug === 'cricket' ? { overs: legacy.overs } : {}), rules };
    };
    const fixtureDefaults: Record<string, unknown> = stageDefaults('group');
    const base: BracketBase = {
      stageDefaults,
      fixtureDefaults,
      sport_id: tournament.sport_id,
      tournament_id: id,
      venue: tournament.venue ?? null,
      city_id: tournament.city_id ?? null,
      created_by: userId,
      fallbackStartIso,
    };

    if (format === 'knockout') {
      // Schedule the whole bracket up front (round-aware: QF slots before SF
      // before the Final), then insert with each row placed in its slot.
      //
      // SC-378: a DIRECT knockout is now seeded with the same standard bracket
      // the groups→KO path already used (seededRound1/SC-58): seed 1 opposite
      // the lowest seed, seeds 1 and 2 in opposite halves, top seeds meeting as
      // late as possible — and because a slot whose seed number exceeds the
      // field is a bye, the byes land on the TOP seeds, which is the standard
      // rule. It used to call buildRound1, which paired teams by raw array
      // index, so byes fell on whoever happened to sit at positions M..n.
      const seeded = seededRound1(teams, nextPow2(teams.length));
      const seedNoOf = new Map(teams.map((x, i) => [x.id, i + 1]));
      const round1 = separateClubs ? separateClubsInRound1(seeded, clubOf, undefined, (tid) => seedNoOf.get(tid)) : seeded; // BUILD 4.13; N-R7-S4: higher seeds swap within their pot
      // N-R7-259: the back-draw places the main draw's byes leave without a match take no slot.
      const deByes = doubleElim ? backByes(Math.max(1, Math.round(Math.log2(round1.length * 2))), round1.map((p) => !(p.a?.id && p.b?.id))) : undefined;
      const shape = [...bracketShape(round1, thirdPlace, qualRounds), ...(doubleElim ? deScheduleShape(Math.max(1, Math.round(Math.log2(round1.length * 2))), deByes) : [])]; // N-R7-253
      const sched = buildSchedule(shape, schedCfg);
      if (!sched.ok) { await releaseFixtureClaim(id); return res.status(400).json({ error: sched.error, code: 'SCHEDULE_CAPACITY' }); }
      const slotFor = (r: number, m: number): SlotAssign | undefined => sched.assignments.get(keyOf(r, m));
      // Stage 11 · PB4: double elimination — a back draw, the final and a reset beside the main draw.
      const { byeMatchIds, byeWinner } = doubleElim ? await insertDoubleElim(base, round1, slotFor, deByes) : await insertSingleElim(base, round1, slotFor, thirdPlace, qualRounds);
      // Closing check B1 (decision 2): each bye moved on with every read and write checked (its player is known from the
      // draw — no read), then the draw read back; a bye left behind throws and the catch below takes the draw back out
      for (const byeId of byeMatchIds) await resolveMatchWinner(byeId, byeWinner[byeId]!, true);
      await assertDrawByesSettled(id, (q) => q);
      // F-52: drawing the fixtures is preparation, not a start whistle. This goes
      // live only if the start date has arrived; otherwise the hourly sweep
      // (sweepTournamentsDue) flips it on the day.
      await drawWrite(true, supabase.from('tournaments')
        .update({ status: statusAfterFixtures(tournament.start_date as string | null) })
        .eq('id', id), 'The draw\u2019s status');
      const { count } = await supabase
        .from('matches')
        .select('id', { count: 'exact', head: true })
        .eq('tournament_id', id);
      return res.json({ success: true, matchesCreated: count ?? 0, format });
    }

    const matchRows: any[] = [];

    // Stage 9 · T16: a ladder's first order (positions 1…N, the draw's order); no matches until a challenge.
    if (format === 'ladder') {
      // closing check B1 (class): each place and the status checked — a ladder with no order is no ladder (taken back)
      for (let i = 0; i < entries.length; i++) await drawWrite(true, supabase.from('tournament_entries').update({ seed: i + 1 }).eq('id', entries[i]!.id), 'A place on the ladder');
      await drawWrite(true, supabase.from('tournaments').update({ status: statusAfterFixtures(tournament.start_date as string | null) }).eq('id', id), 'The ladder\u2019s status');
      return res.json({ success: true, matchesCreated: 0, format });
    }
    // Stage 9 · T16: a box league's first round — boxes of the size, a round robin in each.
    if (format === 'box') {
      const bx = settingsOf(tournament as { settings?: unknown }).box ?? BOX_DEFAULT;
      const rows = await boxRoundRows(entries.map((e) => ({ entryId: String(e.id), teamId: String(e.team_id) })), bx.size, 1, new Map(teams.map((t) => [t.id, t.name])),
        { sport_id: tournament.sport_id, tournament_id: id, venue: tournament.venue ?? null, city_id: tournament.city_id ?? null, created_by: userId, fixtureDefaults });
      const sched = applyScheduleToRows(rows, schedCfg, fallbackStartIso);
      if (!sched.ok) { await releaseFixtureClaim(id); return res.status(400).json({ error: sched.error, code: 'SCHEDULE_CAPACITY' }); }
      if (rows.length) { const { error } = await supabase.from('matches').insert(rows).select('id'); if (error) throw new Error('fixture insert failed'); }
      const boxSet = await writeSettings(id, (cur) => ({ ...cur, box: { ...bx, round: 1 } }), { columns: { status: statusAfterFixtures(tournament.start_date as string | null) } });
      if (!boxSet.ok) throw new Error('The boxes\u2019 round wasn\u2019t saved.'); // closing check B1 (class): taken back below
      return res.json({ success: true, matchesCreated: rows.length, format });
    }

    if (format === 'swiss') {
      // BUILD 4.15: round 1 now (top half v bottom half); each later round is
      // paired when the one before it is finished (swissAfterResult).
      const rounds = settingsOf(tournament as { settings?: unknown }).swiss?.rounds ?? 0;
      if (rounds < 2 || rounds > swissMaxRounds(teams.length)) { // audit #63: an odd field plays as many rounds as players
        await releaseFixtureClaim(id);
        return res.status(400).json({ error: `${teams.length} players can play at most ${plural(swissMaxRounds(teams.length), 'Swiss round', 'Swiss rounds')} without meeting twice; this one has ${rounds}.`, code: 'SWISS_ROUNDS' });
      }
      // Stage 12 · CH2: FIDE's round 1 (colours only in chess), the pairing numbers fixed from here on,
      // and any byes asked for round 1 before the draw.
      const swSet = settingsOf(tournament as { settings?: unknown }).swiss;
      const tpn = teams.map((t) => t.id);
      const req1 = tpn.flatMap((tid) => { const k = swSet?.requests?.[tid]?.['1']; return k ? [{ team: tid, kind: k as SwissByeKind }] : []; });
      const sportSlug = normSportSlug((await getSport(tournament.sport_id as string))?.slug);
      const r1 = dutchFirstRound(tpn.filter((tid) => !req1.some((q) => q.team === tid)), sportSlug === 'chess');
      void swissFirstRound; // BUILD 4.15's round 1 is kept for older tests; the draw uses FIDE's.
      const nameOfId = new Map(teams.map((t) => [t.id, t.name]));
      const rows = swissRoundRows(r1, 1, nameOfId, { sport_id: tournament.sport_id, tournament_id: id, venue: tournament.venue ?? null, city_id: tournament.city_id ?? null, created_by: userId, fixtureDefaults }, { requested: req1 });
      const sched = applyScheduleToRows(rows.filter((r) => !r.score_summary?.bye), schedCfg, fallbackStartIso);
      if (!sched.ok) { await releaseFixtureClaim(id); return res.status(400).json({ error: sched.error, code: 'SCHEDULE_CAPACITY' }); }
      for (const r of rows) if (r.score_summary?.bye) r.scheduled_at = rows.find((x) => !x.score_summary?.bye)?.scheduled_at ?? fallbackStartIso;
      // CH-020 (a) (Dipak, 16 Dec 2026): "I check each round first" — round 1 too waits on the Pairings desk as a draft
      // (no match rows, so no player, follower, public read, notification or export sees it) until the organiser or an
      // arbiter publishes it (publishSwissRound writes it as the draw would have: swissFirstRoundRows). The schedule was
      // checked above, so a draw that can't fit is still refused here.
      if (swSet?.check === true) {
        const drafted = await writeSettings(id, (cur) => ({ ...cur, swiss: { ...(swSet ?? {}), rounds, paired: 0, tpn, draft: { round: 1, pairs: r1.pairs, bye: r1.bye } } }), { columns: { status: statusAfterFixtures(tournament.start_date as string | null) } });
        if (!drafted.ok) throw new Error('Round 1\u2019s pairings weren\u2019t saved.'); // closing check B1 (class): never "waiting" with no round
        const desk = (await swissDeskPeople(id).catch(() => [] as string[])).filter((u) => u !== userId);
        if (desk.length) await notifyUsers(desk, { type: 'tournament_updated', title: 'Round 1 pairings are ready', body: 'Check them, swap if needed, then publish.', data: { tournamentId: id } }, { actorId: userId }).catch(() => undefined);
        return res.json({ success: true, matchesCreated: 0, format, waiting_round: 1 });
      }
      const { error } = await supabase.from('matches').insert(rows).select('id');
      if (error) throw new Error('fixture insert failed');
      // closing check B1 (class): round 1 counts as paired, with its pairing numbers, only once this lands — else taken back
      const pairedSet = await writeSettings(id, (cur) => ({ ...cur, swiss: { ...(swSet ?? {}), rounds, paired: 1, tpn } }), { columns: { status: statusAfterFixtures(tournament.start_date as string | null) } });
      if (!pairedSet.ok) throw new Error('Round 1 wasn\u2019t marked paired.');
      // Stage 12 follow-up: requests still waiting for round 1 can't be met now.
      await declineStaleByeRequests(id, 1).catch(() => 0);
      return res.json({ success: true, matchesCreated: rows.length, format });
    }

    if (format === 'round_robin' || format === 'league') {
      // round_robin = single round-robin (N*(N-1)/2 matches). league = DOUBLE
      // round-robin / home-and-away (N*(N-1) matches): each pair plays twice with
      // team_a/team_b (home/away) swapped on the second leg. Standings aggregate
      // both legs automatically (computeStats/rankTeams iterate every match).
      const doubleLeg = format === 'league';
      let mno = 0;
      // Stage 12 · CH9: FIDE's Berger tables, every sport — numbered rounds, and each side's
      // colour (chess: team A is White) or home / away alternating; a league's second half is
      // the first with sides reversed.
      const berger = bergerRounds(teams.length, doubleLeg);
      for (let r = 0; r < berger.length; r++) {
        {
          for (const [h, a] of berger[r]!) {
            matchRows.push({
              sport_id: tournament.sport_id,
              tournament_id: id,
              team_a_id: teams[h].id,
              team_b_id: teams[a].id,
              team_a_name: teams[h].name,
              team_b_name: teams[a].name,
              venue: tournament.venue ?? null,
              city_id: tournament.city_id ?? null,
              status: 'scheduled',
              score_summary: {},
              created_by: userId,
              round: r + 1,
              match_no: mno,
              is_ranked: true, // SC-251: round-robin / league matches are ranked too.
              ...fixtureDefaults,
            });
            mno++;
          }
        }
      }
      // Schedule: team-conflict matters here (everyone plays everyone) — no team
      // may sit in two matches in the same time-slot.
      const schedRR = applyScheduleToRows(matchRows, schedCfg, fallbackStartIso);
      if (!schedRR.ok) { await releaseFixtureClaim(id); return res.status(400).json({ error: schedRR.error, code: 'SCHEDULE_CAPACITY' }); }
      if (matchRows.length > 0) {
        const { error } = await supabase.from('matches').insert(matchRows).select('id');
        if (error) throw new Error('fixture insert failed');
      }
      // F-52: drawing the fixtures is preparation, not a start whistle. This goes
      // live only if the start date has arrived; otherwise the hourly sweep
      // (sweepTournamentsDue) flips it on the day. Closing check B1 (class): checked — taken back when it doesn't land.
      await drawWrite(true, supabase.from('tournaments')
        .update({ status: statusAfterFixtures(tournament.start_date as string | null) })
        .eq('id', id), 'The draw\u2019s status');
      return res.json({ success: true, matchesCreated: matchRows.length, format });
    }

    if (format === 'groups_knockout') {
      // Round-robin groups (round 0), then an empty KO bracket seeded from the
      // group standings once the group stage completes (maybeSeedKnockout).
      // SC-58: group count + qualifiers-per-group are organizer-configurable
      // (migration 038); fall back to the historical 4-per-group / top-2.
      const gcfg = await getGroupsConfig(id);
      // Stage 10 · TT2: the top seeds go straight into the knockout (a group
      // the organiser put them in doesn't apply); the rest play the groups.
      const directN = Math.min(settingsOf(tournament as { settings?: unknown }).directSeeds ?? 0, Math.max(0, groupEntries.length - 2));
      const directIds = new Set(groupEntries.slice(0, directN).map((e) => e.id));
      // BUILD 1.13: groupsPlan keeps a group the organiser set and fills the
      // rest smallest-first (the old round-robin deal when nothing is set).
      const plan = planGroups(groupEntries.filter((e) => !directIds.has(e.id)), gcfg);
      if (!plan.ok) { await releaseFixtureClaim(id); return res.status(400).json({ error: plan.refusal, code: 'GROUPS_TOO_SMALL' }); }
      const numGroups = plan.groups.length;
      const qualsPerGroup = gcfg.qualifiersPerGroup;
      const slotOf = new Map(teams.map((t) => [t.id, t]));
      // BUILD 4.13: spread same-club entries across the groups (a team the
      // organiser put in a group stays there).
      const placed = new Set(groupEntries.filter((e) => e.label).map((e) => e.id));
      const groupIds = separateClubs ? separateClubsInGroups(plan.groups.map((g) => g.ids), clubOf, placed) : plan.groups.map((g) => g.ids);
      const groups: TeamSlot[][] = groupIds.map((ids) => ids.map((tid) => slotOf.get(tid)!));

      let mno = 0;
      for (let g = 0; g < groups.length; g++) {
        const label = plan.groups[g]!.label;
        for (const t of groups[g]) {
          // closing check B1 (class): a team's group is the draw — never games drawn with a team in no group (taken back)
          await drawWrite(true, supabase.from('tournament_entries').update({ group_label: label }).eq('tournament_id', id).eq('team_id', t.id), 'A team\u2019s group');
        }
      }
      // Stage 10 · TT7: each group in seeded order (the top seeds meet last), the
      // groups' rounds interleaved so a player rests while the others play.
      const groupChess = normSportSlug((await getSport(tournament.sport_id as string))?.slug) === 'chess';
      const groupGames = seededGroupFixtures(groups);
      for (const fx of groupChess ? balanceColours(groupGames, (x) => x.id) : groupGames) { // N-R7-S22: chess colours even
        matchRows.push({
          sport_id: tournament.sport_id,
          tournament_id: id,
          team_a_id: fx.a.id,
          team_b_id: fx.b.id,
          team_a_name: fx.a.name,
          team_b_name: fx.b.name,
          venue: tournament.venue ?? null,
          city_id: tournament.city_id ?? null,
          status: 'scheduled',
          score_summary: {},
          created_by: userId,
          round: 0,
          match_no: mno,
          group_label: plan.groups[fx.group]!.label,
          is_ranked: true, // SC-251: group-stage matches are ranked too.
          ...fixtureDefaults,
        });
        mno++;
      }
      // Stage 8: room for the best next-placed teams the organiser chose too.
      const koSize = groupsKnockoutSize(numGroups, qualsPerGroup, settingsOf(tournament as { settings?: unknown }).bestNext, directN);
      // The seeds straight through: no group; in seed order.
      for (const tid of directIds) await drawWrite(true, supabase.from('tournament_entries').update({ group_label: null }).eq('tournament_id', id).eq('team_id', tid), 'A seed straight into the knockout'); // closing check B1 (class)
      const koRound1 = Array.from({ length: koSize / 2 }, () => ({ a: null as TeamSlot | null, b: null as TeamSlot | null }));
      // Schedule the group stage (round 0) AND the KO bracket (rounds 1..R)
      // together so the group stage entirely precedes the knockout in time.
      const gkShape: FixtureShape[] = [
        ...matchRows.map((r) => ({ round: r.round, match_no: r.match_no, team_a_id: r.team_a_id, team_b_id: r.team_b_id })),
        ...bracketShape(koRound1, thirdPlace),
        ...(doubleElim ? deScheduleShape(Math.max(1, Math.round(Math.log2(koRound1.length * 2)))) : []), // N-R7-253
      ];
      const schedGK = buildSchedule(gkShape, schedCfg);
      if (!schedGK.ok) { await releaseFixtureClaim(id); return res.status(400).json({ error: schedGK.error, code: 'SCHEDULE_CAPACITY' }); }
      for (const r of matchRows) {
        const slot = schedGK.assignments.get(keyOf(r.round, r.match_no));
        r.scheduled_at = slot?.scheduled_at ?? fallbackStartIso;
        r.ground_label = slot?.ground_label ?? null;
      }
      // Decision 2 (Dipak, 17 Dec 2026): the group games and the whole knockout are written together, in one statement —
      // never the groups without their knockout (or half of it).
      const drawRows: Array<Record<string, unknown>> = [...matchRows];
      if (doubleElim) await insertDoubleElim(base, koRound1, (r, m) => schedGK.assignments.get(keyOf(r, m)), undefined, drawRows); // Stage 11 · PB4
      else await insertSingleElim(base, koRound1, (r, m) => schedGK.assignments.get(keyOf(r, m)), thirdPlace, null, null, drawRows);
      // N-R7-149: the knockout's first round says whose places they are ('Winner A' v 'Runner-up B') until the groups are played.
      // E64 decisions D-23 (G2-002, Dipak 30 Nov 2026): a double elimination's main draw too (it read TBD v TBD) —
      // its first round is the same single-elimination round (bracket null), seeded the same way by maybeSeedKnockout.
      // Decision 2: named before they are written (it was a write per game after).
      {
        const st0 = settingsOf(tournament as { settings?: unknown });
        const ph = groupKnockoutPlaceholders(plan.groups.map((g) => g.label), qualsPerGroup, koSize, [...directIds].map((tid) => slotOf.get(tid)!).filter(Boolean), !!(st0.bestThirds || st0.bestNext != null));
        for (const k of drawRows) {
          if (k.group_label != null || k.bracket != null || Number(k.round) !== 1) continue;
          const p = ph[Number(k.match_no)];
          if (p) { k.team_a_name = p.a; k.team_b_name = p.b; }
        }
      }
      await insertDrawRows(drawRows);

      // F-52: drawing the fixtures is preparation, not a start whistle. This goes
      // live only if the start date has arrived; otherwise the hourly sweep
      // (sweepTournamentsDue) flips it on the day. Closing check B1 (class): checked — taken back when it doesn't land.
      await drawWrite(true, supabase.from('tournaments')
        .update({ status: statusAfterFixtures(tournament.start_date as string | null) })
        .eq('id', id), 'The draw\u2019s status');
      const { count } = await supabase
        .from('matches')
        .select('id', { count: 'exact', head: true })
        .eq('tournament_id', id);
      return res.json({ success: true, matchesCreated: count ?? 0, format });
    }

    // Unsupported format after claiming — release the flag so it isn't stuck.
    await releaseFixtureClaim(id);
    return res.status(400).json({ error: `Unsupported format: ${format}` });
  } catch (e) {
    // SC-48: generation failed after the atomic claim — release the flag so the
    // organiser can retry (otherwise the tournament would be permanently locked).
    // Board audit round 2 (the S1 class): and the games it wrote before failing go (a retry draws them all afresh), the
    // seeds a random / rating draw wrote too (releaseFixtureClaim).
    let undone = true;
    try {
      // only a claim this request won is released (a failure before it never frees another request's draw)
      if (drawnHere?.before) {
        const was = drawnHere.before;
        const made = (await allRows<{ id: string }>(() => supabase.from('matches').select('id').eq('tournament_id', String(req.params.id)))).map((m) => m.id).filter((x) => !was.has(x));
        if (made.length) { const d = await deleteWithReason('matches', made, userId, 'draw failed part-way: taken out to be drawn again'); if (d.error) throw new Error(d.error); }
        await releaseFixtureClaim(String(req.params.id));
      } else if (drawnHere) await releaseFixtureClaim(String(req.params.id));
    } catch (undoErr) {
      undone = false;
      console.error('[draw] a failed draw was not fully taken back', req.params.id, undoErr instanceof Error ? undoErr.message : undoErr); // eslint-disable-line no-console
    }
    // Decision 2 (Dipak, 17 Dec 2026): a draw that failed is said plainly — nothing of it is kept — with a retry. Closing
    // check B1: after the claim that holds for a failed read too (a bye's next match unread): the draw was taken back.
    if (!drawnHere && e instanceof ReadFailed) return res.status(503).json({ ...READ_FAILED_BODY, code: e.code });
    if (drawnHere) {
      console.error('[draw] not saved', req.params.id, e instanceof Error ? e.message : e); // eslint-disable-line no-console -- why, for the logs
      return res.status(503).json(undone
        ? { error: 'The draw wasn’t saved, so nothing changed. Try again.', code: 'DRAW_NOT_SAVED' }
        : { error: 'The draw failed part-way and couldn’t all be taken back just now. Use “Make the draw again” to start it afresh.', code: 'DRAW_NOT_SAVED', partial: true });
    }
    return res.status(500).json({ error: 'Internal server error' });
  }
}


/**
 * Stage 9 · T7 · GET /tournaments/:id/lucky-losers — the qualifying draws'
 * final-round losers who aren't in this main draw (organisers only).
 */
export async function getLuckyLosers(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  const { id } = req.params;
  const { data: t } = await supabase.from('tournaments').select('id, parent_id, fixtures_generated').eq('id', id).maybeSingle();
  if (!t) return res.status(404).json({ error: 'Tournament not found' });
  if (!(await isTournamentOrganiser(String(id), userId))) return res.status(403).json({ error: 'Only the organiser sees lucky losers.' });
  return res.json({ lucky_losers: await luckyLosers(t as { id: string; parent_id: string | null }), draw_made: !!(t as { fixtures_generated?: boolean }).fixtures_generated });
}

/**
 * Stage 9 · T7 · POST /tournaments/:id/lucky-losers { team_id } — put a lucky
 * loser into a free place in the main draw (before the draw is made).
 */
export async function addLuckyLoser(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  const { id } = req.params;
  const teamId = (req.body ?? {}).team_id;
  if (typeof teamId !== 'string') return res.status(400).json({ error: 'Which lucky loser?', code: 'BAD_TEAM' });
  const { data: t } = await supabase.from('tournaments').select('id, parent_id, fixtures_generated, max_teams, status').eq('id', id).maybeSingle();
  if (!t) return res.status(404).json({ error: 'Tournament not found' });
  if (!(await isTournamentOrganiser(String(id), userId))) return res.status(403).json({ error: 'Only the organiser puts in a lucky loser.' });
  const tt = t as { id: string; parent_id: string | null; fixtures_generated?: boolean; max_teams?: number | null; status?: string };
  if (tt.fixtures_generated) return res.status(409).json({ error: 'The draw is made: a withdrawal now is a walkover.', code: 'DRAW_MADE' });
  if (!(await luckyLosers(tt)).some((l) => l.team_id === teamId)) return res.status(400).json({ error: 'That isn’t a lucky loser of this draw.', code: 'NOT_LUCKY_LOSER' });
  if (tt.max_teams) {
    const count = await mustCount(supabase.from('tournament_entries').select('id', { count: 'exact', head: true }).eq('tournament_id', tt.id).eq('status', 'approved'), 'the entries');
    if ((count ?? 0) >= tt.max_teams) return res.status(409).json({ error: 'The draw is full: a lucky loser takes a withdrawn place.', code: 'TOURNAMENT_FULL' });
  }
  // F120: the database has the last word on a full draw (two at once).
  if (!(await enterInto(tt.id, teamId, 'LL'))) {
    const { data: now } = await supabase.from('tournament_entries').select('status').eq('tournament_id', tt.id).eq('team_id', teamId).maybeSingle();
    if ((now as { status?: string } | null)?.status !== 'approved') return res.status(409).json({ error: 'The draw is full: a lucky loser takes a withdrawn place.', code: 'TOURNAMENT_FULL' });
  }
  return res.json({ ok: true });
}


// ── Stage 9 · T16 · ladders and box leagues ─────────────────────────────────

type LadderRow = { entry_id: string; team_id: string; name: string | null; seed: number | null };
type LadderMatch = { id: string; tournament_id: string; team_a_id: string | null; team_b_id: string | null; winner_team_id: string | null };

/** A ladder's order, top first: positions (seed), then newcomers by when they joined. */
export async function ladderOrder(tournamentId: string): Promise<LadderRow[]> {
  const rows = await allRows<{ id: string; team_id: string; seed: number | null; team: { name?: string } | null }>(() => supabase
    .from('tournament_entries').select('id, team_id, seed, entered_at, team:teams!team_id(name)')
    .eq('tournament_id', tournamentId).eq('status', 'approved')
    .order('seed', { ascending: true, nullsFirst: false }).order('entered_at', { ascending: true }).order('team_id', { ascending: true }));
  return rows.map((r) => ({ entry_id: r.id, team_id: r.team_id, name: r.team?.name ?? null, seed: r.seed }));
}

/** Write an order back as positions 1…N (only the rows that change). */
async function writeLadder(rows: LadderRow[], order: string[]): Promise<void> {
  const byTeam = new Map(rows.map((r) => [r.team_id, r]));
  for (let i = 0; i < order.length; i++) {
    const r = byTeam.get(order[i]!);
    if (r && r.seed !== i + 1) {
      const { error } = await supabase.from('tournament_entries').update({ seed: i + 1 }).eq('id', r.entry_id);
      if (error) throw new Error(error.message); // round 2: a place not saved is said, never a half-moved ladder read as done
    }
  }
}

/** Teams with a challenge to play (scheduled or live). */
async function ladderBusy(tournamentId: string): Promise<Set<string>> {
  const open = await allRows<{ team_a_id: string | null; team_b_id: string | null }>(() => supabase
    .from('matches').select('team_a_id, team_b_id').eq('tournament_id', tournamentId).in('status', ['scheduled', 'live']).is('voided_at', null));
  return new Set(open.flatMap((m) => [m.team_a_id, m.team_b_id]).filter((x): x is string => !!x));
}

type LadderMove = { before: string[]; after: string[]; at: string };

/**
 * After a ladder challenge (team A challenged team B): the winner's place.
 * Audit #75: each move is kept on its match (the order before and after), so a
 * corrected or voided result can be put right — the ladder goes back to the
 * order before that match, then this match (as it now stands) and every move
 * made since are applied again. Matches decided before this was kept (no move
 * recorded) are applied once, as before.
 */
export async function ladderAfterResult(m: LadderMatch): Promise<void> {
  // Board audit round 2 (class sweep): a failed read is never "not moved yet" (a second move) nor the default rule.
  const row = await mustRead(supabase.from('matches').select('score_summary').eq('id', m.id).maybeSingle(), 'the challenge');
  const prior = ((row as { score_summary?: Record<string, any> } | null)?.score_summary?.ladder_move ?? null) as LadderMove | null;
  if (prior) { await ladderReplayFrom(m.tournament_id, m.id); return; }
  if (!m.winner_team_id || !m.team_a_id || !m.team_b_id) return;
  const t = await mustRead(supabase.from('tournaments').select('settings').eq('id', m.tournament_id).maybeSingle(), 'the ladder\u2019s rule');
  const rows = await ladderOrder(m.tournament_id);
  const order = rows.map((r) => r.team_id);
  const next = ladderAfter(order, m.team_a_id, m.team_b_id, m.winner_team_id === m.team_a_id, settingsOf(t as { settings?: unknown }).ladder?.move ?? 'leapfrog');
  // Round 2 (the S1 class): the move is recorded first (a lost record moved it twice on the next try); a ladder write
  // that then fails puts the order and the record back, so the next try moves it once, whole.
  await recordLadderMove(m.id, { before: order, after: next, at: new Date().toISOString() });
  try {
    await writeLadder(rows, next);
  } catch (e) {
    await writeLadder(rows.map((r) => ({ ...r, seed: null })), order).catch(() => undefined);
    const back = await supabase.from('matches').select('score_summary').eq('id', m.id).maybeSingle();
    if (!back.error && back.data) {
      const { ladder_move: _gone, ...ss } = ((back.data as { score_summary?: Record<string, unknown> }).score_summary ?? {}) as Record<string, unknown>;
      void _gone;
      await supabase.from('matches').update({ score_summary: ss }).eq('id', m.id);
    }
    throw e;
  }
}

async function recordLadderMove(matchId: string, move: LadderMove): Promise<void> {
  // round 2: a failed read never writes the move over a score summary read as empty (the score would be lost)
  const row = await mustRead(supabase.from('matches').select('score_summary').eq('id', matchId).maybeSingle(), 'the challenge');
  const ss = { ...(((row as { score_summary?: object } | null)?.score_summary ?? {}) as Record<string, unknown>), ladder_move: move };
  const { error } = await supabase.from('matches').update({ score_summary: ss }).eq('id', matchId);
  if (error) throw new Error(error.message);
}

/** Audit #75: the ladder again from the order before `matchId`'s move: that match as it now stands, then every later move. */
async function ladderReplayFrom(tournamentId: string, matchId: string): Promise<void> {
  const t = await mustRead(supabase.from('tournaments').select('settings').eq('id', tournamentId).maybeSingle(), 'the ladder\u2019s rule');
  const how = settingsOf(t as { settings?: unknown }).ladder?.move ?? 'leapfrog';
  const all = await allRows<{ id: string; team_a_id: string | null; team_b_id: string | null; winner_team_id: string | null; status: string; voided_at: string | null; score_summary: Record<string, any> | null }>(() => supabase
    .from('matches').select('id, team_a_id, team_b_id, winner_team_id, status, voided_at, score_summary').eq('tournament_id', tournamentId));
  const moved = all.filter((x) => x.score_summary?.ladder_move).sort((a, b) => String(a.score_summary!.ladder_move.at).localeCompare(String(b.score_summary!.ladder_move.at)) || a.id.localeCompare(b.id));
  const from = moved.findIndex((x) => x.id === matchId);
  if (from < 0) return;
  let order: string[] = [...(moved[from]!.score_summary!.ladder_move.before as string[])];
  for (const x of moved.slice(from)) {
    const before = [...order];
    const counts = !x.voided_at && (x.status === 'completed' || x.status === 'abandoned') && x.winner_team_id && x.team_a_id && x.team_b_id;
    if (counts) {
      // Someone who joined since starts at the bottom, as they did.
      for (const id of [x.team_a_id!, x.team_b_id!]) if (!order.includes(id)) order.push(id);
      order = ladderAfter(order, x.team_a_id!, x.team_b_id!, x.winner_team_id === x.team_a_id, how);
    }
    await recordLadderMove(x.id, { ...(x.score_summary!.ladder_move as LadderMove), before, after: order });
  }
  // The ladder as it is now: everyone still on it, in the replayed order, then anyone who joined since.
  const rows = await ladderOrder(tournamentId);
  const on = new Set(rows.map((r) => r.team_id));
  const finalOrder = [...order.filter((id) => on.has(id)), ...rows.map((r) => r.team_id).filter((id) => !order.includes(id))];
  await writeLadder(rows, finalOrder);
}

/** The teams the caller plays for in this tournament (their entries). */
export async function myEntryTeams(userId: string, teamIds: string[], managersOnly = false): Promise<string[]> {
  if (!teamIds.length) return [];
  // 17 Dec 2026 (no quantity caps): a big ladder's every entry id in one `.in()` is past what a URL holds — in chunks.
  const data = await selectAllIn<{ team_id: string }>(teamIds, (ids, from, to) => {
    let q = supabase.from('team_members').select('team_id').eq('user_id', userId).in('team_id', ids);
    // E-084 (Round 6): a challenge is the team's call, like entering and withdrawing
    // (SC-267: captain or co-captain). Any member could make one, and became the
    // match's maker. A singles / doubles entry's players are its captain and co-captain.
    if (managersOnly) q = q.in('role', ['captain', 'vice_captain']);
    return q.order('team_id', { ascending: true }).range(from, to);
  }).catch(() => [] as Array<{ team_id: string }>); // a failed read: none, as the one read answered
  return Array.from(new Set(data.map((r) => r.team_id)));
}

/** GET /tournaments/:id/ladder — the order, who has a challenge open, and who the caller can challenge. */
export async function getLadder(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  const { id } = req.params;
  const { data: t } = await supabase.from('tournaments').select('id, format, settings, fixtures_generated, status').eq('id', id).maybeSingle();
  if (!t) return res.status(404).json({ error: 'Tournament not found' });
  if ((t as { format?: string }).format !== 'ladder') return res.status(409).json({ error: 'This isn’t a ladder.', code: 'NOT_LADDER' });
  const rows = await ladderOrder(String(id));
  const order = rows.map((r) => r.team_id);
  const busy = await ladderBusy(String(id));
  const mine = await myEntryTeams(userId, order);
  const managed = await myEntryTeams(userId, order, true); // E-084
  const l = settingsOf(t as { settings?: unknown }).ladder;
  const open = (t as { fixtures_generated?: boolean }).fixtures_generated && (t as { status?: string }).status !== 'completed' && (t as { status?: string }).status !== 'cancelled';
  return res.json({
    set: !!(t as { fixtures_generated?: boolean }).fixtures_generated,
    // E-084: `i_manage` — the caller makes this team's challenges (captain or co-captain).
    ladder: rows.map((r, i) => ({ position: i + 1, team_id: r.team_id, name: r.name, busy: busy.has(r.team_id), mine: mine.includes(r.team_id), i_manage: managed.includes(r.team_id) })),
    can_challenge: open ? Object.fromEntries(managed.map((me) => [me, order.filter((d) => challengeProblem(order, me, d, l, busy) === null)])) : {},
    reach: reachOf(l), // audit #64: none set → null (anyone above), not 3
    move: l?.move ?? 'leapfrog',
  });
}

/** POST /tournaments/:id/ladder/challenges { defender_team_id, challenger_team_id?, scheduled_at? } — a player (or the organiser for them) challenges up. */
export async function createLadderChallenge(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  const { id } = req.params;
  const body = (req.body ?? {}) as { defender_team_id?: unknown; challenger_team_id?: unknown; scheduled_at?: unknown };
  if (typeof body.defender_team_id !== 'string') return res.status(400).json({ error: 'Who are you challenging?', code: 'BAD_TEAM' });
  const { data: tRow } = await supabase.from('tournaments')
    .select('id, name, format, settings, fixtures_generated, status, sport_id, venue, city_id, match_rules, entry_kind').eq('id', id).maybeSingle();
  const t = tRow as Record<string, any> | null;
  if (!t) return res.status(404).json({ error: 'Tournament not found' });
  if (t.format !== 'ladder') return res.status(409).json({ error: 'This isn’t a ladder.', code: 'NOT_LADDER' });
  if (!t.fixtures_generated) return res.status(409).json({ error: 'The ladder isn’t set yet.', code: 'LADDER_NOT_SET' });
  if (t.status === 'completed' || t.status === 'cancelled') return res.status(409).json({ error: 'This ladder is finished.', code: 'TOURNAMENT_FINISHED' });
  const rows = await ladderOrder(String(id));
  const order = rows.map((r) => r.team_id);
  const organiser = await isTournamentOrganiser(String(id), userId);
  let challenger: string | null = null;
  if (typeof body.challenger_team_id === 'string') {
    const mine = await myEntryTeams(userId, [body.challenger_team_id], true);
    if (!organiser && !mine.length) {
      return (await myEntryTeams(userId, [body.challenger_team_id])).length
        ? res.status(403).json({ error: 'Only your team’s captain or a co-captain can make a challenge.', code: 'NOT_TEAM_MANAGER' })
        : res.status(403).json({ error: 'You can only challenge for yourself.', code: 'NOT_YOURS' });
    }
    challenger = body.challenger_team_id;
  } else {
    challenger = (await myEntryTeams(userId, order, true))[0] ?? null;
    if (!challenger) {
      return (await myEntryTeams(userId, order)).length
        ? res.status(403).json({ error: 'Only your team’s captain or a co-captain can make a challenge.', code: 'NOT_TEAM_MANAGER' })
        : res.status(403).json({ error: 'You aren’t on this ladder.', code: 'NOT_ON_LADDER' });
    }
  }
  const busy = await ladderBusy(String(id));
  const why = challengeProblem(order, challenger, body.defender_team_id, settingsOf(t).ladder, busy);
  if (why) return res.status(409).json({ error: why, code: 'CHALLENGE' });
  let when = new Date(Date.now() + 86400000);
  if (typeof body.scheduled_at === 'string') {
    const d = new Date(body.scheduled_at);
    if (Number.isNaN(d.getTime())) return res.status(400).json({ error: 'When is the match?', code: 'BAD_TIME' });
    when = d;
  }
  const sportSlug = normSportSlug((await getSport(t.sport_id as string))?.slug);
  const rules = fixtureRulesFor(sportSlug, t.match_rules ?? null, 'group', t.entry_kind);
  const legacy = legacyFromRules(sportSlug, rules);
  const nameOf = new Map(rows.map((r) => [r.team_id, r.name ?? 'Player']));
  const { count } = await supabase.from('matches').select('id', { count: 'exact', head: true }).eq('tournament_id', id);
  const { data: match, error } = await supabase.from('matches').insert({
    sport_id: t.sport_id, tournament_id: id, team_a_id: challenger, team_b_id: body.defender_team_id,
    team_a_name: nameOf.get(challenger), team_b_name: nameOf.get(body.defender_team_id),
    venue: t.venue ?? null, city_id: t.city_id ?? null, status: 'scheduled', score_summary: {}, created_by: userId,
    scheduled_at: when.toISOString(), round: 1, match_no: count ?? 0, is_ranked: true,
    format: legacy.format, rules, ...(sportSlug === 'cricket' ? { overs: legacy.overs } : {}),
  }).select('id, created_at').single();
  if (error || !match) return res.status(500).json({ error: 'The challenge wasn’t made. Try again.' });
  // N-R7-S5: two challenges made at the same moment both passed the busy check
  // above (neither match existed yet). One open challenge each: the earliest
  // open challenge of either player stands; a later one is taken back and
  // refused with the words a slower second tap gets.
  const made = match as { id: string; created_at?: string | null };
  const key = (m: { id: string; created_at?: string | null }) => `${m.created_at ?? ''}|${m.id}`;
  const { data: others } = await pagedRead(() => supabase.from('matches').select('id, created_at, team_a_id, team_b_id')
    .eq('tournament_id', id).in('status', ['scheduled', 'live']).is('voided_at', null).neq('id', made.id));
  const earlier = ((others ?? []) as Array<{ id: string; created_at?: string | null; team_a_id: string | null; team_b_id: string | null }>)
    .filter((m) => key(m) < key(made) && [m.team_a_id, m.team_b_id].some((x) => x === challenger || x === body.defender_team_id));
  if (earlier.length) {
    await deleteWithReason('matches', [made.id], userId, 'ladder challenge made at the same moment as another (N-R7-S5)');
    const taken = new Set(earlier.flatMap((m) => [m.team_a_id, m.team_b_id]).filter((x): x is string => !!x));
    return res.status(409).json({ error: challengeProblem(order, challenger, body.defender_team_id, settingsOf(t).ladder, taken) ?? 'They have a challenge to play first.', code: 'CHALLENGE' });
  }
  try { await fillEntryLineups(String(id)); } catch { /* best effort */ }
  const { data: mem } = await pagedRead(() => supabase.from('team_members').select('user_id').eq('team_id', body.defender_team_id));
  const ids = ((mem ?? []) as Array<{ user_id: string | null }>).map((r) => r.user_id).filter((x): x is string => !!x && x !== userId);
  if (ids.length) void notifyUsers(ids, { type: 'ladder_challenge', title: `Ladder challenge · ${t.name ?? 'the ladder'}`, body: `${nameOf.get(challenger)} challenged you (you’re ${order.indexOf(body.defender_team_id) + 1}, they’re ${order.indexOf(challenger) + 1}).`, data: { matchId: (match as { id: string }).id, tournamentId: String(id) } }, { actorId: userId });
  return res.json({ match_id: (match as { id: string }).id });
}

/** A box round's match rows: each box a round robin; entries take their box and place. */
async function boxRoundRows(
  order: Array<{ entryId: string; teamId: string }>, size: number, round: number, nameOf: Map<string, string>,
  base: { sport_id: unknown; tournament_id: string; venue: unknown; city_id: unknown; created_by: string; fixtureDefaults: Record<string, unknown> },
  labelsLater = false, // A4 sibling: the next round writes the boxes only once its games are saved (writeBoxLabels)
): Promise<any[]> {
  const rows: any[] = [];
  const boxes = boxesOf(order, size);
  let mno = 0;
  if (!labelsLater) await writeBoxLabels(order, size);
  // Stage 10 · TT7: each box in seeded order (its top players meet last), boxes interleaved.
  const boxChess = normSportSlug((await getSport(String(base.sport_id)))?.slug) === 'chess';
  const boxGames = seededGroupFixtures(boxes);
  for (const fx of boxChess ? balanceColours(boxGames, (x) => x.teamId) : boxGames) { // N-R7-S22
    rows.push({
      sport_id: base.sport_id, tournament_id: base.tournament_id,
      team_a_id: fx.a.teamId, team_b_id: fx.b.teamId,
      team_a_name: nameOf.get(fx.a.teamId) ?? 'Player', team_b_name: nameOf.get(fx.b.teamId) ?? 'Player',
      venue: base.venue, city_id: base.city_id, status: 'scheduled', score_summary: {}, created_by: base.created_by,
      round, match_no: mno++, group_label: String(fx.group + 1), is_ranked: true, ...base.fixtureDefaults,
    });
  }
  return rows;
}

/** Each entry's box and place for a round (box 1 first, top first). */
async function writeBoxLabels(order: Array<{ entryId: string; teamId: string }>, size: number): Promise<void> {
  const boxes = boxesOf(order, size);
  let place = 0;
  for (let b = 0; b < boxes.length; b++) {
    // closing check B1 (class): each box place checked — a round's boxes are part of it (its caller takes the round back)
    for (const e of boxes[b]!) await drawWrite(true, supabase.from('tournament_entries').update({ group_label: String(b + 1), seed: ++place }).eq('id', e.entryId), 'A box place');
  }
}

/** Each box's table for the current round, box 1 first (team ids, top first). */
export async function boxTables(tournamentId: string, t: { settings?: unknown; tiebreaker_rules?: unknown; sport_id?: string }): Promise<string[][]> {
  const round = settingsOf(t).box?.round ?? 1;
  // N-FMT-4 (launch test plan): a player who withdrew still PLAYED their games — ranked with them (as the
  // Boxes tab ranks), then left out of moving up and of the crown. Leaving them out of the ranking
  // dropped every game against them, so the box's top could differ from the one the Boxes tab showed.
  const entries = await allRows<{ team_id: string; group_label: string | null; status: string }>(() => supabase
    .from('tournament_entries').select('team_id, group_label, seed, status').eq('tournament_id', tournamentId).in('status', ['approved', 'withdrawn']).not('group_label', 'is', null).order('seed', { ascending: true, nullsFirst: false }));
  const matches = await allRows(() => supabase
    .from('matches').select('id, team_a_id, team_b_id, winner_team_id, status, score_summary, overs, group_label')
    .eq('tournament_id', tournamentId).eq('round', round).in('status', ['completed', 'abandoned']).is('voided_at', null));
  const pts = await tournamentPoints(t as any);
  const extraFor = await rankExtrasFor(t as { settings?: unknown; tiebreaker_rules?: unknown }, matches as Array<{ id: string }>, tournamentId);
  const labels = Array.from(new Set(entries.map((e) => e.group_label!))).sort((a, b) => Number(a) - Number(b));
  return labels.map((g) => {
    const ids = entries.filter((e) => e.group_label === g).map((e) => e.team_id);
    const playing = new Set(entries.filter((e) => e.group_label === g && e.status === 'approved').map((e) => e.team_id));
    return rankTeams(ids, (matches as any[]).filter((m) => m.group_label === g), ((t.tiebreaker_rules ?? []) as any[]), pts, extraFor(g)).filter((x) => playing.has(x));
  });
}

/**
 * POST /tournaments/:id/box/next-round — the organiser closes a box round:
 * the top of each box up, the bottom down, newcomers into the bottom box, and
 * the next round's matches. Every match of the round is played or voided first.
 */
export async function nextBoxRound(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  const { id } = req.params;
  const { data: tRow } = await supabase.from('tournaments')
    .select('id, name, format, settings, fixtures_generated, status, sport_id, venue, city_id, match_rules, entry_kind, tiebreaker_rules, start_date, daily_start_time, daily_end_time, match_duration_minutes, buffer_minutes, ground_count, ground_names').eq('id', id).maybeSingle();
  const t = tRow as Record<string, any> | null;
  if (!t) return res.status(404).json({ error: 'Tournament not found' });
  if (!(await isTournamentOrganiser(String(id), userId))) return res.status(403).json({ error: 'Only the organiser starts the next round.' });
  if (t.format !== 'box') return res.status(409).json({ error: 'This isn’t a box league.', code: 'NOT_BOX' });
  if (!t.fixtures_generated) return res.status(409).json({ error: 'Make the boxes first.', code: 'BOX_NOT_SET' });
  if (t.status === 'completed' || t.status === 'cancelled') return res.status(409).json({ error: 'This box league is finished.', code: 'TOURNAMENT_FINISHED' });
  const bx = settingsOf(t).box ?? BOX_DEFAULT;
  const round = bx.round ?? 1;
  const open = await mustCount(supabase.from('matches').select('id', { count: 'exact', head: true }) // round 2: a failed count is not "none open"
    .eq('tournament_id', id).eq('round', round).in('status', ['scheduled', 'live']).is('voided_at', null), 'the round\u2019s matches');
  if (open) return res.status(409).json({ error: `${plural(open, 'match', 'matches')} of round ${round} still to play — play or void ${open === 1 ? 'it' : 'them'} first.`, code: 'BOX_ROUND_OPEN' });
  // One next round, even if two taps land together (a CAS on the round).
  const claimed = await writeSettings(String(id), (cur) => ({ ...cur, box: { ...bx, round: round + 1 } }), {
    columns: { updated_at: new Date().toISOString() }, narrow: (q) => q.eq('settings->box->>round', String(round)),
  });
  if (!claimed.ok) return res.status(409).json({ error: 'The next round has already started.', code: 'BOX_ROUND_STARTED' });
  // A4 sibling (board audit) · round 2 (the S1 class): anything that fails between the claim and the saved games — a
  // read, the schedule, the insert — puts the round back, so the next tap starts it (never a round with no games).
  // closing check B1 (the class): the put-back checked (a claim left standing is put back by the hourly sweep: said so)
  const putBack = () => writeSettings(String(id), (cur) => ({ ...cur, box: { ...(cur.box ?? bx), round } }), {
    columns: { updated_at: new Date().toISOString() }, narrow: (q) => q.eq('settings->box->>round', String(round + 1)),
  }).then((w) => w.ok, () => false);
  let placed: Array<{ entryId: string; teamId: string }> = []; let before: Map<string, string | null>; let made = 0; let boxCount = 0; let madeIds: string[] = [];
  /** each entry's box and place before this round moved them (put back when the round isn't saved) */
  let placesBefore = new Map<string, { group_label: string | null; seed: number | null }>();
  try {
    const tables = await boxTables(String(id), t);
    const joiners = await allRows<{ id: string; team_id: string }>(() => supabase.from('tournament_entries').select('id, team_id, entered_at')
      .eq('tournament_id', id).eq('status', 'approved').is('group_label', null).order('entered_at', { ascending: true }));
    const order = nextBoxOrder(tables, bx.up, bx.down, joiners.map((j) => j.team_id));
    boxCount = boxesOf(order, bx.size).length;
    const entries = await allRows<{ id: string; team_id: string; group_label: string | null; team: { name?: string } | null }>(() => supabase
      .from('tournament_entries').select('id, team_id, group_label, seed, team:teams!team_id(name)').eq('tournament_id', id).eq('status', 'approved'));
    const byTeam = new Map(entries.map((e) => [e.team_id, e]));
    before = new Map(entries.map((e) => [e.team_id, e.group_label]));
    placesBefore = new Map(entries.map((e) => [e.id, { group_label: e.group_label, seed: (e as { seed?: number | null }).seed ?? null }]));
    const sportSlug = normSportSlug((await getSport(t.sport_id as string))?.slug);
    const rules = fixtureRulesFor(sportSlug, t.match_rules ?? null, 'group', t.entry_kind);
    const legacy = legacyFromRules(sportSlug, rules);
    const fixtureDefaults = { format: legacy.format, ...(sportSlug === 'cricket' ? { overs: legacy.overs } : {}), rules };
    placed = order.filter((x) => byTeam.has(x)).map((x) => ({ entryId: byTeam.get(x)!.id, teamId: x }));
    const rows = await boxRoundRows(placed, bx.size, round + 1,
      new Map(entries.map((e) => [e.team_id, e.team?.name ?? 'Player'])),
      { sport_id: t.sport_id, tournament_id: String(id), venue: t.venue ?? null, city_id: t.city_id ?? null, created_by: userId, fixtureDefaults }, true);
    // The next round's days: from tomorrow (or the start date, if that's later).
    const tomorrow = ymdIn(1); // audit #77: India's tomorrow
    const startYmd = t.start_date && t.start_date > tomorrow ? t.start_date : tomorrow;
    const schedCfg = buildTournamentScheduleConfig({ ...t, start_date: startYmd }, startYmd, await loadDayWindows(String(id)), sportSlug);
    const sched = applyScheduleToRows(rows, schedCfg, new Date(`${startYmd}T00:00:00.000Z`).toISOString());
    if (!sched.ok) for (const r of rows) r.scheduled_at = new Date(`${startYmd}T00:00:00.000Z`).toISOString();
    // A4 sibling (board audit, 17 Dec 2026): a round whose games weren't written is not started (the round goes back).
    if (rows.length) {
      const { data: ins, error: insErr } = await supabase.from('matches').insert(rows).select('id');
      if (insErr) throw new Error(insErr.message);
      madeIds = ((ins ?? []) as Array<{ id: string }>).map((r) => r.id);
    }
    made = rows.length;
    // the boxes move only with a round that is saved — and (closing check B1, the class) the round stands only with its
    // boxes moved: a box place not saved takes the round's games back out and the round back
    await writeBoxLabels(placed, bx.size);
  } catch {
    if (madeIds.length) {
      const d = await deleteWithReason('matches', madeIds, userId, 'box round not saved: its boxes didn\u2019t move').catch((e) => ({ error: e instanceof Error ? e.message : String(e) }));
      if (d.error) return res.status(503).json({ error: `Round ${round + 1}’s matches are saved but the boxes didn’t all move just now. They move automatically within the hour.`, code: 'ROUND_NOT_SAVED', partial: true }); // the sweep: boxLabelsFromRound
      // closing check B1 (the class): the box places written so far put back too (the round's games are out)
      let placesBack = true;
      for (const e of placed) {
        const was = placesBefore.get(e.entryId);
        if (!was) continue;
        const { error: pErr } = await supabase.from('tournament_entries').update({ group_label: was.group_label, seed: was.seed }).eq('id', e.entryId);
        if (pErr) placesBack = false;
      }
      if (!placesBack) {
        await putBack();
        return res.status(503).json({ error: `Round ${round + 1} couldn’t be started, and some players’ boxes couldn’t be put back just now. Check the boxes, then start the round again.`, code: 'ROUND_NOT_SAVED', partial: true });
      }
    }
    if (!(await putBack())) return res.status(503).json({ error: `Round ${round + 1} couldn’t be started — its matches weren’t saved. It can be started again within the hour.`, code: 'ROUND_NOT_SAVED', partial: true }); // the sweep puts the round back
    return res.status(503).json({ error: `Round ${round + 1} couldn’t be started — its matches weren’t saved. Try again.`, code: 'ROUND_NOT_SAVED' });
  }
  try { await fillEntryLineups(String(id)); } catch { /* best effort */ }
  // Tell whoever moved box.
  const now = await allRows<{ team_id: string; group_label: string | null }>(() => supabase.from('tournament_entries').select('team_id, group_label').eq('tournament_id', id).eq('status', 'approved')).catch(() => []); // no quantity caps
  for (const e of now) {
    const was = before.get(e.team_id) ?? null;
    if (!e.group_label || was === e.group_label) continue;
    const up = was != null && Number(e.group_label) < Number(was);
    const { data: mem } = await pagedRead(() => supabase.from('team_members').select('user_id').eq('team_id', e.team_id));
    const ids = ((mem ?? []) as Array<{ user_id: string | null }>).map((r) => r.user_id).filter((x): x is string => !!x);
    if (ids.length) void notifyUsers(ids, { type: 'box_moved', title: `${was == null ? 'In' : up ? 'Up' : 'Down'} to ${boxLabel(e.group_label)} · ${t.name ?? 'the box league'}`, body: `Round ${round + 1}: you play in ${boxLabel(e.group_label)}.`, data: { tournamentId: String(id) } });
  }
  return res.json({ round: round + 1, matchesCreated: made, boxes: boxCount });
}

/** BD-3 · a game sport's games, A–B, from the score summary's per-side game scores ("21–15, 19–21"); null when none. */
export function gamesText(ss: { A?: { sets?: unknown; points?: unknown }; B?: { sets?: unknown; points?: unknown }; retired?: unknown; rubbers?: unknown; rulebook_games?: unknown } | null | undefined): string | null {
  const a = Array.isArray(ss?.A?.sets) ? (ss!.A!.sets as unknown[]) : null;
  const b = Array.isArray(ss?.B?.sets) ? (ss!.B!.sets as unknown[]) : null;
  if (!a || !b || a.length !== b.length) return null;
  if (![...a, ...b].every((x) => Number.isFinite(Number(x)))) return null;
  // run K: a match that ended in a game (a retirement, a disqualification) keeps that game's score — "15–12, 6–9 (ret.)"
  // BD-5 / BD-10 review SF-9: a team tie lists its rubbers, each in games won ("S1 0–2, D1 2–0")
  const rub = (ss as { rubbers?: unknown } | null | undefined)?.rubbers;
  if (Array.isArray(rub) && rub.length) return (rub as Array<{ label?: string; key?: string; A?: unknown; B?: unknown }>).map((r) => `${r.label ?? r.key ?? 'Rubber'} ${Number(r.A ?? 0)}–${Number(r.B ?? 0)}`).join(', ');
  const pa = Number(ss?.A?.points ?? 0), pb = Number(ss?.B?.points ?? 0);
  // F-TN-7 (tennis phone kit TN-131): tennis keeps each set's tiebreak (`set_tiebreaks`, aligned with the sets) — a set
  // "7–6(5)" (the loser's points), a match tiebreak "[10–7]" (stored as a 1–0 set) — and its unfinished set counts games.
  const tbs = (ss as { set_tiebreaks?: unknown } | null | undefined)?.set_tiebreaks;
  const tennis = Array.isArray(tbs) || (ss?.A as { games?: unknown } | undefined)?.games !== undefined;
  const ga = Number((ss?.A as { games?: unknown } | undefined)?.games ?? 0), gb = Number((ss?.B as { games?: unknown } | undefined)?.games ?? 0);
  const [oa, ob] = tennis ? [ga, gb] : [pa, pb];
  const live = tennis ? ga + gb > 0 || pa + pb > 0 : pa + pb > 0;
  const open = Number.isFinite(oa) && Number.isFinite(ob) && live ? `${oa}–${ob} (${ss?.retired ? 'ret.' : 'unfinished'})` : null;
  const setText = (x: unknown, i: number): string => {
    const sa = Number(x), sb = Number(b[i]);
    const tb = Array.isArray(tbs) ? (tbs[i] as { A?: unknown; B?: unknown } | null | undefined) : null;
    if (!tennis || !tb || !Number.isFinite(Number(tb.A)) || !Number.isFinite(Number(tb.B))) return `${sa}–${sb}`;
    if (sa + sb === 1) return `[${Number(tb.A)}–${Number(tb.B)}]`;
    return `${sa}–${sb}(${Math.min(Number(tb.A), Number(tb.B))})`;
  };
  const games = [...a.map(setText), ...(open ? [open] : [])];
  // AD-58 (pickleball audit R1-1): a pickleball retirement / conduct forfeit recorded by the rulebook has no game in play — say how it ended
  const how = !open && ss?.rulebook_games ? (ss.retired ? ' (ret.)' : ' (def.)') : '';
  return games.length ? `${games.join(', ')}${how}` : null;
}

/** R1 run F-R1-13 · "73/4 (10)" / "41/7 (5.2)" for each innings that has runs (balls → overs). */
export function cricketScoreTexts(ss: { A?: { runs?: unknown; wickets?: unknown; balls?: unknown }; B?: { runs?: unknown; wickets?: unknown; balls?: unknown } }): { score_text_a?: string; score_text_b?: string } {
  const one = (x?: { runs?: unknown; wickets?: unknown; balls?: unknown }) => {
    if (!x || x.runs == null || !Number.isFinite(Number(x.runs))) return undefined;
    const b = Number(x.balls); const ov = Number.isFinite(b) && b > 0 ? ` (${Math.floor(b / 6)}${b % 6 ? `.${b % 6}` : ''})` : '';
    return `${Number(x.runs)}/${Number(x.wickets ?? 0) || 0}${ov}`;
  };
  const a = one(ss.A); const b = one(ss.B);
  return { ...(a ? { score_text_a: a } : {}), ...(b ? { score_text_b: b } : {}) };
}
