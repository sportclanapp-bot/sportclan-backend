/**
 * Phase 5 security — the private-attribute guard's engine (round 9 N7, hardened in re-audit round 10 N10-1).
 *
 * `guard(root)` scans `<root>/src/**\/*.ts` (outside `__tests__`) with the TypeScript compiler and
 * `<root>/supabase/migrations/*.sql`, and returns every violation (an empty list = clean). The rules:
 *
 *  A  a file that touches a private attribute — the columns (`dob` and its derived forms, `show_dob`, the consent tables,
 *     the privacy columns, `user_blocks`) or a DECISION helper about age / PD-5 / privacy toward a viewer (`limitedAmong`,
 *     `playersRefusal`, `dobPrivacyFor`, …: kind `age`) — must be on ALLOW for exactly those kinds, with a reason, and with
 *     the NUMBER of uses of each kind pinned: a new read / decision inside a listed file changes the count and fails
 *     until it is reviewed (round 10: the allowlist used to work per file — any new decision in a listed file passed).
 *  B  only utils/privateAttrs decides whether a date of birth is private: no other file reads `show_dob` off a row —
 *     `.show_dob`, `['show_dob']`, a destructured `{ show_dob }`, `'show_dob' in x`.
 *  C  fingerprints: `createHmac` only in utils/privateAttrs; any other hash (`createHash`, `pbkdf2`, `scrypt`, `subtle`,
 *     `hkdf`) only in a HASH_ALLOW file with its reason — and never in a file that touches a date / consent / an age
 *     decision; no computed member of a `crypto` import (`crypto[name]`).
 *  D  no column / table / helper name built from pieces: a string made with `+`, a template, `.concat()` or
 *     `[...].join()` (constants in the same file are followed) must not spell a guarded word that none of its pieces
 *     holds whole (`'d' + 'ob'`, `` `id, ${d}ob` ``, `'show_' + 'dob'`, `'create' + 'Hmac'`).
 *  E  no `*` read of a guarded table (`from('users').select('*')`, `select('*, …')`) and no embedded `users(*)` /
 *     `users!fk(*)` (or any guarded table's) anywhere.
 *  F  on a query of a guarded table, the column arguments of select / eq / lt / order / … are literals (or same-file
 *     constants); a query on a table chosen at run time (`from(table)`) only in a DYNAMIC_FROM file, with its reason.
 *  G  every `.rpc(name)` names, as a literal, a function defined in supabase/migrations (which S scans).
 *  S  a SQL function or view that reads a private column, the consent tables or `user_blocks`, or a whole `users` row
 *     (`select *` / `users.*` / `setof users`), is on SQL_ALLOW with its reason.
 *
 * What a static test can NEVER prove (round 10, honest): it reads spelling and shape, not meaning. A name computed from
 * data the compiler can't see (an env var, a decoded string, `String.fromCharCode`, a key from a request), a query built
 * through a variable holding the builder, a value passed through a generic helper (`selectAll(table)`), a new caller of
 * an EXISTING exported function that wraps a decision (the count pins the wrapper's file, not every caller), a decision
 * made on data already read for another purpose, or SQL run from outside the migrations — none of these is visible. The
 * guard makes the common, accidental shapes fail CI; the rule itself (bind every standing confirmation to the values it
 * was about; decide privacy toward the viewer in utils/privateAttrs) still needs a reviewer.
 */
import * as ts from 'typescript';
import { readdirSync, readFileSync, existsSync } from 'fs';
import { join, relative } from 'path';

