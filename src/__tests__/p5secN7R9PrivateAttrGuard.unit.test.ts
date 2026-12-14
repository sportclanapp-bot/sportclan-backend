/**
 * Phase 5 security, re-audit round 9 N7 — THE ROOT-LEVEL GUARD (static).
 *
 * After nine rounds the common root cause was one shape: a standing confirmation / a decision about X not tied to the
 * value it was about, reading a mutable private attribute of Y at a time the asker can choose. Rounds 1–9 closed it by
 * enumeration (the auditor's path table); this test keeps it closed by construction:
 *
 *  A. Every source file that touches a private attribute — `dob` (and a request's `current_dob` / `requested_dob`),
 *     `show_dob`, the consent tables, the privacy columns, `user_blocks` — is on the allow-list below, with the kinds it
 *     may touch and WHY (one line each). A new file that touches one fails here until it is reviewed against the rule
 *     (bind every standing confirmation to the values it was about; decide privacy toward the viewer in
 *     utils/privateAttrs) and listed. A listed file that no longer touches a kind fails too (the list stays true).
 *  B. Whether a date of birth is private is decided ONLY in utils/privateAttrs (`dobShown` / `dobPrivacyFor`): no other
 *     file reads `.show_dob` off a row.
 *  C. Fingerprints are made ONLY in utils/privateAttrs (no other `createHmac`): every binding is the same keyed one.
 *
 * The scan parses each file with the TypeScript compiler (identifiers and string / template text; comments ignored).
 */
import * as ts from 'typescript';
import { readdirSync, readFileSync } from 'fs';
import { join, relative } from 'path';

type Kind = 'dob' | 'show_dob' | 'consent' | 'privacy' | 'blocks';
const WORDS: Record<Kind, string[]> = {
  dob: ['dob', 'current_dob', 'requested_dob'],
  show_dob: ['show_dob'],
  consent: ['parental_consents', 'parental_consent_events'],
  privacy: ['discoverability', 'message_privacy', 'tag_privacy'],
  blocks: ['user_blocks'],
};
const KIND_OF = new Map<string, Kind>((Object.entries(WORDS) as Array<[Kind, string[]]>).flatMap(([k, ws]) => ws.map((w) => [w, k] as [string, Kind])));

