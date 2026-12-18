/**
 * F010 / F011 (launch test plan, Round 1) · SportClan's privacy policy — ONE text
 * for the app's Privacy policy screen and the server's /privacy-policy.html page.
 *
 * This file is byte-identical in both repos:
 *   app     src/legal/privacyPolicy.ts
 *   server  src/legal/privacyPolicy.ts
 * and the app's privacyPolicyParity test fails if they differ. Edit both, or
 * neither. The two used to be separate copies and both drifted from the app:
 * the screen said a deleted account is kept for 30 days (deletion is immediate),
 * and the web page promised an emailed export within 72 hours (the export is an
 * instant file in Settings) and named services the app doesn't use.
 *
 * 18 Dec 2026 (Dipak): who runs SportClan and the Grievance Officer (DPDP Rules 2025, Rule 9;
 * replies within 90 days). The registered office address is written here and in the terms
 * ONLY (not in companyDetails.ts, footers or the app's screens). Pending lawyer review.
 */
import { COMPANY_CIN, COMPANY_NAME, CONTACT_EMAIL } from './companyDetails';

export type PolicySection = { label: string; paragraphs: string[] };

const REGISTERED_OFFICE = 'P N 36, Durdarshan Colony, Shahada, Nandurbar 425409, Maharashtra, India';

export const PRIVACY_POLICY: { title: string; effectiveDate: string; sections: PolicySection[] } = {
  title: 'Privacy policy',
  effectiveDate: '18 December 2026',
  sections: [
    {
      label: 'What we collect',
      paragraphs: [
        'Your phone number (to sign you in with a code), name, username, date of birth, and anything else you choose to add: email, password, gender, city, bio, link, photo and your sports.',
        'What you do in SportClan: matches you play or score, teams and tournaments, posts, comments, messages, follows, gifts and coins.',
        'When and from which device you sign in (device model and app version), so you can see and end your sign-ins in Settings → Active sessions.',
        'Crash reports with the device model and operating system version (Android or iOS), so we can fix bugs.',
      ],
    },
    {
      label: 'What we don’t collect or do',
      paragraphs: [
        'We don’t ask for your location, contacts, SMS or microphone. The camera is used only to read QR codes and take a photo you choose; nothing from it is recorded or uploaded except that photo.',
        'We don’t track you across other apps, we don’t sell your data, and there are no ads in SportClan.',
        'There are no payments: coins can’t be bought and have no cash value.',
      ],
    },
    {
      label: 'Who sees what',
      paragraphs: [
        'Your profile (name, username, photo, bio, sports and public stats) can be seen by anyone using SportClan.',
        'Your phone number is never shown to other people. Your date of birth stays hidden unless you turn on “Show date of birth”.',
        'Messages and group chats are seen only by the people in them.',
        'You can make your profile private, choose who may message you or tag you, and block people (Settings → Privacy, Settings → Blocklist).',
      ],
    },
    {
      label: 'Who processes it for us',
      paragraphs: [
        'Render (runs our server), Supabase (stores the database), Cloudflare R2 (stores photos), Sentry (crash reports), Expo, with Firebase on Android and Apple on iPhone (push notifications) and 2Factor (sends sign-in codes by SMS). They process data only to provide these services to SportClan.',
      ],
    },
    {
      label: 'Your controls',
      paragraphs: [
        'Change your details any time in Profile → Edit profile.',
        'Settings → Export my data gives you a file with everything we hold about you, straight away.',
        'Settings → Delete account deletes your account straight away. Your name, photo, bio, link, email, gender, date of birth and local area are erased and you are signed out everywhere. Your posts, comments, messages, reviews you wrote and match scores stay, shown as “Deleted User” with no name or photo, so other people’s chats and results don’t change. Your phone number is held for 30 days so nobody can sign back in to the account; after that it is erased and can be used for a brand-new account. A one-way hash of the number (it cannot be turned back into the number) is kept only to stop the same number claiming invite coins twice.',
      ],
    },
    {
      label: 'Who we are, and the Grievance Officer for your data',
      paragraphs: [
        `SportClan is owned and operated by ${COMPANY_NAME} (CIN ${COMPANY_CIN}). Registered office: ${REGISTERED_OFFICE}. The company decides how your data is used (under India’s Digital Personal Data Protection Act, 2023, it is the “Data Fiduciary”).`,
        `Grievance Officer: Vijay Chavan, Director. Email: ${CONTACT_EMAIL}. Post: the registered office above.`,
        'To ask about your data, or to see, correct or erase it, name someone to act for you, or complain about how we handled it: email the Grievance Officer, or use Settings → Send feedback in the app. Say what you want and give the phone number of your SportClan account so we can find it. We may ask you to confirm the request is yours.',
        'We reply as soon as we can, and within 90 days of getting your request.',
        'If you are not happy with our reply, you can complain to the Data Protection Board of India.',
      ],
    },
  ],
};
