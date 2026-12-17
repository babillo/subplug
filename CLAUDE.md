# Sauritop — VTU Platform

Brand: **Sauritop** (sauritop.com), "Sauritop is a brand of M-Salman Ventures". Renamed from the earlier working name on 2026-11-16 (another company used it). Keep the brand in one config file, never hard-coded: `packages/shared/src/brand.json` (name, tagline, legal line, domain, support email). App store IDs: `com.sauritop.app` (iOS and Android). The GitHub repo and folder names still use the old name for now.

A wallet-based VTU (virtual top-up) platform for Nigeria. Users fund a wallet by bank transfer or card, then buy data, airtime, cable TV and electricity instantly. Web app + admin panel + Android/iOS app, sharing one backend.

## About the owner
- I'm a designer/front-end developer (Figma, HTML/CSS/JS, Next.js). I'm not a backend engineer.
- Explain backend and money-handling decisions in plain words before you make them.
- Prefer boring, well-documented tools over clever ones.

## Stack
- **Monorepo:** Turborepo + pnpm
  - `apps/web` — Next.js (App Router, TypeScript, Tailwind) — marketing site, customer dashboard, `/admin`
  - `apps/mobile` — Expo (React Native, TypeScript, Expo Router)
  - `packages/core` — business logic: wallet ledger, pricing, order flow, provider adapters
  - `packages/db` — Drizzle ORM schema + migrations (PostgreSQL)
  - `packages/shared` — shared types and Zod validation schemas used by web and mobile
- **Database:** PostgreSQL on Neon (dev branch for development). Connected via `DATABASE_URL`; no Docker.
- **Hosting:** Cloudflare Workers (OpenNext adapter) for web/API; Workers Paid plan before going live.
- **Tests:** Vitest. Money code must have tests.

## Non-negotiable rules (money safety)
1. **Ledger only.** A wallet balance is the sum of `ledger_entries`. Never `UPDATE` a balance directly. `wallets.balance` is a cache updated in the same DB transaction as the ledger insert.
2. **Kobo integers.** Store and calculate all money as integer kobo (₦1 = 100). No floats, anywhere.
3. **Debit before send.** Lock the wallet row (`SELECT ... FOR UPDATE`), check balance, debit, then call the provider. If the provider fails, refund with a new credit ledger entry.
4. **Idempotency.** Every order has a unique `request_id`; every funding event has a unique gateway reference (DB unique constraint). Retries and duplicate webhooks must never pay or credit twice.
5. **Pending is normal.** Orders can stay `pending`. A background job re-queries the provider until `success` or `failed` → refund.
6. **Secrets stay on the server.** Provider and gateway keys live in env vars on the backend only. The web client and mobile app never call VTpass, Monnify or Paystack directly.
7. **Verify webhooks.** Check the signature, then re-query the gateway before crediting.
8. **Transaction PIN** required for every purchase; hash it (argon2/bcrypt); lock after 5 wrong tries.
9. **Audit everything admins do** (manual credit/debit, price changes, refunds) with before/after values.
10. **Tests first for money code.** Write tests for any code that moves money, including double-spend and duplicate-webhook cases, before the implementation.