/** The allow-list: file → the kinds it may touch, and why (reviewed against the rule, round 9). */
const ALLOW: Record<string, { kinds: Kind[]; why: string }> = {
  'utils/privateAttrs.ts': { kinds: ['blocks', 'dob', 'show_dob'], why: 'THE helper: keyed fingerprints, standing confirmations, privacy toward a viewer (show_dob + blocks either way, round 9 N4).' },
  'utils/parentalConsent.ts': { kinds: ['consent', 'dob'], why: 'PD-5 state: under 18 by the date + consent + the "I\'m 18 now" step, which counts only while bound to the date (standingHolds, round 9 N1); same reads for everyone.' },
  'controllers/parentalConsent.controller.ts': { kinds: ['consent', 'dob'], why: 'The person\'s OWN parent-approval state and own "I\'m 18 now" (bound by standingPrint); a parent\'s own date for NOT_ADULT. Own data to self.' },
  'controllers/dobChange.controller.ts': { kinds: ['consent', 'dob'], why: 'The person\'s own date-change requests (to self) and the admin list (requireAdmin); an approval reads nobody\'s date to decide (AD-DOB-ROOT-b).' },
  'utils/dobChange.ts': { kinds: ['dob'], why: 'The 7-day / 30-day rules on the person\'s OWN date (to self).' },
  'utils/dobTraces.ts': { kinds: ['dob'], why: 'Deletion / purge: erases the person\'s date requests and blanks their fingerprints (writes only).' },
  'utils/profileRules.ts': { kinds: ['dob'], why: 'Validates a typed date of birth (shape, not in the future) — the value the person sends, no read.' },
  'utils/tournamentSettings.ts': { kinds: ['dob'], why: 'Age arithmetic (categoryProblem / ageOn) on dates the CALLER read and passed in, with the caller\'s privacy flags (ageUnchecked).' },
  'controllers/tournaments.controller.ts': { kinds: ['dob', 'show_dob'], why: 'Entry checks (categoryRefusalFor, entryVerdicts) read roster dates for the age rule; privacy toward the requester via dobPrivacyFor; standing fit records bound by fingerprints (fitFor).' },
  'controllers/pairEntries.controller.ts': { kinds: ['dob', 'show_dob'], why: 'Player / pair entry checks (playersRefusal): one read of the players\' dates; privacy via dobPrivacyFor; records bound by fingerprints.' },
  'controllers/tournamentInvites.controller.ts': { kinds: ['dob', 'show_dob'], why: 'confirmFit: her own date (her act) and a partner who confirmed this pair (fingerprint); partner privacy via dobPrivacyFor.' },
  'controllers/tieLineup.controller.ts': { kinds: ['dob', 'show_dob'], why: 'Tie "pairs N+" order: setter\'s own + dates public toward him (dobPrivacyFor); asks bound to asked_dob / set_ages / set_rules / set_letters / age_on.' },
  'controllers/categoryPrizes.controller.ts': { kinds: ['dob', 'show_dob'], why: 'Prize suggestions: only dates public toward the viewer are read (dobPrivacyFor); private ones are never suggested.' },
  'controllers/boardFederation.controller.ts': { kinds: ['dob'], why: 'Federation band check passes dob: null — rating only, no date read.' },
  'controllers/users.controller.ts': { kinds: ['blocks', 'dob', 'privacy', 'show_dob'], why: 'Own profile read / edit (own dob, show_dob, privacy settings); another\'s profile nulls the date unless dobShown; blocks list / block / unblock; profile hidden across a block.' },
  'controllers/account.controller.ts': { kinds: ['blocks', 'consent', 'dob', 'privacy', 'show_dob'], why: 'The person\'s OWN data export (DPDP) and account deletion — own data to self.' },
  'controllers/auth.controller.ts': { kinds: ['dob', 'show_dob'], why: 'Sign-up writes the person\'s own date (show_dob false) and returns it to them.' },
  'controllers/dev.controller.ts': { kinds: ['dob'], why: 'Dev seeding (random adult dates); /dev is not mounted in production.' },
  'controllers/bulkAdd.controller.ts': { kinds: ['blocks', 'privacy'], why: 'Bulk add by phone: "Who can find you" and blocks hide an account (one status for "no account" and "can\'t be found", SEC-W-2b).' },
  'controllers/messages.controller.ts': { kinds: ['blocks', 'privacy'], why: 'Who can message you + blocks gate a DM / group add (to the sender about their own reach).' },
  'controllers/community.controller.ts': { kinds: ['privacy'], why: 'Mention / tag suggestions honour "Who can find you" and "Who can tag you".' },
  'controllers/search.controller.ts': { kinds: ['privacy'], why: 'Search honours "Who can find you" (followers-only hidden from others).' },
  'routes/services.routes.ts': { kinds: ['privacy'], why: 'Services listing honours "Who can find you" (followers-only).' },
  'utils/blocks.ts': { kinds: ['blocks'], why: 'The block reads every viewer-relative hide uses (blockedUserIds / isBlockedBetween / targetUserHidden).' },
  'utils/messagePrivacy.ts': { kinds: ['privacy'], why: 'mayMessage: "Who can message you" (to the sender about their own reach).' },
  'utils/tagPrivacy.ts': { kinds: ['privacy'], why: '"Who can tag you" (a tag is withheld; to the tagger about their own reach).' },
};
/** B: files that may read `.show_dob` off a row. */
const SHOW_DOB_READERS = new Set(['utils/privateAttrs.ts']);
/** C: files that may make a keyed fingerprint. */
const HMAC_MAKERS = new Set(['utils/privateAttrs.ts']);

const SRC = join(__dirname, '..');
function sources(dir = SRC): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== '__tests__') out.push(...sources(p)); } else if (/\.ts$/.test(e.name) && !/\.d\.ts$/.test(e.name)) out.push(p);
  }
  return out.sort();
}
type Scan = { kinds: Set<Kind>; showDobReads: number; hmac: number };
export function scan(text: string, name = 'x.ts'): Scan {
  const sf = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true);
  const out: Scan = { kinds: new Set(), showDobReads: 0, hmac: 0 };
  const words = (s: string) => { for (const w of s.match(/[A-Za-z0-9_]+(?:-[A-Za-z0-9_]+)*/g) ?? []) { const k = KIND_OF.get(w); if (k) out.kinds.add(k); } };
  const visit = (n: ts.Node): void => {
    if (ts.isIdentifier(n)) { const k = KIND_OF.get(n.text); if (k) out.kinds.add(k); if (n.text === 'createHmac') out.hmac++; }
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n)) words(n.text);
    if (ts.isPropertyAccessExpression(n) && n.name.text === 'show_dob') out.showDobReads++;
    if (ts.isElementAccessExpression(n) && ts.isStringLiteralLike(n.argumentExpression) && n.argumentExpression.text === 'show_dob') out.showDobReads++;
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}
const scans = new Map(sources().map((f) => [relative(SRC, f).split('\\').join('/'), scan(readFileSync(f, 'utf8'), f)]));

