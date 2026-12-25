# OmniMail — Unified Multi-Account Webmail & CalDAV Client

## Handoff & Architecture Guide

**Status**: Built, verified, tested, and containerized for Coolify on Hetzner.

---

## 1. What This Is

OmniMail is an open-source, ultra-low-overhead, unified multi-account webmail and calendar platform built with Next.js 16, React 19, TypeScript, Prisma, and PostgreSQL.

### Core Capabilities:
1. **Multi-Account Aggregation**: Connects arbitrary external IMAP/SMTP accounts (Fastmail, Gmail, iCloud, custom servers) and CalDAV calendar servers.
2. **Real-Time Push Streaming (Zero Manual Refresh)**:
   - Server-Sent Events (SSE) `/api/events` streaming connection kept alive over HTTP/2.
   - Background IMAP `IDLE` pool using `imapflow` listening for `exists` events.
   - When new messages arrive, the UI updates dynamically in real-time.
3. **Browser Desktop Notifications & Gentle Audio Chime**:
   - Web Notifications API integration with focus-on-click.
   - Synthesized gentle dual-tone bell chime using browser Web Audio API (zero external MP3 dependency).
   - Dynamic unread count in browser tab title `(N) OmniMail`.
4. **Sandboxed HTML Email Rendering**:
   - Strict sanitization using `isomorphic-dompurify`.
   - Sandboxed `<iframe>` (`sandbox="allow-popups allow-popups-to-escape-sandbox allow-scripts"`) preventing script execution, cookie leaks, and CSS bleed.
   - Built-in tracking pixel protection: remote images blocked by default with one-click "Load Images" proxy via `/api/proxy/image`.
5. **CalDAV & Calendar Support**:
   - `tsdav` + `ical.js` RFC 5545 engine.
   - Desktop calendar interface with Month, Week, Day, and Agenda views.
   - Multi-account calendar overlays with color coding.
   - Event creation, deletion, and bi-directional sync.
6. **Outbound SMTP Delivery**:
   - Identity-specific sending via `nodemailer` using the selected account's credentials.
   - Automatic local copy created in the account's "Sent" folder.
7. **Credentials Security**:
   - AES-256-GCM encryption at rest for all stored IMAP, SMTP, and CalDAV credentials.
8. **Mobile Companion Client & Push Notification Dispatcher**:
   - Mobile React Native (Expo) companion app under `Dev/mobile_expo_apps/omnimail`.
   - Full REST support with `Authorization: Bearer <session_token>` header or cookie sessions.
   - Device registration endpoints (`GET/POST/DELETE /api/devices`, `POST /api/devices/test-push`).
   - Push Notification Service (`src/lib/push-notifications.ts`) dispatching via Expo Push Notification API.
   - Automatic background wake-up (`_contentAvailable: true`) on fresh incoming emails (`!isBackfill`) so mobile apps wake up, sync new messages, and alert the user.
   - Automatic invalid/unregistered token pruning.
9. **Context-Aware AI Email Assistant & Professional Rephrasing**:
   - Gmail-style "Help me write" drafting and professional rephrasing powered by Altix AI Proxy (`aiproxy.itsata.com`) with Gemini 3.8 (`gemini-3.8-flash-medium`).
   - Automatically reads the entire conversation thread context (participants, subjects, previous questions/answers, chronological message history).
   - Dedicated endpoint `POST /api/ai/assist` with session authentication guard.
   - Integrated into both the main WYSIWYG `MailComposer` and the inline Quick Reply composer with 1-click Undo support.

---

## 2. Infrastructure & Database Deployment

### Hetzner Production Database (Shared Container)
Following the portfolio shared PostgreSQL policy (`docs/agents/09-backend-and-infra.md`):
- **Server**: Hetzner VPS `2.28.42.222`
- **Container Hostname / ID**: `etdq0o61ptxliaff8gn0kjo9`
- **Database Name**: `omnimail` (provisioned & schema migrated)
- **Role**: `omnimail_app` (least-privilege role)
- **Coolify Internal Connection URL**:
  ```env
  DATABASE_URL="postgresql://omnimail_app:<password from Coolify env>@etdq0o61ptxliaff8gn0kjo9:5432/omnimail?schema=public"
  ```

