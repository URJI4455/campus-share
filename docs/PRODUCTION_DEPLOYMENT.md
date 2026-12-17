# Render + Supabase + Cloudflare R2 deployment

The supported MVP deployment in `render.yaml` creates a Render API web service and a Render static site. The API connects to Supabase PostgreSQL and private Cloudflare R2 storage. The frontend and API use separate Render subdomains; their default names and origins are paired in the Blueprint.

## Before connecting the Blueprint

1. Push this project, including `render.yaml`, to the GitHub repository you want Render to deploy.
2. In Supabase, open the project’s **Connect** dialog and copy the **Session pooler** connection string. Render’s IPv4 network can use this endpoint; do not use the transaction pooler for this long-running API. URL-encode reserved characters in the database password.
   Migration `008_supabase_data_api_lockdown.sql` revokes access to Campus Share tables, sequences, and functions from Supabase's `anon`, `authenticated`, and `service_role` Data API roles. The app connects as the database owner over PostgreSQL; do not connect a Supabase browser client directly to these tables.
3. Create a private R2 bucket and an R2 access key limited to that bucket. Keep public access disabled.
4. Verify the sending domain in Resend and choose its sender address for `EMAIL_FROM`.
5. Generate three different 32-byte hex secrets locally:

   Run this command three times and enter three different outputs in Render:

   ```powershell
   node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
   ```

## Create the Render services

1. In Render, create a **Blueprint** from the GitHub repository and select `render.yaml`.
2. Enter the prompted secret values for `DATABASE_URL`, the three application keys, Resend, and R2. Use the Supabase session-pooler URL and set `DATABASE_SSL=true` (already set by the Blueprint).
3. Keep the demo seed disabled. Because Render's pre-deploy command is not available on the Free web plan, the API start command applies migrations and seeds the HU reference catalogue before it listens. It runs again after a restart; migrations are tracked, the seed preserves admin activation choices, and only creates missing candidate categories. Demo accounts and posts are gated off by `NODE_ENV=production` and `ALLOW_DEMO_SEED=false`.
4. Wait for both services to deploy. Open `https://campus-share-api.onrender.com/healthz`; it should return `status: "ok"` and `storage: "r2"`. Open `https://campus-share-web.onrender.com` and verify the page loads.

The Blueprint uses those service names to configure the frontend API URL and the API’s allowed web origin. If you rename either service, update `VITE_API_BASE` and `WEB_ORIGIN` to match the generated Render URLs, then redeploy both services.

## Provision the first Founder

The demo Founder is never created in production. After the first API startup has completed migrations and reference seeding, run the bootstrap command from a trusted local computer with the project dependencies installed. The Render Free plan does not provide an interactive service shell.

In PowerShell, enter the Supabase URL through a hidden prompt, then run the one-time bootstrap. Do not put the database URL or password in a command-line argument or commit it to a file:

```powershell
$env:NODE_ENV = 'production'
$env:DATABASE_SSL = 'true'
$secureUrl = Read-Host 'Supabase Session Pooler URL' -AsSecureString
$urlPtr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureUrl)
try {
  $env:DATABASE_URL = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($urlPtr)
  $env:FOUNDER_BOOTSTRAP_CONFIRM = 'BOOTSTRAP_FIRST_FOUNDER'
  pnpm --filter @campus-share/api bootstrap:founder -- --email urjiidigitalworld@gmail.com --username founder
} finally {
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($urlPtr)
  $secureUrl.Dispose()
  Remove-Item Env:DATABASE_URL, Env:DATABASE_SSL, Env:NODE_ENV, Env:FOUNDER_BOOTSTRAP_CONFIRM -ErrorAction SilentlyContinue
}
```

The command refuses to run without both production mode and the explicit confirmation flag, and refuses if an active Founder already exists. It either attaches the Founder role to the existing verified account or creates a verified operator account with a randomly generated temporary password. A new password is printed once; store it safely, sign in, complete MFA, and change it. The bootstrap action is written to the admin audit log.

## Verify before inviting students

- Confirm health reports both the database and R2 storage mode.
- Register a test account and verify that Resend delivers the message and its link returns to the Render static site.
- Sign in as the Founder, finish MFA, and check the reference catalogue and admin screens.
- Test image upload, authenticated image delivery, listing/report creation, notifications, and account deletion using synthetic test data.
- Confirm the expected HU campuses, academic units, and categories exist in Supabase. Do not use demo accounts for real student transactions.

## Free-plan behavior and custom domains

Render Free web services sleep after inactivity, do not include an interactive shell, and are intended for evaluation rather than dependable production service. The API worker also pauses while the service sleeps, so queued email, expiry, and cleanup jobs can be delayed. Supabase Free may pause after inactivity. This setup is an MVP/public preview with those availability limits, not a high-availability production configuration.

When you add a custom domain, put both the frontend and API on subdomains of the same registered domain (for example, `app.example.com` and `api.example.com`). The session cookie uses `SameSite=Strict`. Update `WEB_ORIGIN` on the API and the build-time `VITE_API_BASE` on the static site, then redeploy both. A frontend custom domain paired with an API on `onrender.com` can be cross-site and prevent session cookies from being sent.

The previous single-VPS Compose stack remains in `compose.production.yml` as an alternative; it provisions its own PostgreSQL container and is not the Render/Supabase Blueprint path.
