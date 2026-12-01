/**
 * P2C-1 A + P2C-2 A (Dipak, 1 Dec 2026) · bulk add by pasting a list.
 *   POST /tournaments/:id/bulk-teams { text, apply }  — one team a line: "name, short name, captain phone"
 *   POST /teams/:id/bulk-players     { text, apply }  — one player a line: "name, phone"
 * apply=false answers a preview (each line OK or its error); apply=true adds the OK lines. Phones are matched to
 * existing accounts — nobody is added without one: a line whose phone isn't on SportClan comes back "not on
 * SportClan yet" (the app offers the tournament's / team's join link to share). A team is the captain's own team of
 * that name in the sport when they have one, else made for them (they're its captain); each is entered through the
 * same direct-add as one at a time (every entry rule applies). No cap on lines.
 */
import { possessive } from '../utils/possessive';
import { Request, Response } from 'express';
import { supabase } from '../utils/supabase';
import { isTournamentOrganiser } from '../utils/tournamentAuth';
import { isTeamManager } from '../utils/teamAuth';
import { notifyUsers } from '../utils/notify';
import { invokeController } from '../utils/invokeController';
import { directAddTeam } from './tournaments.controller';
import { cleanTeamName, generateJoinCode } from './teams.controller';
import { normalizeShortName } from '../utils/validation';
import { selectAllIn } from '../utils/selectAll';
import { isUuid } from '../utils/uuid';

/** "98765 43210", "+91 98765-43210", "919876543210" → "+919876543210"; anything else null. */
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

