# Security checklist

Every answer points at the code that proves it. Status:

- **Done**: built, and the code or a CI check shows it.
- **Partly**: some of it is built; the gap is named.
- **Missing**: not built yet, or not written down.

Checked against branch `feat/org-finance` on 2026-12-12, including its uncommitted work. Paths are from the repo root.

---

## 01 Security rules

| Question | Status | Answer and evidence |
|---|---|---|
| Is every field checked on the server before saving, not only in the browser? | Done | Server actions parse every input with Zod schemas or `read*` functions from `packages/core` (e.g. `addMemberInput` in `packages/core/src/team.ts`, `readDestination` / `readBillingDetails` used by `apps/web/src/app/dashboard/payouts/payout-actions.ts`, `readMailServer`, `readUtr`). The database checks them again with `CHECK` constraints and RLS policies in `packages/db/prisma/migrations/*`, tested by `packages/db/checks/*.sql` in CI (`.github/workflows/ci.yml`). |
| What happens when someone types code into a form? | Done | React escapes all text by default. Every `dangerouslySetInnerHTML` renders markup we build ourselves: pass SVGs escape every word with `escapeXml` (`packages/core/src/pass-design.ts`), and the event JSON-LD escapes every `<` (`apps/web/src/app/event/[slug]/page.tsx`). A nonce-based Content-Security-Policy with `strict-dynamic` blocks scripts that get injected anyway (`apps/web/src/lib/csp.ts`). SQL goes through Prisma or tagged `$queryRaw`, never built from strings. |
| Where do passwords and keys live, and proof they aren't in the code? | Done | In the environment only (Vercel for production, `.env.local` for local). `.gitignore` ignores every `.env*` except `.env.example`. CI runs a pinned, checksum-checked `gitleaks` scan on every change (`.github/workflows/ci.yml`, "Secret scan"). Google client secrets live only in the Supabase dashboard. There are no user passwords: sign-in is Google or an email link. |
| How many wrong tries before a login is slowed or locked? | Done | Email sign-in links: 5 an hour per address, 60 per 10 minutes and 300 a day per network. Google sign-in and link returns: 120 per 10 minutes per network. Two-step codes: 10 per 15 minutes per person, 60 per network (`apps/web/src/lib/limits.ts`), plus 5 tries per 15 minutes per person in the database (`app.count_two_step_try`, `packages/db/prisma/migrations/20261126120000_two_step_sign_in`). `apps/web/src/lib/limits-enforced.test.ts` checks that every write calls a limit. Cloudflare Turnstile guards public forms (`apps/web/src/lib/turnstile-verify.ts`). Lockout is a slow-down, not a permanent lock. |
| Is client data encrypted? | Partly | In transit: HTTPS (Vercel) and TLS to the database. At rest: Supabase encrypts the disk. Bank account numbers, UPI IDs, PAN and organizations' SMTP logins are also encrypted by the app with AES-256-GCM before they reach the database (`apps/web/src/lib/payout-crypto.ts`, key `PAYOUT_ENCRYPTION_KEY`). Migration backups are encrypted before upload (`.github/workflows/migrate.yml`). **Gap:** names, emails and form answers are protected by RLS and disk encryption only, not by column encryption. That is normal, but it should be written down as a decision. |
| Who installs updates, and how often? | Done (once Renovate is installed) | Renovate opens update pull requests every Monday before 9am IST, and lock-file refreshes monthly (`renovate.json`). It uses Renovate's `config:best-practices` preset: versions pinned, GitHub Actions pinned to digests, and new npm versions wait 3 days (npm's unpublish window). Security fixes skip the wait and the schedule (`osvVulnerabilityAlerts`). `pg` is held below 9. CI fails on any high or critical `pnpm audit` finding (`.github/workflows/ci.yml`, "Dependency audit"). The owner reviews and merges the pull requests. **To do:** install the Renovate GitHub App on the repository. |

## 02 Login rules

