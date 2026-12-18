import crypto from 'crypto';
import { isLateWalkover, lateWalkoverRefusal } from '../utils/walkoverRules';
import { shortSquadLogLine } from '../utils/editLog';
import { voidClosedOn } from '../utils/voidClosedOn';
import { deciderAfterResult } from './decider.controller';
import { hubHolderElsewhere, hubRefusal } from '../utils/hubReadOnly';
import { inBackground } from '../utils/background';
import { matchNamesForNotice, matchLabelOnce, matchSideLabels, matchLabel as matchLabelOf, matchSideTexts, matchSideTextsCached, sideTexts, UNNAMED_SIDE } from '../utils/matchNames';
import { addOnce, resultFollowerIds } from '../utils/follows';
import { countParticipantsByMatch, countsForUser, isByeMatch } from '../utils/matchCounts';
import { requestKeyOf, isUniqueClash } from '../utils/idempotency';
import { escapeLike, orIlikeContains } from '../utils/likeSearch';
import { lineupToStartProblem, shortSidesForResult, shortSquadGate, teamSheetProblem } from './squads.controller';
import { isAdminUser } from '../middleware/admin.middleware';
import { correctionImpactOf, correctionImpactRead, fenceSwissPairings, gateMatchRead, impactKey, impactSeen, IMPACT_READ_FAILED, laterRoundsGate } from '../utils/swissCorrectionImpact'; // CH-020 (b)
import { mustRead, ReadFailed, READ_FAILED_BODY, mustCount } from '../utils/mustRead'; // board audit round 2
import { consentedParticipants, isOnAnyTeam } from '../utils/matchConsent';
import { matchEventsAll } from '../utils/matchEventsAll';
import { sportTerms } from '../utils/sportTerms';
import { sportSlugOf } from '../utils/sportSlug';
import { plural } from '../utils/plural';
import { selectAll, IN_CHUNK, pagedRead } from '../utils/selectAll';
import { writeAbandonNotes } from '../utils/abandonNote';
import { syncMatchChatMembers } from '../utils/matchChat';
import { syncAfterSuccess } from '../utils/tournamentChat';
import { attachTeamNames } from '../utils/teamNames';
import { myHomeMatches, myScheduledMatches, pickNextMatch, myMatchesWithStatus, sortMyLive } from '../utils/nextMatch';
import { hideTestFor, excludeTest } from '../utils/testContent';
import { Request, Response } from 'express';
import { recordDeltas, applyRecordDeltas, notVoided, shouldHideVoided } from '../utils/matchVoid';
import { dlsWinner, deriveResultText, chasingSide, tiedOnDlsTarget } from '../utils/matchResult';
import { ABANDON_REASON_MAX, abandonReasonOf, ballWho, silentOnTimeline, timelineLine, wicketWords } from '../utils/commentary';
export { ballWho, wicketWords }; // moved to utils/commentary (audit batch 4); still exported here for old importers
import { checkLease, claimLease, heartbeatLease, releaseLease, takeOverLease, getLease } from '../utils/scoringLease';
import { deviceIdOf } from '../utils/deviceHeader';
import { getMatchLiveStatus } from '../utils/liveStatus';
import { istDay, istWhen } from '../utils/appTime';
import { supabase } from '../utils/supabase';
import { DB_UNAVAILABLE, DB_UNAVAILABLE_STATUS } from '../utils/dbUnavailable';
import { calculateElo } from '../utils/ratingEngine';
import { notifyUser, notifyUsers, matchAudienceIds, matchFollowerIds, withMatchCreator } from '../utils/notify';
import { markNoticesNotCurrent, OFFICIAL_SEAT_NOTICES } from '../utils/staleNotices';
import { fixtureSlotWords } from '../utils/fixtureSlot';
import { isTournamentOrganiser, canOfficiateMatch, canDefault, canGiveWalkover, tournamentOrganiserIds } from '../utils/tournamentAuth';
import { familyLookupIds } from '../utils/tournamentEvents';
import { blockedUserIds } from '../utils/blocks';
import { upsertVenue, venueCityFor } from './venues.controller';

/**
 * SC-367: normalise a free-text venue.
 *
 * The API stored whatever arrived: '   ' became a match whose venue is three
 * spaces (rendering as a stray separator with nothing after it), untrimmed
 * input kept its padding, and there was no length cap at all. The FE trimmed on
 * its own form, which only hid this from the app's own happy path.
 *
 * Returns the cleaned string, null when there's nothing left, or the sentinel
 * TOO_LONG so the caller can 400 rather than silently truncate someone's input.
 */

import { awardCoins } from '../utils/coins';
import { deleteMatching, deleteWithReason } from '../utils/softDelete';
import { resolveSportId } from '../utils/sportId';
import { parsePagination, pageMeta, isRangeError } from '../utils/pagination';
import { sanitizeError } from '../utils/response';
import { validateSportForCreate, activeSportIds, isSportInactive } from '../utils/sports';
import { correctionEditor, correctionEventsFor, seesCorrection } from '../utils/correctionMask'; // audit D3
import { isTerminalMatchStatus, LIMITS, isCount, normaliseVenue, VENUE_TOO_LONG } from '../utils/validation';
import { calculateAndSetMVP } from './matchFeatures.controller';
import { advanceTournamentWinner, recrownAfterVoidChange, tournamentSettingsOf, knockoutChangeFor, applyKnockoutChange, championOf, storeAwardsAtCompletion } from './tournaments.controller';
import { logThenDeleteEvent } from '../utils/scoringAudit';
import { allRows } from '../utils/selectAll';
import { logChange } from '../utils/tournamentChanges'; // P2C-8
import { playoffsDrawn } from '../utils/tournamentSettings';
import { basketballEndRefusal } from '../utils/pointsGameEnd';
import { recomputeSummary, writeCricketInningsStats, bestOfState, rollupTieSpec, recordEventIdempotent } from './scoring.controller';
import { isKnockoutBracketMatch, superOverDecides } from '../utils/knockout';
import { TIED_MATCH_FORMATS } from '../utils/tournamentSettings'; // P2C-27
import { awardBadgesSafe, revokeRecordBadgesSafe } from './badges.controller';
import { isUuid } from '../utils/uuid';
import { isSinglesSport, winnerSideOf, challengeText, pendingRankedOpponent, isSinglesShape } from '../utils/singles';
import { isBlockedBetween } from '../utils/blocks';
import { reconcileWinCoins } from '../utils/winCoins';
import { stepTimer } from '../utils/stepTimer';
import { leaseRefusal, leaseView } from '../utils/leaseCore';
import { allSports, getSport, normSportSlug } from '../utils/sportCache';
import { tieRulesLocked } from './tieLineup.controller';
import { bestOfFor, formatForBestOf, isAcceptableMatchLength } from '../utils/matchLength';
import { armageddonWinner, chessTiebreakText } from '../utils/chessRules';
import { applyChessTcDeltas, recordChessTc } from '../utils/chessTcRatings';
import { DOUBLES_PLAYERS, DOUBLES_SPORTS, doublesLineupProblem, rulesFromLegacy, legacyFromRules, normalizeRules, rulesOf, rulesRefusal, type MatchRules, conductWords, tieSpecOf } from '../utils/matchRules';
import { boardWhite, playsTie, tieTossOf, tieTossText, tieTrumpResultLines, tieTrumpText } from '../utils/tieCore';
import { timelineBoardIndex } from '../utils/chessTimelineBoard'; // N-R7-S114
import { hasTrump, trumpsFor } from '../utils/tieTrumps';
import { CRICKET_OVERS } from '../utils/cricketRules';
import { allOutBySide, cricketFormatOf, isOfferedOvers, cricketStage, chaseBalls, awardAllowed, isBallOfOver, isDismissal, penaltyRunsOf, validSuperOver, superOverWinner, superOverResultText, superOverPlayedText, tieFallbackText, boundariesOf, type SuperOverState, type TieFallback, typedScoreRefusal, typedScoreWinner, typedOversToBalls, type UnfinishedEnd } from '../utils/cricketRules';
import { withPickleballRulebookGames, withRetirementSets, withWalkoverScore } from '../utils/walkoverScore';
import { shootoutApplies, shootoutKicksOf, shootoutProblem, shootoutWinner, shootoutResultText } from '../utils/shootoutRules';

// U-13: moved to utils/viewerCanPlay (F-24: availability answers use it too).
export { viewerCanPlay } from '../utils/viewerCanPlay';
import { viewerCanPlay } from '../utils/viewerCanPlay';
import { possessive } from '../utils/possessive';
import { addToMatchChat } from '../utils/matchChat'; // SEC-W-9
import { OFFICIATING_TYPES } from '../constants/accountTypes';
import { isOlderApp, updateRequired } from '../utils/clientVersion';
import { undoReplacement } from './matchReplace.controller';
import { voidRefusal } from '../utils/voidWords';
import { checkAndRecordDiscrepancy, checkResultBeforeRecording } from '../utils/discrepancy';

// POST /matches — create. FREE for all (Change #6).
/**
 * F-02 (confirmed live, session 1): the ranked-singles acceptance gate ran only
 * on score events, so a ranked match could be completed — Elo and all — set
 * live, or turned into a three-player match before the opponent ever accepted.
 * One check, used on every route that starts, changes or finishes the match.
 */
async function opponentNotAcceptedRefusal(match: {
  id: string; is_ranked?: boolean | null; team_a_id?: string | null; team_b_id?: string | null; team_a_name?: string | null; team_b_name?: string | null; created_by?: string | null;
}): Promise<{ error: string; code: string } | null> {
  if (!match.is_ranked || match.team_a_id || match.team_b_id) return null;
  const { pending, opponentName } = await pendingRankedOpponent(match);
  return pending
    ? { error: `${opponentName ?? 'Your opponent'} hasn't accepted this ranked match yet. It can start once they do.`, code: 'OPPONENT_NOT_ACCEPTED' }
    : null;
}

/**
 * BUILD 3.68 · the side (A = White) the creator played in their last chess game
 * against this opponent, or null when they haven't played.
 */
async function lastChessSide(userId: string, opponentId: string, chessSportId: string): Promise<'A' | 'B' | null> {
  // The creator's chess games, newest first (a long-time player has hundreds of
  // matches — an unordered read of their line-ups missed the latest one).
  // Oct 2026: page back through every game until the last one against them
  // (it looked at the latest 100 only).
  const PAGE = 100;
  for (let from = 0; ; from += PAGE) {
    const { data: games } = await supabase
      .from('matches')
      .select('id, created_at, mine:match_participants!inner(user_id, team_side)')
      .eq('sport_id', chessSportId)
      .eq('mine.user_id', userId)
      .order('created_at', { ascending: false }).order('id', { ascending: false })
      .range(from, from + PAGE - 1);
    const rows = (games ?? []) as Array<{ id: string; mine?: Array<{ team_side: string }> }>;
    if (rows.length === 0) return null;
    const { data: theirs } = await supabase
      .from('match_participants').select('match_id').eq('user_id', opponentId).in('match_id', rows.map((g) => g.id));
    const shared = new Set(((theirs ?? []) as Array<{ match_id: string }>).map((r) => r.match_id));
    const last = rows.find((g) => shared.has(g.id));
    if (last) {
      const s = last.mine?.[0]?.team_side;
      return s === 'A' || s === 'B' ? s : null;
    }
    if (rows.length < PAGE) return null;
  }
}

/** A little clock skew is allowed: "now" on the phone can be a minute behind. */
const PAST_GRACE_MS = 5 * 60_000;
/** N-R7-96: a team tie's first timeline line: the toss, the organiser's pick, or (none recorded) the first-named side. */
export function tieTossTimelineLine(spec: ReturnType<typeof tieSpecOf>, toss: ReturnType<typeof tieTossOf>, names: { A: string; B: string }): string | null {
  if (!spec || !spec.rubbers.some((r) => r.a && r.b)) return null; // only a tie with positions has a toss (tieLineup hasPositions)
  if (!toss) return tieTossText(spec, null, names);
  return `${toss.how === 'toss' ? '🪙 Toss' : '🪙 Positions'}: ${tieTossText(spec, toss, names)}`;
}

export const FORMAT_MAX = 20;

/**
 * Phase 3 B05-F17: `format` is checked, not stored as sent. Cricket is `T<overs>`
 * (matching `overs` when both are given), `box` or `pair`; `20` and `{x:1}` were
 * stored before. Other sports: a short string (best-of presets are checked by
 * isAcceptableMatchLength). Absent is fine. Exported for tests.
 */
export function formatRefusal(
  sportSlug: string | null | undefined,
  format: unknown,
  overs: unknown,
): { status: number; error: string; code: string } | null {
  if (format == null || format === '') return null;
  if (typeof format !== 'string' || format.trim().length > FORMAT_MAX) {
    return { status: 400, error: 'That match format isn’t valid.', code: 'BAD_FORMAT' };
  }
  if (sportSlug !== 'cricket') return null;
  const f = format.trim().toLowerCase();
  if (f === 'box' || f === 'pair' || f === 'cricket') return null; // 'cricket': an older app sent the slug
  const m = /^t(\d{1,15})$/.exec(f); // Stage 13 · CR3: any overs (T1000…)
  if (!m) return { status: 400, error: 'That cricket format isn’t offered.', code: 'BAD_FORMAT' };
  if (overs != null && Number(m[1]) !== Number(overs)) {
    return { status: 400, error: 'The format and the overs don’t match.', code: 'FORMAT_OVERS_MISMATCH' };
  }
  return null;
}

/**
 * BUILD 1.9 · the overs a cricket `T<n>` format names. `T7` sent without
 * `overs` was stored as T7 with no overs, and an innings with no overs lasts
 * 20 — so the match said seven and played twenty. The overs are now filled
 * from the format and checked like any others (so `T7`, not offered, is
 * refused). Null for box / pair / anything else.
 */
export function oversFromFormat(format: unknown): number | null {
  const m = typeof format === 'string' ? /^t(\d{1,15})$/i.exec(format.trim()) : null; // Stage 13 · CR3: any overs (T200…)
  return m ? Number(m[1]) : null;
}

/**
 * BUILD 2.1 / 2.2 · a `rules` object as the format / overs it means, once the
 * shared validator (matchRules.rulesRefusal) accepts it.
 */
export function rulesAsLegacy(
  sport: string | null | undefined,
  rules: unknown,
): { format: string | null; overs: number | null } | { refusal: { error: string; code: string; field: string | null } } {
  const refusal = rulesRefusal(sport, rules);
  if (refusal) return { refusal };
  return legacyFromRules(sport, normalizeRules(sport, rules));
}

/**
 * BUILD 3.2 · `rules` with what format / overs say laid over it — the fields
 * the legacy encoding carries (style, overs, best-of, the chess clock) — and
 * every other field kept.
 */
export function withLegacy(sport: string | null | undefined, rules: MatchRules, format: string | null, overs: number | null): MatchRules {
  const lg = rulesFromLegacy(sport, format, overs) as unknown as Record<string, unknown>;
  const out = { ...rules } as unknown as Record<string, unknown>;
  for (const k of ['style', 'overs', 'bestOf', 'baseMinutes', 'incrementSeconds']) if (k in lg && k in out) out[k] = lg[k];
  return out as unknown as MatchRules;
}

/** The match time: a real date, not in the past. Audit #79 (Dipak): no "within the next year" top. */
export function scheduleRefusal(scheduledAt: unknown): { status: number; error: string; code: string } | null {
  if (scheduledAt == null || scheduledAt === '') return null;
  const t = typeof scheduledAt === 'string' || typeof scheduledAt === 'number' ? Date.parse(String(scheduledAt)) : NaN;
  if (Number.isNaN(t)) return { status: 400, error: 'Pick a valid date and time.', code: 'BAD_SCHEDULED_AT' };
  if (t < Date.now() - PAST_GRACE_MS) return { status: 400, error: 'Match time can’t be in the past.', code: 'SCHEDULED_IN_PAST' };
  return null;
}

/** Each team id: a real, live team of this sport. */
async function teamIdsRefusal(teamIds: unknown[], sportId: string): Promise<{ status: number; error: string; code: string } | null> {
  if (!teamIds.length) return null;
  const { data } = await supabase.from('teams').select('id, sport_id, deleted_at').in('id', teamIds as string[]);
  for (const id of teamIds) {
    const t = ((data ?? []) as Array<{ id: string; sport_id: string; deleted_at?: string | null }>).find((x) => x.id === id);
    if (!t) return { status: 400, error: 'That team could not be found.', code: 'TEAM_NOT_FOUND' };
    // Hard-delete list #6: a disbanded team can't be picked for a new match.
    if (t.deleted_at) return { status: 410, error: 'This team was disbanded.', code: 'TEAM_DISBANDED' };
    if (t.sport_id !== sportId) {
      return { status: 400, error: 'That team plays a different sport — pick a team for this sport.', code: 'TEAM_WRONG_SPORT' };
    }
  }
  return null;
}

/**
 * Creation rules the form enforced but the server did not (confirmed live in
 * session 1): an empty venue, a time in the past, ranked + open, a team from
 * another sport, and a match attached to a tournament the caller does not run.
 * Returns the refusal, or null. Exported for tests.
 */
export async function createMatchRefusal(args: {
  userId: string;
  sportId: string;
  venue: string | null;
  scheduledAt: unknown;
  isRanked: boolean;
  isOpen: boolean;
  teamIds: string[];
  tournamentId: string | null;
}): Promise<{ status: number; error: string; code: string } | null> {
  if (!args.venue) return { status: 400, error: 'Add a ground / venue.', code: 'VENUE_REQUIRED' };
  const when = scheduleRefusal(args.scheduledAt);
  if (when) return when;
  if (args.isRanked && args.isOpen) {
    // Joiners are placed with no line-up choice and ranked needs a real one.
    return { status: 400, error: 'A ranked match can’t be open to other players.', code: 'RANKED_OPEN' };
  }
  const [teamRefusal, tournament] = await Promise.all([
    teamIdsRefusal(args.teamIds, args.sportId),
    args.tournamentId
      ? Promise.resolve(supabase.from('tournaments').select('id, sport_id').eq('id', args.tournamentId).maybeSingle()).then((r) => r.data)
      : Promise.resolve(null),
  ]);
  if (teamRefusal) return teamRefusal;
  // Audit #6: a match between registered teams is made by someone on one of
  // them (a tournament's fixtures come from its organiser instead).
  if (args.teamIds.length === 2 && args.teamIds[0] === args.teamIds[1]) {
    return { status: 400, error: 'A team can’t play itself — pick two different teams.', code: 'SAME_TEAM' };
  }
  if (!args.tournamentId && args.teamIds.length && !(await isOnAnyTeam(args.userId, args.teamIds))) {
    return { status: 403, error: 'You can only set up a match for a team you’re in.', code: 'NOT_ON_TEAM' };
  }
  if (args.tournamentId) {
    const tr = tournament as { id: string; sport_id: string } | null;
    if (!tr) return { status: 400, error: 'That tournament could not be found.', code: 'TOURNAMENT_NOT_FOUND' };
    if (!(await isTournamentOrganiser(tr.id, args.userId))) {
      return { status: 403, error: 'Only the tournament’s organisers can add matches to it.', code: 'NOT_TOURNAMENT_ORGANISER' };
    }
    if (tr.sport_id !== args.sportId) {
      return { status: 400, error: 'That tournament is for a different sport.', code: 'TOURNAMENT_WRONG_SPORT' };
    }
  }
  return null;
}

/**
 * F-19 (Session 2): the create body's flags and counts are typed, not coerced.
 * `!!"false"` is true, so a string "false" made a casual match ranked (and was
 * then refused as "Ranked matches require two registered teams"); a negative
 * players_needed was stored, and a fractional one failed the insert with a 500.
 * Absent (or null) is fine: each keeps its default. Exported for tests.
 */
export function createFieldRefusal(body: {
  is_ranked?: unknown;
  is_open?: unknown;
  players_needed?: unknown;
  city_id?: unknown;
}): { status: number; error: string; code: string } | null {
  for (const key of ['is_ranked', 'is_open'] as const) {
    const v = body[key];
    if (v != null && typeof v !== 'boolean') {
      return { status: 400, error: `${key} must be true or false.`, code: 'BAD_FLAG' };
    }
  }
  const n = body.players_needed;
  // Oct 2026 (Dipak): no top — any whole number, 0 or more.
  if (n != null && !isCount(n, 0)) {
    return { status: 400, error: 'Players needed must be a whole number, 0 or more.', code: 'BAD_PLAYERS_NEEDED' };
  }
  // A malformed city id failed the insert with a 500 (F-19: "bad UUIDs give 500").
  const c = body.city_id;
  if (c != null && c !== '' && (typeof c !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(c))) {
    return { status: 400, error: 'That city could not be found.', code: 'BAD_CITY' };
  }
  return null;
}

/**
 * The two sides' names for a team-mode match (not singles).
 *   F-14  an open pickup has no fixed teams: a blank side is "Team A" / "Team B"
 *         (decision 2026-09-25 — the app's own fallback everywhere);
 *   F-20  any other typed-in side needs a name, and two typed-in sides can't
 *         share one (only the form checked either);
 *   F-19  names are trimmed and capped at LIMITS.teamNameMax (defined, unused).
 * A side with a registered team id keeps whatever name was sent (the team's own
 * name is attached on read). Exported for tests.
 */
export function teamSidesFor(args: {
  isOpen: boolean;
  teamAId?: string | null;
  teamBId?: string | null;
  teamAName?: unknown;
  teamBName?: unknown;
}): { a: string | null; b: string | null } | { status: number; error: string; code: string } {
  const clean = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  let a = clean(args.teamAName);
  let b = clean(args.teamBName);
  if (a.length > LIMITS.teamNameMax || b.length > LIMITS.teamNameMax) {
    return { status: 400, error: `Team names must be ${LIMITS.teamNameMax} characters or fewer.`, code: 'TEAM_NAME_TOO_LONG' };
  }
  if (args.isOpen) {
    if (!args.teamAId && !a) a = 'Team A';
    if (!args.teamBId && !b) b = 'Team B';
  } else if ((!args.teamAId && !a) || (!args.teamBId && !b)) {
    return { status: 400, error: 'Both team names are required.', code: 'TEAM_NAME_REQUIRED' };
  }
  if (!args.teamAId && !args.teamBId && a && a.toLowerCase() === b.toLowerCase()) {
    return { status: 400, error: 'The two teams can’t have the same name.', code: 'SAME_TEAM_NAME' }; // E64 final (L3 FB-N6): as the app's form
  }
  return { a: a || null, b: b || null };
}

export async function createMatch(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    // Audit #68: a retry after a timeout returns the match the first try made.
    const clientKey = requestKeyOf(req);
    const firstTry = async () => (clientKey
      ? (await supabase.from('matches').select('*').eq('created_by', userId).eq('client_key', clientKey).maybeSingle()).data
      : null);
    const made = await firstTry();
    if (made) return res.json({ match: made, replayed: true });
    const {
      sport_id,
      team_a_id,
      team_b_id,
      team_a_name,
      team_b_name,
      scheduled_at,
      venue,
      city_id,
      format: bodyFormat,
      overs: bodyOvers,
      rules: bodyRules,
      tournament_id,
      is_open,
      players_needed,
      is_ranked,
      join_policy,
      mode,
      opponent_id,
      chess_colour,
    } = req.body || {};
    const singles = mode === 'singles';

    const cleanVenueOrErr = normaliseVenue(venue);
    if (cleanVenueOrErr === VENUE_TOO_LONG) {
      return res.status(400).json({
        error: `Venue must be ${LIMITS.venueMax} characters or fewer.`,
        code: 'VENUE_TOO_LONG',
      });
    }
    const cleanVenue = cleanVenueOrErr;
    if (!sport_id) return res.status(400).json({ error: 'sport_id is required' });
    const fieldRefusal = createFieldRefusal({ is_ranked, is_open, players_needed, city_id });
    if (fieldRefusal) return res.status(fieldRefusal.status).json({ error: fieldRefusal.error, code: fieldRefusal.code });
    // SC-279: per-match join policy. 'open' (default) = instant join_open_match;
    // 'approval' routes joins through match_join_requests (creator approves).
    const joinPolicy = join_policy === 'approval' ? 'approval' : 'open';
    // Validate the sport (unknown/malformed/deactivated → clean 400, not a 500).
    const sportErr = await validateSportForCreate(sport_id);
    if (sportErr) return res.status(400).json({ error: sportErr });
    // Session 1 (MATCH_CREATE_TEST_PLAN I-01/I-03/I-15/I-19/I-22): the form
    // refused these, the server stored them. The server is the authority, so it
    // refuses them too. Checked after the sport so an inactive sport still
    // answers as one.
    const createRefusal = await createMatchRefusal({
      userId,
      sportId: String(sport_id),
      venue: cleanVenue,
      scheduledAt: scheduled_at,
      isRanked: !!is_ranked,
      isOpen: !singles && !!is_open,
      teamIds: [team_a_id, team_b_id].filter(Boolean) as string[],
      tournamentId: tournament_id || null,
    });
    if (createRefusal) return res.status(createRefusal.status).json({ error: createRefusal.error, code: createRefusal.code });
    // Decision B: a best-of sport's length preset. One the sport doesn't offer is
    // refused; anything else (an older app sends the sport slug) is stored as the
    // sport's standard length, so every best-of match says what it is.
    const createSport = await getSport(String(sport_id));
    const lengthSlug = normSportSlug(createSport?.slug);
    // BUILD 2.1: the rules may come as data (`rules`). Until the rules
    // validator (2.2) they must say what format / overs can — they're turned
    // into format / overs here and checked by the same rules as below.
    let format = bodyFormat;
    let overs = bodyOvers;
    if (bodyRules !== undefined && bodyRules !== null) {
      const legacy = rulesAsLegacy(lengthSlug, bodyRules);
      if ('refusal' in legacy) return res.status(400).json(legacy.refusal);
      format = legacy.format;
      overs = legacy.overs;
    }
    if (!isAcceptableMatchLength(lengthSlug, format)) {
      return res.status(400).json({ error: 'That match length isn’t offered for this sport.', code: 'BAD_MATCH_LENGTH' });
    }
    const storedBestOf = bestOfFor(lengthSlug, format);
    // A6: cricket takes overs in every format, from the format's offered list;
    // no other sport has overs (they were stored for any sport and never read).
    const isCricketMatch = lengthSlug === 'cricket';
    {
      const fr = formatRefusal(lengthSlug, format, isCricketMatch ? overs : null);
      if (fr) return res.status(fr.status).json({ error: fr.error, code: fr.code });
    }
    // BUILD 1.9: T<n> without overs takes n. BUILD 2.2: box / pair without
    // overs take their own standard (6 / 8), not the 20 an old row played.
    const styleNow = cricketFormatOf(format);
    const cricketOvers = isCricketMatch
      ? (overs ?? oversFromFormat(format) ?? (styleNow !== 'limited' ? CRICKET_OVERS[styleNow].standard : null))
      : null;
    if (isCricketMatch && cricketOvers != null && !isOfferedOvers(cricketFormatOf(format), Number(cricketOvers))) {
      return res.status(400).json({ error: 'Overs must be a whole number, 1 or more.', code: 'BAD_OVERS' });
    }
    const storedOvers = cricketOvers != null ? Number(cricketOvers) : null;
    const storedFormat = storedBestOf !== null ? formatForBestOf(storedBestOf) : format || null;
    // BUILD 2.2: whatever way the rules came, the one validator has the last word.
    // BUILD 3.2: rules sent as data are kept whole (fields format / overs can't
    // say — players a side — would be lost re-reading them from format).
    const storedRules = bodyRules != null
      ? withLegacy(lengthSlug, normalizeRules(lengthSlug, bodyRules), storedFormat, storedOvers)
      : rulesFromLegacy(lengthSlug, storedFormat, storedOvers);
    const rulesBad = rulesRefusal(lengthSlug, storedRules);
    if (rulesBad) return res.status(400).json(rulesBad);
    // BUILD 3.47: an open doubles game is four players — you and 3 more at most
    // (joins fill the emptier side, so 3 more is 2 a side).
    if (lengthSlug === 'badminton' && storedRules.players === DOUBLES_PLAYERS && is_open === true
      && typeof players_needed === 'number' && players_needed > DOUBLES_PLAYERS * 2 - 1) {
      return res.status(400).json({ error: `Doubles is two a side — an open doubles game needs ${DOUBLES_PLAYERS * 2 - 1} more players at most.`, code: 'DOUBLES_TWO_A_SIDE' });
    }
    // Phase 3 · SINGLES: a one-a-side sport played between two PEOPLE. Validated
    // up front so nothing is written for a bad request. See utils/singles.
    let singlesSides: { aName: string; bName: string; opponentId: string; sportName: string; creatorSide: 'A' | 'B'; creatorName: string } | null = null;
    if (singles) {
      if (team_a_id || team_b_id) {
        return res.status(400).json({ error: 'A singles match is between two players, not teams.', code: 'SINGLES_NO_TEAMS' });
      }
      if (typeof opponent_id !== 'string' || !/^[0-9a-f-]{36}$/i.test(opponent_id)) {
        return res.status(400).json({ error: 'Pick the player you are playing against.', code: 'OPPONENT_REQUIRED' });
      }
      if (opponent_id === userId) {
        return res.status(400).json({ error: 'You can’t play against yourself.', code: 'OPPONENT_IS_SELF' });
      }
      const resolved = await resolveSportId(String(sport_id));
      const [{ data: sportRow }, { data: people }] = await Promise.all([
        supabase.from('sports').select('slug, name').eq('id', resolved ?? sport_id).maybeSingle(),
        supabase.from('users').select('id, name, username, deleted_at').in('id', [userId, opponent_id]),
      ]);
      if (!isSinglesSport((sportRow as { slug?: string } | null)?.slug)) {
        return res.status(400).json({ error: 'This sport isn’t played one-a-side.', code: 'NOT_A_SINGLES_SPORT' });
      }
      const me = (people ?? []).find((u) => u.id === userId);
      const opp = (people ?? []).find((u) => u.id === opponent_id);
      if (!opp || opp.deleted_at) {
        return res.status(404).json({ error: 'That player could not be found.', code: 'OPPONENT_NOT_FOUND' });
      }
      if (await isBlockedBetween(userId, opponent_id)) {
        // Same answer as "not found": a block must not be discoverable.
        return res.status(404).json({ error: 'That player could not be found.', code: 'OPPONENT_NOT_FOUND' });
      }
      const label = (u: { name?: string | null; username?: string | null } | undefined) =>
        (u?.name || (u?.username ? `@${u.username}` : '') || 'Player').slice(0, 60);
      // BUILD 3.68: chess — the creator plays White (side A), Black (side B), a
      // random colour, or alternates with their last game against this player.
      let creatorSide: 'A' | 'B' = 'A';
      if (normSportSlug((sportRow as { slug?: string }).slug) === 'chess' && chess_colour != null) {
        if (!['white', 'black', 'random', 'alternate'].includes(String(chess_colour))) {
          return res.status(400).json({ error: 'Colour is white, black, random or alternate.', code: 'BAD_COLOUR' });
        }
        if (chess_colour === 'black') creatorSide = 'B';
        else if (chess_colour === 'random') creatorSide = Math.random() < 0.5 ? 'A' : 'B';
        else if (chess_colour === 'alternate') creatorSide = (await lastChessSide(userId, opponent_id, String(resolved ?? sport_id))) === 'A' ? 'B' : 'A';
      }
      const mine = label(me);
      const theirs = label(opp);
      singlesSides = {
        aName: creatorSide === 'A' ? mine : theirs,
        bName: creatorSide === 'A' ? theirs : mine,
        opponentId: opponent_id,
        sportName: (sportRow as { name?: string }).name ?? 'Singles',
        creatorSide,
        creatorName: mine,
      };
    }
    const sides = singles
      ? null
      : teamSidesFor({ isOpen: !!is_open, teamAId: team_a_id, teamBId: team_b_id, teamAName: team_a_name, teamBName: team_b_name });
    if (sides && 'code' in sides) return res.status(sides.status).json({ error: sides.error, code: sides.code });
    // A ranked match counts toward ELO / leaderboards, so each side must be a
    // real registered roster: two REGISTERED teams, or — for singles — two
    // registered players (free-text sides have no one to attribute stats to).
    if (is_ranked && !singles && (!team_a_id || !team_b_id)) {
      return res.status(400).json({ error: 'Ranked matches require two registered teams.' });
    }
    // SC-245: a team can't play itself — a nonsensical fixture and (if ranked)
    // an ambiguous winner/attribution. Reject when both sides are the SAME
    // registered team. Free-text-name-only sides have no id to compare, so this
    // only fires for the team-vs-team path.
    if (team_a_id && team_b_id && team_a_id === team_b_id) {
      return res.status(400).json({ error: 'A team can’t play itself — pick two different teams.', code: 'SAME_TEAM' });
    }
    // E64-002: a match added to a tournament is in the tournament's city (unless it says another).
    let matchCityId = city_id || null;
    if (!matchCityId && tournament_id) {
      const { data: tc } = await supabase.from('tournaments').select('city_id').eq('id', tournament_id).maybeSingle();
      matchCityId = (tc as { city_id?: string | null } | null)?.city_id ?? null;
    }
    const { data, error } = await supabase
      .from('matches')
      .insert({
        sport_id,
        tournament_id: tournament_id || null,
        team_a_id: team_a_id || null,
        team_b_id: team_b_id || null,
        team_a_name: singlesSides ? singlesSides.aName : sides?.a ?? null,
        team_b_name: singlesSides ? singlesSides.bName : sides?.b ?? null,
        scheduled_at: scheduled_at || null,
        venue: cleanVenue,
        city_id: matchCityId,
        format: storedFormat,
        overs: storedOvers,
        // BUILD 2.1: every new match carries its rules as data.
        rules: storedRules,
        status: 'scheduled',
        is_open: singles ? false : !!is_open,
        // F-13: slots and a join policy belong to an open pickup only; they were
        // stored for every match (a closed or singles match "needing 3 players").
        players_needed: !singles && is_open ? players_needed ?? 0 : 0,
        is_ranked: !!is_ranked,
        join_policy: !singles && is_open ? joinPolicy : 'open',
        created_by: userId,
        ...(clientKey ? { client_key: clientKey } : {}),
      })
      .select('*')
      .single();
    if (error && clientKey && isUniqueClash(error)) {
      const same = await firstTry();
      if (same) return res.json({ match: same, replayed: true });
    }
    if (error || !data) return res.status(500).json({ error: sanitizeError(error) || 'Failed to create match' });

    // SC-281: seed the CREATOR into an open/pickup match. A pickup organiser is
    // a player ("I + N more"), but createMatch never added them to
    // match_participants — so they got no matches_played/MVP credit at
    // completion and the slot math was off by one (players_needed = players
    // needed BESIDES the creator). Side 'A' (same default as join_open_match).
    // Best-effort: a failure here doesn't fail the create.
    if (data.is_open) {
      const { error: seedErr } = await supabase
        .from('match_participants')
        .insert({ match_id: data.id, user_id: userId, team_side: 'A' });
      if (seedErr && (seedErr as { code?: string }).code !== '23505') {
        console.warn('[create-match] creator seed failed', (seedErr as { message?: string }).message); // eslint-disable-line no-console
      }
    }

    // Phase 3 · singles: the two players ARE the line-up, from the start — so a
    // singles match always counts, and there is no line-up step to forget.
    if (singlesSides) {
      const { error: seedErr } = await supabase.from('match_participants').insert([
        { match_id: data.id, user_id: userId, team_side: singlesSides.creatorSide },
        { match_id: data.id, user_id: singlesSides.opponentId, team_side: singlesSides.creatorSide === 'A' ? 'B' : 'A' },
      ]);
      if (seedErr) {
        // Without its players a singles match is meaningless; don't leave it behind.
        await supabase.from('matches').delete().eq('id', data.id);
        return res.status(500).json({ error: 'Could not create the match. Try again.' });
      }
      const text = challengeText({
        challengerName: singlesSides.creatorName,
        sportName: singlesSides.sportName,
        ranked: !!is_ranked,
        when: istWhen(data.scheduled_at as string | null), // F-22: the challenge never said when
      });
      void notifyUsers([singlesSides.opponentId], {
        type: 'match_challenge',
        title: text.title,
        body: text.body,
        data: { matchId: data.id, screen: 'MatchDetail' },
      }, { actorId: userId });
    } else if (team_a_id || team_b_id) {
      // U-10: a match against your team used to be created in silence — the other
      // side learned of it from the 15-minute reminder, if at all.
      try {
        const audience = await matchAudienceIds(data.id, team_a_id, team_b_id);
        if (audience.length > 0) {
          // Registered teams carry no denormalised name on the match row (they
          // are attached at read time), so look them up for the sentence.
          const ids = [team_a_id, team_b_id].filter(Boolean) as string[];
          const { data: teams } = await supabase.from('teams').select('id, name').in('id', ids);
          const nameOf = (tid: string | null | undefined, fallback: string | null) =>
            (teams ?? []).find((t) => t.id === tid)?.name ?? fallback ?? 'TBD';
          void notifyUsers(audience, {
            type: 'match_scheduled',
            title: 'New match',
            body: `${nameOf(team_a_id, data.team_a_name)} vs ${nameOf(team_b_id, data.team_b_name)}${cleanVenue ? ` · ${cleanVenue}` : ''}`,
            data: { matchId: data.id, screen: 'MatchDetail' },
          }, { actorId: userId });
        }
      } catch { /* best-effort */ }
    }

    // Best-effort venue upsert — tracks frequently-used venues for the
    // autocomplete in CreateMatchScreen. Errors are swallowed.
    if (cleanVenue) {
      // F194 (launch test plan): with the match's city, or its creator's — New match sends none.
      inBackground(venueCityFor(city_id, userId).then((cityId) => upsertVenue(cleanVenue, cityId, userId, { countUse: true })), 'upsertVenue'); // audit #99
    }

    return res.json({ match: data });
  } catch (e) {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

/**
 * GET /matches/history?user_id=me|<uuid>&limit=&offset=
 *
 * Phase 3 · decision 4. "Your match history" used to be `?mine=1`, which is
 * created_by — so the person who PLAYED (B, captain of the losing side) saw
 * "No matches played yet", the umpire saw nothing, and the organiser's tile
 * read "0 matches" above a list of five matches they had merely set up.
 *
 * History is now what you took part in:
 *   played     — you were in the line-up (match_participants)
 *   officiated — you were the umpire
 * Each row carries `my_role` and `my_side`. Team membership without a line-up
 * spot is NOT "played" (decision 4). Finished matches only; a voided one is
 * listed (with its voided_at) but not counted.
 */
/**
 * The pure half of matchHistory: newest first (by completion, then last write,
 * then schedule), each row labelled, and counts that exclude voided and
 * abandoned matches — the same rule as the profile's officiated count.
 */
/** The matches whose sides are named like `q` — a stored name, or a registered team's name. */
async function matchesNamed<T extends { team_a_id?: string | null; team_b_id?: string | null; team_a_name?: string | null; team_b_name?: string | null }>(rows: T[], q: string): Promise<T[]> {
  const needle = q.toLowerCase();
  const { data: teams } = await supabase.from('teams').select('id').ilike('name', `%${escapeLike(q)}%`).limit(1000);
  const teamIds = new Set(((teams ?? []) as Array<{ id: string }>).map((t) => t.id));
  return rows.filter((m) => (m.team_a_name ?? '').toLowerCase().includes(needle) || (m.team_b_name ?? '').toLowerCase().includes(needle)
    || (!!m.team_a_id && teamIds.has(m.team_a_id)) || (!!m.team_b_id && teamIds.has(m.team_b_id)));
}

export function buildHistory(
  rows: any[],
  sideOf: Map<string, string>,
  offset: number,
  limit: number,
  /** N-R4-3: real players per match (countParticipantsByMatch), for the Profile's rule. */
  players?: Map<string, number>,
  /** N-R4-3: whose history this is — a result that names whose record it counted decides for them. */
  userId?: string,
): { matches: any[]; played_count: number; counted_count: number; officiated_count: number; has_more: boolean } {
  const at = (m: any) => Date.parse(m.completed_at ?? m.updated_at ?? m.scheduled_at ?? '') || 0;
  const sorted = [...rows].sort((x, y) => at(y) - at(x));
  for (const m of sorted) {
    // Played wins over officiated if both were ever true of one match.
    m.my_role = sideOf.has(m.id) ? 'played' : 'officiated';
    m.my_side = sideOf.get(m.id) ?? null;
  }
  // F189 (launch test plan): a bye is listed but is not a match played — the
  // profile's count (matches_played) never had it (13,348 here vs 13,316 there).
  const counts = (role: string) =>
    sorted.filter((m) => m.my_role === role && m.status === 'completed' && !m.voided_at && !isByeMatch(m)).length;
  // N-R4-3 (launch test plan): Played is what the Profile counted. A result since Audit #56 says
  // whose record it changed (attributed_user_ids — only players who agreed, no walkover, …);
  // an older one goes by the Profile's rule (SC-283): ranked, or two or more real players.
  // N-R7-162 (OBS-A5-1): Played is every finished game the list shows as played ('Played 2' sat over
  // 109 listed games); counted_count is the record's number (N-R4-3, what the Profile counts).
  const counted = (m: any) => countsForUser(m, userId, players?.get(m.id) ?? 0);
  const onRecord = players
    ? sorted.filter((m) => m.my_role === 'played' && counted(m)).length
    : counts('played');
  return {
    matches: sorted.slice(offset, offset + limit),
    played_count: counts('played'),
    counted_count: onRecord,
    officiated_count: counts('officiated'),
    has_more: offset + limit < sorted.length,
  };
}

export async function matchHistory(req: Request, res: Response) {
  const viewer = req.userId;
  if (!viewer) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const raw = String((req.query as Record<string, string | undefined>).user_id ?? 'me');
    const target = raw === 'me' ? viewer : raw;
    if (!/^[0-9a-f-]{36}$/i.test(target)) return res.status(400).json({ error: 'user_id must be a user id' });
    // A block hides a person's history from the other, in both directions.
    if (target !== viewer && (await isBlockedBetween(viewer, target))) {
      return res.json({ matches: [], played_count: 0, counted_count: 0, officiated_count: 0, has_more: false });
    }
    const limit = Math.min(Math.max(Number((req.query as any).limit ?? 50) || 50, 1), 100);
    const offset = Math.max(Number((req.query as any).offset ?? 0) || 0, 0);
    const q0 = typeof (req.query as any).q === 'string' ? String((req.query as any).q).trim().slice(0, 60) : '';
    const hideVoided = String((req.query as any).voided ?? '') === 'hide';

    // Audit #90: the whole history in ONE database query (migration 150) — the
    // page's ids, the counts — then just this page's matches. It read every match
    // the person ever played (6,161 for QA B, ~75 round trips: 31 s on live).
    const fast = await supabase.rpc('match_history_page', { p_user: target, p_offset: offset, p_limit: limit, p_q: q0 ? escapeLike(q0) : null, p_hide_voided: hideVoided });
    if (!fast.error && Array.isArray((fast.data as { page?: unknown } | null)?.page)) {
      const h = fast.data as { played_count: number; counted_count?: number; officiated_count: number; voided_count: number; total: number; page: Array<{ id: string; side: string | null; role: 'played' | 'officiated'; seat?: string | null }> };
      const page = h.page ?? [];
      const { data: rowsP, error: errP } = page.length
        ? await supabase.from('matches').select('*').in('id', page.map((p) => p.id))
        : { data: [] as any[], error: null };
      if (errP) return res.status(500).json({ error: sanitizeError(errP) });
      const byId = new Map(((rowsP ?? []) as any[]).map((m) => [m.id as string, m]));
      // Q58 (Dipak, 21 Nov 2026: B): an assistant referee / fourth official (a named seat, migration 168) sees the
      // match with their seat's badge; officiated_count is the main official's only.
      const matches = page.map((p) => byId.get(p.id) ? { ...byId.get(p.id), my_role: p.role, my_side: p.side ?? null, my_seat: p.seat ?? null } : null).filter(Boolean) as any[];
      await attachTeamNames(matches);
      return res.json({ matches, played_count: Number(h.played_count) || 0, counted_count: Number(h.counted_count ?? h.played_count) || 0, officiated_count: Number(h.officiated_count) || 0, voided_count: Number(h.voided_count) || 0, total: Number(h.total) || 0, has_more: offset + limit < (Number(h.total) || 0) });
    }

    // Before migration 150 is on the database: the old way (slow for a big history).
    // Oct 2026 sweep: each read stopped at 1000 rows (PostgREST's cap), so a
    // player with more matches lost the rest — and the counts with them.
    const [parts, umps] = await Promise.all([
      selectAll<{ match_id: string; team_side: string }>((from, to) => supabase.from('match_participants')
        .select('match_id, team_side').eq('user_id', target).order('match_id', { ascending: true }).range(from, to)),
      selectAll<{ id: string }>((from, to) => supabase.from('matches')
        .select('id').eq('umpire_id', target).order('id', { ascending: true }).range(from, to)),
    ]);
    const sideOf = new Map<string, string>();
    for (const p of parts) sideOf.set(p.match_id as string, p.team_side as string);
    const officiated = new Set(umps.map((m) => m.id as string));
    const ids = Array.from(new Set([...sideOf.keys(), ...officiated]));
    if (ids.length === 0) return res.json({ matches: [], played_count: 0, counted_count: 0, officiated_count: 0, has_more: false });

    const rows: any[] = [];
    for (let i = 0; i < ids.length; i += 200) {
      const { data, error } = await supabase
        .from('matches')
        .select('*')
        .in('id', ids.slice(i, i + 200))
        // N-R7-S158 (REG-091): and a match voided while live (still 'live', with voided_at)
        .or('status.in.(completed,abandoned),voided_at.not.is.null');
      if (error) return res.status(500).json({ error: sanitizeError(error) });
      rows.push(...(data ?? []));
    }
    // The counts are over the whole history; the list can be narrowed — by a
    // team name (`q`) and with voided matches hidden (`voided=hide`) — on the
    // server, so a search finds a match on any page (it searched one page).
    // N-R4-3: real players per casual match, for Played (a ranked match always counts).
    const players = await countParticipantsByMatch(rows.filter((m) => sideOf.has(m.id) && !m.is_ranked && m.status === 'completed').map((m) => m.id));
    const all = buildHistory(rows, sideOf, 0, 0, players, target);
    const q = typeof (req.query as any).q === 'string' ? String((req.query as any).q).trim().slice(0, 60) : '';
    const named = q ? await matchesNamed(rows, q) : rows;
    const voidedCount = named.filter((m) => !!m.voided_at).length;
    const shown = String((req.query as any).voided ?? '') === 'hide' ? named.filter((m) => !m.voided_at) : named;
    const out = buildHistory(shown, sideOf, offset, limit);
    await attachTeamNames(out.matches);
    return res.json({ ...out, played_count: all.played_count, counted_count: all.counted_count, officiated_count: all.officiated_count, voided_count: voidedCount, total: shown.length });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// GET /matches/open — list open matches (is_open=true, not yet completed).
// Optional sport_id and city_id filters. Ordered by scheduled_at ascending so
// the soonest match shows first.
export async function listOpenMatches(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { sport_id, city_id } = req.query as Record<string, string | undefined>;
    // Phase 3 B05-F16: city_id=nope gave a 500.
    if (city_id && !isUuid(city_id)) return res.status(400).json({ error: 'Invalid id', code: 'INVALID_ID' });
    if (sport_id != null && typeof sport_id !== 'string') return res.status(400).json({ error: 'Unknown sport', code: 'BAD_SPORT' });
    const resolvedSportId = await resolveSportId(sport_id);
    if (sport_id && !resolvedSportId) return res.status(400).json({ error: 'Unknown sport', code: 'BAD_SPORT' });
    // SC-263: a "suggested for you" match you CREATED, one that's already FULL, or
    // one you've already JOINED is a silly suggestion. Exclude all three. (Single
    // caller = HomeScreen, verified — safe to filter server-side. Sport/city
    // relevance ranking is a later feature, not this bug.)
    // The ranking context below (your city, sports, ratings) does not depend on
    // the candidate list, so it is read in the same round as your joined
    // matches rather than after the candidate query.
    const contextP = Promise.all([
      supabase.from('users').select('city_id').eq('id', userId).maybeSingle(),
      supabase.from('user_sports').select('sport_id').eq('user_id', userId),
      supabase.from('user_sport_profiles').select('sport_id, rating').eq('user_id', userId),
    ]);
    contextP.catch(() => undefined);
    // BUILD 1.6 (found on the device): every match you ever joined went into
    // the URL as `not id in (…)`, so a regular player's list grew past what the
    // database accepts and the whole request failed (500). Only a joined match
    // that could still be suggested matters — scheduled, open, not past — and it
    // is left out here in code, never in the URL.
    const cutoffIso = discoveryCutoffIso();
    const { data: joinedRows } = await pagedRead(() => supabase
      .from('match_participants')
      .select('match_id, match:matches!inner(id)')
      .eq('user_id', userId)
      .eq('match.status', 'scheduled')
      .eq('match.is_open', true)
      .gte('match.scheduled_at', cutoffIso));
    const joinedIds = new Set((joinedRows ?? []).map((r) => r.match_id as string));
    let query = supabase
      .from('matches')
      .select('*')
      .eq('is_open', true)
      .eq('status', 'scheduled')
      // SC-441 (M3): never suggest a match whose start time has already passed.
      // There was NO date predicate here at all, so a fixture from two months ago
      // was still being recommended to brand-new users as something to join.
      .gte('scheduled_at', cutoffIso)
      .neq('created_by', userId) // not your own
      .gt('players_needed', 0) // not full (also drops null)
      .order('scheduled_at', { ascending: true })
      // Room for the joined ones dropped below, so 100 are still offered.
      .limit(100 + joinedIds.size);
    if (resolvedSportId) query = query.eq('sport_id', resolvedSportId);
    if (city_id) query = query.eq('city_id', city_id);
    // SC-335: don't suggest an open match in an out-of-scope sport.
    const activeIds = await activeSportIds();
    if (activeIds) query = query.in('sport_id', activeIds);
    const hideTest = await hideTestFor(userId);
    if (hideTest) query = excludeTest(query); // B03 (V245, D3)
    // Oct 2026 sweep: how many there are in all — the Sport Hub's "open" tile
    // counted this list, which stops at 100. Same filters, counted by the
    // database, less the ones you've already joined.
    let countQ = supabase.from('matches').select('id', { count: 'exact', head: true })
      .eq('is_open', true).eq('status', 'scheduled').gte('scheduled_at', cutoffIso)
      .neq('created_by', userId).gt('players_needed', 0);
    if (resolvedSportId) countQ = countQ.eq('sport_id', resolvedSportId);
    if (city_id) countQ = countQ.eq('city_id', city_id);
    if (activeIds) countQ = countQ.in('sport_id', activeIds);
    if (hideTest) countQ = excludeTest(countQ);
    if (joinedIds.size > 0 && joinedIds.size <= 200) countQ = countQ.not('id', 'in', `(${[...joinedIds].join(',')})`);
    const [{ data, error }, { count: totalOpen }] = await Promise.all([query, countQ]);
    if (error) return res.status(500).json({ error: sanitizeError(error) });
    // N-R7-S161 (SIDE-A10-1): a match you couldn't join because of a block (its creator or a
    // player in it blocked you, or you them — POST /join refuses it) is not offered either.
    const blocked = await blockedUserIds(userId);
    const blockedMatchIds = new Set<string>();
    if (blocked.size > 0) {
      const ids = (data ?? []).map((m) => m.id as string);
      for (const m of data ?? []) if (blocked.has(m.created_by as string)) blockedMatchIds.add(m.id as string);
      if (ids.length > 0) {
        const { data: bp } = await pagedRead(() => supabase
          .from('match_participants').select('match_id').in('match_id', ids).in('user_id', [...blocked]));
        for (const r of bp ?? []) blockedMatchIds.add(r.match_id as string);
      }
    }
    const matches = (data ?? [])
      .filter((m) => !joinedIds.has(m.id as string) && !blockedMatchIds.has(m.id as string))
      .slice(0, 100);
    const total = Math.max((totalOpen ?? 0) - blockedMatchIds.size, matches.length);

    // SC-273: relevance ranking. A deterministic, EXPLAINABLE weighted sort —
    // not AI/ML. We reorder the open matches by how relevant each is to THIS
    // user, using data we already have. SOFT not HARD: this only re-orders;
    // nothing is filtered out here (the only excludes are the SC-263
    // correctness ones above). A user with no sports / no city contributes 0
    // on those axes and degrades cleanly to soonest-first — never an empty
    // card. All context reads are best-effort: any failure just means that
    // signal scores 0, so a DB hiccup degrades ordering, it never errors.
    //
    // Weights, and why:
    //   sport you play    +100   dominant axis — a match in a sport you don't
    //                            play is near-useless however near/soon it is.
    //   same city          +40   you can physically show up; ranks below sport
    //                            but above any combination of refinements
    //                            (40 > 15 + 15).
    //   close ELO band  +15/+8   a competitive, balanced game — within 150 /
    //                            300 rating points of the match creator in the
    //                            match's sport (only when you're rated in it).
    //   timing     +15/10/5/0    a soon match needs players NOW (≤48h / ≤7d /
    //                            ≤30d / farther); a stale past-dated open match
    //                            is penalised −25.
    // Everything is additive onto 0, ties break by soonest scheduled_at then id
    // (fully deterministic).
    // SC-441 (M3): this block used to be guarded by `if (matches.length > 1)`,
    // which made the staleness penalty below DEAD CODE in exactly the case that
    // needed it most — when a city/sport has one open match, it is served as the
    // top suggestion however old it is, and the −25 never runs. Ranking a single
    // match is a no-op anyway, so the guard bought nothing and hid a bug.
    {
      const [meRes, sportsRes, myRatingsRes] = await contextP;
      const myCityId = (meRes.data?.city_id as string | null) ?? null;
      const mySports = new Set<string>((sportsRes.data ?? []).map((r) => r.sport_id as string));
      const myRating = new Map<string, number>();
      for (const r of myRatingsRes.data ?? []) {
        if (r.sport_id != null && r.rating != null) myRating.set(r.sport_id as string, Number(r.rating));
      }

      // Match skill proxy = the creator's rating in the match's sport. One
      // bounded query for all candidate creators.
      const creatorIds = Array.from(
        new Set(matches.map((m) => m.created_by as string | null).filter(Boolean) as string[]),
      );
      const creatorRating = new Map<string, number>(); // key `${creatorId}:${sportId}`
      if (creatorIds.length > 0) {
        const { data: crs } = await pagedRead(() => supabase
          .from('user_sport_profiles')
          .select('user_id, sport_id, rating')
          .in('user_id', creatorIds));
        for (const r of crs ?? []) {
          if (r.rating != null) creatorRating.set(`${r.user_id}:${r.sport_id}`, Number(r.rating));
        }
      }

      const now = Date.now();
      const DAY = 86400000;
      const relevance = (m: (typeof matches)[number]): number => {
        let s = 0;
        const sport = m.sport_id as string | null;
        if (sport && mySports.has(sport)) s += 100;
        if (myCityId && m.city_id && m.city_id === myCityId) s += 40;
        if (sport && myRating.has(sport)) {
          const cr = creatorRating.get(`${m.created_by}:${sport}`);
          if (cr != null) {
            const gap = Math.abs(myRating.get(sport)! - cr);
            if (gap <= 150) s += 15;
            else if (gap <= 300) s += 8;
          }
        }
        const when = m.scheduled_at ? new Date(m.scheduled_at as string).getTime() : NaN;
        if (!Number.isNaN(when)) {
          const dt = when - now;
          if (dt < 0) s -= 25;
          else if (dt <= 2 * DAY) s += 15;
          else if (dt <= 7 * DAY) s += 10;
          else if (dt <= 30 * DAY) s += 5;
        }
        return s;
      };

      const scored = matches.map((m) => ({
        m,
        s: relevance(m),
        t: m.scheduled_at ? new Date(m.scheduled_at as string).getTime() : Infinity,
      }));
      scored.sort((a, b) => (b.s - a.s) || (a.t - b.t) || String(a.m.id).localeCompare(String(b.m.id)));
      return res.json({ matches: scored.map((x) => x.m), total });
    }

    return res.json({ matches, total });
  } catch (e) {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

/**
 * Took part: the creator, the umpire, anyone in the line-up, or a member of
 * either registered team. Exported for tests.
 * E-100 (Round 6): a member who was on the team when the match was played —
 * someone who joined afterwards took no part in it.
 */
export async function tookPartInMatch(
  match: {
    id: string; created_by?: string | null; umpire_id?: string | null; team_a_id?: string | null; team_b_id?: string | null;
    completed_at?: string | null; scheduled_at?: string | null;
  },
  userId: string,
): Promise<boolean> {
  if (match.created_by === userId || match.umpire_id === userId) return true;
  const { data: row } = await supabase
    .from('match_participants')
    .select('user_id')
    .eq('match_id', match.id)
    .eq('user_id', userId)
    .maybeSingle();
  if (row) return true;
  const teamIds = [match.team_a_id, match.team_b_id].filter(Boolean) as string[];
  if (!teamIds.length) return false;
  let q = supabase
    .from('team_members')
    .select('user_id')
    .in('team_id', teamIds)
    .eq('user_id', userId);
  const playedBy = match.completed_at ?? match.scheduled_at ?? null;
  if (playedBy) q = q.lte('joined_at', playedBy);
  const { data: member } = await q.limit(1).maybeSingle();
  return !!member;
}

// POST /matches/:id/rate  { matchQuality: 1-5, wouldPlayAgain: boolean }
// Inserts one row per (match, rater) into match_ratings. Returns the
// existing row if the user has already rated this match.
export async function rateMatchHandler(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { id } = req.params;
    const { matchQuality, wouldPlayAgain } = req.body ?? {};
    // Phase 3 B05-F8: whole stars only (2.5 failed the insert with a 500).
    if (typeof matchQuality !== 'number' || !Number.isInteger(matchQuality) || matchQuality < 1 || matchQuality > 5) {
      return res.status(400).json({ error: 'matchQuality must be 1-5' });
    }
    if (typeof wouldPlayAgain !== 'boolean') {
      return res.status(400).json({ error: 'wouldPlayAgain must be boolean' });
    }

    // SC-108: the match must exist and be completed — you can only rate a match
    // that actually happened.
    const { data: match } = await supabase
      .from('matches')
      .select('id, status, created_by, umpire_id, team_a_id, team_b_id, voided_at, completed_at, scheduled_at')
      .eq('id', id)
      .maybeSingle();
    if (!match) return res.status(404).json({ error: 'Match not found' });
    if (match.status !== 'completed') {
      return res.status(400).json({ error: 'Can only rate a completed match' });
    }
    // Phase 3 B05-F8: a voided match counts nowhere, and only the people in it
    // rate it — anyone could move a stranger's match rating before.
    if (match.voided_at) {
      return res.status(409).json({ error: 'This match was voided, so it can’t be rated.', code: 'MATCH_VOIDED' });
    }
    if (!(await tookPartInMatch(match, userId))) {
      return res.status(403).json({ error: 'Only people who took part in this match can rate it.', code: 'NOT_IN_MATCH' });
    }

    // Dedupe — one rating per user per match.
    const { data: existing } = await supabase
      .from('match_ratings')
      .select('*')
      .eq('match_id', id)
      .eq('rater_id', userId)
      .maybeSingle();
    if (existing) return res.json({ success: true, rating: existing, alreadyRated: true });

    const { data, error } = await supabase
      .from('match_ratings')
      .insert({
        match_id: id,
        rater_id: userId,
        match_quality: matchQuality,
        would_play_again: wouldPlayAgain,
      })
      .select('*')
      .single();
    if (error) return res.status(500).json({ error: sanitizeError(error) });

    return res.json({ success: true, rating: data });
  } catch (e) {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// PATCH /matches/:id/toss  { tossWinnerTeamId, tossChoice }
// Stores the toss outcome on the match row so the scoring screen can
// display it in its header.
export async function setMatchTossHandler(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  const { id } = req.params;
  const { tossWinnerTeamId, tossWinnerSide, tossChoice } = req.body || {};
  if (!tossChoice) return res.status(400).json({ error: 'tossChoice is required' });
  // Phase 3 B05-F4: only what the toss screen sends (and chasingSide reads) is
  // stored; an object was stored as-is and a junk team id failed with a 500.
  if (tossChoice !== 'bat' && tossChoice !== 'bowl') {
    return res.status(400).json({ error: 'The toss winner chooses to bat or bowl.', code: 'BAD_TOSS_CHOICE' });
  }
  if (tossWinnerSide != null && tossWinnerSide !== 'A' && tossWinnerSide !== 'B') {
    return res.status(400).json({ error: 'The toss winner is side A or side B.', code: 'BAD_TOSS_SIDE' });
  }

  const { data: match } = await supabase
    .from('matches')
    .select('id, created_by, umpire_id, scorer_id, status, score_summary, tournament_id, is_ranked, team_a_id, team_b_id, team_a_name, team_b_name, sport_id, rules')
    .eq('id', id)
    .maybeSingle();
  if (!match) return res.status(404).json({ error: 'Match not found' });
  if (tossWinnerTeamId != null && tossWinnerTeamId !== match.team_a_id && tossWinnerTeamId !== match.team_b_id) {
    return res.status(400).json({ error: 'The toss winner must be one of the two teams.', code: 'BAD_TOSS_WINNER' });
  }
  if (!(await canOfficiateMatch(match, userId))) {
    return res.status(403).json({ error: match.tournament_id ? 'Only a tournament organiser or the umpire can record the toss' : 'Only the creator or umpire can record the toss' });
  }
  // SC-430: one scorer per match — the toss is a scoring write like any other.
  // 409 with LEASE_LOST so the outbox halts the queue and asks the human rather
  // than dropping or silently merging anything.
  {
    const verdict = await checkLease(id, userId, deviceIdOf(req));
    if (!verdict.ok) {
      return res.status(409).json(leaseRefusal(verdict, userId));
    }
  }
  // SC-42: a finished match is immutable — no toss changes. Audit D3 v2 (review S5): unless its organiser is correcting it.
  if (isTerminalMatchStatus(match.status) && !(await correctionEditor(match as never, userId))) {
    return res.status(409).json({ error: 'This match is finished and can no longer be changed' });
  }
  // Phase 3 B05-F3: the toss starts the match, so the F-02 gate applies — it
  // set an unaccepted ranked singles match live, where it then sat stuck.
  {
    const refusal = await opponentNotAcceptedRefusal(match);
    if (refusal) return res.status(409).json(refusal);
  }
  // E64 final F-a (D-24 hole a): …and a tournament fixture starts only with each side's line-up at the
  // tournament's fewest players (the first ball is checked the same way).
  if (match.status === 'scheduled') {
    const short = await lineupToStartProblem(match as never);
    if (short) return res.status(409).json(short);
  }

  // Recording the toss is the moment play begins, so flip the match to `live`
  // here. Without this the match stayed `scheduled` while being actively
  // scored — the live scoreboard / scorecard / timeline (status-gated) showed
  // 0-0, and the hub listed it under "upcoming" instead of "live". Guard so we
  // never downgrade an already completed/cancelled match.
  const update: Record<string, unknown> = {
    toss_winner_team_id: tossWinnerTeamId ?? null,
    toss_choice: tossChoice,
    updated_at: new Date().toISOString(),
  };
  // Persist the toss winner by SIDE inside score_summary (JSONB, no schema
  // change) so the batting order is correct for free-text-team matches where
  // toss_winner_team_id is null (L-003).
  //
  // SC-442: this comment used to assert "recomputeSummary preserves this key".
  // It did not — the claim was written as fact and never checked, and the key
  // was dropped on the next recompute, which made a successful chase report
  // "won by N runs" instead of "by N wickets". It IS preserved now, explicitly,
  // alongside result/winner_side/walkover.
  if (tossWinnerSide === 'A' || tossWinnerSide === 'B') {
    const ss = (match.score_summary as Record<string, unknown>) || {};
    ss.toss_winner_side = tossWinnerSide;
    update.score_summary = ss;
  }
  if (match.status === 'scheduled') {
    update.status = 'live';
  }

  const { data, error } = await supabase
    .from('matches')
    .update(update)
    .eq('id', id)
    .select('*')
    .single();
  if (error) return res.status(500).json({ error: sanitizeError(error) });

  return res.json({ match: data });
}

// POST /matches/:id/join — join an open match as a player.
// Inserts a match_participants row with team_side='A' (simple heuristic —
// future iterations can balance sides automatically).
export async function joinOpenMatch(req: Request, res: Response) {
  // Q38: the match's chat follows its people (line-up, officials), once the change has gone through.
  if (req.params?.id) syncAfterSuccess(res, () => syncMatchChatMembers(String(req.params.id)));
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { id } = req.params;

    // SC-279: an 'approval' match can't be instant-joined — the creator gates it.
    // Tell the FE to use the request flow. Read is cheap and before any mutation.
    const { data: policyRow } = await supabase
      .from('matches').select('join_policy, status').eq('id', id).maybeSingle();
    // F-08: only a scheduled match takes joiners — a live or abandoned one did.
    // (Migration 095 refuses it under the lock as well; this answers first.)
    if (policyRow && policyRow.status !== 'scheduled') {
      return res.status(409).json({ error: 'This match has already started or finished.', code: 'MATCH_NOT_JOINABLE' });
    }
    if (policyRow?.join_policy === 'approval') {
      return res.status(409).json({
        error: 'This match requires the creator’s approval. Request to join instead.',
        code: 'APPROVAL_REQUIRED',
      });
    }

    // SC-261: joining a match drops you into its shared match chat with the
    // creator and every current participant — so it's block-gated exactly like
    // joinTeamByCode: a user blocked (either direction) with the creator OR any
    // participant can't join, else a block is bypassed into a shared space.
    // Creator-only would still leak a blocked CO-PLAYER into the chat. Checked in
    // the controller (not the capacity RPC) so the RPC stays capacity-only.
    const blocked = await blockedUserIds(userId);
    if (blocked.size > 0) {
      const { data: mrow } = await supabase
        .from('matches').select('created_by').eq('id', id).maybeSingle();
      const { data: parts } = await pagedRead(() => supabase
        .from('match_participants').select('user_id').eq('match_id', id));
      const others = new Set<string>([
        ...(mrow?.created_by ? [mrow.created_by as string] : []),
        ...((parts ?? []).map((p) => p.user_id as string)),
      ]);
      if ([...others].some((uid) => blocked.has(uid))) {
        return res.status(403).json({ error: 'You can’t join this match.', code: 'BLOCKED_FROM_MATCH' });
      }
    }

    // SC-59: capacity check + participant insert + players_needed decrement are
    // done atomically in one transaction (join_open_match, migration 039). The
    // old JS read-modify-write on a stale snapshot let N concurrent joins all
    // pass the check and oversell a match's open slots without bound. The RPC
    // takes a row lock on the match so joins serialize; already-joined users are
    // handled idempotently under the lock (no 23505 leak — SC-63).
    const { data, error } = await supabase.rpc('join_open_match', {
      p_match_id: id,
      p_user_id: userId,
    });
    if (error) return res.status(500).json({ error: sanitizeError(error) });

    const row = (Array.isArray(data) ? data[0] : data) as
      | { status: string; players_needed: number | null }
      | undefined;
    const status = row?.status;
    const playersNeeded = row?.players_needed ?? 0;

    switch (status) {
      case 'joined':
        // SC-260: tell the pickup organiser someone joined — their whole reason
        // to care. Best-effort, 'matches'-gated (see PREF_CATEGORY).
        inBackground(notifyMatchParticipation(id, userId, 'joined'), 'notifyMatchParticipation'); // audit #99
        await addToMatchChat(String(id), userId); // SEC-W-9: joining it yourself is saying yes — its chat too
        return res.json({ success: true, players_needed: playersNeeded });
      case 'already_joined':
        return res.json({ success: true, alreadyJoined: true, players_needed: playersNeeded });
      case 'full':
        return res.status(409).json({ error: 'Match is full', code: 'MATCH_FULL' });
      case 'started':
        return res.status(409).json({ error: 'This match has already started or finished.', code: 'MATCH_NOT_JOINABLE' });
      case 'not_open':
        return res.status(400).json({ error: 'Match is not open' });
      case 'not_found':
        return res.status(404).json({ error: 'Match not found' });
      default:
        return res.status(500).json({ error: 'Internal server error' });
    }
  } catch (e) {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// SC-260: notify the match creator when a player joins/leaves their open match.
// Best-effort (never blocks the join/leave); self-actions don't self-notify
// (actorId filter). 'matches'-gated via PREF_CATEGORY. actor != creator only.
async function notifyMatchParticipation(
  matchId: string,
  actorId: string,
  kind: 'joined' | 'left',
): Promise<void> {
  try {
    const { data: m } = await supabase
      .from('matches')
      .select('created_by, sport_id, team_a_name, team_b_name')
      .eq('id', matchId)
      .maybeSingle();
    if (!m?.created_by || m.created_by === actorId) return;
    const { data: actor } = await supabase.from('users').select('name').eq('id', actorId).maybeSingle();
    let sportName = 'match';
    if (m.sport_id) {
      const { data: sp } = await supabase.from('sports').select('name').eq('id', m.sport_id).maybeSingle();
      if (sp?.name) sportName = `${sp.name} match`;
    }
    const who = actor?.name ?? 'A player';
    await notifyUsers(
      [m.created_by as string],
      {
        type: kind === 'joined' ? 'match_joined' : 'match_left',
        title: kind === 'joined' ? 'New player joined' : 'A player left',
        body: `${who} ${kind === 'joined' ? 'joined' : 'left'} your ${sportName}.`,
        data: { matchId, screen: 'MatchDetail' },
      },
      { actorId },
    );
  } catch {
    // best-effort
  }
}

// POST /matches/:id/leave — SC-262: a joined player withdraws from an open match.
// Symmetric to join_open_match: frees the slot (players_needed +1, is_open=true)
// atomically under a row lock (leave_open_match, migration 061) so concurrent
// leaves can't lose the increment. Allowed ONLY while status ∈ (scheduled,
// upcoming) — leaving a live match would strand the scorecard, a completed one
// is history. Self-leave only. The creator MAY leave as a player: created_by is
// immutable and independent of participation, so no captain-orphan (unlike
// SC-243 teams). NOTE: players_needed is a soft "still looking" hint — a
// lineup-added participant (never decremented it) leaving bumps it by 1, an
// accepted imprecision, not an invariant.
export async function leaveMatch(req: Request, res: Response) {
  // Q38: the match's chat follows its people (line-up, officials), once the change has gone through.
  if (req.params?.id) syncAfterSuccess(res, () => syncMatchChatMembers(String(req.params.id)));
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { id } = req.params;
    // V-1: leaving is for OPEN pickups — a group that loses one of several. In
    // a singles match it strands the other player with a one-person "match",
    // and on a team match the line-up belongs to the officials. The challenger
    // cancels, the opponent declines, a team player answers "Can't".
    const { data: m } = await supabase
      .from('matches').select('is_open, team_a_id, team_b_id').eq('id', id).maybeSingle();
    if (m && !m.is_open) {
      const singles = !m.team_a_id && !m.team_b_id;
      return res.status(409).json({
        error: singles
          ? 'You can’t leave a singles match — decline the challenge instead, or the organiser can cancel it.'
          : 'Only open pickup matches can be left. Answer “Can’t” so the organiser knows.',
        code: 'NOT_AN_OPEN_MATCH',
      });
    }
    const { data, error } = await supabase.rpc('leave_open_match', {
      p_match_id: id,
      p_user_id: userId,
    });
    if (error) return res.status(500).json({ error: sanitizeError(error) });
    const row = (Array.isArray(data) ? data[0] : data) as
      | { status: string; players_needed: number | null }
      | undefined;
    const status = row?.status;
    const playersNeeded = row?.players_needed ?? 0;
    switch (status) {
      case 'left':
        inBackground(notifyMatchParticipation(id, userId, 'left'), 'notifyMatchParticipation'); // audit #99
        return res.json({ success: true, players_needed: playersNeeded });
      case 'not_participant':
        return res.status(400).json({ error: 'You are not in this match' });
      case 'not_leavable':
        return res.status(409).json({ error: 'This match can no longer be left' });
      case 'not_found':
        return res.status(404).json({ error: 'Match not found' });
      default:
        return res.status(500).json({ error: 'Internal server error' });
    }
  } catch (e) {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// GET /matches
// Attach ELO (both sides' ratings for the match's sport) to chess matches so
// the FE card/detail can show real ratings for ranked 1v1. Guests/casual
// players have no rating → null (never faked). Batch-safe (few queries total).
async function attachChessElo(matches: any[]): Promise<void> {
  if (!matches || matches.length === 0) return;
  const sportIds = [...new Set(matches.map((m) => m.sport_id).filter(Boolean))];
  if (sportIds.length === 0) return;
  // The cached sports table — this was a query on every match list.
  const sports = (await allSports()) ?? [];
  const chessSportId = sports.filter((x) => sportIds.includes(x.id)).find(
    (s: any) => String(s.slug).toLowerCase().replace(/[-_\s]/g, '') === 'chess',
  )?.id;
  if (!chessSportId) return;
  const chessMatches = matches.filter((m) => m.sport_id === chessSportId);
  if (chessMatches.length === 0) return;
  const ids = chessMatches.map((m) => m.id);
  const { data: parts } = await supabase
    .from('match_participants')
    .select('match_id, team_side, user_id')
    .in('match_id', ids);
  const uids = [...new Set((parts || []).map((p: any) => p.user_id).filter(Boolean))];
  const ratingByUser: Record<string, number> = {};
  if (uids.length > 0) {
    const { data: profs } = await supabase
      .from('user_sport_profiles')
      .select('user_id, rating')
      .eq('sport_id', chessSportId)
      .in('user_id', uids);
    for (const pr of profs || []) ratingByUser[(pr as any).user_id] = Number((pr as any).rating);
  }
  const bySide: Record<string, { A: number | null; B: number | null }> = {};
  for (const m of chessMatches) bySide[m.id] = { A: null, B: null };
  for (const pt of parts || []) {
    const side: 'A' | 'B' = (pt as any).team_side === 'B' ? 'B' : 'A';
    const r = ratingByUser[(pt as any).user_id];
    if (r != null && bySide[(pt as any).match_id]![side] == null) bySide[(pt as any).match_id]![side] = r;
  }
  for (const m of chessMatches) m.elo = bySide[m.id];
}


// GET /matches/next · B04 (V006, D1): the one match Home's "Your next match"
// card shows — the soonest scheduled match you play in (see utils/nextMatch).
// `overdue` when its start time has passed, so Home can say "start or reschedule".
/** V216: "Lions vs Tigers no longer counts. Priya voided it: “rain stopped play”." */
export function voidNoticeBody(label: string, voiderName: string | null, reason: string): string {
  const who = voiderName?.trim() || 'The organiser';
  const why = reason.trim();
  return why
    ? `${label} no longer counts. ${who} voided it: “${why}”.`
    : `${label} no longer counts. ${who} voided it.`;
}

export async function nextMatch(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { match, overdue } = pickNextMatch(await myScheduledMatches(userId));
    if (match) await attachTeamNames([match]);
    return res.json({ match, overdue });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

/**
 * N-R7-267 (Step 2 B10, SP-VBL-C15) · GET /matches/my-live: every live, unvoided
 * match you play in, created or follow — all of them, each with `relation`, the
 * ones you play in / created first. Home's ticker and the front of its live strip
 * read it, so your match is never lost among thousands of other live ones.
 */
export async function myLiveMatches(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const activeIds = await activeSportIds();
    const rows = sortMyLive((await myMatchesWithStatus(userId, 'live', { followed: true }))
      .filter((m) => !activeIds || activeIds.includes(m.sport_id)));
    await attachTeamNames(rows);
    return res.json({ matches: rows, total: rows.length });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

/**
 * Item 26 (25 Nov 2026) · GET /matches/home: what GET /matches/next and GET /matches/my-live answer, in
 * one call that shares their reads. { next: { match, overdue }, my_live: { matches, total } }.
 */
export async function homeMatches(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const [activeIds, mine] = await Promise.all([activeSportIds(), myHomeMatches(userId)]);
    const live = sortMyLive(mine.live.filter((m) => !activeIds || activeIds.includes(m.sport_id)));
    const { match, overdue } = mine.next;
    await Promise.all([attachTeamNames(live), match ? attachTeamNames([match]) : null]);
    return res.json({ next: { match, overdue }, my_live: { matches: live, total: live.length } });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

/**
 * Item 13 (25 Nov 2026): the columns a match LIST sends — every one an app version reads. Left out
 * (unread in lists): squad_locked_at, scorecard_locked_at, mvp_user_id, result_type, is_test_seed,
 * called_by, official_report, loser_next_match_id, loser_next_slot, umpire_offer_by, umpire_offer_at,
 * client_key. GET /matches/:id still sends the whole row.
 */
export const MATCH_LIST_COLUMNS = 'id, sport_id, tournament_id, team_a_id, team_b_id, team_a_name, team_b_name, scheduled_at, venue, city_id, format, overs, status, winner_team_id, score_summary, created_by, umpire_id, created_at, updated_at, is_open, players_needed, is_ranked, round, match_no, group_label, next_match_id, next_slot, chat_id, ground_label, join_policy, voided_at, voided_by, void_reason, rules, third_place, scorer_id, called_at, toss_winner_team_id, toss_choice, completed_at, tie_toss, bracket, replaced_by';

/**
 * Item 28 (25 Nov 2026): a team's next scheduled match, by the app's own rule (pickNextMatch in
 * TeamDetailScreen): the first still ahead, else one with no time yet, else the most recent overdue one.
 * It read the team's first 100 to show one (and past 100 overdue fixtures missed the next).
 */
async function teamNextMatch(teamId: string, tournamentId: string | null, sportId: string | null): Promise<any | null> {
  const now = new Date().toISOString();
  const activeIds = await activeSportIds();
  const one = (narrow: (q: any) => any) => {
    let q: any = notVoided(supabase.from('matches').select(MATCH_LIST_COLUMNS).eq('status', 'scheduled').or(`team_a_id.eq.${teamId},team_b_id.eq.${teamId}`));
    if (tournamentId) q = q.eq('tournament_id', tournamentId);
    if (sportId) q = q.eq('sport_id', sportId);
    if (activeIds) q = q.in('sport_id', activeIds);
    return narrow(q).limit(1).then(({ data, error }: { data: any[] | null; error: unknown }) => { if (error) throw error; return data?.[0] ?? null; });
  };
  const [ahead, untimed, overdue] = await Promise.all([
    one((q) => q.gte('scheduled_at', now).order('scheduled_at', { ascending: true }).order('id', { ascending: true })),
    one((q) => q.is('scheduled_at', null).order('id', { ascending: true })),
    one((q) => q.lt('scheduled_at', now).order('scheduled_at', { ascending: false }).order('id', { ascending: false })),
  ]);
  return ahead ?? untimed ?? overdue;
}

export async function listMatches(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { sport_id, status, tournament_id, team_id, mine } = req.query as Record<string, string | undefined>;
    // Accept either a UUID or a slug/name for sport_id — the mobile app
    // has some legacy call sites that still pass 'cricket' / 'badminton'.
    // Phase 3 B05-F16: a bad id gave a 500 (team_id also went into .or()
    // unchecked), and an unknown sport was silently ignored.
    if ((team_id && !isUuid(team_id)) || (tournament_id && !isUuid(tournament_id)) || (sport_id != null && typeof sport_id !== 'string')) {
      return res.status(400).json({ error: 'Invalid id', code: 'INVALID_ID' });
    }
    const resolvedSportId = await resolveSportId(sport_id);
    if (sport_id && !resolvedSportId) return res.status(400).json({ error: 'Unknown sport', code: 'BAD_SPORT' });
    // Item 28 (25 Nov 2026): a team page's one next match (?pick=next).
    if (team_id && status === 'scheduled' && (req.query as Record<string, unknown>).pick === 'next') {
      const match = await teamNextMatch(team_id, tournament_id ?? null, resolvedSportId ?? null);
      if (match) await Promise.all([attachChessElo([match]), attachTeamNames([match])]);
      return res.json({ matches: match ? [match] : [], total: match ? 1 : 0, limit: 1, offset: 0, has_more: false });
    }
    const p = parsePagination(req.query as Record<string, unknown>);
    // B03 test fixtures are hidden from a real viewer's discovery lists, not from history scopes.
    const hideTestRows = !mine && !team_id && !tournament_id && (await hideTestFor(userId));
    // N-R7-S154 (SIDE-A4-1): …and so is an unflagged match against a TEST team (its name would show
    // in Sport hub). The two embeds keep only a test team; a match whose embed is empty is kept.
    const TEST_SIDES = ', xta:teams!team_a_id(id), xtb:teams!team_b_id(id)';
    let query = supabase
      .from('matches')
      .select(`${MATCH_LIST_COLUMNS}${hideTestRows ? TEST_SIDES : ''}`, { count: 'exact' })
      .range(p.from, p.to);
    // SC-443 (M5) · results are ordered by when they FINISHED.
    //
    // Everything was ordered by scheduled_at desc. Two problems, found in that
    // order. First, Postgres orders DESC with NULLS FIRST, and a great many rows
    // carry no scheduled_at, so every undated row sorted ahead of every dated
    // one — ~45 screens of scrolling never reached a match completed fifteen
    // minutes earlier (SC-442 fixed that with nullsFirst: false). Then, with the
    // dates showing, the top of the list was matches scheduled for NEXT WEEK
    // that were somehow already completed: seed rows whose scheduled_at is in
    // the future. "Most recent results first" has to mean most recently PLAYED.
    //
    // updated_at is the proxy — it is bumped on completion. (completed_at, SC-415,
    // exists only for completed rows, not abandoned ones, so it can't order both.)
    // Void and restore deliberately do NOT bump it (U-37).
    // Upcoming lists still order by scheduled_at, because there the kick-off
    // time IS the thing being sorted.
    const finishedFirst = status === 'completed' || status === 'abandoned';
    // B05 (V097): an UPCOMING list reads soonest first — the next match at the
    // top. Scheduled lists came back latest-first, so the Sport Hub showed
    // 3 Oct above 29 Sep. Everything else keeps newest first.
    query = finishedFirst
      ? query.order('updated_at', { ascending: false, nullsFirst: false })
      : status === 'scheduled'
        ? query.order('scheduled_at', { ascending: true, nullsFirst: false })
        : query.order('scheduled_at', { ascending: false, nullsFirst: false });
    // N-R7-S166 (SCR-M-048): rows with the same kick-off (or finish) time came back in any order, so they
    // swapped across page edges: some sent twice, others never. id makes every page edge fall in one place.
    query = query.order('id', { ascending: true });
    // Oct 2026 sweep: a results screen searched team names (and counted voided
    // matches) over the one page it had loaded. `q` narrows on the server — a
    // stored side name, or a registered team's name — and `voided=hide` /
    // voided_count replace the page-local filter and count.
    const q = typeof (req.query as Record<string, unknown>).q === 'string' ? String((req.query as Record<string, unknown>).q).trim().slice(0, 60) : '';
    // A registered team's name can differ from the side name stored on its
    // matches (renamed since, or never stored). Those matches are found through
    // the team join itself, so the address carries only their own match ids.
    // N-R7-S110: it carried every matching team's id, twice (up to 2 × 200) —
    // 228 teams named 'FMT Chess' made the read fail with a 500.
    let renamedIds: string[] = [];
    if (q) {
      const like = `%${escapeLike(q)}%`;
      const side = (idCol: 'team_a_id' | 'team_b_id', nameCol: 'team_a_name' | 'team_b_name') =>
        selectAll<{ id: string }>((from, to) => {
          let x: any = supabase.from('matches').select(`id, nt:teams!${idCol}!inner(name)`).ilike('nt.name', like)
            .or(`${nameCol}.is.null,${orIlikeContains([nameCol], q).replace('.ilike.', '.not.ilike.')}`);
          if (resolvedSportId) x = x.eq('sport_id', resolvedSportId);
          if (status) x = x.eq('status', status);
          if (tournament_id) x = x.eq('tournament_id', tournament_id);
          return x.order('id').range(from, to);
        });
      const [a, b] = await Promise.all([side('team_a_id', 'team_a_name'), side('team_b_id', 'team_b_name')]);
      renamedIds = [...new Set([...a, ...b].map((m) => m.id))];
    }
    const activeIds = await activeSportIds();
    // The filters, for the list and for its voided count alike.
    const scope = <Q extends { eq: Function; or: Function; in: Function }>(qb: Q): Q => {
      let x: any = qb;
      if (resolvedSportId) x = x.eq('sport_id', resolvedSportId);
      if (status) x = x.eq('status', status);
      if (tournament_id) x = x.eq('tournament_id', tournament_id);
      if (team_id) x = x.or(`team_a_id.eq.${team_id},team_b_id.eq.${team_id}`);
      if (mine === '1') x = x.eq('created_by', userId);
      if (q) {
        const byName = orIlikeContains(['team_a_name', 'team_b_name'], q);
        x = x.or(renamedIds.length ? `${byName},id.in.(${renamedIds.join(',')})` : byName);
      }
      if (activeIds) x = x.in('sport_id', activeIds);
      if (hideTestRows) x = excludeTest(x).eq('xta.is_test_seed', true).is('xta', null).eq('xtb.is_test_seed', true).is('xtb', null); // N-R7-S154
      return x as Q;
    };
    query = scope(query);
    if (String((req.query as Record<string, unknown>).voided ?? '') === 'hide') query = notVoided(query);
    // SC-441 (M2): a voided match is not live and not upcoming, whatever its
    // `status` column still says. SC-424 swept the rollups but not this endpoint,
    // so the Sport Hub's "1 LIVE" counter and Home's "FEATURED · LIVE" were both
    // counting and promoting voided matches — with a VOIDED pill on the same card.
    //
    // Deliberately NOT a blanket filter: decision D2 keeps a voided match readable
    // from team history, your own match list and past results. shouldHideVoided
    // states that distinction once.
    if (shouldHideVoided({ status, teamScoped: !!team_id, mine: mine === '1', tournamentScoped: !!tournament_id })) {
      query = notVoided(query);
      // SC-441 (M3): the same reads that must not show a voided match must not
      // show a match whose start time has long passed. Decision D2 gives a 6h
      // grace so a late start is never hidden mid-game, and keeps the match fully
      // readable from history — which is why this rides the same scoping rule
      // rather than being a blanket filter.
      if (!status || status === 'scheduled') {
        query = query.gte('scheduled_at', discoveryCutoffIso());
      }
    }
    // SC-335: never list a match in an out-of-scope sport (kabaddi/athletics seed
    // rows stay in the DB but must not surface). Skipped only if the sports read
    // fails (activeIds null) so a hiccup doesn't blank the list.
    // (SC-335 out-of-scope sports and B03 test fixtures — hidden from a real
    // viewer's discovery lists, not from history scopes — are in scope() above.)
    const wantVoidedCount = finishedFirst;
    const [{ data, error, count }, voided] = await Promise.all([
      query,
      wantVoidedCount
        ? scope(supabase.from('matches').select(`id${hideTestRows ? TEST_SIDES : ''}`, { count: 'exact', head: true })).not('voided_at', 'is', null)
        : Promise.resolve({ count: null as number | null }),
    ]);
    if (error && !isRangeError(error)) return res.status(500).json({ error: sanitizeError(error) });
    const matches = (data || []).map((m: any) => { if (hideTestRows) { delete m.xta; delete m.xtb; } return m; }); // N-R7-S154: the filter embeds are not sent
    // Independent (different fields) — together, not one after the other.
    await Promise.all([
      attachChessElo(matches), // chess cards show both players' real ELO
      attachTeamNames(matches), // SC-366: live cards need real team names
    ]);
    return res.json({ matches, ...pageMeta(count, p), ...(voided.count != null ? { voided_count: voided.count } : {}) });
  } catch (e) {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// SC-16 · Reconcile abandoned live matches. A match flips to 'live' on its first
// scoring event; if the umpire never taps "End match", it lingers 'live' forever
// and shows up as a zombie LIVE card on Home/hub. This bulk-marks matches that
// have been 'live' with no activity (`updated_at`, bumped on every scoring
// event) for STALE_LIVE_HOURS as 'abandoned' — a status the enum already allows.
//
// Safe by construction: ELO/attribution are only applied on *completion*, so an
// abandoned match never scored ratings and needs no reversal. Idempotent and
// bulk (filters on the indexed `status` column), so running it hourly across
// multiple instances is fine. 6h with no scoring input is well beyond any real
// match's live gap, so this won't kill an in-progress game.
const STALE_LIVE_HOURS = 6;

/**
 * SC-441 (M3) · how long after its start time a match stops being discoverable.
 *
 * Decision D2. Six hours is deliberately generous: a match that starts late, or
 * runs long before anyone scores, must never vanish from the hub mid-game. It
 * only has to be shorter than the window in which a stale fixture starts
 * polluting "Suggested for you".
 */
export const DISCOVERY_GRACE_HOURS = 6;

/**
 * How long a `scheduled` match that was NEVER started survives before it is
 * marked abandoned. Decision D2: 48h. Nothing is deleted — the match, its
 * events and its page all remain, and the page says "Abandoned, not played".
 */
export const UNPLAYED_ABANDON_HOURS = 48;

/** The `scheduled_at` floor for a discovery-shaped read. */
export function discoveryCutoffIso(now: number = Date.now()): string {
  return new Date(now - DISCOVERY_GRACE_HOURS * 3600_000).toISOString();
}

/**
 * Audit #79 follow-up: a sweep's matches are abandoned a chunk of ids at a time —
 * one update with up to 1,000 ids in its address could be refused as a whole,
 * and then nothing was ever swept. Returns how many were changed.
 */
async function abandonInChunks(ids: string[], opts: { note?: boolean; guard?: { status: 'live' | 'scheduled'; before: string; column: 'updated_at' | 'scheduled_at' } } = {}): Promise<number> {
  let n = 0;
  for (let i = 0; i < ids.length; i += IN_CHUNK) {
    let upd = supabase
      .from('matches')
      .update({ status: 'abandoned', updated_at: new Date().toISOString() })
      .in('id', ids.slice(i, i + IN_CHUNK));
    // P2C-28 review: only a match still as the sweep found it — one resumed or finished meanwhile stays
    if (opts.guard) upd = upd.eq('status', opts.guard.status).lt(opts.guard.column, opts.guard.before);
    const { data } = await upd.select('id, sport_id');
    n += (data ?? []).length;
    // N-R7-S173: a live match the sweep abandons gets the abandon line, as the pad's Abandon writes.
    if (opts.note && data?.length) await writeAbandonNotes((data as Array<{ id: string }>).map((r) => ({ match_id: r.id })), null);
    // P2C-28 (Dipak: A): the play in any match the sweeps end counts in the profiles (cricket; nothing without a ball)
    for (const r of (data ?? []) as Array<{ id: string; sport_id: string | null }>) {
      if (normSportSlug((await getSport(r.sport_id as string))?.slug) !== 'cricket') continue;
      try { await writeCricketInningsStats(r.id); } catch { /* best effort */ }
    }
  }
  return n;
}

/**
 * F191 (launch test plan) · what a match's own rules say about it now: a side has won it (a best-of
 * length, a team tie or series, a chess result, a cricket match that is over), a draw those rules
 * allow, or null — not decided (a timed game nobody ended can't be judged from here).
 */
export function staleMatchOutcome(
  slug: string,
  cs: Record<string, any> | null | undefined,
  match: { rules?: unknown; format?: string | null; overs?: number | null; toss_choice?: string | null },
  lineup: Array<{ team_side: string }>,
): { side: 'A' | 'B' | null } | null {
  const tie = cs?.tie as { decided?: unknown; settled?: unknown } | undefined;
  if (tie && (tie.decided === 'A' || tie.decided === 'B')) return { side: tie.decided };
  if (tie && (tie.settled === 'A' || tie.settled === 'B')) return { side: tie.settled };
  if (tie && (tie.decided === 'draw' || tie.settled === 'draw')) return { side: null };
  if (slug === 'chess') {
    const r = String(cs?.chess?.result ?? '');
    return r === 'White wins' ? { side: 'A' } : r === 'Black wins' ? { side: 'B' } : r === 'Draw' ? { side: null } : null;
  }
  if (slug === 'cricket') {
    const facts = (x: any) => ({ runs: Number(x?.runs ?? 0), wickets: Number(x?.wickets ?? 0), balls: Number(x?.balls ?? 0), declared: x?.declared === true });
    const a = facts(cs?.A); const b = facts(cs?.B);
    const chaser = chasingSide(cs?.toss_winner_side ?? null, match.toss_choice ?? null, cs?.first_batting_side ?? null);
    if (!chaser) return null;
    const first: 'A' | 'B' = chaser === 'A' ? 'B' : 'A';
    const r = rulesOf('cricket', match as never);
    const allOut = allOutBySide(lineup, r.players, r.lastManStands);
    const dlsTarget = cs?.dls_applied ? Number(cs?.dls_target ?? 0) || null : null;
    const stage = cricketStage({ first: first === 'A' ? a : b, chase: first === 'A' ? b : a, overs: r.overs ?? null, firstAllOut: allOut[first], chaseAllOut: allOut[chaser], dlsTarget, chaseBalls: dlsTarget ? chaseBalls(r.overs ?? null, cs) : null }); // D-31
    if (stage !== 'over') return null;
    const d = deriveResultText({ sport: 'cricket', teamAName: 'A', teamBName: 'B', aScore: a.runs, bScore: b.runs, aWickets: a.wickets, bWickets: b.wickets, aAllOut: allOut.A, bAllOut: allOut.B, tossWinnerSide: cs?.toss_winner_side ?? null, tossChoice: match.toss_choice ?? null, firstBattingSide: cs?.first_batting_side ?? null, dlsTarget });
    return { side: d.winnerSide };
  }
  const bo = bestOfState(slug, cs, match);
  if (bo?.decided && bo.leader) return { side: bo.leader };
  return null;
}

/** F191: a stale match's outcome, read fresh (its summary rebuilt from its events). */
async function staleOutcomeOf(id: string): Promise<{ side: 'A' | 'B' | null } | null> {
  const m = await mustRead(supabase.from('matches').select('id, sport_id, rules, format, overs, toss_choice, score_summary').eq('id', id).maybeSingle(), 'the match');
  if (!m) return null;
  const slug = normSportSlug((await getSport((m as { sport_id: string }).sport_id))?.slug);
  const cs = { ...(((m as { score_summary?: object }).score_summary ?? {}) as object), ...((await recomputeSummary(id, { persist: false, strict: true })) ?? {}) } as Record<string, any>;
  const lineup = await mustRead(pagedRead(() => supabase.from('match_participants').select('team_side').eq('match_id', id)), 'the line-up');
  return staleMatchOutcome(slug, cs, m as never, (lineup ?? []) as Array<{ team_side: string }>);
}

/**
 * N-RWG2-2 (launch test plan): the answer to Abandon on a match that is already decided
 * (a side has won it, or its rules' draw), or null when it may be abandoned.
 */
export function decidedAbandonRefusal(outcome: { side: 'A' | 'B' | null } | null): { status: number; body: { error: string; code: string } } | null {
  if (!outcome) return null;
  return {
    status: 409,
    body: {
      error: outcome.side
        ? 'This match already has a winner. Tap End match to save the result, or undo the last point first.'
        : 'This match is already decided as a draw. Tap End match to save it, or undo the last point first.',
      code: 'MATCH_DECIDED',
    },
  };
}

/** F191: end a decided stale match as its creator would (the full completion: ratings, records, bracket). */
async function completeStale(id: string, outcome: { side: 'A' | 'B' | null }): Promise<boolean> {
  const { data: m } = await supabase.from('matches').select('id, created_by, team_a_id, team_b_id').eq('id', id).maybeSingle();
  if (!m) return false;
  const mm = m as { created_by: string | null; team_a_id: string | null; team_b_id: string | null };
  const body = outcome.side
    ? { winner_side: outcome.side, winner_team_id: (outcome.side === 'A' ? mm.team_a_id : mm.team_b_id) ?? undefined, idempotent: true }
    : { is_draw: true, idempotent: true };
  let status = 0;
  const res: any = { status: (c: number) => { status = c; return res; }, json: () => res, setHeader: () => undefined };
  res.statusCode = 200;
  const req: any = { userId: mm.created_by, params: { id }, query: {}, body, headers: {}, get: () => undefined, header: () => undefined, [SYSTEM_COMPLETION]: true };
  await completeMatch(req, res);
  return status === 0 || status === 200;
}

export async function sweepStaleLiveMatches(deps: {
  outcome?: (id: string) => Promise<{ side: 'A' | 'B' | null } | null>;
  complete?: (id: string, outcome: { side: 'A' | 'B' | null }) => Promise<boolean>;
} = {}): Promise<{ abandoned: number; completed: number }> {
  const outcomeOf = deps.outcome ?? staleOutcomeOf;
  const complete = deps.complete ?? completeStale;
  const cutoff = new Date(Date.now() - STALE_LIVE_HOURS * 3600_000).toISOString();
  // Audit A14 (2 Dec 2026): every stale match, a page at a time (no cap). One read stopped at 1,000 rows in no order;
  // tournament fixtures (never abandoned here) could fill it for good, so the casual matches behind them were never swept.
  let stale: Array<{ id: string; tournament_id: string | null }>;
  try {
    // P2C-28 review (cost): a tournament fixture is the organiser's to finish and never abandoned here; it is checked
    // for a result its own rules decide while it is newly idle (up to a day past the cutoff — 24 hourly chances).
    // Untouched since, its balls haven't changed, so the answer can't either; touched again, it is newly idle again.
    const window = new Date(Date.now() - (STALE_LIVE_HOURS + 24) * 3600_000).toISOString();
    stale = await allRows<{ id: string; tournament_id: string | null }>(() => supabase
      .from('matches')
      .select('id, tournament_id')
      .eq('status', 'live')
      .lt('updated_at', cutoff)
      .or(`tournament_id.is.null,updated_at.gt.${window}`));
  } catch { return { abandoned: 0, completed: 0 }; }
  if (stale.length === 0) return { abandoned: 0, completed: 0 };
  // F191: a match its own rules say is decided is ENDED with that result (it was abandoned and
  // the result lost). An undecided casual match is abandoned as before. Audit #52: an undecided
  // tournament fixture is its organiser's to finish (abandoning it left the bracket stuck).
  const abandon: string[] = [];
  let completed = 0;
  for (const row of stale as Array<{ id: string; tournament_id: string | null }>) {
    // Board audit round 2 (class sweep): an outcome that couldn't be read is never "undecided" — the match is left for
    // the next sweep (abandoning it lost a decided result)
    let outcome: Awaited<ReturnType<typeof outcomeOf>>;
    try { outcome = await outcomeOf(row.id); } catch { continue; }
    if (outcome && (await complete(row.id, outcome).catch(() => false))) { completed += 1; continue; }
    if (!row.tournament_id) abandon.push(row.id);
  }
  return { abandoned: abandon.length ? await abandonInChunks(abandon, { note: true, guard: { status: 'live', column: 'updated_at', before: cutoff } }) : 0, completed };
}

/** E64-016: a match sent to "Replay the rest" after `cutoffIso` (it waits for its replay, from the decision). */
export function replayDecidedSince(ss: { decision?: { kind?: string; at?: string } } | null | undefined, cutoffIso: string): boolean {
  const d = ss?.decision;
  return d?.kind === 'replay' && typeof d.at === 'string' && Number.isFinite(Date.parse(d.at)) && Date.parse(d.at) >= Date.parse(cutoffIso);
}

/**
 * SC-441 (M3) · mark long-past matches that were NEVER started as abandoned.
 *
 * The sibling of sweepStaleLiveMatches: that one catches a match somebody began
 * scoring and walked away from; this one catches a match nobody ever turned up
 * for. Before this, nothing anywhere moved a past-dated `scheduled` match — the
 * app listed fixtures months old as UPCOMING and kept them joinable forever.
 *
 * Only `scheduled`/`upcoming` are touched: a match that reached `live` is the
 * other sweeper's business, and `completed`/`cancelled` are already terminal.
 * Safe by construction for the same reason as its sibling — ratings are applied
 * on completion only, so an abandoned match never scored any and needs no
 * reversal. Idempotent and bulk, so firing it repeatedly or from several
 * instances is fine. NOTHING IS DELETED (decision D2).
 */
export async function sweepUnplayedScheduledMatches(): Promise<{ abandoned: number }> {
  const cutoff = new Date(Date.now() - UNPLAYED_ABANDON_HOURS * 3600_000).toISOString();
  // Audit A14: every page (one read stopped at 1,000 rows).
  let stale: Array<{ id: string; score_summary?: unknown }>;
  try {
    stale = await allRows<{ id: string; score_summary?: unknown }>(() => supabase
      .from('matches')
      .select('id, score_summary')
      .eq('status', 'scheduled')
      .lt('scheduled_at', cutoff)
      // Audit #52: never a tournament fixture — a tournament running late still
      // plays it (it waits for its teams, or for the organiser to reschedule).
      .is('tournament_id', null));
  } catch { return { abandoned: 0 }; }
  if (stale.length === 0) return { abandoned: 0 };
  // E64-016: "Replay the rest" keeps the match's own (past) slot now, so a replay counts its 48 h
  // from the decision (Audit #57: it was swept straight back to abandoned).
  const ids = (stale as Array<{ id: string; score_summary?: { decision?: { kind?: string; at?: string } } | null }>)
    .filter((m) => !replayDecidedSince(m.score_summary, cutoff)).map((m) => m.id);
  if (ids.length === 0) return { abandoned: 0 };
  return { abandoned: await abandonInChunks(ids, { guard: { status: 'scheduled', column: 'scheduled_at', before: cutoff } }) }; // P2C-28 review: only if still unplayed
}


/** The commentary lines of a match's events, newest first (GET /commentary and GET /timeline share it). */
async function commentaryLines(match: Record<string, any>, events: Array<{ id: string; event_type: string; period: number | null; clock_seconds: number | null; payload: any; created_at: string }>): Promise<any[]> {
  // The sport by its slug: this compared the sport's UUID with 'cric', which
  // is never true, so a cricket timeline never got its over.ball labels.
  const slug = normSportSlug((await getSport(match.sport_id as string))?.slug);
  const isCricket = slug === 'cricket';
  // E64 final h: a match between registered teams stores no names — the timeline named them "Team A" / "Team B".
  // Read on every timeline poll: registered names are kept by team id (no teams read each time).
  const sideText = await matchSideTextsCached(match as never);
  const teamA = sideText.A;
  const teamB = sideText.B;
  let periods = 1;
  let moves = 0;
  // N-SPP1-CHS-2 / CHS-3: a team chess match on clocks — each board's own moves, and its White.
  const chessSpec = slug === 'chess' ? tieSpecOf('chess', rulesOf('chess', match)) : null;
  const movesByBoard = new Map<string, number>();
  // N-R7-S114 (SPP1-CHS-133): a board result sent without its board (results entered one after
  // another, from an older pad or the API) belongs to the board in play — the first one not yet
  // decided, as the app's tie split reads it — so its timeline line can name the board.
  const decidedBoards = new Set<string>();
  const legalBallsBySide: Record<'A' | 'B', number> = { A: 0, B: 0 };
  const enriched: Array<any> = [];
  for (const ev of events ?? []) {
    const p: any = ev.payload ?? {};
    // Stage 10 · TT3: a result typed from the score sheet says so once, not point by point.
    if (ev.event_type === 'score' && p.typed === true) continue;
    if (silentOnTimeline(ev.event_type as string, p)) continue; // audit #111

    // For cricket, compute the over.ball label from a running legal-ball
    // count. Wides and no-balls don't advance the legal count.
    // Per innings (it ran one count across both), deliveries only, and byes /
    // leg-byes are legal balls — the same rule as the scorecard.
    let overBallLabel: string | null = null;
    if (isCricket && (ev.event_type === 'ball' || ev.event_type === 'extra' || ev.event_type === 'wicket')) {
      const side: 'A' | 'B' = p.team_side === 'B' ? 'B' : 'A';
      const isLegal = isBallOfOver(ev.event_type, p);
      if (isLegal) legalBallsBySide[side] += 1;
      const legalBalls = legalBallsBySide[side];
      const displayBalls = isLegal ? legalBalls : legalBalls + 1;
      const overNum = Math.floor((displayBalls - 1) / 6);
      const ballInOver = ((displayBalls - 1) % 6) + 1;
      overBallLabel = `${overNum}.${ballInOver}`;
    }

    let commentary = ev.event_type as string;
    let isWicket = false;
    let isBoundary = false;
    if (ev.event_type === 'period_change') periods += 1;
    if (ev.event_type === 'move') moves += 1;
    const boardIdx = timelineBoardIndex(chessSpec, ev.event_type as string, p, decidedBoards);
    if (boardIdx >= 0 && ev.event_type === 'move') movesByBoard.set(p.board, (movesByBoard.get(p.board) ?? 0) + 1);
    const boardCtx = boardIdx >= 0 ? { board: chessSpec!.rubbers[boardIdx]!.label, boardWhiteTeam: boardWhite(chessSpec!, boardIdx), move: movesByBoard.get(p.board) ?? 0 } : {};
    // Audit batch 4 (#111 / #112 / #136): every line from one place (utils/commentary) — cricket too, and
    // plain words for anything else; it printed `note {…}` raw.
    const line = timelineLine(ev.event_type as string, p, {
      sport: slug, teamA, teamB, period: periods - 1, move: moves, clockSeconds: (ev as any).clock_seconds ?? null,
      regulation: rulesOf(slug, match).periods ?? null, // BUILD 3.17: the match's own periods
      periodMinutes: rulesOf(slug, match).periodMinutes ?? null, // BUILD 3.22: the timeline minute
      extraMinutes: (rulesOf(slug, match) as { extraTimeMinutes?: number | null }).extraTimeMinutes ?? null, // F186
      threeByThree: slug === 'basketball' && rulesOf(slug, match).pointSet === '12', // Stage 15 follow-up
      ...boardCtx,
    });
    commentary = line.text;
    isWicket = line.isWicket;
    isBoundary = line.isBoundary;

    enriched.push({
      id: ev.id,
      over_ball: overBallLabel,
      event_type: ev.event_type,
      // The app's CommentaryLine reads `text` (and falls back to `payload`).
      // We were only sending `commentary`, so the timeline never saw the
      // computed string and recomputed it from a missing payload — every
      // ball rendered as "Dot ball". Send `text` (the rich string) and the
      // raw `payload` so both the primary path and the fallback are correct.
      // `commentary` is kept for backwards-compatibility with any other reader.
      commentary,
      text: commentary,
      payload: p,
      timestamp: ev.created_at,
      is_wicket: isWicket,
      is_boundary: isBoundary,
    });
  }

  // Stage 10 · TT1b: a team tie's toss (who names A, B, C) opens its timeline.
  // N-R7-96: with no toss recorded the line says who is A, B anyway (the first-named side).
  const toss = tieTossOf((match as { tie_toss?: unknown }).tie_toss);
  const tossSpec = tieSpecOf(slug, (match as { rules?: Partial<MatchRules> | null }).rules ?? null);
  const tossLine = tieTossTimelineLine(tossSpec, toss, { A: teamA, B: teamB });
  if (tossLine) {
    enriched.unshift({ id: `tie-toss-${match.id}`, over_ball: null, event_type: 'note', commentary: tossLine, text: tossLine, payload: { kind: 'tie_toss' }, timestamp: toss?.at ?? null, is_wicket: false, is_boundary: false });
  }

  // Stage 11 follow-up: the trump picks, once the tie has started (before that a
  // side's pick is hidden from the other side, like its order).
  const trumpSpec = tieSpecOf(slug, (match as { rules?: Partial<MatchRules> | null }).rules ?? null);
  const picks = trumpSpec?.trump ? await trumpsFor(match.id as string) : null;
  const trumpLine = trumpSpec && picks && ((picks.A && picks.B) || (match as { status?: string }).status !== 'scheduled')
    ? tieTrumpText(trumpSpec, picks, { A: teamA, B: teamB }) : null;
  if (trumpLine) enriched.splice(tossLine ? 1 : 0, 0, { id: `tie-trumps-${match.id}`, over_ball: null, event_type: 'note', commentary: trumpLine, text: trumpLine, payload: { kind: 'tie_trumps' }, timestamp: null, is_wicket: false, is_boundary: false });
  // 2.14: a trump match's result where it happened — "Trump won: Delhi ×2 · tie now 1–2", and with
  // PBL's rule on, "Trump lost: Pune −1 · tie now −1–1".
  if (trumpSpec?.trump && picks && events?.length) {
    const roll = rollupTieSpec(slug, rulesOf(slug, match as never) as MatchRules, { ...trumpSpec, trumps: picks }, events as never, (p: any) => (p?.team_side === 'B' ? 'B' : 'A'));
    roll.ends.forEach((at, i) => {
      const lines = tieTrumpResultLines({ ...trumpSpec, trumps: picks }, roll.finished.slice(0, i + 1), { A: teamA, B: teamB });
      const ev = events![at];
      if (!lines.length || !ev) return;
      const pos = enriched.findIndex((x) => x.id === ev.id);
      enriched.splice(pos < 0 ? enriched.length : pos + 1, 0, ...lines.map((line, k) => ({ id: `tie-trump-${i}-${k}-${match.id}`, over_ball: null, event_type: 'note', commentary: line, text: line, payload: { kind: 'tie_trump_result' }, timestamp: ev.created_at, is_wicket: false, is_boundary: false })));
    });
  }

  // Newest first.
  enriched.reverse();
  return enriched;
}

// GET /matches/:id/commentary — returns match_events formatted into
// human-readable commentary lines. Cheap — reads only the events table.
export async function getCommentary(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { id } = req.params;
    const { data: match } = await supabase
      .from('matches')
      .select('id, sport_id, team_a_id, team_b_id, team_a_name, team_b_name, format, overs, rules, tie_toss, status')
      .eq('id', id)
      .maybeSingle();
    if (!match) return res.status(404).json({ error: 'Match not found' });

    // Oct 2026: every event (it stopped at 2000 — really 1000 — so a long match lost its later commentary).
    let events: Array<{ id: string; event_type: string; period: number | null; clock_seconds: number | null; payload: any; created_at: string }>;
    try {
      events = await selectAll((f, to) => supabase
        .from('match_events')
        .select('id, event_type, period, clock_seconds, payload, created_at')
        .eq('match_id', id)
        .order('created_at', { ascending: true }).order('id', { ascending: true })
        .range(f, to));
    } catch (error) {
      return res.status(500).json({ error: sanitizeError(error as never) });
    }

    if (match.status === 'completed') { const was = await correctionEventsFor(String(id), userId); if (was) events = was as typeof events; } // audit D3 v2
    const enriched = await commentaryLines(match, events);
    return res.json({
      commentary: enriched,
      match: {
        id: match.id,
        sport_id: match.sport_id,
        team_a_name: match.team_a_name,
        team_b_name: match.team_b_name,
      },
    });
  } catch (e) {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

/** Item 15: what a phone's copy of a timeline hashes to (its events and its lines, exactly as sent). */
export function timelineVersion(events: unknown[], lines: unknown[]): string {
  return crypto.createHash('sha1').update(JSON.stringify(events)).update(JSON.stringify(lines)).digest('hex').slice(0, 16);
}

/**
 * Item 15 (25 Nov 2026) · GET /matches/:id/timeline — a match's events and commentary in one call (it was two,
 * each the whole list, at every score). `?events=<m>&lines=<n>&have=<v>`: a phone that holds the first m events
 * and the oldest n lines, with the version it was given, gets only what came after. Anything that changed what
 * it holds (an edit, an undo, a late offline event, a new team name, a toss) makes the version differ: then everything.
 */
export async function getTimeline(req: Request, res: Response) {
  if (!req.userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { id } = req.params;
    const [{ data: match, error: mErr }, read] = await Promise.all([
      supabase.from('matches').select('id, sport_id, team_a_id, team_b_id, team_a_name, team_b_name, format, overs, rules, tie_toss, status').eq('id', id).maybeSingle(),
      selectAll<any>((f, to) => supabase.from('match_events').select('*').eq('match_id', id)
        .order('created_at', { ascending: true }).order('id', { ascending: true }).range(f, to))
        .then((rows) => ({ rows, error: null as unknown }), (error) => ({ rows: [] as any[], error: error as unknown })),
    ]);
    if (mErr) return res.status(DB_UNAVAILABLE_STATUS).json(DB_UNAVAILABLE);
    if (!match) return res.status(404).json({ error: 'Match not found' });
    if (read.error) return res.status(500).json({ error: sanitizeError(read.error as never) });
    // Audit D3 v2: while an organiser corrects it, everyone else reads the balls as they stood
    const events = (match.status === 'completed' ? await correctionEventsFor(String(id), req.userId) : null) ?? read.rows;
    const lines = await commentaryLines(match, events);
    const v = timelineVersion(events, lines);
    const int = (x: unknown) => (typeof x === 'string' && /^\d{1,7}$/.test(x) ? parseInt(x, 10) : null);
    const m = int(req.query.events); const n = int(req.query.lines);
    const held = m !== null && n !== null && typeof req.query.have === 'string' && m <= events.length && n <= lines.length
      && timelineVersion(events.slice(0, m), lines.slice(lines.length - n)) === req.query.have;
    return res.json(held
      ? { partial: true, v, events: events.slice(m!), commentary: lines.slice(0, lines.length - n!) }
      : { partial: false, v, events, commentary: lines });
  } catch (e) {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// GET /matches/:id
export async function getMatch(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { id } = req.params;
    const timer = stepTimer();
    const { data: match, error } = await supabase.from('matches').select('*').eq('id', id).maybeSingle();
    // Audit D3 v2: a finished match being corrected is shown reopened (live, no result yet) to its organisers only
    if (match && match.status === 'completed' && (await correctionEditor(match as never, req.userId))) Object.assign(match, { status: 'live', winner_team_id: null, result_type: null, mvp_user_id: null, score_summary: (await recomputeSummary(String(id), { persist: false }).catch(() => null)) ?? match.score_summary });
    // N-R7-S7: a failed read is not a missing match.
    if (error) return res.status(DB_UNAVAILABLE_STATUS).json(DB_UNAVAILABLE);
    if (!match) return res.status(404).json({ error: 'Match not found' });
    // Stage 11 follow-up: a trump tie's picks, once both sides have picked or the
    // tie has started (before that a side's pick is hidden from the other side; the
    // line-up screen shows its own).
    if (hasTrump((match as { rules?: unknown }).rules)) {
      const t = await trumpsFor(id as string);
      // Both picked = both orders given (a pick comes with its order), or the tie has started.
      (match as { tie_trumps?: unknown }).tie_trumps = t && ((t.A && t.B) || (match as { status?: string }).status !== 'scheduled') ? t : null;
    }
    timer.mark('load');
    // Everything below depends only on the match row, and each read was awaited
    // in turn: ~11 round-trips at ~300 ms from Render, ~3.3 s for every Match
    // Detail and result screen. They go together now; each hint stays
    // best-effort exactly as before.
    const [
      { data: participants },
      { count, editsCount, removalsCount },
      // Average match-quality rating from match_ratings on read — a handful per match.
      { data: ratings },
      // SC-428: what a VIEWER needs to judge whether a frozen scoreboard is a quiet
      // match or a scorer who has lost signal. Best-effort — never blocks the match.
      liveStatus,
      // SC-430: who is scoring, so the pad can say "X is scoring on another phone"
      // rather than handing a second device a usable scoring surface.
      scoringLease,
      [{ count: followerCount }, { data: myFollow }],
      canOfficiate,
      tournamentRow,
      myJoinRequest,
      umpire,
      canManage,
    ] = await Promise.all([
      pagedRead(() => supabase
        .from('match_participants')
        .select('id, team_side, role, jersey_number, batting_order, user:user_id (id, name, username, profile_picture_url)')
        .eq('match_id', id)),
      // N-RWD3-2: and how many times an event was CORRECTED — an edit changes no count, so a
      // viewer polling on the count kept the old line on its timeline.
      Promise.all([
        supabase.from('match_events').select('id', { count: 'exact', head: true }).eq('match_id', id),
        Promise.resolve(supabase.from('match_event_audit').select('id', { count: 'exact', head: true }).eq('match_id', id).eq('action', 'edit'))
          .then((r) => r, () => ({ count: 0 })),
        // N-R7-287 (Step 2 B11, SIDE-C6b-3): and how many were REMOVED (undo / an editor's delete):
        // an Undo then a new score keeps the count, so the viewer kept the old timeline and score.
        Promise.resolve(supabase.from('match_event_audit').select('id', { count: 'exact', head: true }).eq('match_id', id).in('action', ['undo', 'delete']))
          .then((r) => r, () => ({ count: 0 })),
      ]).then(([ev, edits, removed]) => ({ count: ev.count, editsCount: (edits as { count?: number | null }).count ?? 0, removalsCount: (removed as { count?: number | null }).count ?? 0 })),
      pagedRead(() => supabase.from('match_ratings').select('match_quality, rater_id').eq('match_id', id)),
      getMatchLiveStatus(match as { id: string; status?: string | null; created_by?: string | null; umpire_id?: string | null; scorer_id?: string | null; voided_at?: string | null })
        .catch(() => null), // the match payload matters more than the freshness hint
      getLease(id).then((l) => leaseWithHolder(l)).then((v) => ({ ok: true as const, v }), () => ({ ok: false as const })),
      Promise.all([
        supabase.from('match_followers').select('id', { count: 'exact', head: true }).eq('match_id', id),
        supabase.from('match_followers').select('id').eq('match_id', id).eq('user_id', userId).maybeSingle(),
      ]),
      canOfficiateMatch(match, userId),
      match.tournament_id
        ? supabase.from('tournaments').select('format, name, settings').eq('id', match.tournament_id).maybeSingle() // P2C-27: settings for its tied-match rule
          .then(({ data: tf }) => (tf as { format?: string | null; name?: string | null } | null) ?? null)
        : Promise.resolve(undefined),
      Promise.resolve(
        supabase.from('match_join_requests').select('status').eq('match_id', id).eq('user_id', userId).maybeSingle(),
      ).then(({ data: jr }) => (jr as { status?: string } | null)?.status ?? null, () => null),
      // Phase 3 B05-F7: the match page names its umpire.
      match.umpire_id
        ? Promise.resolve(
          supabase.from('users').select('id, name, username').eq('id', match.umpire_id).is('deleted_at', null).maybeSingle(),
        ).then(({ data: u }) => u ?? null, () => null)
        : Promise.resolve(null),
      // Cricket gaps 1 and 3 (5 Oct 2026): may this viewer change the fixture
      // (its rules, its umpire and scorer)? updateMatch's own check.
      match.tournament_id
        ? isTournamentOrganiser(match.tournament_id, userId).catch(() => false)
        : Promise.resolve(!!userId && (match.created_by === userId || match.umpire_id === userId)),
    ]);
    // N-R7-50: the tournament's name too (the result poster's subtitle), beside its format.
    const tournamentFormat = tournamentRow === undefined ? undefined : tournamentRow?.format ?? null;
    timer.mark('reads');

    const matchWithRating: any = { ...match };
    // N-R7-509 (SIDE-C7x-2): the sport's slug beside its id (cached per process), so a phone whose
    // GET /sports failed still knows the sport — a live football match was drawn as cricket.
    matchWithRating.sport_slug = null; // set below, with the checks (the key keeps its place)
    if (liveStatus) matchWithRating.live_status = liveStatus;
    if (scoringLease.ok) matchWithRating.scoring_lease = scoringLease.v;
    if (ratings && ratings.length > 0) {
      const sum = ratings.reduce((acc, r: any) => acc + (r.match_quality ?? 0), 0);
      matchWithRating.avg_rating = Math.round((sum / ratings.length) * 10) / 10;
      matchWithRating.rating_count = ratings.length;
    }
    // F077 (launch test plan): whether THIS viewer has rated. The app hid the stars
    // for everyone once any one player had rated (it only had the average to go on).
    const mine = userId ? (ratings ?? []).find((r: any) => r.rater_id === userId) : undefined;
    matchWithRating.my_rating = (mine as { match_quality?: number } | undefined)?.match_quality ?? null;

    // Follow state (SC-A1) — is the caller following this match, and how many
    // followers does it have.
    matchWithRating.follower_count = followerCount ?? 0;
    matchWithRating.is_following = !!myFollow;
    // Phase 3 B05-F11: the viewer's own join request, so a reopened match still
    // shows "Requested" (or that it was declined) instead of the join button.
    matchWithRating.my_join_request = myJoinRequest === 'pending' || myJoinRequest === 'rejected' ? myJoinRequest : null;
    matchWithRating.umpire = umpire;
    // Item 14 (25 Nov 2026): everything below needs only the match row and the reads above. It was asked
    // one after the other (up to 9 more trips); now together. Each check is the same call as before.
    const openForPlay = !!userId && (match.status === 'scheduled' || match.status === 'live');
    const officiates = openForPlay ? canOfficiateMatch(match as never, userId, { scorers: false }) : Promise.resolve(false);
    const offerBy = liveUmpireOfferBy(match as { umpire_offer_by?: string | null; umpire_offer_at?: string | null }); // SEC-W-10
    const personCard = (uid: string) => Promise.resolve(supabase.from('users').select('id, name, username').eq('id', uid).is('deleted_at', null).maybeSingle())
      .then(({ data: u }) => u ?? null, () => null);
    const participantIds = (participants ?? []).map((p) => {
      const u = (p as { user?: { id?: string } | Array<{ id?: string }> | null }).user;
      return (Array.isArray(u) ? u[0]?.id : u?.id) ?? '';
    }).filter(Boolean);
    const [sportSlug, scorer, canDefaultHere, canWalkoverHere, hubHolder, canVoid, canRate, selfMode, umpireOffer, viewerCan] = await Promise.all([
      sportSlugOf(match.sport_id).catch(() => null),
      match.scorer_id ? personCard(match.scorer_id as string) : null,
      openForPlay ? canDefault(match as never, userId, officiates) : false,
      officiates, // Q41: canGiveWalkover's rule (the organiser's or the umpire's only)
      openForPlay && match.tournament_id ? hubHolderElsewhere(match.tournament_id as string, userId, deviceIdOf(req), match as { id: string }) : null, // E64-020
      userId ? canVoidMatch(match, userId).catch(() => false) : false,
      !!userId && match.status === 'completed' && !match.voided_at ? tookPartInMatch(match, userId).catch(() => false) : false,
      !userId || match.umpire_id ? ('none' as const) : selfOfficiateMode(match as SelfOfficiateMatch, userId).catch(() => 'none' as const),
      offerBy && userId && match.created_by === userId ? personCard(offerBy) : null,
      viewerCanPlay(match, userId, participantIds),
      // Chess: attach both players' real ELO for this sport (ranked 1v1). Null for
      // guests/casual — never faked.
      attachChessElo([matchWithRating]),
      attachTeamNames([matchWithRating]), // SC-366: real team names on detail too
    ]);

    matchWithRating.sport_slug = sportSlug;
    // Cricket gap 3: …and its scorer, when one is named (one more read only then).
    matchWithRating.scorer = scorer;

    // SC-287: authoritative "can this caller score/officiate this match" flag,
    // computed with the SAME canOfficiateMatch the scoring/toss/complete APIs
    // enforce — so the FE Score gate can't drift from the API. For a CASUAL
    // match this equals creator||umpire (unchanged); for a TOURNAMENT fixture it
    // is umpire||organiser (via isTournamentOrganiser), which the FE couldn't
    // compute from created_by alone — that gap under-showed Score to co-organisers
    // and over-showed it (→403) to a fixture creator later removed as organiser.
    matchWithRating.can_officiate = canOfficiate;
    matchWithRating.can_manage = canManage;
    // N-R7-S33: who may give a walkover / default here (completeMatch's rule), so the app offers it to them only.
    // (a tournament's referee may give one without officiating the fixture; asked only while it can still be given)
    matchWithRating.can_default = canDefaultHere;
    // Q41: a walkover is the organiser's or the umpire's only (the app's Walkover button reads this).
    matchWithRating.can_walkover = canWalkoverHere;
    // Q32 (Dipak, 21 Nov 2026: A): the venue hub runs on another phone — this phone views only (the app
    // hides its scoring and result buttons and says where to record). Null when this phone may record.
    if (openForPlay && match.tournament_id) {
      const holder = hubHolder;
      matchWithRating.hub_elsewhere = holder ? { by: holder.user_id === userId ? 'your other phone' : holder.name ? `${holder.name}’s phone` : 'another phone' } : null;
    }
    // Audit #35/#36: Cancel and Void by the same rules cancelMatch and
    // voidMatch enforce, so the app offers them to exactly who may use them —
    // Cancel: the organiser (a tournament fixture) or the creator, before it's
    // finished, never a knockout match (#76); Void: an organiser, the umpire or
    // the creator, or an admin — not a named scorer.
    // re-audit R3-7: a league's IPL play-offs (bracket 'ko') are knockout matches too, as after a Swiss
    const koMatch = (tournamentFormat === 'knockout' || tournamentFormat === 'groups_knockout' || ((tournamentFormat === 'swiss' || tournamentFormat === 'league' || tournamentFormat === 'round_robin') && (match as { bracket?: string | null }).bracket === 'ko'))
      && !match.group_label && Number(match.round ?? 0) > 0;
    matchWithRating.can_cancel = !!userId && !isTerminalMatchStatus(match.status)
      && (match.tournament_id ? canManage === true && !koMatch : match.created_by === userId);
    matchWithRating.can_void = canVoid;
    // E-097 / E-096 (Round 6): decideMatch and setMatchOfficials allow the
    // organiser of a tournament fixture, and a casual match's CREATOR — not its
    // umpire, whom can_manage includes (the umpire was shown a Decide that
    // always failed, and the creator no Umpire & scorer sheet at all).
    {
      const organiserOrCreator = !!userId && (match.tournament_id ? canManage === true : match.created_by === userId);
      matchWithRating.can_decide = organiserOrCreator;
      matchWithRating.can_name_officials = organiserOrCreator;
    }
    // E-100 (Round 6): may the viewer rate it? rateMatchHandler's own rule, so
    // the app offers the card to exactly the people the server accepts.
    matchWithRating.can_rate = canRate;
    // Audit #5: may the viewer take the official's seat themselves ('assign'),
    // only offer to ('offer', casual matches: the creator accepts), or not at
    // all ('none', a tournament fixture they don't officiate)? And a pending
    // offer: who made it (the creator answers it) / that it's the viewer's own.
    matchWithRating.self_officiate_mode = selfMode;
    matchWithRating.my_umpire_offer = !!userId && offerBy === userId;
    matchWithRating.umpire_offer = umpireOffer;

    // U-13: could this viewer actually be in the line-up? Only then is "Are you
    // playing?" a question worth asking them. It was shown to everyone — the
    // umpire and pure spectators included. True for someone already in the
    // line-up, or on either team's roster; never for the match's umpire.
    matchWithRating.viewer_can_play = viewerCan;

    // SC-259: expose the parent tournament's FORMAT so the client can tell a real
    // knockout bracket match (needs a decisive winner / walkover advancing-team)
    // from a round_robin/league match (round=1 but NOT a bracket — may draw /
    // plainly abandon). Mirrors the server's isKnockoutBracketMatch discriminator;
    // `round` alone can't distinguish them. Null for casual (no tournament).
    if (match.tournament_id) { matchWithRating.tournament_format = tournamentFormat; matchWithRating.tournament_name = tournamentRow?.name ?? null; }
    // P2C-27: does a level league / group match here go to a super over (the tournament's rule)? The pad asks.
    if (match.tournament_id) {
      const tm = (tournamentRow as { settings?: { tiedMatch?: unknown } | null } | null | undefined)?.settings?.tiedMatch;
      matchWithRating.tournament_tied_match = tm === 'super_over' && TIED_MATCH_FORMATS.has(String(tournamentFormat ?? '')) ? 'super_over' : null;
    }
    // BUILD 2.1: always the rules as data — read back from format / overs for a
    // match stored before rules were (it plays exactly as it did).
    if (!matchWithRating.rules) {
      const slug = normSportSlug((await getSport(String(match.sport_id)))?.slug);
      matchWithRating.rules = rulesOf(slug, match);
    }
    timer.mark('attach');
    res.setHeader('Server-Timing', timer.header());

    return res.json({ match: matchWithRating, participants: participants || [], events_count: count || 0, edits_count: editsCount, removals_count: removalsCount });
  } catch (e) {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

const MATCH_STATUSES = ['scheduled', 'live', 'completed', 'cancelled', 'abandoned'];
/** Decision 18: a result is set by /complete only, never by PATCH /matches/:id. */
export const RESULT_KEYS_NOT_EDITABLE = ['winner_team_id', 'score_summary'] as const;
const isDateOrNull = (v: unknown) => v === null || (typeof v === 'string' && !Number.isNaN(Date.parse(v)));

/**
 * Phase 3 B05-F2 · PATCH /matches/:id checks what it stores, with create's
 * rules. Normalises team names in `update` in place. Returns the refusal, or
 * null. Exported for tests.
 */
export async function updateFieldRefusal(
  match: {
    team_a_id?: string | null; team_b_id?: string | null; team_a_name?: string | null; team_b_name?: string | null;
    sport_id: string; is_open?: boolean | null; format?: string | null; overs?: number | null; rules?: unknown;
  },
  update: Record<string, any>,
  _userId: string,
): Promise<{ status: number; error: string; code: string } | null> {
  const bad = (error: string, code: string) => ({ status: 400, error, code });
  if ('status' in update && !MATCH_STATUSES.includes(update.status)) return bad('That isn’t a match status.', 'BAD_STATUS');
  if ('venue' in update && !update.venue) return bad('Add a ground / venue.', 'VENUE_REQUIRED');
  if ('scheduled_at' in update) {
    if (update.scheduled_at == null || update.scheduled_at === '') return bad('Pick a valid date and time.', 'BAD_SCHEDULED_AT');
    const when = scheduleRefusal(update.scheduled_at);
    if (when) return when;
  }
  for (const k of ['squad_locked_at', 'scorecard_locked_at']) {
    if (k in update && !isDateOrNull(update[k])) return bad(`${k} must be a date.`, 'BAD_DATE');
  }
  if ('score_summary' in update && update.score_summary !== null
    && (typeof update.score_summary !== 'object' || Array.isArray(update.score_summary))) {
    return bad('score_summary must be an object.', 'BAD_SCORE_SUMMARY');
  }
  if ('city_id' in update && update.city_id !== null && update.city_id !== '') {
    if (!isUuid(update.city_id)) return bad('That city could not be found.', 'BAD_CITY');
    const { data: city } = await supabase.from('cities').select('id').eq('id', update.city_id).maybeSingle();
    if (!city) return bad('That city could not be found.', 'BAD_CITY');
  }
  if (update.city_id === '') update.city_id = null;
  const effA = 'team_a_id' in update ? update.team_a_id || null : match.team_a_id ?? null;
  const effB = 'team_b_id' in update ? update.team_b_id || null : match.team_b_id ?? null;
  {
    const changed = [['team_a_id', effA], ['team_b_id', effB]].filter(([k, v]) => k in update && v).map(([, v]) => v);
    const r = await teamIdsRefusal(changed, match.sport_id);
    if (r) return r;
  }
  if ('winner_team_id' in update && update.winner_team_id != null && update.winner_team_id !== effA && update.winner_team_id !== effB) {
    return bad('The winner must be one of the two teams.', 'BAD_WINNER');
  }
  if ('team_a_name' in update || 'team_b_name' in update) {
    const sides = teamSidesFor({
      isOpen: !!match.is_open,
      teamAId: effA,
      teamBId: effB,
      teamAName: 'team_a_name' in update ? update.team_a_name : match.team_a_name,
      teamBName: 'team_b_name' in update ? update.team_b_name : match.team_b_name,
    });
    if ('status' in sides) return sides;
    if ('team_a_name' in update) update.team_a_name = sides.a;
    if ('team_b_name' in update) update.team_b_name = sides.b;
  }
  // BUILD 2.1: rules sent as data are turned into the format / overs they
  // mean, and checked by the same rules below (the validator, 2.2, widens this).
  let sentRules: MatchRules | null = null;
  if ('rules' in update) {
    const slug = normSportSlug((await getSport(String(match.sport_id)))?.slug);
    const legacy = rulesAsLegacy(slug, update.rules);
    if ('refusal' in legacy) return { status: 400, error: legacy.refusal.error, code: legacy.refusal.code };
    sentRules = normalizeRules(slug, update.rules);
    delete update.rules;
    update.format = legacy.format;
    if (slug === 'cricket') update.overs = legacy.overs;
  }
  if ('format' in update || 'overs' in update) {
    const slug = normSportSlug((await getSport(String(match.sport_id)))?.slug);
    const format = 'format' in update ? update.format : match.format;
    let overs = 'overs' in update ? update.overs : match.overs;
    // BUILD 1.9: a `T<n>` that leaves the match without overs takes n.
    if (slug === 'cricket' && overs == null && oversFromFormat(format) != null) {
      overs = oversFromFormat(format);
      update.overs = overs;
    }
    if (slug !== 'cricket') {
      if ('overs' in update && update.overs != null) return bad('Only cricket has overs.', 'BAD_OVERS');
    } else if (overs != null && !isOfferedOvers(cricketFormatOf(format), Number(overs))) {
      return bad('Overs must be a whole number, 1 or more.', 'BAD_OVERS'); // Stage 13 · CR3: no top
    }
    if ('format' in update && !isAcceptableMatchLength(slug, update.format)) {
      return bad('That match length isn’t offered for this sport.', 'BAD_MATCH_LENGTH');
    }
    const fr = formatRefusal(slug, format, slug === 'cricket' ? overs : null);
    if (fr) return fr;
    // BUILD 2.1: the rules stay in step with what was just changed — and
    // (2.2) pass the one validator.
    // BUILD 3.2: sent rules as sent; otherwise the match's own rules with the
    // new format / overs over them (its other fields — players — survive).
    update.rules = sentRules ?? withLegacy(slug, rulesOf(slug, match), format as string | null, overs as number | null);
    const rulesBad = rulesRefusal(slug, update.rules);
    if (rulesBad) return { status: 400, error: rulesBad.error, code: rulesBad.code };
  }
  return null;
}

// PATCH /matches/:id — creator or umpire only
/** BUILD 1.1: the keys that set how a match is decided; locked once it starts. */
export const RULE_KEYS = ['format', 'overs', 'rules'] as const;

export async function updateMatch(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  // E-092 (Round 6): an edit that cancels is a cancel — the same people
  // (never a casual match's umpire), the knockout guard, the competition moving
  // on and the "Match cancelled" message. It used to skip all four.
  if (req.body && typeof req.body === 'object' && req.body.status === 'cancelled') {
    const others = Object.keys(req.body).filter((k) => k !== 'status');
    if (others.length > 0) {
      return res.status(400).json({ error: 'Cancel the match on its own, then make other changes.', code: 'CANCEL_ALONE' });
    }
    return cancelMatch(req, res);
  }
  try {
    const { id } = req.params;
    const { data: match } = await supabase
      .from('matches')
      .select('created_by, umpire_id, scorer_id, status, team_a_id, team_b_id, tournament_id, is_ranked, team_a_name, team_b_name, sport_id, is_open, format, overs, rules')
      .eq('id', id)
      .maybeSingle();
    if (!match) return res.status(404).json({ error: 'Match not found' });
    // Organiser-only for TOURNAMENT matches: structural edits (teams / schedule /
    // ground / status) to a tournament fixture belong to the organiser
    // (match.created_by), NOT the assigned umpire — the umpire scores (officiating
    // is unchanged), they don't reschedule/reteam. Casual matches keep
    // creator-OR-umpire.
    const isTournamentMatch = !!match.tournament_id;
    // Structural edit: a tournament fixture → any organiser (creator/co-org), NOT
    // the umpire (they score, not reschedule). Casual match → creator OR umpire.
    const authed = isTournamentMatch
      ? await isTournamentOrganiser(match.tournament_id, userId)
      : (match.created_by === userId || match.umpire_id === userId);
    if (!authed) {
      return res.status(403).json({
        error: isTournamentMatch
          ? 'Only the tournament organiser can change a tournament fixture.'
          : 'Only the creator or umpire can update',
      });
    }
    // Decision 18 (Dipak, 29 Sep 2026 · B05-D1): this route no longer sets a
    // result. Through it a creator could mark a match completed with any winner
    // and score — no toss, no line-up, no events. /complete is the one way to
    // finish a match; the only status an edit may set is 'cancelled'.
    {
      const body = req.body || {};
      const refused = RESULT_KEYS_NOT_EDITABLE.find((k) => k in body)
        ?? ('status' in body && body.status !== 'cancelled' ? 'status' : null);
      if (refused) {
        return res.status(400).json({
          error: refused === 'status'
            ? 'A match’s status can’t be set here, except to cancel it. Finish a match with POST /matches/:id/complete.'
            : `${refused} can’t be set here. Finish a match with POST /matches/:id/complete.`,
          code: 'RESULT_NOT_EDITABLE',
          field: refused,
        });
      }
    }
    const allowedKeys = [
      'status',
      'squad_locked_at',
      'scorecard_locked_at',
      'scheduled_at',
      'venue',
      'city_id',
      'format',
      'overs',
      'rules', // BUILD 2.1
      'team_a_id',
      'team_b_id',
      'team_a_name',
      'team_b_name',
    ];
    const update: Record<string, any> = {};
    for (const key of allowedKeys) {
      if (req.body && key in req.body) update[key] = req.body[key];
    }
    // SC-367: the EDIT path has to normalise the venue the same way create does,
    // or every rule create enforces is one PATCH away from being bypassed.
    if ('venue' in update) {
      const v = normaliseVenue(update.venue);
      if (v === VENUE_TOO_LONG) {
        return res.status(400).json({
          error: `Venue must be ${LIMITS.venueMax} characters or fewer.`,
          code: 'VENUE_TOO_LONG',
        });
      }
      update.venue = v;
    }
    // BUILD 1.1 (checked before the field rules, so a locked match says so
    // whatever the value): a match's rules are fixed once it has started. format / overs
    // decide who has won (best-of, overs, time control), so changing them on a
    // live or finished match re-decided it on the next recompute.
    // BUILD 2.6: …or once its first scoring event exists, whatever the status —
    // a scheduled match can hold events (a serve swap, a QR handoff, an outbox
    // replay) that were scored under the rules it has now.
    if (RULE_KEYS.some((k) => k in update)) {
      let started = match.status !== 'scheduled';
      if (!started) {
        const count = await mustCount(supabase
          .from('match_events').select('id', { count: 'exact', head: true }).eq('match_id', id), 'the scored events');
        started = (count ?? 0) > 0;
      }
      if (started) {
        return res.status(409).json({
          error: 'This match has started, so its rules can’t change.',
          code: 'RULES_LOCKED',
        });
      }
    }
    // Phase 5 security SEC-W-3i (re-audit round 7 B1): a tie's "pairs N+ combined" numbers are fixed once an order is
    // given (a side's order saved, or any ask to confirm a pairing) — like an event's age limits (R1). A failed read
    // counts as locked.
    if ('rules' in update && (await tieRulesLocked(String(id), (await getSport(match.sport_id as string))?.slug ?? null, match.rules, update.rules))) {
      return res.status(409).json({
        error: 'An order was given, so the combined-age numbers are fixed.',
        code: 'TIE_RULES_LOCKED',
      });
    }
    // Phase 3 B05-F2: every key is checked with create's rules — junk status,
    // time, city, team or overs failed with a 500, and a past time, an empty or
    // 300-char name and a 1000-char format were stored. (Whether this route may
    // set a result at all is decision B05-D1; the result keys stay, checked.)
    {
      const refusal = await updateFieldRefusal(match as never, update, userId);
      if (refusal) return res.status(refusal.status).json({ error: refusal.error, code: refusal.code });
    }
    // SC-85: a finished match's result is frozen. Editing status/winner/score/
    // team identity on a terminal match would let it be resurrected (status->live)
    // and re-completed, DOUBLE-applying ELO + matches_played (unbounded inflation),
    // or rewrite a recorded winner without touching the already-applied ratings.
    // Benign display/metadata fields (venue, names, scheduled_at, ...) stay editable.
    // Q32 (Dipak, 21 Nov 2026: A): a result written here (status, winner, score) is refused while the
    // tournament's venue hub runs on another phone, like every other result path.
    if (['status', 'winner_team_id', 'score_summary'].some((k) => k in update)) {
      const hub = await hubRefusal((match as { tournament_id?: string | null }).tournament_id ?? null, userId, deviceIdOf(req), { id, ...(match as { status?: string | null; umpire_id?: string | null; scorer_id?: string | null }) }); // E64-020
      if (hub) return res.status(409).json(hub);
    }
    const FROZEN_ON_TERMINAL = ['status', 'winner_team_id', 'score_summary', 'team_a_id', 'team_b_id'];
    if (isTerminalMatchStatus(match.status) && FROZEN_ON_TERMINAL.some((k) => k in update)) {
      return res.status(409).json({ error: 'This match is already finished — its result and status are locked.' });
    }
    // F-02: starting a ranked singles match by editing its status is still
    // starting it — the opponent has to have accepted.
    if ('status' in update && update.status !== 'scheduled' && update.status !== 'cancelled') {
      const refusal = await opponentNotAcceptedRefusal({ id, ...(match as object) } as never);
      if (refusal) return res.status(409).json(refusal);
    }
    // SC-245: don't let an edit PATCH a valid A-vs-B match into self-vs-self.
    // Compare the EFFECTIVE pair after applying the patch (a side left out of the
    // body keeps its current value), so setting only team_b_id = team_a_id is
    // caught too. Only fires when both effective sides are the same team id.
    {
      const effA = 'team_a_id' in update ? update.team_a_id : match.team_a_id;
      const effB = 'team_b_id' in update ? update.team_b_id : match.team_b_id;
      if (effA && effB && effA === effB) {
        return res.status(400).json({ error: 'A team can’t play itself — pick two different teams.', code: 'SAME_TEAM' });
      }
    }
    // Phase 5 security S-13: audit #6 on the edit too. A casual match between registered teams is set up by someone
    // on one of them; changing a team id afterwards let a creator (or the umpire) make two teams they aren't in play,
    // and finish it with any result on both teams' records.
    if (!isTournamentMatch && ('team_a_id' in update || 'team_b_id' in update)) {
      const effective = [
        'team_a_id' in update ? update.team_a_id || null : match.team_a_id ?? null,
        'team_b_id' in update ? update.team_b_id || null : match.team_b_id ?? null,
      ].filter((t): t is string => typeof t === 'string' && !!t);
      if (effective.length && !(await isOnAnyTeam(userId, effective))) {
        return res.status(403).json({ error: 'You can only set up a match for a team you’re in.', code: 'NOT_ON_TEAM' });
      }
    }
    update.updated_at = new Date().toISOString();
    const { data, error } = await supabase.from('matches').update(update).eq('id', id).select('*').single();
    if (error) return res.status(500).json({ error: sanitizeError(error) });
    // If a winner/completion was set on a tournament bracket match here, advance
    // the bracket too (SC-23) so this path can't leave a stuck fixture.
    if (data?.tournament_id && ('winner_team_id' in update || update.status === 'completed')) {
      try {
        await advanceTournamentWinner(id);
      } catch (advErr) {
        console.error('bracket advancement failed:', advErr instanceof Error ? advErr.message : advErr);
      }
    }
    return res.json({ match: data });
  } catch (e) {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// POST /matches/:id/participants — bulk add
/** F-29 · the first player a line-up batch puts on both sides, or null. */
export function lineupSideConflict(participants: Array<{ user_id?: unknown; team_side?: unknown } | null | undefined>): string | null {
  const side = new Map<string, unknown>();
  for (const p of participants) {
    if (!p || typeof p.user_id !== 'string') continue;
    const seen = side.get(p.user_id);
    if (seen !== undefined && seen !== p.team_side) return p.user_id;
    side.set(p.user_id, p.team_side);
  }
  return null;
}

export const PARTICIPANT_ROLE_MAX = 30;
/** Phase 3 B05-F14 · one line-up row's shape. Exported for tests. */
/** Re-audit round 8 N1 (SEC-W-3n): the role prefix of a team tie's order rows (tieLineup.controller's `tie:`). */
const TIE_ROLE = 'tie:';
const TIE_ORDER_ONLY = { error: 'A team tie’s order is set on its tie screen — it can’t be written here.', code: 'TIE_ORDER_ONLY' };
export function participantRowRefusal(rows: unknown[]): { error: string; code: string } | null {
  for (const raw of rows) {
    const p = (raw ?? {}) as { user_id?: unknown; jersey_number?: unknown; role?: unknown; batting_order?: unknown };
    if (!isUuid(p.user_id)) return { error: 'That player could not be found.', code: 'BAD_PLAYER' };
    const j = p.jersey_number;
    if (j != null && (typeof j !== 'number' || !Number.isInteger(j) || j < 0 || j > Number.MAX_SAFE_INTEGER)) { // Stage 13 · CR3: no top
      return { error: 'A jersey number is a whole number, 0 or more.', code: 'BAD_JERSEY' };
    }
    const b = p.batting_order;
    if (b != null && (typeof b !== 'number' || !Number.isInteger(b) || b < 1 || b > Number.MAX_SAFE_INTEGER)) { // Stage 13 · CR3: no top
      return { error: 'A batting order is a whole number, 1 or more.', code: 'BAD_BATTING_ORDER' };
    }
    if (p.role != null && (typeof p.role !== 'string' || p.role.trim().length > PARTICIPANT_ROLE_MAX)) {
      return { error: `A role is ${PARTICIPANT_ROLE_MAX} characters or fewer.`, code: 'BAD_ROLE' };
    }
  }
  return null;
}

export async function addParticipants(req: Request, res: Response) {
  // Q38: the match's chat follows its people (line-up, officials), once the change has gone through.
  if (req.params?.id) syncAfterSuccess(res, () => syncMatchChatMembers(String(req.params.id)));
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { id } = req.params;
    const { participants } = req.body || {};
    if (!Array.isArray(participants) || participants.length === 0) {
      return res.status(400).json({ error: 'participants array is required' });
    }
    // F072 (launch test plan): `replace` — this is the whole line-up (the screen shows the saved
    // one ticked); players left out are taken out. Without it, as before: added only.
    const replace = req.body?.replace === true;
    const inPayload = new Set((participants as Array<{ user_id?: unknown }>).map((p) => String(p?.user_id ?? '')));
    // A team tie's rows belong to its tie line-up (tieLineup.controller), never to this save.
    const staysOnReplace = (r: { user_id: string; role?: string | null }) => inPayload.has(r.user_id) || (typeof r.role === 'string' && r.role.startsWith('tie:'));
    // Oct 2026 (Dipak): no cap on a line-up's size (the sport's own rules still apply).
    const { data: match } = await supabase
      .from('matches')
      .select('created_by, umpire_id, scorer_id, status, tournament_id, is_ranked, team_a_id, team_b_id, sport_id, team_a_name, team_b_name, format, overs, rules')
      .eq('id', id)
      .maybeSingle();
    if (!match) return res.status(404).json({ error: 'Match not found' });
    if (!(await canOfficiateMatch(match, userId))) {
      return res.status(403).json({ error: match.tournament_id ? 'Only a tournament organiser or the umpire can add participants' : 'Only the creator or umpire can add participants' });
    }
    // SC-98/SC-110: a finished match's lineup is frozen — no adding participants
    // to a completed/abandoned/cancelled match. Audit D3 v2 (review S5): unless its organiser is correcting it.
    if (isTerminalMatchStatus(match.status) && !(await correctionEditor({ id: String(req.params.id), ...(match as { tournament_id?: string | null; status?: string | null }) } as never, userId))) {
      return res.status(409).json({ error: 'This match is already finished.' });
    }
    // F-02: a ranked singles match has exactly one player a side. Adding a third
    // made it no longer "singles-shaped", which silently switched the acceptance
    // gate off (confirmed live). Its line-up is seeded at creation and final.
    if (match.is_ranked && !match.team_a_id && !match.team_b_id) {
      const cur = await mustRead(supabase.from('match_participants').select('user_id, team_side').eq('match_id', id), 'the line-up');
      if (isSinglesShape(match, cur ?? [])) {
        return res.status(409).json({ error: 'A ranked singles match has one player a side — its line-up can’t change.', code: 'SINGLES_LINEUP_FIXED' });
      }
    }
    // SC-110: every participant must be placed on a valid side.
    for (const p of participants as any[]) {
      if (p && p.team_side !== 'A' && p.team_side !== 'B') {
        return res.status(400).json({ error: 'team_side must be A or B' });
      }
    }
    // Phase 3 B05-F14: each row is checked — a junk id or a text jersey failed
    // the upsert with a 500, and a 500-char role was stored.
    {
      const refusal = participantRowRefusal(participants as unknown[]);
      if (refusal) return res.status(400).json(refusal);
      const ids = [...new Set((participants as Array<{ user_id: string }>).map((p) => p.user_id))];
      // Re-audit round 8 N1 (SEC-W-3n): a team tie's order is set only through its tie screen (setTieLineup) — its
      // "pairs N+" check and a private player's own confirm. A `tie:` role written here skipped both, and a row of the
      // saved order rewritten here (the upsert is by player) changed the order the same way. Both refused.
      if ((participants as Array<{ role?: unknown }>).some((p) => typeof p?.role === 'string' && p.role.trim().toLowerCase().startsWith(TIE_ROLE))) {
        return res.status(409).json(TIE_ORDER_ONLY);
      }
      {
        const { data: tieRows, error: tieErr } = await supabase.from('match_participants').select('user_id, role').eq('match_id', id).in('user_id', ids);
        if (tieErr) return res.status(503).json({ error: 'That didn’t go through just now — try again.', code: 'TRY_AGAIN' });
        if (((tieRows ?? []) as Array<{ user_id?: string; role?: string | null }>).some((r) => ids.includes(String(r.user_id)) && typeof r.role === 'string' && r.role.startsWith(TIE_ROLE))) return res.status(409).json(TIE_ORDER_ONLY);
      }
      const people = await mustRead(supabase.from('users').select('id, deleted_at').in('id', ids), 'the players named');
      const live = new Set(((people ?? []) as Array<{ id: string; deleted_at?: string | null }>).filter((u) => !u.deleted_at).map((u) => u.id));
      if (ids.some((uid) => !live.has(uid))) {
        return res.status(404).json({ error: 'That player could not be found.', code: 'PLAYER_NOT_FOUND' });
      }
      // The same gate as joining (SC-261): nobody is put into a match — and its
      // chat — with a creator they blocked or who blocked them.
      if (match.created_by) {
        const blocked = await blockedUserIds(match.created_by as string);
        if (ids.some((uid) => blocked.has(uid))) {
          return res.status(403).json({ error: 'That player can’t be added to this match.', code: 'BLOCKED_FROM_MATCH' });
        }
      }
      // Audit #6: a side that is a registered team takes only that team's own
      // players (a tournament fixture's line-up is the organiser's to set).
      // N-R5-ops-1: only ADDING someone is checked. A player already in the saved
      // line-up on that side stays valid (they were on the team when picked), so a
      // player who left the team since can't make the whole save fail.
      if (!match.tournament_id && (match.team_a_id || match.team_b_id)) {
        const sideTeams = [match.team_a_id, match.team_b_id].filter((x): x is string => !!x);
        const roster = await mustRead(supabase.from('team_members').select('team_id, user_id').in('team_id', sideTeams).in('user_id', ids), 'the team lists');
        const on = new Set(((roster ?? []) as Array<{ team_id: string; user_id: string }>).map((r) => `${r.team_id}:${r.user_id}`));
        const inLineup = await mustRead(pagedRead(() => supabase.from('match_participants').select('user_id, team_side, role').eq('match_id', id)), 'the line-up');
        const already = new Set(((inLineup ?? []) as Array<{ user_id: string; team_side: string; role?: string | null }>)
          .filter((r) => !(typeof r.role === 'string' && r.role.startsWith('tie:')))
          .map((r) => `${r.team_side}:${r.user_id}`));
        const off = (participants as Array<{ user_id: string; team_side: string }>).find((p) => {
          const team = p.team_side === 'A' ? match.team_a_id : match.team_b_id;
          return !!team && !on.has(`${team}:${p.user_id}`) && !already.has(`${p.team_side}:${p.user_id}`);
        });
        if (off) {
          return res.status(403).json({ error: 'That player isn’t in that team, so they can’t play for it here.', code: 'NOT_ON_ROSTER', user_id: off.user_id });
        }
      }
    }
    // F-29: one player, one side. A batch placing the same player on both sides
    // used to be "deduped" (last wins), so the line-up stored was not the one
    // the scorer saw. It is refused; an exact repeat is still just deduped.
    const onBoth = lineupSideConflict(participants as any[]);
    if (onBoth) {
      return res.status(400).json({ error: 'A player can’t be on both sides.', code: 'PLAYER_ON_BOTH_SIDES', user_id: onBoth });
    }
    // SC-53: dedupe by user_id (last wins) — a batch containing the same user
    // twice would otherwise make Postgres' ON CONFLICT upsert fail with "cannot
    // affect row a second time" → 500.
    const lineupSlug = normSportSlug((await getSport(match.sport_id as string))?.slug);
    const isCricketLineup = lineupSlug === 'cricket';
    // BUILD 3.47: badminton doubles is two a side — the line-up this batch
    // makes (it adds to the one stored) may not put a third on either side.
    {
      const rules = rulesOf(lineupSlug, match);
      if (DOUBLES_SPORTS.includes(lineupSlug) && rules.players === DOUBLES_PLAYERS) { // F071: tennis and pickleball too
        const cur = await mustRead(supabase.from('match_participants').select('user_id, team_side, role').eq('match_id', id), 'the line-up');
        const side = new Map<string, string>(((cur ?? []) as Array<{ user_id: string; team_side: string; role?: string | null }>).filter((r) => !replace || staysOnReplace(r)).map((r) => [r.user_id, r.team_side]));
        for (const p of participants as Array<{ user_id: string; team_side: string }>) side.set(p.user_id, p.team_side);
        const sides = [...side.values()];
        const counts = { A: sides.filter((s) => s === 'A').length, B: sides.filter((s) => s === 'B').length };
        // E64 final h: the teams' names; L3 FB-N3: read only when refusing.
        if (doublesLineupProblem(lineupSlug, rules, counts, UNNAMED_SIDE, 'lineup')) {
          const problem = doublesLineupProblem(lineupSlug, rules, counts, await matchSideTexts(match as never), 'lineup');
          if (problem) return res.status(409).json({ error: problem, code: 'DOUBLES_TWO_A_SIDE' });
        }
      }
    }
    // Stage 8 · F3: a team with a saved squad plays from it, and starters fit the players a side.
    // Q66: a casual match's starters fit the players a side too (teamSheetProblem says what applies).
    {
      const cur = await mustRead(pagedRead(() => supabase.from('match_participants').select('user_id, team_side, role').eq('match_id', id)), 'the line-up');
      const curKept = ((cur ?? []) as Array<{ user_id: string; role?: string | null }>).filter((r) => !replace || staysOnReplace(r));
      const problem = await teamSheetProblem(match as never, participants as never, curKept as never, lineupSlug, rulesOf(lineupSlug, match).players, (cur ?? []) as never); // D-24: + the stored line-up
      if (problem) return res.status(409).json(problem);
    }
    const byUser = new Map<string, any>();
    for (const p of participants as any[]) {
      if (p && p.user_id) byUser.set(p.user_id, p);
    }
    const rows = Array.from(byUser.values()).map((p: any) => ({
      match_id: id,
      user_id: p.user_id,
      team_side: p.team_side,
      role: typeof p.role === 'string' && p.role.trim() ? p.role.trim() : null,
      jersey_number: p.jersey_number ?? null,
      // F-13: a batting order means something only in cricket.
      batting_order: isCricketLineup ? p.batting_order ?? null : null,
    }));
    if (rows.length === 0) {
      return res.status(400).json({ error: 'participants array is required' });
    }
    if (replace) {
      const { data: curRows, error: curErr } = await pagedRead(() => supabase.from('match_participants').select('id, user_id, team_side, role').eq('match_id', id));
      if (curErr) return res.status(500).json({ error: sanitizeError(curErr) });
      const gone = ((curRows ?? []) as Array<{ id: string; user_id: string; role?: string | null }>).filter((r) => !staysOnReplace(r));
      // Once the match is live a player in it may already have scored: they stay.
      if (gone.length && match.status === 'live') {
        return res.status(409).json({ error: 'Players already in a live match stay in its line-up — you can add players, not take them out.', code: 'PLAYER_ALREADY_PLAYING', user_ids: gone.map((r) => r.user_id) });
      }
      if (gone.length) {
        const out = await deleteWithReason('match_participants', gone.map((r) => r.id), userId, 'taken out of the line-up before the start');
        if (out.error) return res.status(500).json({ error: 'Could not change the line-up. Try again.' });
      }
    }
    // Upsert on the (match_id,user_id) unique key so re-saving a lineup (e.g.
    // editing the playing XI) doesn't collide — A5-003 P3.
    const { data, error } = await supabase
      .from('match_participants')
      .upsert(rows, { onConflict: 'match_id,user_id' })
      .select('*');
    if (error) return res.status(500).json({ error: sanitizeError(error) });
    return res.json({ participants: data || [] });
  } catch (e) {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

/** N-R3C2-8: 'This match already has a referee.' — in the sport's word ('an umpire' for cricket). */
const hasOfficial = (off: string) => `This match already has ${/^[aeiou]/i.test(off) ? 'an' : 'a'} ${off.toLowerCase()}.`;

// POST /matches/:id/umpire/self-assign
// Lets a user officiate a match they didn't create. Gated to accounts holding
// the umpire/referee role, and only for matches still open for officiating
// (not completed/cancelled/abandoned) that don't already have an umpire.
type SelfOfficiateMatch = { tournament_id?: string | null; created_by?: string | null; umpire_id?: string | null; status?: string | null; voided_at?: string | null };

/** The tournament roles that officiate a match (not scorer / commentator / pairings). */
const TOURNAMENT_OFFICIATING_ROLES = ['umpire', 'referee', 'chief_referee', 'deputy_referee', 'assistant', 'sector'];

/**
 * Audit #5: how this user may take a match's official seat themselves.
 * 'assign' = straight away (a casual match's creator; a tournament organiser or
 * one of that tournament's own officials); 'offer' = a casual match, the creator
 * accepts; 'none' = a tournament fixture they don't officiate.
 */
export async function selfOfficiateMode(match: SelfOfficiateMatch, userId: string): Promise<'assign' | 'offer' | 'none'> {
  if (match.tournament_id) {
    if (await isTournamentOrganiser(match.tournament_id, userId).catch(() => false)) return 'assign';
    // E-066 / E-108 (Round 6): officials are kept on the tournament, so a fixture of one of its
    // events looks there too (as isTournamentScorer and canDefault do).
    const ids = await familyLookupIds(match.tournament_id);
    const { data: rows } = await supabase
      .from('tournament_officials')
      .select('role')
      .in('tournament_id', ids)
      .eq('user_id', userId)
      .in('role', TOURNAMENT_OFFICIATING_ROLES);
    return rows && rows.length > 0 ? 'assign' : 'none';
  }
  return match.created_by === userId ? 'assign' : 'offer';
}

/**
 * Phase 5 security SEC-W-10 (S-23, Dipak 12 Dec 2026): an offer to officiate a casual match that its creator hasn't
 * answered in 24 h lapses — it no longer holds the seat open against the next person's offer. Checked lazily wherever
 * the offer is read (no job): a lapsed offer reads as none.
 */
export const UMPIRE_OFFER_TTL_MS = 24 * 60 * 60 * 1000;
export function liveUmpireOfferBy(m: { umpire_offer_by?: string | null; umpire_offer_at?: string | null }, now = Date.now()): string | null {
  if (!m.umpire_offer_by) return null;
  const at = m.umpire_offer_at ? Date.parse(m.umpire_offer_at) : NaN;
  if (Number.isFinite(at) && now - at >= UMPIRE_OFFER_TTL_MS) return null;
  return m.umpire_offer_by;
}

// POST /matches/:id/umpire/offer { accept: boolean } — the casual match's creator
// answers an offer to officiate (audit #5).
export async function answerUmpireOffer(req: Request, res: Response) {
  // Q38: the match's chat follows its people (line-up, officials), once the change has gone through.
  if (req.params?.id) syncAfterSuccess(res, () => syncMatchChatMembers(String(req.params.id)));
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { id } = req.params;
    const accept = (req.body || {}).accept === true;
    const { data: match } = await supabase
      .from('matches')
      .select('id, created_by, umpire_id, umpire_offer_by, umpire_offer_at, status, is_ranked, team_a_id, team_b_id, team_a_name, team_b_name, sport_id, tournament_id, voided_at')
      .eq('id', id)
      .maybeSingle();
    if (!match) return res.status(404).json({ error: 'Match not found' });
    if (match.tournament_id || match.created_by !== userId) {
      return res.status(403).json({ error: 'Only the match’s creator can answer an offer to officiate.' });
    }
    const offerBy = liveUmpireOfferBy(match as { umpire_offer_by?: string | null; umpire_offer_at?: string | null }); // SEC-W-10
    if (!offerBy) {
      if ((match as { umpire_offer_by?: string | null }).umpire_offer_by) {
        await supabase.from('matches').update({ umpire_offer_by: null, umpire_offer_at: null }).eq('id', id).eq('umpire_offer_by', (match as { umpire_offer_by: string }).umpire_offer_by);
        return res.status(409).json({ error: 'That offer lapsed — it wasn’t answered within 24 hours.', code: 'OFFER_LAPSED' });
      }
      return res.status(409).json({ error: 'There is no offer to answer.', code: 'NO_OFFER' });
    }
    const off = sportTerms(await sportSlugOf((match as { sport_id?: string | null }).sport_id)).official;
    const label = matchLabelOnce(match, 'a match'); // E64 decisions D-30: a registered team's name too
    if (!accept) {
      const { data } = await supabase.from('matches').update({ umpire_offer_by: null, umpire_offer_at: null }).eq('id', id).select('*').single();
      try {
        await notifyUser({ userId: offerBy, type: 'match_umpire_offer_declined', title: 'Offer declined', body: `Your offer to be the ${off.toLowerCase()} for ${await label()} was declined.`, data: { matchId: id, screen: 'MatchDetail' } });
      } catch { /* best-effort */ }
      return res.json({ match: data, accepted: false });
    }
    if (match.umpire_id) return res.status(409).json({ error: hasOfficial(off) });
    if (match.voided_at || ['completed', 'cancelled', 'abandoned'].includes(String(match.status))) {
      return res.status(409).json({ error: 'This match is no longer open for officiating.' });
    }
    if (match.is_ranked) {
      const { data: parts } = await pagedRead(() => supabase.from('match_participants').select('user_id').eq('match_id', id));
      if (await viewerCanPlay(match, offerBy, (parts ?? []).map((p: { user_id: string }) => p.user_id))) {
        return res.status(409).json({ error: `They play in this ranked match, so they can’t be its ${off.toLowerCase()}.`, code: 'UMPIRE_IS_PLAYER' });
      }
    }
    const { data, error } = await supabase
      .from('matches')
      .update({ umpire_id: offerBy, umpire_offer_by: null, umpire_offer_at: null, updated_at: new Date().toISOString() })
      .eq('id', id)
      .is('umpire_id', null)
      .select('*')
      .maybeSingle();
    if (error) return res.status(500).json({ error: sanitizeError(error) });
    if (!data) return res.status(409).json({ error: hasOfficial(off) });
    try {
      // E64-025: when and where.
      const slot = fixtureSlotWords((data as { scheduled_at?: string | null }).scheduled_at, (data as { ground_label?: string | null }).ground_label);
      await notifyUser({ userId: offerBy, type: 'match_official_named', title: `You’re the ${off.toLowerCase()}`, body: `Your offer was accepted: you’re the ${off.toLowerCase()} for ${await label()}${slot ? ` on ${slot}` : ''}. You can score it in the app.`, data: { matchId: id, screen: 'MatchDetail' } });
    } catch { /* best-effort */ }
    return res.json({ match: data, accepted: true });
  } catch (e) {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

export async function selfAssignUmpire(req: Request, res: Response) {
  // Q38: the match's chat follows its people (line-up, officials), once the change has gone through.
  if (req.params?.id) syncAfterSuccess(res, () => syncMatchChatMembers(String(req.params.id)));
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { id } = req.params;

    // Role gate: only umpire/referee accounts can officiate (SC-20 decision).
    const { data: roles } = await supabase
      .from('user_account_types')
      .select('account_type')
      .eq('user_id', userId)
      .in('account_type', [...OFFICIATING_TYPES]);
    const notAnUmpire = () => res.status(403).json({
      error: 'Only umpires, referees and officials can officiate matches. Add the role in Edit profile.',
      code: 'NOT_AN_UMPIRE',
    });

    const { data: match } = await supabase
      .from('matches')
      .select('id, umpire_id, created_by, status, team_a_name, team_b_name, is_ranked, team_a_id, team_b_id, tournament_id, sport_id, umpire_offer_by, umpire_offer_at, voided_at')
      .eq('id', id)
      .maybeSingle();
    if (!match) return res.status(404).json({ error: 'Match not found' });
    // E-107 (Round 6): the account type is the gate for a casual match. On a tournament fixture
    // the organiser decides who officiates: one of its officials (or an organiser) takes the seat
    // whatever their account type; anyone else is refused below (ORGANISER_NAMES_OFFICIALS).
    if (!roles?.length && !(match.tournament_id && (await selfOfficiateMode(match as SelfOfficiateMatch, userId)) === 'assign')) {
      return notAnUmpire();
    }
    if (match.voided_at || match.status === 'completed' || match.status === 'cancelled' || match.status === 'abandoned') {
      return res.status(409).json({ error: 'This match is no longer open for officiating.' });
    }
    // N-R3C2-8 (launch test plan): the sport's word for its official ('This match already has a referee.') —
    // it said 'umpire' for every sport, with no full stop.
    const off = sportTerms(await sportSlugOf((match as { sport_id?: string | null }).sport_id)).official;
    if (match.umpire_id) {
      return res.status(409).json({
        error: match.umpire_id === userId ? 'You are already officiating this match.' : hasOfficial(off),
      });
    }
    // F-33 (decision 2026-09-25): a ranked match's umpire is neutral. Someone in
    // its line-up or on either team could make themselves its umpire — and so a
    // scorer of their own ranked result. A casual match may still use a player.
    if (match.is_ranked) {
      const parts = await mustRead(pagedRead(() => supabase.from('match_participants').select('user_id').eq('match_id', id)), 'the line-up');
      if (await viewerCanPlay(match, userId, (parts ?? []).map((p: { user_id: string }) => p.user_id))) {
        return res.status(409).json({
          error: `You play in this ranked match, so you can’t be its ${off.toLowerCase()}.`,
          code: 'UMPIRE_IS_PLAYER',
        });
      }
    }

    // Audit #5 (11 Oct 2026): taking the official's seat decides who may score,
    // complete, abandon and void the match, so a stranger can't just take it.
    //  · A tournament fixture: only its organisers and the tournament's own
    //    officials (named by the organiser) may take it; anyone else is refused.
    //  · A casual match: the match's creator takes it straight away; anyone else
    //    OFFERS to officiate and the creator accepts or declines.
    const mode = await selfOfficiateMode(match as SelfOfficiateMatch, userId);
    if (mode === 'none') {
      return res.status(403).json({
        error: `The tournament organiser names this match’s ${off.toLowerCase()}.`,
        code: 'ORGANISER_NAMES_OFFICIALS',
      });
    }
    const matchLabel = matchLabelOnce(match, 'your match'); // E64 decisions D-30: a registered team's name too
    if (mode === 'offer') {
      // Release prep 2.16.0: 2.15.0 would send the offer and then say "You are now
      // officiating" — it has no offer screens. It asks for the update instead.
      if (isOlderApp(req)) { const u = updateRequired(`offer to be this match’s ${off.toLowerCase()}`); return res.status(u.status).json(u.body); }
      const pending = liveUmpireOfferBy(match as { umpire_offer_by?: string | null; umpire_offer_at?: string | null }); // SEC-W-10: a lapsed offer holds nothing
      if (pending && pending !== userId) {
        return res.status(409).json({ error: `Someone has already offered to be this match’s ${off.toLowerCase()}.`, code: 'OFFER_PENDING' });
      }
      const { data: offered, error: offerErr } = await supabase
        .from('matches')
        .update({ umpire_offer_by: userId, umpire_offer_at: new Date().toISOString() })
        .eq('id', id)
        .is('umpire_id', null)
        .select('*')
        .maybeSingle();
      if (offerErr) return res.status(500).json({ error: sanitizeError(offerErr) });
      if (!offered) return res.status(409).json({ error: hasOfficial(off) });
      if (match.created_by && !pending) {
        const { data: me } = await supabase.from('users').select('name').eq('id', userId).maybeSingle();
        try {
          await notifyUser({
            userId: match.created_by,
            type: 'match_umpire_offer',
            title: `${off} offer`,
            body: `${(me as { name?: string } | null)?.name ?? 'Someone'} offers to be the ${off.toLowerCase()} for ${await matchLabel()}. Accept or decline on the match page (update SportClan if you don't see the buttons).`,
            data: { matchId: id, screen: 'MatchDetail' },
          });
        } catch {
          // best-effort
        }
      }
      return res.json({ match: offered, offered: true });
    }

    const { data, error } = await supabase
      .from('matches')
      .update({ umpire_id: userId, umpire_offer_by: null, umpire_offer_at: null, updated_at: new Date().toISOString() })
      .eq('id', id)
      .is('umpire_id', null)
      .select('*')
      .maybeSingle();
    if (error) return res.status(500).json({ error: sanitizeError(error) });
    if (!data) return res.status(409).json({ error: hasOfficial(off) });

    // Let the creator know someone picked up officiating (best-effort).
    if (match.created_by && match.created_by !== userId) {
      try {
        await notifyUser({
          userId: match.created_by,
          type: 'match_umpire_assigned',
          title: `${off} assigned`,
          body: `${off === 'Umpire' ? 'An umpire' : `A ${off.toLowerCase()}`} has taken up officiating for ${await matchLabel()}.`,
          data: { matchId: id, screen: 'MatchDetail' },
        });
      } catch {
        // best-effort
      }
    }

    return res.json({ match: data });
  } catch (e) {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// ── Cricket gap 3 (5 Oct 2026) · the fixture's umpire and scorer ─────────────
// PATCH /matches/:id/officials { umpire_id?, scorer_id? } — null clears one.
// The organiser names them (a tournament fixture: its organisers; a casual match:
// its creator) while the match is scheduled or live. Each named person may then
// score it (canOfficiateMatch) and is told by a notification. A ranked match's
// officials are neutral: nobody who plays in it (UMPIRE_IS_PLAYER /
// SCORER_IS_PLAYER), as for an umpire who picks a match up themselves.
export async function setMatchOfficials(req: Request, res: Response) {
  // Q38: the match's chat follows its people (line-up, officials), once the change has gone through.
  if (req.params?.id) syncAfterSuccess(res, () => syncMatchChatMembers(String(req.params.id)));
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { id } = req.params;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const fields = (['umpire_id', 'scorer_id'] as const).filter((k) => k in body);
    if (fields.length === 0) return res.status(400).json({ error: 'Send umpire_id or scorer_id (null to clear).', code: 'NOTHING_TO_SET' });
    for (const k of fields) {
      const v = body[k];
      if (v !== null && (typeof v !== 'string' || !isUuid(v))) {
        return res.status(400).json({ error: `${k === 'umpire_id' ? 'The official' : 'The scorer'} must be a person on SportClan, or none.`, code: 'BAD_OFFICIAL', field: k });
      }
    }
    const { data: match } = await supabase
      .from('matches')
      .select('id, sport_id, created_by, umpire_id, scorer_id, status, tournament_id, is_ranked, team_a_id, team_b_id, team_a_name, team_b_name, scheduled_at, ground_label')
      .eq('id', id)
      .maybeSingle();
    if (!match) return res.status(404).json({ error: 'Match not found' });
    // Stage 8 · F11: the sport's word for its official ("referee", "umpire", "arbiter").
    const off = sportTerms(await sportSlugOf((match as { sport_id?: string | null }).sport_id)).official;
    const offLc = off.toLowerCase();
    const allowed = match.tournament_id
      ? await isTournamentOrganiser(match.tournament_id, userId)
      : match.created_by === userId;
    if (!allowed) {
      return res.status(403).json({ error: match.tournament_id ? `Only the tournament organiser can name a fixture’s ${offLc} and scorer.` : `Only the match’s creator can name its ${offLc} and scorer.` });
    }
    if (match.status !== 'scheduled' && match.status !== 'live') {
      return res.status(409).json({ error: `This match is over, so its ${offLc} and scorer can’t change.`, code: 'MATCH_FINISHED' });
    }
    const named = fields.map((k) => body[k]).filter((v): v is string => typeof v === 'string');
    const blockedWithMe = await blockedUserIds(userId); // S-12: people blocked either way with the one naming
    if (named.length) {
      const people = await mustRead(supabase.from('users').select('id, deleted_at').in('id', named), 'the officials named');
      for (const k of fields) {
        const v = body[k];
        if (typeof v !== 'string') continue;
        const u = (people ?? []).find((p: { id: string }) => p.id === v) as { deleted_at?: string | null } | undefined;
        if (!u || u.deleted_at) return res.status(404).json({ error: `${k === 'umpire_id' ? `That ${offLc}` : 'That scorer'} isn’t on SportClan.`, code: 'OFFICIAL_NOT_FOUND', field: k });
        // Phase 5 security S-12: not someone blocked either way — being named puts them in the match's chat and
        // sends them a push, and switching the seat back and forth sent a push each time.
        if (v !== userId && blockedWithMe.has(v)) return res.status(403).json({ error: 'You can’t name this person.', code: 'BLOCKED', field: k });
      }
      if (match.is_ranked) {
        const parts = await mustRead(pagedRead(() => supabase.from('match_participants').select('user_id').eq('match_id', id)), 'the line-up');
        const ids = (parts ?? []).map((p: { user_id: string }) => p.user_id);
        for (const k of fields) {
          const v = body[k];
          if (typeof v === 'string' && await viewerCanPlay(match, v, ids)) {
            return res.status(409).json({
              error: k === 'umpire_id' ? `They play in this ranked match, so they can’t be its ${offLc}.` : 'They play in this ranked match, so they can’t be its scorer.',
              code: k === 'umpire_id' ? 'UMPIRE_IS_PLAYER' : 'SCORER_IS_PLAYER', field: k,
            });
          }
        }
      }
    }
    // N-R3C2-9 (launch test plan): one person, one officiating seat — the main official can't also be
    // one of the match's assistants (second / third umpire, assistant referee…). The scorer is not a seat.
    if (typeof body.umpire_id === 'string') {
      const seats = await mustRead(supabase.from('match_officials').select('user_id').eq('match_id', id).is('removed_at', null).eq('user_id', body.umpire_id).limit(1), 'the officials');
      if ((seats ?? []).length) return res.status(409).json({ error: 'One person can hold only one official’s seat in a match.', code: 'OFFICIAL_TWICE', field: 'umpire_id' });
    }
    const before = { umpire_id: match.umpire_id ?? null, scorer_id: (match as { scorer_id?: string | null }).scorer_id ?? null };
    const update: Record<string, unknown> = { updated_at: new Date().toISOString() };
    for (const k of fields) update[k] = body[k];
    const { data, error } = await supabase.from('matches').update(update).eq('id', id).select('*').single();
    if (error) return res.status(500).json({ error: sanitizeError(error) });
    // E-110 (Round 6): an official taken off the match gives up the pad with it.
    try { await dropLeaseOfFormerOfficial(data as never); } catch { /* the next claim lets it go too */ }
    // R1 phone run F-R1-18 (P2C-8): a tournament match's umpire / scorer changed — the organisers' history, before → after
    if ((match as { tournament_id?: string | null }).tournament_id) {
      const nameOfUser = async (u: unknown) => (typeof u === 'string' ? ((await supabase.from('users').select('name').eq('id', u).maybeSingle()).data as { name?: string | null } | null)?.name ?? null : null);
      for (const k of fields) {
        const was = (match as Record<string, unknown>)[k] ?? null; const now = body[k] ?? null;
        if (was === now) continue;
        await logChange({ tournament_id: String((match as { tournament_id: string }).tournament_id), match_id: id, kind: 'official_changed', actor_id: userId, before: { role: k === 'umpire_id' ? 'umpire' : 'scorer', user_id: was, name: await nameOfUser(was) }, after: { role: k === 'umpire_id' ? 'umpire' : 'scorer', user_id: now, name: await nameOfUser(now) } });
      }
    }

    // Tell each newly named official (not the organiser naming themselves).
    const label = matchLabelOnce(match, 'a match'); // E64 decisions D-30: a registered team's name too
    // E64-024 / E64-025: when and where (India time, as the app shows it).
    const slot = fixtureSlotWords((match as { scheduled_at?: string | null }).scheduled_at, (match as { ground_label?: string | null }).ground_label);
    // E64-024: whoever came off a seat — their "You're the umpire" for this match is no longer current
    // (marked before any new notice below, so someone moved from one seat to the other keeps the new one).
    for (const k of fields) {
      const was = before[k];
      if (typeof was === 'string' && was !== body[k]) await markNoticesNotCurrent(was, OFFICIAL_SEAT_NOTICES, { matchId: String(id) });
    }
    for (const k of fields) {
      const v = body[k];
      if (typeof v !== 'string' || v === userId || v === before[k]) continue;
      try {
        await notifyUser({
          userId: v,
          type: 'match_official_assigned',
          title: k === 'umpire_id' ? `You’re the ${offLc}` : 'You’re the scorer',
          body: `You’ve been named ${k === 'umpire_id' ? offLc : 'scorer'} for ${await label()}${slot ? ` on ${slot}` : ''}. You can score it in the app.`, // E64-025: when and where
          data: { matchId: id, screen: 'MatchDetail' },
        });
      } catch {
        // best-effort
      }
    }
    // N-R7-S104: an official taken off (set back to None, or replaced) is told — they only ever heard they were named.
    // E64-024: with the match's time and ground, and the notice that named them is marked no longer current.
    for (const k of fields) {
      const was = before[k];
      if (typeof was !== 'string' || was === body[k]) continue;
      if (was === userId) continue;
      if (blockedWithMe.has(was)) continue; // S-12: no push across a block (it was one per switch of the seat)
      try {
        await notifyUser({
          userId: was,
          type: 'match_official_removed',
          title: k === 'umpire_id' ? `You’re no longer the ${offLc}` : 'You’re no longer the scorer',
          body: `You’ve been taken off as ${k === 'umpire_id' ? offLc : 'scorer'} for ${await label()}${slot ? ` on ${slot}` : ''}. You can’t score it any more.`,
          data: { matchId: id, screen: 'MatchDetail' },
        });
      } catch {
        // best-effort
      }
    }
    const people = await officialsOf(data as { umpire_id?: string | null; scorer_id?: string | null });
    return res.json({ match: data, ...people });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

/** The umpire and scorer as { id, name, username } (or null), for the match page. */
async function officialsOf(m: { umpire_id?: string | null; scorer_id?: string | null }) {
  const ids = [m.umpire_id, m.scorer_id].filter((x): x is string => !!x);
  if (!ids.length) return { umpire: null, scorer: null };
  const { data } = await supabase.from('users').select('id, name, username').in('id', ids).is('deleted_at', null);
  const by = (x?: string | null) => (x ? ((data ?? []) as Array<{ id: string }>).find((u) => u.id === x) ?? null : null);
  return { umpire: by(m.umpire_id), scorer: by(m.scorer_id) };
}

// ── Follow a match (SC-A1) ────────────────────────────────────────────────────
// POST /matches/:id/follow — get score/completion updates for a match.
export async function followMatch(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { id } = req.params;
    const { data: match } = await supabase.from('matches').select('id').eq('id', id).maybeSingle();
    if (!match) return res.status(404).json({ error: 'Match not found' });
    const { error } = await supabase.from('match_followers').insert({ match_id: id, user_id: userId });
    // Unique violation = already following → treat as success (idempotent).
    if (error && (error as { code?: string }).code !== '23505') {
      return res.status(500).json({ error: sanitizeError(error) });
    }
    const { count } = await supabase
      .from('match_followers').select('id', { count: 'exact', head: true }).eq('match_id', id);
    return res.json({ is_following: true, follower_count: count ?? 0 });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// DELETE /matches/:id/follow
export async function unfollowMatch(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { id } = req.params;
    await supabase.from('match_followers').delete().eq('match_id', id).eq('user_id', userId);
    const { count } = await supabase
      .from('match_followers').select('id', { count: 'exact', head: true }).eq('match_id', id);
    return res.json({ is_following: false, follower_count: count ?? 0 });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// ── Match group chat (SC-A1) ──────────────────────────────────────────────────
// GET /matches/:id/chat — lazily creates a group chat for the match and adds
// the caller (mirrors the tournament-chat pattern; linkage via matches.chat_id).
export async function getMatchChat(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { id } = req.params;
    const { data: match } = await supabase
      .from('matches')
      .select('id, chat_id, team_a_id, team_b_id, team_a_name, team_b_name, created_by, umpire_id, scorer_id')
      .eq('id', id)
      .maybeSingle();
    if (!match) return res.status(404).json({ error: 'Match not found' });

    // SC-107: only people actually in this match may access its group chat.
    // Previously ANY authed user was silently inserted into the chat. Gate to
    // the creator, the umpire, or a registered match participant.
    if (match.created_by !== userId && match.umpire_id !== userId && (match as { scorer_id?: string | null }).scorer_id !== userId) {
      const { data: participant } = await supabase
        .from('match_participants')
        .select('id')
        .eq('match_id', id)
        .eq('user_id', userId)
        .maybeSingle();
      if (!participant) {
        return res.status(403).json({ error: 'Not part of this match' });
      }
    }

    // E64 decisions D-30: a match between registered teams stores no names (they're attached when read) —
    // its chat was named "Team A vs Team B Chat". A chat made before keeps the name it was given.
    const sideNames = await matchSideLabels(match);
    const chatSides = sideTexts(sideNames); // E64 final h: never "Team A"
    const chatName = `${chatSides.A} vs ${chatSides.B} Chat`;
    let chatId: string | null = match.chat_id ?? null;
    if (chatId) {
      const { data: existing } = await supabase.from('chats').select('id').eq('id', chatId).is('deleted_at', null).maybeSingle();
      if (!existing) chatId = null;
    }
    if (!chatId) {
      const { data: chat } = await supabase
        .from('chats')
        .insert({ is_group: true, name: chatName, created_by: match.created_by })
        .select('id')
        .single();
      if (!chat) return res.status(500).json({ error: 'Could not create match chat' });
      chatId = chat.id;
      await supabase.from('chat_participants').insert({ chat_id: chatId, user_id: match.created_by, role: 'admin' });
      await supabase.from('matches').update({ chat_id: chatId }).eq('id', id);
    }
    // Q38 (Dipak, 21 Nov 2026: A) · N-R6-E131: the chat holds exactly the match's people (the
    // creator, the umpire and scorer, the line-up) — made so here, and on every change to them.
    // SEC-W-9: opening it yourself is your say — you're in (even after leaving it), the others as the sync decides.
    await addToMatchChat(String(id), userId);
    await syncMatchChatMembers(id);
    return res.json({ chat_id: chatId, name: chatName, conversationId: chatId });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// ── Abandon a match (SC-A1) ───────────────────────────────────────────────────
// SC-257 / SC-258: a match is a KNOCKOUT BRACKET match — one that advances a
// winner and therefore CANNOT end in a draw — only for format=knockout, or the
// knockout stage of groups_knockout (round>0 with no group_label; group matches
// CAN draw). round_robin and league carry round=1 too, but they are NOT brackets:
// a league match can legitimately tie (1 point each, standings already handle it).
// The old `round>0 && !group_label` inference silently treated RR/league as
// brackets (round=1) — blocking ties at completion (SC-257) and forcing a walkover
// winner on abandon (SC-258). The reliable discriminator is the tournament FORMAT,
// not the round value (which is load-bearing for maybeSeedKnockout / getBracket).

// POST /matches/:id/abandon  { advancing_team_id? } — creator/umpire only.
// Casual matches simply go 'abandoned' (no result). For a knockout bracket
// match, a walkover is recorded: the non-forfeiting side (advancing_team_id)
// is set as winner and routed through the SAME advanceTournamentWinner engine,
// honouring the "can't rewrite once the next round started" guard.
export async function abandonMatch(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { id } = req.params;
    const { advancing_team_id } = req.body || {};
    // N-R7-120: an optional reason ("Rain") — it goes on the timeline's abandon line.
    const reason = abandonReasonOf((req.body || {}).reason);
    if (reason === null) return res.status(400).json({ error: `The reason can be up to ${ABANDON_REASON_MAX} characters.`, code: 'REASON_TOO_LONG' });
    const { data: match } = await supabase
      .from('matches')
      .select('id, created_by, umpire_id, scorer_id, status, tournament_id, round, group_label, bracket, next_match_id, team_a_id, team_b_id, team_a_name, team_b_name, sport_id, format, overs, rules, score_summary')
      .eq('id', id)
      .maybeSingle();
    if (!match) return res.status(404).json({ error: 'Match not found' });
    if (!(await canOfficiateMatch(match, userId))) {
      return res.status(403).json({ error: match.tournament_id ? 'Only a tournament organiser or the umpire can abandon' : 'Only the creator or umpire can abandon' });
    }
    // E-111 (Round 6): abandoning ends the match (on a knockout fixture it
    // decides who goes through), so it is a scoring write like complete and the
    // toss — only the phone holding the pad, while somebody holds it.
    {
      const verdict = await checkLease(id, userId, deviceIdOf(req));
      if (!verdict.ok) return res.status(409).json(leaseRefusal(verdict, userId));
    }
    if (match.status !== 'scheduled' && match.status !== 'live') {
      return res.status(409).json({ error: 'Only a scheduled or live match can be abandoned.' });
    }
    // N-RWG2-2 (launch test plan): a live match its own rules say is decided (the pad shows
    // the winner, End match not tapped yet) is not abandoned — that wiped the result.
    if (match.status === 'live') {
      // board audit round 2: a failed read is never "not decided" (the abandon wiped the result) — said, 503
      const refusal = decidedAbandonRefusal(await staleOutcomeOf(id));
      if (refusal) return res.status(refusal.status).json(refusal.body);
    }

    // SC-258: only a real knockout bracket match needs an advancing team on
    // abandon. RR/league (round=1) and groups_knockout GROUP matches just go
    // 'abandoned' with no winner (a no-result → a draw in the standings).
    const isBracketMatch = await isKnockoutBracketMatch(match);
    let walkoverWinner: string | null = null;

    if (isBracketMatch) {
      // Walkover requires knowing who advances.
      if (!advancing_team_id || (advancing_team_id !== match.team_a_id && advancing_team_id !== match.team_b_id)) {
        return res.status(400).json({
          error: 'A bracket match needs the advancing (non-forfeiting) team to walk over.',
          code: 'WALKOVER_TEAM_REQUIRED',
        });
      }
      // Honour the same guard as fixture edits: can't decide a result once the
      // next round has already started.
      if (match.next_match_id) {
        const child = await mustRead(supabase.from('matches').select('status').eq('id', match.next_match_id).maybeSingle(), 'the next round');
        if (child && child.status !== 'scheduled') {
          return res.status(409).json({ error: 'The next round has already started — resolve it there instead.' });
        }
      }
      walkoverWinner = advancing_team_id;
    }

    const { data: updated, error } = await supabase
      .from('matches')
      .update({
        status: 'abandoned', winner_team_id: walkoverWinner, updated_at: new Date().toISOString(),
        // BUILD 3.21: a knockout forfeit is a walkover — football's goes down as 3–0 / 5–0.
        ...(walkoverWinner ? await (async () => {
          const slug = normSportSlug((await getSport(match.sport_id as string))?.slug);
          const side = walkoverWinner === match.team_a_id ? 'A' : 'B';
          const ss = withWalkoverScore(slug, rulesOf(slug, match), { ...(match.score_summary as object ?? {}), walkover: true }, side, await tournamentSettingsOf(match.tournament_id as string | null)); // BUILD 4.8
          return { score_summary: ss };
        })() : {}),
      })
      .eq('id', id)
      .select('*')
      .single();
    if (error) return res.status(500).json({ error: sanitizeError(error) });
    // P2C-28 (Dipak, 2 Dec 2026: A, as ICC): a cricket match abandoned after a ball was bowled counts in the players'
    // profiles too (career runs / wickets / figures) — its per-innings rows, as a finished match writes them. No ball
    // bowled → nothing written (writeCricketInningsStats checks). Best effort: the abandon stands.
    try { await writeCricketInningsStats(id); } catch (e) { console.error('abandon innings_stats failed:', e instanceof Error ? e.message : e); }

    // N-R7-120: the timeline ends with the abandon in words (it ended on the last point). A note,
    // so no score, stat or standings reader counts it. Best-effort: the abandon itself stands.
    // Only after play began: a match nobody started has no timeline (and a line would read as played).
    if (match.status === 'live') try {
      // N-R7-121: a side of one player 'goes through' (singles entries are one-player teams).
      let walkoverOne = false;
      if (walkoverWinner) {
        const { data: members } = await supabase.from('team_members').select('user_id').eq('team_id', walkoverWinner);
        walkoverOne = (members ?? []).length === 1;
      }
      const { error: noteErr } = await supabase.from('match_events').insert({
        match_id: id, event_type: 'note', period: null, clock_seconds: null, created_by: userId,
        payload: { kind: 'abandoned', ...(reason ? { reason } : {}), ...(walkoverWinner ? { walkover_side: walkoverWinner === match.team_a_id ? 'A' : 'B', ...(walkoverOne ? { walkover_one: true } : {}) } : {}) },
      });
      if (noteErr) console.error('abandon note failed:', noteErr.message);
    } catch (e) { console.error('abandon note failed:', e instanceof Error ? e.message : e); }

    // Route through the shared engine for ANY tournament match: a bracket
    // walkover advances its winner; an abandoned RR/league match (SC-255) still
    // lets crownLeagueChampion crown the leader if this was the last fixture; an
    // abandoned groups_knockout group match still triggers maybeSeedKnockout.
    if (match.tournament_id) {
      try { await advanceTournamentWinner(id); } catch (e) { console.error('abandon advance failed:', e instanceof Error ? e.message : e); }
    }

    // Notify the audience (best-effort). SC-270: lineup UNION entrant teams'
    // members — a bracket fixture has no participants until scoring, so
    // participants-only told nobody a pre-lineup abandonment happened.
    try {
      // P2-010: and its followers (W-5: they're told a completed result, so an abandoned one too).
      const [players, followers] = await Promise.all([matchAudienceIds(id, match.team_a_id, match.team_b_id), matchFollowerIds(id)]);
      const ids = Array.from(new Set([...players, ...followers])).filter((uid) => uid !== userId);
      if (ids.length > 0) {
        // E64 gaps G1-004: registered teams store no names on the match — name them (this said "Your match" to followers too)
        const label = (await matchNamesForNotice(match)) ?? 'Your match';
        await notifyUsers(ids, {
          type: 'match_abandoned',
          title: 'Match abandoned',
          body: `${label} was abandoned.`,
          data: { matchId: id, screen: 'MatchDetail' },
        });
      }
    } catch { /* best-effort */ }

    return res.json({ match: updated });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// DELETE /matches/:id — cancel (creator only)
export async function cancelMatch(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { id } = req.params;
    const { data: match } = await supabase
      .from('matches')
      .select('id, created_by, team_a_name, team_b_name, status, tournament_id, team_a_id, team_b_id, round, group_label, bracket')
      .eq('id', id)
      .maybeSingle();
    if (!match) return res.status(404).json({ error: 'Match not found' });
    const authed = match.tournament_id ? await isTournamentOrganiser(match.tournament_id, userId) : match.created_by === userId;
    if (!authed) return res.status(403).json({ error: match.tournament_id ? 'Only the tournament organiser can cancel this match.' : 'Only the creator can cancel' });
    // SC-84: a finished match is terminal — cancelling it would strand the ELO
    // and stats it already applied (ghost ratings). Only scheduled/live cancel.
    // Mirrors the isTerminalMatchStatus guard in completeMatch/abandonMatch.
    if (isTerminalMatchStatus(match.status)) {
      return res.status(409).json({ error: 'This match is already finished and cannot be cancelled.' });
    }
    // Audit #76: a knockout match decides who goes through — cancelling it left
    // the bracket stuck. Award it (a walkover) or replay it instead.
    if (match.tournament_id && await isKnockoutBracketMatch({ id, tournament_id: match.tournament_id, round: (match as { round?: number | null }).round ?? null, group_label: (match as { group_label?: string | null }).group_label ?? null })) {
      return res.status(409).json({ error: 'A knockout match decides who goes through, so it can’t just be cancelled. Award it to a side, or move it to another time.', code: 'KNOCKOUT_NO_CANCEL' });
    }
    const { data, error } = await supabase
      .from('matches')
      .update({ status: 'cancelled', updated_at: new Date().toISOString() })
      .eq('id', id)
      .select('*')
      .single();
    if (error) return res.status(500).json({ error: sanitizeError(error) });
    // Audit #76: a cancelled fixture won't be played — the competition moves on
    // as for a void (a league or group whose last fixture it was finishes; a
    // Swiss pairs its next round).
    if (match.tournament_id) await recrownAfterVoidChange(id);

    // PRD Addition #17: notify the audience of the cancellation. SC-270: lineup
    // UNION entrant teams' members — a bracket fixture has no participants until
    // scoring, so participants-only told nobody a pre-lineup cancellation happened.
    try {
      const participantIds = await matchAudienceIds(id, match.team_a_id, match.team_b_id);
      if (participantIds.length > 0) {
        // E64 decisions D-30: a match between registered teams stores no names (they're attached when read).
        const matchLabel = await matchLabelOf(match, 'Your match');
        await notifyUsers(participantIds, {
          type: 'match_cancelled',
          title: 'Match cancelled',
          body: `${matchLabel} has been cancelled by the organiser`,
          data: { matchId: id, screen: 'MatchDetail' },
        });
      }
    } catch {
      // best-effort
    }

    return res.json({ match: data });
  } catch (e) {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// POST /matches/:id/complete — finalize match, calculate ELO, update profiles.
// Body: { winner_team_id?: string } — omit for draw.
/** Completion timing is logged only past these (Server-Timing always carries it). */
const SLOW_COMPLETE_MS = 2000;
const SLOW_AFTER_MS = 5000;

/** F191: set only by the server's own stale-match sweep (never from a request) — it ends a decided match. */
export const SYSTEM_COMPLETION = Symbol('systemCompletion');

/** N-R7-S108: the tie's summary once the rubber-retire note is in (the only second build, and only on this rare path; completeMatch's fast path builds it once). */
async function tieSummaryAfterRetire(id: string) {
  return (await recomputeSummary(id, { persist: true })) as { tie?: { decided?: unknown } } | null;
}

export async function completeMatch(req: Request, res: Response) {
  const userId = req.userId;
  const system = (req as unknown as Record<symbol, unknown>)[SYSTEM_COMPLETION] === true;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { id } = req.params;
    const timer = stepTimer();
    const { winner_side, walkover: walkoverIn, walkover_reason, is_draw, idempotent } = req.body || {};
    // N-R7-S118: a bracket match's winner may come as a side (a chess Armageddon draw) — it names the team below.
    let winner_team_id: string | undefined = (req.body || {}).winner_team_id;
    // Badminton gap 6: a retirement ("ret.") — a player can't go on. Decided for
    // the other side with the score as it stood; like a walkover it needs no
    // finished score and moves no rating, but the score is kept and the result
    // reads "… won (… retired)".
    const retired = req.body?.retired === true;
    const retiredTeamId = typeof req.body?.retired_team_id === 'string' ? req.body.retired_team_id as string : null;
    // F089 (launch test plan): …or its side, for a singles match or a friendly between
    // typed-in names (a side with no team row) — as a default can be (below).
    const retiredSideIn: 'A' | 'B' | null = req.body?.retired_side === 'A' || req.body?.retired_side === 'B' ? req.body.retired_side : null;
    // Stage 9 · T9: a default ("def.") — the referee or organiser defaults a side
    // during play (the end of the code-violation ladder): the other side wins
    // with the score as it stood. Played, so rated, like a retirement.
    const defaulted = req.body?.defaulted === true;
    const defaultedTeamId = typeof req.body?.defaulted_team_id === 'string' ? req.body.defaulted_team_id as string : null;
    // A match between names (a friendly, no team rows) is defaulted by side (device pass, 7 Oct).
    const defaultedSideIn: 'A' | 'B' | null = req.body?.defaulted_side === 'A' || req.body?.defaulted_side === 'B' ? req.body.defaulted_side : null;
    const walkover = walkoverIn === true || retired || defaulted;
    // Badminton (Oct 2026, Dipak): a retirement was played — it moves ratings (a loss
    // for the side that retired). Only a true walkover is unrated.
    const unplayed = walkover && !retired && !defaulted;

    // SC-376: let the recorder submit the SCORE alongside the result.
    //
    // score_summary was previously only ever written by the live scorer, so a
    // fixture completed the ordinary way — organiser picks the winner — stored
    // no score at all. That left goal difference at 0 and NRR absent for the
    // whole tournament, which silently disabled both tiebreaks: teams level on
    // points fell through the entire ladder to the team_id terminator and were
    // ordered by UUID. A tiebreak that can never be given data is not a
    // tiebreak, so the result endpoint accepts the numbers that decide it.
    //
    // Merged over anything already there (never clobbering a live-scored
    // innings wholesale), and only here, at the moment the result is recorded —
    // once terminal, SC-85 still freezes the score against later edits.
    const submittedSummary =
      req.body && typeof req.body.score_summary === 'object' && req.body.score_summary !== null
        && !Array.isArray(req.body.score_summary)
        ? (req.body.score_summary as Record<string, any>)
        : null;

    // Everything that does not need the match row starts NOW, beside it: the
    // lease, the line-up and the canonical summary (built, not yet written —
    // the result patch below writes it). Nothing here is returned to a caller
    // who then fails authorisation.
    const leaseP = checkLease(id, userId, deviceIdOf(req));
    const partsP = Promise.resolve(pagedRead(() => supabase.from('match_participants').select('user_id, team_side').eq('match_id', id)));
    // board audit round 2 (class sweep): strict — a failed read is said (503), never a null score the end checks pass
    const canonicalP = recomputeSummary(id, { persist: false, strict: true });
    canonicalP.catch(() => undefined); // handled: an early return never leaves it unobserved
    // Marked handled so an early return (404/403) can never leave a rejection
    // unobserved — that would crash the process. Awaited below, a failure still
    // lands in this handler's catch.
    leaseP.catch(() => undefined);
    partsP.catch(() => undefined);
    const { data: match } = await supabase
      .from('matches')
      // SC-442: toss_choice is REQUIRED here — deriveResultText needs it to know
      // who was chasing, and a cricket win is described by wickets or by runs
      // depending on the answer. It was missing, so a successful chase reported
      // "won by N runs". See the note at the derivation call below.
      .select('id, sport_id, team_a_id, team_b_id, status, created_by, umpire_id, scorer_id, team_a_name, team_b_name, is_ranked, tournament_id, round, group_label, bracket, next_match_id, score_summary, toss_choice, format, overs, rules, voided_at, winner_team_id, scheduled_at')
      .eq('id', id)
      .maybeSingle();
    timer.mark('load');
    if (!match) return res.status(404).json({ error: 'Match not found' });
    // Authorization before status (SC-33): a non-owner must get 403, not learn
    // the match state via a 400.
    // N-R7-S24: a tournament's chief / deputy referee (or a sector arbiter) gives walkovers and
    // defaults on any fixture (canDefault) — they were stopped here before canDefault was asked.
    // Q41: a walkover is no longer theirs — only a default is (below).
    if (!system && !(await canOfficiateMatch(match, userId)) && !(defaulted && !!match.tournament_id && (await canDefault(match, userId)))) {
      return res.status(403).json({ error: match.tournament_id ? 'Only a tournament organiser or the umpire can complete' : 'Only the creator or umpire can complete' });
    }
    // Audit D3 v2: End match on a finished match whose correction is open (its organiser) finishes the correction. It is
    // checked below as the live match it is being finished as (best-of, series, DLS, knockout…), from the corrected
    // balls; nothing moves until every check has passed (the walk-back then, just before the result is written).
    const correctionFinish = !system && match.status === 'completed' && !match.voided_at && (await correctionEditor(match as never, userId));
    let correctionFence: CorrectionFence | null = null;
    if (correctionFinish) {
      if ((await bracketSlotsFilledBy(id)).played) return res.status(409).json({ error: 'A later match this result decided has been played, so it can’t be corrected now. Cancel the correction.', code: 'NEXT_ROUND_PLAYED' });
      // A2 (board audit, 17 Dec 2026) · CH-020 (b) at the SAVE: a later Swiss round paired after the correction was opened
      // (or one never shown — a correction opened before anything later was paired) is shown before the corrected
      // result is saved: refused until the organiser has seen it now (`later_rounds_ok`), nothing written.
      // Board audit round 2 · R1: a failed read refuses the save (503), never "nothing later is paired".
      const open = await openCorrectionOf(id);
      const read = await correctionImpactRead(match as never);
      const impactNow = read.impact;
      if (impactNow && req.body?.later_rounds_ok !== true && !impactSeen(impactNow, open?.before as { later?: string[]; later_key?: string } | undefined)) {
        return res.status(409).json({ error: impactNow.lines.join(' '), code: 'LATER_ROUNDS_PAIRED', impact: impactNow, at: 'save' });
      }
      // Board audit round 2 (the A2 race): the save is fenced on the pairings this gate read (walkBackForCorrection).
      correctionFence = read.state && read.tournamentId ? { tournamentId: read.tournamentId, state: read.state, was: { winner_team_id: match.winner_team_id ?? null, result_type: (match as { result_type?: string | null }).result_type ?? null } } : null;
      Object.assign(match, { status: 'live', winner_team_id: null, result_type: null });
    }
    if (defaulted && !(await canDefault(match, userId))) {
      return res.status(403).json({ error: 'Only the referee, the umpire or the organiser can default a player.', code: 'NOT_REFEREE' });
    }
    // N-R7-S33: a walkover on a tournament fixture is the referee's, the umpire's or the organiser's
    // decision — a plain tournament scorer could give one through the API though the app keeps it from them.
    // Q41 (Dipak, 21 Nov 2026: A) · N-R6-E121: the organiser or the umpire gives a walkover; a
    // referee who doesn't score the fixture no longer does (the rule no screen used is dropped).
    if (!system && walkoverIn === true && !retired && !defaulted && !!match.tournament_id && !(await canGiveWalkover(match, userId))) {
      return res.status(403).json({ error: 'Only the umpire or the organiser can give a walkover.', code: 'NOT_REFEREE_WALKOVER' });
    }
    // E64 decisions D-24 (G2-003): "late, past the grace time" is a walkover only once the fixture's start time +
    // the tournament's grace has passed (the app sends walkover_reason_code 'late'; an older app, its words).
    if (!system && walkoverIn === true && !retired && !defaulted && !!match.tournament_id && isLateWalkover(req.body?.walkover_reason_code, walkover_reason)) {
      const st = (await tournamentSettingsOf(match.tournament_id as string)) as { graceMinutes?: number } | null;
      const tooEarly = lateWalkoverRefusal((match as { scheduled_at?: string | null }).scheduled_at ?? null, st?.graceMinutes ?? null);
      if (tooEarly) return res.status(409).json({ error: tooEarly, code: 'WALKOVER_TOO_EARLY' });
    }
    // Q32 (Dipak, 21 Nov 2026: A) · F119 b: while the tournament's venue hub runs on another phone, this
    // one only views — a second phone's result is refused in words (it was answered 'already completed').
    if (!system) {
      const hub = await hubRefusal(match.tournament_id as string | null, userId, deviceIdOf(req), match as { id: string }); // E64-020
      if (hub) return res.status(409).json(hub);
    }
    // N-R7-S176 (Step 2 FINAL, REG-014): a deactivated sport (kabaddi, athletics) takes no result at all —
    // live scoring and a typed score refuse it (SC-335, audit #14), and so does completing it (typed result,
    // walkover, retirement, default). The sweep's own completions (system) still end a leftover match.
    if (!system && (await isSportInactive(match.sport_id as string))) {
      return res.status(400).json({ error: 'This sport is not available', code: 'SPORT_INACTIVE' });
    }
    // N-R7-S108 (Step 2, SPP1-CRM-056): in a team tie a retirement is the player's in the rubber in
    // play — that rubber goes to the other side and the tie goes on (ICF). Recorded as a 'retire' note
    // in the rubber; only if that gives the other side the tie does the tie end, as a normal win.
    // F-B-3: a standard order (rules.rubbers) is a tie too — playsTie.
    if (retired && !system && match.status === 'live' && !match.voided_at && playsTie(match.rules)) {
      const before = await canonicalP as { tie?: { decided?: unknown } } | null; // the summary already being built above
      const rSide: 'A' | 'B' | null = retiredSideIn ?? (retiredTeamId && retiredTeamId === match.team_a_id ? 'A' : retiredTeamId && retiredTeamId === match.team_b_id ? 'B' : null);
      if (before?.tie && !before.tie.decided && rSide) {
        const ev = await recordEventIdempotent({ matchId: id, createdBy: userId, eventType: 'note', payload: { kind: 'retire', team_side: rSide, ...(walkover_reason ? { reason: String(walkover_reason).slice(0, 80) } : {}) } });
        if (ev.error) return res.status(500).json({ error: 'Internal server error' });
        const after = await tieSummaryAfterRetire(id);
        const d = after?.tie?.decided;
        if (d === 'A' || d === 'B') {
          req.body = { winner_side: d, ...((d === 'A' ? match.team_a_id : match.team_b_id) ? { winner_team_id: d === 'A' ? match.team_a_id : match.team_b_id } : {}) };
          return completeMatch(req, res);
        }
        return res.json({ match: { ...match, score_summary: after }, rubber_retired: { side: rSide } });
      }
    }
    // N1 (visual review): a match voided while live could still be completed,
    // and completion then moved the rating, wrote rating_history, paid the win
    // coins and awarded badges for a match that counts for nobody. A voided
    // match is finished with; restore it first. An already-completed one falls
    // through to the existing replay/400 handling below.
    if (match.voided_at && match.status !== 'completed') {
      return res.status(409).json({ error: 'This match was voided. Restore it before recording a result.', code: 'MATCH_VOIDED' });
    }
    // Phase 3 B05-F5: a winner must be one of the two teams. Any other id (or
    // junk, which failed with a 500) skipped the "not started" guard and was
    // written as the winner of a match it wasn't in.
    if (winner_team_id != null && winner_team_id !== '' && winner_team_id !== match.team_a_id && winner_team_id !== match.team_b_id) {
      return res.status(400).json({ error: 'The winner must be one of the two teams.', code: 'BAD_WINNER' });
    }
    // Phase 3: the winning SIDE, from a team id or — for a match with no teams
    // (singles, casual free-text) — from `winner_side`. Everything below that
    // needs a winner reads this, not winner_team_id: with teams-only logic a
    // decisive free-text match could never be completed, and a ranked singles
    // win would have been scored as a draw.
    const winnerSide = winnerSideOf({
      winner_team_id,
      winner_side,
      team_a_id: match.team_a_id,
      team_b_id: match.team_b_id,
    });
    // SC-430: one scorer per match — ending the match is a scoring write like any other.
    // 409 with LEASE_LOST so the outbox halts the queue and asks the human rather
    // than dropping or silently merging anything.
    // Completion was ~10 s: ~25 sequential round-trips at ~300 ms each from
    // Render. The four reads started above land here together. The canonical
    // summary is built ONCE and reused for the casual W/L and the result
    // sentence (it used to be rebuilt twice, and written each time); events
    // cannot change under a completion.
    const [verdict, partsRes, sportRow, canonical] = await Promise.all([
      leaseP,
      partsP,
      getSport(match.sport_id as string),
      canonicalP,
    ]);
    if (!system && !verdict.ok) { // F191: the sweep ends a match the scorer's phone left
      return res.status(409).json(leaseRefusal(verdict, userId));
    }
    // F-02: completing is the most final way to start a match — Elo was applied
    // to an opponent who never accepted (confirmed live).
    if (match.status !== 'completed') {
      const refusal = await opponentNotAcceptedRefusal(match);
      if (refusal) return res.status(409).json(refusal);
    }
    // F-01 (confirmed live): a best-of match that has been scored can only end
    // once a side has won it. The app offered End at 1-0 in games (and at 0-0),
    // and a best-of-3 badminton match was recorded "won 1-0". A result entered
    // with NO scoring (an organiser recording a result) and walkovers are exempt.
    if (match.status !== 'completed' && !walkover) {
      const bo = bestOfState(normSportSlug(sportRow?.slug), canonical, match as { format?: string | null; overs?: number | null; rules?: unknown });
      if (bo && bo.scored && !bo.decided) {
        return res.status(409).json({
          error: `This match isn’t decided yet — a side needs ${bo.needed} to win it. Keep scoring, or abandon it from the match page.`,
          code: 'MATCH_NOT_DECIDED',
        });
      }
      // BUILD 3.49 (found checking team ties): a decided best-of match went to
      // whichever side the request named — a tie B won 2–1 in rubbers completed
      // as A's win. The named winner must be the side the score says won.
      // F-B-10 (badminton BM-047): a VENUE DESK result against the play is not refused here — it goes on to the desk
      // check below, which holds it for Results to decide (AD-22), as in cricket. Refused here, the desk only showed
      // "The score says … won" with a Try again that could never work, and nothing was held for the organiser.
      const deskSent = !system && !walkover && req.body?.desk === true;
      if (bo && bo.scored && bo.decided && winnerSide && bo.leader && winnerSide !== bo.leader && !deskSent) {
        // E64 final (L3 FB-S3): a registered team's name (none is stored on its match), read only when refusing.
        const leaderName = (await matchSideTexts(match as never))[bo.leader];
        return res.status(409).json({
          error: `The score says ${leaderName} won this match.`,
          code: 'WINNER_NOT_LEADER',
        });
      }
      // N-R7-S18: a timed rally match left level at the buzzer under "stays level" is a draw by its
      // rules — End naming a side recorded "Lions won" on a 3–3 (no leader to check against).
      if (bo && bo.decided && levelAtTime(canonical) && winnerSide) {
        return res.status(409).json({ error: 'The match ended level at time — it’s a draw.', code: 'TIMED_LEVEL' });
      }
      // N-R7-S28: a scored basketball game can't end level, and its winner is the side ahead.
      if (normSportSlug(sportRow?.slug) === 'basketball' && !deskSent && !tieSpecOf('basketball', rulesOf('basketball', match))?.series) { // TG-C06D: a venue desk's result against the play goes on to the held clash (AD-22), as F-B-10 for best-of sports
        const bb = basketballEndRefusal(canonical as never, winnerSide, { A: match.team_a_name, B: match.team_b_name });
        // E64 final (L3 FB-S3): the refusal names a registered team (the names are read only when refusing).
        if (bb) return res.status(409).json(basketballEndRefusal(canonical as never, winnerSide, await matchSideTexts(match as never)) ?? bb);
      }
      // Stage 15 follow-up: a best-of-N series (any sport) ends once a side has won it, and that side is the winner.
      const seriesTie = tieSpecOf(normSportSlug(sportRow?.slug), rulesOf(normSportSlug(sportRow?.slug), match))?.series ? (canonical as { tie?: { decided?: unknown; settled?: unknown; rubbersA?: number; rubbersB?: number } } | null)?.tie : null;
      if (seriesTie && submittedSummary?.score_only !== true) {
        // N-INV1-R2-1: a cricket series is settled once every game is played too (a no result
        // counts as played) — by more games won, or as a drawn series.
        const settled = seriesTie.settled ?? seriesTie.decided;
        const played = Number(seriesTie.rubbersA ?? 0) + Number(seriesTie.rubbersB ?? 0);
        if ((played > 0 || seriesTie.settled === 'draw') && settled !== 'A' && settled !== 'B' && settled !== 'draw') {
          return res.status(409).json({ error: 'The series isn’t decided yet — play the next game.', code: 'SERIES_NOT_DECIDED' });
        }
        if ((settled === 'A' || settled === 'B') && winnerSide && winnerSide !== settled) {
          const n = (await matchSideTexts(match as never))[settled]; // E64 final (L3 FB-S3): a registered team's name
          return res.status(409).json({ error: `The series says ${n} won it.`, code: 'WINNER_NOT_LEADER' });
        }
        if (settled === 'draw' && winnerSide) {
          // A level series has no winner — only a knockout must send a side through, and that is
          // the organiser's call (the tournament's way: seeding or a toss).
          if (!(await isKnockoutBracketMatch(match))) {
            return res.status(409).json({ error: 'The series ended level — it’s a drawn series.', code: 'SERIES_LEVEL' });
          }
          if (!match.tournament_id || !(await isTournamentOrganiser(match.tournament_id as string, userId))) {
            return res.status(403).json({ error: 'The series ended level — only the organiser can send a side through.', code: 'SERIES_LEVEL_ORGANISER_ONLY' });
          }
        }
      }
    }
    timer.mark('reads');
    if (match.status === 'completed') {
      // SC-421: the scoring outbox delivers this AT LEAST ONCE, and a completion
      // that timed out after the server had already finalised the match would
      // come back as a 400 — a hard rejection that halts the scorer's queue over
      // work that DID succeed. When the caller marks the request replay-safe,
      // answer with the completed match instead: the end state it asked for
      // already holds. Callers that don't opt in keep the old 400, so the manual
      // "Complete match" button still tells a human they were too late.
      if (idempotent) {
        // F119 (launch test plan): a "replay" naming a DIFFERENT winner isn't a replay — a second hub
        // phone sending its own result for the same match. It answered 200 'already completed' and
        // that phone said SENT; the disagreement was lost. It's refused as a dispute now.
        const askedSide = winner_side === 'A' || winner_side === 'B' ? winner_side
          : typeof winner_team_id === 'string' && winner_team_id ? (winner_team_id === match.team_a_id ? 'A' : winner_team_id === match.team_b_id ? 'B' : 'other')
          : is_draw === true ? 'draw' : null;
        const ss = (match.score_summary ?? {}) as { winner_side?: unknown };
        const hasSide = ss.winner_side === 'A' || ss.winner_side === 'B' ? ss.winner_side as 'A' | 'B'
          : match.winner_team_id ? (match.winner_team_id === match.team_a_id ? 'A' : match.winner_team_id === match.team_b_id ? 'B' : 'other') : 'draw';
        if (askedSide !== null && askedSide !== hasSide) {
          return res.status(409).json({
            error: 'This match already has a different result on the server. Nothing was changed — an organiser needs to decide.',
            code: 'RESULT_DISPUTED',
          });
        }
        // FORMATS (28 Sep, live): a completion cut off after the result was
        // written but before the tournament step (a restart mid-request) left
        // the winner un-advanced, or the last league fixture un-crowned, and
        // every retry answered "already completed" without finishing it. The
        // retry now finishes it; advancing and crowning are both idempotent.
        if (match.tournament_id && !match.voided_at) {
          try {
            await advanceTournamentWinner(id);
          } catch (advErr) {
            console.error('bracket advancement on replay failed:', advErr instanceof Error ? advErr.message : advErr);
          }
        }
        return res.json({ match, already_completed: true });
      }
      return res.status(400).json({ error: 'Match already completed' });
    }
    // SC-42: an abandoned/cancelled match is already terminal — can't complete it.
    if (isTerminalMatchStatus(match.status)) {
      return res.status(409).json({ error: 'This match is already finished' });
    }
    // P2C-6: a result being corrected — and (P2C-24) a group result whose new winner would change a knockout match
    // that has started is refused here, before anything is written (cancel the correction, or change it back).
    const correction = match.tournament_id ? await openCorrectionOf(id) : null;
    let correctionKo: Awaited<ReturnType<typeof knockoutChangeFor>> | null = null;
    if (correction && (match as { group_label?: string | null }).group_label) {
      const was = correction.before.match;
      const newWinner = is_draw ? null : (winner_team_id ?? (winnerSide === 'A' ? match.team_a_id : winnerSide === 'B' ? match.team_b_id : null));
      correctionKo = await knockoutChangeFor(match.tournament_id as string,
        new Map([[id, { status: 'completed', winner_team_id: newWinner, score_summary: { ...((match.score_summary as object) ?? {}), ...((canonical as object | null) ?? {}) } }]]), // audit D3 v2: the corrected score
        new Map([[id, { status: 'completed', winner_team_id: was.winner_team_id ?? null, score_summary: was.score_summary ?? {} }]]));
      if (correctionKo.refusal) return res.status(409).json({ error: `${correctionKo.refusal} Cancel the correction, or put the result back.`, code: 'KO_STARTED' });
    }
    // SC-42: don't complete a match that was never played — a scheduled match
    // with no scoring events and no explicit result. (The organiser
    // "record result" flow supplies winner_team_id, which stays allowed.)
    //
    // SC-373: `is_draw` is the OTHER way to say "I am recording a real result".
    // Using winner_team_id alone as that signal made a genuine draw look
    // identical to an unplayed fixture, so drawn results couldn't be entered.
    // The protection is unchanged — a scheduled match with no events and NO
    // explicit result of either kind is still refused; only the "a draw is a
    // result" case stops being blocked. The bracket and allows_draw guards
    // below still run, so is_draw cannot force a draw onto a knockout tie or a
    // decisive-only sport.
    if (match.status === 'scheduled' && !winner_team_id && !winnerSide && !is_draw) {
      const { count } = await supabase
        .from('match_events')
        .select('id', { count: 'exact', head: true })
        .eq('match_id', id);
      if (!count) {
        return res.status(400).json({ error: 'Cannot complete a match that has not started' });
      }
    }

    // SC-254: a walkover/forfeit records a winner WITHOUT a lineup or any scoring
    // — a real tournament need (a team no-shows). It sets the winner, marks
    // score_summary.walkover=true, advances the bracket, and applies NO
    // attribution (no ELO / matches_played / W-L / coins), the same "forfeit, not
    // a played game" rule as the team-withdraw walkover (walkoverOnWithdraw in
    // tournaments.controller). That withdraw path uses status='abandoned'; this
    // organiser-driven single-match walkover instead stays status='completed' — a
    // decided result that advances the bracket. A walkover must name a winner.
    const teamless = !match.team_a_id && !match.team_b_id;
    const sideDefault = defaulted && teamless && !!defaultedSideIn && (winner_side === 'A' || winner_side === 'B') && winner_side !== defaultedSideIn;
    // F089: a retirement named by side; the winner by side, or by its team.
    const retireWinner: 'A' | 'B' | null = winner_side === 'A' || winner_side === 'B' ? winner_side
      : winner_team_id && winner_team_id === match.team_a_id ? 'A' : winner_team_id && winner_team_id === match.team_b_id ? 'B' : null;
    const sideRetire = retired && !retiredTeamId && !!retiredSideIn && !!retireWinner && retireWinner !== retiredSideIn
      && (!winner_team_id || winner_team_id === (retireWinner === 'A' ? match.team_a_id : match.team_b_id));
    if (walkover && !winner_team_id && !sideDefault && !sideRetire) {
      return res.status(400).json(retired
        ? { error: 'Name the side that retired; the other side wins.', code: 'BAD_RETIREMENT' }
        : { error: 'A walkover needs a winning team.' });
    }
    if (defaulted) {
      const sides = [match.team_a_id, match.team_b_id];
      if (!sideDefault && (!defaultedTeamId || !sides.includes(defaultedTeamId) || !sides.includes(winner_team_id) || defaultedTeamId === winner_team_id)) {
        return res.status(400).json({ error: 'Name the side defaulted; the other side wins.', code: 'BAD_DEFAULT' });
      }
      // N-R7-102 (SP-TT-039): a misconduct before the first point leaves the match
      // scheduled (startsPlayEvent, N-R7-S15), yet the ladder's next step can be a
      // disqualification — so a scheduled match with a recorded violation may be defaulted.
      let preplayConduct = false;
      if (match.status === 'scheduled') {
        const { count: conduct } = await supabase.from('match_events').select('id', { count: 'exact', head: true })
          .eq('match_id', id).eq('event_type', 'note').eq('payload->>kind', 'violation');
        preplayConduct = !!conduct;
      }
      if (match.status !== 'live' && !preplayConduct) {
        return res.status(409).json({ error: 'Only a match being played can end in a default — before it starts, give a walkover.', code: 'NOT_LIVE' });
      }
    }
    if (retired) {
      const sides = [match.team_a_id, match.team_b_id];
      if (!sideRetire && (!retiredTeamId || !sides.includes(retiredTeamId) || !sides.includes(winner_team_id) || retiredTeamId === winner_team_id)) {
        return res.status(400).json({ error: 'Name the side that retired; the other side wins.', code: 'BAD_RETIREMENT' });
      }
      if (match.status !== 'live') {
        return res.status(409).json({ error: 'Only a match being played can end in a retirement — before it starts, give a walkover.', code: 'NOT_LIVE' });
      }
    }

    // SC-23: knockout bracket matches can't end in a draw — a decisive winner is
    // required so the bracket can advance. (Group-stage matches, round=0, and
    // non-bracket formats may draw.)
    // SC-257: only a real knockout bracket match needs a decisive winner (a
    // bracket can't advance on a tie). round_robin / league (round=1) and
    // groups_knockout GROUP matches may legitimately draw — a tie is a valid
    // 1-point-each league result, and standings already handle it.
    const isBracketMatch = await isKnockoutBracketMatch(match);
    // P2C-27 (Dipak, 3 Dec 2026: A): a cricket league / group match whose tournament sends a tied match to a super over
    // is settled as a knockout's is (a super over on the pad, or its runs typed) — but one left level with no super
    // over played stays a tie, with the tie points (IPL's playing conditions when none can be played; AUTO-DECISION)
    const leagueSO = !isBracketMatch && normSportSlug(sportRow?.slug) === 'cricket' && (await superOverDecides(match, false)) === 'league';
    const soMatch = isBracketMatch || leagueSO;
    // A2: a knockout football/hockey match level on goals is decided by a
    // shootout (shared shootoutRules). Allowed only there, only when level, only
    // with a valid score, and the named winner must be the shootout's winner.
    const shootout = (req.body?.shootout ?? null) as { A?: unknown; B?: unknown } | null;
    const shootoutScore = shootout ? { A: Number(shootout.A), B: Number(shootout.B) } : null;
    if (shootout) {
      const level = Number(canonical?.A?.score ?? 0) === Number(canonical?.B?.score ?? 0);
      if (!shootoutApplies(normSportSlug(sportRow?.slug), isBracketMatch, rulesOf(normSportSlug(sportRow?.slug), match).drawAllowed) || !level) {
        return res.status(400).json({ error: 'A shootout decides only a level knockout football or hockey match.', code: 'SHOOTOUT_NOT_ALLOWED' });
      }
      // BUILD 3.18: the match's kicks each, then sudden death.
      const problem = shootoutProblem(shootoutScore!.A, shootoutScore!.B, shootoutKicksOf(rulesOf(normSportSlug(sportRow?.slug), match)), normSportSlug(sportRow?.slug)); // N-RWD3-1
      if (problem) {
        return res.status(400).json({ error: problem, code: 'BAD_SHOOTOUT' });
      }
      if (shootoutWinner(shootoutScore!.A, shootoutScore!.B) !== winnerSide) {
        return res.status(400).json({ error: 'The winner has to be the side that won the shootout.', code: 'SHOOTOUT_WINNER_MISMATCH' });
      }
    }
    // BUILD 1.5: a drawn knockout chess game is decided by a tie-break game
    // (Armageddon or a playoff). It used to dead-end: a bracket needs a winner
    // and nothing let the scorer name one. The named winner is the tie-break's.
    // BUILD 3.69: `chess_tiebreak` may say how — { method: 'armageddon', armageddon:
    // 'white'|'black'|'draw' } or { method: 'organiser' }. `true` is 1.5's plain form.
    const tbBody = req.body?.chess_tiebreak as unknown;
    const chessTiebreak = tbBody === true || (!!tbBody && typeof tbBody === 'object');
    const tbMethod = tbBody && typeof tbBody === 'object' ? (tbBody as { method?: unknown }).method : null;
    const tbArmageddon = tbBody && typeof tbBody === 'object' ? (tbBody as { armageddon?: unknown }).armageddon : null;
    // N-R7-183 (SPP1-CHS-099, Dipak 7 Nov): which side had White in the Armageddon (the arbiter draws
    // the colours; the sheet asks). Left out it is side A, as before.
    const tbWhiteIn = tbBody && typeof tbBody === 'object' ? (tbBody as { white?: unknown }).white : undefined;
    const tbWhite: 'A' | 'B' = tbWhiteIn === 'B' ? 'B' : 'A';
    if (chessTiebreak && tbMethod != null && tbMethod !== 'armageddon' && tbMethod !== 'organiser') {
      return res.status(400).json({ error: 'A tie-break is an Armageddon game or the organiser’s call.', code: 'BAD_CHESS_TIEBREAK' });
    }
    if (tbMethod === 'armageddon') {
      if (tbArmageddon !== 'white' && tbArmageddon !== 'black' && tbArmageddon !== 'draw') {
        return res.status(400).json({ error: 'Say how the Armageddon game ended: White won, Black won or a draw.', code: 'BAD_CHESS_TIEBREAK' });
      }
      if (tbWhiteIn != null && tbWhiteIn !== 'A' && tbWhiteIn !== 'B') {
        return res.status(400).json({ error: 'Say which player had White in the Armageddon.', code: 'BAD_CHESS_TIEBREAK' });
      }
      if (winnerSide && armageddonWinner(tbArmageddon, tbWhite) !== winnerSide) {
        return res.status(400).json({ error: 'In Armageddon a draw sends Black through — White has to win it.', code: 'ARMAGEDDON_WINNER_MISMATCH' });
      }
    }
    if (chessTiebreak) {
      const cs = canonical as { A?: { score?: unknown }; B?: { score?: unknown }; chess?: { result?: unknown } } | null;
      const drawn = cs?.chess?.result === 'Draw' || Number(cs?.A?.score ?? 0) === Number(cs?.B?.score ?? 0);
      if (normSportSlug(sportRow?.slug) !== 'chess' || !isBracketMatch || !drawn || !winnerSide) {
        return res.status(400).json({
          error: 'A tie-break decides only a drawn knockout chess game, and it needs the tie-break’s winner.',
          code: 'CHESS_TIEBREAK_NOT_ALLOWED',
        });
      }
    }
    // BUILD 3.9: a level knockout cricket match is decided by a super over,
    // recorded as its score; the named winner is the super over's.
    const superOver = (req.body?.super_over ?? null) as { A?: unknown; B?: unknown } | null;
    const superOverScore = superOver ? { A: Number(superOver.A), B: Number(superOver.B) } : null;
    // F139: tied means level runs — or, with a DLS target in force, level on the target only
    // (level runs can then be a DLS win).
    const cricketMerged = { ...((match.score_summary ?? {}) as object), ...((canonical ?? {}) as object) } as { dls_applied?: unknown };
    const cricketTied = cricketMerged.dls_applied
      ? tiedOnDlsTarget(cricketMerged as never, match.toss_choice as string | null)
      : Number(canonical?.A?.score ?? 0) === Number(canonical?.B?.score ?? 0);
    if (superOver) {
      const level = cricketTied;
      if (normSportSlug(sportRow?.slug) !== 'cricket' || !soMatch || !level) {
        return res.status(400).json({ error: 'A super over decides only a tied cricket match in a knockout, or in a league set to play one.', code: 'SUPER_OVER_NOT_ALLOWED' });
      }
      if (!validSuperOver(superOver.A, superOver.B)) {
        return res.status(400).json({ error: 'A super over score is two different whole numbers of runs — if it tied, enter the one that decided it.', code: 'BAD_SUPER_OVER' });
      }
      if (superOverWinner(superOverScore!.A, superOverScore!.B) !== winnerSide) {
        return res.status(400).json({ error: 'The winner has to be the side that won the super over.', code: 'SUPER_OVER_WINNER_MISMATCH' });
      }
    }
    // Cricket gap 9 (5 Oct 2026): a tied knockout decided by super overs played
    // ball by ball (canonical.super_overs) — the named winner must be the last
    // one's. Or, when no (more) super over can be played, the tournament's
    // fallback (tie_fallback: the higher seed by default, more boundaries, or a
    // toss) — boundaries are counted here; a seed or a toss is the organiser's call.
    const playedSOs = ((canonical as { super_overs?: SuperOverState[] } | null)?.super_overs ?? []);
    const lastSO = playedSOs[playedSOs.length - 1] ?? null;
    const tieFallback = (req.body?.tie_fallback ?? null) as string | null;
    let fallbackBoundaries: { w: number; l: number } | null = null;
    if (!walkover && !superOver && normSportSlug(sportRow?.slug) === 'cricket' && soMatch) {
      const levelMain = cricketTied; // F139: on runs or on the DLS target
      if (tieFallback != null) {
        // P2C-27: a league match has no seed / boundaries / toss — it stays a tie
        if (!isBracketMatch) return res.status(400).json({ error: 'A league match still level after its super overs ends as a tie.', code: 'TIE_FALLBACK_NOT_ALLOWED' });
        const configured = ((await tournamentSettingsOf(match.tournament_id as string | null)) as { tieFallback?: string } | null)?.tieFallback ?? 'seed';
        if (!levelMain || (lastSO?.done && lastSO.winner)) {
          return res.status(400).json({ error: 'A tie-break decides only a knockout still level after any super overs.', code: 'TIE_FALLBACK_NOT_ALLOWED' });
        }
        if (tieFallback !== configured) {
          return res.status(400).json({ error: `This tournament settles a tie by ${configured === 'seed' ? 'the higher seed' : configured === 'boundaries' ? 'more boundaries' : 'a toss'}.`, code: 'TIE_FALLBACK_MISMATCH' });
        }
        if (!winnerSide) return res.status(400).json({ error: 'Name the side that goes through.', code: 'TIE_FALLBACK_NEEDS_WINNER' });
        if (tieFallback === 'boundaries') {
          const allEv = await matchEventsAll(id, 'event_type, payload'); // audit #38: every event
          const b = boundariesOf((allEv ?? []) as never);
          if (b.A === b.B) return res.status(400).json({ error: `Boundaries are level too (${b.A}–${b.B}).`, code: 'BOUNDARIES_LEVEL' });
          const more: 'A' | 'B' = b.A > b.B ? 'A' : 'B';
          if (more !== winnerSide) return res.status(400).json({ error: `The other side hit more boundaries (${Math.max(b.A, b.B)}–${Math.min(b.A, b.B)}).`, code: 'TIE_FALLBACK_WINNER_MISMATCH' });
          fallbackBoundaries = { w: Math.max(b.A, b.B), l: Math.min(b.A, b.B) };
        } else if (!(await isTournamentOrganiser(match.tournament_id as string, userId))) {
          return res.status(403).json({ error: 'Only the organiser can send a side through on the seeding or a toss.', code: 'TIE_FALLBACK_ORGANISER_ONLY' });
        }
      } else if (levelMain && !playedSOs.length && winnerSide) {
        // Found on the local server: a knockout that was PLAYED and ended level
        // took any named winner with no super over. A desk result (nothing
        // scored) still names its winner; a played tie needs a super over (on
        // the pad, or its runs) or the tournament's way.
        const playedBalls = await mustCount(supabase
          .from('match_events').select('id', { count: 'exact', head: true }).eq('match_id', id), 'the scored balls');
        if (playedBalls) {
          return res.status(400).json({ error: leagueSO ? 'The match is tied — play a super over, enter its runs, or end it as a tie.' : 'The match is tied — play a super over, enter its runs, or settle it the tournament’s way.', code: 'SUPER_OVER_NEEDED' });
        }
      } else if (levelMain && playedSOs.length) {
        if (leagueSO && !winnerSide && !(lastSO?.done && lastSO.winner)) {
          // P2C-27: a league match still level after its super over(s), or one that couldn't be finished (light, rain),
          // ended with no winner — a tie (tie points; IPL's playing conditions)
        } else if (!lastSO?.done || !lastSO.winner) {
          return res.status(400).json({ error: !lastSO?.done ? 'The super over isn’t finished.' : leagueSO ? 'The super over is level — play another, or end it as a tie.' : 'The super over is level — play another, or settle it the tournament’s way.', code: 'SUPER_OVER_NOT_DECIDED' });
        }
        if (winnerSide !== lastSO.winner) {
          return res.status(400).json({ error: 'The winner has to be the side that won the super over.', code: 'SUPER_OVER_WINNER_MISMATCH' });
        }
      }
    }
    // Cricket gap 5 (5 Oct 2026): a score typed in, not ball by ball — each
    // side's runs, wickets and overs and who batted first, marked score_only.
    // Checked here (shared typedScoreRefusal), the winner held to the runs, and
    // written in both shapes: flat (what a typed result always used) and nested
    // A / B with wickets and all_out, so NRR's all-out rule and "won by N
    // wickets" read it like a scored innings.
    const cricketSeriesMatch = normSportSlug(sportRow?.slug) === 'cricket' && !!tieSpecOf('cricket', rulesOf('cricket', match))?.series; // Stage 15 follow-up
    if (!walkover && submittedSummary?.score_only === true && cricketSeriesMatch) {
      return res.status(400).json({ error: 'A series is scored game by game on the pad.', code: 'SERIES_TYPED' });
    }
    if (!walkover && submittedSummary?.score_only === true && normSportSlug(sportRow?.slug) === 'cricket') {
      const scoredEvents = await mustCount(supabase
        .from('match_events').select('id', { count: 'exact', head: true }).eq('match_id', id), 'the scored balls');
      if (scoredEvents) {
        return res.status(409).json({ error: 'This match was scored ball by ball — finish it on the scoring pad.', code: 'SCORE_ONLY_AFTER_BALLS' });
      }
      const typed = (x: any) => ({ runs: x?.runs, wickets: x?.wickets, overs: x?.overs, allOut: x?.all_out });
      const ta = typed(submittedSummary.A), tb = typed(submittedSummary.B);
      const allOut = allOutBySide(partsRes.data ?? [], rulesOf('cricket', match).players, rulesOf('cricket', match).lastManStands);
      const bad = typedScoreRefusal(ta, tb, { overs: rulesOf('cricket', match).overs ?? null, allOut, firstBatting: submittedSummary.first_batting_side });
      if (bad) return res.status(400).json({ error: bad.error, code: 'BAD_SCORE', field: bad.field });
      const byRuns = typedScoreWinner(ta, tb);
      if (byRuns && winnerSide !== byRuns) {
        const who = (await matchSideTexts(match as never))[byRuns]; // E64 final h: a registered team's name, never "Team A"
        return res.status(400).json({ error: `The score says ${who} won.`, code: 'SCORE_WINNER_MISMATCH' });
      }
      if (!byRuns && winnerSide && !soMatch) { // P2C-27: a league set to play a super over names its winner too
        return res.status(400).json({ error: 'Level scores are a tie — no winner.', code: 'SCORE_WINNER_MISMATCH' });
      }
      const side = (x: ReturnType<typeof typed>, s: 'A' | 'B') => {
        const balls = typedOversToBalls(x.overs)!;
        const overs = `${Math.floor(balls / 6)}.${balls % 6}`;
        return { runs: Number(x.runs), wickets: Number(x.wickets), balls, overs, all_out: x.allOut === true || Number(x.wickets) >= allOut[s] };
      };
      const A = side(ta, 'A'), B = side(tb, 'B');
      const firstBatting = submittedSummary.first_batting_side as 'A' | 'B';
      // Only these keys are stored (nothing else sent along is kept).
      for (const k of Object.keys(submittedSummary)) delete submittedSummary[k];
      Object.assign(submittedSummary, {
        score_only: true,
        first_batting_side: firstBatting,
        A: { runs: A.runs, score: A.runs, wickets: A.wickets, balls: A.balls, all_out: A.all_out },
        B: { runs: B.runs, score: B.runs, wickets: B.wickets, balls: B.balls, all_out: B.all_out },
        team_a_score: A.runs, team_b_score: B.runs, team_a_overs: A.overs, team_b_overs: B.overs,
        team_a_wickets: A.wickets, team_b_wickets: B.wickets,
      });
    }
    // BUILD 3.20: a football match that can't end level (drawAllowed: false)
    // is decided on penalties — a level end without a winner is refused.
    {
      const slugNow = normSportSlug(sportRow?.slug);
      const levelNow = Number(canonical?.A?.score ?? 0) === Number(canonical?.B?.score ?? 0);
      // F183: hockey too (it was football only) — a no-draw hockey match goes to a shoot-out.
      if (!walkover && !isBracketMatch && (slugNow === 'football' || slugNow === 'hockey') && rulesOf(slugNow, match).drawAllowed === false && levelNow && !winner_team_id && !winnerSide) {
        return res.status(400).json({ error: slugNow === 'hockey' ? 'This match can’t end level — decide it in a shoot-out.' : 'This match can’t end level — decide it on penalties.', code: 'DRAW_NOT_ALLOWED' });
      }
    }
    if (isBracketMatch && !winner_team_id && (winnerSide === 'A' || winnerSide === 'B')) winner_team_id = (winnerSide === 'A' ? match.team_a_id : match.team_b_id) ?? undefined;
    if (isBracketMatch && !winner_team_id) {
      return res.status(400).json({
        error: 'Bracket matches need a decisive winner — pick the winning team (a bracket can\'t advance on a tie).',
        code: 'BRACKET_NEEDS_WINNER',
      });
    }

    // SC-268: a DECISIVE sport (sports.allows_draw = false — badminton, TT,
    // pickleball, volleyball, tennis, carrom, basketball) can't end without a
    // winner. Draw-capable sports (cricket/chess/football/hockey, allows_draw
    // = true) fall through and may legitimately tie. This GENERALISES + REPLACES
    // the old basketball-specific SC-227 block — basketball is just one
    // allows_draw=false sport. Orthogonal to the bracket guard above (format vs
    // sport), which stays FIRST so a knockout tie reports BRACKET_NEEDS_WINNER.
    // Fires only on a genuine no-winner completion: the live scorer already sets
    // winner_team_id via ruleset.detectWinner for these sports, so the only way
    // here is e.g. an organiser "record result" that left the winner blank.
    // `=== false` (not `!allows_draw`) so it fails OPEN if the column is ever
    // absent — never wrongly blocks a legitimate tie.
    // F-15: a DLS revised target decides a rain-shortened chase. A named winner
    // (the app used to name the side with more runs) must agree with it, or the
    // record, Elo and the result sentence would disagree.
    // Decisions 2026-09-26: an award is the scorer's choice for an unfinished
    // match, so the DLS target does not overrule it (a "decide by DLS" end does
    // come through here and must agree with the target).
    const unfinishedEnd = req.body?.unfinished as UnfinishedEnd | undefined;
    if (!walkover && unfinishedEnd !== 'award' && normSportSlug(sportRow?.slug) === 'cricket' && !cricketSeriesMatch && (canonical?.dls_applied || (match.score_summary as any)?.dls_applied)) {
      const cs: any = { ...(match.score_summary as object ?? {}), ...(canonical ?? {}) };
      const d = dlsWinner({
        aScore: Number(cs?.A?.runs ?? 0),
        bScore: Number(cs?.B?.runs ?? 0),
        tossWinnerSide: cs?.toss_winner_side ?? null,
        tossChoice: match.toss_choice ?? null,
        firstBattingSide: cs?.first_batting_side ?? null,
        dlsTarget: Number(cs?.dls_target ?? 0) || null,
      });
      // F139: a DLS tie is settled by a super over or the tournament's tie-break (checked above).
      const tieSettled = !!d && d.winnerSide === null && (!!superOver || (!!lastSO?.done && !!lastSO.winner) || tieFallback != null);
      if (d && !tieSettled && d.winnerSide !== (winnerSide ?? null)) {
        const who = d.winnerSide ? (await matchSideTexts(match as never))[d.winnerSide] : null; // E64 final h
        return res.status(400).json({
          error: who ? `By the DLS target, ${who} won this match.` : 'By the DLS target, this match is tied.',
          code: 'DLS_WINNER_MISMATCH',
        });
      }
    }
    // Decisions 2026-09-26 (MATCH_CREATE_TEST_5): a cricket match that has
    // started and is not over can't just be "ended" — End used to give it to the
    // side with more runs ("won by 16 runs" with 23 balls and every wicket left).
    // The scorer picks: award it (in a chase, to the defending side; in the first
    // innings, to either side), decide it by DLS (a chase with a target set), or
    // no result (the abandon endpoint, not this one). Same rule as the app
    // (cricketRules.cricketStage). A result posted with its own score (the
    // tournament desk) and walkovers are exempt.
    let awarded = false;
    if (!walkover && !submittedSummary && normSportSlug(sportRow?.slug) === 'cricket' && !cricketSeriesMatch) {
      const cs: any = { ...(match.score_summary as object ?? {}), ...(canonical ?? {}) };
      const facts = (x: any) => ({ runs: Number(x?.runs ?? 0), wickets: Number(x?.wickets ?? 0), balls: Number(x?.balls ?? 0), declared: x?.declared === true });
      const a = facts(cs?.A);
      const b = facts(cs?.B);
      if (a.balls + b.balls + a.runs + b.runs + a.wickets + b.wickets > 0) {
        const chaser = chasingSide(cs?.toss_winner_side ?? null, match.toss_choice ?? null, cs?.first_batting_side ?? null);
        const firstSide: 'A' | 'B' = chaser === 'A' ? 'B' : 'A';
        const allOut = allOutBySide(partsRes.data ?? [], rulesOf('cricket', match).players, rulesOf('cricket', match).lastManStands); // BUILD 3.2
        const dlsTarget = cs?.dls_applied ? Number(cs?.dls_target ?? 0) || null : null;
        const stage = cricketStage({
          first: firstSide === 'A' ? a : b,
          chase: firstSide === 'A' ? b : a,
          overs: rulesOf('cricket', match).overs ?? null, // BUILD 2.3: the match's rules
          firstAllOut: allOut[firstSide],
          chaseAllOut: allOut[firstSide === 'A' ? 'B' : 'A'],
          dlsTarget,
          chaseBalls: dlsTarget ? chaseBalls(rulesOf('cricket', match).overs ?? null, cs) : null, // D-31: a DLS target cuts the chase
        });
        if (stage !== 'over') {
          if (unfinishedEnd !== 'award' && unfinishedEnd !== 'dls') {
            return res.status(400).json({
              error: stage === 'chase'
                ? 'The chase isn’t over. Award the match to the defending side, decide it by DLS, or record no result.'
                : 'The first innings isn’t over. Award the match to a side, or record no result.',
              code: 'MATCH_NOT_OVER',
              stage,
            });
          }
          if (unfinishedEnd === 'dls' && (stage !== 'chase' || !dlsTarget)) {
            return res.status(400).json({ error: 'Set a DLS target first — the DLS calculator on the scoring pad.', code: 'DLS_TARGET_REQUIRED' });
          }
          if (unfinishedEnd === 'award' && !awardAllowed(stage, winnerSide, firstSide)) {
            return res.status(400).json({
              error: stage === 'chase' ? 'An unfinished chase can only be awarded to the side defending the total.' : 'Name the side the match is awarded to.',
              code: 'AWARD_WRONG_SIDE',
            });
          }
          awarded = unfinishedEnd === 'award';
        }
      }
    }
    // F-17: a chess game ends with a result. With none recorded (no result
    // event, no winner named, no explicit draw) the completion used to go
    // through and store a draw nobody had entered. Walkovers are exempt.
    if (!winnerSide && !is_draw && !walkover && normSportSlug(sportRow?.slug) === 'chess'
      && !(canonical?.tie && (canonical.tie as { decided?: unknown }).decided) // Stage 12 · CH5: a team match is decided by its boards
      && !['White wins', 'Black wins', 'Draw'].includes(String(canonical?.chess?.result ?? ''))) {
      return res.status(400).json({
        error: 'Record the result first: White wins, Black wins or a draw.',
        code: 'CHESS_RESULT_REQUIRED',
      });
    }
    // N-R7-S21: a team chess match is played on every board — its game points count in the
    // table's tie-breaks — so it can't be ended while a board has no result (3–0 with board 4
    // live ended the match and board 4 could never be recorded).
    if (!walkover && normSportSlug(sportRow?.slug) === 'chess' && match.status !== 'completed') {
      const left = chessBoardsLeft(tieSpecOf('chess', rulesOf('chess', match as never)), canonical as never);
      if (left) return res.status(409).json({ error: `Every board is played: ${left.played} of ${left.boards} have a result.`, code: 'BOARDS_NOT_FINISHED' });
    }
    // Stage 11 · PB9 / PB3: a timed match level at the buzzer under a "stays
    // level" rule, or a team tie its win rule calls a draw, is a draw the
    // rules allow — in any sport (a knockout fixture was refused above).
    const drawByRules = canonical?.timed_level === true || canonical?.tie?.decided === 'draw';
    if (!winnerSide && !drawByRules) {
      if (sportRow?.allows_draw === false) {
        // F-24: the old wording was "This sport can't end level", which a scorer
        // read at 2–1 in points — nothing was level. The condition is not "the
        // scores are equal", it is "no winner has been decided yet", and saying
        // "level" made the refusal contradict the score on the screen behind it.
        return res.status(400).json({
          error: "No side has won this match yet — keep scoring until someone does, or name the winning team.",
          code: 'NEEDS_DECISIVE_WINNER',
        });
      }
    }

    // F-R1-23 / F-R1-27 (R1 · RL-034): a result recorded at the venue desk (the offline hub) that names a winner the
    // ball-by-ball already on the server contradicts (the umpire's phone sent the play, then died before End match) is
    // refused and held for an organiser — nothing recorded either way — as a QR hand-off's result already was (SC-433).
    // The hub reports it as "needs a decision"; the organiser settles it under Results to decide.
    if (!system && !walkover && req.body?.desk === true) {
      const claimed = typeof winner_team_id === 'string' && winner_team_id ? winner_team_id : null;
      const so = req.body?.shootout && typeof req.body.shootout === 'object' ? req.body.shootout as { A: number; B: number } : null;
      const pre = await checkResultBeforeRecording(String(id), claimed, so);
      if (pre.disagrees) {
        return res.status(409).json({
          // the desk is the organiser: point at where it's decided
          error: 'This result does not match the ball-by-ball already on the server. Nothing was recorded — decide it on the tournament page, under Results to decide.',
          code: 'RESULT_DISPUTED',
          recorded_side: pre.recordedSide,
          derived_side: pre.derivedSide,
        });
      }
    }
    timer.mark('guards');
    // E64 final F-36 (Dipak's decision 36 change, 1 Dec 2026): a result typed at the venue hub (`desk`) for a
    // tournament fixture where a side is below the fewest players (its line-up, or with none its squad) goes in only
    // once the organiser confirms it (`confirm_short_squad: true`), and that is logged on the match. Without it:
    // 409 SHORT_SQUAD_CONFIRM naming the team and the counts — an older app that can't confirm is told to use the
    // latest one. A walkover isn't a typed result.
    // L3 FA-S1 (lead's choice, 1 Dec 2026): every typed result a newer app sends with check_short_squad (Match detail's
    // "Enter the score", a typed score) follows the same rule; a request without it (an older app, another caller)
    // goes in as before.
    let shortConfirmed: Awaited<ReturnType<typeof shortSidesForResult>> = null;
    if (!system && !walkover && (req.body?.desk === true || req.body?.check_short_squad === true)) {
      const gate = await shortSquadGate(match as never, userId, req.body);
      if (gate && 'refuse' in gate) return res.status(gate.refuse.status).json(gate.refuse.body);
      if (gate) shortConfirmed = gate.short;
    }
    // Participants grouped by team side (read above, with the lease).
    // Audit #6: only players who agreed to play have their record changed (the
    // creator, the creator's teammates, anyone who said "In"; a tournament
    // fixture's whole line-up). Others stay in the line-up, unrated.
    const participants = partsRes.data ? await consentedParticipants(match as any, partsRes.data as any[]) : partsRes.data;
    const now = new Date().toISOString();
    const ratingHistoryRows: Array<{ user_id: string; sport_id: string; match_id: string; old_rating: number; new_rating: number; delta: number }> = [];
    let allPlayerIds: string[] = [];

    // Ranked matches must have a real lineup before they can close — otherwise
    // the ELO impact would be meaningless (a side with no registered player would
    // be rated against the 1200 avgRating fallback below = phantom-rating farming).
    // SC-74: the check was originally ">=2 per side", which assumed TEAM sports
    // and permanently blocked legitimate 1v1/singles ranked play (chess, carrom,
    // and singles tennis/badminton/table-tennis/pickleball) from ever completing.
    // The protection that actually matters is "no EMPTY side" — each side must
    // have at least ONE registered participant. match_participants only ever holds
    // real user_ids (guests ride in event payloads as guest:<id> and never enter
    // this table), and ranked guest scoring is already rejected at createEvent, so
    // ">=1 registered per side" keeps the anti-phantom guarantee while allowing
    // 1v1. Casual matches have no such requirement.
    // SC-254: a walkover is exempt from the lineup requirement — a forfeited
    // match has no lineup by definition; it just records the winner + advances.
    // N-R3-1 (launch test plan, found on the phone): a result the organiser records at the venue desk
    // (the offline hub, `desk: true`) is the organiser's record, as the fixture editor's is — nobody can set a
    // line-up at a desk with no signal, so it was refused. With no line-up it moves nobody's rating.
    let deskNoRoster = false;
    if (match.is_ranked && !unplayed) {
      const aCount = (participants ?? []).filter((p) => p.team_side === 'A').length;
      const bCount = (participants ?? []).filter((p) => p.team_side === 'B').length;
      if ((aCount < 1 || bCount < 1) && req.body?.desk === true && match.tournament_id
          && await isTournamentOrganiser(match.tournament_id, userId).catch(() => false)) {
        deskNoRoster = true;
      } else if (aCount < 1 || bCount < 1) {
        const lined = (partsRes.data ?? []) as Array<{ team_side: string }>;
        if (lined.some((p) => p.team_side === 'A') && lined.some((p) => p.team_side === 'B')) {
          return res.status(400).json({ error: 'Nobody on one side has said they’re playing yet. A ranked result needs at least one player a side who tapped “In”.', code: 'SIDE_NOT_CONFIRMED' });
        }
        return res.status(400).json({ error: 'Ranked matches need at least one registered player on each side. Set the line-up first.' });
      }
    }

    // Audit D3 v2: every check passed — the correction's walk-back now (claimed once: a second End finds it taken)
    if (correctionFinish) {
      const walked = await walkBackForCorrection(id, match as Record<string, any>, correctionFence);
      if (walked === 'busy') return res.status(409).json({ error: 'This correction is being finished already.', code: 'CORRECTION_BUSY' });
      // Board audit round 2 (the A2 race): a round was paired (or re-paired, or the knockout drawn) after the gate read and
      // before this save began: nothing was written — the organiser is shown it now, as at the gate.
      if (walked === 'paired') {
        const now = await correctionImpactOf(match as never);
        return res.status(409).json({ error: now?.lines.join(' ') ?? 'A later round was just paired. Check it, then finish the correction again.', code: 'LATER_ROUNDS_PAIRED', impact: now, at: 'save' });
      }
    }
    // ── SC-126: compute ELO + stat deltas in JS (E1-verified math, UNCHANGED),
    // then persist the core (profiles + rating_history + status) in ONE atomic
    // transaction via finalize_match (migration 051). ELO runs only for ranked
    // matches with a roster; casual matches just get status→completed.
    // SC-254: a walkover skips ALL attribution — no ELO/mp/W-L (allPlayerIds stays
    // empty, so the win-coins/streaks block and rating_change notifications below
    // are naturally skipped too). A forfeit is not a played game.
    const corePayloadProfiles: Array<Record<string, any>> = [];
    // N-SPP1-CHS-4 (launch test plan): the result a record and rating count. A drawn knockout
    // chess game decided by Armageddon or the organiser was a DRAW (FIDE rates the game by its own
    // result); the tie-break only says who goes through, which the bracket still gets.
    const ratedSide: 'A' | 'B' | null = chessTiebreak ? null : winnerSide;
    if (match.is_ranked && !unplayed && !deskNoRoster && participants && participants.length > 0) {
      const teamA = participants.filter((p) => p.team_side === 'A').map((p) => p.user_id);
      const teamB = participants.filter((p) => p.team_side === 'B').map((p) => p.user_id);
      allPlayerIds = [...teamA, ...teamB];

      let outcome: 1 | 0 | 0.5 = 0.5;
      if (ratedSide) outcome = ratedSide === 'A' ? 1 : 0;

      const { data: existingProfiles } = await supabase
        .from('user_sport_profiles')
        .select('user_id, rating, matches_played, wins, losses, draws')
        .eq('sport_id', match.sport_id)
        .in('user_id', allPlayerIds);
      const profileMap = new Map<string, { rating: number; matches_played: number; wins: number; losses: number; draws: number }>();
      for (const p of existingProfiles || []) profileMap.set(p.user_id, p);
      // Missing profiles default to a fresh 1200/0 baseline — identical to the old
      // insert-then-read path, so the ELO numbers are unchanged.
      const getProfile = (uid: string) =>
        profileMap.get(uid) ?? { rating: 1200, matches_played: 0, wins: 0, losses: 0, draws: 0 };
      const avgRating = (ids: string[]) =>
        (ids.length === 0 ? 1200 : ids.reduce((s, uid) => s + getProfile(uid).rating, 0) / ids.length);
      const avgMatches = (ids: string[]) =>
        (ids.length === 0 ? 0 : Math.floor(ids.reduce((s, uid) => s + getProfile(uid).matches_played, 0) / ids.length));

      const [resultA, resultB] = calculateElo(
        { rating: avgRating(teamA), matchesPlayed: avgMatches(teamA) },
        { rating: avgRating(teamB), matchesPlayed: avgMatches(teamB) },
        outcome,
      );

      for (const uid of allPlayerIds) {
        const profile = getProfile(uid);
        const isTeamA = teamA.includes(uid);
        const result = isTeamA ? resultA : resultB;
        const oldRating = profile.rating;
        const clampedRating = Math.max(100, Math.round((oldRating + result.delta) * 100) / 100);
        const isWinner = ratedSide ? (isTeamA ? outcome === 1 : outcome === 0) : false;
        const isLoser = ratedSide ? (isTeamA ? outcome === 0 : outcome === 1) : false;
        corePayloadProfiles.push({
          user_id: uid,
          sport_id: match.sport_id,
          // Absolute values — read by the pre-054 finalize_match (and the JS fallback).
          rating: clampedRating,
          matches_played: profile.matches_played + 1,
          wins: profile.wins + (isWinner ? 1 : 0),
          losses: profile.losses + (isLoser ? 1 : 0),
          draws: profile.draws + (!ratedSide ? 1 : 0),
          // SC-131 deltas — read by finalize_match (mig 054), applied ADDITIVELY so
          // concurrent completions of a player's different matches don't lose an update.
          // Both shapes travel together, so the JS is drop-in with either function version.
          rating_delta: Math.round(result.delta * 100) / 100,
          win_inc: isWinner ? 1 : 0,
          loss_inc: isLoser ? 1 : 0,
          draw_inc: !ratedSide ? 1 : 0,
        });
        ratingHistoryRows.push({
          user_id: uid,
          sport_id: match.sport_id,
          match_id: id,
          old_rating: oldRating,
          new_rating: clampedRating,
          delta: Math.round((clampedRating - oldRating) * 100) / 100,
        });
      }
    }

    timer.mark('elo');
    // ── SC-283: CASUAL participation attribution (matches_played + W/L/D count
    // for casual too — the field is matches_played, not ranked_matches_played;
    // the person DID play). Rating/coins stay RANKED-ONLY (below).
    //   Anti-farm: participants.length >= 2. match_participants rows are ALWAYS
    //   real user_ids (a free-text "opponent" name contributes no participant),
    //   so solo-vs-phantom = 1 participant = no-op → solo-farming is structurally
    //   dead, and casual attribution naturally scopes to real pickups.
    //   Mechanism: reuse finalize_match's ATOMIC per-player FOR-UPDATE path with
    //   rating_delta:0 (rating unchanged). finalize_match unconditionally writes
    //   one rating_history row per profile, so we DELETE the delta-0 rows right
    //   after (casual isn't rated — a rating_history row would pollute the ranked
    //   trajectory + SC-275 advanced-stats, which reads rating_history as the
    //   ranked universe). No migration.
    let casualAttribution = false;
    if (!match.is_ranked && !unplayed && participants && participants.length >= 2) {
      casualAttribution = true;
      allPlayerIds = participants.map((p) => p.user_id);
      // Winner by SIDE — casual/free-text matches have no winner_team_id, so the
      // result is score-derived (computed early; recomputeSummary is idempotent).
      let casualWinnerSide: 'A' | 'B' | null = null;
      try {
        const ss = canonical as Record<string, any> | null;
        const aS = Number(ss?.A?.score ?? ss?.A?.runs ?? 0);
        const bS = Number(ss?.B?.score ?? ss?.B?.runs ?? 0);
        casualWinnerSide = aS > bS ? 'A' : bS > aS ? 'B' : null;
        if (winnerSide) casualWinnerSide = ratedSide; // N-SPP1-CHS-4: a tie-break's winner played a draw
      } catch { /* no scores → draw */ }
      for (const p of participants) {
        const isWin = casualWinnerSide != null && p.team_side === casualWinnerSide;
        const isLoss = casualWinnerSide != null && p.team_side !== casualWinnerSide;
        corePayloadProfiles.push({
          user_id: p.user_id,
          sport_id: match.sport_id,
          rating_delta: 0, // no rating movement — casual isn't rated
          win_inc: isWin ? 1 : 0,
          loss_inc: isLoss ? 1 : 0,
          draw_inc: casualWinnerSide == null ? 1 : 0,
        });
      }
    }

    timer.mark('casual');
    // ── ATOMIC CORE (finalize_match, migration 051): profiles + rating_history +
    // status→completed in ONE transaction. Any failure → full rollback (match stays
    // not-completed, retryable); the in-txn status CAS blocks the double-apply.
    // Falls back to the sequential path until 051 is applied (deploy-order dependency).
    const p_results = {
      winner_team_id: winner_team_id || null,
      now,
      profiles: corePayloadProfiles,
      rating_history: ratingHistoryRows,
    };
    let updatedMatch: any = null;
    const fin = await supabase.rpc('finalize_match', { p_match_id: id, p_results });
    if (fin.error && fin.error.code === 'PGRST202') {
      // Pre-migration fallback: same values, sequential (NOT atomic — 051 closes this).
      for (const pr of corePayloadProfiles) {
        await supabase
          .from('user_sport_profiles')
          .upsert({ ...pr, last_match_at: now, updated_at: now }, { onConflict: 'user_id,sport_id' });
      }
      if (ratingHistoryRows.length > 0) {
        const { error: rhErr } = await supabase.from('rating_history').insert(ratingHistoryRows);
        if (rhErr) console.error('rating_history insert failed:', rhErr.message);
      }
      // result_type and any submitted score_summary are applied further down, in
      // the single patch that runs on BOTH this fallback and the finalize_match
      // path — writing them here would only ever reach the fallback.
      const { data: um, error: updateErr } = await supabase
        .from('matches')
        .update({ status: 'completed', winner_team_id: winner_team_id || null, updated_at: now })
        .eq('id', id)
        .select('*')
        .single();
      if (updateErr) return res.status(500).json({ error: sanitizeError(updateErr) });
      updatedMatch = um;
    } else if (fin.error) {
      return res.status(500).json({ error: sanitizeError(fin.error) });
    } else {
      const out = fin.data as { applied?: boolean; voided?: boolean; match?: any } | null;
      // 185 (voided-live gaps, Dipak 8 Dec 2026): voided while this completion was on its way — the check above
      // read the match before the void landed. finalize_match applied nothing (no rating, record or result notice).
      if (out && out.applied === false && out.voided) {
        return res.status(409).json({ error: 'This match was voided. Restore it before recording a result.', code: 'MATCH_VOIDED' });
      }
      if (out && out.applied === false) {
        // N-R7-S119 (hub auto-send, 8 Nov): a replay-safe request that LOST the in-txn
        // status CAS to another copy of itself is a replay too — answer it like the
        // early SC-421 path (200 already_completed; F119: a different result is a dispute),
        // not with a 400 the hub reads as "not accepted". Nothing was applied twice.
        if (idempotent && out.match) {
          const won = (out.match as { winner_team_id?: string | null }).winner_team_id ?? null;
          if (won !== (winner_team_id || null)) {
            return res.status(409).json({
              error: 'This match already has a different result on the server. Nothing was changed — an organiser needs to decide.',
              code: 'RESULT_DISPUTED',
            });
          }
          return res.json({ match: out.match, already_completed: true });
        }
        return res.status(400).json({ error: 'Match already completed' });
      }
      updatedMatch = out?.match ?? null;
    }

    timer.mark('finalize');
    // E64 final F-36: the organiser's confirmation, on the match's log (new rows only; best-effort — the result is in).
    if (shortConfirmed) {
      try {
        const { data: me } = await supabase.from('users').select('name, username').eq('id', userId).maybeSingle();
        const who = (me as { name?: string | null; username?: string | null } | null)?.name || (me as { username?: string | null } | null)?.username || 'the organiser';
        const { error: logErr } = await supabase.from('match_event_audit').insert({
          event_id: null, match_id: id, changed_by: userId, action: 'edit',
          old_payload: { __note: 'short_squad_confirmed' },
          new_payload: { text: shortSquadLogLine(shortConfirmed.short, who), min_players: shortConfirmed.min, short: shortConfirmed.short },
        });
        if (logErr) console.warn('[F-36] short-squad confirmation not logged:', logErr.message); // eslint-disable-line no-console
      } catch (logErr) {
        console.warn('[F-36] short-squad confirmation not logged:', String(logErr)); // eslint-disable-line no-console
      }
    }
    // BUILD 3.71: a ranked one-a-side chess game also moves both players' rating
    // in its time control (blitz, rapid, …) — beside the overall rating above.
    if (match.is_ranked && !unplayed && normSportSlug(sportRow?.slug) === 'chess' && participants) {
      const white = participants.filter((p) => p.team_side === 'A');
      const black = participants.filter((p) => p.team_side === 'B');
      if (white.length === 1 && black.length === 1) {
        try {
          await recordChessTc(match as { id: string; rules?: unknown; format?: string | null; overs?: number | null }, white[0]!.user_id, black[0]!.user_id, ratedSide ?? null);
        } catch (tcErr) {
          console.warn('[3.71] time-control rating failed:', String(tcErr)); // eslint-disable-line no-console
        }
      }
    }
    // SC-283: casual isn't rated — remove the delta-0 rating_history rows
    // finalize_match wrote for a casual match, so casual never pollutes the
    // rating trajectory or the ranked analytics (SC-275 reads rating_history as
    // the ranked-match universe). Scoped by match_id — a casual match has no
    // legit rating_history, so this only removes our own delta-0 rows. Runs
    // beside the result patch below, before the response: it keeps data clean.
    const rhCleanup = casualAttribution
      ? Promise.resolve(supabase.from('rating_history').delete().eq('match_id', id)).then(({ error: rhDelErr }) => {
        if (rhDelErr) console.warn('[SC-283] casual rating_history cleanup failed:', rhDelErr.message); // eslint-disable-line no-console
      })
      : Promise.resolve();
    // Recompute the canonical summary from the event log, then derive the winner
    // BY SIDE and a human result string from the canonical per-side `score`.
    // The old code read seeded keys (ss.team_a_score/…) that the live scorer
    // never writes → "Match Draw" for app-scored matches (A5-007); and it relied
    // on winner_team_id, which is null for free-text-team matches → no winner
    // recorded even with a clear winner (L-001/L-002). winner_side fixes both.
    let resultForNotice: string | null = null;
    try {
      // SC-343: normalize (Table Tennis is 'table-tennis' in the DB but the
      // setSports list uses 'tabletennis'). Currently harmless — the set-sports and
      // generic branches emit identical text — but normalizing keeps it correct if
      // that copy ever diverges.
      const slug = normSportSlug(sportRow?.slug);
      // SC-441 (M1): the local setSports list moved into utils/matchResult with
      // the rest of the derivation, so there is one list rather than two.
      const ss = { ...((canonical ?? updatedMatch?.score_summary ?? {}) as Record<string, any>) };
      // SC-376: fold in a score submitted with the result. Merged BEFORE the
      // result text is derived below, so "won by N runs" reflects the numbers
      // actually recorded. recomputeSummary returns the stored summary
      // untouched when there are no scoring events, so a live-scored innings
      // always wins over anything posted alongside the result.
      if (submittedSummary) {
        // board audit round 2: a failed count is never "nothing scored" (a typed score written over the pad's play) — and,
        // the match being completed already, the rest of this patch (result text, result type) still goes on
        const { count: scoredEvents, error: scoredErr } = await supabase
          .from('match_events')
          .select('id', { count: 'exact', head: true })
          .eq('match_id', id);
        if (!scoredErr && !scoredEvents) {
          Object.assign(ss, submittedSummary);
          // AD-58: a newly typed score replaces any rulebook record of an earlier result (recorded again below if it is one)
          if (!('played_games' in submittedSummary)) { delete ss.played_games; delete ss.rulebook_games; }
        }
      }
      // Audit #81/#87: a match between registered teams stores no names (they're
      // attached when read), so its result read "Team A won by walkover".
      const regNames = (!match.team_a_name || !match.team_b_name) && (match.team_a_id || match.team_b_id)
        ? new Map((((await supabase.from('teams').select('id, name').in('id', [match.team_a_id, match.team_b_id].filter(Boolean) as string[])).data ?? []) as Array<{ id: string; name: string }>).map((t) => [t.id, t.name]))
        : new Map<string, string>();
      // E64 final h: a side with no name at all is not "Team A" (UNNAMED_SIDE).
      const aName = match.team_a_name ?? (match.team_a_id ? regNames.get(match.team_a_id) : null) ?? UNNAMED_SIDE.A;
      const bName = match.team_b_name ?? (match.team_b_id ? regNames.get(match.team_b_id) : null) ?? UNNAMED_SIDE.B;
      // SC-376: read the FLAT keys too, in the same order as the canonical
      // comparator in utils/standings. The live scorer writes the nested shape,
      // but a result submitted with the score uses the flat one — reading only
      // the nested keys rendered every such match as "won 0-0" while the
      // standings, which do consult the flat keys, showed the real difference.
      // N-INV1-R2-1: a cricket series is scored in games won — not the runs of its last game
      // (a drawn series was given to whoever made more runs in game 3).
      const seriesGames = cricketSeriesMatch ? (ss as { tie?: { series?: boolean; rubbersA?: number; rubbersB?: number } }).tie : null;
      const aScore = seriesGames?.series ? Number(seriesGames.rubbersA ?? 0) : Number(ss?.team_a_score ?? ss?.A?.score ?? ss?.A?.runs ?? 0);
      const bScore = seriesGames?.series ? Number(seriesGames.rubbersB ?? 0) : Number(ss?.team_b_score ?? ss?.B?.score ?? ss?.B?.runs ?? 0);

      // SC-441 (M1): derived in ONE place now. This block used to build the
      // sentence inline with NO wickets branch — for cricket it was always
      // `won by ${hi - lo} runs`, which is the margin for DEFENDING a total, not
      // for chasing one. The app's result screen had the correct toss-aware
      // logic and the server had the authority; deriveResultText is the good
      // logic moved to the authority, so every surface can read one persisted
      // sentence instead of inventing its own.
      //
      // The explicit winner is passed in rather than applied first, so it can no
      // longer force a winner onto level scores — that is what produced
      // "WINNER T70450 · won by 0 runs" on a 0/0 vs 0/0 match.
      // Phase 3: the side named by team id OR winner_side (singles have no teams).
      const explicitWinner: 'A' | 'B' | null = winnerSide;
      const { text: resultText, winnerSide: derivedSide } = deriveResultText({
        sport: slug,
        teamAName: aName,
        teamBName: bName,
        aScore,
        bScore,
        aWickets: Number(ss?.A?.wickets ?? 0),
        bWickets: Number(ss?.B?.wickets ?? 0),
        // A6: "won by N wickets" counts wickets in hand against the side's line-up.
        aAllOut: allOutBySide((partsRes.data ?? []) as never, rulesOf('cricket', match).players, rulesOf('cricket', match).lastManStands).A, // BUILD 3.2 · audit #6: the whole line-up
        bAllOut: allOutBySide((partsRes.data ?? []) as never, rulesOf('cricket', match).players, rulesOf('cricket', match).lastManStands).B,
        tossWinnerSide: (ss?.toss_winner_side as 'A' | 'B' | undefined) ?? null,
        // SC-442: read directly, NOT through a cast. This line was
        // `(match as { toss_choice?: string | null }).toss_choice` and the
        // column was not in the select above, so it was silently undefined and
        // every chase reported "won by N runs". The assertion is what hid it —
        // it told the compiler the field existed instead of asking whether it
        // did. Four layers of this bug were found one at a time; this was the
        // last, and the only one a type could have caught for free.
        tossChoice: match.toss_choice ?? null,
        explicitWinner,
        // F-15: who chased without a toss, and a DLS revised target.
        firstBattingSide: (ss?.first_batting_side as 'A' | 'B' | undefined) ?? null,
        // E64 (L3 review): a walkover / retirement / default names its winner — DLS doesn't decide it.
        dlsTarget: !walkover && ss?.dls_applied ? Number(ss?.dls_target ?? 0) || null : null,
        // N-R7-S128: a one-set volleyball match's sentence gives the set.
        setScores: Array.isArray(ss?.A?.sets) && Array.isArray(ss?.B?.sets) ? { A: (ss.A.sets as unknown[]).map(Number), B: (ss.B.sets as unknown[]).map(Number) } : null,
      });

      ss.result = resultText;
      // Stage 15 follow-up: a series reads by its games — "Kings won the series 2–1".
      const sTie = (ss as { tie?: { series?: boolean; settled?: unknown; rubbersA?: number; rubbersB?: number } }).tie;
      const seriesLevel = cricketSeriesMatch && sTie?.settled === 'draw'; // N-INV1-R2-1
      const seriesSide = cricketSeriesMatch && sTie ? explicitWinner ?? (seriesLevel ? null : derivedSide) : null;
      const games = sTie ? `${Math.max(sTie.rubbersA ?? 0, sTie.rubbersB ?? 0)}–${Math.min(sTie.rubbersA ?? 0, sTie.rubbersB ?? 0)}` : '';
      if (seriesSide) {
        const w = seriesSide === 'A' ? aName : bName;
        // A level series sends a side through only in a knockout, on the organiser's word.
        ss.result = seriesLevel ? `${w} go through — the series ended level ${games}` : `${w} won the series ${games}`;
      } else if (seriesLevel) {
        ss.result = `Series drawn ${games}`;
      }
      ss.winner_side = seriesSide ?? derivedSide;
      resultForNotice = resultText;
      // A2: "Lions won 2–2 (4–3 pens)", and the shootout kept with the score.
      if (shootoutScore && derivedSide) {
        ss.shootout = shootoutScore;
        ss.result = shootoutResultText({
          sport: slug,
          winnerName: derivedSide === 'A' ? aName : bName,
          goals: { A: aScore, B: bScore },
          shootout: shootoutScore,
        });
        resultForNotice = ss.result;
      }
      // BUILD 3.9: "Lions won the super over (14–9)" — the match itself tied.
      // Gap 9: decided by a super over played ball by ball, or by the fallback.
      if (!superOverScore && derivedSide && lastSO?.done && lastSO.winner === derivedSide && soMatch && slug === 'cricket') {
        ss.result = superOverPlayedText(derivedSide === 'A' ? aName : bName, lastSO);
      }
      // N-R7-49: a tied knockout typed in (no balls, no super-over score) — the organiser
      // named who won the super over; say so, as the sheet's preview did ("Tigers won").
      if (!superOverScore && !tieFallback && !lastSO && derivedSide && soMatch && slug === 'cricket'
        && (ss as { score_only?: boolean }).score_only === true && aScore === bScore) {
        ss.result = `Tied · ${derivedSide === 'A' ? aName : bName} won the super over`;
        resultForNotice = ss.result;
        // P2C-27: in a league the table gives it the super-over win / loss points (decidedByTieBreak reads this)
        if (leagueSO) ss.tie_decided_by = 'super_over';
      }
      if (tieFallback && derivedSide && isBracketMatch && slug === 'cricket') {
        ss.tie_decided_by = tieFallback;
        ss.result = tieFallbackText(derivedSide === 'A' ? aName : bName, tieFallback as TieFallback, fallbackBoundaries ?? undefined);
      }
      if (superOverScore && derivedSide) {
        ss.super_over = superOverScore;
        ss.result = superOverResultText(derivedSide === 'A' ? aName : bName, superOverScore);
        resultForNotice = ss.result;
      }
      // BUILD 1.5: "Magnus won on tie-break" — the game itself was a draw.
      if (chessTiebreak && derivedSide) {
        // BUILD 3.69: how it was decided, and the line that says so.
        const method = tbMethod === 'armageddon' || tbMethod === 'organiser' ? tbMethod : null;
        ss.chess_tiebreak = { winner_side: derivedSide, ...(method ? { method } : {}), ...(method === 'armageddon' ? { armageddon: tbArmageddon, white: tbWhite } : {}) };
        // N-R7-150: the final and the third-place game say what was won, not 'goes through'.
        const { data: koRow } = await supabase.from('matches').select('third_place, next_match_id').eq('id', match.id).maybeSingle();
        const koStage = (koRow as { third_place?: boolean } | null)?.third_place ? 'third_place' as const : koRow && !(koRow as { next_match_id?: string | null }).next_match_id ? 'final' as const : null;
        ss.result = chessTiebreakText(derivedSide === 'A' ? aName : bName, method, method === 'armageddon' ? (tbArmageddon as 'white' | 'black' | 'draw') : null, koStage);
        resultForNotice = ss.result;
      }
      // Decision 2026-09-26: an awarded result names the winner with no margin —
      // the chase never finished, so a runs gap is a number nobody earned.
      if (awarded && derivedSide) {
        ss.awarded = true;
        ss.result = `${derivedSide === 'A' ? aName : bName} won (awarded)`;
        resultForNotice = ss.result;
      }
      // SC-254: mark a walkover so it's distinguishable from a genuine 0-0 played
      // result, and override the score-derived text ("… won by 0 runs") with the
      // forfeit label. winner_team_id is always present on a walkover → winnerSide
      // is set here.
      // AD-58: only a retirement or a default carries a pickleball rulebook record (a corrected result drops it).
      if (!(retired || defaulted)) { delete ss.played_games; delete ss.rulebook_games; }
      if (defaulted && derivedSide) {
        // Stage 9 · T9: the score at the default stays; the result says who was defaulted.
        const dSide: 'A' | 'B' = sideDefault ? defaultedSideIn! : defaultedTeamId === match.team_a_id ? 'A' : 'B';
        const dName = dSide === 'A' ? aName : bName;
        ss.defaulted = { team_id: sideDefault ? null : defaultedTeamId, side: dSide, ...(walkover_reason ? { reason: String(walkover_reason).slice(0, 200) } : {}) };
        ss.result = `${derivedSide === 'A' ? aName : bName} won (${dName} ${conductWords(slug).outPast})`; // tennis defaulted; DQ / forfeit elsewhere
        resultForNotice = ss.result;
        Object.assign(ss, withPickleballRulebookGames(slug, rulesOf(slug, match), ss, derivedSide, 'defaulted')); // AD-58: USA Pickleball 22.K (11–0, 11–0)
      } else if (retired && derivedSide) {
        // Badminton gap 6: the score at retirement stays; the result says who retired.
        const rSide: 'A' | 'B' = sideRetire ? retiredSideIn! : retiredTeamId === match.team_a_id ? 'A' : 'B';
        const rName = rSide === 'A' ? aName : bName;
        ss.retired = { team_id: (rSide === 'A' ? match.team_a_id : match.team_b_id) ?? null, side: rSide, ...(walkover_reason ? { reason: String(walkover_reason).slice(0, 200) } : {}) };
        ss.result = `${derivedSide === 'A' ? aName : bName} won (${rName} retired)`;
        Object.assign(ss, withRetirementSets(slug, rulesOf(slug, match), ss, derivedSide)); // Q52 + Q65: volleyball 2–2 → 3–2 (FIVB)
        Object.assign(ss, withPickleballRulebookGames(slug, rulesOf(slug, match), ss, derivedSide, 'retired')); // AD-58: USA Pickleball 23.A.4
        resultForNotice = ss.result;
      } else if (walkover && derivedSide) {
        ss.walkover = true;
        if (walkover_reason) ss.walkover_reason = String(walkover_reason).slice(0, 200);
        const wName = derivedSide === 'A' ? aName : bName;
        // BUILD 3.21: a football walkover goes down as 3–0 / 5–0.
        Object.assign(ss, withWalkoverScore(slug, rulesOf(slug, match), ss, derivedSide, await tournamentSettingsOf(match.tournament_id as string | null))); // BUILD 4.8
        const wo = ss.walkover_score as Record<string, number> | undefined;
        ss.result = wo ? `${wName} won by walkover (${wo[derivedSide]}–0)` : `${wName} won by walkover`;
      }
      // Audit #81/#82: the push says exactly what is stored — a series, a super
      // over played ball by ball, a tie-break fallback, a walkover — never an
      // earlier draft of the sentence.
      resultForNotice = typeof ss.result === 'string' && ss.result ? ss.result : resultForNotice;
      // Audit #56 (with #6): whose record this result changed — so voiding it
      // later takes back exactly that, no more (only players who agreed count).
      ss.attributed_user_ids = [...allPlayerIds];
      const patch: Record<string, any> = { score_summary: ss };
      // Backfill winner_team_id when the client didn't send it but a real team
      // maps to the winning side. Free-text matches keep null team ids (winner
      // is recorded via winner_side only).
      if (!winner_team_id && derivedSide) {
        const wid = derivedSide === 'A' ? match.team_a_id : match.team_b_id;
        if (wid) patch.winner_team_id = wid;
      }
      // SC-373: record HOW the match was decided, so a draw is a fact of its own
      // rather than the absence of a winner. Written HERE because completion
      // itself goes through the finalize_match RPC, which knows nothing about
      // this column — putting it on the JS update beside that RPC reached only
      // the pre-migration fallback, i.e. never in production.
      // Phase 3: decisive when a SIDE won — a singles or free-text win has no
      // team id, and keying on one recorded every such win as a draw.
      patch.result_type = defaulted ? 'default' : retired ? 'retired' : walkover ? 'walkover' : ((winner_team_id || patch.winner_team_id || derivedSide) ? 'decisive' : 'draw');
      // SC-415: stamp when the match was ACTUALLY completed. The activity heatmap
      // used to bucket by scheduled_at, so a match completed on a different day
      // from its slot landed on the wrong day — or vanished entirely when the
      // slot was in the future (proven: match 9069effe, scheduled 04 Aug,
      // completed 03 Aug, absent from the heatmap while every other surface had
      // it). Written in THIS patch for the same reason result_type is: completion
      // goes through the finalize_match RPC, and anything added to the JS update
      // beside that RPC only ever reaches the pre-migration fallback.
      patch.completed_at = new Date().toISOString();
      await supabase.from('matches').update(patch).eq('id', id);
    } catch { /* best effort */ }

    await rhCleanup.catch(() => undefined);
    timer.mark('result');
    // A tournament bracket match propagates its winner into the next round (and
    // auto-completes the tournament if it was the final). Best-effort; the
    // winner_team_id was finalised above (incl. side-derived backfill). Kept
    // BEFORE the response: the organiser's bracket view reads it straight away,
    // and it costs nothing for a match outside a tournament.
    if (match.tournament_id) {
      try {
        await advanceTournamentWinner(id);
      } catch (advErr) {
        console.error('bracket advancement failed:', advErr instanceof Error ? advErr.message : advErr);
      }
    } else if (match.team_a_id && match.team_b_id && !match.is_ranked) {
      // Q31: a tournament's decider match (two teams level on every tie-break) puts its winner first in the draw of lots.
      await deciderAfterResult(id);
    }
    if (correction) await finishCorrection(id, correction, correctionKo, userId); // P2C-6
    timer.mark('tournament');

    // ── After the response ── everything below is best-effort and idempotent,
    // and none of it changes what the result screen shows (MVP is computed on
    // demand by GET /matches/:id/mvp if this has not got there yet). It used to
    // hold the scorer's phone for ~5 s.
    const afterResponse = async () => {
      const after = stepTimer();
      // ── Post-core best-effort (never blocks completion; all idempotent) ──
      // (walkover leaves allPlayerIds empty, so this is skipped either way — the
      // explicit !walkover keeps the "no coins/streaks on a forfeit" intent local.)
      // SC-283: WIN-COINS stay RANKED-ONLY — coins are the economy anchor (they buy
      // gifts), a casual win must never mint currency.
      if (match.is_ranked && !unplayed && allPlayerIds.length > 0) {
        // Award 5 coins to winners — idempotent per (user,match) via coin_events.
        // N-SPP1-CHS-4: the game's own winner (a tie-break's drawn game pays nobody; winCoins agrees).
        if (ratedSide) {
          const winnerIds = (participants ?? []).filter((p) => p.team_side === ratedSide).map((p) => p.user_id);
          for (const uid of winnerIds) void awardCoins(uid, `win_match_${id}`, 5, 'Won a match');
        }
      }

      // SC-283: Activity streaks are PARTICIPATION (activity, not skill) — they move
      // for casual (>=2 participants) AND ranked. allPlayerIds carries the >=2 casual
      // guard already, and is empty for a solo/phantom match → no-op. Best-effort.
      if (!walkover && allPlayerIds.length > 0) {
        try {
          // SC-392: the IST day, not the UTC one. toISOString() slices a UTC
          // date, so a match completed between 00:00 and 05:30 IST stamped
          // last_match_date as YESTERDAY — which either breaks a live streak or
          // lets the same IST day count twice. Same class as the heatmap fix.
          const todayStr = istDay();
          const { data: currentUsers } = await supabase
            .from('users')
            .select('id, streak_count, last_match_date')
            .in('id', allPlayerIds);
          for (const u of currentUsers || []) {
            const last = u.last_match_date as string | null;
            let nextStreak = 1;
            if (last === todayStr) {
              nextStreak = u.streak_count ?? 1;
            } else if (last) {
              const lastMs = new Date(last + 'T00:00:00Z').getTime();
              const todayMs = new Date(todayStr + 'T00:00:00Z').getTime();
              const diffDays = Math.round((todayMs - lastMs) / 86400000);
              nextStreak = diffDays === 1 ? (u.streak_count ?? 0) + 1 : 1;
            }
            await supabase
              .from('users')
              .update({ streak_count: nextStreak, last_match_date: todayStr })
              .eq('id', u.id);
          }
        } catch {
          // swallow — streaks are a nice-to-have
        }
      }

      // A5-004 — derive per-player innings_stats from the attributed event log so
      // career batting/bowling stats are real (not the scorer-aggregated fallback).
      // Best-effort + idempotent; no-ops for non-cricket / unattributed matches.
      try {
        await writeCricketInningsStats(id);
      } catch (statErr) {
        console.error('innings_stats write failed:', statErr instanceof Error ? statErr.message : statErr);
      }

      // FEATURE 1 — Player of the Match. Compute + persist mvp_user_id now that
      // the match is completed and all scoring events exist. Best-effort: a
      // failure here must never block completion. Only matches with real
      // participants + scored events yield an MVP (casual name-only matches won't).
      try {
        await calculateAndSetMVP(id);
      } catch (mvpErr) {
        console.error('MVP calculation failed:', mvpErr instanceof Error ? mvpErr.message : mvpErr);
      }

      // Resolve sport name for nicer notification copy. Audit #88: with no name
      // the sentence is "Rating updated" — it read "rating rating updated".
      let sportName: string | null = null;
      try {
        const { data: sport } = await supabase
          .from('sports')
          .select('name')
          .eq('id', match.sport_id)
          .maybeSingle();
        if (sport?.name) sportName = sport.name;
      } catch {
        // fall through
      }

      // PRD 12.1: notify each player of their rating delta.
      for (const row of ratingHistoryRows) {
        // V008 (visual review): ratings are stored to 2 decimals so void/restore
        // stays exact, but people see whole numbers everywhere else — the
        // notification read "1184 → 1184.74 (+0.74)". Round both ends and show
        // the difference of the rounded values, so the sentence adds up.
        const shownOld = Math.round(Number(row.old_rating));
        const shownNew = Math.round(Number(row.new_rating));
        const shownDelta = shownNew - shownOld;
        const sign = shownDelta >= 0 ? '+' : '';
        void notifyUser({
          userId: row.user_id,
          type: 'rating_change',
          title: sportName ? `${sportName} rating updated` : 'Rating updated',
          body: `Your ${sportName ? `${sportName} ` : ''}rating changed: ${shownOld} \u2192 ${shownNew} (${sign}${shownDelta})`,
          data: { sportId: match.sport_id, screen: 'SportProfile' },
        });
      }

      // U-32: tell the people it happened to. Nobody was told a match had finished
      // or who won; the line-up and both teams' rosters (the same audience a void
      // reaches) now get the stored result sentence — and so do its followers
      // (W-5), who were told every set but not who won. Not the person who ended it.
      // Audit #82: a walkover, a retirement and a default are results too (they
      // were never told). Audit #87: titled with the match, so a draw's "Draw"
      // or "Tied" still says which match.
      {
        try {
          const [players, followers] = await Promise.all([
            matchAudienceIds(id, match.team_a_id, match.team_b_id),
            matchFollowerIds(id),
          ]);
          // N-R7-205 (SPP1-CRM-125): a walkover, default or retirement in a tournament — often given by
          // a chief referee — is told to its organisers too (they heard nothing).
          const organisers = match.tournament_id && (walkover || defaulted || retired) ? await tournamentOrganiserIds(match.tournament_id as string).catch(() => [] as string[]) : [];
          const audience = Array.from(new Set([...players, ...followers, ...organisers]));
          // E64-023: whoever follows the tournament or either team hears it too (once each). Gated
          // by the Matches switch like the rest (match_result is a Matches notice); notifyUsers
          // sends a big fan-out in chunks.
          addOnce(audience, await resultFollowerIds(match));
          if (audience.length > 0) {
            const names = await matchNamesForNotice(match);
            void notifyUsers(audience, {
              type: 'match_result',
              title: names ? `Result · ${names}` : 'Match result',
              body: resultForNotice ?? `${names ?? 'Your match'} is complete.`,
              data: { matchId: id, screen: 'MatchDetail' },
            }, { actorId: userId });
          }
        } catch { /* best-effort */ }
      }

      // PRD Section 4: if the match had an assigned umpire, prompt all
      // participants to rate them.
      if (match.umpire_id) {
        // Audit #89: the teams' names for a team match too (none are stored).
        const matchLabel = (await matchNamesForNotice(match)) ?? 'your match';
        // SC-249: derive the recipients from the actual match_participants rows,
        // NOT allPlayerIds — allPlayerIds is only populated inside the ranked-ELO
        // branch above, so a CASUAL umpired match had zero recipients and never
        // prompted anyone to rate the umpire. The participants list is fetched
        // regardless of is_ranked, so this fires for casual + ranked alike.
        const participantIds = Array.from(
          new Set((participants ?? []).map((p) => p.user_id).filter(Boolean)),
        ).filter((uid) => uid !== match.umpire_id);
        if (participantIds.length > 0) {
          // Audit #86: the sport's own word (referee, arbiter…), not "umpire" for every sport.
          const offWord = sportTerms(normSportSlug(sportRow?.slug)).official.toLowerCase();
          void notifyUsers(participantIds, {
            type: 'umpire_rating_prompt',
            title: `Rate your ${offWord}`,
            body: `Rate your ${offWord} for ${matchLabel}`,
            data: { umpireId: match.umpire_id, matchId: id, screen: 'UmpireRatings' },
          });
        }
      }

      // SC-316: award milestone badges (First Match, Veteran, Legend, Winner,
      // Champion…) to every participant now that matches_played/wins have moved.
      // Best-effort per user — a badge failure never blocks completion.
      for (const uid of Array.from(new Set((participants ?? []).map((p) => p.user_id).filter(Boolean)))) {
        void awardBadgesSafe(uid as string);
      }

      after.mark('side_effects');
      if (after.total() > SLOW_AFTER_MS) {
        console.warn(`[complete-after] slow match=${id} ${after.header()}`); // eslint-disable-line no-console
      }
    };
    // F-R1-27: a desk result that agrees with the play (checked above) settles an earlier clash for this match (an older
    // desk claim the other way) — it no longer stands on the organiser's Results to decide.
    if (!system && !walkover && req.body?.desk === true) await checkAndRecordDiscrepancy(String(id), 'complete').catch(() => undefined);
    res.setHeader('Server-Timing', timer.header());
    // Quiet unless slow: completion answers in ~1.3 s now. Server-Timing carries
    // the steps on every response regardless.
    if (timer.total() > SLOW_COMPLETE_MS) {
      console.warn(`[complete-timing] slow match=${id} total=${timer.total()}ms ${timer.header()}`); // eslint-disable-line no-console
    }
    res.json({
      match: updatedMatch,
      ratings: ratingHistoryRows.map((r) => ({
        user_id: r.user_id,
        old_rating: r.old_rating,
        new_rating: r.new_rating,
        delta: r.delta,
      })),
    });
    void afterResponse().catch((err) => {
      console.error('[complete-after] failed:', err instanceof Error ? err.message : err); // eslint-disable-line no-console
    });
    return undefined;
  } catch (e) {
    // Board audit round 2: a gate's failed read refuses the save in words (nothing was written), never a silent "none"
    if (e instanceof ReadFailed) return res.status(503).json(e.code === 'IMPACT_READ_FAILED' ? IMPACT_READ_FAILED : { ...READ_FAILED_BODY, code: e.code });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// ─── SC-424 · VOID / UNVOID ────────────────────────────────────────────────
//
// A match that should never have counted — a test fixture, a mis-scored game, a
// fixture played under protest — used to leave only bad options: leave it in
// everyone's record, or delete rows on prod. Voiding is the third: the match and
// every event stay exactly where they are, a flag says it does not count, every
// rollup honours the flag, the match page says so out loud, and it is reversible.
//
// See utils/matchVoid.ts for the rule and the reversal arithmetic.

/** Creator / umpire / tournament organiser, or an admin. */
async function canVoidMatch(match: { created_by?: string | null; umpire_id?: string | null; tournament_id?: string | null }, userId: string): Promise<boolean> {
  // Cricket gap 3: a named scorer scores; voiding isn't theirs.
  if (await canOfficiateMatch(match as never, userId, { scorers: false })) return true;
  return isAdminUser(userId); // audit #26: the one admin answer
}

/**
 * SC-442 (M5/D3) · how long after a match ends it can still be voided.
 *
 * Decision D3. Voiding rewrites records, ratings and standings that other people
 * have already seen, so it cannot stay open forever — but it has to stay open
 * long enough for a mistake spotted the following weekend to be fixed. Seven
 * days from the end of the match.
 *
 * Restoring is deliberately NOT bounded by this. Un-voiding only puts back what
 * the void took away, so the risk runs the other way: a match voided in error on
 * day 7 must not become permanently uncountable on day 8.
 */
export const VOID_WINDOW_DAYS = 7;

/**
 * "A vs B", or a neutral fallback for a match with no team names. E64 decisions D-30: a registered team's
 * name too (a team match stores none — they're attached when read).
 */
async function matchLabel(m: { team_a_id?: string | null; team_b_id?: string | null; team_a_name?: string | null; team_b_name?: string | null } | null): Promise<string> {
  return m ? matchLabelOf(m, 'A match you played in') : 'A match you played in';
}

type VoidWindowMatch = {
  status?: string | null;
  completed_at?: string | null;
  updated_at?: string | null;
  scheduled_at?: string | null;
};

/**
 * When the void window closes, or null when the match has not ended.
 *
 * U-37: measured from `completed_at` — stamped once, at completion (SC-415).
 * It used to be `updated_at`, which ANY write to the row moves: a void and a
 * restore each bumped it, so void → restore restarted the seven days and the
 * window never had to close. `updated_at` is only the fallback for an abandoned
 * match, which has no completed_at.
 */
export function voidDeadline(match: VoidWindowMatch): Date | null {
  if (match.status !== 'completed' && match.status !== 'abandoned') return null;
  const ended = match.completed_at ?? match.updated_at ?? match.scheduled_at;
  if (!ended) return null;
  const t = Date.parse(ended);
  if (Number.isNaN(t)) return null;
  return new Date(t + VOID_WINDOW_DAYS * 24 * 3600_000);
}

/** The window is open until a match ends; a finished one only in window. (Before play there is nothing to void: E-114, in voidMatch.) */
export function withinVoidWindow(
  match: VoidWindowMatch,
  now: number = Date.now(),
): boolean {
  const deadline = voidDeadline(match);
  if (!deadline) return true;
  return now <= deadline.getTime();
}

/**
 * N-R7-S26 · the later-round slots a knockout result filled: the winner's next
 * match and (double elimination) the loser's back-draw match, or a semi's loser
 * in the third-place match. A void empties them while those matches are unplayed
 * and is refused once one has been played (void that one first).
 */
async function bracketSlotsFilledBy(matchId: string): Promise<{ played: boolean; slots: Array<{ id: string; col: 'a' | 'b' }> }> {
  const none = { played: false, slots: [] as Array<{ id: string; col: 'a' | 'b' }> };
  // Board audit round 2 (class sweep): a failed read is never "nothing later was played" (NEXT_ROUND_PLAYED fails closed)
  const m = await mustRead(supabase.from('matches')
    .select('id, tournament_id, group_label, winner_team_id, team_a_id, team_b_id, next_match_id, loser_next_match_id')
    .eq('id', matchId).maybeSingle(), 'the match');
  const r = m as { tournament_id: string | null; group_label: string | null; winner_team_id: string | null; team_a_id: string | null; team_b_id: string | null; next_match_id: string | null; loser_next_match_id: string | null } | null;
  if (!r?.tournament_id || r.group_label || !r.winner_team_id) return none;
  const loser = r.winner_team_id === r.team_a_id ? r.team_b_id : r.winner_team_id === r.team_b_id ? r.team_a_id : null;
  const want: Array<[string, string]> = [];
  if (r.next_match_id) want.push([r.next_match_id, r.winner_team_id]);
  if (r.loser_next_match_id && loser) want.push([r.loser_next_match_id, loser]);
  if (r.next_match_id && loser) {
    const third = await mustRead(supabase.from('matches').select('id').eq('tournament_id', r.tournament_id).eq('third_place', true).maybeSingle(), 'the third-place match');
    if ((third as { id?: string } | null)?.id) want.push([(third as { id: string }).id, loser]);
  }
  const out = { played: false, slots: [] as Array<{ id: string; col: 'a' | 'b' }> };
  for (const [cid, team] of want) {
    const c = await mustRead(supabase.from('matches').select('id, status, team_a_id, team_b_id, voided_at').eq('id', cid).maybeSingle(), 'the next match');
    const ch = c as { id: string; status: string; team_a_id: string | null; team_b_id: string | null; voided_at: string | null } | null;
    if (!ch) continue;
    const col = ch.team_a_id === team ? 'a' : ch.team_b_id === team ? 'b' : null;
    if (!col) continue;
    if (ch.status !== 'scheduled' && ch.status !== 'cancelled' && !ch.voided_at) { out.played = true; continue; }
    out.slots.push({ id: ch.id, col });
  }
  return out;
}

/** Closing check B1 (the class) · the void stands but its winner is still in the next round: voiding it again finishes it. */
const VOID_SLOTS_LEFT = { error: 'The match is voided, but its winner couldn’t be taken out of the next round just now. Void it again to finish.', code: 'VOID_NOT_FINISHED', partial: true };

const RESTORE_NOT_MOVED_ON = { error: 'The match is restored, but its winner couldn’t be put into the next round just now. Restore it again to finish.', code: 'RESTORE_NOT_FINISHED', partial: true };

export async function voidMatch(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { id } = req.params;
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
    // A void without a reason is just a disappearance. The reason is shown on the
    // match page to everyone whose record it changed, so it is required.
    if (reason.length < 3) {
      return res.status(400).json({ error: 'A reason is required to void a match.', code: 'REASON_REQUIRED' });
    }
    if (reason.length > 500) {
      return res.status(400).json({ error: 'Reason must be 500 characters or fewer.' });
    }

    const { data: match } = await supabase
      .from('matches')
      .select('id, created_by, umpire_id, scorer_id, tournament_id, sport_id, status, voided_at, completed_at, updated_at, scheduled_at, team_a_id, team_b_id, group_label')
      .eq('id', id)
      .maybeSingle();
    if (!match) return res.status(404).json({ error: 'Match not found' });
    if (!(await canVoidMatch(match, userId))) {
      return res.status(403).json({ error: voidRefusal(match, 'void') });
    }
    // Idempotent: voiding an already-voided match is a no-op success, so a retry
    // can never double-subtract somebody's record.
    if (match.voided_at) {
      // Closing check B1 (the class): a void whose winner wasn't taken out of the next round (that write failed — the
      // answer said "void it again") finishes here; never for a fixture replaced since (its copy fills that place now)
      const full = match.tournament_id ? (await mustRead(supabase.from('matches').select('*').eq('id', id).maybeSingle(), 'the match')) as { replaced_by?: string | null } | null : null;
      if (full && !full.replaced_by && match.tournament_id) {
        const left = await bracketSlotsFilledBy(id);
        for (const sl of left.slots) {
          const { error: sErr } = await supabase.from('matches').update(sl.col === 'a' ? { team_a_id: null, team_a_name: 'TBD' } : { team_b_id: null, team_b_name: 'TBD' }).eq('id', sl.id).in('status', ['scheduled', 'cancelled']);
          if (sErr) return res.status(503).json(VOID_SLOTS_LEFT);
        }
      }
      return res.json({ success: true, already_voided: true, match });
    }
    // E-114 (Round 6): only a match that was played has anything to void (the
    // app's rule, W-2). A voided scheduled match could then never be finished
    // (MATCH_VOIDED) until someone restored it; a cancelled one counts for
    // nothing already.
    if (match.status === 'scheduled' || match.status === 'cancelled') {
      return res.status(409).json({
        error: match.status === 'scheduled'
          ? 'This match hasn’t been played, so there’s nothing to void. Cancel it instead.'
          : 'This match was cancelled, so it already doesn’t count.',
        code: 'NOT_PLAYED',
      });
    }
    // SC-442 (M5/D3): the window closes 7 days after the match ends. Checked
    // AFTER permission so a stranger learns nothing about timing, and before any
    // write so a refusal changes nothing.
    if (!withinVoidWindow(match)) {
      const deadline = voidDeadline(match);
      // N-RWG3-2 (launch test plan): the date in India time and the app's style (it was the UTC day).
      return res.status(403).json({
        error: `Matches can only be voided within ${VOID_WINDOW_DAYS} days of finishing. This one closed on ${deadline ? voidClosedOn(deadline) : 'an earlier date'}.`,
        code: 'VOID_WINDOW_CLOSED',
        void_deadline: deadline?.toISOString() ?? null,
      });
    }

    // P2C-24 (Dipak, 1 Dec 2026): a group result voided after the knockout is drawn re-fills the knockout matches it
    // changes — refused when one of them has started.
    const koChange = match.tournament_id && match.group_label ? await knockoutChangeFor(match.tournament_id, new Map([[id, null]])) : null;
    if (koChange?.refusal) return res.status(409).json({ error: koChange.refusal, code: 'KO_STARTED' });
    // N-R7-S26: a voided knockout result no longer puts anyone in a later round.
    const bracketSlots = match.tournament_id ? await bracketSlotsFilledBy(id) : { played: false, slots: [] };
    if (bracketSlots.played) {
      return res.status(409).json({ error: 'A later match this result decided has been played. Void that one first.', code: 'NEXT_ROUND_PLAYED' });
    }

    if (match.tournament_id) {
      // Dipak, 17 Dec 2026 (decision 1): with later Swiss rounds paired, asked first — as a correction is (a failed read: 503)
      { const later = await laterRoundsGate(async () => correctionImpactRead(await gateMatchRead(String(id))), req.body, 'void'); if (later) return res.status(later.status).json(later.body); }
    }
    // Work out what completion materialised BEFORE setting the flag, so the
    // numbers are computed against the match as it still stands.
    const deltas = await recordDeltas(id);
    // Audit D3 v2: a result being corrected (the row still finished, its balls edited in place) — the correction is
    // dropped just before the void (every refusal above has passed): the balls and score as they stood, the correction closed (cancelled), then the void as usual.
    if (match.tournament_id && match.status === 'completed') {
      const corr = await openCorrectionOf(id);
      if (corr) {
        const cur = (await allRows(() => supabase.from('match_events').select('*').eq('match_id', id), 'id')) as Array<Record<string, any>>;
        for (const e of cur) await logThenDeleteEvent(e as { id: string; match_id: string }, userId, 'delete');
        if (corr.before.events.length) { const { error: back } = await supabase.from('match_events').insert(corr.before.events); if (back) return res.status(500).json({ error: 'The match’s balls couldn’t be put back. Nothing was voided — try again.' }); }
        await supabase.from('matches').update({ score_summary: corr.before.match.score_summary ?? {} }).eq('id', id);
        await supabase.from('tournament_changes').update({ closed_at: new Date().toISOString(), outcome: 'cancelled' }).eq('id', corr.id);
      }
    }
    // N-R7-S57: then claim the void — a write that only lands while voided_at is
    // still empty — so of two officials voiding at once only one walks the records
    // back (both used to, and a rating moved twice).
    const { data: claimed, error } = await supabase
      .from('matches')
      .update({
        voided_at: new Date().toISOString(),
        voided_by: userId,
        void_reason: reason,
        // No updated_at bump (U-37): voiding is a flag, not a new ending. The
        // bump restarted the void window and floated the match to the top of
        // "recent results", which orders by updated_at.
      })
      .eq('id', id)
      .is('voided_at', null)
      // Voided-live gaps (Dipak, 8 Dec 2026): and only on the match as it was read — a live match that was
      // completed in between has records this void read none of (its walk-back would miss them).
      .eq('status', match.status)
      .select('*');
    if (error) return res.status(500).json({ error: sanitizeError(error) });
    const updated = (claimed ?? [])[0];
    if (!updated) {
      const { data: now } = await supabase.from('matches').select('*').eq('id', id).maybeSingle();
      if (now && !now.voided_at && now.status !== match.status) {
        return res.status(409).json({ error: 'This match just changed (its result came in). Nothing was voided — try again.', code: 'MATCH_CHANGED' });
      }
      return res.json({ success: true, already_voided: true, match: now ?? match });
    }

    if (deltas.length > 0) await applyRecordDeltas(match.sport_id, deltas, -1);
    await applyChessTcDeltas(id, -1); // BUILD 3.71: and the time-control ratings (none for other sports)

    // V-6: a voided win pays nothing — take the +5 win coins back (ledger).
    await reconcileWinCoins(id).catch(() => undefined);

    // V042 (D6): the walked-back totals may no longer earn First Match /
    // Veteran / Winner / Champion. Silent, best-effort.
    for (const d of deltas) void revokeRecordBadgesSafe(d.user_id);

    // N-R7-S26: its winner (and a back-draw / third-place loser) leaves the later round. Closing check B1 (the class): each
    // checked — one not saved is said (the void stands; voiding it again finishes the move, above)
    let slotsLeft = false;
    for (const sl of bracketSlots.slots) {
      const { error: sErr } = await supabase.from('matches').update(sl.col === 'a' ? { team_a_id: null, team_a_name: 'TBD' } : { team_b_id: null, team_b_name: 'TBD' }).eq('id', sl.id);
      if (sErr) slotsLeft = true;
    }

    // audit A7 review: the void's own line first, then the knockout fixture it changed (the history reads newest first)
    if (match.tournament_id) await logChange({ tournament_id: match.tournament_id, kind: 'match_voided', actor_id: userId, match_id: id, reason }); // P2C-8
    if (koChange?.changed.length && match.tournament_id) await applyKnockoutChange(match.tournament_id, koChange, userId, 'a group result was voided'); // P2C-24
    // Decision 27 Sep 2026: a voided final un-crowns its tournament.
    if (match.tournament_id) await recrownAfterVoidChange(id);

    // SC-442 (M5/D3) · tell both teams. A void changes records, ratings and
    // standings that people have already seen, so the people it changed them for
    // are told — not left to notice. Best-effort and fire-and-forget: a
    // notification failure must never undo a completed void.
    try {
      const audience = withMatchCreator(await matchAudienceIds(id, match.team_a_id, match.team_b_id), match.created_by); // N-R7-471: the creator hears too
      const others = audience.filter((u) => u !== userId);
      if (others.length > 0) {
        // V216 (visual review B13): "Reason: S5 teardown" read like a system
        // log. The reason is meant to be read (SC-424 makes it required so the
        // people affected learn why), so it stays — as the voider's own words,
        // with their name, the way a person would pass on a message.
        const { data: voider } = await supabase.from('users').select('name').eq('id', userId).maybeSingle();
        void notifyUsers(others, {
          type: 'match_voided',
          title: 'Match voided',
          body: voidNoticeBody(await matchLabel(updated), (voider as { name?: string } | null)?.name ?? null, reason),
          data: { matchId: id, screen: 'MatchDetail' },
        });
      }
    } catch { /* best-effort */ }

    if (slotsLeft) return res.status(503).json(VOID_SLOTS_LEFT);
    return res.json({ success: true, match: updated, reversed_players: deltas.length });
  } catch (e) {
    console.error('voidMatch error:', e instanceof Error ? e.message : e);
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// ─── P2C-6 (Dipak, 1 Dec 2026) · correcting a finished tournament result ──────────────────────────────────
// An organiser reopens a finished match "for correction" with a reason (within the 7-day void window; not when a
// later match this result decided has been played — the void's rules). The records it gave are walked back (as a
// void) and the match is live again: the balls are fixed in the usual editor and the match completed again the
// usual way, which applies everything afresh (records, table, bracket, stats, awards). The match as it stood is kept
// (tournament_changes.before) so the correction can be cancelled. Both teams hear at each step; History lists it.
type OpenCorrection = { id: string; tournament_id: string; before: { match: Record<string, any>; events: Array<Record<string, any>>; rating_history: Array<Record<string, any>> }; reason: string | null; actor_id: string | null; created_at: string };
export async function openCorrectionOf(matchId: string): Promise<OpenCorrection | null> {
  const { data, error } = await supabase.from('tournament_changes').select('id, tournament_id, before, reason, actor_id, created_at')
    .eq('match_id', matchId).eq('kind', 'result_correction').is('closed_at', null).maybeSingle();
  // Board audit round 2 (class sweep): a failed read is not "no correction open" (CORRECTION_OPEN, the KO check and the
  // correction's close at the save, Void dropping it, the banner) — it fails closed.
  if (error) throw new ReadFailed('the open correction', error);
  return data as OpenCorrection | null;
}
const sideNamesOf = (m: { team_a_name?: string | null; team_b_name?: string | null }) => sideTexts({ a: m.team_a_name?.trim() || null, b: m.team_b_name?.trim() || null });
const sideNames = (m: { team_a_name?: string | null; team_b_name?: string | null }) => { const n = sideNamesOf(m); return `${n.A} v ${n.B}`; };
function resultWords(m: { winner_team_id?: string | null; team_a_id?: string | null; team_a_name?: string | null; team_b_name?: string | null; score_summary?: unknown }): string {
  const rt = (m.score_summary as { result_text?: string } | null)?.result_text;
  if (rt) return rt;
  if (!m.winner_team_id) return 'no winner';
  const n = sideNamesOf(m);
  return `${m.winner_team_id === m.team_a_id ? n.A : n.B} won`;
}
async function tellCorrection(matchId: string, m: { team_a_id?: string | null; team_b_id?: string | null; created_by?: string | null }, actorId: string, title: string, body: string): Promise<void> {
  try {
    const audience = withMatchCreator(await matchAudienceIds(matchId, m.team_a_id ?? null, m.team_b_id ?? null), m.created_by ?? null).filter((u) => u !== actorId);
    if (audience.length) await notifyUsers(audience, { type: 'match_result_corrected', title, body, data: { matchId, screen: 'MatchDetail' } }, { actorId });
  } catch { /* best effort */ }
}

export async function getCorrection(req: Request, res: Response) {
  if (!req.userId) return res.status(401).json({ error: 'Unauthorized' });
  const c = await openCorrectionOf(String(req.params.id));
  // audit D3: only the organisers (and admins) see it "being corrected"; everyone else sees the match as it stood
  if (c && !(await seesCorrection(String(c.tournament_id), req.userId))) return res.json({ correction: null });
  // CH-020 (b) · A2 (board audit): the banner's warning is the one that holds NOW (a round paired after the correction was
  // opened is in it), and `later_new` says the organiser has not seen it yet (the save will ask first).
  let later: string[] | null = (c?.before as { later?: string[] } | undefined)?.later ?? null;
  let laterNew = false;
  if (c) {
    // Board audit round 2 · R1: a failed read is said in the warning (the save checks again and refuses until it can),
    // never shown as "nothing new since".
    let now: Awaited<ReturnType<typeof correctionImpactOf>> | 'unread' = 'unread';
    try { now = await correctionImpactOf(c.before.match as never); } catch { now = 'unread'; }
    if (now === 'unread') later = [...(later ?? []), 'The later rounds couldn’t be checked just now. Finishing the correction checks them again before anything is saved.'];
    else if (now) { later = now.lines; laterNew = !impactSeen(now, c.before as { later?: string[]; later_key?: string }); }
  }
  return res.json({ correction: c ? { id: c.id, reason: c.reason, by: c.actor_id, at: c.created_at, was: resultWords(c.before.match), later, later_new: laterNew } : null });
}

/** CH-020 (b) · GET /matches/:id/correction/impact — for the organisers, before they correct: what a correction of this Swiss game changes. */
export async function getCorrectionImpact(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { data: match } = await supabase.from('matches').select('id, tournament_id, round, match_no, bracket, status, team_a_id, team_b_id, team_a_name, team_b_name, score_summary').eq('id', String(req.params.id)).maybeSingle();
    if (!match) return res.status(404).json({ error: 'Match not found' });
    if (!match.tournament_id) return res.json({ impact: null });
    if (!(await isTournamentOrganiser(match.tournament_id, userId)) && !(await isAdminUser(userId))) return res.status(403).json({ error: 'Only an organiser can correct a result.' });
    // Closing check N1 (18 Dec 2026): with its key — the sheet's "… anyway" sends it back, so a round paired while it is
    // open is asked about again (the other decision-1 paths take theirs from the 409)
    const impact = await correctionImpactOf(match as never);
    return res.json({ impact, key: impact ? impactKey(impact) : null });
  } catch (e) {
    if (e instanceof ReadFailed) return res.status(503).json(IMPACT_READ_FAILED); // board audit round 2 · R1: never "nothing later"
    return res.status(500).json({ error: 'Internal server error' });
  }
}

export async function startCorrection(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const id = String(req.params.id);
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
    if (reason.length < 3) return res.status(400).json({ error: 'Say why the result is being corrected (both teams see it).', code: 'REASON_REQUIRED' });
    const { data: match } = await supabase.from('matches').select('*').eq('id', id).maybeSingle();
    if (!match) return res.status(404).json({ error: 'Match not found' });
    if (!match.tournament_id) return res.status(409).json({ error: 'Only a tournament match is corrected this way.', code: 'NOT_TOURNAMENT' });
    if (!(await isTournamentOrganiser(match.tournament_id, userId)) && !(await isAdminUser(userId))) return res.status(403).json({ error: 'Only an organiser can correct a result.' });
    if (await openCorrectionOf(id)) return res.status(409).json({ error: 'This result is already being corrected.', code: 'CORRECTION_OPEN' });
    if (match.voided_at) return res.status(409).json({ error: 'This match is voided — restore it first.', code: 'MATCH_VOIDED' });
    if (match.status !== 'completed') return res.status(409).json({ error: 'Only a finished match with a result can be corrected.', code: 'NOT_FINISHED' });
    if ((match.score_summary as { walkover?: boolean } | null)?.walkover) return res.status(409).json({ error: 'A walkover has no balls to correct.', code: 'WALKOVER' });
    if (!withinVoidWindow(match)) {
      const deadline = voidDeadline(match);
      return res.status(403).json({ error: `A result can only be corrected within ${VOID_WINDOW_DAYS} days of the match. This one closed on ${deadline ? voidClosedOn(deadline) : 'an earlier date'}.`, code: 'VOID_WINDOW_CLOSED' });
    }
    const bracketSlots = await bracketSlotsFilledBy(id);
    if (bracketSlots.played) return res.status(409).json({ error: 'A later match this result decided has been played, so it can’t be corrected now.', code: 'NEXT_ROUND_PLAYED' });
    // CH-020 (b) (Dipak, 16 Dec 2026): a Swiss game corrected after a later round is paired — the organiser sees what
    // changes and which games are affected before it is saved (the app's warning; `later_rounds_ok` = seen).
    const impact = await correctionImpactOf(match);
    // Closing check N1 (18 Dec 2026): the warning seen is the one that stands now — a client that sends back the key it was
    // shown (`later_rounds_key`) is asked again when a round was paired while it was reading (as laterRoundsGate asks)
    const shownKey = typeof req.body?.later_rounds_key === 'string' ? req.body.later_rounds_key : null;
    if (impact && (req.body?.later_rounds_ok !== true || (shownKey !== null && shownKey !== impactKey(impact)))) return res.status(409).json({ error: impact.lines.join(' '), code: 'LATER_ROUNDS_PAIRED', impact, key: impactKey(impact) });
    const events = (await allRows(() => supabase.from('match_events').select('*').eq('match_id', id), 'id')) as Array<Record<string, any>>;
    const rh = await mustRead(pagedRead(() => supabase.from('rating_history').select('*').eq('match_id', id)), 'the rating rows'); // round 2: Cancel puts back what this snapshot holds
    const { data: row, error: insErr } = await supabase.from('tournament_changes').insert({
      tournament_id: match.tournament_id, match_id: id, kind: 'result_correction', actor_id: userId, reason, public: true,
      before: { match, events, rating_history: rh ?? [], ...(impact ? { later: impact.lines, later_key: impactKey(impact) } : {}) },
    }).select('id').single();
    if (insErr || !row) return res.status(503).json({ error: 'Correcting a result isn’t available yet.', code: 'CORRECTIONS_UNAVAILABLE' });
    // Audit D3 v2 (AD-7 checked by Dipak, 2 Dec 2026): the match stays finished while it is corrected — its result,
    // records, table and bracket stand for everyone until the corrected result is in (the walk-back happens then, in
    // completeMatch). Its organisers may write to it meanwhile and are shown it reopened.
    const { data: me } = await supabase.from('users').select('name').eq('id', userId).maybeSingle();
    await tellCorrection(id, match, userId, 'Result being corrected', `${sideNames(match)}: ${(me as { name?: string } | null)?.name ?? 'The organiser'} is correcting the result (${resultWords(match)}) — “${reason}”.`);
    return res.json({ ok: true, correction: { id: (row as { id: string }).id, reason } });
  } catch (e) {
    // Board audit round 2 · R1 / class sweep: a failed read refuses the opening in words (nothing was written)
    if (e instanceof ReadFailed) return res.status(503).json(e.code === 'IMPACT_READ_FAILED' ? IMPACT_READ_FAILED : { ...READ_FAILED_BODY, code: e.code });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

/**
 * Audit D3 v2 · finishing a correction: what reopening did before (P2C-6, AD-7) happens now, just before the usual
 * completion — the records it gave go back (as a void), its rating rows go (they're in the snapshot, written afresh by
 * the completion), the later round's slots it filled are cleared, the crown is checked; the row goes live for that moment.
 */
type CorrectionFence = { tournamentId: string; state: string; was: { winner_team_id: string | null; result_type: string | null } };
async function walkBackForCorrection(id: string, match: Record<string, any>, fence: CorrectionFence | null = null): Promise<true | 'busy' | 'paired'> {
  const deltas = await recordDeltas(id); // read while the result still stands
  const slots = await bracketSlotsFilledBy(id);
  const { data: claimed } = await supabase.from('matches').update({ status: 'live', winner_team_id: null, result_type: null, updated_at: new Date().toISOString() }).eq('id', id).eq('status', 'completed').select('id');
  if (!claimed?.length) return 'busy'; // another End got here first
  // Board audit round 2 (the A2 race): the match now reads unfinished, so no pairing starts from its old result; the
  // fence then lands only if nothing was paired since the gate read — and every pairing already reading the table is
  // refused by it (sameSwissFence). Something was: the match goes back as it was (nothing else was touched yet).
  if (fence && !(await fenceSwissPairings(fence.tournamentId, fence.state).catch(() => false))) {
    await supabase.from('matches').update({ status: 'completed', winner_team_id: fence.was.winner_team_id, result_type: fence.was.result_type }).eq('id', id).eq('status', 'live');
    return 'paired';
  }
  if (deltas.length > 0) await applyRecordDeltas(match.sport_id, deltas, -1);
  await applyChessTcDeltas(id, -1);
  // its rating rows are in the snapshot; the completion writes them afresh (archived, not deleted — no hard deletes)
  await deleteMatching('rating_history', (q) => q.eq('match_id', id), null, 'result corrected (P2C-6): written afresh');
  await deleteMatching('chess_rating_history', (q) => q.eq('match_id', id), null, 'result corrected (P2C-6): written afresh');
  await reconcileWinCoins(id).catch(() => undefined);
  for (const d of deltas) void revokeRecordBadgesSafe(d.user_id);
  for (const sl of slots.slots) {
    await supabase.from('matches').update(sl.col === 'a' ? { team_a_id: null, team_a_name: 'TBD' } : { team_b_id: null, team_b_name: 'TBD' }).eq('id', sl.id);
  }
  await recrownAfterVoidChange(id);
  return true;
}

/** P2C-6 · the corrected match was completed again: the change is closed and logged, the knockout and the crown follow. */
async function finishCorrection(matchId: string, corr: OpenCorrection, ko: { plan: unknown; changed: string[] } | null, actorId: string): Promise<void> {
  try {
    const { data: m } = await supabase.from('matches').select('*').eq('id', matchId).maybeSingle();
    if (!m) return;
    // the void window stays where the match first ended
    if (corr.before.match.completed_at) await supabase.from('matches').update({ completed_at: corr.before.match.completed_at }).eq('id', matchId);
    await supabase.from('tournament_changes').update({ closed_at: new Date().toISOString(), outcome: 'corrected', after: { winner_team_id: m.winner_team_id, result: resultWords(m), score_summary: m.score_summary } }).eq('id', corr.id);
    if (ko?.changed.length) await applyKnockoutChange(corr.tournament_id, ko as never, actorId, 'a group result was corrected');
    const { data: t } = await supabase.from('tournaments').select('id, status, format, settings, champion_team_id').eq('id', corr.tournament_id).maybeSingle();
    if (t?.status === 'completed' && (t.format === 'league' || t.format === 'round_robin') && !playoffsDrawn(t)) {
      const champ = await championOf(t.id);
      if ((champ?.id ?? null) !== (t.champion_team_id ?? null)) await supabase.from('tournaments').update({ champion_team_id: champ?.id ?? null }).eq('id', t.id);
      await storeAwardsAtCompletion(t.id);
    } else await recrownAfterVoidChange(matchId);
    await tellCorrection(matchId, m, actorId, 'Result corrected', `${sideNames(m)}: ${resultWords(corr.before.match)} → ${resultWords(m)} (“${corr.reason ?? ''}”).`);
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error('[corrections] finish failed', matchId, e instanceof Error ? e.message : e);
  }
}

export async function cancelCorrection(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const id = String(req.params.id);
    const corr = await openCorrectionOf(id);
    if (!corr) return res.status(404).json({ error: 'This result isn’t being corrected.', code: 'NO_CORRECTION' });
    if (!(await isTournamentOrganiser(corr.tournament_id, userId)) && !(await isAdminUser(userId))) return res.status(403).json({ error: 'Only an organiser can cancel a correction.' });
    const { data: now } = await supabase.from('matches').select('id, status').eq('id', id).maybeSingle();
    // Audit D3 v2: the match stayed finished — only its balls go back; one reopened before (AD-7) is put back in full
    const reopened = now?.status === 'live';
    if (!reopened && now?.status !== 'completed') return res.status(409).json({ error: 'The corrected result is already in.', code: 'CORRECTION_DONE' });
    // the events as they stood (each removal logged first, as any removal is)
    const cur = (await allRows(() => supabase.from('match_events').select('*').eq('match_id', id), 'id')) as Array<Record<string, any>>;
    for (const e of cur) await logThenDeleteEvent(e as { id: string; match_id: string }, userId, 'delete');
    if (corr.before.events.length) {
      const { error } = await supabase.from('match_events').insert(corr.before.events);
      if (error) return res.status(500).json({ error: sanitizeError(error) });
    }
    const was = corr.before.match;
    if (reopened) {
      await supabase.from('matches').update({ status: 'completed', winner_team_id: was.winner_team_id ?? null, result_type: was.result_type ?? null, score_summary: was.score_summary ?? {}, completed_at: was.completed_at ?? null, mvp_user_id: was.mvp_user_id ?? null }).eq('id', id);
      if (corr.before.rating_history.length) await supabase.from('rating_history').insert(corr.before.rating_history);
      const deltas = await recordDeltas(id);
      if (deltas.length > 0) await applyRecordDeltas(was.sport_id, deltas, 1);
      await applyChessTcDeltas(id, 1);
      await reconcileWinCoins(id).catch(() => undefined);
    } else {
      // the summary as it stood (an edit may have touched it before it was frozen)
      await supabase.from('matches').update({ score_summary: was.score_summary ?? {} }).eq('id', id);
    }
    await supabase.from('tournament_changes').update({ closed_at: new Date().toISOString(), outcome: 'cancelled' }).eq('id', corr.id);
    if (reopened) { await advanceTournamentWinner(id); await recrownAfterVoidChange(id); }
    await tellCorrection(id, was, userId, 'Correction cancelled', `${sideNames(was)}: the result stays as it was (${resultWords(was)}).`);
    return res.json({ ok: true });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

export async function unvoidMatch(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { id } = req.params;
    const { data: match } = await supabase
      .from('matches')
      .select('id, created_by, umpire_id, scorer_id, tournament_id, sport_id, status, voided_at, team_a_id, team_b_id, group_label')
      .eq('id', id)
      .maybeSingle();
    if (!match) return res.status(404).json({ error: 'Match not found' });
    if (!(await canVoidMatch(match, userId))) {
      return res.status(403).json({ error: voidRefusal(match, 'restore') });
    }
    if (!match.voided_at) {
      // Closing check B1 (the class): a restore whose winner wasn't moved on again (that step failed — the answer said
      // "restore it again") finishes here: only an empty place of a next match not started is filled (idempotent)
      if (match.tournament_id && !match.group_label && match.status === 'completed') {
        try { await advanceTournamentWinner(id, { strict: true }); } catch { return res.status(503).json(RESTORE_NOT_MOVED_ON); }
      }
      return res.json({ success: true, already_active: true, match });
    }
    if (match.tournament_id) {
      // Dipak, 17 Dec 2026 (decision 1): with later Swiss rounds paired, asked first — as a correction is (a failed read: 503)
      { const later = await laterRoundsGate(async () => correctionImpactRead(await gateMatchRead(String(id))), req.body, 'unvoid'); if (later) return res.status(later.status).json(later.body); }
    }
    // N-R7-S124: a voided fixture with a corrected copy — restoring it cancels the
    // copy while that is unplayed (the bracket goes back to the original), else 409.
    if (match.tournament_id) {
      const { data: full } = await supabase.from('matches').select('*').eq('id', id).maybeSingle();
      const undone = full ? await undoReplacement(full as Record<string, any>) : null;
      if (undone) return res.status(undone.status).json(undone.body);
    }

    // P2C-24: a group result brought back after the knockout is drawn — the same rule as its void.
    const koBack = match.tournament_id && match.group_label ? await knockoutChangeFor(match.tournament_id, new Map([[id, {}]])) : null;
    if (koBack?.refusal) return res.status(409).json({ error: koBack.refusal, code: 'KO_STARTED' });
    // Clear the flag FIRST so the same calculation that voided it sees a live
    // match again, then re-apply with the opposite sign.
    // N-R7-S57: claimed like the void — only the restore that clears voided_at re-applies the records.
    const { data: claimed, error } = await supabase
      .from('matches')
      .update({ voided_at: null, voided_by: null, void_reason: null }) // no updated_at bump (U-37)
      .eq('id', id)
      .not('voided_at', 'is', null)
      .select('*');
    if (error) return res.status(500).json({ error: sanitizeError(error) });
    const updated = (claimed ?? [])[0];
    if (!updated) {
      const { data: now } = await supabase.from('matches').select('*').eq('id', id).maybeSingle();
      return res.json({ success: true, already_active: true, match: now ?? match });
    }

    const deltas = await recordDeltas(id);
    if (deltas.length > 0) await applyRecordDeltas(match.sport_id, deltas, 1);
    await applyChessTcDeltas(id, 1); // BUILD 3.71

    // V-6: a restored win pays again — re-grant the +5 win coins (ledger).
    await reconcileWinCoins(id).catch(() => undefined);

    // V042 (D6): a restore re-awards what the void took back.
    for (const d of deltas) void awardBadgesSafe(d.user_id);

    // N-R7-S26: a restored knockout result moves its teams on again.
    let restoreNotMoved = false;
    if (match.tournament_id) {
      const { data: link } = await supabase.from('matches').select('next_match_id, loser_next_match_id, group_label').eq('id', id).maybeSingle();
      const l = link as { next_match_id: string | null; loser_next_match_id: string | null; group_label: string | null } | null;
      if (l && !l.group_label && (l.next_match_id || l.loser_next_match_id)) {
        // closing check B1 (the class): checked — the restore stands; one not moved on is said (restoring it again finishes it)
        try { await advanceTournamentWinner(id, { strict: true }); } catch (e) { console.error('restore advance failed:', e instanceof Error ? e.message : e); restoreNotMoved = true; }
      }
    }

    // …and a restored final crowns its winner again.
    if (match.tournament_id) await logChange({ tournament_id: match.tournament_id, kind: 'match_restored', actor_id: userId, match_id: id }); // P2C-8
    if (koBack?.changed.length && match.tournament_id) await applyKnockoutChange(match.tournament_id, koBack, userId, 'a group result was restored'); // P2C-24 · audit A7
    if (match.tournament_id) await recrownAfterVoidChange(id);

    // SC-442 (M5/D3) · the same audience that heard about the void hears about
    // the restore. Telling people a match stopped counting and never telling
    // them it counts again is the worse half of a promise.
    try {
      const audience = withMatchCreator(await matchAudienceIds(id, match.team_a_id, match.team_b_id), match.created_by); // N-R7-471: the creator hears too
      const others = audience.filter((u) => u !== userId);
      if (others.length > 0) {
        void notifyUsers(others, {
          type: 'match_restored',
          title: 'Match restored',
          body: `${await matchLabel(updated)} counts again.`,
          data: { matchId: id, screen: 'MatchDetail' },
        });
      }
    } catch { /* best-effort */ }

    if (restoreNotMoved) return res.status(503).json(RESTORE_NOT_MOVED_ON);
    return res.json({ success: true, match: updated, restored_players: deltas.length });
  } catch (e) {
    console.error('unvoidMatch error:', e instanceof Error ? e.message : e);
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// ─── SC-430 · SCORING LEASE ────────────────────────────────────────────────
//
// Claim / heartbeat / release / take over. See utils/scoringLease for why a
// stale lease is takeable but never auto-released.

/** Shape returned to clients, with the holder's name so the UI can say WHO. */
async function leaseWithHolder(lease: Awaited<ReturnType<typeof getLease>>) {
  if (!lease) return null;
  const { data: u } = await supabase
    .from('users').select('id, name, username').eq('id', lease.user_id).maybeSingle();
  return leaseView(lease, (u as { id: string; name?: string; username?: string } | null) ?? null); // N-R7-536
}

/**
 * E-110 (Round 6): a lease held by someone who may no longer score this match
 * (an umpire or scorer taken off it) is let go, so the official named instead
 * claims it at once — the old phone kept it warm and blocked them, and a
 * takeover was refused until five minutes after that phone stopped.
 * Returns true when it let one go.
 */
export async function dropLeaseOfFormerOfficial(
  match: { id: string; tournament_id?: string | null; created_by?: string | null; umpire_id?: string | null; scorer_id?: string | null },
): Promise<boolean> {
  const held = await getLease(match.id);
  if (!held || await canOfficiateMatch(match, held.user_id)) return false;
  return releaseLease(match.id, held.user_id, held.device_id);
}

export async function claimScoringLease(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { id } = req.params;
    const deviceId = deviceIdOf(req);
    if (!deviceId) return res.status(400).json({ error: 'A device id is required to claim scoring.' });
    const { data: match, error: readError } = await supabase
      .from('matches').select('id, created_by, umpire_id, scorer_id, tournament_id, status').eq('id', id).maybeSingle();
    if (readError) return res.status(DB_UNAVAILABLE_STATUS).json(DB_UNAVAILABLE); // N-R7-S7
    if (!match) return res.status(404).json({ error: 'Match not found' });
    if (!(await canOfficiateMatch(match, userId))) {
      return res.status(403).json({ error: 'Only the scorer, umpire or organiser can score this match.' });
    }
    // Phase 3 B05-F25: a finished match has nothing left to score (a lease was
    // handed out on a cancelled match). Audit D3 v2: unless its organiser is correcting it.
    if (isTerminalMatchStatus(match.status) && !(await correctionEditor(match as never, userId))) {
      return res.status(409).json({ error: 'This match is finished and can no longer be scored.', code: 'MATCH_FINISHED' });
    }
    await dropLeaseOfFormerOfficial(match); // E-110
    const out = await claimLease(id, userId, deviceId);
    if (!out.taken) {
      // Somebody else holds it. Not an error the caller can fix by retrying, so
      // it answers 409 with everything the UI needs to offer a takeover.
      return res.status(409).json({
        error: out.heldBy?.user_id === userId ? 'Your other phone is scoring this match.' : 'Someone else is scoring this match.',
        code: 'LEASE_HELD',
        lease: await leaseWithHolder(out.heldBy ?? null),
      });
    }
    return res.json({ lease: await leaseWithHolder(out.lease) });
  } catch (e) {
    console.error('claimScoringLease error:', e instanceof Error ? e.message : e);
    return res.status(500).json({ error: 'Internal server error' });
  }
}

export async function heartbeatScoringLease(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { id } = req.params;
    const deviceId = deviceIdOf(req);
    if (!deviceId) return res.status(400).json({ error: 'A device id is required.' });
    // E-110 (Round 6): a heartbeat keeps the pad only for someone who may still
    // score — an umpire or scorer taken off the match lets it go here.
    {
      const { data: match } = await supabase
        .from('matches').select('id, created_by, umpire_id, scorer_id, tournament_id, status').eq('id', id).maybeSingle();
      // N-R7-S45: a finished match has nothing left to keep warm — finished, not "someone else took over".
      if (match && isTerminalMatchStatus(match.status) && !(await correctionEditor(match as never, userId))) { // audit D3 v2
        return res.status(409).json({ error: 'This match is finished and can no longer be scored.', code: 'MATCH_FINISHED' });
      }
      if (match && !(await canOfficiateMatch(match, userId))) {
        await releaseLease(id, userId, deviceId);
        return res.status(409).json({
          error: 'You’re no longer an official of this match, so you can’t score it.',
          code: 'LEASE_LOST',
          lease: await leaseWithHolder(await getLease(id)),
        });
      }
    }
    const out = await heartbeatLease(id, userId, deviceId);
    if (!out.ok) {
      // A heartbeat NEVER reinstates a lease you no longer hold — being told
      // early is the whole point, so the pad can stop pretending.
      return res.status(409).json({
        error: 'Someone else took over scoring this match.',
        code: 'LEASE_LOST',
        lease: await leaseWithHolder(await getLease(id)),
      });
    }
    return res.json({ lease: await leaseWithHolder(out.lease) });
  } catch (e) {
    console.error('heartbeatScoringLease error:', e instanceof Error ? e.message : e);
    return res.status(500).json({ error: 'Internal server error' });
  }
}

export async function releaseScoringLease(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { id } = req.params;
    const deviceId = deviceIdOf(req);
    if (!deviceId) return res.status(400).json({ error: 'A device id is required.' });
    // Idempotent: releasing a lease you no longer hold is a no-op success, so a
    // screen unmounting twice never produces a spurious error.
    const released = await releaseLease(id, userId, deviceId);
    return res.json({ success: true, released });
  } catch (e) {
    console.error('releaseScoringLease error:', e instanceof Error ? e.message : e);
    return res.status(500).json({ error: 'Internal server error' });
  }
}

export const TAKEOVER_REASON_MAX = 500;
export async function takeOverScoringLease(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { id } = req.params;
    const deviceId = deviceIdOf(req);
    if (!deviceId) return res.status(400).json({ error: 'A device id is required.' });
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
    // Displacing a scorer mid-match is exactly the kind of act that has to be
    // explainable afterwards, so the reason is required and recorded.
    if (reason.length < 3) {
      return res.status(400).json({ error: 'Say why you are taking over.', code: 'REASON_REQUIRED' });
    }
    // Phase 3 B05-F25: the reason is stored and shown, so it is capped.
    if (reason.length > TAKEOVER_REASON_MAX) {
      return res.status(400).json({ error: `Keep the reason under ${TAKEOVER_REASON_MAX} characters.`, code: 'REASON_TOO_LONG' });
    }
    const { data: match, error: readError } = await supabase
      .from('matches').select('id, created_by, umpire_id, scorer_id, tournament_id, status').eq('id', id).maybeSingle();
    if (readError) return res.status(DB_UNAVAILABLE_STATUS).json(DB_UNAVAILABLE); // N-R7-S7
    if (!match) return res.status(404).json({ error: 'Match not found' });
    if (!(await canOfficiateMatch(match, userId))) {
      return res.status(403).json({ error: 'Only the scorer, umpire or organiser can take over.' });
    }
    if (isTerminalMatchStatus(match.status) && !(await correctionEditor(match as never, userId))) { // audit D3 v2
      return res.status(409).json({ error: 'This match is finished and can no longer be scored.', code: 'MATCH_FINISHED' });
    }
    await dropLeaseOfFormerOfficial(match); // E-110
    const out = await takeOverLease(id, userId, deviceId, reason);
    if (!out.ok) {
      return res.status(409).json({
        error: 'That phone is still scoring. Ask them to hand over, or wait.',
        code: 'LEASE_ACTIVE',
        lease: await leaseWithHolder(out.lease),
      });
    }
    return res.json({ lease: await leaseWithHolder(out.lease) });
  } catch (e) {
    console.error('takeOverScoringLease error:', e instanceof Error ? e.message : e);
    return res.status(500).json({ error: 'Internal server error' });
  }
}

/** The holder hands over voluntarily: release, so the next phone claims cleanly
 *  without a takeover record — nobody was displaced. */
export async function handOverScoringLease(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { id } = req.params;
    const deviceId = deviceIdOf(req);
    if (!deviceId) return res.status(400).json({ error: 'A device id is required.' });
    const released = await releaseLease(id, userId, deviceId);
    if (!released) {
      return res.status(409).json({ error: 'You are not the one scoring this match.', code: 'LEASE_LOST' });
    }
    return res.json({ success: true });
  } catch (e) {
    console.error('handOverScoringLease error:', e instanceof Error ? e.message : e);
    return res.status(500).json({ error: 'Internal server error' });
  }
}

/** N-R7-S18: a timed rally match that ended level at the buzzer ("stays level") — a draw; no side may be named the winner. */
export const levelAtTime = (summary: { timed_level?: unknown } | null | undefined): boolean => summary?.timed_level === true;

/**
 * N-R7-S21 · a team chess match (boards, no play-off games) with boards still to play:
 * how many have a result. Null when every board has one, or it isn't a team match.
 */
export function chessBoardsLeft(
  spec: { rubbers: ReadonlyArray<{ decider?: boolean }> } | null | undefined,
  summary: { rubbers?: unknown[] | null } | null | undefined,
): { played: number; boards: number } | null {
  if (!spec || spec.rubbers.some((r) => r.decider)) return null; // a mini-match ends when it's decided
  const played = Array.isArray(summary?.rubbers) ? summary!.rubbers!.length : 0;
  return played > 0 && played < spec.rubbers.length ? { played, boards: spec.rubbers.length } : null;
}