type Line = { n: number; raw: string; status: string; error?: string; team_name?: string; short_name?: string | null; captain?: { id: string; name: string } | null; player?: { id: string; name: string } | null; phone?: string | null; team_id?: string | null };
async function usersByPhone(phones: string[]): Promise<Map<string, { id: string; name: string }>> {
  const rows = (await selectAllIn(phones, (c, f, to) => supabase.from('users').select('id, name, phone').in('phone', c).is('deleted_at', null).order('id').range(f, to))) as Array<{ id: string; name: string | null; phone: string }>;
  return new Map(rows.map((r) => [r.phone, { id: r.id, name: r.name ?? 'Player' }]));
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
    const found = await usersByPhone([...new Set(phones)]);
    const seen = new Set<string>();
    const { data: entered } = await supabase.from('tournament_entries').select('team_id, team:teams!team_id(name, short_name)').eq('tournament_id', id).in('status', ['pending', 'approved', 'waitlisted']);
    const enteredRows = (entered ?? []) as Array<{ team_id: string; team: { name?: string; short_name?: string | null } | null }>;
    const enteredNames = new Set(enteredRows.map((e) => String(e.team?.name ?? '').toLowerCase()));
    // R1 run (RL-006, AD-15): a short name already used in this tournament (or earlier in the list), and a captain who
    // already plays for an entered team, are line errors in the preview — not found out only when applying
    const shortsTaken = new Map(enteredRows.filter((e) => e.team?.short_name).map((e) => [String(e.team!.short_name).toLowerCase(), String(e.team!.name ?? '')]));
    const enteredIds = enteredRows.map((e) => e.team_id);
    const { data: enteredMembers } = enteredIds.length ? await supabase.from('team_members').select('user_id, team_id').in('team_id', enteredIds) : { data: [] };
    const playsFor = new Map(((enteredMembers ?? []) as Array<{ user_id: string; team_id: string }>).map((m) => [m.user_id, String(enteredRows.find((e) => e.team_id === m.team_id)?.team?.name ?? 'another team')]));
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
      if (playsFor.has(cap.id)) { out.push({ n: l.n, raw: l.raw, status: 'error', error: `The captain already plays for ${playsFor.get(cap.id)} in this tournament.`, team_name: name.value }); continue; }
      // the captain's own team of that name in this sport, else a new one
      const { data: own } = await supabase.from('team_members').select('team_id, role, team:teams!team_id(id, name, sport_id, deleted_at, short_name)').eq('user_id', cap.id).in('role', ['captain', 'vice_captain']);
      const mine = ((own ?? []) as Array<{ team_id: string; team: { name?: string; sport_id?: string; deleted_at?: string | null; short_name?: string | null } | null }>)
        .find((r) => r.team && !r.team.deleted_at && r.team.sport_id === t.sport_id && String(r.team.name ?? '').toLowerCase() === key);
      if (mine) {
        // R1 phone run F-R1-15: an existing team keeps its own short name (the line's isn't applied), so a short name it
        // shares with another team is no error — as when adding one at a time (E64-017 shows full names then)
        const own = String(mine.team?.short_name ?? '').toLowerCase();
        if (own && !shortsTaken.has(own)) shortsTaken.set(own, name.value!);
      } else {
        const st = shortTaken(); if (st) { out.push(st); continue; }
        if (sk) shortsTaken.set(sk, name.value!);
      }
      out.push({ n: l.n, raw: l.raw, status: mine ? 'existing_team' : 'new_team', team_name: name.value, short_name: short.value ?? null, captain: cap, team_id: mine?.team_id ?? null });
    }
    if (!req.body?.apply) return res.json({ lines: out, code: t.entry_code ?? null });
    let added = 0;
    for (const l of out.filter((x) => x.status === 'new_team' || x.status === 'existing_team')) {
      let teamId = l.team_id ?? null;
      if (!teamId) {
        let join_code = generateJoinCode();
        for (let i = 0; i < 5; i++) { const { data: ex } = await supabase.from('teams').select('id').eq('join_code', join_code).maybeSingle(); if (!ex) break; join_code = generateJoinCode(); }
        const { data: team, error } = await supabase.from('teams').insert({ sport_id: t.sport_id, name: l.team_name, created_by: l.captain!.id, join_code, ...(l.short_name ? { short_name: l.short_name } : {}) }).select('id').single();
        if (error || !team) { l.status = 'error'; l.error = 'The team couldn’t be made. Try again.'; continue; }
        teamId = (team as { id: string }).id;
        await supabase.from('team_members').insert({ team_id: teamId, user_id: l.captain!.id, role: 'captain' });
      }
      const r = await invokeController<{ error?: string }>(directAddTeam, { userId, params: { id }, body: { team_id: teamId } });
      if (r.status !== 200) { l.status = 'refused'; l.error = (r.body as { error?: string })?.error ?? 'Not added.'; continue; }
      l.status = 'added'; l.team_id = teamId; added++;
      try { await notifyUsers([l.captain!.id], { type: 'tournament_updated', title: 'Your team was added', body: `${l.team_name} is in ${t.name ?? 'a tournament'}.`, data: { tournamentId: id, teamId: teamId as string } }, { actorId: userId }); } catch { /* best effort */ }
    }
    return res.json({ lines: out, added, code: t.entry_code ?? null });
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
    const { data: team } = await supabase.from('teams').select('id, name, join_code, deleted_at').eq('id', teamId).maybeSingle();
    if (!team) return res.status(404).json({ error: 'Team not found' });
    if (team.deleted_at) return res.status(410).json({ error: 'This team is disbanded.', code: 'TEAM_DISBANDED' });
    // the team's captain / co-captain, or an organiser of a tournament it's in
    let allowed = await isTeamManager(teamId, userId);
    const { data: ents } = await supabase.from('tournament_entries').select('tournament_id').eq('team_id', teamId).in('status', ['pending', 'approved', 'waitlisted']);
    const tids = [...new Set(((ents ?? []) as Array<{ tournament_id: string }>).map((e) => e.tournament_id))];
    if (!allowed) for (const tid of tids) if (await isTournamentOrganiser(tid, userId)) { allowed = true; break; }
    if (!allowed) return res.status(403).json({ error: 'Only the team’s captain or a tournament organiser can add players.' });
    const lines = pasteLines(req.body?.text);
    if (!lines.length) return res.status(400).json({ error: 'Paste one player a line: name, phone.', code: 'NOTHING_PASTED' });
    const phones = lines.map((l) => normalizePhone(l.fields[1] ?? '')).filter((p): p is string => !!p);
    const found = await usersByPhone([...new Set(phones)]);
    const { data: mem } = await supabase.from('team_members').select('user_id').eq('team_id', teamId);
    const members = new Set(((mem ?? []) as Array<{ user_id: string }>).map((m) => m.user_id));
    // a player on another team in the same tournament can't join this one (SC-240)
    const others = tids.length ? ((await supabase.from('tournament_entries').select('team_id, tournament_id, team:teams!team_id(name)').in('tournament_id', tids).in('status', ['pending', 'approved', 'waitlisted']).neq('team_id', teamId)).data ?? []) as Array<{ team_id: string; team: { name?: string } | null }> : [];
    const otherMembers = new Map<string, string>();
    if (others.length) {
      const { data: om } = await supabase.from('team_members').select('team_id, user_id').in('team_id', others.map((o) => o.team_id));
      for (const r of (om ?? []) as Array<{ team_id: string; user_id: string }>) otherMembers.set(r.user_id, others.find((o) => o.team_id === r.team_id)?.team?.name ?? 'another team');
    }
    const out: Line[] = []; const seen = new Set<string>();
    for (const l of lines) {
      const [nameIn, rawPhone] = l.fields;
      const phone = normalizePhone(rawPhone ?? '');
      if (!phone) { out.push({ n: l.n, raw: l.raw, status: 'error', error: 'The phone number is missing or isn’t one.' }); continue; }
      if (seen.has(phone)) { out.push({ n: l.n, raw: l.raw, status: 'error', error: 'This phone is in the list twice.' }); continue; }
      seen.add(phone);
      const u = found.get(phone) ?? null;
      if (!u) { out.push({ n: l.n, raw: l.raw, status: 'not_on_sportclan', phone, team_name: nameIn || undefined }); continue; }
      if (members.has(u.id)) { out.push({ n: l.n, raw: l.raw, status: 'already_member', player: u }); continue; }
      if (otherMembers.has(u.id)) { out.push({ n: l.n, raw: l.raw, status: 'error', error: `Plays for ${otherMembers.get(u.id)} in the same tournament.`, player: u }); continue; }
      out.push({ n: l.n, raw: l.raw, status: 'add', player: u });
    }
    if (!req.body?.apply) return res.json({ lines: out, code: team.join_code ?? null });
    let added = 0;
    for (const l of out.filter((x) => x.status === 'add')) {
      const { error } = await supabase.from('team_members').insert({ team_id: teamId, user_id: l.player!.id, role: 'player' });
      if (error) { l.status = 'error'; l.error = 'Couldn’t add them. Try again.'; continue; }
      l.status = 'added'; added++;
    }
    const addedIds = out.filter((l) => l.status === 'added').map((l) => l.player!.id);
    if (addedIds.length) try { await notifyUsers(addedIds, { type: 'team_member_added', title: 'Added to a team', body: `You’re in ${team.name ?? 'a team'}.`, data: { teamId } }, { actorId: userId }); } catch { /* best effort */ }
    return res.json({ lines: out, added, code: team.join_code ?? null });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}
