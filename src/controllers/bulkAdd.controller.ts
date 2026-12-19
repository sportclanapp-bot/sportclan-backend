/**
 * P2C-1 A + P2C-2 A (Dipak, 1 Dec 2026) · bulk add by pasting a list.
 *   POST /tournaments/:id/bulk-teams { text, apply }  — one team a line: "name, short name, captain phone"
 *   POST /teams/:id/bulk-players     { text, apply }  — one player a line: "name, phone"
 * apply=false answers a preview (each line OK or its error); apply=true adds the OK lines. Phones are matched to
 *   POST /tournaments/:id/bulk-entries { text, apply } — BD-1 (badminton, 2 Dec 2026): a singles event, one player a line
 *     "name, phone"; a doubles event, one pair a line "name, phone, partner name, partner phone"
 * existing accounts — nobody is added without one: a line whose phone isn't on SportClan comes back "not on
 * SportClan yet" (the app offers the tournament's / team's join link to share). A team is the captain's own team of
 * that name in the sport when they have one, else made for them (they're its captain); each is entered through the
 * same direct-add as one at a time (every entry rule applies). No cap on lines.
 */
import { possessive } from '../utils/possessive';
import { Request, Response } from 'express';
import { supabase } from '../utils/supabase';
import { mustCount } from '../utils/mustRead'; // board audit round 2 (class sweep): a gate's read fails closed
import { isTournamentOrganiser } from '../utils/tournamentAuth';
import { isTeamManager } from '../utils/teamAuth';
import { notifyUsers } from '../utils/notify';
import { invokeController } from '../utils/invokeController';
import { directAddTeam } from './tournaments.controller';
import { cleanTeamName, generateJoinCode } from './teams.controller';
import { insertWithFreshCode } from '../utils/uniqueCode';
import { normalizeShortName } from '../utils/validation';
import { selectAll, selectAllIn, pagedRead } from '../utils/selectAll';
import { isUuid } from '../utils/uuid';
import { isBlockedBetween, blockedUserIds } from '../utils/blocks';
import { IN_CHUNK } from '../utils/inChunks';
import { limitedAmong, CANT_ADD_YET } from '../utils/parentalConsent';
import { addPlayersEntry, loadTournament, playersRefusal, entryTeamName, enteredPlayers, isConfirmFit } from './pairEntries.controller';
import { ENTER_AN_EVENT } from '../utils/tournamentEvents';
import { entryCategory, hasAgeRule, settingsOf } from '../utils/tournamentSettings';
import { createInvite } from '../utils/tournamentInvites';
import { shortNamesTaken } from '../utils/shortNames';

/** "98765 43210", "+91 98765-43210", "919876543210" → "+919876543210"; anything else null. */
type OwnTeamRow = { team_id: string; team: { name?: string; sport_id?: string; deleted_at?: string | null; short_name?: string | null } | null };
/**
 * The captain's (or vice-captain's) own team of this name in this sport, or null. Every captain row is read, 1000 at a
 * time (17 Dec 2026, the CH-020 cross-sport check: a captain of 2,387 teams — one unranged read stops at 1000 — got
 * a NEW team of the same name from a paste instead of their own).
 */
export async function captainsTeamNamed(userId: string, sportId: string | null | undefined, nameLower: string): Promise<OwnTeamRow | null> {
  const own = await selectAll<OwnTeamRow>((from, to) => supabase.from('team_members')
    .select('team_id, role, team:teams!team_id(id, name, sport_id, deleted_at, short_name)')
    .eq('user_id', userId).in('role', ['captain', 'vice_captain']).order('id').range(from, to) as unknown as PromiseLike<{ data: OwnTeamRow[] | null; error: unknown }>);
  return own.find((r) => r.team && !r.team.deleted_at && r.team.sport_id === sportId && String(r.team.name ?? '').toLowerCase() === nameLower) ?? null;
}

export function normalizePhone(s: string): string | null {
  const t = String(s ?? '').trim();
  const d = t.replace(/\D/g, '');
  if (d.length === 10 && /^[6-9]/.test(d)) return `+91${d}`;
  if (d.length === 12 && d.startsWith('91') && /^[6-9]/.test(d.slice(2))) return `+${d}`;
  if (t.startsWith('+') && d.length >= 8 && d.length <= 15) return `+${d}`;
  return null;
}
/** The pasted text as lines of fields (commas or tabs — a spreadsheet's copy works too); blank lines skipped. */
export function pasteLines(text: unknown): Array<{ n: number; raw: string; fields: string[] }> {
  return String(text ?? '').split(/\r?\n/).map((raw, i) => ({ n: i + 1, raw: raw.trim(), fields: raw.split(/[,\t]/).map((f) => f.trim()) }))
    .filter((l) => l.raw.length > 0);
}

