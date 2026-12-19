import { deleteMatching } from '../utils/softDelete';
import { CONSOLATION_ONLY } from '../utils/drawLinks';
/**
 * Badminton gap 2 (Oct 2026) · singles and pair entries.
 *
 * Everyone used to enter as a team, so a singles player had to make a
 * one-person team, and a doubles pair was just a team with no invitation. Now
 * a singles or doubles event (tournaments.entry_kind) is entered by players:
 *
 *  - singles: a player enters as themselves (POST /:id/enter-self);
 *  - doubles: a player invites a partner, who accepts (POST /:id/pair-invites,
 *    then …/accept); or says they're looking for a partner (open), and another
 *    player asks to partner them; before the draw an entered pair can change
 *    partner (an invite naming the entry);
 *  - the organiser can add a player or pair players directly
 *    (POST /:id/entries/players).
 *
 * Underneath, the entrant is still a team, so draws, fixtures, standings,
 * scoring and ratings don't change: the server makes a hidden "entry team"
 * (teams.kind = 'entry') of the player or the pair. Entry teams never show in
 * team lists, search or pickers, and their roster can't be changed through the
 * team routes.
 */
import { allRows, selectAll, selectAllIn, pagedRead, pagedReadIn } from '../utils/selectAll';
import { Request, Response } from 'express';
import { supabase } from '../utils/supabase';
import { mustCount, mustRead } from '../utils/mustRead'; // board audit round 2 (class sweep)
import { isUuid } from '../utils/uuid';
import { sanitizeError } from '../utils/response';
import { isTournamentOrganiser, swissTakesLateEntries } from '../utils/tournamentAuth';
import { notifyUnlessBlocked, notifyUsers } from '../utils/notify';
import { tellOrganisers } from '../utils/organiserNotices';
import { isBlockedBetween, blockedUserIds } from '../utils/blocks';
import { noteOrganiserCheck, fitConfirmed, recordFit, askToConfirmFit, fitPair } from '../utils/eligibilityLock';
import { dobPrivacyFor } from '../utils/privateAttrs'; // re-audit round 9 N7
import { mayMessage, MESSAGE_WITHHELD } from '../utils/messagePrivacy';
import { settingsOf, entryCategory, categoryProblem, amateurDeclarationRefusal, waitlistOn, hasAgeRule, ageReferenceDate, confirmFitWords } from '../utils/tournamentSettings';
import { syncTournamentChatMembers, syncAfterSuccess } from '../utils/tournamentChat';
import { ENTER_AN_EVENT } from '../utils/tournamentEvents';
import { LIMITS } from '../utils/validation';
import { eventLimitRefusal } from '../utils/eventLimits';
import { isEntryCapError } from '../utils/entryCap';
import { playerRatingsFor, ratingAtWords, tournamentSpeed, type TournamentRating } from '../utils/tournamentRatings'; // BG-F1
import { CODE_BUSY, insertWithFreshCode, randomCode } from '../utils/uniqueCode';

export type T = {
  id: string; name: string | null; status: string; sport_id: string | null; max_teams: number | null;
  registration_deadline: string | null; fixtures_generated: boolean | null; created_by: string | null;
  settings: unknown; start_date: string | null; is_parent: boolean | null; parent_id: string | null; entry_kind: string | null;
  /** BG-F1: a chess event's clock — the speed its rating band reads. */
  match_rules?: unknown;
};
const T_COLS = 'id, name, status, sport_id, max_teams, registration_deadline, fixtures_generated, created_by, settings, start_date, is_parent, parent_id, entry_kind, format, match_rules';
type Person = { id: string; name: string | null; username: string | null; gender: string | null; dob: string | null; show_dob?: boolean | null; deleted_at?: string | null };
type Refusal = { status: number; body: { error: string; code: string; user_id?: string; /** SEC-W-3b: CONFIRM_FIT — who confirms they fit */ confirm_user_ids?: string[]; /** SEC-W-3c: the pair they confirm (a combined-age rule), else null */ confirm_pair?: string[] | null } };
/** SEC-W-3b (audit B1): not a refusal — players whose private birth date isn't this check's to read confirm they fit. */
export const isConfirmFit = (r: Refusal | null | undefined): boolean => r?.body.code === 'CONFIRM_FIT';

const no = (status: number, code: string, error: string, user_id?: string): Refusal => ({ status, body: { error, code, ...(user_id ? { user_id } : {}) } });
const nameOf = (p: { name?: string | null; username?: string | null } | null | undefined) => (p?.name || p?.username || 'A player').trim();

export async function loadTournament(id: string): Promise<T | null> {
  if (!isUuid(id)) return null;
  const { data } = await supabase.from('tournaments').select(T_COLS).eq('id', id).maybeSingle();
  return (data as T | null) ?? null;
}

async function people(ids: string[]): Promise<Map<string, Person>> {
  if (ids.length === 0) return new Map();
  const { data } = await supabase.from('users').select('id, name, username, gender, dob, show_dob, deleted_at').in('id', ids);
  return new Map(((data ?? []) as Person[]).map((p) => [p.id, p]));
}

/** The players already in a live (pending / approved) entry of this event: user → entry. */
export async function enteredPlayers(tournamentId: string): Promise<Map<string, { entry_id: string; team_id: string; status: string }>> {
  // Oct 2026: every entry and player (an event has no size cap).
  const entries = await allRows(() => supabase
    .from('tournament_entries').select('id, team_id, status').eq('tournament_id', tournamentId).in('status', ['pending', 'approved', 'waitlisted']));
  const rows = (entries ?? []) as Array<{ id: string; team_id: string; status: string }>;
  const out = new Map<string, { entry_id: string; team_id: string; status: string }>();
  if (rows.length === 0) return out;
  const byTeam = new Map(rows.map((r) => [r.team_id, r]));
  const members = await selectAllIn(rows.map((r) => r.team_id), (c, f, to) => supabase.from('team_members').select('team_id, user_id').in('team_id', c).order('id').range(f, to));
  for (const m of (members ?? []) as Array<{ team_id: string; user_id: string }>) {
    const e = byTeam.get(m.team_id);
    if (e) out.set(m.user_id, { entry_id: e.id, team_id: e.team_id, status: e.status });
  }
  return out;
}

const needed = (kind: string | null | undefined) => (kind === 'doubles' ? 2 : 1);

