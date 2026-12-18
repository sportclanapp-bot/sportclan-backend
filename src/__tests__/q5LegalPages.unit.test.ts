/**
 * Q5 (Dipak, 21 Nov 2026, F011) · the privacy policy and the "delete my account" pages stay on
 * the backend's own pages, worded like the current app: no payments, no premium, and the
 * Pvt Ltd company details (a placeholder until 18 Dec 2026; now filled — companyDetails.unit.test.ts).
 */
import fs from 'fs';
import path from 'path';
import { privacyPolicyHtml } from '../legal/privacyPage';
import { termsOfServiceHtml } from '../legal/termsPage';
import { deleteAccountHtml } from '../legal/deleteAccountPage';
import { COMPANY_DETAILS_PLACEHOLDER } from '../legal/companyDetails';

const pages = { privacy: privacyPolicyHtml(), terms: termsOfServiceHtml(), delete: deleteAccountHtml() };
const text = (h: string) => h.replace(/<style>[\s\S]*?<\/style>/, '').replace(/<[^>]+>/g, ' ');

it.each(Object.entries(pages))('%s: no premium, subscription or paid plan is offered', (_n, h) => {
  const t = text(h);
  expect(t).not.toMatch(/premium|razorpay|subscri(be|ption)|per month|₹|upgrade|buy coins|coin pack|5 posts/i);
});
it.each(Object.entries(pages))('%s: ends with the company details — name, CIN, email; no placeholder (18 Dec 2026)', (_n, h) => {
  expect(COMPANY_DETAILS_PLACEHOLDER).toBe(false);
  expect(h).toContain('<h2>Who runs SportClan</h2>');
  expect(h).toContain('<div class="company">');
  expect(text(h)).not.toMatch(/placeholder|_{4,}/i);
  expect(h).toContain('<p>SportClan is owned and operated by NEXCLAN TECHNOLOGIES PRIVATE LIMITED.</p>');
  expect(h).toContain('<p>CIN: U62011MR2026PTC483889</p>');
  expect(h).toContain('<p>Contact email: sportclanapp@gmail.com</p>');
});
it('privacy: says there are no payments, and links the deletion page', () => {
  expect(text(pages.privacy)).toContain('There are no payments: coins can’t be bought and have no cash value.');
  expect(pages.privacy).toContain('<a href="/delete-account.html">How to delete your account</a>');
});
it('delete page: the app’s steps and what happens, nothing to cancel, a way without the app', () => {
  const t = text(pages.delete);
  expect(t).toContain('Go to Profile → Settings → Delete account.');
  expect(t).toContain('Type DELETE, tap “Delete my account”, then confirm it’s you with your password or a sign-in code.');
  expect(t).toContain('Your account is deleted straight away.');
  expect(t).toContain('Your phone number is held for 30 days so nobody can sign back in to the account.');
  expect(t).toContain('Posts, comments and messages you wrote stay, shown as “Deleted User”'); // W-6 (12 Dec 2026): comments named too
  expect(t).toContain('SportClan has no payments and no paid plans: there is nothing to cancel or refund.');
  expect(t).toMatch(/Can’t open the app\?/);
  expect(t).not.toMatch(/within 30 days|72 hours|support@sportclan\.in/);
});
it('the delete page is served before the static files, like the policy', () => {
  const idx = fs.readFileSync(path.join(__dirname, '..', 'index.ts'), 'utf8');
  expect(idx).toMatch(/app\.get\('\/delete-account\.html', \(_req, res\) => \{ res\.type\('html'\)\.send\(deleteAccountHtml\(\)\); \}\);/);
  expect(idx.indexOf("app.get('/delete-account.html'")).toBeLessThan(idx.indexOf('express.static'));
});
it.each(Object.entries(pages))('%s: the line under the title is white on the dark header (it was dark grey, unreadable)', (_n, h) => {
  expect(h).toMatch(/\.header p \{[^}]*color: #fff;/);
});
it('Q18 follow-up: privacy page and delete page say a one-way hash of the number is kept only for invite coins', () => {
  const line = 'A one-way hash of the number (it cannot be turned back into the number) is kept only to stop the same number claiming invite coins twice.';
  expect(text(pages.privacy)).toContain(line);
  expect(text(pages.delete)).toContain(line);
});
