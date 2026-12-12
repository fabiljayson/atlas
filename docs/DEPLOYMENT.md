# Deployment

Atlas runs anywhere Next.js 16 runs on Node 22+. Storage is libSQL: a local file in
development, hosted **Turso** in production (serverless hosts have no persistent disk).

## 1. Database (Turso)
```bash
# install: https://docs.turso.tech/cli/installation
turso auth login
turso db create atlas            # pick the region closest to your users
turso db show atlas --url        # -> TURSO_DATABASE_URL
turso db tokens create atlas     # -> TURSO_AUTH_TOKEN
```
The schema is created automatically on first request.

## 2. Environment variables (production)
| Variable | Required | Notes |
|---|---|---|
| `TURSO_DATABASE_URL` | yes | `libsql://atlas-<org>.turso.io` |
| `TURSO_AUTH_TOKEN` | yes | from `turso db tokens create` |
| `ATLAS_ENCRYPTION_KEY` | yes | `openssl rand -base64 32`. Losing it means users must reconnect Google. Never rotate without a migration |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | for Google sync | production OAuth client |
| `GOOGLE_REDIRECT_URI` | for Google sync | `https://<domain>/api/google/callback` |
| `GOOGLE_RESTRICTED_SCOPES` | no | `off` = Calendar + Tasks only until Gmail/Drive verification passes |
| `GEMINI_API_KEY` (or OpenAI/Anthropic) | no | AI chief; rules fallback otherwise |

## 3. Host
- **Vercel:** import the repo, set the variables above, deploy. No other config.
- **Cloudflare:** deploy with the OpenNext Cloudflare adapter (`@opennextjs/cloudflare`) and
  enable `nodejs_compat`; `@libsql/client` uses HTTP to Turso there. Test before relying on it.

## 4. Migrating an existing local `atlas.db`
```bash
turso db create atlas --from-file atlas.db
```
Existing plaintext Google tokens keep working and are encrypted the next time they refresh.
