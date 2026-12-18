/**
 * Who runs SportClan (Dipak, 18 Dec 2026 · company incorporated 17 Dec 2026). ONE place for the
 * company's name, CIN and contact email, read by the privacy policy, the terms, the web pages
 * (privacy, terms, delete my account) and, in the app, Settings / About / Help.
 *
 * This file is byte-identical in the app, the server and the website (src/legal/companyDetails.ts);
 * the app's companyDetails test fails if the app's and the server's copies differ, and the
 * website's `npm run check:legal` if the site's copy is out of date. Edit all three, or none.
 *
 * Rules (Dipak, 18 Dec 2026):
 *  - the registered office ADDRESS is NOT here on purpose: it appears only in the privacy
 *    policy and the terms (privacyPolicy.ts, termsOfService.ts) — never in a footer, the
 *    delete-account page, or the app's About / Help / Settings screens;
 *  - no phone number anywhere; never the company's tax numbers (permanent account number, tax deduction account number).
 */
export const COMPANY_DETAILS_PLACEHOLDER = false;

export const COMPANY_NAME = 'NEXCLAN TECHNOLOGIES PRIVATE LIMITED';
export const COMPANY_CIN = 'U62011MR2026PTC483889';
/** The contact and Grievance Officer email (confirmed by Dipak, 18 Dec 2026). */
export const CONTACT_EMAIL = 'sportclanapp@gmail.com';

/** The "Who runs SportClan" lines: name, CIN, email — never the address. */
export const COMPANY_LINES: string[] = [
  `SportClan is owned and operated by ${COMPANY_NAME}.`,
  `CIN: ${COMPANY_CIN}`,
  `Contact email: ${CONTACT_EMAIL}`,
];

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The "Who runs SportClan" block every public page ends with. */
export function companyBlockHtml(): string {
  const note = COMPANY_DETAILS_PLACEHOLDER
    ? '\n  <p class="placeholder-note">These company details are a placeholder and will be filled in once the company is registered.</p>'
    : '';
  return `  <div class="company${COMPANY_DETAILS_PLACEHOLDER ? ' placeholder' : ''}">
  <h2>Who runs SportClan</h2>
${COMPANY_LINES.map((l) => `  <p>${esc(l)}</p>`).join('\n')}${note}
  </div>`;
}

/** Styles for the block (a dashed amber box while it is a placeholder). */
export const COMPANY_CSS = `  .company { margin-top: 36px; padding: 14px 16px; border-radius: 10px; background: #fff; }
  .company.placeholder { border: 2px dashed #F59E0B; background: #FFFBEB; }
  .placeholder-note { font-size: 12px; color: #92400E; font-weight: 700; }`;
