# Campus Share

Campus Share is a Haramaya University student community MVP with a student marketplace, Lost & Found, account and email verification, student-ID verification, notifications, moderation, Founder administration, analytics, and audit trails.

Marketplace and Lost & Found descriptions must contain 30–500 characters. Existing databases apply this rule through migration `002_description_minimum_30.sql`; run `pnpm db:migrate` after updating the code.

The seed always installs Haramaya University (`HU`), its MVP campuses (`Main`, `HIT`, `Station`), and the configured academic units. Academic-unit names and campus placement are based on the official [HU campus listing](https://www.haramaya.edu.et/haramaya-university/campuses/), [undergraduate programs](https://www.haramaya.edu.et/freshmandirectorate/academic-program/freshman-undergraduate-academic-programs/), [CCI](https://www.haramaya.edu.et/cci/about/), [HiT](https://www.haramaya.edu.et/hit/academics/), and [CVM](https://www.haramaya.edu.et/cvm/) pages. Marketplace and Lost & Found categories are candidate Campus Share taxonomy, not HU reference data.

## Requirements

- Node.js 20 or newer
- pnpm 10 or newer (the lockfile is generated with pnpm 11)
- Docker Desktop with Compose, or a PostgreSQL 16 server

## Local setup

1. Copy `.env.example` to `.env` and set distinct high-entropy values for `COOKIE_SECRET`, `DATA_ENCRYPTION_KEY`, and `IDENTITY_HMAC_KEY`. The latter two should be 32-byte keys encoded as base64 or hex. Never commit `.env`.
2. Start PostgreSQL: `docker compose up -d db`.
3. Install and initialize:

   ```powershell
   pnpm install
   pnpm db:migrate
   pnpm db:seed
   ```

4. Start API and web UI: `pnpm dev`. Open <http://localhost:5173>.

In development, verification and reset links are returned in API responses and printed to the API console. This is a local convenience only. Configure Resend for delivered email. To use media uploads, configure R2-compatible storage or the local development media directory. Production startup requires production secrets and remote object storage.

## Demo operator

Synthetic demo accounts and example posts are created only when `ALLOW_DEMO_SEED=true` and `NODE_ENV` is not `production`. The demo seed creates a synthetic Founder account `founder@campus-share.test` with password `CampusShare!2026`, plus demo moderator and student accounts using that same password. Keep demo seeding disabled in shared environments; the seed enforces the production guard even if the flag is accidentally enabled. The first successful Founder sign-in requires setting up TOTP MFA. HU campuses and academic units are seeded independently of this demo flag.

## Commands

- `pnpm dev` — API and Vite development servers
- `pnpm build` — build API and web client
- `pnpm typecheck` — TypeScript checks
- `pnpm test` — API policy and web utility unit tests
- `pnpm test:e2e` — Playwright browser flows with mocked API responses
- `pnpm db:migrate` / `pnpm db:seed` — schema, HU reference catalogue, candidate categories, and optional gated demo data
- `pnpm --filter @campus-share/api bootstrap:founder -- --email <email> --username <username>` — one-time production Founder provisioning; see deployment docs

The E2E tests do not require a live API or database. For a launch, deploy behind TLS, configure backup/restore and monitoring, review institutional identity-verification procedures, and run acceptance checks with approved catalog and email/storage settings.

See [docs/PRODUCTION_DEPLOYMENT.md](docs/PRODUCTION_DEPLOYMENT.md) for the selected Render + Supabase + Cloudflare R2 deployment path, Founder bootstrap, required secrets, and free-plan limitations. The legacy single-VPS Compose option remains available separately in `compose.production.yml`.