type Line = { /** re-audit F-2: internal — unknown accounts asked to confirm they fit (never sent) */ _ask?: string[]; /** SEC-W-8: the captain is asked (an entry invitation) — someone other than the organiser */ invite?: boolean; /** SEC-W-2: internal — the account found (never sent; `player` / `captain` / `players` say only what may be shown) */ _ids?: string[]; _known?: boolean; /** SEC-W-2b: an unknown account's request already waiting */ _waiting?: boolean; on_sportclan?: boolean; n: number; raw: string; status: string; error?: string; team_name?: string; players?: Array<{ id: string; name: string }>; entry_id?: string; short_name?: string | null; captain?: { id: string; name: string } | null; player?: { id: string; name: string } | null; phone?: string | null; team_id?: string | null };
/**
 * Phase 5 security SEC-W-2 (S-3, Dipak 12 Dec 2026): the bulk previews were a phone → account (id + name) lookup at
 * any scale, ignoring "Who can find you", blocks and suspension. Now:
 *  - a number whose owner can't be found by this caller (Who can find you: No one; Followers and the caller doesn't
 *    follow them; a block either way; a suspended account) is simply not found — the same line, fields and words as a
 *    number with no account ("not on SportClan yet"): nothing says an account exists (SEC-W-2b, audit B2: it used to
 *    read `not_findable`, which told the two apart — an existence and "blocked me" oracle);
 *  - a findable account the caller doesn't already know shows only "on SportClan" (`on_sportclan: true`, no id, no
 *    name) until it is added, and any refusal of it is one neutral line with no reason (CANT_ADD);
 *  - "already know" = the caller follows them, or they share a team (SEC-W-2b: someone who follows the caller is not
 *    someone the caller knows).
 * No cap on lines (Dipak's no-caps rule).
 */
export const CANT_ADD = 'Can’t be added — share the join link.';
type Found = { id: string; name: string; known: boolean };
async function usersByPhone(phones: string[], callerId: string): Promise<{ found: Map<string, Found> }> {
  const rows = (await selectAllIn(phones, (c, f, to) => supabase.from('users').select('id, name, phone, discoverability, suspended_at').in('phone', c).is('deleted_at', null).order('id').range(f, to))) as Array<{ id: string; name: string | null; phone: string; discoverability?: string | null; suspended_at?: string | null }>;
  const ids = [...new Set(rows.map((r) => r.id).filter((id) => id !== callerId))];
  const [iFollow, blocked, myTeams] = ids.length ? await Promise.all([
    selectAllIn<{ following_id: string }>(ids, (c, f, to) => supabase.from('follow_relationships').select('following_id').eq('follower_id', callerId).in('following_id', c).order('following_id').range(f, to)).then((r) => new Set(r.map((x) => x.following_id))),
    blockedUserIds(callerId),
    // QUEUE 00c sweep (19 Dec 2026): every team of the caller, 1000 a page — one unranged read stopped at 1000, so a
    // teammate from a team past row 1000 was "not known" (wrongly masked). A failed read: nobody known (masked), as before.
    pagedRead<{ team_id: string }>(() => supabase.from('team_members').select('team_id').eq('user_id', callerId)).then(({ data }) => [...new Set((data ?? []).map((m) => m.team_id))]),
  ]) : [new Set<string>(), new Set<string>(), [] as string[]];
  const mates = new Set<string>();
  for (let i = 0; i < myTeams.length && ids.length; i += IN_CHUNK) {
    const teams = myTeams.slice(i, i + IN_CHUNK);
    const r = await selectAllIn<{ user_id: string }>(ids, (c, f, to) => supabase.from('team_members').select('user_id').in('team_id', teams).in('user_id', c).order('user_id').range(f, to));
    for (const m of r) mates.add(m.user_id);
  }
  const found = new Map<string, Found>();
  for (const r of rows) {
    const self = r.id === callerId;
    const d = r.discoverability ?? 'everyone';
    const findable = self || (!blocked.has(r.id) && !r.suspended_at && d !== 'nobody' && (d !== 'followers' || iFollow.has(r.id)));
    if (!findable) continue; // SEC-W-2b: not found — exactly as a number with no account
    found.set(r.phone, { id: r.id, name: r.name ?? 'Player', known: self || iFollow.has(r.id) || mates.has(r.id) });
  }
  return { found };
}
/** SEC-W-2b: an unknown account's line that isn't going ahead — every reason reads the same. */
const REFUSED = new Set(['error', 'refused', 'already_member', 'already_entered']);
/** SEC-W-2: what a line may show — an account the caller doesn't know is "on SportClan" only (no id, no name), and
 *  (SEC-W-2b) any refusal of it is one neutral line: no reason (a limited minor, another team, …), no team named. */
function shown(lines: Line[]): Line[] {
  return lines.map(({ _ids, _known, _waiting, _ask, ...l }) => {
    void _ids; void _waiting; void _ask;
    if (_known !== false || l.status === 'added') return l;
    if (REFUSED.has(l.status)) return { n: l.n, raw: l.raw, status: 'error', error: CANT_ADD, team_name: l.team_name, on_sportclan: true };
    return { ...l, on_sportclan: true, ...('player' in l ? { player: null } : {}), ...('captain' in l ? { captain: null } : {}), ...('players' in l ? { players: undefined } : {}), ...('team_id' in l ? { team_id: null } : {}) }; // SEC-W-2c: no team id either
  });
}