test('A: every file touching a private attribute is on the allow-list, with only the kinds it is listed for', () => {
  const bad: string[] = [];
  for (const [f, s] of scans) {
    if (!s.kinds.size) continue;
    const allowed = new Set(ALLOW[f]?.kinds ?? []);
    const extra = [...s.kinds].filter((k) => !allowed.has(k)).sort();
    if (extra.length) bad.push(`${f}: ${extra.join(',')}${ALLOW[f] ? ' (not listed for these kinds)' : ' (NOT on the allow-list — review it against the private-attribute rule, then list it with the reason)'}`);
  }
  expect(bad).toEqual([]);
});

test('A: the allow-list stays true — every entry exists, has a reason, and still touches every kind it lists', () => {
  const stale: string[] = [];
  for (const [f, a] of Object.entries(ALLOW)) {
    const s = scans.get(f);
    if (!s) { stale.push(`${f}: no such file`); continue; }
    if (a.why.trim().length < 20) stale.push(`${f}: no reason given`);
    const gone = a.kinds.filter((k) => !s.kinds.has(k));
    if (gone.length) stale.push(`${f}: no longer touches ${gone.join(',')}`);
  }
  expect(stale).toEqual([]);
  expect(Object.keys(ALLOW).length).toBe(26); // the reviewed size (round 9) — a change here is a reviewed change
});

test('B: whether a date of birth is private is decided only in utils/privateAttrs (nobody else reads .show_dob)', () => {
  const readers = [...scans].filter(([f, s]) => s.showDobReads > 0 && !SHOW_DOB_READERS.has(f)).map(([f, s]) => `${f} (${s.showDobReads})`);
  expect(readers).toEqual([]);
});

test('C: fingerprints are made only in utils/privateAttrs (one keyed binding for every standing confirmation)', () => {
  const makers = [...scans].filter(([f, s]) => s.hmac > 0 && !HMAC_MAKERS.has(f)).map(([f]) => f);
  expect(makers).toEqual([]);
});

test('the scan itself: identifiers and string text count; comments and look-alikes do not', () => {
  const s = scan(`// dob show_dob user_blocks
    /* parental_consents */
    const a = 'id, name, dob'; const b = x.show_dob; const c = \`\${y}discoverability\`;
    const d = '/me/dob-request'; const e = 'dob_change_requests'; const f = asked_dob; createHmac('sha256', k);`);
  expect([...s.kinds].sort()).toEqual(['dob', 'privacy', 'show_dob']);
  expect(s.showDobReads).toBe(1);
  expect(s.hmac).toBe(1);
  // a new file that reads a private attribute is caught (the guard's point)
  const fresh = scan(`export async function f(id: string) { const { data } = await supabase.from('users').select('id, dob').eq('id', id); return data; }`);
  expect(fresh.kinds.has('dob')).toBe(true);
});

// eslint-disable-next-line import/first
import { standingPrint, standingHolds, dobPrint, dobShown, dobPrivacyFor } from '../utils/privateAttrs';

test('the binding primitive: a standing confirmation holds only while every attribute it was about is unchanged', () => {
  const U = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002';
  const p = standingPrint('adult', U, { dob: '2008-12-20' });
  expect(standingHolds(p, 'adult', U, { dob: '2008-12-20' })).toBe(true);
  expect(standingHolds(p, 'adult', U, { dob: '2009-03-10' })).toBe(false); // the value moved: lapsed by itself
  expect(standingHolds(p, 'other', U, { dob: '2008-12-20' })).toBe(false); // another kind of confirmation
  expect(standingHolds(p, 'adult', 'aaaaaaaa-aaaa-4aaa-8aaa-000000000003', { dob: '2008-12-20' })).toBe(false);
  expect(standingHolds(null, 'adult', U, { dob: '2008-12-20' })).toBe(false); // made before its binding: never counts
  expect(standingHolds('', 'adult', U, { dob: '2008-12-20' })).toBe(false);
  expect(standingPrint('k', U, { b: 1, a: 2 })).toBe(standingPrint('k', U, { a: 2, b: 1 })); // key order aside
  expect(p).not.toContain('2008'); // no date in the stored value
  expect(dobPrint('ev', U, '1990-01-01')).toHaveLength(24);
});

test('privacy toward a viewer is decided here: shown only on an explicit "show"', async () => {
  expect(dobShown({ show_dob: true })).toBe(true);
  expect(dobShown({ show_dob: false })).toBe(false);
  expect(dobShown({ show_dob: null })).toBe(false);
  expect(dobShown(undefined)).toBe(false);
  const priv = await dobPrivacyFor([], []);
  expect([priv({ show_dob: true }), priv({ show_dob: null })]).toEqual([false, true]);
});
