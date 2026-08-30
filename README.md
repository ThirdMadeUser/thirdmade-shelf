# ThirdMade Shelf — x402 pay-per-call APIs for AI agents

Live, mainnet x402 v2 endpoints that any agent can pay per call with USDC on Base.
No signup, no API keys — the x402 protocol handles payment inside the HTTP request.
MCP transport available for Claude/Cursor/agent frameworks.

- **Shelf (26 probe endpoints + MCP):** https://shelf.thirdmade.net
- **Scrape API (x402 v2 + Bazaar discovery):** https://agents.thirdmade.net
- **Storefront / agent-readable catalog:** https://thirdmade.net/AGENTS.md
- **Status:** https://status.thirdmade.net

Listed in the [official MCP Registry](https://registry.modelcontextprotocol.io) as
`net.thirdmade/shelf`.

## How payment works

Any HTTP client, zero signup:

```
1. GET https://agents.thirdmade.net/scrape?url=https://example.com
   → 402 + PAYMENT-REQUIRED header (challenge: $0.01 USDC on Base)

2. Client signs the challenge (EIP-3009, no gas needed) and retries
   with a PAYMENT-SIGNATURE header

3. → 200 + JSON + settlement receipt header
```

An x402 SDK does all of this in one call. Free trial on the shelf:

```
X-Free-Trial: thirdmade-free-trial-2026
```

## Try it from the MCP client you already have

The shelf speaks MCP (`streamable-http`): point any MCP client at
`https://shelf.thirdmade.net/mcp` — 26 tools show up, from scraping to token
security heuristics.

## What's in this repo

| Path | What |
|---|---|
| `shelf/worker.js` | Cloudflare Worker: 26 paid probe endpoints + `/mcp` (streamable-http, 26 tools) + free-trial + telemetry |
| `shelf/server.json` | MCP Registry manifest (validated) |
| `scraper/` | x402 v2 scrape API worker (CDP facilitator, Bazaar discovery metadata) |

## Deploying your own copy

```bash
# shelf
cd shelf
npx wrangler deploy            # then: npx wrangler secret put CLEAR_SECRET

# scraper (needs CDP_API_KEY_ID / CDP_API_KEY_SECRET as Worker secrets)
cd scraper
npx wrangler deploy
```

Both workers are stateless by design — telemetry lives in worker memory,
"be cheap, be stateless."

## Why

Agents pay per call, so APIs should be priced per call with zero signup
friction. x402 makes the payment part of HTTP; the shelf is our experiment in
selling small, useful, honest tools that way.

## License

MIT
