/**
 * x402 scraper — Base MAINNET, v2 SDK with Bazaar discovery extension.
 * Ported from the live inline worker (backup_x402-scraper-demo_live_20260830.js).
 * Routes/prices/behavior preserved: GET / (free health), GET /scrape ($0.01).
 *
 * Facilitator: CDP with Ed25519 JWT auth. We sign the JWT in-worker with
 * @noble/curves (pure JS, no node builtins) — the cdp-sdk client pulled in
 * Solana kits + needed node polyfills; this path keeps the worker slim.
 * Credentials are Worker secrets (CDP_API_KEY_ID / CDP_API_KEY_SECRET).
 *
 * The server must be initialize()d (fetch /supported) before the middleware can
 * build payment requirements. Done lazily once per isolate; retried on failure.
 */
import { Hono } from "hono";
import { paymentMiddleware, x402ResourceServer } from "@x402/hono";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { declareDiscoveryExtension, bazaarResourceServerExtension } from "@x402/extensions/bazaar";
import { ed25519 } from "@noble/curves/ed25519.js";

type Bindings = {
  PAY_TO: string;
  CDP_API_KEY_ID: string;
  CDP_API_KEY_SECRET: string;
  FIGRANIUM_URL?: string;
  FIGRANIUM_API_KEY?: string;
  SCRAPER_TASK_ID?: string;
};

const CDP_FACILITATOR_URL = "https://api.cdp.coinbase.com/platform/v2/x402";
const CDP_HOST = "api.cdp.coinbase.com";
const enc = new TextEncoder();

function b64urlEncode(data: Uint8Array | string): string {
  const bytes = typeof data === "string" ? enc.encode(data) : data;
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function createCdpAuthHeaders(apiKeyId: string, apiKeySecret: string) {
  // Key = 64 raw bytes base64: [32-byte seed][32-byte public]
  const decoded = Uint8Array.from(atob(apiKeySecret), (c) => c.charCodeAt(0));
  const seed = decoded.slice(0, 32);
  if (decoded.length !== 64) throw new Error("CDP_API_KEY_SECRET must decode to 64 bytes (Ed25519)");

  return async () => {
    const make = (method: string, path: string) => {
      const now = Math.floor(Date.now() / 1000);
      const nonceBytes = crypto.getRandomValues(new Uint8Array(16));
      const nonce = Array.from(nonceBytes).map((b) => b.toString(16).padStart(2, "0")).join("");
      const header = { alg: "EdDSA", kid: apiKeyId, typ: "JWT", nonce };
      const claims = {
        sub: apiKeyId,
        iss: "cdp",
        nbf: now,
        exp: now + 120,
        uri: `${method} ${CDP_HOST}${path}`,
      };
      const signingInput =
        b64urlEncode(JSON.stringify(header)) + "." + b64urlEncode(JSON.stringify(claims));
      const sig = ed25519.sign(enc.encode(signingInput), seed);
      return {
        Authorization: `Bearer ${signingInput}.${b64urlEncode(sig)}`,
        "Correlation-Context": "sdkLanguage=typescript,source=thirdmade-worker",
      };
    };
    return {
      verify: make("POST", "/platform/v2/x402/verify"),
      settle: make("POST", "/platform/v2/x402/settle"),
      supported: make("GET", "/platform/v2/x402/supported"),
    };
  };
}

const app = new Hono<{ Bindings: Bindings }>();

let serverPromise: Promise<x402ResourceServer> | null = null;

function getServerPromise(env: Bindings): Promise<x402ResourceServer> {
  if (!serverPromise) {
    const facilitator = new HTTPFacilitatorClient({
      url: CDP_FACILITATOR_URL,
      createAuthHeaders: createCdpAuthHeaders(env.CDP_API_KEY_ID, env.CDP_API_KEY_SECRET),
    });
    const server = new x402ResourceServer(facilitator)
      .register("eip155:8453", new ExactEvmScheme())
      .registerExtension(bazaarResourceServerExtension);
    serverPromise = server.initialize().then(() => server);
    serverPromise.catch(() => {
      serverPromise = null; // allow retry on next request
    });
  }
  return serverPromise;
}

app.use("*", async (c, next) => {
  const payTo = c.env.PAY_TO;
  if (!payTo || !c.env.CDP_API_KEY_ID || !c.env.CDP_API_KEY_SECRET) {
    return c.json({ error: "Missing config: PAY_TO / CDP_API_KEY_ID / CDP_API_KEY_SECRET" }, 500);
  }

  let server: x402ResourceServer;
  try {
    server = await getServerPromise(c.env);
  } catch (e) {
    return c.json({ error: "facilitator init failed", detail: String(e).slice(0, 300) }, 502);
  }

  const middleware = paymentMiddleware(
    {
      "GET /scrape": {
        accepts: {
          scheme: "exact",
          price: "$0.01",
          network: "eip155:8453",
          payTo,
        },
        description:
          "Scrape any public web page and get clean structured JSON (title, text, meta). Pay per call with USDC on Base.",
        mimeType: "application/json",
        extensions: {
          ...declareDiscoveryExtension({
            input: { url: "https://example.com" },
            inputSchema: {
              type: "object",
              properties: {
                url: { type: "string", description: "The public webpage URL to scrape" },
              },
              required: ["url"],
            },
            output: {
              example: {
                source: "demo",
                url: "https://example.com",
                title: "Example Domain",
                text: "Example body text extracted from the page.",
                length: 207,
              },
              schema: {
                type: "object",
                properties: {
                  source: { type: "string" },
                  url: { type: "string" },
                  title: { type: "string" },
                  text: { type: "string" },
                  length: { type: "number" },
                },
              },
            },
          }),
        },
      },
    },
    server,
    undefined, // paywallConfig
    undefined, // paywall
    false, // syncFacilitatorOnStart — we initialize explicitly above
  );

  return middleware(c, next);
});

// Free health check (no payment) — same shape as the live worker
app.get("/", (c) =>
  c.json({
    ok: true,
    service: "x402-scraper-demo",
    net: "base",
    payTo: c.env.PAY_TO,
    product: "scrape",
    price_usd: 0.01,
    docs: "https://thirdmade.net/AGENTS.md",
  }),
);

// Paid endpoint: $0.01 per scrape — same fallback behavior as the live worker
app.get("/scrape", async (c) => {
  const { FIGRANIUM_URL, FIGRANIUM_API_KEY, SCRAPER_TASK_ID } = c.env;
  const target = c.req.query("url") || "https://example.com";

  if (FIGRANIUM_URL && SCRAPER_TASK_ID) {
    const r = await fetch(
      `${FIGRANIUM_URL.replace(/\/$/, "")}/api/tasks/${SCRAPER_TASK_ID}/api`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(FIGRANIUM_API_KEY ? { Authorization: `Bearer ${FIGRANIUM_API_KEY}` } : {}),
        },
        body: JSON.stringify({ variables: {} }),
      },
    );
    const data = await r.json().catch(() => ({}));
    return c.json({ source: "figranium", status: r.status, data });
  }

  // Fallback demo payload (same as live) so the paid flow is testable end-to-end
  return c.json({
    source: "demo",
    note: "figranium backend pending; endpoint operational",
    url: target,
    price: 0.01,
    scrapedAt: new Date().toISOString(),
  });
});

app.notFound((c) => c.json({ error: "not found", endpoints: ["/", "/scrape"] }, 404));

export default app;
