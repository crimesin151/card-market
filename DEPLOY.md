# Deploy Card Market on Render

## What changed for Render

- `artifacts/card-marketplace/vite.config.ts` — removed Replit plugins; `PORT` / `BASE_PATH` optional
- `artifacts/api-server/src/app.ts` — serves the Vite build so frontend + API share one origin (cookie auth)
- `artifacts/card-marketplace/src/main.tsx` — removed Replit badge import
- `render.yaml` — one-click Blueprint

Crypto deposit addresses stay hard-coded in `crypto-deposit-config.ts`. No `TRON_RECEIVE_ADDRESS` env var needed.

## Required env vars on Render

| Variable | Required | Notes |
|----------|----------|-------|
| `EXTERNAL_DATABASE_URL` | Yes | Supabase Postgres URI (prefer pooler, port 6543) |
| `TRON_GRID_API_KEY` | Optional | Only if you use a TronGrid key |
| `NODE_ENV` | Set by Blueprint | `production` |

## Steps

1. Push this repo to GitHub or GitLab
2. Render → **New → Blueprint** → select the repo
3. Open the service → **Environment** → set `EXTERNAL_DATABASE_URL`
4. Deploy

You get one URL (e.g. `https://card-market-xxxx.onrender.com`) for both the site and `/api`.

## Plan note

Use **Starter** (~$7/mo) so the service does not sleep. Free tier sleeps after ~15 minutes; the seller-import background worker stops while asleep.

## Local check (optional)

```bash
corepack enable
pnpm install
pnpm --filter @workspace/card-marketplace run build
pnpm --filter @workspace/api-server run build
EXTERNAL_DATABASE_URL="your-supabase-url" PORT=10000 NODE_ENV=production \
  pnpm --filter @workspace/api-server run start
```

Then open http://localhost:10000