| Question | Status | Answer and evidence |
|---|---|---|
| Who signs in, and does each have their own sign-in? | Done | Each person signs in with their own Google account or email link (Supabase Auth). **Guests** don't need an account: they register as guests and open their ticket from a signed link (`apps/web/src/app/t/[token]`, `apps/web/src/lib/pass-token.ts`), and orders from `apps/web/src/app/orders/[token]`. **Organizer teams:** each member is invited by email and joins with their own login (`event_members`, `organization_members`, claimed by `app.claim_invites()`). **Platform admin:** the `platform_admins` table, added by hand, needs two-step (`app.is_platform_admin()` in `packages/db/prisma/migrations/20261214090000_withdrawals`). No accounts are shared. |
| Is two-step required? | Done | Required for anyone who runs an event that has people, and for admins and organizers. The database gives those roles nothing below `aal2` (`apps/web/src/lib/require-user.ts`, `packages/db/checks/two-step.sql`). |
| How long until automatic sign-out, and is it enforced on the server? | Done | Everyone is signed out 30 days after signing in (OWASP ASVS 4.0.3 V3.3), or after 7 days without use. The middleware enforces both on every request, from signed tokens only, and revokes the session at Supabase (`apps/web/src/lib/session-limits.ts`, `lib/supabase/middleware.ts`, tested in `session-limits.test.ts`). Supabase's own time-box needs the Pro plan, so it isn't relied on. Like GitHub's "sudo mode", actions that move money, show or change bank details, change a team or delete something ask for a fresh two-step code once 2 hours have passed since the last one (`sensitiveAction` in `apps/web/src/lib/require-user.ts`). People can sign out everywhere else (`signOutOthers`). |
| What can each role see? | Done | Written in `packages/core/src/team.ts` and enforced by RLS. **Guest:** their own tickets and orders only (`packages/db/checks/guest-tickets.sql`, `ticket-view.sql`). **Volunteer:** the guest list and check-in only. **Organizer:** the event page, tickets and guests, not the team. **Admin:** everything, the team included, except deleting the event. **Owner:** everything. **Finance and billing:** owner, admin and organizer of an event (`app.finance_access`, `packages/db/checks/finance.sql`); for an organization's money, its owner and admins only (`packages/db/checks/org-finance.sql`). **Paying a withdrawal:** platform admin only (`packages/db/checks/withdrawals.sql`). **Organization mail settings:** owner and admins (`packages/db/checks/org-mail-server.sql`). |
| Who can change permissions, and is it written down? | Done | The owner and admins manage the team (`managesTeam` in `packages/core/src/team.ts`, enforced by RLS). Platform admins are added only by hand in the database; no app role can read or change that table. The audit log is append-only for everyone, the table's owner included (`packages/db/prisma/migrations/20261124090000_guests`). The database writes every team change itself, for organizations (`org_member.*`, `20261212090000_organization_team`) and events (`event_member.add/role/remove/leave`, `20261219090000_event_team_audit`, tested by `packages/db/checks/event-team-audit.sql`). Entries outlive the event, as GitHub's audit log does. Only drafts can be deleted, and each delete is itself an entry (`event.delete`). |

## 03 Data rules