export async function bulkTeams(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const id = String(req.params.id);
    if (!isUuid(id)) return res.status(404).json({ error: 'Tournament not found' });
    const { data: t } = await supabase.from('tournaments').select('id, name, sport_id, entry_code').eq('id', id).maybeSingle();
    if (!t) return res.status(404).json({ error: 'Tournament not found' });
    if (!(await isTournamentOrganiser(id, userId))) return res.status(403).json({ error: 'Only an organiser can add teams.' });
    const lines = pasteLines(req.body?.text);
    if (!lines.length) return res.status(400).json({ error: 'Paste one team a line: name, short name, captain’s phone.', code: 'NOTHING_PASTED' });
    const out: Line[] = [];
    const phones = lines.map((l) => normalizePhone(l.fields[2] ?? '')).filter((p): p is string => !!p);
    const { found } = await usersByPhone([...new Set(phones)], userId);
    const seen = new Set<string>();
    // A6 (board audit, 17 Dec 2026): every entry and every member of them, 1000 a page, the ids in chunks (a tournament of
    // ~100 teams × 11 players is past 1000 member rows: "captain already plays for X" missed them); a failed read is an
    // error, never "nobody".
    const enteredRows = await selectAll<{ team_id: string; team: { name?: string; short_name?: string | null } | null }>((from, to) => supabase.from('tournament_entries')
      .select('team_id, team:teams!team_id(name, short_name)').eq('tournament_id', id).in('status', ['pending', 'approved', 'waitlisted']).order('id').range(from, to) as never);
    const enteredNames = new Set(enteredRows.map((e) => String(e.team?.name ?? '').toLowerCase()));
    // R1 run (RL-006, AD-15): a short name already used in this tournament (or earlier in the list), and a captain who
    // already plays for an entered team, are line errors in the preview — not found out only when applying.
    // QUEUE 00d (AD-SHORTNAME-SCOPE): "this tournament" = it and all its events (shortNamesTaken); never wider.
    const shortsTaken = await shortNamesTaken(id);
    const enteredIds = enteredRows.map((e) => e.team_id);
    const enteredMembers = enteredIds.length ? await selectAllIn<{ user_id: string; team_id: string }>(enteredIds, (c, from, to) => supabase.from('team_members').select('user_id, team_id').in('team_id', c).order('id').range(from, to) as never) : [];
    const nameOfEntered = new Map(enteredRows.map((e) => [e.team_id, String(e.team?.name ?? 'another team')]));
    const playsFor = new Map(enteredMembers.map((m) => [m.user_id, nameOfEntered.get(m.team_id) ?? 'another team']));
    for (const l of lines) {
      const [rawName, rawShort, rawPhone] = l.fields;
      const name = cleanTeamName(rawName);
      if (name.error) { out.push({ n: l.n, raw: l.raw, status: 'error', error: name.error }); continue; }
      const short = normalizeShortName(rawShort || undefined);
      if (short.error) { out.push({ n: l.n, raw: l.raw, status: 'error', error: short.error, team_name: name.value }); continue; }
      const phone = normalizePhone(rawPhone ?? '');
      if (!phone) { out.push({ n: l.n, raw: l.raw, status: 'error', error: 'The captain’s phone number is missing or isn’t one.', team_name: name.value }); continue; }
      const key = name.value!.toLowerCase();
      if (seen.has(key)) { out.push({ n: l.n, raw: l.raw, status: 'error', error: 'This team is in the list twice.', team_name: name.value }); continue; }
      seen.add(key);
      if (enteredNames.has(key)) { out.push({ n: l.n, raw: l.raw, status: 'already_entered', team_name: name.value }); continue; }
      const sk = short.value ? short.value.toLowerCase() : null;
      const cap = found.get(phone) ?? null;
      // a new team's short name (it is chosen now) mustn't be one already used here; not found by phone: as before
      const shortTaken = () => (sk && shortsTaken.has(sk) ? { n: l.n, raw: l.raw, status: 'error', error: `The short name ${short.value} is already ${possessive(shortsTaken.get(sk)!)} here — pick another.`, team_name: name.value } : null);
      if (!cap) { const st = shortTaken(); if (st) { out.push(st); continue; } if (sk) shortsTaken.set(sk, name.value!); out.push({ n: l.n, raw: l.raw, status: 'not_on_sportclan', team_name: name.value, phone }); continue; }
      if (playsFor.has(cap.id)) { out.push({ n: l.n, raw: l.raw, status: 'error', error: `The captain already plays for ${playsFor.get(cap.id)} in this tournament.`, team_name: name.value, _known: cap.known }); continue; }
      // the captain's own team of that name in this sport, else a new one. SEC-W-2c (re-audit B2-a): only for a captain
      // the organiser knows — for anyone else the line never looks at their teams (it told "this phone's owner captains
      // a team called X" and gave its id); their invitation carries the typed name and their accept decides "my team X
      // or a new one" (teamForNewEntry). Board audit: the read is paged and strict (captainsTeamNamed).
      const mine = cap.known ? await captainsTeamNamed(cap.id, t.sport_id, key) : null;
      if (!cap.known) {
        // QUEUE 00d (AD-SHORTNAME-SCOPE, Dipak 19 Dec 2026): a captain the organiser doesn't know is asked (an invitation),
        // and the paste looks at nothing of theirs (SEC-W-2c) — so no short-name check here either (it refused their own
        // existing team's short name as a new team's, and the masked line read only "Can’t be added"). Their accept
        // checks it: their own team keeps its short name; a team made then may not take one used in this tournament
        // (SHORT_NAME_TAKEN, and they can accept again with another). Nor does the line hold its short name for later lines.
      } else if (mine) {
        // R1 phone run F-R1-15: an existing team keeps its own short name (the line's isn't applied), so a short name it
        // shares with another team is no error — as when adding one at a time (E64-017 shows full names then)
        const own = String(mine.team?.short_name ?? '').toLowerCase();
        if (own && !shortsTaken.has(own)) shortsTaken.set(own, name.value!);
      } else {
        const st = shortTaken(); if (st) { out.push(st); continue; }
        if (sk) shortsTaken.set(sk, name.value!);
      }
      // Phase 5 security SEC-W-8 (S-21): a captain other than the organiser is ASKED — an entry invitation; a new team
      // is made only when that captain accepts (never in a stranger's name). The organiser's own line goes in as before.
      out.push({ n: l.n, raw: l.raw, status: mine ? 'existing_team' : 'new_team', team_name: name.value, short_name: short.value ?? null, captain: { id: cap.id, name: cap.name }, team_id: mine?.team_id ?? null, _known: cap.known, ...(cap.id !== userId ? { invite: true } : {}) });
    }
    if (!req.body?.apply) return res.json({ lines: shown(out), code: t.entry_code ?? null });
    let added = 0; let invited = 0;
    const by = (await supabase.from('users').select('name').eq('id', userId).maybeSingle()).data as { name?: string } | null;
    for (const l of out.filter((x) => x.invite && (x.status === 'new_team' || x.status === 'existing_team'))) {
      // SEC-W-8: the captain's own team → the direct add asks them (entryInviteInstead); a new team → an invitation
      // that carries its name, made into a team only when they accept
      const r = l.team_id
        ? await invokeController<{ invited?: boolean; error?: string }>(directAddTeam, { userId, params: { id }, body: { team_id: l.team_id } })
        : await (async () => { const x = await createInvite({ kind: 'entry', tournamentId: id, userId: l.captain!.id, invitedBy: userId, teamName: l.team_name ?? null, shortName: l.short_name ?? null,
          title: 'Tournament entry invitation', body: `${by?.name ?? 'An organiser'} invites you to enter a team, ${l.team_name ?? 'your team'}, in ${t.name ?? 'a tournament'}. Accept or decline under Invitations.` }); return { status: x.status, body: x.body as { invited?: boolean; error?: string } }; })();
      if (r.status === 200 && (r.body as { entry?: unknown })?.entry) { l.status = 'added'; l.team_id = l.team_id ?? null; added++; continue; } // the organiser runs that team too
      if (r.status !== 200 || !r.body?.invited) { l.status = 'refused'; l.error = (r.body as { error?: string })?.error ?? 'Not invited.'; continue; } // shown(): an unknown captain's reads CANT_ADD
      l.status = 'invited'; invited++;
    }
    for (const l of out.filter((x) => !x.invite && (x.status === 'new_team' || x.status === 'existing_team'))) {
      let teamId = l.team_id ?? null;
      if (!teamId) {
        // P4 scale 0a: a join-code clash is tried again with a fresh code (it lost a line before).
        const { data: team, error } = await insertWithFreshCode<{ id: string }>('join_code', () => supabase.from('teams').insert({ sport_id: t.sport_id, name: l.team_name, created_by: l.captain!.id, join_code: generateJoinCode(), ...(l.short_name ? { short_name: l.short_name } : {}) }).select('id').single());
        if (error || !team) { l.status = 'error'; l.error = 'The team couldn’t be made. Try again.'; continue; }
        teamId = (team as { id: string }).id;
        await supabase.from('team_members').insert({ team_id: teamId, user_id: l.captain!.id, role: 'captain' });
      }
      const r = await invokeController<{ error?: string }>(directAddTeam, { userId, params: { id }, body: { team_id: teamId } });
      if (r.status !== 200) { l.status = 'refused'; l.error = (r.body as { error?: string })?.error ?? 'Not added.'; continue; }
      l.status = 'added'; l.team_id = teamId; added++;
      try { await notifyUsers([l.captain!.id], { type: 'tournament_updated', title: 'Your team was added', body: `${l.team_name} is in ${t.name ?? 'a tournament'}.`, data: { tournamentId: id, teamId: teamId as string } }, { actorId: userId }); } catch { /* best effort */ }
    }
    return res.json({ lines: shown(out), added, invited, code: t.entry_code ?? null });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

export async function bulkPlayers(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const teamId = String(req.params.id);
    if (!isUuid(teamId)) return res.status(404).json({ error: 'Team not found' });
    const { data: team } = await supabase.from('teams').select('id, name, join_code, deleted_at, is_public').eq('id', teamId).maybeSingle();
    if (!team) return res.status(404).json({ error: 'Team not found' });
    if (team.deleted_at) return res.status(410).json({ error: 'This team is disbanded.', code: 'TEAM_DISBANDED' });
    // the team's captain / co-captain, or an organiser of a tournament it's in
    const manager = await isTeamManager(teamId, userId);
    let allowed = manager;
    // A6 sibling (board audit): every read here paged / chunked, a failed read an error (never "nobody").
    const ents = await selectAll<{ tournament_id: string }>((from, to) => supabase.from('tournament_entries').select('tournament_id').eq('team_id', teamId).in('status', ['pending', 'approved', 'waitlisted']).order('id').range(from, to) as never);
    const tids = [...new Set(ents.map((e) => e.tournament_id))];
    if (!allowed) for (const tid of tids) if (await isTournamentOrganiser(tid, userId)) { allowed = true; break; }
    if (!allowed) return res.status(403).json({ error: 'Only the team’s captain or a tournament organiser can add players.' });
    const lines = pasteLines(req.body?.text);
    if (!lines.length) return res.status(400).json({ error: 'Paste one player a line: name, phone.', code: 'NOTHING_PASTED' });
    const phones = lines.map((l) => normalizePhone(l.fields[1] ?? '')).filter((p): p is string => !!p);
    const { found } = await usersByPhone([...new Set(phones)], userId);
    const mem = await selectAll<{ user_id: string }>((from, to) => supabase.from('team_members').select('user_id').eq('team_id', teamId).order('id').range(from, to) as never);
    const members = new Set(mem.map((m) => m.user_id));
    // a player on another team in the same tournament can't join this one (SC-240)
    const others = tids.length ? await selectAllIn<{ team_id: string; team: { name?: string } | null }>(tids, (c, from, to) => supabase.from('tournament_entries').select('team_id, tournament_id, team:teams!team_id(name)').in('tournament_id', c).in('status', ['pending', 'approved', 'waitlisted']).neq('team_id', teamId).order('id').range(from, to) as never) : [];
    const otherMembers = new Map<string, string>();
    if (others.length) {
      const otherName = new Map(others.map((o) => [o.team_id, o.team?.name ?? 'another team']));
      const om = await selectAllIn<{ team_id: string; user_id: string }>([...otherName.keys()], (c, from, to) => supabase.from('team_members').select('team_id, user_id').in('team_id', c).order('id').range(from, to) as never);
      for (const r of om) otherMembers.set(r.user_id, otherName.get(r.team_id) ?? 'another team');
    }
    // Phase 5 security S-2: the rules the one-at-a-time add (addTeamMember) and the join paths keep. An organiser
    // who doesn't run the team can't add themselves, or put back someone its captain removed; nobody is added
    // beside a person they blocked (or who blocked them), and a PD-5 limited minor isn't added.
    const foundIds = [...new Set([...found.values()].map((u) => u.id))];
    const [banned, limited, blocks] = await Promise.all([
      manager || !foundIds.length ? Promise.resolve(new Set<string>()) : selectAllIn<{ user_id: string }>(foundIds, (c, f, to) => supabase.from('team_bans').select('user_id').eq('team_id', teamId).in('user_id', c).order('user_id').range(f, to)).then((r) => new Set(r.map((b) => b.user_id))),
      limitedAmong(foundIds),
      Promise.all([
        selectAllIn<{ blocker_id: string; blocked_id: string }>(foundIds, (c, f, to) => supabase.from('user_blocks').select('blocker_id, blocked_id').in('blocker_id', c).order('id').range(f, to)),
        selectAllIn<{ blocker_id: string; blocked_id: string }>(foundIds, (c, f, to) => supabase.from('user_blocks').select('blocker_id, blocked_id').in('blocked_id', c).order('id').range(f, to)),
      ]).then(([by, of]) => {
        const out = new Set<string>(); // found players blocked either way with a current member
        for (const b of by) if (members.has(b.blocked_id)) out.add(b.blocker_id);
        for (const b of of) if (members.has(b.blocker_id)) out.add(b.blocked_id);
        return out;
      }),
    ]);
    const blockedWithTeam = (pid: string) => blocks.has(pid);
    // SEC-W-1: requests already waiting for the captain (anyone's), so a paste again asks nothing twice
    const pendingAsk = new Set(manager || !foundIds.length ? [] : (await selectAllIn<{ user_id: string }>(foundIds, (c, f, to) => supabase.from('team_join_requests').select('user_id').eq('team_id', teamId).eq('status', 'pending').in('user_id', c).order('user_id').range(f, to))).map((r) => r.user_id));
    const out: Line[] = []; const seen = new Set<string>();
    for (const l of lines) {
      const [nameIn, rawPhone] = l.fields;
      const phone = normalizePhone(rawPhone ?? '');
      if (!phone) { out.push({ n: l.n, raw: l.raw, status: 'error', error: 'The phone number is missing or isn’t one.' }); continue; }
      if (seen.has(phone)) { out.push({ n: l.n, raw: l.raw, status: 'error', error: 'This phone is in the list twice.' }); continue; }
      seen.add(phone);
      const f = found.get(phone) ?? null;
      if (!f) { out.push({ n: l.n, raw: l.raw, status: 'not_on_sportclan', phone, team_name: nameIn || undefined }); continue; }
      const u = { id: f.id, name: f.name };
      const k = { _known: f.known, ...(f.known ? {} : { team_name: nameIn || undefined }) }; // SEC-W-2: an unknown account is shown by the name typed
      if (members.has(u.id)) { out.push({ n: l.n, raw: l.raw, status: 'already_member', player: u, ...k }); continue; }
      if (!manager && u.id === userId) { out.push({ n: l.n, raw: l.raw, status: 'error', error: 'Only the team’s captain can add you to this team.', player: u, ...k }); continue; }
      if (banned.has(u.id)) { out.push({ n: l.n, raw: l.raw, status: 'error', error: 'The team’s captain removed this player — only the captain can add them back.', player: u, ...k }); continue; }
      // re-audit round 10 N10-6: the same line as a player who can't be added yet — it no longer tells a captain who
      // knows the player that a block exists with someone on his team
      if (blockedWithTeam(u.id)) { out.push({ n: l.n, raw: l.raw, status: 'error', error: CANT_ADD_YET.error, player: u, ...k }); continue; }
      if (limited.has(u.id)) { out.push({ n: l.n, raw: l.raw, status: 'error', error: CANT_ADD_YET.error, player: u, ...k }); continue; }
      if (otherMembers.has(u.id)) { out.push({ n: l.n, raw: l.raw, status: 'error', error: `Plays for ${otherMembers.get(u.id)} in the same tournament.`, player: u, ...k }); continue; }
      // Phase 5 security SEC-W-1 (S-2): an organiser who doesn't run the team no longer adds accounts to it — each
      // becomes a request its captain / co-captain approves (typed guest names elsewhere are unchanged).
      // SEC-W-2b: for an unknown account "already waiting" would say they (or someone) asked to join — it reads as a
      // fresh request (and, applied, sends nothing twice)
      if (!manager && pendingAsk.has(u.id)) { out.push({ n: l.n, raw: l.raw, status: f.known ? 'already_requested' : 'request', player: u, ...k, ...(f.known ? {} : { _waiting: true }) }); continue; }
      out.push({ n: l.n, raw: l.raw, status: manager ? 'add' : 'request', player: u, ...k });
    }
    // SEC-W-1: a private team's join code only to the people who run it
    const code = manager || (team as { is_public?: boolean | null }).is_public !== false ? team.join_code ?? null : null;
    if (!req.body?.apply) return res.json({ lines: shown(out), code });
    let added = 0; let requested = 0;
    for (const l of out.filter((x) => x.status === 'add')) {
      const { error } = await supabase.from('team_members').insert({ team_id: teamId, user_id: l.player!.id, role: 'player' });
      if (error) { l.status = 'error'; l.error = 'Couldn’t add them. Try again.'; continue; }
      l.status = 'added'; added++;
    }
    // SEC-W-1: the organiser's suggestions wait for the captain (team_join_requests, proposed_by = the organiser)
    const asked: string[] = [];
    for (const l of out.filter((x) => x.status === 'request')) {
      const pid = l.player!.id;
      if (l._waiting) { l.status = 'requested'; requested++; continue; } // SEC-W-2b: already waiting — nothing sent twice
      const { data: prior } = await supabase.from('team_join_requests').select('id, status').eq('team_id', teamId).eq('user_id', pid).maybeSingle();
      const now = new Date().toISOString();
      const { error } = prior
        ? await supabase.from('team_join_requests').update({ status: 'pending', proposed_by: userId, requested_at: now, decided_by: null, decided_at: null }).eq('id', (prior as { id: string }).id)
        : await supabase.from('team_join_requests').insert({ team_id: teamId, user_id: pid, status: 'pending', proposed_by: userId });
      if (error) { l.status = 'error'; l.error = 'Couldn’t send the request. Try again.'; continue; }
      l.status = 'requested'; requested++; asked.push(pid);
    }
    if (asked.length) {
      try {
        const { data: mgrs } = await pagedRead(() => supabase.from('team_members').select('user_id').eq('team_id', teamId).in('role', ['captain', 'vice_captain'])); // 00c sweep: every manager
        const mgrIds = ((mgrs ?? []) as Array<{ user_id: string }>).map((m) => m.user_id).filter((x) => x !== userId);
        const { data: me } = await supabase.from('users').select('name').eq('id', userId).maybeSingle();
        const by = (me as { name?: string } | null)?.name ?? 'An organiser';
        for (const pid of asked) {
          const line = out.find((x) => x.player?.id === pid);
          await notifyUsers(mgrIds, { type: 'team_join_requested', title: 'Player suggested for your team',
            body: `${by} (a tournament organiser) asks to add ${line?.player?.name ?? 'a player'} to ${team.name ?? 'your team'}. Approve or decline under Join requests.`,
            data: { teamId, requesterId: pid, proposedBy: userId } }, { actorId: userId });
        }
      } catch { /* best effort */ }
    }
    const addedIds = out.filter((l) => l.status === 'added').map((l) => l.player!.id);
    if (addedIds.length) try { await notifyUsers(addedIds, { type: 'team_member_added', title: 'Added to a team', body: `You’re in ${team.name ?? 'a team'}.`, data: { teamId } }, { actorId: userId }); } catch { /* best effort */ }
    return res.json({ lines: shown(out), added, requested, code });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

/**
 * BD-1 (badminton, 2 Dec 2026; P2C-1 A + P2C-2 A for player events) · a singles or doubles event's entries by pasting.
 * Each line is checked as the organiser's one-at-a-time add checks it (playersRefusal: one entry per event, the
 * event limit across events, mixed = a man and a woman, age / rating category, full, blocks) and, on apply, goes
 * through that same add (addPlayersEntry: approved, the players told). Phones are matched to accounts; a line with a
 * phone that isn't on SportClan is listed "not on SportClan yet" and nothing of it is added. No cap on lines.
 */
export async function bulkEntries(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const id = String(req.params.id);
    const t = await loadTournament(id);
    if (!t) return res.status(404).json({ error: 'Tournament not found' });
    if (!(await isTournamentOrganiser(id, userId))) return res.status(403).json({ error: 'Only an organiser can add players.' });
    if (t.is_parent) return res.status(409).json(ENTER_AN_EVENT); // review: a tournament with events — paste into an event
    if (t.entry_kind !== 'singles' && t.entry_kind !== 'doubles') return res.status(409).json({ error: 'This tournament is entered by teams — paste a list of teams.', code: 'ENTER_AS_TEAM' });
    const pair = t.entry_kind === 'doubles';
    const lines = pasteLines(req.body?.text);
    if (!lines.length) return res.status(400).json({ error: pair ? 'Paste one pair a line: name, phone, partner’s name, partner’s phone.' : 'Paste one player a line: name, phone.', code: 'NOTHING_PASTED' });
    const { data: codeRow } = await supabase.from('tournaments').select('entry_code').eq('id', id).maybeSingle();
    const code = (codeRow as { entry_code?: string | null } | null)?.entry_code ?? null;
    const phones = lines.flatMap((l) => [l.fields[1], pair ? l.fields[3] : undefined]).map((f) => normalizePhone(f ?? '')).filter((p): p is string => !!p);
    const { found } = await usersByPhone([...new Set(phones)], userId);
    const approvedNow = await mustCount(supabase.from('tournament_entries').select('id', { count: 'exact', head: true }).eq('tournament_id', id).eq('status', 'approved'), 'the approved entries');
    let room = t.max_teams ? t.max_teams - (approvedNow ?? 0) : Number.POSITIVE_INFINITY;
    const inEvent = await enteredPlayers(id);
    const ageLimited = hasAgeRule(entryCategory(settingsOf(t).category, settingsOf(t))); // re-audit F-2
    const out: Line[] = []; const seen = new Set<string>();
    for (const l of lines) {
      const names = pair ? [l.fields[0] ?? '', l.fields[2] ?? ''] : [l.fields[0] ?? ''];
      const typed = names.map((n) => n.trim()).filter(Boolean).join(' / ') || undefined;
      const ph = (pair ? [l.fields[1], l.fields[3]] : [l.fields[1]]).map((f) => normalizePhone(f ?? ''));
      // review: a pair's line pasted into a singles event isn't half-entered
      if (!pair && l.fields.slice(2).some((f) => f)) { out.push({ n: l.n, raw: l.raw, status: 'error', error: 'One player a line in a singles event: name, phone.', team_name: typed }); continue; }
      if (!ph[0]) { out.push({ n: l.n, raw: l.raw, status: 'error', error: 'The phone number is missing or isn’t one.', team_name: typed }); continue; }
      if (pair && !ph[1]) { out.push({ n: l.n, raw: l.raw, status: 'error', error: 'The partner’s phone number is missing or isn’t one.', team_name: typed }); continue; }
      if (pair && ph[0] === ph[1]) { out.push({ n: l.n, raw: l.raw, status: 'error', error: 'A pair is two different players.', team_name: typed }); continue; }
      const twice = (ph as string[]).find((p) => seen.has(p));
      if (twice) { out.push({ n: l.n, raw: l.raw, status: 'error', error: twice === ph[0] ? 'This player is in the list twice.' : 'The partner is in the list twice.', team_name: typed }); continue; }
      (ph as string[]).forEach((p) => seen.add(p));
      const users = (ph as string[]).map((p) => found.get(p) ?? null);
      if (users.some((u) => !u)) {
        const missing = users.map((u, i) => (u ? null : names[i]?.trim() || (ph[i] as string))).filter(Boolean) as string[];
        out.push({ n: l.n, raw: l.raw, status: 'not_on_sportclan', team_name: missing.join(' and '), phone: ph.find((p, i) => !users[i]) ?? null });
        continue;
      }
      const ids = users.map((u) => u!.id);
      // SEC-W-2: a player the organiser doesn't know is named as they typed it (no account name) until added
      const knownAll = users.every((u) => u!.known);
      const label = knownAll ? entryTeamName(users.map((u) => u!.name)) : (typed ?? 'On SportClan');
      const players = users.map((u) => ({ id: u!.id, name: u!.name }));
      const k = { _known: knownAll };
      const unname = (e: string) => (knownAll ? e : users.reduce((acc, u, i) => (u!.name ? acc.split(u!.name).join(names[i]?.trim() || 'This player') : acc), e));
      let blocked = false;
      for (const pid of ids) if (pid !== userId && (await isBlockedBetween(userId, pid))) { blocked = true; break; }
      if (blocked) { out.push({ n: l.n, raw: l.raw, status: 'error', error: 'You can’t add this player.', team_name: label, players, ...k }); continue; }
      // review SF-5: the event read once for the whole list; the event's size is counted here (room)
      // re-audit F-2: in an age-limited event an account the organiser doesn't know confirms they fit themselves —
      // the line reads `confirm` whatever its profile shows about the birth date (confirm vs add told that setting)
      const askFit = ageLimited ? users.filter((u) => !u!.known).map((u) => u!.id) : [];
      const bad = await playersRefusal(t, ids, { asOrganiser: true, organiser: userId, entered: inEvent, allowFull: true, askFit, viewer: userId });
      // the same player / pair already in is no error (pasting the list again adds nothing twice); a pair with one player
      // already in another entry is (playersRefusal names who)
      const inIt = ids.map((pid) => inEvent.get(pid)?.entry_id ?? null);
      if (inIt[0] && inIt.every((e) => e === inIt[0])) { out.push({ n: l.n, raw: l.raw, status: 'already_entered', team_name: label, players, ...k }); continue; }
      // SEC-W-3b (audit B1): a private birth date isn't the organiser's to read — the player confirms they fit (the
      // same line whatever it is); applied, they're asked and the entry is made when they have
      if (bad && isConfirmFit(bad)) { out.push({ n: l.n, raw: l.raw, status: 'confirm', team_name: label, players, ...k, _ask: askFit }); continue; }
      if (bad) { out.push({ n: l.n, raw: l.raw, status: 'error', error: unname(bad.body.error), team_name: label, players, ...k }); continue; }
      if (room <= 0) { out.push({ n: l.n, raw: l.raw, status: 'error', error: 'This event is full.', team_name: label, players, ...k }); continue; }
      room--;
      out.push({ n: l.n, raw: l.raw, status: 'add', team_name: label, players, ...k, _ask: askFit });
    }
    if (!req.body?.apply) return res.json({ lines: shown(out), code });
    let added = 0; let sent = 0;
    for (const l of out.filter((x) => x.status === 'add' || x.status === 'confirm')) {
      const r = await invokeController<{ entry?: { id?: string }; error?: string; confirm_fit?: boolean }>(addPlayersEntry, { userId, params: { id }, body: { user_ids: l.players!.map((p) => p.id) }, internal: { askFit: l._ask ?? [] } }); // re-audit F-2
      if (r.status === 200 && r.body?.confirm_fit) { l.status = 'sent'; sent++; continue; } // SEC-W-3b: asked to confirm they fit
      if (r.status !== 200) { l.status = 'refused'; l.error = (r.body as { error?: string })?.error ?? 'Not added.'; continue; } // SEC-W-2b: shown() makes an unknown account's CANT_ADD
      l.status = 'added'; l.entry_id = (r.body as { entry?: { id?: string } }).entry?.id; added++;
      if (l._known === false) l.team_name = entryTeamName((l.players ?? []).map((p) => p.name)); // SEC-W-2: named once added
    }
    return res.json({ lines: shown(out), added, sent, code });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}