/**
 * Can these players enter this event (as one entry)? The rules of a team's
 * entry — finished, closed, drawn, full, category — for players, plus: the
 * event takes players (not teams), the right number of them, none already in
 * it, and (gap 3) within the tournament's limit of events per player.
 *  `except`: an entry being changed (its own players aren't "already entered").
 */
export async function playersRefusal(
  t: T, userIds: string[], opts: { asOrganiser: boolean; /** SEC-W-3: the organiser checking (their own birth date isn't private to them) */ organiser?: string;
    /** SEC-W-3b (audit B1): who is acting — the only player whose private birth date this check reads (default: the organiser) */ actor?: string; except?: string | null; capCounts?: Array<'pending' | 'approved'>; partial?: boolean; allowFull?: boolean; replacement?: boolean; late?: boolean;
    /** review SF-5: the event's entered players, already read (a pasted list checks many lines against one read) */ entered?: Map<string, { entry_id: string; team_id: string; status: string }>;
    /** re-audit F-2: accounts the organiser doesn't know — their birth date isn't read whatever their profile shows (they confirm) */ askFit?: string[];
    /** re-audit round 3 G2 (F-2b): replayed from a player's confirm — an `askFit` account's real confirmation counts (else, on
     *  the organiser's own paste, it never does: confirmed-before vs not told that they had acted in this event) */ replay?: boolean;
    /** re-audit round 4 B2: the players as the caller already read them (one read of their birth dates a request) */ people?: Map<string, Person>;
    /** re-audit round 4 B2: replayed from a confirm — the birth dates that confirm read and checked (not read again) */ dobs?: Record<string, string | null>;
    /** re-audit round 9 N7: who sees the outcome (the requester; default the organiser, else the actor) */ viewer?: string },
): Promise<Refusal | null> {
  if (t.is_parent) return { status: 409, body: ENTER_AN_EVENT };
  if (!opts.asOrganiser && settingsOf(t).consolation) return { status: 409, body: CONSOLATION_ONLY }; // Stage 9 · T8
  if (t.entry_kind !== 'singles' && t.entry_kind !== 'doubles') return no(409, 'ENTER_AS_TEAM', 'This tournament is entered by teams.');
  // `partial`: one player of a pair still looking for the other — everything but the count.
  if (!opts.partial && (new Set(userIds).size !== needed(t.entry_kind) || userIds.length !== needed(t.entry_kind))) {
    return no(400, 'BAD_PLAYERS', t.entry_kind === 'doubles' ? 'A doubles entry is two different players.' : 'A singles entry is one player.');
  }
  if (t.status === 'completed' || t.status === 'cancelled') {
    return no(409, 'TOURNAMENT_FINISHED', t.status === 'completed' ? 'This tournament is finished.' : 'This tournament was cancelled.');
  }
  if (!opts.asOrganiser && t.registration_deadline && new Date(t.registration_deadline) < new Date()) return no(400, 'REGISTRATION_CLOSED', 'Registration closed');
  // Stage 9 · T16: a ladder or box league takes newcomers after it's set (the bottom rung / box).
  // BD-4: a replacement takes a withdrawn entry's place after the draw (P2C-21), and the count doesn't change.
  // BD-2: a late entry is checked with the draw aside (it is fitted in, or the draw made again, after)
  if (!opts.replacement && !opts.late && t.fixtures_generated && (t as { format?: string | null }).format !== 'ladder' && (t as { format?: string | null }).format !== 'box' && !swissTakesLateEntries(t as never)) return no(409, 'REGISTRATION_CLOSED', 'Registration is closed — the draw has already been made.'); // Stage 12 · CH2: a Swiss takes late entries
  // B1-a-2 (re-audit round 4 B2): the players' birth dates are read ONCE here (or taken from the caller's / the
  // confirm's read), and everything below — the check, who counts as confirmed, what is recorded — uses that read
  const ppl = new Map(opts.people ?? []);
  const unread = userIds.filter((id) => !ppl.has(id));
  if (unread.length) for (const [k, v] of await people(unread)) ppl.set(k, v);
  for (const [k, d] of Object.entries(opts.dobs ?? {})) { const p = ppl.get(k); if (p) ppl.set(k, { ...p, dob: d }); }
  const dobOf = (id: string) => ppl.get(id)?.dob ?? null;
  for (const id of userIds) {
    const p = ppl.get(id);
    if (!p || p.deleted_at) return no(404, 'USER_NOT_FOUND', 'That player wasn’t found.', id);
  }
  const entered = opts.entered ?? await enteredPlayers(t.id);
  for (const id of userIds) {
    const e = entered.get(id);
    if (e && e.entry_id !== opts.except) return no(409, 'ALREADY_ENTERED', `${nameOf(ppl.get(id))} is already entered in this event.`, id);
  }
  // Stage 9 · T13: a full event with a waitlist takes the entry onto it.
  if (t.max_teams && !opts.except && !opts.allowFull && !opts.replacement) {
    const count = await mustCount(supabase.from('tournament_entries').select('id', { count: 'exact', head: true })
      .eq('tournament_id', t.id).in('status', opts.capCounts ?? (opts.asOrganiser ? ['approved'] : ['pending', 'approved'])), 'the entries');
    if ((count ?? 0) >= t.max_teams) return no(400, 'TOURNAMENT_FULL', 'This event is full.');
  }
  const category = entryCategory(settingsOf(t).category, settingsOf(t)); // CH-5 B: a typed-rating band waits for the typed rating
  let unchecked: string[] = [];
  let confirmPair: string[] | null = null;
  if (category) {
    // BG-F1: the rating at the event's speed (chess), else the overall one — any overall rating, as bands always read
    const banded = !!t.sport_id && (category.maxRating != null || category.minRating != null);
    const [ratings, speed] = banded ? await Promise.all([playerRatingsFor(t, userIds, { playedOnly: false }), tournamentSpeed(t)]) : [new Map<string, TournamentRating>(), null];
    // SEC-W-3b (audit B1): only the one acting has their private birth date read here; anyone else's is checked by
    // them (they confirm they fit) unless they already have — so no verdict on it reaches the organiser or a partner.
    const actor = opts.actor ?? opts.organiser;
    const ageRule = hasAgeRule(category);
    // re-audit F-2: an account the organiser doesn't know is asked whatever its profile shows (else confirm vs add
    // told the show-birthday setting of a stranger's account)
    const asked = new Set(opts.askFit ?? []);
    // re-audit round 9 N7: private toward whoever sees this outcome — decided in the one private-attribute module
    const privTo = await dobPrivacyFor([opts.viewer ?? opts.organiser ?? actor, actor], userIds);
    const hidden = (id: string) => privTo(ppl.get(id)) || asked.has(id);
    const others = ageRule ? userIds.filter((id) => id !== actor && hidden(id)) : [];
    // SEC-W-3c (re-audit B1-a): under a combined-age rule a confirmation counts for the pair it was given for only
    const pair = opts.partial ? null : fitPair(category, userIds);
    // re-audit round 3 G2 (F-2b): on the organiser's own paste an unknown account is never "confirmed" — every one reads
    // the same `confirm` and is asked (an earlier confirmation of theirs in this event isn't the organiser's to see)
    // re-audit round 4 N1 (F-2c): on a replay too — such an account counts only through its answer to THIS add's own
    // ask (its accepted invitation carrying this replay: this organiser, these players). An earlier confirmation of
    // theirs in the event made the entry appear at once when a puppet partner confirmed: that phone's owner had acted.
    const fresh = new Set(opts.replay ? await unanswered(t.id, opts.askFit ?? [], opts.organiser, userIds) : (opts.askFit ?? []));
    const confirmed = await fitConfirmed(t.id, others.filter((id) => !fresh.has(id)), pair, dobOf);
    const players = userIds.map((id) => {
      const p = ppl.get(id)!;
      const priv = hidden(id) && id !== actor; // their own birth date is the actor's to hear about
      return { name: nameOf(p), gender: p.gender, dob: p.dob, rating: ratings.get(id)?.rating ?? null, ratingAt: ratingAtWords(speed, ratings.get(id)), dobPrivate: priv, isSelf: id === actor, ageUnchecked: ageRule && priv && !confirmed.has(id) };
    });
    if (opts.organiser || players.some((p) => p.ageUnchecked)) await noteOrganiserCheck(t, category, players); // SEC-W-3: locks the limits
    const why = categoryProblem(category, players, ageReferenceDate(t));
    if (why) return no(400, 'CATEGORY', why.replace('on the team', 'in the pair'));
    // the actor's own birth date passed: recorded, so a later check by someone else (a partner's accept, the draw) needn't ask
    if (ageRule && actor && userIds.includes(actor) && privTo(ppl.get(actor))) await recordFit(t, actor, pair, dobOf);
    unchecked = userIds.filter((_, i) => players[i]!.ageUnchecked);
    confirmPair = pair;
  }
  const limit = await eventLimitRefusal(t, userIds, ppl, opts.except ?? null);
  if (limit) return limit;
  if (unchecked.length) {
    return { status: 202, body: { error: confirmFitWords(unchecked.map((id) => nameOf(ppl.get(id)))), code: 'CONFIRM_FIT', confirm_user_ids: unchecked, confirm_pair: confirmPair } };
  }
  return null;
}