| Question | Status | Answer and evidence |
|---|---|---|
| What personal data is kept, and is each item needed? | Partly | Listed on the privacy policy (`apps/web/src/app/(content)/privacy-policy/page.tsx`): name, email, the organizer's form answers (which may include a phone), order and payment references, payout details and PAN for organizers, contact-form messages, and server logs. Abuse counts store hashed email and network addresses and last a day at most. **Gap:** there is no per-field review of whether each item is needed. Organizers can add any form question. |
| Does any card number touch our database? | Done | No. Cashfree hosted checkout only (PCI SAQ-A, CLAUDE.md). Cards, UPI PINs and bank logins go from the browser to Cashfree (`apps/web/src/lib/cashfree.ts`; the CSP in `apps/web/src/lib/csp.ts` allows only Cashfree's hosts). We store order and payment references only (`packages/db/prisma/migrations/20261201090000_paid_checkout`). |
| Is data encrypted from the form to the database, and where is the database? | Done | HTTPS from the browser to Vercel, TLS from Vercel to Supabase Postgres, encrypted disk at rest, and app-level AES-GCM for bank, UPI, PAN and SMTP (`apps/web/src/lib/payout-crypto.ts`). Production is Supabase project `anzevxlnbgeatfolihgl`, in Mumbai (`ap-south-1`, confirmed by the owner on 2026-12-12), and the site runs in Vercel's Mumbai region (`bom1`, `apps/web/vercel.json`), so data stays in India. The dev project `tyiunikrthphcksohpqk` is in Tokyo (`ap-northeast-1`) and holds no real users. |
| When is data deleted after someone leaves, and who checks? | Partly | **Self-serve:** Account → Security → Delete account (`apps/web/src/app/account/(page)/security/delete-actions.ts`, `app.delete_my_account()` in `20261219100000_account_deletion`, tested by `packages/db/checks/account-deletion.sql`). It follows Eventbrite's close-account rules: blocked while you hold a ticket to an event that hasn't ended, host an event people are part of, own an organization, or have a withdrawal waiting or paid in the last 60 days. It deletes the sign-in at Supabase and erases name, email, free registrations, answers, team places, and bank, UPI and PAN details. Paid orders are kept under an anonymous "Deleted user" row, like GitHub's ghost user. **Nightly retention**, following the DPDP Rules 2025 (`apps/web/src/lib/retention.ts`, `/api/retention/run`, `20261219110000_retention`, tested by `packages/db/checks/retention.sql`): accounts unused for 3 years are erased after a warning email at least 48 hours before; guest data is erased 3 years after an event ends; names and contacts on paid orders are erased 8 years after payment. Every step is in the audit log. Removing a finished event still erases its guests at once (`20261204120000_remove_event`). **To do:** create the QStash schedule. Server logs are not kept for the 1 year the DPDP Rules ask for (Vercel keeps them briefly). |
| Which countries are users in, and which law applies? | Done (India now, GDPR later) | Decision: the service is run from India under Indian law. The privacy policy says so, and that it is written for the DPDP Act 2023 (`apps/web/src/app/(content)/privacy-policy/page.tsx`). It names a Grievance Officer and the Data Protection Board of India. The courts are in Nandyal (`apps/web/src/lib/business.ts`). GDPR terms (an EU representative, a DPA for organizers, a transfers section) are added when events are sold in the EU. |

## 04 Threat map

| Way in | Risk | Protection and evidence | Status |
|---|---|---|---|
| Login (Google, email link, two-step) | High | Supabase Auth with PKCE. Rate limits `signin.*` and `two_step.*` (`apps/web/src/lib/limits.ts`). Turnstile. Safe redirects only (`apps/web/src/lib/safe-redirect.ts`, tested). Hardened cookies. Required two-step for teams. | Done |
| Contact form | Medium | Turnstile, plus limits per email, network and site (`contact.send`). | Done |
| Event registration and checkout | High | Turnstile (`apps/web/src/app/event/[slug]/actions.ts`), limits `event.register` and `event.checkout`, DB-enforced place limits (`packages/db/checks/place-limits.sql`, `group-booking.sql`), concurrency tests. | Done |
| Ticket links, transfers, waitlist, self-cancel | Medium | Signed tokens, never raw ids (`pass-token.ts`, `transfer-token.ts`, `order-token.ts`, `invite-token.ts`). Limits `guest.*`, `transfer.accept`, `waitlist.claim`. DB checks `ticket-transfers.sql`, `waitlist-offers.sql`, `guest-cancel.sql`. | Done |
| File uploads (posters and logos) | Medium | Server-side only. The file is decoded and re-encoded, only JPEG, PNG and WebP are accepted (no SVG), at most 4 MB and 40 MP, and metadata is stripped (`apps/web/src/lib/images.ts`). Random file names, and writes happen only after the DB allows the change (`apps/web/src/lib/storage.ts`). Limit `event.media`. CSV guest import is limited (`guest.import`). Attendee file uploads in forms are not built yet. | Done for what exists |
| Admin panel (`/admin/withdrawals`) | High | Not linked from the site. The database allows it only for `platform_admins` with two-step (`app.is_platform_admin()`). Limit `withdrawal.admin`. Audit log. | Done |
| Organizer dashboard | High | `requireUser` plus RLS on every tenant table. The app logs in as `app_login`, which can only become `app_user` (`packages/db/checks/app-login.sql`). Nothing is open to Supabase's web API (`api-access.sql`). | Done |
| Cashfree webhook | High | HMAC signature with a timing-safe compare and a time window (`apps/web/src/lib/cashfree-webhook.ts`, tested). Deduplicated through `payment_events`. One idempotent settle step (`apps/web/src/lib/settle-order.ts`). Limit `cashfree.webhook`. | Done |
| Scheduled calls (QStash, `/api/waitlist`) | Medium | Signature checked, plus limit `waitlist.due`. | Done |
| Custom org SMTP | Medium | Encrypted login, owner and admins only, audit log (`packages/db/checks/org-mail-server.sql`). Limits `mail.server_save` and `mail.server_test`. Not yet tested with a live server. | Partly |

| Question | Status | Answer |
|---|---|---|
| Is every way in listed with a risk rating? | Partly | The table above is the first list. Ratings are a first guess and need review. |
| Who runs the penetration test and when? | Missing | Not chosen and not scheduled. It must happen before launch. |
| How many issues are open? | Missing | No tracker exists yet. It starts at the pen test. |

## 05 Launch checklist

| Item | Status | What's left |
|---|---|---|
| Security rules built and shown working | Partly | Install the Renovate GitHub App. Decide on column encryption for names and emails. |
| Login rules tested with each account type | Partly | The DB checks cover each role in CI, and session limits are unit-tested. A manual test signed in as guest, volunteer, organizer, admin, owner and platform admin is still to do. |
| Data rules built, including deletion | Partly | Deletion and retention are built. Still to do: the QStash schedule, keeping logs for 1 year, and the per-field data review. |
| Threat map pen-tested with zero open issues | Missing | Choose a tester, run the test, track and fix the findings. |

---

## Open before launch

Done on 2026-12-12: event team audit, Renovate and `pnpm audit`, server-side sign-out limits and fresh codes for sensitive actions, self-serve account deletion, nightly retention, and the countries-and-law decision. These need the database migrated (`20261219090000`, `20261219100000`, `20261219110000`, `20261219120000`) and deployed together. The last one closes Supabase's web API roles out again: on dev, Supabase had restored its default grants, and two newer tables were open to them. Row-level security still blocked them.

1. **Penetration test:** deferred until there is revenue (it costs money). Choose who runs it (a CERT-In empanelled auditor; check the list on cert-in.org.in), set a date before launch, and track the findings to zero.
2. **Renovate:** install the Renovate GitHub App on the repository, so `renovate.json` takes effect.
3. **Retention schedule:** create a nightly QStash schedule that POSTs to `/api/retention/run`, e.g. `30 21 * * *` (03:00 IST).
4. **Log retention:** the DPDP Rules ask for processing logs to be kept at least 1 year. Vercel keeps them briefly, and log drains need a paid plan. Deferred until there is revenue, by decision (2026-12-12).
5. **Column encryption:** decide whether names and emails stay protected by RLS and disk encryption only, and write the decision here.
6. **Data review:** review each personal field and decide whether organizers may ask for sensitive data.
7. **Role testing:** do a manual sign-in pass with each account type, including deleting a test account.
8. **Live SMTP test:** test custom org mail against a real server.
9. **Error monitoring:** Sentry is deferred by decision; CLAUDE.md still lists it.
