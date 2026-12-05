# Miller's ONE — first checkpoint branch

This branch is a staging-only rebuild for features 1–3 and the PTO foundation. It refuses to start unless APP_MODE=staging. All 31 seeded people are synthetic and the distribution of unfilled roles is illustrative. Never enter real names, contacts, payroll data or credentials here.

## Run

Node 22+, PostgreSQL, npm install, npm run check. Set APP_MODE=staging, DATABASE_URL, APP_SECRET (32+ random characters, keep in Railway variables), PUBLIC_ORIGIN (the exact HTTPS staging origin), PORT (Railway provides this). npm start applies versioned migrations and seeds only the fictional staging dataset. The demo PIN is 2468; use MS-009 (employee), MS-007 (crew lead), MS-003 (office), MS-001 (owner). These are not production credentials.

## Tests

npm run test:unit. For integration, set TEST_DATABASE_URL to an isolated test database and ALLOW_STAGING_TESTS=1, then npm run test:integration. The integration suite creates and drops a random test schema only. The browser suite requires a fresh fictional staging database; run npx playwright install chromium and npm run test:e2e. Screenshots are saved in review-screenshots. Run npm audit separately. Never use a live payroll database.

## Staging messages

SMS/email are stubbed; the provider writes test codes and weekly links to staging logs, no messages are sent externally. These log links are for fictional identities only. Before go-live configure real provider credentials, a reliable delivery outbox, and register A2P 10DLC for US application-to-person texting as applicable; use email fallback. A production implementation must not log auth codes or usable tokens.

## Scope

This branch deliberately does not implement weekend job posting, PTO approval/deductions, owner exceptions, corrections, payroll locking/export or later features. PTO uses manual fictional opening balances and pending reservations; no accrual/carryover/expiry policy is assumed. The existing public demo remains on main and is not modified. Review requires DB-backed tests, browser screenshots, accessibility/performance verification, and confirmation of production policy. The staging brand icon is provisional until the official asset can be copied with permission. Day-based data does not replace required hours records where applicable; verify payroll recordkeeping with management before real use.