## Providers
- **VTU:** VTpass first (sandbox now). Build a `ProviderAdapter` interface so more providers (e.g. VTU.ng) plug in later; each product row in the DB points to a provider, switchable from admin.
- **VTpass specifics:**
  - Sandbox base URL `https://sandbox.vtpass.com/api`
  - GET requests: headers `api-key` + `public-key`; POST: `api-key` + `secret-key`
  - `request_id`: first 12 characters = current Lagos time `YYYYMMDDHHmm` (Africa/Lagos, UTC+1), then a random suffix
  - Endpoints: `/balance`, `/service-variations?serviceID=...`, `/pay`, `/requery`
  - Sandbox test phone: `08011111111`
  - Learned from the real sandbox (differs from or isn't in the docs):
    - Profile → API Keys → **API authentication type** must be "All" or "API Keys". On "Basic", VTpass ignores the keys: HTTP 401 plain-text `"Invalid Credentials."`.
    - Products are off by default. Enable each one in Profile → **Product Settings** (sandbox and live separately), else code `028`.
    - Only the test phone `08011111111` succeeds on the sandbox; any other number gets `016 TRANSACTION FAILED` (→ refund). Seen 2026-11-15 with 08111111111 and 08145464778. Always test purchases with `08011111111`.
    - On **/requery**, only a transaction-level answer (`016`, `040`, `091`, `015` never received, or a failed/reversed status) may fail an order. A refused re-check (HTTP 401/403, `087` bad keys, `027` IP, account codes…) keeps it **pending**: refunding a possibly-delivered order would pay twice. Found 2026-11-16 when fake keys made the re-check job refund orders.
    - Code `019` "likely duplicate": any new purchase to the **same recipient within 15 seconds**, whatever the service (docs say 30s, same service). Not charged → failed → refund. The purchase flow should tell customers to wait ~15s, not just show "failed".
    - The status mapping and the codes still unconfirmed are documented in `packages/core/src/providers/vtpass/status-map.ts`.
- **Wallet funding:** **Monnify sandbox now** (reserved accounts, behind the `FundingGateway` adapter in `packages/core/src/funding/`); **Paystack later** as a second adapter. Flutterwave ruled out (fees). Going live with any gateway needs a CAC-registered business + KYC.
  - Monnify's docs site blocks automated readers. Endpoints and signing were confirmed from Monnify's official Node library (`monnify-nodejs-lib` on npm): login `POST /api/v1/auth/login` (Basic apiKey:secretKey), reserve `POST /api/v2/bank-transfer/reserved-accounts` (needs customer BVN or NIN; we never store it), verify `GET /api/v2/transactions/{ref}`, webhook header `monnify-signature` = HMAC-SHA512 of the body with the secret key. Amounts are naira (number or text) → `decimalToKobo()`.
  - Crediting always re-asks Monnify for the paid amount and account; the webhook's own amount is never used. Monnify's sandbox may not sign webhooks: unsigned ones are accepted in sandbox only.
  - **Funding fee:** flat ₦50 per deposit, waived on deposits of ₦50 or less (placeholder; one place to change: `packages/core/src/funding/fees.ts`). Stored as `funding_events.fee_kobo`; the wallet is credited amount − fee.
  - Business: Monnify account exists under the owner's CAC "M-SALMAN VENTURES"; address verification pending, so sandbox/test mode only for now.
  - Verified on the laptop with the real Monnify sandbox: reserving accounts (Sterling + Wema numbers; account name shown as "See", Monnify shortens names) and crediting a payment end to end via `funding:reconcile` (₦5,000 simulator payment → ₦4,950 credited after the ₦50 fee). Sandbox accounts only receive payments from Monnify's payment simulator (websim.sdk.monnify.com), never real bank transfers. Verified on staging (19 Nov 2026): six ₦1,000 simulator payments credited once each (₦950) by the 15-minute reconcile job. Not yet verified: a real Monnify webhook for a new payment (the simulator blocked the owner's browser; retry from another network).
  - **Monnify from Cloudflare Workers** (15–19 Nov 2026): sign-in (`/api/v1/auth/login`) from the staging Worker got `HTTP 401 {"error":"invalid_token"}` (no `responseCode`) while the same keys worked from the laptop. Monnify's own API sits behind Cloudflare, so a Worker reaches it as Cloudflare's shared Worker address `2a06:98c0:3600::103`, not its own IP. Monnify support (ticket #13031203) said the address wasn't blocked at their firewall, then it started working on their side on 19 Nov; they didn't say what changed. If it happens again: Admin → System → **Check Monnify connection** shows the result, a key fingerprint (compare with `pnpm monnify:fingerprint` on the laptop; same code = same keys) and, on failure, copyable details for Monnify support (endpoint, time, reply body and headers).

## Env vars (never commit real values)
```
DATABASE_URL=
TEST_DATABASE_URL=   # separate DB for tests (they wipe it); never the same as DATABASE_URL
VTPASS_BASE_URL=https://sandbox.vtpass.com/api
VTPASS_API_KEY=
VTPASS_PUBLIC_KEY=
VTPASS_SECRET_KEY=
MONNIFY_BASE_URL=https://sandbox.monnify.com
MONNIFY_API_KEY=
MONNIFY_SECRET_KEY=
MONNIFY_CONTRACT_CODE=
AUTH_SECRET=         # ≥32 random chars (openssl rand -hex 32); keys one-time code hashes
OTP_SENDER=console   # "console" prints sign-in codes in the server terminal (dev only); SMS/email provider later
```
Mobile (`apps/mobile/.env.local`, not secret, built into the app): `EXPO_PUBLIC_API_URL` = the backend, e.g. the laptop's Wi-Fi address `http://192.168.x.x:3000` in development.
`.env*` files are git-ignored. Keep a `.env.example` with empty values.

## Auth (step 5)
- Sign-in with one-time codes to a Nigerian phone or an email (no passwords): 6 digits, 10-minute expiry, 5 tries, 1 per minute and 5 per hour per destination; stored as an HMAC keyed with `AUTH_SECRET`. New customers also give full name (+ email when signing up by phone: Monnify needs it).
- Codes go through an `OtpSender` (`packages/core/src/auth/`). Only `ConsoleOtpSender` exists (dev; refuses production). An SMS/email provider (e.g. Termii, Resend) is still to be chosen.
- Sessions: own implementation (no auth library). Random 256-bit token; only its SHA-256 is stored; 30 days. Web: HttpOnly `session` cookie (SameSite=Lax, Secure in prod) + Origin check on state-changing cookie requests. Mobile: `Authorization: Bearer`, token returned in the sign-in body only with header `x-client: mobile`.
- Transaction PIN: 4 digits (no 0000/1234-style), bcrypt via `bcryptjs` (works on Cloudflare Workers). 5 wrong tries (counted in the DB under a row lock) locks purchases until reset with a `pin_reset` code. `buy()` checks the PIN before any money moves.
- Seed user dev PIN: `1357` (test data only).
- Admins: `users.role` = `admin`, granted only with `pnpm admin:grant <email|phone>` (laptop, audited; no web route). Admin API under `/api/admin/*`; every change audited in the same transaction. Admins also need two-step sign-in (step 8b, below).
- SMS provider: BulkSMSNigeria was cheapest on paper (₦6.49) but has poor reviews (delivery complaints) → rejected. Shortlist Termii (OTP/DND route, price on request) and VTpass Messaging; test delivery to DND numbers on MTN/Airtel/Glo before committing.

## Hardening (step 8)
- **Rate limits** (8a): counted in Postgres (`rate_limits` table, one atomic upsert per request; no extra service). All limits in one place: `packages/core/src/rate-limit/rate-limit.ts` (`RATE_LIMITS`, placeholders): sign-in codes 10/hour per IP, sign-in attempts 20/10 min per IP, purchases 10/min per customer, funding-account creation 5/day per customer, admin changes 60/min per admin (GETs not limited). Over the limit → HTTP 429 `rate_limited` + `Retry-After` + "Too many attempts. Please try again in N minutes." IP = Cloudflare's `cf-connecting-ip` in production (can't be faked); on the laptop all requests share one bucket unless `x-forwarded-for` is sent. Old rows: `cleanupRateLimits()` (wired into the jobs command in 8c).
- **Admin two-step sign-in** (8b): authenticator-app codes (TOTP, RFC 6238; own ~40-line implementation in `packages/core/src/auth/totp.ts`, tested with the RFC's values). First visit to `/admin` → setup (QR code via `qrcode`, or type the key) → confirm a code → 10 one-time backup codes shown once. Each session is approved for 12 hours (`sessions.mfa_verified_at`); `requireAdmin` (API) and every admin page check it. A code can't be reused (`users.totp_last_step`, checked under a row lock). Secret stored AES-256-GCM-encrypted (key derived from `AUTH_SECRET`); backup codes as HMACs. 5 code tries per 10 min. Lost phone: `pnpm admin:reset-2fa <email|phone> ["reason"]` (laptop only, audited). Changing `AUTH_SECRET` breaks existing setups (they'd need a reset).
- **Monitoring** (8c): admin **System** page (`/admin/system`): VTpass balance vs money in wallets (warns if VTpass can't cover it), ledger check, stuck orders, background-job health, recent server errors. Background jobs in one place (`packages/core/src/monitoring/jobs.ts`): re-check pending orders (every 5 min), check Monnify for missed payments (15 min), clean-up (daily: expired sessions, old codes/rate limits/errors/job runs). Run with `pnpm jobs:run [job…]`; each run saved in `job_runs`; one failing job doesn't stop the others; a job is "stale" after 3 missed intervals. Server errors (500s, Monnify gateway/webhook failures) are saved in `error_log` via `logServerError()`. `GET /api/health` → 200 `{ok:true}` or 503 if the database is down (for an uptime checker). Once hosted: Cloudflare Cron runs the jobs; email/SMS alerts and an error-tracking service (e.g. Sentry) to be chosen at deployment.
- **Security headers** (8a, `apps/web/next.config.ts`): CSP (self only; `'unsafe-inline'` scripts still allowed because Next and the theme script are inline; a nonce would remove it but forces per-request rendering), `frame-ancestors 'none'` + `X-Frame-Options: DENY`, `nosniff`, strict referrer, no camera/mic/location, HSTS in production, no `X-Powered-By`.

## Deployment (staging)
- Cloudflare Worker `sauritop-staging` (`apps/web/wrangler.jsonc`, entry `apps/web/worker.ts` = OpenNext's Next.js handler + a `scheduled` handler running `runJobs` every 5 min via `jobsDueAt`). Built and deployed by **Cloudflare Workers Builds** from `main` (OpenNext doesn't support building on Windows, the owner's laptop). Steps in README → Deployment.
- Database: Neon branch `staging` (`br-soft-haze-bdn0mad0`, endpoint `ep-fancy-dream-…`, branched from the unused `production`, so it starts empty) through **Hyperdrive** (binding `HYPERDRIVE`). **Hyperdrive query caching must be OFF** (Hyperdrive → Settings): with it on, reads were replayed for up to ~60 s, so balances and new funding accounts showed stale values (found 2026-11-16). On Workers the DB connection is per request (`getServices()` keys it on the request context; `maxUses: 1`): Workers forbid sharing a connection between requests. The laptop keeps one shared pool.
- `APP_ENV` = development | staging | production (`getAppEnv()`; unset → production for a production build, so forgetting it is never looser). Console sign-in codes allowed except in production; on staging they appear in the Worker's logs.
- Origin check compares the browser's Origin with the `Host` header too (behind Cloudflare the server's own URL can differ).
- Secrets only in the Worker's dashboard (Variables and Secrets), never in files.
- **Fixed IP before going live:** Workers have no IP of their own (Paystack, Monnify and live VTpass are all behind Cloudflare and see the shared Worker address). Live gateways/VTpass may require IP whitelisting (VTpass code `027`), so plan a small relay server with a fixed IP for those calls (owner to approve the service first).

## Setup
- I run Claude Code in two places, both on this GitHub repo: a **cloud environment** and my **desktop**.
- **Env vars in the cloud** come from the cloud environment's settings (no `.env` file there).
- **Env vars on my laptop** come from `.env.local` at the repo root (copy `.env.example`).
- Real env vars win over `.env.local`.
- Docker is not available in the cloud, so nothing may depend on it.
- **Neon project:** ID `nameless-poetry-89567642` (Sauritop's project). Development uses its `dev` branch, never `production`. Its `test` branch (endpoint `ep-little-violet-…`) is for `TEST_DATABASE_URL` on the laptop; tests wipe it. Ignore "my-first-project" (`broad-sunset-24732751`); it is unused.
- **Cloud sessions cannot connect to Postgres directly** (their network only allows HTTPS, not raw TCP on port 5432). So:
  - Database work against Neon (migrations, seed, real sandbox purchases) runs on my laptop.
  - Automated DB tests in the cloud use a throwaway local PostgreSQL installed in the container, not Neon.
  - Do not put `DATABASE_URL` in the cloud environment's settings.
  - The Neon API (HTTPS) does work from the cloud: a Neon API key is saved on the cloud environment for managing branches.

## Working style
- One feature per session. Plan first, show me the plan, then build.
- Small commits with clear messages.
- After each feature: run tests, typecheck and lint, and tell me what changed in plain words.
- Ask before adding a new dependency or service.
- Never push to main,  work on staging/preview branch and ask to open PR

## Roadmap
1. Monorepo setup + DB + VTpass adapter (sandbox) ✅
2. Wallet ledger core (credit/debit, tests) ✅
3. Wallet funding (virtual account + webhook, test mode) ✅ (Monnify sandbox; works on staging via the reconcile job; real webhook for a new payment still to confirm)
4. Purchase flow: data + airtime, pending re-check, auto-refund ✅
5. Auth (phone/email OTP) + transaction PIN ✅ (dev code sender; real SMS/email provider still to pick)
6. Web dashboard + admin panel: 6a backend API ✅ (customer views, admin actions, audit); 6b customer UI (moodboard from Dribbble/Behance-style references, owner redesigns in Figma later); 6c admin UI
7. Expo mobile app ✅ (customer app in Expo Go: sign-in, PIN, buy, fund, history, settings; store builds with EAS, biometrics and push notifications later)
8. Hardening ✅: 8a rate limits + security headers; 8b admin 2FA; 8c monitoring (System page, jobs, error log, health check)
9. Phase 2: cable, electricity, reseller tier, referrals