/** F-2c: of these pasted (unknown) accounts, the ones that have NOT answered this add's own ask — the organiser's
 *  confirm-you-fit invitation replaying an add of exactly these players. Never "answered" on a failed read. */
export async function unanswered(tournamentId: string, askFit: string[], organiser: string | undefined, userIds: string[]): Promise<string[]> {
  if (askFit.length === 0) return [];
  if (!organiser) return askFit;
  // QUEUE 00c sweep (19 Dec 2026): every accepted ask, 1000 a page (a re-asked player's past row 1000 read as unanswered)
  const { data, error } = await pagedRead(() => supabase.from('tournament_invites').select('user_id, options').eq('kind', 'eligibility').eq('tournament_id', tournamentId)
    .eq('status', 'accepted').eq('invited_by', organiser).in('user_id', [...new Set(askFit)]));
  if (error) return askFit;
  const key = [...userIds].sort().join('+');
  const done = new Set(((data ?? []) as Array<{ user_id: string; options?: { replay?: unknown; user_ids?: unknown } | null }>)
    .filter((r) => r.options?.replay === 'players' && Array.isArray(r.options.user_ids) && [...(r.options.user_ids as string[])].sort().join('+') === key)
    .map((r) => r.user_id));
  return askFit.filter((u) => !done.has(u));
}

/** "Ravi K / Amit S" (each name cut to fit), or the player's own name. */
export function entryTeamName(names: string[]): string {
  const clean = names.map((n) => n.trim() || 'Player');
  if (clean.length === 1) return clean[0]!.slice(0, LIMITS.teamNameMax);
  const each = Math.floor((LIMITS.teamNameMax - 3) / 2);
  return clean.map((n) => (n.length > each ? `${n.slice(0, each - 1)}…` : n)).join(' / ');
}

/** An entry team's join code: 'E' + 6 characters (P4 scale 0a: a clash is tried again with a fresh one). */
const joinCode = (): string => randomCode(6, 'E');

/**
 * Make the entry: a hidden entry team of these players (the first is its
 * captain, a partner its co-captain) and the entry itself. A failed entry
 * insert takes the team with it. Then the players' other open invites for this
 * event are closed (they're in).
 */
/** Stage 9 · T12: `declared` — the players declared they're amateurs (an "amateurs only" event). */
/** Stage 9 · T13: is the event full (pending + approved at its size)? */
async function isFull(t: T): Promise<boolean> {
  if (!t.max_teams) return false;
  const count = await mustCount(supabase.from('tournament_entries').select('id', { count: 'exact', head: true })
    .eq('tournament_id', t.id).in('status', ['pending', 'approved']), 'the entries');
  return (count ?? 0) >= t.max_teams;
}

