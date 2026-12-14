# Deployment

Atlas runs anywhere Next.js 16 runs on Node 22+. Storage is PostgreSQL: an embedded
Postgres (PGlite, in `./.atlas-db`) in development, hosted **Neon** in production
(serverless hosts have no persistent disk).

## 1. Database (Neon)
- Vercel: project, Storage, Connect Database, Neon. Pick a region close to your Vercel
  functions and enable it for Production, Preview and Development. This sets `DATABASE_URL`.
- Or create a project at console.neon.tech and copy the **pooled** connection string into
  `DATABASE_URL`.

The schema is created automatically on first request.

## 2. Environment variables (production)
| Variable | Required | Notes |
|---|---|---|
| `DATABASE_URL` | yes | Neon pooled string, `postgresql://...-pooler...neon.tech/neondb?sslmode=require` |
| `ATLAS_ENCRYPTION_KEY` | yes | `openssl rand -base64 32`. Losing it means users must reconnect Google. Never rotate without a migration |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | for Google sync | production OAuth client |
| `GOOGLE_REDIRECT_URI` | for Google sync | `https://<domain>/api/google/callback` |
| `GOOGLE_RESTRICTED_SCOPES` | no | `off` = Calendar + Tasks only until Gmail/Drive verification passes |
| `GEMINI_API_KEY` (or OpenAI/Anthropic) | no | AI chief; rules fallback otherwise |

## 3. Host
- **Vercel:** import the repo, set the variables above, deploy. No other config.
- **Cloudflare:** deploy with the OpenNext Cloudflare adapter (`@opennextjs/cloudflare`) and
  enable `nodejs_compat`; connect to Neon through Hyperdrive or Neon's serverless driver. Test before relying on it.

## 4. Notes
- Production on Vercel refuses to fall back to the embedded database: without `DATABASE_URL`
  the API returns an error instead of silently losing data.
- Existing plaintext Google tokens keep working and are encrypted the next time they refresh.