export type Kind = 'dob' | 'show_dob' | 'consent' | 'privacy' | 'blocks' | 'age';
export const WORDS: Record<Kind, string[]> = {
  // round 10: and the derived forms — a tie ask's bound print / snapshot ages, a request's dates
  dob: ['dob', 'current_dob', 'requested_dob', 'asked_dob', 'set_ages', 'fitDobs', 'dobOf'],
  show_dob: ['show_dob'],
  consent: ['parental_consents', 'parental_consent_events'],
  privacy: ['discoverability', 'message_privacy', 'tag_privacy'],
  blocks: ['user_blocks'],
  // round 10 (N10-1 rec. 1): the decision helpers — a file that calls one decides about someone's age / PD-5 state /
  // privacy toward a viewer without naming a column, so it is listed like a file that reads one
  age: ['limitedAmong', 'consentState', 'refuseLimitedTarget', 'refuseLimitedMinor', 'targetUserHidden', 'categoryRefusalFor', 'entryRefusal',
    'entryVerdicts', 'playersRefusal', 'fitFor', 'fitConfirmed', 'fitRecords', 'fitPair', 'recordFit', 'categoryProblem', 'isMinorDob', 'ageOn',
    'ageOnDay', 'ageReferenceDate', 'dobPrivacyFor', 'dobShown', 'dobPrint', 'dobPrintKey', 'standingPrint', 'standingHolds', 'adultStepHolds',
    'adultStepPrint', 'lockEligibility', 'askToConfirmFit'],
};
export const KIND_OF = new Map<string, Kind>((Object.entries(WORDS) as Array<[Kind, string[]]>).flatMap(([k, ws]) => ws.map((w) => [w, k] as [string, Kind])));
export const HASH_WORDS = ['createHmac', 'createHash', 'pbkdf2', 'pbkdf2Sync', 'scrypt', 'scryptSync', 'subtle', 'hkdf', 'hkdfSync'];
export const GUARDED_TABLES = ['users', 'dob_change_requests', 'parental_consents', 'parental_consent_events', 'user_blocks', 'tie_fit_asks'];
/** D: words that must never be spelt by putting pieces together */
const BUILT = new Set([...KIND_OF.keys(), ...HASH_WORDS, ...GUARDED_TABLES]);
const COLUMN_METHODS = new Set(['select', 'eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'like', 'ilike', 'is', 'in', 'contains', 'containedBy', 'overlaps', 'order', 'filter', 'not', 'textSearch']);
const GLOBALS = new Set(['Array', 'Buffer', 'Object', 'Set', 'Map', 'Promise', 'Uint8Array', 'JSON', 'String', 'Number']);
const EMBED_STAR = new RegExp(`\\b(${GUARDED_TABLES.join('|')})(![A-Za-z0-9_]+)?\\s*\\(\\s*\\*`);

type Uses = Partial<Record<Kind, number>>;
/**
 * A: the reviewed list — file → its kinds with the number of uses of each (pinned), and why it is harmless. Round 9
 * reviewed 26 files; round 10 added the 16 that decide through a helper without naming a column (they were invisible).
 */
export const ALLOW: Record<string, { uses: Uses; why: string }> = {
  'utils/privateAttrs.ts': { uses: { age: 10, blocks: 1, dob: 2, show_dob: 2 }, why: 'THE helper: keyed fingerprints, standing confirmations, privacy toward a viewer (show_dob + blocks either way, round 9 N4).' },
  'utils/parentalConsent.ts': { uses: { age: 24, consent: 4, dob: 32 }, why: 'PD-5 state: under 18 by the date + consent + the "I\'m 18 now" step, which counts only while bound to the date (standingHolds, round 9 N1); same reads for everyone.' },
  'controllers/parentalConsent.controller.ts': { uses: { age: 8, consent: 12, dob: 13 }, why: 'The person\'s OWN parent-approval state and own "I\'m 18 now" (bound by standingPrint); a parent\'s own date for NOT_ADULT. Own data to self.' },
  'controllers/dobChange.controller.ts': { uses: { age: 6, consent: 1, dob: 40 }, why: 'The person\'s own date-change requests (to self) and the admin list (requireAdmin; decided by a super-admin only, round 10 N10-3); an approval reads nobody\'s date to decide (AD-DOB-ROOT-b).' },
  'utils/dobChange.ts': { uses: { dob: 4 }, why: 'The 7-day / 30-day rules on the person\'s OWN date (to self).' },
  'utils/dobTraces.ts': { uses: { dob: 9 }, why: 'Deletion / purge: erases the person\'s date requests and blanks their fingerprints / snapshot ages (writes only).' },
  'utils/profileRules.ts': { uses: { dob: 12 }, why: 'Validates a typed date of birth (shape, not in the future) — the value the person sends, no read.' },
  'utils/tournamentSettings.ts': { uses: { age: 6, dob: 18 }, why: 'Age arithmetic (categoryProblem / ageOn) on dates the CALLER read and passed in, with the caller\'s privacy flags (ageUnchecked).' },
  'controllers/tournaments.controller.ts': { uses: { age: 42, dob: 13, show_dob: 4 }, why: 'Entry checks (categoryRefusalFor, entryVerdicts) read roster dates for the age rule; privacy toward the requester via dobPrivacyFor; standing fit records bound by fingerprints (fitFor).' },
  'controllers/pairEntries.controller.ts': { uses: { age: 22, dob: 11, show_dob: 2 }, why: 'Player / pair entry checks (playersRefusal): one read of the players\' dates; privacy via dobPrivacyFor; records bound by fingerprints.' },
  'controllers/tournamentInvites.controller.ts': { uses: { age: 12, dob: 14, show_dob: 2 }, why: 'confirmFit: her own date (her act) and a partner who confirmed this pair (fingerprint); partner privacy via dobPrivacyFor toward her and the asker.' },
  'controllers/tieLineup.controller.ts': { uses: { age: 10, dob: 40, show_dob: 2 }, why: 'Tie "pairs N+" order: setter\'s own + dates public toward him (dobPrivacyFor); asks bound to asked_dob / set_ages / set_rules / set_letters / age_on.' },
  'controllers/categoryPrizes.controller.ts': { uses: { age: 4, dob: 4, show_dob: 2 }, why: 'Prize suggestions: only dates public toward the viewer are read (dobPrivacyFor); private ones are never suggested.' },
  'controllers/boardFederation.controller.ts': { uses: { age: 2, dob: 1 }, why: 'Federation band check passes dob: null — rating only, no date read.' },
  'controllers/users.controller.ts': { uses: { age: 15, blocks: 5, dob: 19, privacy: 12, show_dob: 5 }, why: 'Own profile read / edit (own dob, show_dob, privacy settings); another\'s profile nulls the date unless dobShown; blocks list / block / unblock; profile and its parts hidden across a block or for a limited minor (targetUserHidden, PD-5 by design).' },
  'controllers/account.controller.ts': { uses: { blocks: 1, consent: 1, dob: 3, privacy: 3, show_dob: 1 }, why: 'The person\'s OWN data export (DPDP) and account deletion — own data to self.' },
  'controllers/auth.controller.ts': { uses: { dob: 7, show_dob: 1 }, why: 'Sign-up writes the person\'s own date (show_dob false) and returns it to them.' },
  'controllers/dev.controller.ts': { uses: { dob: 1 }, why: 'Dev seeding (random adult dates); /dev is not mounted in production.' },
  'controllers/bulkAdd.controller.ts': { uses: { age: 4, blocks: 2, privacy: 3 }, why: 'Bulk add by phone: "Who can find you" and blocks hide an account (one status for "no account" and "can\'t be found", SEC-W-2b); limited minors and age checks via limitedAmong / playersRefusal toward the organiser.' },
  'controllers/messages.controller.ts': { uses: { blocks: 2, privacy: 7 }, why: 'Who can message you + blocks gate a DM / group add (to the sender about their own reach; a block among others reads as any refusal, round 10 N10-6).' },
  'controllers/community.controller.ts': { uses: { age: 2, privacy: 12 }, why: 'Mention / tag suggestions honour "Who can find you", "Who can tag you" and PD-5 (limitedAmong).' },
  'controllers/search.controller.ts': { uses: { age: 2, privacy: 9 }, why: 'Search honours "Who can find you" (followers-only hidden from others) and PD-5 (limitedAmong).' },
  'routes/services.routes.ts': { uses: { privacy: 3 }, why: 'Services listing honours "Who can find you" (followers-only).' },
  'utils/blocks.ts': { uses: { age: 3, blocks: 5 }, why: 'The block reads every viewer-relative hide uses (blockedUserIds / isBlockedBetween / targetUserHidden + PD-5); a failed read throws (round 10 N10-4).' },
  'utils/messagePrivacy.ts': { uses: { privacy: 3 }, why: 'mayMessage: "Who can message you" (to the sender about their own reach).' },
  'utils/tagPrivacy.ts': { uses: { privacy: 3 }, why: '"Who can tag you" (a tag is withheld; a failed read tags nobody, round 10 N10-4).' },
  // ---- round 10 (N10-1): files that decide through a helper without naming a column, invisible to round 9's list ----
  'utils/eligibilityLock.ts': { uses: { age: 22, dob: 9 }, why: 'Standing fit records: recorded and counted only with the fingerprints of the dates they were about (dobPrint via dobOf from the caller\'s one read); the age day frozen with the lock.' },
  'utils/categoryPrizes.ts': { uses: { age: 2 }, why: 'Prize suggestion arithmetic (categoryProblem) on players whose dates the caller already filtered to the ones public toward the viewer.' },
  'controllers/lateEntry.controller.ts': { uses: { age: 4 }, why: 'Late player / pair entry: playersRefusal toward the organiser + actor (privacy via dobPrivacyFor), askToConfirmFit for the rest.' },
  'controllers/teams.controller.ts': { uses: { age: 2 }, why: 'PD-5 (limitedAmong) on joins and approvals — one answer for a limited minor and a block among others (CANT_ADD_YET, round 10 N10-6).' },
  'controllers/badges.controller.ts': { uses: { age: 2 }, why: 'A profile part: hidden (404) across a block or for a limited minor — targetUserHidden, as the profile.' },
  'controllers/features.controller.ts': { uses: { age: 2 }, why: 'Season recap: a profile part hidden by targetUserHidden, as the profile.' },
  'controllers/honours.controller.ts': { uses: { age: 2 }, why: 'Honours: a profile part hidden by targetUserHidden, as the profile.' },
  'controllers/insights.controller.ts': { uses: { age: 2 }, why: 'Insights: a profile part hidden by targetUserHidden, as the profile.' },
  'controllers/kudos.controller.ts': { uses: { age: 3 }, why: 'Kudos lists / counts: a profile part hidden by targetUserHidden, as the profile.' },
  'routes/community.routes.ts': { uses: { age: 3 }, why: 'Mounts refuseLimitedMinor (the caller\'s OWN PD-5 limits) on posting routes.' },
  'routes/invites.routes.ts': { uses: { age: 5 }, why: 'Mounts refuseLimitedMinor (own) and refuseLimitedTarget (a limited minor isn\'t invited; one neutral answer).' },
  'routes/matches.routes.ts': { uses: { age: 3 }, why: 'Mounts refuseLimitedMinor (the caller\'s own PD-5 limits).' },
  'routes/messages.routes.ts': { uses: { age: 6 }, why: 'Mounts refuseLimitedMinor (own) and refuseLimitedTarget (DM / group: one neutral answer).' },
  'routes/profilePosts.routes.ts': { uses: { age: 3 }, why: 'Mounts refuseLimitedMinor (the caller\'s own PD-5 limits).' },
  'routes/teams.routes.ts': { uses: { age: 6 }, why: 'Mounts refuseLimitedMinor (own) and refuseLimitedTarget (team add: one neutral answer).' },
  'routes/tournaments.routes.ts': { uses: { age: 9 }, why: 'Mounts refuseLimitedMinor (the caller\'s own PD-5 limits).' },
};
/** B: files that may read `show_dob` off a row. */
export const SHOW_DOB_READERS = new Set(['utils/privateAttrs.ts']);
/** B: reviewed exceptions — not a decision about anyone's date toward a viewer (the count is pinned). */
export const SHOW_DOB_OWN: Record<string, { n: number; why: string }> = {
  'controllers/users.controller.ts': { n: 1, why: 'The person\'s OWN settings edit: `\'show_dob\' in patch` stamps show_dob_set_at when they change it.' },
};
/** E: reviewed `*` reads of a guarded table (the count is pinned). */
export const STAR_OWN: Record<string, { n: number; why: string }> = {
  'controllers/parentalConsent.controller.ts': { n: 2, why: 'The parental_consents row of the person themself (their own state) or of the child who asked THIS parent\'s number — own data, never a list.' },
};
/** C: the one keyed fingerprint. */
export const HMAC_MAKERS = new Set(['utils/privateAttrs.ts']);
/** C: other hashes, each reviewed — none of them touches a date (a file here may not touch dob / show_dob / consent / age). */
export const HASH_ALLOW: Record<string, string> = {
  'utils/tournamentInvites.ts': 'The invitation\'s `seen` fingerprint (id, inviter, team, role, options) — what the person was shown, no date.',
  'utils/otpCheck.ts': 'The verified marker of an OTP code.',
  'utils/secretEqual.ts': 'Constant-time comparison of two secrets (hash both, compare).',
  'utils/refreshTokenStore.ts': 'Refresh tokens are stored hashed.',
  'controllers/admin.controller.ts': 'A short fingerprint of a configured API key, shown to admins instead of the key.',
  'controllers/messages.controller.ts': 'A content hash of a message for idempotent sends.',
  'controllers/referrals.controller.ts': 'A referral code derived from a phone number.',
  'controllers/matches.controller.ts': 'A version tag (events + lines) for a match\'s scoring view.',
  // integration/next (board + p5-sec3 together): the board's Swiss draft tag met sec3's guard for the first time
  'controllers/swiss.controller.ts': 'A Swiss draft round\'s version tag (round, pairings, bye) so Publish refuses a re-paired or changed round (board audit A3, DRAFT_CHANGED) — pairing numbers only, no person data.',
};
/** F: files that query a table (or a guarded table's column) chosen at run time, each reviewed. */
export const DYNAMIC_FROM: Record<string, string> = {
  'utils/leaseCore.ts': 'Scoring / hub leases: the lease tables its two callers name (scoringLease, hubLease).',
  'utils/follows.ts': 'Tournament / team followers: two fixed tables by kind.',
  'utils/softDelete.ts': 'Soft delete of content rows (posts, comments …) by table name from its callers.',
  'utils/postVisibility.ts': 'Moderated content: a fixed CONTENT map of tables.',
  'utils/dobTraces.ts': 'Erasure: its own fixed pair of tables / json columns (tournament_invites.options, tie_fit_asks.detail), and fixed column pairs (user_id / asked_by).',
  'controllers/account.controller.ts': 'The person\'s OWN data export: a fixed list of tables, each filtered to their own rows.',
  'controllers/community.controller.ts': 'Likes of posts: the post / profile-post likes table by kind (post_id, user_id only).',
  'controllers/features.controller.ts': 'groupCount: counts per id on the activity tables its callers name (no private column).',
};
/** S: SQL functions / views that touch a private column, each reviewed. */
export const SQL_ALLOW: Record<string, string> = {
  services_type_counts: 'Counts for the services listing — honours "Who can find you" and blocks toward the viewer (the listing\'s own rule).',
  parental_consent_events_append_only: 'A trigger refusing any change to the consent log (append-only) — reads nothing.',
};

export type Scan = { uses: Map<Kind, number>; showDobReads: number; hmac: number; hash: number; problems: string[] };

const unwrap = (n: ts.Expression): ts.Expression => {
  let x = n;
  while (ts.isParenthesizedExpression(x) || ts.isAsExpression(x) || ts.isNonNullExpression(x) || ts.isTypeAssertionExpression(x) || ts.isSatisfiesExpression(x)) x = x.expression;
  return x;
};
type Folded = { t: string; pieces: string[]; comp: boolean };
const UNK: Folded = { t: '\u0000', pieces: [], comp: false };
const wordsOf = (s: string): string[] => s.match(/[A-Za-z0-9_]+/g) ?? [];

export function scan(text: string, name = 'x.ts'): Scan {
  const sf = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true);
  const out: Scan = { uses: new Map(), showDobReads: 0, hmac: 0, hash: 0, problems: [] };
  const add = (k: Kind) => out.uses.set(k, (out.uses.get(k) ?? 0) + 1);
  const words = (s: string) => { for (const w of s.match(/[A-Za-z0-9_]+(?:-[A-Za-z0-9_]+)*/g) ?? []) { const k = KIND_OF.get(w); if (k) add(k); if (HASH_WORDS.includes(w)) { out.hash++; if (w === 'createHmac') out.hmac++; } } };
  const where = (n: ts.Node) => `line ${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}`;
  // same-file constants (D / F follow them); a name declared twice is unknown
  const consts = new Map<string, ts.Expression | null>();
  const cryptoNames = new Set<string>();
  const collect = (n: ts.Node): void => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && (ts.getCombinedNodeFlags(n) & ts.NodeFlags.Const)) consts.set(n.name.text, consts.has(n.name.text) ? null : n.initializer);
    if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier) && /^(node:)?crypto$/.test(n.moduleSpecifier.text) && n.importClause) {
      if (n.importClause.name) cryptoNames.add(n.importClause.name.text);
      const nb = n.importClause.namedBindings;
      if (nb && ts.isNamespaceImport(nb)) cryptoNames.add(nb.name.text);
    }
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && ts.isCallExpression(n.initializer) && ts.isIdentifier(n.initializer.expression) && n.initializer.expression.text === 'require'
      && n.initializer.arguments[0] && ts.isStringLiteral(n.initializer.arguments[0]) && /^(node:)?crypto$/.test(n.initializer.arguments[0].text)) cryptoNames.add(n.name.text);
    ts.forEachChild(n, collect);
  };
  collect(sf);
  const fold = (n: ts.Expression, depth = 0): Folded | null => {
    const x = unwrap(n);
    if (ts.isStringLiteral(x) || ts.isNoSubstitutionTemplateLiteral(x)) return { t: x.text, pieces: [x.text], comp: false };
    if (ts.isIdentifier(x)) { const init = consts.get(x.text); return init && depth < 6 ? fold(init, depth + 1) : null; }
    if (ts.isBinaryExpression(x) && x.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const a = fold(x.left, depth + 1); const b = fold(x.right, depth + 1);
      if (!a && !b) return null;
      const l = a ?? UNK; const r = b ?? UNK;
      return { t: l.t + r.t, pieces: [...l.pieces, ...r.pieces], comp: true };
    }
    if (ts.isConditionalExpression(x)) { // either branch (both are checked)
      const a = fold(x.whenTrue, depth + 1); const b = fold(x.whenFalse, depth + 1);
      if (!a || !b) return null;
      return { t: `${a.t} ${b.t}`, pieces: [...a.pieces, ...b.pieces], comp: a.comp || b.comp };
    }
    if (ts.isTemplateExpression(x)) {
      let t = x.head.text; const pieces = [x.head.text];
      for (const s of x.templateSpans) { const f = fold(s.expression, depth + 1) ?? UNK; t += f.t + s.literal.text; pieces.push(...f.pieces, s.literal.text); }
      return { t, pieces, comp: true };
    }
    if (ts.isCallExpression(x) && ts.isPropertyAccessExpression(x.expression)) {
      const m = x.expression.name.text; const recv = unwrap(x.expression.expression);
      if (m === 'concat') {
        const base = fold(recv, depth + 1); if (!base) return null;
        const parts = x.arguments.map((a) => fold(a, depth + 1) ?? UNK);
        return { t: base.t + parts.map((p) => p.t).join(''), pieces: [...base.pieces, ...parts.flatMap((p) => p.pieces)], comp: true };
      }
      if (m === 'join' && ts.isArrayLiteralExpression(recv)) {
        const parts = recv.elements.map((e) => fold(e as ts.Expression, depth + 1) ?? UNK);
        const sep = x.arguments[0] ? (fold(x.arguments[0], depth + 1) ?? UNK) : { t: ',', pieces: [','], comp: false };
        return { t: parts.map((p) => p.t).join(sep.t), pieces: [...parts.flatMap((p) => p.pieces), ...sep.pieces], comp: true };
      }
    }
    return null;
  };
  const isComposite = (n: ts.Node): n is ts.Expression => (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken) || ts.isTemplateExpression(n)
    || (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && ['concat', 'join'].includes(n.expression.name.text));
  /** the `.from(x)` a query chain starts with: its argument, or undefined when the chain has none */
  const fromOf = (e: ts.Expression): ts.Expression | undefined => {
    let x: ts.Expression = e;
    for (;;) {
      x = unwrap(x);
      if (ts.isCallExpression(x)) {
        if (ts.isPropertyAccessExpression(x.expression) && x.expression.name.text === 'from' && x.arguments.length === 1) {
          const recv = unwrap(x.expression.expression); // Array.from / Buffer.from … aren't queries
          if (ts.isIdentifier(recv) && GLOBALS.has(recv.text)) return undefined;
          return x.arguments[0];
        }
        x = x.expression; continue;
      }
      if (ts.isPropertyAccessExpression(x)) { x = x.expression; continue; }
      return undefined;
    }
  };
  const visit = (n: ts.Node): void => {
    if (ts.isIdentifier(n)) { const k = KIND_OF.get(n.text); if (k) add(k); if (HASH_WORDS.includes(n.text)) { out.hash++; if (n.text === 'createHmac') out.hmac++; } }
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n)) {
      words(n.text);
      if (EMBED_STAR.test(n.text)) out.problems.push(`E: ${where(n)} a whole-row embed of a guarded table (${n.text.match(EMBED_STAR)![0]}…)`);
    }
    // B
    if (ts.isPropertyAccessExpression(n) && n.name.text === 'show_dob') out.showDobReads++;
    if (ts.isElementAccessExpression(n) && ts.isStringLiteralLike(n.argumentExpression) && n.argumentExpression.text === 'show_dob') out.showDobReads++;
    if (ts.isBindingElement(n) && ((n.propertyName && ts.isIdentifier(n.propertyName) && n.propertyName.text === 'show_dob') || (n.propertyName && ts.isStringLiteral(n.propertyName) && n.propertyName.text === 'show_dob') || (!n.propertyName && ts.isIdentifier(n.name) && n.name.text === 'show_dob'))) out.showDobReads++;
    if (ts.isShorthandPropertyAssignment(n) && n.name.text === 'show_dob') out.showDobReads++;
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.InKeyword && ts.isStringLiteralLike(n.left) && n.left.text === 'show_dob') out.showDobReads++;
    // C: a computed member of the crypto module
    if (ts.isElementAccessExpression(n)) { const o = unwrap(n.expression); if (ts.isIdentifier(o) && cryptoNames.has(o.text) && !ts.isStringLiteralLike(n.argumentExpression)) out.problems.push(`C: ${where(n)} a computed member of crypto (${o.text}[…])`); }
    // D
    if (isComposite(n) && !(n.parent && isComposite(n.parent)) && !(n.parent && ts.isTemplateSpan(n.parent))) {
      const f = fold(n);
      if (f && f.comp) {
        const whole = new Set(f.pieces.flatMap(wordsOf));
        for (const w of wordsOf(f.t)) if (BUILT.has(w) && !whole.has(w)) out.problems.push(`D: ${where(n)} "${w}" is built from pieces`);
      }
    }
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) {
      const m = n.expression.name.text;
      // G
      if (m === 'rpc') {
        const a = n.arguments[0]; const f = a ? fold(a) : null;
        if (!f || f.t.includes('\u0000')) out.problems.push(`G: ${where(n)} an rpc whose function name isn't a literal`);
        else out.problems.push(`G?${f.t}@${where(n)}`); // resolved against the migrations by guard()
      }
      // E / F
      if (COLUMN_METHODS.has(m)) {
        const fromArg = fromOf(n.expression.expression);
        if (fromArg) {
          const tf = fold(fromArg);
          const table = tf && !tf.t.includes('\u0000') ? tf.t : null;
          if (!table) out.problems.push(`F?dynamic@${where(n)}`); // allowed only in DYNAMIC_FROM (checked by guard())
          const guarded = !table || GUARDED_TABLES.includes(table);
          const a = n.arguments[0];
          if (guarded && a) {
            const f = fold(a);
            if (!f || f.t.includes('\u0000')) out.problems.push(table ? `F?dynamic@${where(n)} .${m}() on ${table} with a column argument that isn't a literal` : `F?dynamic@${where(n)} a column argument that isn't a literal`);
            else if (m === 'select' && f.t.includes('*')) out.problems.push(table ? `E*${where(n)} a * read of ${table}` : `F?dynamic@${where(n)} a * read`);
          }
        }
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

/** S: functions and views in the migrations (name → whether it touches a private column / a whole users row). */
export function sqlScan(dir: string): Map<string, { sensitive: boolean; file: string }> {
  const out = new Map<string, { sensitive: boolean; file: string }>();
  if (!existsSync(dir)) return out;
  const W = new RegExp(`\\b(${[...WORDS.dob, ...WORDS.show_dob, ...WORDS.consent, ...WORDS.privacy, ...WORDS.blocks].join('|')})\\b`, 'i');
  const WHOLE = /(select\s+\*\s+(into\s+\w+\s+)?from\s+(public\.)?users\b|\busers\.\*|setof\s+(public\.)?users\b)/i;
  const norm = (s: string) => s.replace(/"/g, '').replace(/^public\./i, '').toLowerCase();
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) {
    const t = readFileSync(join(dir, f), 'utf8').replace(/--[^\n]*/g, '');
    for (const m of t.matchAll(/create\s+(?:or\s+replace\s+)?function\s+([\w."]+)\s*\(([\s\S]*?)\bas\s+(\$\w*\$)([\s\S]*?)\3/gi)) {
      const name = norm(m[1]); const sens = W.test(m[4]) || WHOLE.test(m[2] + m[4]);
      out.set(name, { sensitive: (out.get(name)?.sensitive ?? false) || sens, file: f });
    }
    for (const m of t.matchAll(/create\s+(?:or\s+replace\s+)?function\s+([\w."]+)\s*\(([^;]*?)\bas\s+'([\s\S]*?)'\s*(;|language)/gi)) {
      const name = norm(m[1]); const sens = W.test(m[3]) || WHOLE.test(m[2] + m[3]);
      out.set(name, { sensitive: (out.get(name)?.sensitive ?? false) || sens, file: f });
    }
    for (const m of t.matchAll(/create\s+(?:or\s+replace\s+)?(?:materialized\s+)?view\s+([\w."]+)([\s\S]*?);/gi)) {
      const name = norm(m[1]); const sens = W.test(m[2]) || WHOLE.test(m[2]) || /select\s+\*/i.test(m[2]);
      out.set(name, { sensitive: (out.get(name)?.sensitive ?? false) || sens, file: f });
    }
  }
  return out;
}

export function sources(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== '__tests__') out.push(...sources(p)); } else if (/\.ts$/.test(e.name) && !/\.d\.ts$/.test(e.name)) out.push(p);
  }
  return out.sort();
}

const cache = new Map<string, Scan>();
/** Scan a tree: `<root>/src` and `<root>/supabase/migrations`. A file's scan is cached by its text. */
export function scanTree(root: string): Map<string, Scan> {
  const src = join(root, 'src');
  return new Map(sources(src).map((f) => {
    const text = readFileSync(f, 'utf8'); const key = `${relative(src, f)}\u0000${text}`;
    let s = cache.get(key); if (!s) { s = scan(text, relative(src, f)); cache.set(key, s); }
    return [relative(src, f).split('\\').join('/'), s];
  }));
}
const usesText = (u: Map<Kind, number> | Uses) => (u instanceof Map ? [...u] : Object.entries(u)).sort(([a], [b]) => a.localeCompare(b)).map(([k, n]) => `${k}:${n}`).join(' ');

/** Every violation in the tree at `root` (empty = clean). */
export function guard(root: string): string[] {
  const scans = scanTree(root);
  const sql = sqlScan(join(root, 'supabase', 'migrations'));
  const bad: string[] = [];
  for (const [f, s] of scans) {
    const a = ALLOW[f];
    // A: listed, with exactly these kinds and counts
    if (s.uses.size && !a) bad.push(`A: ${f} touches ${usesText(s.uses)} — NOT on the allow-list (review it against the private-attribute rule, then list it with its reason and counts)`);
    if (a) {
      const want = usesText(a.uses); const got = usesText(s.uses);
      if (want !== got) bad.push(`A: ${f} uses changed: listed "${want}", now "${got}" — review the change, then update the count`);
      if (a.why.trim().length < 20) bad.push(`A: ${f} has no reason`);
    }
    if (s.showDobReads && !SHOW_DOB_READERS.has(f) && SHOW_DOB_OWN[f]?.n !== s.showDobReads) bad.push(`B: ${f} reads show_dob itself (${s.showDobReads}) — decide privacy in utils/privateAttrs (dobShown / dobPrivacyFor)`);
    if (s.hmac && !HMAC_MAKERS.has(f)) bad.push(`C: ${f} makes an HMAC — fingerprints only through utils/privateAttrs`);
    const hashes = s.hash - s.hmac;
    if (hashes && !HASH_ALLOW[f] && !HMAC_MAKERS.has(f)) bad.push(`C: ${f} hashes (createHash / pbkdf2 / scrypt / subtle / hkdf) — not a reviewed hash; a fingerprint of a private value goes through utils/privateAttrs`);
    if (hashes && HASH_ALLOW[f] && (['dob', 'show_dob', 'consent', 'age'] as Kind[]).some((k) => s.uses.has(k))) bad.push(`C: ${f} hashes AND touches a date / consent / an age decision — an unkeyed fingerprint of a private value`);
    const stars = s.problems.filter((p) => p.startsWith('E*'));
    if (stars.length && STAR_OWN[f]?.n !== stars.length) for (const p of stars) bad.push(`E: ${f} ${p.slice(2)}`);
    for (const p of s.problems) {
      if (p.startsWith('E*')) continue;
      if (p.startsWith('G?')) { const [name, at] = p.slice(2).split('@'); if (!sql.has(name.toLowerCase())) bad.push(`G: ${at} rpc('${name}') — no such function in supabase/migrations (S can't see what it reads)`); continue; }
      if (p.startsWith('F?dynamic@')) { if (!DYNAMIC_FROM[f]) bad.push(`F: ${f} ${p.slice(10)} — not a literal table / column, and not a reviewed DYNAMIC_FROM file`); continue; }
      bad.push(`${p.slice(0, 2)} ${f} ${p.slice(3)}`);
    }
  }
  for (const [f] of Object.entries(ALLOW)) if (!scans.has(f)) bad.push(`A: ${f} is listed but doesn't exist`);
  for (const [f, e] of Object.entries(SHOW_DOB_OWN)) if (scans.get(f)?.showDobReads !== e.n) bad.push(`B: ${f} SHOW_DOB_OWN count ${e.n} is stale (now ${scans.get(f)?.showDobReads ?? 0}) — review`);
  for (const [f, e] of Object.entries(STAR_OWN)) if ((scans.get(f)?.problems.filter((p) => p.startsWith('E*')).length ?? 0) !== e.n) bad.push(`E: ${f} STAR_OWN count ${e.n} is stale — review`);
  for (const [f] of Object.entries(HASH_ALLOW)) { const s = scans.get(f); if (!s || s.hash - s.hmac === 0) bad.push(`C: ${f} is on HASH_ALLOW but no longer hashes`); }
  for (const [name, d] of sql) if (d.sensitive && !SQL_ALLOW[name]) bad.push(`S: ${d.file} function / view ${name} reads a private column or a whole users row — review it, then list it in SQL_ALLOW`);
  for (const name of Object.keys(SQL_ALLOW)) if (!sql.get(name)?.sensitive) bad.push(`S: ${name} is on SQL_ALLOW but no longer touches a private column`);
  return bad;
}
/** The counts a listed file has now (to fill ALLOW after a reviewed change). */
export function usesOf(root: string, f: string): string { return usesText(scanTree(root).get(f)?.uses ?? new Map()); }