/** The hidden entry team of these players (the first its captain, a partner its co-captain) — no entry yet (BD-4 uses it on its own). */
export async function makeEntryTeam(t: Pick<T, 'sport_id'>, userIds: string[], createdBy: string): Promise<{ team?: { id: string; name: string }; error?: string; busy?: boolean }> {
  const ppl = await people(userIds);
  const name = entryTeamName(userIds.map((id) => nameOf(ppl.get(id))));
  // P4 scale 0a: the 777-entrant run lost an entry to a join-code clash (500, no retry).
  const { data: team, error: teamErr, busy } = await insertWithFreshCode<{ id: string; name: string }>('join_code', () => supabase.from('teams').insert({
    sport_id: t.sport_id, name, created_by: createdBy,
    join_code: joinCode(), join_policy: 'approval', kind: 'entry',
  }).select('id, name').single());
  if (busy) return { error: CODE_BUSY.error, busy: true };
  if (teamErr || !team) return { error: sanitizeError(teamErr) || 'Couldn’t make the entry.' };
  const { error: memErr } = await supabase.from('team_members').insert(
    userIds.map((id, i) => ({ team_id: team.id, user_id: id, role: i === 0 ? 'captain' : 'vice_captain' })),
  );
  if (memErr) { await supabase.from('teams').update({ deleted_at: new Date().toISOString() }).eq('id', team.id); return { error: sanitizeError(memErr) }; } // review: no hard deletes
  return { team: team as { id: string; name: string } };
}

async function makeEntry(t: T, userIds: string[], status: 'pending' | 'approved' | 'waitlisted', createdBy: string, declared = false): Promise<{ entry?: Record<string, unknown>; error?: string; busy?: boolean }> {
  const madeTeam = await makeEntryTeam(t, userIds, createdBy);
  if (!madeTeam.team) return { error: madeTeam.error, busy: madeTeam.busy };
  const team = madeTeam.team;
  const { data: entry, error } = await supabase.from('tournament_entries')
    .insert({ tournament_id: t.id, team_id: team.id, status, ...(declared ? { amateur_declared_at: new Date().toISOString() } : {}) }).select('*').single();
  if (error || !entry) {
    await supabase.from('teams').update({ deleted_at: new Date().toISOString() }).eq('id', team.id); // review: no hard deletes
    const dup = (error as { code?: string } | null)?.code === '23505';
    if (isEntryCapError(error)) return { error: 'This event is full.' }; // F120: filled meanwhile
    return { error: dup ? 'Already entered.' : sanitizeError(error) || 'Couldn’t make the entry.' };
  }
  await closePairInvites(t.id, userIds);
  return { entry: { ...entry, team } };
}

/** The players are in: their other open / pending partner invites for this event are closed (review SF-3: every path that enters them). */
export async function closePairInvites(tournamentId: string, userIds: string[]): Promise<void> {
  await supabase.from('tournament_pair_invites')
    .update({ status: 'cancelled', responded_at: new Date().toISOString() })
    .eq('tournament_id', tournamentId).in('status', ['open', 'pending']).in('inviter_id', userIds);
  await supabase.from('tournament_pair_invites')
    .update({ status: 'cancelled', responded_at: new Date().toISOString() })
    .eq('tournament_id', tournamentId).eq('status', 'pending').in('invitee_id', userIds).is('entry_id', null);
}

/** The organiser hears of a new entry (as a team's entry request does). E64-009: and every co-organiser. */
async function tellOrganiser(t: T, actorId: string, teamName: string, landed: string, entryId: string) {
  await tellOrganisers(t.id, actorId, {
    type: 'entry_requested',
    title: 'New tournament entry',
    body: landed === 'waitlisted' ? `${teamName} joined the waitlist for ${t.name ?? 'your tournament'}.` : landed === 'approved' ? `${teamName} entered ${t.name ?? 'your tournament'}.` : `${teamName} asked to enter ${t.name ?? 'your tournament'}.`,
    data: { tournamentId: t.id, entryId },
  });
}