### Local Development Database
- **Host**: `localhost:5432`
- **Database**: `omnimail_dev`
- **Connection URL**:
  ```env
  DATABASE_URL="postgresql://ata@localhost:5432/omnimail_dev?schema=public"
  ```

---

## 3. Coolify Deployment Checklist

When deploying OmniMail on Coolify (`https://coolify.altixcode.com`):
1. Create a new service under Coolify pointing to this Git repository.
2. Select **Dockerfile** as build pack (uses multi-stage Alpine Dockerfile).
3. Set Environment Variables:
   - `DATABASE_URL`: `postgresql://omnimail_app:<password from Coolify env>@etdq0o61ptxliaff8gn0kjo9:5432/omnimail?schema=public`
   - `APP_SECRET_KEY`: a private random value (`openssl rand -hex 32`). Never the code's built-in fallback: it is public, and anyone who knows it can forge a session for any user
   - `NEXT_PUBLIC_APP_URL`: The production URL (e.g. `https://mail.altixcode.com`)
   - `HOSTNAME`: `::` (already built into Dockerfile for dual IPv4/IPv6 Coolify health checks)
4. Start Command (Dockerfile): `prisma db push --skip-generate && next start`. `db push` runs WITHOUT `--accept-data-loss`, so any schema change that adds a unique index makes the container fail to start: apply the migration SQL by hand first (see §9).

---

## 4. Verification Suite

Run verification locally:
```bash
# Typecheck
pnpm typecheck

# Seed database
pnpm db:seed

# End-to-end verification
pnpm test:verify

# Production build
pnpm build
```

---

## 5. Remote Image Privacy & Trusted Senders

- **Protection**: Remote images are blocked by default to prevent tracking pixels and IP leaks.
- **On-Demand Loading**: Users can click "Load Images" to view remote images for a specific session.
- **Persistent Sender Trust**:
  - In email view, clicking "Always load images from this sender" saves the sender or domain to PostgreSQL (`TrustedSender` model).
  - Subsequent emails from this sender or domain automatically render remote images without prompting.
  - Users can stop auto-loading at any time from the banner ("Stop auto-loading").
- **Settings Management**:
  - Settings modal (`AccountModal`) includes a dedicated **Remote Images** tab.
  - Users can view all trusted senders, search/filter the list, delete trusted senders, or manually add new email addresses or entire domains (e.g., `@github.com`).

---

## 6. Mobile Companion & Push Notifications Architecture

OmniMail includes an official React Native (Expo SDK 52) companion application located at `Dev/mobile_expo_apps/omnimail`.

### Push Dispatch & Wake-Up Pipeline
- **Device Registration**: Client registers its Expo push token via `POST /api/devices`.
- **Background Wake-Up**: When fresh emails arrive (`!isBackfill`), `src/lib/push-notifications.ts` dispatches a push notification with:
  - `_contentAvailable: true` (triggers iOS/Android background wake-up to sync messages).
  - Category `email_actions` providing interactive action buttons (`Reply`, `Archive`, `Mark as Read`).
- **Production Store Setup (Apple APNs & Google FCM v1)**:
  - **Apple (APNs)**: Enable Push Notifications capability on `com.altixcode.omnimail` App ID in Apple Developer Portal. Create an APNs `.p8` key and upload via `eas credentials` (iOS → Push Notifications Key).
  - **Google (FCM v1)**: Create project in Firebase Console with package `com.altixcode.omnimail`. Download `google-services.json` and generate an FCM v1 private key JSON from Firebase Project Settings → Service Accounts. Upload to Expo via `eas credentials` (Android → FCM V1 Service Account Key).

---

## 7. Google Workspace CalDAV & Recurrence Expansion Engine

