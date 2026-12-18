import { inBackground } from '../utils/background';
import { deleteMatching, deleteWithReason } from '../utils/softDelete';
import { deletedMemberCounts, liveCount } from '../utils/teamMemberCount';
import { TEAM_DISBANDED, TEAM_CLOSED, liveTeams, softDisbandTeam, teamGone, teamIsClosed } from '../utils/teamVisibility';
import { hideTestFor, excludeTest } from '../utils/testContent';
import { escapeLike } from '../utils/likeSearch';
import { syncTournamentChatsForTeam, syncAfterSuccess } from '../utils/tournamentChat';
import { Request, Response } from 'express';
import { limitedAmong, CANT_ADD_YET } from '../utils/parentalConsent';
import { supabase } from '../utils/supabase';
import { resolveSportId } from '../utils/sportId';
import { parsePagination, pageMeta, isRangeError } from '../utils/pagination';
import { excludeDeletedEmbed } from '../utils/activeUser';
import { sanitizeError } from '../utils/response';
import { notifyUnlessBlocked, notifyUsers } from '../utils/notify';
import { followFields } from '../utils/follows';
import { validateSportForCreate } from '../utils/sports';
import { LIMITS, firstInvalidUrl, firstDisallowedImageUrl, normalizeShortName } from '../utils/validation';
import { blockedUserIds } from '../utils/blocks';
import { isUuid } from '../utils/uuid';
import { isTeamManager, isTeamCaptain, getTeamRole } from '../utils/teamAuth';
import { computeTeamRecord } from '../utils/teamRecord';
import { detectProfanity } from '../utils/profanity';
import { pagedRead } from '../utils/selectAll';
import { CODE_BUSY, insertWithFreshCode, randomCode } from '../utils/uniqueCode';

/** A team's join code (P4 scale 0a: inserted through insertWithFreshCode — a clash tries a fresh one). */
export function generateJoinCode(): string {
  return randomCode(6);
}

// POST /teams — create a team. FREE for all users (Change #6).
// Oct 2026 (Dipak): a team has no member cap (SC-359's 50 is gone). A club can
// hold every member it has; the sport's players-a-side still applies per match.

/**
 * SC-359 · the join code is a credential — it is the whole gate on an `open`
 * team — but getTeam/listTeams used `select('*')` and handed it to anyone. The
 * UI presents it as a secret to share, so the payload has to match that.
 * Stripped SERVER-SIDE (hiding it in the app would still ship it over the wire).
 * Joining BY code is unaffected: you post a code you were given, you don't read
 * it back off the team.
 */
function stripJoinCode<T extends Record<string, any>>(team: T, isMember: boolean): T {
  if (isMember) return team;
  const { join_code: _omit, ...rest } = team;
  return rest as T;
}

/** The subset of the given team ids the user actually belongs to. */
async function myTeamIds(userId: string | undefined, teamIds: string[]): Promise<Set<string>> {
  if (!userId || teamIds.length === 0) return new Set();
  const { data } = await supabase
    .from('team_members')
    .select('team_id')
    .eq('user_id', userId)
    .in('team_id', teamIds);
  return new Set((data ?? []).map((r: { team_id: string }) => r.team_id));
}

/** SC-359: true when this user was REMOVED by a manager (not a voluntary leaver). */
async function isBannedFromTeam(teamId: string, userId: string): Promise<boolean> {
  const { data } = await supabase
    .from('team_bans')
    .select('id')
    .eq('team_id', teamId)
    .eq('user_id', userId)
    .maybeSingle();
  return !!data;
}

/**
 * The two gates every join path shares. Returns an error payload or null.
 * Kept as ONE function so a future join route can't quietly skip one of them —
 * the SC-358 audit found exactly that class of drift.
 */
async function joinGate(
  teamId: string,
  userId: string,
): Promise<{ status: number; body: Record<string, unknown> } | null> {
  if (await isBannedFromTeam(teamId, userId)) {
    return {
      status: 403,
      body: {
        error: 'You were removed from this team, so you can’t rejoin. Ask the captain to add you back.',
        code: 'REMOVED_FROM_TEAM',
      },
    };
  }
  return null;
}

/**
 * Phase 3 B07-F13: a team name is a trimmed string of 1..teamNameMax
 * characters. `name:""`, spaces or a number used to be stored as is, and a
 * blank title then showed across lists, match sides and chats.
 */
export function cleanTeamName(name: unknown): { value?: string; error?: string; detected_words?: string[] } {
  if (typeof name !== 'string' || !name.trim()) return { error: 'Give the team a name.' };
  const v = name.trim();
  if (v.length > LIMITS.teamNameMax) return { error: `Team name must be ${LIMITS.teamNameMax} characters or fewer` };
  // N-R3C-1 (launch test plan): posts and wall posts were checked for bad language
  // but team names were not, so a team could be called something abusive. Same
  // check, same answer (the app words PROFANITY_DETECTED as 'Please remove: …').
  const detected = detectProfanity(v);
  if (detected.length > 0) return { error: 'PROFANITY_DETECTED', detected_words: detected };
  return { value: v };
}

/** N-R3C-1: a refused name or short name, as the posts' profanity answer. */
function nameRefusal(c: { error?: string; detected_words?: string[] }) {
  return c.detected_words ? { error: c.error, detected_words: c.detected_words } : { error: c.error };
}

/** N-R3C-1: the short name (shown on match cards) gets the same check. */
function shortNameProfanity(v: string | null | undefined): string[] {
  return v ? detectProfanity(v) : [];
}

/** B07-F11: one value of a query param — a repeated param arrives as an array. */
function oneQuery(v: unknown): string | undefined {
  if (Array.isArray(v)) return typeof v[0] === 'string' ? v[0] : undefined;
  return typeof v === 'string' ? v : undefined;
}