// POST /tournaments/:id/enter-self — a singles player enters as themselves.
export async function enterSelf(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    syncAfterSuccess(res, () => syncTournamentChatMembers(String(req.params.id)));
    const t = await loadTournament(String(req.params.id));
    if (!t) return res.status(404).json({ error: 'Tournament not found' });
    if (t.entry_kind === 'doubles') return res.status(409).json({ error: 'This is a doubles event — invite a partner to enter.', code: 'NEEDS_PARTNER' });
    const bad = await playersRefusal(t, [userId], { asOrganiser: false, actor: userId, allowFull: waitlistOn(t), viewer: userId });
    if (bad) return res.status(bad.status).json(bad.body);
    // Stage 9 · T12: an "amateurs only" event asks for the declaration.
    const notDeclared = amateurDeclarationRefusal(settingsOf(t).category, (req.body ?? {}).declared_amateur);
    if (notDeclared) return res.status(400).json(notDeclared);
    // Stage 9 · T13: full — onto the waitlist.
    const landed = waitlistOn(t) && await isFull(t) ? 'waitlisted' : settingsOf(t).entry === 'open' ? 'approved' : 'pending';
    const made = await makeEntry(t, [userId], landed, userId, settingsOf(t).category?.amateurOnly === true);
    if (!made.entry) return made.busy ? res.status(503).json(CODE_BUSY) : res.status(500).json({ error: made.error });
    void tellOrganiser(t, userId, String((made.entry.team as { name: string }).name), landed, String(made.entry.id)).catch((e) => console.error('[entries] organiser notice failed', t.id, e instanceof Error ? e.message : e)); // eslint-disable-line no-console — audit #99
    return res.json({ entry: made.entry });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// POST /tournaments/:id/entries/players { user_ids } — the organiser adds a
// singles player, or pairs two players, straight in (approved).
export async function addPlayersEntry(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    syncAfterSuccess(res, () => syncTournamentChatMembers(String(req.params.id)));
    const t = await loadTournament(String(req.params.id));
    if (!t) return res.status(404).json({ error: 'Tournament not found' });
    if (!(await isTournamentOrganiser(t.id, userId))) return res.status(403).json({ error: 'Only the organiser can add players.' });
    const ids = Array.isArray(req.body?.user_ids) ? (req.body.user_ids as unknown[]).filter((x): x is string => typeof x === 'string' && isUuid(x)) : [];
    if (ids.length === 0) return res.status(400).json({ error: 'Pick the players.', code: 'BAD_PLAYERS' });
    // Q47 (Dipak, 21 Nov 2026, GF2-149): the server follows the rule the "Add a player" search shows —
    // nobody who blocked the organiser (or whom the organiser blocked) is added; they can still enter themselves.
    // SEC-W-3b (audit B1): replayed from an accepted 'eligibility' invitation, the player confirming is the one acting
    const internal = ((req as { internal?: { acceptedInvite?: boolean; fitActor?: string; askFit?: string[]; fitDobs?: Record<string, string | null> } }).internal ?? {});
    for (const id of ids) {
      if (id !== userId && (await isBlockedBetween(userId, id))) {
        // round-6 note (re-audit 6): on a confirm's replay the one confirming isn't the organiser — a block between him
        // and the other player (made after the add) isn't hers to learn of: one neutral line instead
        if (internal.fitActor) return res.status(409).json({ error: 'This add can’t go through now — ask the organiser to add you again.', code: 'ADD_CANT_COMPLETE' });
        return res.status(403).json({ error: 'You can’t add this player.', code: 'BLOCKED' });
      }
    }
    const askFit = (internal.askFit ?? []).filter((x) => ids.includes(x)); // re-audit F-2 (server-only: a pasted list's unknown accounts)
    const bad = await playersRefusal(t, ids, { asOrganiser: true, organiser: userId, actor: internal.fitActor ?? userId, askFit, replay: !!internal.fitActor, dobs: internal.fitDobs, viewer: userId });
    if (bad && isConfirmFit(bad)) {
      // A private birth date that isn't the organiser's to read: those players confirm they fit, and the entry is made
      // when the last of them has (the same words for the organiser whatever the birth dates are).
      // (replayed from a confirm too: a partner whose confirmation no longer holds — their partner's birth date changed
      // since — is asked again; one still waiting is not sent anything twice)
      const notAsked = await askToConfirmFit(t, (bad.body.confirm_user_ids ?? []).filter((u) => u !== internal.fitActor), userId, { replay: 'players', user_ids: ids, ...(askFit.length ? { ask: askFit } : {}) }, bad.body.confirm_pair ?? null);
      if (notAsked) return res.status(notAsked.status).json(notAsked.body); // F-1e: not "sent" when it wasn't
      // Re-audit round 3 G3 (F-1b): replayed from a player's confirm, the organiser in the pair needs his own check
      // again (nobody can ask him for it) — he's told to add the pair again, or the add would stall unseen
      if (internal.fitActor && (bad.body.confirm_user_ids ?? []).includes(userId)) {
        try {
          const who = nameOf((await people([internal.fitActor])).get(internal.fitActor));
          await notifyUsers([userId], { type: 'tournament_invite_answered', title: 'Add the pair again',
            body: `${who} confirmed they fit ${t.name ?? 'the event'}. Add the pair again to finish the entry.`,
            data: { tournamentId: t.id, kind: 'eligibility' } }, { actorId: internal.fitActor });
        } catch { /* best effort */ }
      }
      return res.json({ invited: true, entry: null, confirm_fit: true, waiting_for: bad.body.confirm_user_ids, notice: bad.body.error });
    }
    if (bad) return res.status(bad.status).json(bad.body);
    const made = await makeEntry(t, ids, 'approved', userId);
    if (!made.entry) return made.busy ? res.status(503).json(CODE_BUSY) : res.status(500).json({ error: made.error });
    for (const id of ids) {
      void notifyUnlessBlocked(userId, {
        userId: id, type: 'entry_approved', title: 'You’re entered',
        body: `You were entered in ${t.name ?? 'a tournament'}${ids.length === 2 ? ` with ${String((made.entry.team as { name: string }).name)}` : ''}.`,
        data: { tournamentId: t.id, entryId: String(made.entry.id) },
      });
    }
    return res.json({ entry: made.entry });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

type Invite = { id: string; tournament_id: string; inviter_id: string; invitee_id: string | null; entry_id: string | null; status: string; note: string | null; created_at: string };

// POST /tournaments/:id/pair-invites { invitee_id?, open?, note?, entry_id? }
//  - invitee_id: invite this partner (pending until they accept);
//  - open: true: "looking for a partner" (anyone may ask);
//  - entry_id (with invitee_id): change my pair's partner, before the draw.
export async function createPairInvite(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const t = await loadTournament(String(req.params.id));
    if (!t) return res.status(404).json({ error: 'Tournament not found' });
    if (t.is_parent) return res.status(409).json(ENTER_AN_EVENT);
    if (t.entry_kind !== 'doubles') return res.status(409).json({ error: 'Partners are for doubles events.', code: 'NOT_DOUBLES' });
    const body = (req.body ?? {}) as { invitee_id?: unknown; open?: unknown; note?: unknown; entry_id?: unknown; declared_amateur?: unknown };
    // Stage 9 · T12: an "amateurs only" event — the one asking declares (the partner does on accepting).
    const notDeclared = amateurDeclarationRefusal(settingsOf(t).category, body.declared_amateur);
    if (notDeclared) return res.status(400).json(notDeclared);
    const note = typeof body.note === 'string' && body.note.trim() ? body.note.trim() : null;
    if (note && note.length > 120) return res.status(400).json({ error: 'A note is up to 120 characters.', code: 'BAD_NOTE' });
    const open = body.open === true;
    const invitee = typeof body.invitee_id === 'string' ? body.invitee_id : null;
    const entryId = typeof body.entry_id === 'string' && isUuid(body.entry_id) ? body.entry_id : null;
    if (!open && (!invitee || !isUuid(invitee))) return res.status(400).json({ error: 'Pick a partner.', code: 'BAD_PARTNER' });
    if (open && entryId) return res.status(400).json({ error: 'Pick the new partner.', code: 'BAD_PARTNER' });
    if (invitee === userId) return res.status(400).json({ error: 'Pick someone else as your partner.', code: 'BAD_PARTNER' });

    const entered = await enteredPlayers(t.id);
    const mine = entered.get(userId);
    if (entryId) {
      // A partner change: my entry in this event, before the draw.
      if (!mine || mine.entry_id !== entryId) return res.status(403).json({ error: 'Only a player of this pair can change the partner.', code: 'NOT_YOUR_ENTRY' });
      if (t.fixtures_generated) return res.status(409).json({ error: 'The draw is made, so the pair can’t change.', code: 'PAIRS_LOCKED' });
    } else if (mine) {
      return res.status(409).json({ error: 'You’re already entered in this event.', code: 'ALREADY_ENTERED' });
    }
    // SEC-W-3: an organiser inviting a partner into their own event checks the partner's birth date against limits
    // they can edit — as their add does, it locks those limits.
    const organiser = invitee && (await isTournamentOrganiser(t.id, userId)) ? userId : undefined;
    if (!entryId) {
      // Could I enter at all? (closed, drawn, full, my category …) — checked
      // with a stand-in partner where one isn't named yet.
      // SEC-W-3b (audit B1): the partner's private birth date isn't read here — they check it when they accept
      const probe = await playersRefusal(t, invitee ? [userId, invitee] : [userId], { asOrganiser: false, organiser, actor: userId, partial: !invitee, allowFull: waitlistOn(t), viewer: userId });
      if (probe && !isConfirmFit(probe)) return res.status(probe.status).json(probe.body);
    } else {
      const probe = await playersRefusal(t, [userId, invitee!], { asOrganiser: false, organiser, actor: userId, except: entryId, viewer: userId });
      if (probe && !isConfirmFit(probe)) return res.status(probe.status).json(probe.body);
    }
    if (invitee && (await isBlockedBetween(userId, invitee))) return res.status(403).json({ error: 'You can’t invite this player.', code: 'BLOCKED' });
    // Audit N4 (S-22 neighbour, as SEC-W-9 for gifts / play invites): the request goes; its note follows the invitee's
    // "Who can message you" — withheld, it is neither in the notice nor kept on the request they read.
    const withheld = !open && !!invitee && !!note && !(await mayMessage(userId, invitee));
    const sentNote = withheld ? null : note;

    // One live request each (the database's uq_pair_invites_live): a new one replaces my last.
    await supabase.from('tournament_pair_invites').update({ status: 'cancelled', responded_at: new Date().toISOString() })
      .eq('tournament_id', t.id).eq('inviter_id', userId).in('status', ['open', 'pending']);
    const { data: inv, error } = await supabase.from('tournament_pair_invites').insert({
      tournament_id: t.id, inviter_id: userId, invitee_id: open ? null : invitee, entry_id: entryId, status: open ? 'open' : 'pending', note: sentNote,
    }).select('*').single();
    if (error || !inv) return res.status(500).json({ error: sanitizeError(error) || 'Couldn’t send the invite.' });
    if (!open && invitee) {
      const { data: me } = await supabase.from('users').select('name, username').eq('id', userId).maybeSingle();
      void notifyUnlessBlocked(userId, {
        userId: invitee, type: 'pair_invite', title: 'Partner request',
        body: `${nameOf(me)} wants you as their partner in ${t.name ?? 'a doubles event'}.${sentNote ? ` “${sentNote}”` : ''}`,
        data: { tournamentId: t.id, inviteId: inv.id },
      });
    }
    return res.json({ invite: inv, ...(withheld ? { message_withheld: true, notice: MESSAGE_WITHHELD } : {}) });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

/** SEC-W-3b: accepting, the partner who asked hasn't confirmed they fit (their birth date is private and wasn't
 *  checked when they asked, e.g. a request from before this rule): they are asked; the one accepting reads only that. */
async function partnerConfirms(t: T, inviterId: string, userId: string, pair: string[] | null = null): Promise<{ status: number; body: { error: string; code: string } }> {
  const notAsked = await askToConfirmFit(t, [inviterId], userId, undefined, pair); // SEC-W-3c: this pair
  if (notAsked) return notAsked; // F-1e: told, not "accept again once they have" about an ask never sent
  const name = nameOf((await people([inviterId])).get(inviterId));
  return { status: 409, body: { error: `${confirmFitWords([name])} Accept again once they have.`, code: 'PARTNER_CONFIRMS_FIT' } };
}

// POST /tournaments/:id/pair-invites/:inviteId/:action — accept | decline | cancel
export async function answerPairInvite(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const action = String(req.params.action);
    if (!['accept', 'decline', 'cancel'].includes(action)) return res.status(404).json({ error: 'Not found' });
    const t = await loadTournament(String(req.params.id));
    if (!t) return res.status(404).json({ error: 'Tournament not found' });
    const inviteId = String(req.params.inviteId);
    if (!isUuid(inviteId)) return res.status(404).json({ error: 'Invite not found' });
    const { data: row } = await supabase.from('tournament_pair_invites').select('*').eq('id', inviteId).eq('tournament_id', t.id).maybeSingle();
    const inv = row as Invite | null;
    if (!inv) return res.status(404).json({ error: 'Invite not found' });
    if (inv.status !== 'pending' && inv.status !== 'open') return res.status(409).json({ error: 'This request isn’t open any more.', code: 'INVITE_CLOSED' });
    const now = new Date().toISOString();

    if (action === 'cancel') {
      if (inv.inviter_id !== userId) return res.status(403).json({ error: 'Only who sent it can cancel it.' });
      await supabase.from('tournament_pair_invites').update({ status: 'cancelled', responded_at: now }).eq('id', inv.id);
      return res.json({ invite: { ...inv, status: 'cancelled' } });
    }
    if (inv.status !== 'pending' || inv.invitee_id !== userId) return res.status(403).json({ error: 'This request isn’t for you.' });
    if (action === 'decline') {
      await supabase.from('tournament_pair_invites').update({ status: 'declined', responded_at: now }).eq('id', inv.id);
      const { data: me } = await supabase.from('users').select('name, username').eq('id', userId).maybeSingle();
      void notifyUnlessBlocked(userId, {
        userId: inv.inviter_id, type: 'pair_declined', title: 'Partner request declined',
        body: `${nameOf(me)} can’t partner you in ${t.name ?? 'the doubles event'}.`, data: { tournamentId: t.id, inviteId: inv.id },
      });
      return res.json({ invite: { ...inv, status: 'declined' } });
    }

    // accept — Stage 9 · T12: in an "amateurs only" event the partner declares too.
    const notDeclared = amateurDeclarationRefusal(settingsOf(t).category, (req.body ?? {}).declared_amateur);
    if (notDeclared) return res.status(400).json(notDeclared);
    syncAfterSuccess(res, () => syncTournamentChatMembers(t.id));
    const ppl = await people([inv.inviter_id, userId]);
    if (inv.entry_id) {
      // Partner change: the invitee takes the place of the inviter's partner.
      const bad = await playersRefusal(t, [inv.inviter_id, userId], { asOrganiser: false, actor: userId, except: inv.entry_id, people: ppl, viewer: userId }); // B2: this request's one read
      if (isConfirmFit(bad)) { const pc = await partnerConfirms(t, inv.inviter_id, userId, bad!.body.confirm_pair ?? null); return res.status(pc.status).json(pc.body); }
      if (bad) return res.status(bad.status).json(bad.body);
      const { data: entry } = await supabase.from('tournament_entries').select('id, team_id, status').eq('id', inv.entry_id).maybeSingle();
      if (!entry || !['pending', 'approved', 'waitlisted'].includes((entry as { status: string }).status)) return res.status(409).json({ error: 'That entry is no longer in the event.', code: 'INVITE_CLOSED' });
      const teamId = (entry as { team_id: string }).team_id;
      // Board audit round 2 (class sweep): a failed read is never "no old partner" (a pair of three), and the new partner
      // goes in BEFORE the old one comes out — a failure on either leaves the pair as it was, never a pair of one.
      const members = await mustRead(supabase.from('team_members').select('user_id').eq('team_id', teamId), 'the pair');
      // Phase 5 security S-6: the one who asked must still be in this pair. A partner who was changed out kept their
      // old request; accepted later, it removed the pair's current players and left the newcomer alone in the entry.
      if (!((members ?? []) as Array<{ user_id: string }>).some((m) => m.user_id === inv.inviter_id)) {
        await supabase.from('tournament_pair_invites').update({ status: 'cancelled', responded_at: now }).eq('id', inv.id);
        return res.status(409).json({ error: 'This request isn’t open any more — the pair has changed.', code: 'INVITE_CLOSED' });
      }
      const old = ((members ?? []) as Array<{ user_id: string }>).map((m) => m.user_id).filter((u) => u !== inv.inviter_id && u !== userId);
      const { error: addErr } = await supabase.from('team_members').insert({ team_id: teamId, user_id: userId, role: 'vice_captain' });
      if (addErr) return res.status(503).json({ error: 'The partner change wasn’t saved. Try again.', code: 'PARTNER_NOT_SAVED' });
      if (old.length) {
        const gone = await deleteMatching('team_members', (q) => q.eq('team_id', teamId).in('user_id', old), userId, 'pair partner replaced'); // audit #23
        if (gone.error) {
          await deleteMatching('team_members', (q) => q.eq('team_id', teamId).eq('user_id', userId), userId, 'partner change not saved: taken back');
          return res.status(503).json({ error: 'The partner change wasn’t saved. Try again.', code: 'PARTNER_NOT_SAVED' });
        }
      }
      // E-088 (Round 6): either partner may start a change. When the co-captain
      // did, the captain was the one replaced and the pair was left with no
      // captain (the approve / reject notice and every captain-only path reached
      // nobody). The partner who stays captains the pair, as one who made it does.
      await supabase.from('team_members').update({ role: 'captain' }).eq('team_id', teamId).eq('user_id', inv.inviter_id);
      await supabase.from('teams').update({ name: entryTeamName([nameOf(ppl.get(inv.inviter_id)), nameOf(ppl.get(userId))]) }).eq('id', teamId);
      await supabase.from('tournament_pair_invites').update({ status: 'accepted', responded_at: now }).eq('id', inv.id);
      // S-6: the pair has changed, so every other open change request for this entry is over.
      await supabase.from('tournament_pair_invites').update({ status: 'cancelled', responded_at: now })
        .eq('entry_id', inv.entry_id).neq('id', inv.id).in('status', ['open', 'pending']);
      for (const o of old) {
        void notifyUnlessBlocked(inv.inviter_id, {
          userId: o, type: 'partner_changed', title: 'Partner changed',
          body: `${nameOf(ppl.get(inv.inviter_id))} now plays ${t.name ?? 'the doubles event'} with ${nameOf(ppl.get(userId))}.`, data: { tournamentId: t.id },
        });
      }
      void notifyUnlessBlocked(userId, {
        userId: inv.inviter_id, type: 'pair_accepted', title: 'Partner request accepted',
        body: `${nameOf(ppl.get(userId))} is now your partner in ${t.name ?? 'the doubles event'}.`, data: { tournamentId: t.id, entryId: inv.entry_id },
      });
      return res.json({ entry: { id: inv.entry_id, team_id: teamId } });
    }
    const bad = await playersRefusal(t, [inv.inviter_id, userId], { asOrganiser: false, actor: userId, allowFull: waitlistOn(t), people: ppl, viewer: userId }); // B2: this request's one read
    if (isConfirmFit(bad)) { const pc = await partnerConfirms(t, inv.inviter_id, userId, bad!.body.confirm_pair ?? null); return res.status(pc.status).json(pc.body); }
    if (bad) return res.status(bad.status).json(bad.body);
    // Stage 9 · T13: full — the pair waits on the waitlist.
    const landed = waitlistOn(t) && await isFull(t) ? 'waitlisted' : settingsOf(t).entry === 'open' ? 'approved' : 'pending';
    // The inviter captains the pair (they asked); the one accepting is co-captain.
    const made = await makeEntry(t, [inv.inviter_id, userId], landed, inv.inviter_id, settingsOf(t).category?.amateurOnly === true);
    if (!made.entry) return made.busy ? res.status(503).json(CODE_BUSY) : res.status(500).json({ error: made.error });
    await supabase.from('tournament_pair_invites').update({ status: 'accepted', responded_at: now }).eq('id', inv.id);
    void notifyUnlessBlocked(userId, {
      userId: inv.inviter_id, type: 'pair_accepted', title: 'Partner request accepted',
      body: `${nameOf(ppl.get(userId))} accepted — you’re ${landed === 'approved' ? 'entered' : landed === 'waitlisted' ? 'on the waitlist' : 'waiting for the organiser'} in ${t.name ?? 'the doubles event'}.`,
      data: { tournamentId: t.id, entryId: String(made.entry.id) },
    });
    void tellOrganiser(t, userId, String((made.entry.team as { name: string }).name), landed, String(made.entry.id)).catch((e) => console.error('[entries] organiser notice failed', t.id, e instanceof Error ? e.message : e)); // eslint-disable-line no-console — audit #99
    return res.json({ entry: made.entry });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// GET /tournaments/:id/pairs — my entry in this singles / doubles event, the
// partner requests I sent and received, and who is looking for a partner.
export async function getPairs(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const t = await loadTournament(String(req.params.id));
    if (!t) return res.status(404).json({ error: 'Tournament not found' });
    const entered = await enteredPlayers(t.id);
    const mine = entered.get(userId) ?? null;
    let partner: { id: string; name: string } | null = null;
    if (mine && t.entry_kind === 'doubles') {
      const other = [...entered.entries()].find(([u, e]) => u !== userId && e.entry_id === mine.entry_id);
      if (other) { const p = (await people([other[0]])).get(other[0]); partner = { id: other[0], name: nameOf(p) }; }
    }
    // Oct 2026: every open invite (it stopped at 500).
    const rows = await selectAll((f, to) => supabase.from('tournament_pair_invites')
      .select('id, inviter_id, invitee_id, entry_id, status, note, created_at')
      .eq('tournament_id', t.id).in('status', ['open', 'pending'])
      .order('created_at', { ascending: false }).order('id', { ascending: false }).range(f, to));
    const invites = (rows ?? []) as Invite[];
    const ids = [...new Set(invites.flatMap((i) => [i.inviter_id, i.invitee_id]).filter((x): x is string => !!x))];
    // QUEUE 00c sweep: every invite's people, the ids in chunks and 1000 a page (the invites themselves have no cap)
    const { data: users } = ids.length
      ? await pagedReadIn(ids, (c) => supabase.from('users').select('id, name, username, profile_picture_url, gender').in('id', c).is('deleted_at', null))
      : { data: [] };
    const u = new Map(((users ?? []) as Array<{ id: string; name: string | null; username: string | null; profile_picture_url: string | null; gender: string | null }>).map((x) => [x.id, x]));
    const card = (id: string | null) => {
      const x = id ? u.get(id) : null;
      return x ? { id: x.id, name: nameOf(x), username: x.username, profile_picture_url: x.profile_picture_url, gender: x.gender } : null;
    };
    const blocked = await blockedUserIds(userId);
    const organiser = await isTournamentOrganiser(t.id, userId); // review SF-6: the Replace search hides who is already in
    return res.json({
      entry_kind: t.entry_kind,
      ...(organiser ? { entered_user_ids: [...entered.keys()] } : {}),
      my_entry: mine ? { entry_id: mine.entry_id, status: mine.status, team_id: mine.team_id, partner } : null,
      sent: invites.filter((i) => i.inviter_id === userId && i.status === 'pending').map((i) => ({ id: i.id, invitee: card(i.invitee_id), entry_id: i.entry_id, note: i.note, created_at: i.created_at })),
      received: invites.filter((i) => i.invitee_id === userId && i.status === 'pending' && u.has(i.inviter_id) && !blocked.has(i.inviter_id))
        .map((i) => ({ id: i.id, inviter: card(i.inviter_id), entry_id: i.entry_id, note: i.note, created_at: i.created_at })),
      my_open: invites.find((i) => i.inviter_id === userId && i.status === 'open') ? { id: invites.find((i) => i.inviter_id === userId && i.status === 'open')!.id } : null,
      looking: invites.filter((i) => i.status === 'open' && i.inviter_id !== userId && u.has(i.inviter_id) && !blocked.has(i.inviter_id) && !entered.has(i.inviter_id))
        .map((i) => ({ id: i.id, user: card(i.inviter_id), note: i.note, created_at: i.created_at })),
    });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// GET /tournaments/:id/teams/:teamId/related-entries — badminton gap 6. After a
// retirement (GCR): this entry in this event, and every live entry its players
// have in the tournament's other events, so the organiser can withdraw them.
export async function relatedEntries(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const t = await loadTournament(String(req.params.id));
    const teamId = String(req.params.teamId);
    if (!t || !isUuid(teamId)) return res.status(404).json({ error: 'Not found' });
    if (!(await isTournamentOrganiser(t.id, userId))) return res.status(403).json({ error: 'Only the organiser can see this.' });
    const { data: own } = await supabase.from('tournament_entries').select('id, status').eq('tournament_id', t.id).eq('team_id', teamId).maybeSingle();
    const members = await mustRead(supabase.from('team_members').select('user_id').eq('team_id', teamId), 'the pair');
    const players = ((members ?? []) as Array<{ user_id: string }>).map((m) => m.user_id);
    let others: Array<{ tournament_id: string; event_label: string | null; entry_id: string; team_name: string | null; status: string }> = [];
    if (t.parent_id && players.length) {
      const sibs = await mustRead(pagedRead(() => supabase.from('tournaments').select('id, event_label, status').eq('parent_id', t.parent_id).neq('id', t.id).in('status', ['upcoming', 'live'])), 'the other events');
      const sib = (sibs ?? []) as Array<{ id: string; event_label: string | null }>;
      if (sib.length) {
        const ents = await mustRead(pagedRead(() => supabase.from('tournament_entries').select('id, tournament_id, team_id, status').in('tournament_id', sib.map((x) => x.id)).in('status', ['pending', 'approved', 'waitlisted'])), 'the other events\u2019 entries');
        const rows = (ents ?? []) as Array<{ id: string; tournament_id: string; team_id: string; status: string }>;
        const mem2 = rows.length ? await mustRead(pagedReadIn(rows.map((r) => r.team_id), (c) => supabase.from('team_members').select('team_id, user_id').in('team_id', c).in('user_id', players)), 'the other events\u2019 players') : [];
        const hit = new Set(((mem2 ?? []) as Array<{ team_id: string }>).map((m) => m.team_id));
        const { data: names } = hit.size ? await pagedReadIn([...hit], (c) => supabase.from('teams').select('id, name').in('id', c)) : { data: [] }; // 00c sweep
        const nameOf = new Map(((names ?? []) as Array<{ id: string; name: string }>).map((x) => [x.id, x.name]));
        const labelOf = new Map(sib.map((x) => [x.id, x.event_label]));
        others = rows.filter((r) => hit.has(r.team_id)).map((r) => ({ tournament_id: r.tournament_id, event_label: labelOf.get(r.tournament_id) ?? null, entry_id: r.id, team_name: nameOf.get(r.team_id) ?? null, status: r.status }));
      }
    }
    return res.json({ this_entry: own && ['pending', 'approved', 'waitlisted'].includes((own as { status: string }).status) ? { entry_id: (own as { id: string }).id } : null, others });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}
