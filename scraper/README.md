# x402-scraper-demo — pay-per-call endpoint (TESTNET ONLY)

Wraps a scraping job behind HTTP 402 payment: agents pay $0.01 in testnet USDC per
call via the x402 protocol. base-sepolia ONLY — no mainnet, no real funds, ever,
until the separate explicit go (trigger menu in the plan).

## What's here
- `src/index.ts` — Hono + x402-hono Worker. `GET /` free health check; `GET /scrape`
  charges $0.01 then calls the figranium task API (or returns a demo payload until
  figranium is configured).
- `wrangler.toml` — Worker config (name: x402-scraper-demo).

## Deploy + verify (10 min, needs Cloudflare account)
```bash
cd research/x402-scraper-demo
npm install
npx wrangler login            # browser auth (human step)
# set the receiving wallet (any base-sepolia address you control):
npx wrangler deploy --var PAY_TO:0xYourTestnetWalletAddress
# verify the 402 flow:
curl -i https://x402-scraper-demo.<subdomain>.workers.dev/scrape
#   expect: HTTP 402 Payment Required with x402 accepts payload
# paid call (testnet USDC via @x402/fetch client or any x402 wallet):
#   expect: 200 + JSON result
```

## Config for figranium (once it's deployed)
```bash
npx wrangler secret put FIGRANIUM_URL      # https://figranium-xxxx.up.railway.app
npx wrangler secret put FIGRANIUM_API_KEY  # from figranium Settings > API keys
npx wrangler secret put SCRAPER_TASK_ID    # task id from figranium UI
```

## Safety
- Separate Worker project: touches nothing production.
- Free tier: no bill possible.
- Testnet only: `network: "base-sepolia"` is hardcoded in src/index.ts. Mainnet = deliberate edit + explicit go.