export async function createTeam(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    // SC-358: join_policy was silently DROPPED on create while updateTeam
    // accepted it — so a team could only ever be born 'open' and then be changed,
    // leaving a window where an approval-only team was joinable by code. A client
    // that sends a field the sibling endpoint honours should not have it ignored.
    const { sport_id, name, logo_url, city_id, join_policy, short_name } = req.body || {};
    if (!sport_id || !name) {
      return res.status(400).json({ error: 'sport_id and name are required' });
    }
    const cleanName = cleanTeamName(name);
    if (cleanName.error) return res.status(400).json(nameRefusal(cleanName));
    // B07-F11: a malformed city id reached the uuid column (500).
    if (city_id != null && city_id !== '' && !isUuid(city_id)) {
      return res.status(400).json({ error: 'Pick a city from the list.' });
    }
    // Migration 110: the short name the form always asked for is kept now.
    const shortName = normalizeShortName(short_name);
    if (shortName.error) return res.status(400).json({ error: shortName.error, code: 'INVALID_SHORT_NAME' });
    const shortBad = shortNameProfanity(shortName.value);
    if (shortBad.length > 0) return res.status(400).json({ error: 'PROFANITY_DETECTED', detected_words: shortBad });
    if (firstDisallowedImageUrl({ logo_url }, ['logo_url'])) {
      return res.status(400).json({ error: 'logo_url must be an uploaded image URL', code: 'INVALID_IMAGE_URL' });
    }
    // Validate the sport (unknown/malformed/deactivated → clean 400, not a 500).
    const sportErr = await validateSportForCreate(sport_id);
    if (sportErr) return res.status(400).json({ error: sportErr });
    // A unique join code: a clash on teams_join_code_key (two teams made at once, or plain luck) is
    // tried again with a fresh code (P4 scale 0a; the look-up before the insert couldn't close the race).
    const { data: team, error, busy } = await insertWithFreshCode<Record<string, any>>('join_code', () => supabase
      .from('teams')
      .insert({
        sport_id, name: cleanName.value, logo_url: logo_url || null, city_id: city_id || null,
        created_by: userId, join_code: generateJoinCode(),
        ...(shortName.value !== undefined ? { short_name: shortName.value } : {}),
        // Same validation as updateTeam; anything else falls back to the column default.
        ...(join_policy === 'approval' || join_policy === 'open' ? { join_policy } : {}),
      })
      .select('*')
      .single());
    if (busy) return res.status(503).json(CODE_BUSY);
    if (error || !team) return res.status(500).json({ error: sanitizeError(error) || 'Failed to create team' });

    const { error: memberErr } = await supabase
      .from('team_members')
      .insert({ team_id: team.id, user_id: userId, role: 'captain' });
    if (memberErr) {
      // E-055 (Round 6): this was "best effort — return team anyway", which left a
      // team with no captain that nobody could manage, edit or disband. The new,
      // empty team is taken back (archived with why, audit #23) and the maker
      // told to try again.
      await deleteWithReason('teams', [team.id as string], userId, 'team creation failed (no captain row)');
      return res.status(500).json({ error: 'The team wasn’t created. Try again.', code: 'TEAM_NOT_CREATED' });
    }
    return res.json({ team });
  } catch (e: any) {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// GET /teams
export async function listTeams(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const qs = req.query as Record<string, unknown>;
    const sport_id = oneQuery(qs.sport_id);
    const city_id = oneQuery(qs.city_id);
    const mine = oneQuery(qs.mine);
    const q = oneQuery(qs.q);
    if (city_id && !isUuid(city_id)) return res.status(400).json({ error: 'Invalid city_id' });

    // N-RWG1-16 (launch test plan): "My teams" read every membership, then sent every team id back
    // in one `.in('id', …)` — a few hundred ids took the URL past what the gateway accepts, and the
    // list was a 500 for anyone in that many teams. The viewer's membership is now an inner join
    // filtered in the database (the Following feed's way), so the page, its total and the viewer's
    // role (V056) come back in one request, however many teams they are in.
    const myTeams = mine === '1';
    const resolvedSportId = await resolveSportId(sport_id);
    const p = parsePagination(req.query as Record<string, unknown>);
    let query = supabase
      .from('teams')
      // B05 (V027/V098): city and roster size, so same-named teams can be told
      // apart and the Sport Hub row says more than "Cricket team".
      .select(`*, city:cities!city_id(id, name), members:team_members(count)${myTeams ? ', me:team_members!inner(role, user_id)' : ''}`, { count: 'exact' })
      .order('created_at', { ascending: false })
      .range(p.from, p.to);
    // Hard-delete list #6: a disbanded team is in no list — browse, the Sport
    // Hub, "my teams" — and no count built from them.
    query = liveTeams(query);
    if (resolvedSportId) query = query.eq('sport_id', resolvedSportId);
    if (city_id) query = query.eq('city_id', city_id);
    if (q) query = query.ilike('name', `%${escapeLike(String(q))}%`); // audit #30: % and _ are literal
    if (myTeams) query = query.eq('me.user_id', userId);
    else {
      // N-RWG1-14 (launch test plan): a private team showed in everyone's Discover and Sport Hub
      // lists, and tapping it was a dead end (its page refuses non-members, SC-107). Browse lists
      // are public teams only; a member finds their private team under "My teams".
      query = query.eq('is_public', true);
      // Q39: a closed team (last member left after it played) is not offered in Discover.
      query = query.is('closed_at', null);
      // B03 (V245, D3): test teams are hidden from a real viewer's browse lists
      // (Sport hub Teams, Discover) — not from "my teams".
      if (await hideTestFor(userId)) query = excludeTest(query);
    }

    const { data, error, count } = await query;
    if (error && !isRangeError(error)) return res.status(500).json({ error: sanitizeError(error) });
    // SC-359: a browse list handed out every team's join code. Strip per row —
    // the viewer keeps the codes for teams they're actually in.
    const rows = data || [];
    const [myIds, gone] = await Promise.all([
      myTeamIds(userId, rows.map((t: any) => t.id)),
      // N-R7-S147: a deleted account is not counted (its row is kept, the list hides it).
      deletedMemberCounts(rows.map((t: any) => t.id)),
    ]);
    const safe = rows.map(({ members, me, ...t }: any) => {
      t.member_count = Array.isArray(members) ? liveCount(members[0]?.count, t.id, gone) : null;
      t.city_name = t.city?.name ?? null;
      const row = stripJoinCode(t, myIds.has(t.id));
      // V056 (visual review): "My teams" rows carry the viewer's role.
      const myRole = Array.isArray(me) ? me[0]?.role : me?.role;
      return myTeams && myRole ? { ...row, my_role: myRole } : row;
    });
    return res.json({ teams: safe, ...pageMeta(count, p) });
  } catch (e) {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// GET /teams/:id
export async function getTeam(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { id } = req.params;
    if (!isUuid(id)) return res.status(400).json({ error: 'Invalid team id' });
    // Everything here depends only on the team id, and was read in sequence
    // (~5 round-trips, ~1.9 s). One round now; nothing is returned for a
    // private team the viewer is not in.
    const [
      { data: team, error },
      { data: membership },
      { data: members },
      record,
      { count: memberTotal },
      follow,
    ] = await Promise.all([
      // SC-200: embed the city so the team hero can show a real location.
      supabase.from('teams').select('*, city:cities!city_id(id, name)').eq('id', id).maybeSingle(),
      supabase.from('team_members').select('id').eq('team_id', id).eq('user_id', userId).maybeSingle(),
      // SC-79: `!inner` + filter hides soft-deleted members from the roster
      // (belt-and-suspenders alongside the delete-time captaincy transfer).
      pagedRead(() => excludeDeletedEmbed(supabase
        .from('team_members')
        .select('id, role, jersey_number, joined_at, user:user_id!inner (id, name, username, profile_picture_url)')
        .eq('team_id', id), 'user')),
      // SC-293: the team's W/L record (same computeTeamRecord Insights uses).
      computeTeamRecord(id),
      // SC-371: ask the database for the member count (see below).
      supabase.from('team_members').select('id', { count: 'exact', head: true }).eq('team_id', id),
      // E64-023: whether the viewer follows the team, and how many do (left out before migration 178).
      followFields('team', id, userId),
    ]);
    if (error || !team) return res.status(404).json({ error: 'Team not found' });
    // #6: a disbanded team's page says so. A former member is told they can
    // still read the expense history (read-only).
    if ((team as { deleted_at?: string | null }).deleted_at) {
      return res.status(410).json({
        ...teamGone(team as { deleted_reason?: string | null }), // N-RWG2-9: or removed by a moderator
        team: { id: (team as { id: string }).id, name: (team as { name: string }).name },
        former_member: !!membership,
      });
    }
    // Flatten embedded city → flat city_name string; drop the nested object.
    (team as any).city_name = (team as any).city?.name ?? null;
    delete (team as any).city;
    // SC-107: a private team is only readable by its members.
    if (team.is_public === false && !membership) {
      return res.status(403).json({ error: 'This team is private' });
    }
    // SC-293: the team's W/L record — FREE (basic info; the team-detail header
    // showed "— matches / — won" for a team that had actually played, disagreeing
    // with the premium Team Insights). Same computeTeamRecord Insights uses, so
    // header and Insights can't drift. (There is no global TEAM rank — the FE
    // keeps an honest dash for that tile rather than fabricate one.)
    (team as { record?: unknown }).record = record;
    // SC-359: capacity is part of the team's public shape so the UI can show
    // "12/50" and disable Join at the cap instead of letting a user tap into a
    // guaranteed failure.
    // SC-371: member_count was the LENGTH of the loaded members array, which is
    // only ever right because the 50-member cap happens to sit under PostgREST's
    // default page size. That is a coincidence, not a count — one raised cap or
    // one added page and the number silently under-reports. Ask the database.
    // N-R7-S147: less the deleted accounts, which the member list leaves out.
    const realMemberCount = memberTotal != null
      ? liveCount(memberTotal, id, await deletedMemberCounts([id]))
      : (members || []).length;
    (team as { member_count?: number }).member_count = realMemberCount;
    // Oct 2026: no cap — no max_members (older apps then show the plain count), never full.
    (team as { is_full?: boolean }).is_full = false;
    Object.assign(team as object, follow); // E64-023: is_following / follower_count
    // D10 (visual review V148): disbandTeam refuses a team with any match or
    // tournament entry. Saying so up front lets the app show Disband disabled
    // with the reason, instead of a red button that fails on the second tap.
    const [{ count: matchCount }, { count: entryCount }] = await Promise.all([
      supabase.from('matches').select('id', { count: 'exact', head: true }).or(`team_a_id.eq.${id},team_b_id.eq.${id}`),
      supabase.from('tournament_entries').select('id', { count: 'exact', head: true }).eq('team_id', id),
    ]);
    (team as { can_disband?: boolean }).can_disband = (matchCount ?? 0) === 0 && (entryCount ?? 0) === 0;
    const viewerIsMember = !!userId && (members || []).some(
      (m: any) => (m.user?.id ?? m.user_id) === userId,
    );
    // B07-F6: a non-member's pending request, so the page doesn't offer
    // "Request to join" again (and 409) after a reopen.
    if (!viewerIsMember) {
      const { data: reqRow } = await supabase
        .from('team_join_requests').select('status, proposed_by')
        .eq('team_id', id).eq('user_id', userId).maybeSingle();
      // SEC-W-1: an organiser's suggestion isn't the viewer's own request
      (team as { my_request?: 'pending' | null }).my_request = reqRow?.status === 'pending' && !(reqRow as { proposed_by?: string | null }).proposed_by ? 'pending' : null;
    }
    return res.json({ team: stripJoinCode(team as any, viewerIsMember), members: members || [] });
  } catch (e) {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// SC-396: was a byte-for-byte reimplementation of utils/teamAuth.isTeamCaptain.
// Kept as a thin local alias so the call sites read the same, but there is now
// one definition of "is this user the captain".
const isCaptain = (teamId: string, userId: string) => isTeamCaptain(teamId, userId);

// POST /teams/:id/members — captain only
export async function addTeamMember(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    // B02 (V022, D7): a roster change moves people in or out of tournament chats.
    syncAfterSuccess(res, () => syncTournamentChatsForTeam(String(req.params.id)));
    const id = String(req.params.id);
    const { user_id, role, jersey_number } = req.body || {};
    if (!user_id) return res.status(400).json({ error: 'user_id is required' });
    // SC-244: validate the ids before they hit uuid-typed `.eq()` filters — a
    // non-UUID would raise 22P02 → a raw 500. Non-UUID → 400; a well-formed but
    // nonexistent user → 404. (The team_members insert would otherwise 500 on a
    // 23503 FK violation for a missing user.)
    if (!isUuid(id)) return res.status(400).json({ error: 'Invalid team id' });
    if (!isUuid(user_id)) return res.status(400).json({ error: 'Invalid user_id' });
    // B07-F11: a text jersey number reached the integer column (500).
    // Stage 13 · CR3: no top — the integer column's limit only.
    if (jersey_number != null && !(Number.isInteger(jersey_number) && jersey_number >= 0 && jersey_number <= Number.MAX_SAFE_INTEGER)) {
      return res.status(400).json({ error: 'Jersey number must be a whole number, 0 or more.' });
    }
    const { data: userRow } = await supabase.from('users').select('id').eq('id', user_id).maybeSingle();
    if (!userRow) return res.status(404).json({ error: 'User not found' });
    // SC-103: only 'player' and 'vice_captain' may be assigned here. 'captain'
    // is off-limits — captaincy transfer is a separate flow, and minting a 2nd
    // captain breaks the single-captain invariant.
    if (role !== undefined && !['player', 'vice_captain'].includes(role)) {
      return res.status(400).json({ error: "role must be 'player' or 'vice_captain'" });
    }
    // SC-267: any MANAGER (captain or co-captain) may add members — operational.
    // But minting a co-captain (vice_captain) is a CARVE-OUT: captain-only. A
    // co-captain adding a member can only add a plain player.
    const actorRole = await getTeamRole(id, userId);
    if (actorRole !== 'captain' && actorRole !== 'vice_captain') {
      return res.status(403).json({ error: 'Only the captain or a co-captain can add members' });
    }
    const assignedRole = role === 'vice_captain'
      ? (actorRole === 'captain' ? 'vice_captain' : undefined)
      : 'player';
    if (assignedRole === undefined) {
      return res.status(403).json({ error: 'Only the captain can add a co-captain' });
    }
    // B07-F3b: every join path refuses a person blocked (either direction) with
    // a current member; the captain-add path skipped it, putting someone into a
    // team and its chat with a person they blocked. Same gate, and the answer
    // doesn't say who blocked whom. Re-audit round 10 N10-6: nor THAT a block exists — the same answer as a player who
    // can't be added yet (PD-5), not a line of its own.
    const blockedWithTarget = await blockedUserIds(user_id);
    if (blockedWithTarget.size > 0) {
      const { data: current } = await pagedRead(() => supabase.from('team_members').select('user_id').eq('team_id', id));
      if ((current ?? []).some((m) => blockedWithTarget.has(m.user_id as string))) {
        return res.status(403).json(CANT_ADD_YET);
      }
    }
    // SC-359: adding someone back IS the undo for a removal. Clearing the ban
    // here means a mistaken removal is never permanent and needs no separate
    // "unban" step the captain has to discover.
    await supabase.from('team_bans').delete().eq('team_id', id).eq('user_id', user_id);

    const { data, error } = await supabase
      .from('team_members')
      .insert({ team_id: id, user_id, role: assignedRole, jersey_number: jersey_number ?? null })
      .select('*')
      .single();
    if ((error as { code?: string } | null)?.code === '23505') {
      return res.status(409).json({ error: 'Already a member of this team', code: 'ALREADY_MEMBER' });
    }
    if (error) return res.status(500).json({ error: sanitizeError(error) });

    // E64-004: added by the captain — a request of theirs (waiting, or declined by mistake) is settled
    // as approved, so it doesn't sit in the queue or keep its cooldown. Best-effort.
    try {
      const { data: open } = await supabase.from('team_join_requests').select('id, status')
        .eq('team_id', id).eq('user_id', user_id).maybeSingle();
      if (open && (open.status === 'pending' || open.status === 'rejected')) {
        await supabase.from('team_join_requests')
          .update({ status: 'approved', decided_by: userId, decided_at: new Date().toISOString() })
          .eq('id', open.id);
        await clearJoinRequestNotifications(id, user_id);
      }
    } catch { /* best-effort */ }

    // Notify the added user (consent-by-notification; they can self-leave).
    // Block-respecting, best-effort — never fail the add.
    try {
      const { data: team } = await supabase.from('teams').select('name').eq('id', id).maybeSingle();
      await notifyUnlessBlocked(userId, {
        userId: user_id,
        type: 'added_to_team',
        title: 'Added to a team',
        body: `You were added to ${team?.name ?? 'a team'}.`,
        data: { teamId: id, actorId: userId },
      });
    } catch { /* best-effort */ }
    return res.json({ member: data });
  } catch (e) {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// DELETE /teams/:id/members/:userId — captain or self
export async function removeTeamMember(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    // B02 (V022, D7): a roster change moves people in or out of tournament chats.
    syncAfterSuccess(res, () => syncTournamentChatsForTeam(String(req.params.id)));
    const id = String(req.params.id);
    const targetUserId = String(req.params.userId);
    // SC-244: guard malformed ids before they hit uuid-typed filters (else 500).
    if (!isUuid(id)) return res.status(400).json({ error: 'Invalid team id' });
    if (!isUuid(targetUserId)) return res.status(400).json({ error: 'Invalid user id' });
    // SC-267: removing SOMEONE ELSE requires a manager (captain or co-captain).
    // Self-removal is always allowed (any member may leave). CARVE-OUT: a
    // co-captain may remove PLAYERS only — removing the captain or another
    // co-captain is captain-only (managing co-captains is a captain power). So
    // the gate checks the TARGET's role, not just the actor's.
    if (targetUserId !== userId) {
      const actorRole = await getTeamRole(id, userId);
      if (actorRole !== 'captain' && actorRole !== 'vice_captain') {
        return res.status(403).json({ error: 'Only the captain, a co-captain, or the member themselves can remove' });
      }
      if (actorRole === 'vice_captain') {
        const targetRole = await getTeamRole(id, targetUserId);
        if (targetRole === 'captain' || targetRole === 'vice_captain') {
          return res.status(403).json({ error: 'Only the captain can remove the captain or a co-captain' });
        }
      }
    }

    // SC-243: a captain who SELF-leaves must not strand the team without a
    // captain (headless → nobody can manage or even disband it). When the
    // leaver is the captain and other members remain, hand captaincy to the
    // longest-tenured remaining member via the atomic transfer_team_captaincy
    // RPC (migration 037) FIRST, THEN remove the (now-demoted) ex-captain.
    // Ordering is the atomicity guarantee: captaincy has already moved before
    // the ex-captain row is deleted, so the dangerous half-apply (captain
    // removed + zero captains) is impossible. The only non-atomic gap —
    // transfer succeeds, delete fails — leaves a valid, captained team (the
    // ex-captain is a player again), which is recoverable, never orphaned.
    // A captain who is the LAST member disbands the team if it's clean (no
    // matches/tournament entries), mirroring disbandTeam's orphan guard.
    if (targetUserId === userId && (await isCaptain(id, userId))) {
      // SC-267: prefer a co-captain (vice_captain) as heir, then the oldest
      // member — aligning this JS self-leave path with RPCs 037/046, which
      // already prefer vice_captain. Before SC-267 this picked oldest-only, so
      // the successor differed by HOW the captain departed (self-leave vs
      // account-delete). Now consistent: the co-captain inherits either way.
      const { data: others } = await pagedRead(() => supabase
        .from('team_members')
        .select('user_id, role, joined_at')
        .eq('team_id', id)
        .neq('user_id', userId)
        .order('joined_at', { ascending: true, nullsFirst: true })
        .order('user_id', { ascending: true }));
      const list = others ?? [];
      const heir = (list.find((m) => m.role === 'vice_captain')?.user_id
        ?? list[0]?.user_id) as string | undefined;
      if (heir) {
        const { error: tErr } = await supabase.rpc('transfer_team_captaincy', {
          p_team_id: id,
          p_actor_id: userId,
          p_target_id: heir,
        });
        if (tErr) return res.status(400).json({ error: sanitizeError(tErr) });
        // Audit #23: archived (who and why), not erased.
        const { error: dErr } = await deleteMatching('team_members', (q) => q.eq('team_id', id).eq('user_id', userId), userId, 'left the team (captaincy passed on)');
        if (dErr) return res.status(500).json({ error: sanitizeError({ message: dErr }) });
        return res.json({ removed: true, captaincy_transferred_to: heir });
      }
      // Last member leaving → the team is disbanded if it has no match
      // history or tournament entries (same guard as disbandTeam). If it does,
      // they leave and the now-memberless team stays as a historical record.
      const { count: matchCount } = await supabase
        .from('matches')
        .select('id', { count: 'exact', head: true })
        .or(`team_a_id.eq.${id},team_b_id.eq.${id}`);
      const { count: entryCount } = await supabase
        .from('tournament_entries')
        .select('id', { count: 'exact', head: true })
        .eq('team_id', id);
      if ((matchCount ?? 0) === 0 && (entryCount ?? 0) === 0) {
        // Hard-delete list #6: disbanded, not deleted — recorded as the last
        // member leaving. Their membership row stays (they are its last former
        // member, and keep the expense history), and so do the expenses.
        try {
          await softDisbandTeam(id, userId, 'last_member_left');
        } catch (err) {
          return res.status(500).json({ error: sanitizeError(err as { message?: string }) });
        }
        return res.json({ removed: true, team_disbanded: true });
      }
      const { error: dErr } = await deleteMatching('team_members', (q) => q.eq('team_id', id).eq('user_id', userId), userId, 'left the team (last member)'); // audit #23
      if (dErr) return res.status(500).json({ error: sanitizeError({ message: dErr }) });
      // Q39 (Dipak, 21 Nov 2026: A) · N-R6-E020: the empty team with history is closed — nobody can
      // join or ask to, it leaves Discover and search; its page and history stay. Requests still
      // waiting are answered (rejected): nobody is left to answer them. Best-effort before 166.
      const closedAt = new Date().toISOString();
      await supabase.from('teams').update({ closed_at: closedAt }).eq('id', id).is('closed_at', null).then(() => undefined, () => undefined);
      await supabase.from('team_join_requests').update({ status: 'rejected', decided_at: closedAt })
        .eq('team_id', id).eq('status', 'pending').then(() => undefined, () => undefined);
      return res.json({ removed: true, team_empty: true, team_closed: true });
    }

    // Audit #23: archived with who removed them (or that they left).
    const del = await deleteMatching('team_members', (q) => q.eq('team_id', id).eq('user_id', targetUserId), userId,
      targetUserId === userId ? 'left the team' : 'removed by a team manager');
    const gone = del.ids;
    if (del.error) return res.status(500).json({ error: sanitizeError({ message: del.error }) });
    // B07-F22: removing a non-member answered "removed, banned" while nothing
    // was removed and the ban write failed silently.
    if (!gone || gone.length === 0) return res.status(404).json({ error: 'Not a member of this team.' });

    // SC-359: a ban is written ONLY when a manager removed SOMEONE ELSE. The
    // earlier self-removal branch covers just the CAPTAIN leaving (heir transfer
    // / last-member disband) — a plain member leaving voluntarily falls through
    // to here, so this needs its own explicit self-check. Without it a voluntary
    // leaver was banned from their own team, which inverts the whole feature.
    const isSelfLeave = targetUserId === userId;
    if (!isSelfLeave) {
      const { error: banErr } = await supabase
        .from('team_bans')
        .upsert({ team_id: id, user_id: targetUserId, banned_by: userId }, { onConflict: 'team_id,user_id' });
      if (banErr) return res.json({ removed: true, banned: false });
      // Drop any pending request too, or the removed user's stale request could
      // be approved straight back in.
      await deleteMatching('team_join_requests', (q) => q.eq('team_id', id).eq('user_id', targetUserId), userId, 'removed from the team'); // audit #23
    }

    return res.json({ removed: true, banned: !isSelfLeave });
  } catch (e) {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// PATCH /teams/:id/members/:userId/role — captaincy transfer + co-captain manage.
// Three transitions (SC-267):
//   role='captain'      → transfer captaincy (Option A) — captain-only, atomic RPC
//                         (migration 037; single-statement promote+demote so the
//                         one-captain invariant is never observably broken).
//   role='vice_captain' → promote a player to co-captain — CARVE-OUT, captain-only.
//   role='player'       → demote a co-captain — captain-only, OR a co-captain
//                         stepping down (self). The captain can't be demoted here.
export async function updateMemberRole(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const id = String(req.params.id);
    const targetUserId = String(req.params.userId);
    const { role } = req.body || {};
    if (!isUuid(id)) return res.status(400).json({ error: 'Invalid team id' });
    if (!isUuid(targetUserId)) return res.status(400).json({ error: 'Invalid user id' });
    if (!['captain', 'vice_captain', 'player'].includes(role)) {
      return res.status(400).json({ error: "role must be 'captain', 'vice_captain', or 'player'" });
    }

    const [actorRole, targetRole] = await Promise.all([
      getTeamRole(id, userId),
      getTeamRole(id, targetUserId),
    ]);
    if (targetRole === null) return res.status(404).json({ error: 'Member not found on this team' });

    // ── Transfer captaincy — captain-only, atomic RPC. ──
    if (role === 'captain') {
      // Round 6: the role check first — a co-captain naming themselves was told 'You are already the captain'.
      if (actorRole !== 'captain') return res.status(403).json({ error: 'Only the captain can transfer captaincy' });
      if (targetUserId === userId) return res.status(400).json({ error: 'You are already the captain' });
      const { error } = await supabase.rpc('transfer_team_captaincy', {
        p_team_id: id, p_actor_id: userId, p_target_id: targetUserId,
      });
      if (error) return res.status(400).json({ error: sanitizeError(error) });
      return res.json({ success: true });
    }

    // ── Promote to co-captain — CARVE-OUT: captain-only. ──
    if (role === 'vice_captain') {
      if (actorRole !== 'captain') return res.status(403).json({ error: 'Only the captain can add a co-captain' });
      if (targetRole === 'captain') return res.status(400).json({ error: 'That member is the captain' });
      if (targetRole === 'vice_captain') return res.status(409).json({ error: 'Already a co-captain' });
      const { error } = await supabase
        .from('team_members').update({ role: 'vice_captain' }).eq('team_id', id).eq('user_id', targetUserId);
      if (error) return res.status(500).json({ error: sanitizeError(error) });
      // Notify the new co-captain — ungated responsibility (sibling of added_to_team).
      try {
        const { data: team } = await supabase.from('teams').select('name').eq('id', id).maybeSingle();
        void notifyUsers([targetUserId], {
          type: 'added_as_co_captain',
          title: 'You’re a co-captain',
          body: `You were made a co-captain of ${team?.name ?? 'a team'}.`,
          data: { teamId: id },
        }, { actorId: userId });
      } catch { /* best-effort */ }
      return res.json({ success: true });
    }

    // ── Demote to player — captain-only, OR a co-captain stepping down (self). ──
    if (targetRole === 'captain') {
      return res.status(400).json({ error: 'Transfer captaincy first — the captain can’t be demoted directly.' });
    }
    const isSelfStepDown = targetUserId === userId && actorRole === 'vice_captain';
    if (actorRole !== 'captain' && !isSelfStepDown) {
      return res.status(403).json({ error: 'Only the captain can demote a co-captain' });
    }
    if (targetRole === 'player') return res.json({ success: true }); // already a player — idempotent
    const { error } = await supabase
      .from('team_members').update({ role: 'player' }).eq('team_id', id).eq('user_id', targetUserId);
    if (error) return res.status(500).json({ error: sanitizeError(error) });
    return res.json({ success: true });
  } catch (e) {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// PATCH /teams/:id — captain OR co-captain (operational).
export async function updateTeam(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const id = String(req.params.id);
    if (!isUuid(id)) return res.status(400).json({ error: 'Invalid team id' });
    if (!(await isTeamManager(id, userId))) {
      return res.status(403).json({ error: 'Only the captain or a co-captain can update the team' });
    }
    const allowed: Record<string, any> = {};
    const { name, logo_url, city_id, is_public, join_policy, short_name } = req.body || {};
    const cleanName: ReturnType<typeof cleanTeamName> = name !== undefined ? cleanTeamName(name) : {};
    if (cleanName.error) return res.status(400).json(nameRefusal(cleanName));
    if (city_id != null && city_id !== '' && !isUuid(city_id)) {
      return res.status(400).json({ error: 'Pick a city from the list.' });
    }
    if (is_public !== undefined && typeof is_public !== 'boolean') {
      return res.status(400).json({ error: 'is_public must be true or false' });
    }
    // Migration 110: short_name is saved on edit (it was silently dropped).
    const shortName = normalizeShortName(short_name);
    if (shortName.error) return res.status(400).json({ error: shortName.error, code: 'INVALID_SHORT_NAME' });
    const shortBad = shortNameProfanity(shortName.value);
    if (shortBad.length > 0) return res.status(400).json({ error: 'PROFANITY_DETECTED', detected_words: shortBad });
    if (firstDisallowedImageUrl({ logo_url }, ['logo_url'])) {
      return res.status(400).json({ error: 'logo_url must be an uploaded image URL', code: 'INVALID_IMAGE_URL' });
    }
    if (join_policy !== undefined && !['open', 'approval'].includes(join_policy)) {
      return res.status(400).json({ error: "join_policy must be 'open' or 'approval'" });
    }
    if (cleanName.value !== undefined) allowed.name = cleanName.value;
    if (logo_url !== undefined) allowed.logo_url = logo_url;
    if (city_id !== undefined) allowed.city_id = city_id || null;
    if (is_public !== undefined) allowed.is_public = is_public;
    if (join_policy !== undefined) allowed.join_policy = join_policy;
    if (shortName.value !== undefined) allowed.short_name = shortName.value;
    allowed.updated_at = new Date().toISOString();
    // N-R7-S167 (SIDE-C2-2): fixtures keep a copy of the side's name (team_a_name / team_b_name,
    // written when they are drawn), so read the old name to carry a rename onto them.
    const { data: before } = allowed.name !== undefined
      ? await supabase.from('teams').select('name').eq('id', id).maybeSingle()
      : { data: null };
    const { data, error } = await supabase.from('teams').update(allowed).eq('id', id).select('*').single();
    if (error) return res.status(500).json({ error: sanitizeError(error) });
    const oldName = (before as { name?: string | null } | null)?.name;
    if (allowed.name !== undefined && oldName && oldName !== allowed.name) {
      // Only rows of this team that still show its old name: a 'TBD' or free-text label stays.
      try {
        const ra = await supabase.from('matches').update({ team_a_name: allowed.name }).eq('team_a_id', id).eq('team_a_name', oldName);
        const rb = await supabase.from('matches').update({ team_b_name: allowed.name }).eq('team_b_id', id).eq('team_b_name', oldName);
        const err = ra.error ?? rb.error;
        if (err) console.warn('[teams] rename: match names not updated', err.message);
      } catch (e) {
        console.warn('[teams] rename: match names not updated', (e as Error)?.message);
      }
    }
    return res.json({ team: data });
  } catch (e) {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// SC-267: shared join-request creation — the member-check, the block gate (both
// directions, same as instant-join), the dup-pending guard, and the 24h
// re-request cooldown after a rejection. Returns {status, body} to forward. Used
// by joinTeamByCode (approval policy) AND requestToJoin (public browse).
const REREQUEST_COOLDOWN_MS = 24 * 60 * 60 * 1000;

async function createJoinRequest(
  teamId: string,
  userId: string,
  teamName: string | null,
): Promise<{ status: number; body: any }> {
  const { data: existing } = await supabase
    .from('team_members').select('id').eq('team_id', teamId).eq('user_id', userId).maybeSingle();
  // N-R7-409 (SIDE-C6-4): the team id comes back so the app can offer 'Open team'.
  if (existing) return { status: 409, body: { error: 'Already a member of this team', team_id: teamId } };

  // SC-359: a removed user can't request either, and there's no point queueing a
  // request for a team that's already full.
  const gate = await joinGate(teamId, userId);
  if (gate) return { status: gate.status, body: gate.body };

  // Block gate — a user blocked (either direction) with ANY current member can't
  // even request (the team chat is a shared private space). Same as instant-join.
  const blocked = await blockedUserIds(userId);
  if (blocked.size > 0) {
    const { data: members } = await pagedRead(() => supabase.from('team_members').select('user_id').eq('team_id', teamId));
    if ((members ?? []).some((m) => blocked.has(m.user_id as string))) {
      return { status: 403, body: { error: 'You can’t join this team.', code: 'BLOCKED_FROM_TEAM' } };
    }
  }

  // One row per (team,user) — re-request flips the same row back to pending.
  const { data: prior } = await supabase
    .from('team_join_requests').select('id, status, decided_at, proposed_by')
    .eq('team_id', teamId).eq('user_id', userId).maybeSingle();
  if (prior) {
    // SEC-W-1: an organiser suggested this player; their own request now stands in its place (still pending)
    if (prior.status === 'pending' && (prior as { proposed_by?: string | null }).proposed_by) {
      const { error } = await supabase.from('team_join_requests').update({ proposed_by: null, requested_at: new Date().toISOString() }).eq('id', prior.id);
      if (error) return { status: 500, body: { error: sanitizeError(error) } };
      return { status: 200, body: { requested: true } };
    }
    if (prior.status === 'pending') {
      return { status: 409, body: { error: 'You already have a pending request to join this team.' } };
    }
    if (prior.status === 'rejected' && prior.decided_at) {
      const since = Date.now() - new Date(prior.decided_at).getTime();
      if (since < REREQUEST_COOLDOWN_MS) {
        const hrs = Math.ceil((REREQUEST_COOLDOWN_MS - since) / 3600000);
        // E64-004: the captain can undo a decline or add them straight away — say so.
        return { status: 429, body: { error: `Your last request was declined. You can request again in about ${hrs}h, or ask the captain to add you.`, code: 'REQUEST_COOLDOWN' } };
      }
    }
    const { error } = await supabase.from('team_join_requests')
      .update({ status: 'pending', requested_at: new Date().toISOString(), decided_by: null, decided_at: null })
      .eq('id', prior.id);
    if (error) return { status: 500, body: { error: sanitizeError(error) } };
  } else {
    const { error } = await supabase.from('team_join_requests').insert({ team_id: teamId, user_id: userId, status: 'pending' });
    if ((error as { code?: string } | null)?.code === '23505') {
      return { status: 409, body: { error: 'You already have a pending request to join this team.' } };
    }
    if (error) return { status: 500, body: { error: sanitizeError(error) } };
  }

  // Notify the managers (captain + co-captains) — ungated (actionable).
  try {
    const { data: mgrs } = await pagedRead(() => supabase
      .from('team_members').select('user_id').eq('team_id', teamId).in('role', ['captain', 'vice_captain']));
    const mgrIds = (mgrs ?? []).map((m) => m.user_id as string).filter((uid) => uid !== userId);
    if (mgrIds.length > 0) {
      const { data: requester } = await supabase.from('users').select('name').eq('id', userId).maybeSingle();
      void notifyUsers(mgrIds, {
        type: 'team_join_requested',
        title: 'New join request',
        body: `${requester?.name ?? 'Someone'} wants to join ${teamName ?? 'your team'}.`,
        data: { teamId, requesterId: userId },
      }, { actorId: userId });
    }
  } catch { /* best-effort */ }

  return { status: 200, body: { requested: true } };
}

/**
 * F-58 · a request that has been decided is not still waiting to be read.
 *
 * "New join request" is an ACTIONABLE notification: it is sent ungated, to every
 * manager, because someone has to do something about it. The moment one of them
 * does, it stops being actionable — but nothing ever marked it read, so the
 * bell kept saying "All · 1" hours after the request had been approved, and
 * every other manager was still being asked to decide something already decided.
 *
 * Marking it read rather than deleting it: the request genuinely happened, and
 * the row is how a manager finds their way back to the team. It just is not new
 * any more. Matches on the same (team, requester) pair the notification was
 * created with.
 */
async function clearJoinRequestNotifications(teamId: string, requesterId: string): Promise<void> {
  await supabase
    .from('notifications')
    .update({ read: true })
    .eq('type', 'team_join_requested')
    .eq('read', false)
    .eq('data->>teamId', teamId)
    .eq('data->>requesterId', requesterId);
}

/**
 * The instant join shared by join-by-code on an 'open' team and — decision D8
 * (visual review V136/V153) — the team page's "Join team" on a public, open
 * team. Every gate the code path had applies to both: already a member, the
 * removed-user ban and capacity (joinGate), and blocks with any member.
 */
async function joinOpenTeam(team: { id: string; name: string }, userId: string): Promise<{ status: number; body: unknown }> {
  const reply = (status: number, body: unknown) => ({ status, body });
    // Check not already a member
    const { data: existing } = await supabase
      .from('team_members')
      .select('id')
      .eq('team_id', team.id)
      .eq('user_id', userId)
      .maybeSingle();
    if (existing) return reply(409, { error: 'Already a member of this team', team_id: team.id }); // N-R7-S43 / N-R7-409: + team id for 'Open team'

    // SC-359: removed-user + capacity gates, shared by every join path.
    const gate = await joinGate(team.id, userId);
    if (gate) return reply(gate.status, gate.body);

    // Block gate: the team chat is shared with every member, so a user blocked
    // (either direction) with ANY current member can't join — otherwise a block
    // is bypassed into a private shared space. Reuses blocks.ts.
    const blocked = await blockedUserIds(userId);
    if (blocked.size > 0) {
      const { data: members } = await pagedRead(() => supabase
        .from('team_members').select('user_id').eq('team_id', team.id));
      if ((members ?? []).some((m) => blocked.has(m.user_id as string))) {
        return reply(403, { error: 'You can’t join this team.', code: 'BLOCKED_FROM_TEAM' });
      }
    }

    const { data: member, error } = await supabase
      .from('team_members')
      .insert({ team_id: team.id, user_id: userId, role: 'player' })
      .select('*')
      .single();
    // SC-64: a same-user concurrent join races past the pre-check above and both
    // inserts hit UNIQUE(team_id,user_id). The unique violation (23505) means the
    // caller is already a member — map it to a clean 409, never a raw 500. (The
    // SC-44 backstop only scrubs the 5xx *message*; it can't know a 500 here was
    // really an idempotent already-member condition, so we special-case it.)
    if ((error as { code?: string } | null)?.code === '23505') {
      return reply(409, { error: 'Already a member of this team', team_id: team.id });
    }
    if (error) return reply(500, { error: sanitizeError(error) });
    // B02 (V022, D7): joining puts you in your team's tournament chats.
    inBackground(syncTournamentChatsForTeam(team.id as string), 'syncTournamentChatsForTeam'); // audit #99
    return reply(200, { team, member });
}

// POST /teams/join  { join_code }
export async function joinTeamByCode(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { join_code } = req.body || {};
    // B07-F11: a number or a list reached `.toUpperCase()` (500).
    if (typeof join_code !== 'string' || !join_code.trim()) return res.status(400).json({ error: 'join_code is required' });
    const { data: team } = await supabase
      .from('teams')
      .select('id, name, short_name, sport_id, join_policy, deleted_at, kind')
      .eq('join_code', join_code.trim().toUpperCase())
      .maybeSingle();
    // Badminton gap 2: a singles / doubles entry's hidden team can't be joined.
    if (!team || (team as { kind?: string }).kind === 'entry') return res.status(404).json({ error: 'Invalid team code' });
    // Hard-delete list #6: a disbanded team's invite code joins nobody.
    if ((team as { deleted_at?: string | null }).deleted_at) return res.status(410).json(TEAM_DISBANDED);
    // Q39: nor a closed one's.
    if (await teamIsClosed(team.id)) return res.status(409).json(TEAM_CLOSED);

    // SC-267: 'approval' policy → the code proves the captain shared it, but a
    // manager still confirms. Route through the request flow instead of joining.
    if ((team as any).join_policy === 'approval') {
      const r = await createJoinRequest(team.id, userId, team.name);
      return res.status(r.status).json(r.body);
    }

    // 'open' policy → instant join (unchanged — the WhatsApp-code common case).
    const r = await joinOpenTeam(team as { id: string; name: string }, userId);
    return res.status(r.status).json(r.body);
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// GET /teams/:id/bans — SC-359: who was removed. Without this the ban state is
// invisible: a captain would see someone simply never come back and have no way
// to tell whether they left or were removed, let alone undo it. Managers only.
export async function listTeamBans(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  const id = String(req.params.id);
  if (!isUuid(id)) return res.status(400).json({ error: 'Invalid team id' });
  if (!(await isTeamManager(id, userId))) {
    return res.status(403).json({ error: 'Only the captain or a co-captain can see removed members' });
  }
  const { data, error } = await pagedRead(() => supabase
    .from('team_bans')
    .select('user_id, created_at, user:users!user_id(id, name, username, profile_picture_url)')
    .eq('team_id', id)
    .order('created_at', { ascending: false }));
  if (error) return res.status(500).json({ error: sanitizeError(error) });
  return res.json({ bans: data ?? [], data: data ?? [] });
}

// DELETE /teams/:id/bans/:userId — SC-359: explicit undo. Adding the member back
// also clears the ban (see addTeamMember); this exists so a captain can lift a
// removal WITHOUT immediately re-adding the person, letting them choose to
// rejoin themselves.
export async function unbanTeamMember(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  const id = String(req.params.id);
  const targetUserId = String(req.params.userId);
  if (!isUuid(id) || !isUuid(targetUserId)) return res.status(400).json({ error: 'Invalid id' });
  if (!(await isTeamManager(id, userId))) {
    return res.status(403).json({ error: 'Only the captain or a co-captain can undo a removal' });
  }
  // E-024 (Round 6): it answered "unbanned" for someone who was never removed
  // (B07-F22's removal fix, the other way round). Now 404, and the lifted ban is
  // archived with who lifted it (audit #23).
  const del = await deleteMatching('team_bans', (q) => q.eq('team_id', id).eq('user_id', targetUserId), userId, 'removal undone by a team manager');
  if (del.error) return res.status(500).json({ error: sanitizeError({ message: del.error }) });
  if (del.ids.length === 0) return res.status(404).json({ error: 'This person isn’t removed from the team.', code: 'NOT_BANNED' });
  return res.json({ unbanned: true });
}

// DELETE /teams/:id — disband a team (captain only).
// Removes members + the team row. Refuses if the team has any matches or
// tournament entries tied to it, to avoid orphaning historical records.
export async function disbandTeam(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const id = String(req.params.id);
    if (!isUuid(id)) return res.status(400).json({ error: 'Invalid team id' });
    if (!(await isCaptain(id, userId))) {
      return res.status(403).json({ error: 'Only the captain can disband the team' });
    }

    // Block disband if the team is referenced by any match (as A or B).
    const { count: matchCount } = await supabase
      .from('matches')
      .select('id', { count: 'exact', head: true })
      .or(`team_a_id.eq.${id},team_b_id.eq.${id}`);
    if ((matchCount ?? 0) > 0) {
      return res.status(409).json({
        error: 'This team has match history and can\u2019t be disbanded. Remove it from matches first.',
      });
    }

    // Block disband if the team has tournament entries.
    const { count: entryCount } = await supabase
      .from('tournament_entries')
      .select('id', { count: 'exact', head: true })
      .eq('team_id', id);
    if ((entryCount ?? 0) > 0) {
      return res.status(409).json({
        error: 'This team is entered in a tournament and can\u2019t be disbanded yet.',
      });
    }

    // Hard-delete list #6: disbanded, not deleted — recorded as the captain's
    // disband. The members (now former members) and every expense stay.
    const done = await softDisbandTeam(id, userId, 'captain_disband');
    if (!done) return res.status(410).json(TEAM_DISBANDED);
    return res.json({ success: true });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// ─── Join requests (SC-267) ───────────────────────────────────────────────────

// POST /teams/:id/join-requests — request to join a PUBLIC team by id (the
// browse companion to joinTeamByCode). Private teams aren't browsable → the code
// is required. Browsing never grants instant-join even on an 'open' team: the
// code is the shared secret that does.
export async function requestToJoin(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const id = String(req.params.id);
    if (!isUuid(id)) return res.status(400).json({ error: 'Invalid team id' });
    const { data: team } = await supabase
      .from('teams').select('id, name, is_public, join_policy').eq('id', id).maybeSingle();
    if (!team) return res.status(404).json({ error: 'Team not found' });
    if (team.is_public === false) {
      return res.status(403).json({ error: 'This team is private. Use its join code to request to join.' });
    }
    // D8 (visual review V136/V153): Edit team promises "Approval required: off —
    // anyone joins instantly", but the team page still filed a request that a
    // captain had to approve. A public team with approval off now takes the join
    // straight away, through the same gates as the code path.
    if ((team as { join_policy?: string }).join_policy === 'open') {
      const joined = await joinOpenTeam(team as { id: string; name: string }, userId);
      return res.status(joined.status).json(joined.status === 200 ? { ...(joined.body as object), joined: true } : joined.body);
    }
    const r = await createJoinRequest(team.id, userId, team.name);
    return res.status(r.status).json(r.body);
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// GET /teams/:id/join-requests — managers (captain or co-captain) see pending requests.
export async function listJoinRequests(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const id = String(req.params.id);
    if (!isUuid(id)) return res.status(400).json({ error: 'Invalid team id' });
    // The manager check and the read together; nothing is returned unless the
    // check passes.
    // E64-004 (E2E cricket 64): ?include=declined also lists the requests declined in the last day (the
    // re-request cooldown), so a captain who declined by mistake can approve instead. Without it (an older
    // app), pending only, as before.
    const withDeclined = req.query?.include === 'declined';
    const [isManager, { data }, declined] = await Promise.all([
      isTeamManager(id, userId),
      pagedRead(() => excludeDeletedEmbed(supabase
        .from('team_join_requests')
        .select('id, user_id, status, requested_at, proposed_by, proposer:proposed_by (id, name, username), user:user_id!inner (id, name, username, profile_picture_url)') // SEC-W-1: who suggested it
        .eq('team_id', id)
        .eq('status', 'pending')
        .order('requested_at', { ascending: true }), 'user')),
      withDeclined
        ? pagedRead(() => excludeDeletedEmbed(supabase
          .from('team_join_requests')
          .select('id, user_id, status, requested_at, decided_at, user:user_id!inner (id, name, username, profile_picture_url)')
          .eq('team_id', id)
          .eq('status', 'rejected')
          .gte('decided_at', new Date(Date.now() - REREQUEST_COOLDOWN_MS).toISOString())
          .order('decided_at', { ascending: false }), 'user'))
        : Promise.resolve({ data: null }),
    ]);
    if (!isManager) {
      return res.status(403).json({ error: 'Only the captain or a co-captain can view join requests' });
    }
    return res.json({ requests: data ?? [], ...(withDeclined ? { declined: (declined as { data?: unknown[] | null }).data ?? [] } : {}) });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// PATCH /teams/:id/join-requests/:userId  { status: 'approved' | 'rejected' } — manager decides.
export async function decideJoinRequest(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    // B02 (V022, D7): a roster change moves people in or out of tournament chats.
    syncAfterSuccess(res, () => syncTournamentChatsForTeam(String(req.params.id)));
    const id = String(req.params.id);
    const targetUserId = String(req.params.userId);
    const { status } = req.body || {};
    if (!isUuid(id)) return res.status(400).json({ error: 'Invalid team id' });
    if (!isUuid(targetUserId)) return res.status(400).json({ error: 'Invalid user id' });
    if (!['approved', 'rejected'].includes(status)) {
      return res.status(400).json({ error: "status must be 'approved' or 'rejected'" });
    }
    if (!(await isTeamManager(id, userId))) {
      return res.status(403).json({ error: 'Only the captain or a co-captain can decide join requests' });
    }
    const { data: reqRow } = await supabase
      .from('team_join_requests').select('id, status')
      .eq('team_id', id).eq('user_id', targetUserId).maybeSingle();
    // E64-004: a request declined by mistake can be approved after all (the undo). Nothing else
    // changes a decided request.
    const undoDecline = !!reqRow && reqRow.status === 'rejected' && status === 'approved';
    if (!reqRow || (reqRow.status !== 'pending' && !undoDecline)) {
      return res.status(404).json({ error: 'No pending request from this user' });
    }

    if (status === 'approved') {
      // SC-359: re-check ban + capacity at APPROVAL time, not just at request
      // time — the team can fill up (or the user be removed again) while a
      // request sits pending, and approving must not blow past the cap.
      const gate = await joinGate(id, targetUserId);
      if (gate) return res.status(gate.status).json(gate.body);
      // Phase 5 security S-17: PD-5 — re-checked at approval too. A request made before the limits applied (or
      // before a parent withdrew) put a limited child into the team and its chat when approved.
      if ((await limitedAmong([targetUserId])).has(targetUserId)) {
        return res.status(403).json(CANT_ADD_YET);
      }

      // Re-check the block gate — a block may have landed BETWEEN request and
      // approve (the both-ends gate). Same semantics as instant-join.
      const blocked = await blockedUserIds(targetUserId);
      if (blocked.size > 0) {
        const { data: members } = await pagedRead(() => supabase.from('team_members').select('user_id').eq('team_id', id));
        if ((members ?? []).some((m) => blocked.has(m.user_id as string))) {
          return res.status(403).json(CANT_ADD_YET); // re-audit round 10 N10-6: not "a block exists with a team member"
        }
      }
      // Insert the member (reuse joinTeamByCode's 23505 race guard — an idempotent
      // already-member is fine, not a 500).
      const { error: insErr } = await supabase
        .from('team_members').insert({ team_id: id, user_id: targetUserId, role: 'player' });
      if (insErr && (insErr as { code?: string }).code !== '23505') {
        return res.status(500).json({ error: sanitizeError(insErr) });
      }
    }

    await supabase.from('team_join_requests')
      .update({ status, decided_by: userId, decided_at: new Date().toISOString() })
      .eq('id', reqRow.id);

    // F-58: it has been decided, so it is no longer waiting on anyone —
    // including the OTHER managers who were asked at the same time.
    try { await clearJoinRequestNotifications(id, targetUserId); } catch { /* best-effort */ }

    // Notify the requester — ungated.
    try {
      const { data: team } = await supabase.from('teams').select('name').eq('id', id).maybeSingle();
      void notifyUsers([targetUserId], {
        type: status === 'approved' ? 'team_join_approved' : 'team_join_rejected',
        title: status === 'approved' ? 'Request approved' : 'Request declined',
        body: status === 'approved'
          ? `You’re now a member of ${team?.name ?? 'the team'}.`
          : `Your request to join ${team?.name ?? 'the team'} was declined.`,
        data: { teamId: id },
      }, { actorId: userId });
    } catch { /* best-effort */ }

    return res.json({ success: true });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// DELETE /teams/:id/join-requests/me — the requester withdraws their pending request.
export async function withdrawJoinRequest(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const id = String(req.params.id);
    if (!isUuid(id)) return res.status(400).json({ error: 'Invalid team id' });
    const { data: reqRow } = await supabase
      .from('team_join_requests').select('id, status')
      .eq('team_id', id).eq('user_id', userId).maybeSingle();
    if (!reqRow || reqRow.status !== 'pending') {
      return res.status(404).json({ error: 'No pending request to withdraw' });
    }
    await supabase.from('team_join_requests')
      .update({ status: 'withdrawn', decided_at: new Date().toISOString() })
      .eq('id', reqRow.id);
    // F-58: withdrawn counts too — asking a captain to decide on a request that
    // has been taken back is the same dead end.
    try { await clearJoinRequestNotifications(id, userId); } catch { /* best-effort */ }
    return res.json({ success: true });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}