### Google Workspace & Custom Domain Detection
- Accounts using custom domains (such as `@external.talpasolutions.com` or `@talpa-solutions.com`) hosted on Google Workspace use `imap.gmail.com` as their IMAP host.
- `isGoogleAccount(account)` checks `@gmail.com`, `@googlemail.com`, and whether `imapHost` or `smtpHost` contains `gmail` or `google`.
- For Google accounts, OmniMail automatically discovers and connects to Google's CalDAV endpoint:
  ```
  https://www.google.com/calendar/dav/${encodeURIComponent(username)}/events/
  ```
  using the account's existing Google credentials (or App Password).

### Recurrence (RRULE) RFC 5545 Expansion
- In CalDAV (RFC 5545), recurring events are stored as a master `VEVENT` with an `RRULE` (e.g. `FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR`), while modified occurrences share the base `UID` with a `RECURRENCE-ID`.
- To avoid unique constraint collisions on `[calendarId, uid]`, modified instances are saved as `${baseUid}#${recurrenceId}`.
- `GET /api/calendar` queries both non-recurring events within the requested window and recurring events (`rrule IS NOT NULL`). It uses `ICAL.Event.iterator()` to expand occurrences dynamically across the active view window, while skipping instances superseded by explicit `#recurrenceId` exceptions.
- **Frontend Views**: The Calendar view provides dedicated, responsive views for **Month** (with event counts and badges), **Week**, **Day** (displaying the current date's schedule with direct meeting launch), and **Agenda** (filtering upcoming events from the selected date onwards).

---

## 8. RFC 5545 Dual Timezone Architecture & Conversion Engine

### Problem & Root Cause Diagnosed
- **Issue**: Events scheduled in Europe/Berlin (e.g. Daily Scrum at 09:30 AM CEST, UTC+2) were being displayed at 12:30 PM in Cyprus (Asia/Nicosia, EEST, UTC+3) instead of 10:30 AM.
- **Root Cause**: `ical.js` has no built-in IANA timezone table in `ICAL.TimezoneService` (only `floating` and `UTC`). When `DTSTART;TZID=Europe/Berlin:20260917T093000` was parsed, `ical.js` marked the zone as `floating` and evaluated `toJSDate()` against the host server's local environment. Because the Docker container runs in UTC, 09:30 wall time was parsed directly as `09:30:00.000Z` UTC (a 2-hour offset error in summer). In Cyprus (`UTC+3`), the browser added 3 hours to `09:30 UTC`, resulting in `12:30`.
- **Accurate Time**: 09:30 CEST in Berlin is **07:30:00.000Z UTC**, which translates to **10:30 AM** in Cyprus.

### Solution & Technical Implementation
1. **Schema & Database Layer**:
   - Added `timezone String?` to `model CalendarEvent` in `prisma/schema.prisma`.
   - Production PostgreSQL table updated (`ALTER TABLE "CalendarEvent" ADD COLUMN IF NOT EXISTS "timezone" text;`).
2. **Deterministic Timezone Conversion Engine (`src/lib/timezone.ts`)**:
   - `wallTimeToUTC(year, month, day, hour, minute, second, timeZone)`: Uses Node's native `Intl.DateTimeFormat` with a two-pass `formatToParts` adjustment to calculate the exact UTC timestamp across standard and daylight-saving boundaries for all 418 IANA timezones and Outlook aliases.
   - `icalTimeToUTC(time, fallbackTzid)`: Extracts the normalized IANA timezone from the iCalendar property parameter or `time.timezone`, accurately computing the true UTC `Date`.
   - `formatTimeDual(start, end, originalTz, userTz, isAllDay)`: Compares the user/device timezone against the original event timezone. If they differ, returns both the user's local time (e.g. `10:30 - 11:00 EEST`) and an original scheduled badge (e.g. `09:30 - 10:00 (Berlin, CEST)`).
3. **CalDAV Sync & Recurrence Expansion**:
   - `src/server/caldav-worker.ts`: Stores the original `timezone` string and true UTC `startDate` / `endDate` on all upserts.
   - `src/app/api/calendar/route.ts`: Evaluates `icalTimeToUTC(next, tzid)` on every iteration of `ICAL.Event.iterator()` so all expanded occurrences carry true UTC timestamps and original `timezone`.
4. **Web & Mobile Presentation**:
   - **Web (`src/components/calendar/CalendarView.tsx`)**: Month, Week, Day, and Agenda views display local device time alongside an indigo badge displaying the original scheduled time and city. Event Detail modal displays both timezones with full location details.
   - **Mobile (`Dev/mobile_expo_apps/omnimail`)**: Event cards and detail sheets format events in device local time with a complementary timezone badge showing original scheduled hours and city name.





---

## 9. Altix integrations (added 2026-11-16)

All optional. An unset variable turns that integration off; there is no fallback id, DSN or secret in code.

| Integration | Variables | When read |
| --- | --- | --- |
| AltixAuth (Authentik OIDC) | `AUTHENTIK_ISSUER` (`https://auth.altixcode.com/application/o/<slug>/`), `AUTHENTIK_CLIENT_ID`, `AUTHENTIK_CLIENT_SECRET`, optional `APP_URL` | runtime |
| AltixAnalytics | `ANALYTICS_WEBSITE_ID` | runtime, per request (root layout) |
| AltixErrorTrack server | `ERRORTRACK_DSN` | runtime (`src/instrumentation.ts`) |
| AltixErrorTrack browser | `ERRORTRACK_DSN_BROWSER` (runtime, preferred) or `NEXT_PUBLIC_ERRORTRACK_DSN` (build time) | see left |

### API authentication (security fix)
Before 2026-11-16, `getOrCreateDefaultUser()` fell back to **the first user in the database** whenever a request had no session. Any anonymous caller could read that user's accounts, messages, calendar and contacts. On 2026-11-16 the live site answered an unauthenticated `GET /api/accounts` with 200 and 31 KB. (Only the status and size were checked, not the body.) Fixed in two layers:
- `src/proxy.ts` (Next 16's renamed middleware, which runs on Node) verifies the signed session (cookie or bearer) for every `/api/*` path. The exceptions are `/api/auth/*`, `/api/health`, `/api/proxy/image` and CORS preflights. A request that fails gets a 401.
- `getOrCreateDefaultUser()` now throws `UnauthenticatedError` and never picks a user.
- Session-token signing moved verbatim to `src/lib/session-token.ts`, so the proxy can import it without Prisma. `auth.ts` re-exports it, and password login behaves exactly as before.

Fixed 2026-12-08 (see §10): `/api/events` filters every event to the subscriber's own accounts. Still open: `/api/proxy/image` is an unauthenticated open image proxy (it blocks private IPs). The web UI fires its data fetches before `/api/auth/me` resolves, which now just shows 401s in the console.

### AltixAuth
- Login: `GET /api/auth/oidc/login?returnTo=/path` → Authentik. Callback (register as redirect URI): **`https://webmail.altixcode.com/api/auth/oidc/callback`**.
- Auth code + PKCE (S256), state + nonce in a 10-minute httpOnly cookie scoped to `/api/auth/oidc`, ID token verified against JWKS (issuer, audience, nonce).
- Mapping: `User.oidcSub` (unique, nullable; migration `20261116000000_add_user_oidc_sub`). Order: by `sub`, then lazy-link to an existing user by email **only if `email_verified` is true** and that user has no other `sub`, else JIT-create a new user.
- **JIT is safe here:** OmniMail is multi-user (open `/api/auth/register`). Every user only ever sees their own `MailAccount`s, so a JIT user starts with an empty, isolated account and gains nothing self-registration does not already give. An unverified email is refused outright, never linked and never used to create a user.
- `/api/auth/setup` no longer adopts an OIDC-created user as the first admin.
- Known residual risk of lazy-linking: OmniMail never verified emails at registration. Someone could pre-register `victim@x` with a password, and the real owner's later SSO sign-in would land in that account. The owner should decide whether to keep lazy-linking.
- Sign-in creates the same `omnimail_session` cookie as the password login. Logout is local only.
- **Deploy order:** run `prisma/migrations/20261116000000_add_user_oidc_sub/migration.sql` against prod before deploying. Otherwise `prisma db push` (without `--accept-data-loss`) refuses the new unique index and the container does not start.
- Authentik provider needs `grant_types=["authorization_code","refresh_token"]` and an email mapping that reports `email_verified`. Without the mapping, every SSO sign-in is refused with "email not verified".

### AltixAnalytics
`posthog-js` loads only when `ANALYTICS_WEBSITE_ID` is set, with host `https://analytics.altixcode.com`. It sends page views only: `before_send` drops every other event. URLs become route templates: known route words stay, every other segment becomes `:id`, and the query and fragment are dropped. Titles and element text are dropped, and email-shaped strings are replaced. Autocapture, session recording, surveys, exceptions, heatmaps and person profiles are off. There is no CSP, so no CSP change was needed.

### AltixErrorTrack
`src/lib/errortrack.ts` holds the shared options and the scrubber. It removes request bodies, cookies and query strings, keeps only safe headers, reduces `user` to its id, drops stack-frame locals, redacts sensitive keys (body/subject/address/password/token…), and redacts email addresses everywhere. The server inits `@sentry/node` in `register()` and exports `onRequestError`. The browser no longer uses session replay (it recorded unmasked mail text) or tracing. The hard-coded fallback DSN was removed.

### NotifyBell: deliberately not added
OmniMail already notifies on new mail three ways: SSE in-app, Web Notifications and Expo push. A bell would duplicate those and would copy mail metadata (subjects, senders) to another service. The one silent event is a failed scheduled send, which already shows in the Scheduled view. Revisit only if failure alerts are wanted while the user is offline.

### Tests
`pnpm test` runs 92 tests, all passing on 2026-11-16. They include `tests/api-auth-guard.test.ts`, `tests/oidc.test.ts` (fake IdP with real RS256 JWKS, plus account resolution against `omnimail_dev`), `tests/analytics.test.ts` and `tests/errortrack.test.ts`. A full SSO round trip ran against `next start` with a local fake IdP: a JIT user was created with zero accounts, and `/api/accounts` returned 200 with an empty list. Password register and login were re-verified. This was not verified against the real Authentik: **UNKNOWN** until the provider is registered.

## 10. Session key incident and key split (2026-11-16/17)

What happened, in order:
1. Every `/api/*` route answered anonymous callers with the first user's data (`getOrCreateDefaultUser()` fell back to `findFirst()`); live `GET /api/accounts` returned 200, 31 KB. Fixed in `cd23f04` (proxy denies `/api/*` without a valid session) and deployed 2026-11-16: same request now 401, `/api/health` 200, bad-password login 401.
2. Production `APP_SECRET_KEY` equalled the public fallback in source (`01234567890123456789012345678901`), so sessions could be forged. Rotated 2026-11-16 by the audit session on Ata's instruction: new 62-character random value on Coolify `hsqu4vlk1yyskifuoc0zndr4` (prod and preview), container restarted; a cookie forged with the old key now gets 401 (verified by that session). Every user was signed out once.
3. Side effect of 2: `src/lib/crypto.ts` derived the at-rest key for `MailAccount.imapPassEnc/smtpPassEnc/caldavPassEnc` from the same variable, so after the rotation no stored credential decrypts and `decryptSecret()` returns "" (sync/send fail).

Code fix (this commit):
- `APP_ENCRYPTION_KEY` is the at-rest key (falls back to `APP_SECRET_KEY`, the pre-split behaviour). `APP_ENCRYPTION_KEYS_PREVIOUS` (comma list) is tried on decrypt. No hard-coded key remains: with neither set, sealing throws.
- `src/lib/session-token.ts` fails closed: no fallback; unset, shorter than 32 characters or a known public value throws. `instrumentation.ts` calls `assertSessionSecret()` at start-up, so the server refuses to boot without a private key.
- `docker-compose.yml` no longer carries a key or the database password (both were committed; the DB password is still in git history — **rotate it**, owner action).
- Tests: `tests/secrets-config.test.ts` (8). The test script sets a test-only `APP_SECRET_KEY`.

Required Coolify env after this deploy (runtime): `APP_ENCRYPTION_KEY` = new random value; `APP_ENCRYPTION_KEYS_PREVIOUS` = `01234567890123456789012345678901` (the old, public, value — it is what sealed every stored credential). Stored values stay under the old key until re-saved; a re-encryption pass is a follow-up. Status of these env vars and of mail sync after deploy: see the verification line below.

## Altix integration rollout — verification (2026-11-17)

Run, not assumed. Deployed one build at a time on the shared box (disk and in-progress deployments checked before each).
- Deployed `bbe50a4` + `59f8185` (hsqu4vlk1yyskifuoc0zndr4) after applying `20261116000000_add_user_oidc_sub` by hand (column + unique index verified). Restarted after registrations.
- Live: anonymous `/api/accounts` 401; health 200; server booted with the fail-closed key check.
- Stored credentials: every value (11 accounts: 11 IMAP, 11 SMTP, 9 CalDAV, 2 empty) opens with `APP_ENCRYPTION_KEYS_PREVIOUS` inside the running container (counts only, nothing printed). Until now every stored mail credential was protected only by a key that was public in this repository. New writes use `APP_ENCRYPTION_KEY` (unit-tested; no live write observed). Re-sealed and previous key dropped on 2026-11-17 (see below).
- AltixAuth provider 29; `/api/auth/oidc/login` redirects to Authentik with S256 and the registered callback; login UNKNOWN. Analytics website 8cfb37c0 served. ErrorTrack 529; CrashPatch forwarding on (529 → 52), triage off.
- Owner actions: rotate the DB password (in git history); ~~fix `/api/events` broadcasting every user's new-mail events~~ (fixed 2026-12-08, §10); decide on email linking for unverified registrations.

### At-rest re-seal (2026-11-17)

Done and verified live; nothing below is assumed.
- `scripts/reseal-credentials.cjs` (tests: `tests/reseal-credentials.test.ts`) opens each `MailAccount` imapPassEnc/smtpPassEnc/caldavPassEnc with the current or any previous key and re-encrypts only the values a previous key opened. Changed fields are written in one transaction. If any value opens with no key, nothing is written. It prints counts only and is idempotent. The production image has no tsx and no `scripts/`, so it is piped in: `docker exec -i -w /app <container> node - [--apply] < scripts/reseal-credentials.cjs` (no `--apply` = dry run).
- Production run: the dry run and the apply each found 11 accounts, 0 undecryptable. 11 rows were updated (11 IMAP, 11 SMTP, 9 CalDAV; 2 CalDAV empty). A second apply changed 0 rows. A run with `APP_ENCRYPTION_KEYS_PREVIOUS` unset for that process opened all 31 values with the current key alone.
- Both `APP_ENCRYPTION_KEYS_PREVIOUS` entries (runtime and preview) were deleted from Coolify (hsqu4vlk1yyskifuoc0zndr4) and the app was restarted. The new container has `APP_ENCRYPTION_KEY` only. Health returns 200.
- Live IMAP sync after the restart: all 10 sync-active accounts set `lastSyncAt` after the restart, with no `syncStatus=error` and no `lastError`. The container log has 0 decrypt or IMAP auth failures. The 11th account has sync turned off.
- The old public key opens nothing that is stored now. It is still in git history; that no longer matters for stored data.


## 10. Sent folder, toasts, activity log, disabled accounts (2026-12-08)

### Root causes found
1. **Sent copy vanished.** `sendEmail` stored the Sent row under a made-up UID (`lastUid + 1`) and never put the message on the server. The next IMAP sync of Sent saw a UID the server did not list and deleted the row as "expunged elsewhere". On Gmail the server's own copy was then skipped as a Message-ID duplicate of that row, so the message disappeared from both. Confirmed against the QA Purelymail mailbox: its server Sent folder had zero OmniMail sends before the fix.
2. **"Mail from disabled accounts".** `eventBus.broadcast` delivered every user's SSE events to every connected client, so a mailbox enabled under any other OmniMail user (or under the same address in another account) still produced new-mail notifications. Also: unified views/counts included disabled accounts, a sync in flight finished after the account was disabled, and the worker-pool/event-bus singletons were only pinned to `globalThis` outside production, so `stopAccount` could miss the IDLE worker started by another bundle copy. Untracked reconnect timers could also restart a stopped account.
3. **Silent failures.** Web handlers ignored `res.ok`, used `alert()`, and nothing recorded what happened.
4. **Self-addressed mail hidden.** Message-ID dedupe across folders hid the Inbox copy of a message you sent to yourself behind the Sent copy (non-Gmail servers keep both). Dedupe is now per side (sent vs received) via `dedupeSide()`; Gmail's X-GM-MSGID dedupe is unchanged.

### What changed
- `src/server/sent-copy.ts`: non-Gmail/M365 sends APPEND the exact MIME (Bcc kept) to the server Sent folder with retries (TRYCREATE → create folder once); the row takes the server UID (UIDPLUS) or a **negative** placeholder UID. Sync never expunges placeholders, adopts the server UID by Message-ID when the copy appears, and an empty server listing deletes nothing. Gmail/Office 365 file their own copy (not appended).
- Idempotent send: `clientSendId` (or `Idempotency-Key`) is the correlation id; `send-guard.ts` blocks a concurrent duplicate (409, retryable) and returns `duplicate: true` for a key that already reached SMTP success. Responses: 503 + `retryable: true` for temporary failures, 422 for permanent (auth/rejected/config).
- `ActivityLog` table + `src/lib/activity-log.ts` (30-day retention, secrets and bodies redacted, also printed as JSON lines to stdout). Categories: send (each step: smtp started/success/failure, sent-copy-append, sent-copy-store), sync, action, account, scheduled, client. API `GET /api/logs` (filters category/status/accountId/correlationId, cursor) and `POST /api/logs` (client-side failures). UI: Settings → Activity tab, "All steps" shows one send's whole trail.
- Toasts: `src/lib/toast.ts` + `Toaster` (top-layer popover). Every action goes through `runAction`: automatic retry with backoff (1.5s/4s/9s) for retryable failures, success toast, or error toast with **Retry** (failures are reported to `/api/logs`). Retry reuses the same send id; when it succeeds later the composer closes (`onRetrySuccess`).
- Scheduled sends retry temporary failures at +1/+5/+15 min before marking failed; the UI shows sent/retrying/failed toasts.
- `src/server/event-scope.ts`: SSE gate per subscriber; events must resolve to one of the user's accounts (unknown → dropped), new-mail only from enabled accounts; scope reloads on `accounts-changed`.
- `src/lib/account-scope.ts`: unified views and counts only include enabled accounts; an explicitly opened folder or account still shows.

### Verified (localhost against the real QA Purelymail mailbox, 2026-12-08)
- Send from the composer: toast "Message sent · Saved to Sent on your mail server"; IMAP shows the server Sent copy with the same Message-ID as the DB row (server UID); after a full re-sync the message is still in Sent.
- Disable account: toast, unified count drops; second user's sends produced zero SSE events for user A (recorded with an EventSource probe).
- Failure path: SMTP pointed at a closed port → automatic retries, then error toast with Retry, composer kept with text; SMTP restored → Retry delivered it under the same correlation id, composer closed, success toast. Activity log shows every step.
- `pnpm test`: 168 pass, 6 fail (the AI proxy/translator tests need a live key; they failed before this change). `tsc` clean, `pnpm build` clean.
- UNKNOWN: Gmail/Office 365 adoption of the provider-filed Sent copy against a real Gmail account (unit-tested only); scheduled auto-retry timing against a live outage.

## Update (2026-12-09): demo account visible without dialling a fake server

Hiding sync-disabled accounts left the store-review demo account
(`demo-mobile-shots@altixcode.com`, mail account `demo-shots-account` on
`imap.example.com`) with an empty inbox. `src/lib/offline-demo-host.ts` now
marks RFC 2606 hosts (example.com/.net/.org, `.example`, `.invalid`) as
offline: `syncAccount` succeeds without connecting, `startIdle` does nothing,
queued actions complete locally. The seed sets `syncActive: true`, also on
re-run. `ed38373`, deployed (Coolify deployment `7hwjzoigvgmz6obytd5c8rp5`),
seed re-run in the container: row is `syncActive = true` with 6 messages, and
the container logged no `example.com` lines afterwards. `.test` is not
offline (local test servers use it). Sending from the demo account still
tries `smtp.example.com` and fails visibly.

## Update (2026-12-10): preferences, snooze, unsubscribe, rich notifications

- User preferences are stored on the server (`/api/settings/preferences`) and shared by web and mobile.
- New-mail pushes carry sender, subject, a cleaned preview, account, unread badge and category.
  Content: `src/lib/mail-notification.ts`. Delivery and mute rules: `src/lib/mail-push.ts`.
- Junk, Trash, Sent, Drafts and Archive folders never notify.
- Browser notifications use `public/sw.js` for their buttons. They need an open tab.
- Six AI assist and translator tests fail locally: the default host `aiproxy.itsata.com`
  has no DNS record (`ENOTFOUND`). Production sets `AI_PROXY_URL` to the internal proxy.

Open, seen locally and not investigated: `MaxListenersExceededWarning` around `/api/events`,
two 500s on `GET /api/messages?view=inbox`, `User.aiProxyToken` stored unencrypted.

## Update (2026-12-22): conversation threading

`threadId` was the direct parent (In-Reply-To), so a reply to a reply left the conversation. New mail is now filed under the References root, and the message API walks Message-ID / threadId / References links, which also joins rows stored the old way (no backfill). The inbox list is still one row per mail. Tests: `tests/thread.test.ts`.

## QA round 2026-12-24 (merged to main 2026-12-25; a push to main deploys)

**Deploy note:** schema changes are additive (`db push` applies them at start). Drafts written by older versions are uploaded to the mail server on the first sync.

Fixed: image proxy; drafts erased by a full sync (they had made-up UIDs and never reached the server; now uploaded to the server's Drafts folder, `src/server/draft-upload.ts`); actions lost on just-moved mail; folders matched by name fragments; calendar edits not reaching the server; repeating events undeletable; all-day events on the wrong day; invitation times wrong for other time zones; 500s leaking internals; requests before sign-in.

Also fixed on 2026-12-25, seen in the production log: mail containing a NUL character, or with an emoji cut in half at the 250-character preview edge, was refused by the database and never appeared; 3 real mails (6 server entries, Gmail lists a mail once per label) had been retried on every sync and arrived after the fix went live (`src/lib/db-text.ts`). The same cut broke drafts and sent copies.

Added: Undo (toast and `z`), rules, blocked senders, vacation reply, folder create/rename/delete, print, show original / .eml, event editing and one-date delete, phone and tablet layout.

Verified: `tsc`; `next build`; 320 unit tests pass, 6 fail (all need `aiproxy.itsata.com`, unreachable here; they failed before too); Playwright at 375, 768 and 1440 px, phone also dark; real IMAP and CalDAV round trips on the QA mailbox.

UNKNOWN: delivery of mail the QA mailbox sends to itself (SMTP accepts it, it never reaches the inbox; incoming mail was tested by IMAP append). AI features. A vacation reply sent to a real outside sender.

Open: SMTP does not verify TLS certificates (`rejectUnauthorized: false`); the QA mailbox password is in git history, rotate it; new repeating events are stored in UTC and shift an hour at DST changes; guests are not told about edits or deletions; failed pushes of accepted invitations and .ics imports are not shown. Not built: labels, push with no tab open, opening the next message after archive.

Also fixed while testing the app: a repeating event vanished 400 dates after its start, because hidden past dates counted towards the limit (`src/app/api/calendar/route.ts`, test in `tests/calendar-events.test.ts`). "Add Google Meet" filled in `meet.google.com/new`, which opens a different meeting for every guest; it now opens Google in a new tab and you paste the real link.

Mobile: the app now uses all of the new endpoints (`/api/rules`, `/api/blocked-senders`, `/api/accounts/[id]/vacation`, `/api/folders`, `/api/messages/[id]/source`, calendar PATCH and `DELETE ?scope=occurrence`). **Deploy this server before shipping that app build**; against the old server those screens show errors. See the app's own HANDOFF.
