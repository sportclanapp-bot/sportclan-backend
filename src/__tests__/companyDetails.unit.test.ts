/**
 * Company details (Dipak, 18 Dec 2026): SportClan is owned and operated by NEXCLAN TECHNOLOGIES
 * PRIVATE LIMITED. The privacy policy and the terms name the company, its registered office and
 * the Grievance Officer (DPDP Rules 2025, Rule 9; replies within 90 days). The ADDRESS is in those
 * two texts ONLY — the delete-account page and every "Who runs SportClan" block show name, CIN
 * and email. No phone number, PAN or TAN anywhere.
 */
import fs from 'fs';
import path from 'path';
import { privacyPolicyHtml } from '../legal/privacyPage';
import { termsOfServiceHtml } from '../legal/termsPage';
import { deleteAccountHtml } from '../legal/deleteAccountPage';
import { PRIVACY_POLICY } from '../legal/privacyPolicy';
import { TERMS_OF_SERVICE } from '../legal/termsOfService';
import { COMPANY_CIN, COMPANY_LINES, COMPANY_NAME, CONTACT_EMAIL } from '../legal/companyDetails';

const ADDRESS = 'P N 36, Durdarshan Colony, Shahada, Nandurbar 425409, Maharashtra, India';
const ADDRESS_PARTS = [/Durdarshan/i, /425409/, /Shahada/i, /Nandurbar/i, /P N 36/];
const PHONE = /(?:\+91[\s-]?)?\b[6-9]\d{4}[\s-]?\d{5}\b|tel:/;
const PAN_TAN = /\b[A-Z]{5}\d{4}[A-Z]\b|\b[A-Z]{4}\d{5}[A-Z]\b|\b(?:PAN|TAN)\b/;
const text = (h: string) => h.replace(/<style>[\s\S]*?<\/style>/, '').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&');
const all = (doc: { sections: { paragraphs: string[] }[] }) => doc.sections.flatMap((s) => s.paragraphs).join('\n');

it('the one place: name, CIN and the confirmed contact email', () => {
  expect(COMPANY_NAME).toBe('NEXCLAN TECHNOLOGIES PRIVATE LIMITED');
  expect(COMPANY_CIN).toBe('U62011MR2026PTC483889');
  expect(CONTACT_EMAIL).toBe('sportclanapp@gmail.com');
  expect(COMPANY_LINES).toEqual([
    'SportClan is owned and operated by NEXCLAN TECHNOLOGIES PRIVATE LIMITED.',
    'CIN: U62011MR2026PTC483889',
    'Contact email: sportclanapp@gmail.com',
  ]);
});

it('privacy policy: a Grievance Officer section — name, designation, email, address, how to ask, 90 days', () => {
  expect(PRIVACY_POLICY.effectiveDate).toBe('18 December 2026');
  const g = PRIVACY_POLICY.sections.find((s) => /Grievance Officer/.test(s.label));
  expect(g).toBeDefined();
  const t = g!.paragraphs.join('\n');
  expect(t).toContain('SportClan is owned and operated by NEXCLAN TECHNOLOGIES PRIVATE LIMITED (CIN U62011MR2026PTC483889).');
  expect(t).toContain(`Registered office: ${ADDRESS}.`);
  expect(t).toContain('Grievance Officer: Vijay Chavan, Director. Email: sportclanapp@gmail.com.');
  expect(t).toContain('Settings → Send feedback in the app');
  expect(t).toContain('within 90 days');
  expect(t).toContain('Data Protection Board of India');
  const page = text(privacyPolicyHtml());
  expect(page).toContain(ADDRESS);
  expect(page).toContain('Grievance Officer: Vijay Chavan, Director');
});

it('terms: who operates SportClan, the registered office and the Grievance Officer', () => {
  expect(TERMS_OF_SERVICE.effectiveDate).toBe('18 December 2026');
  const t = all(TERMS_OF_SERVICE);
  expect(TERMS_OF_SERVICE.sections[0]!.label).toBe('Who we are');
  expect(t).toContain('SportClan is owned and operated by NEXCLAN TECHNOLOGIES PRIVATE LIMITED (CIN U62011MR2026PTC483889)');
  expect(t).toContain(`Registered office: ${ADDRESS}.`);
  expect(t).toContain('our Grievance Officer is Vijay Chavan, Director — email sportclanapp@gmail.com');
  expect(text(termsOfServiceHtml())).toContain(ADDRESS);
});

it('delete-account page: name and email, never the address', () => {
  const t = text(deleteAccountHtml());
  expect(t).toContain('NEXCLAN TECHNOLOGIES PRIVATE LIMITED');
  expect(t).toContain('Contact email: sportclanapp@gmail.com');
  for (const r of ADDRESS_PARTS) expect(t).not.toMatch(r);
});

it('the address is written ONLY in privacyPolicy.ts and termsOfService.ts; no phone, PAN or TAN in any server source', () => {
  const src = path.join(__dirname, '..');
  const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(d, e.name);
    if (e.isDirectory()) return e.name === '__tests__' ? [] : walk(p);
    return /\.(ts|js|html|json)$/.test(e.name) ? [p] : [];
  });
  const withAddress: string[] = [];
  const leaks: string[] = [];
  for (const f of walk(src)) {
    const s = fs.readFileSync(f, 'utf8');
    const rel = path.relative(src, f);
    if (ADDRESS_PARTS.some((r) => r.test(s))) withAddress.push(rel);
    if (rel.startsWith('legal') && (PHONE.test(s) || PAN_TAN.test(s))) leaks.push(rel);
  }
  expect(withAddress.sort()).toEqual([path.join('legal', 'privacyPolicy.ts'), path.join('legal', 'termsOfService.ts')]);
  expect(leaks).toEqual([]);
  for (const h of [privacyPolicyHtml(), termsOfServiceHtml(), deleteAccountHtml()]) {
    expect(text(h)).not.toMatch(PHONE);
    expect(text(h)).not.toMatch(PAN_TAN);
  }
});
