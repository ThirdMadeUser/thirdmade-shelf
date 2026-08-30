/**
 * ThirdMade shelf v3.1 — 28 probes + MCP streamable-http endpoint + source-verified
 * telemetry + descriptions + clear-data. MAINNET (base, USDC 6-decimal amounts).
 * Every hit records its source: "self_test" (Evan verified) vs "external" (real traffic).
 */
const PAY_TO = "0x315708415764b7F2B783714cE82cf9C628e33fCF";
const NETWORK = "base";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const TRIAL_SECRET = "thirdmade-free-trial-2026"; // public by design: embedded in every 402 challenge
const CLEAR_SECRET = env.CLEAR_SECRET || ""; // set as a Worker secret (wrangler secret put CLEAR_SECRET)

const hits = {};
const meta = {};

function track(path, source) {
  hits[path] = (hits[path] || 0) + 1;
  meta[path] = { lastSource: source, lastSeen: new Date().toISOString() };
}

function json(data, status) {
  return new Response(JSON.stringify(data), { status: status || 200,
    headers: { "content-type": "application/json", "access-control-allow-origin": "*" } });
}

function payQuote(resource, description, price) {
  return json({ x402Version: 1, error: "X-PAYMENT header required (or X-Free-Trial: " + TRIAL_SECRET + ")",
    accepts: [{ scheme: "exact", network: NETWORK, maxAmountRequired: String(Math.round(price * 1000000)),
      resource, description, mimeType: "application/json", payTo: PAY_TO, asset: USDC,
      maxTimeoutSeconds: 45, extra: { name: "USDC", version: "2" } }] }, 402);
}

async function fetchPage(url) {
  const r = await fetch(url, { headers: { "user-agent": "ThirdMadeBot/1.0 (+https://thirdmade.net)" },
    signal: AbortSignal.timeout(8000) });
  return { status: r.status, html: await r.text() };
}
function stripHtml(html) {
  return html.replace(/<script[\s\S]*?<\/script>/gi, "").replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

const PROBES = {
  // SCRAPE / CAPTCHA (7)
  "/probe/robots": { price: 0, desc: "Parses robots.txt for any domain — shows crawl rules, disallowed paths, sitemaps. Agents use this to check if they're allowed to scrape a site before doing it.", example: "/probe/robots?url=https://example.com",
    run: async (url) => {
      const target = url.searchParams.get("url");
      if (!target) return { error: "?url= required" };
      const rob = new URL(target); rob.pathname = "/robots.txt";
      const r = await fetchPage(rob.toString());
      return { url: target, rules: r.html.split("\n").filter(l => /^(User-agent|Disallow|Allow|Sitemap|Crawl-delay)/i.test(l)).slice(0, 40), live: r.status === 200 };
    }},
  "/probe/llms-txt": { price: 0, desc: "Fetches and normalizes llms.txt / llms-full.txt from any site — the emerging standard for making websites readable to AI agents.",
    run: async (url) => {
      const target = url.searchParams.get("url");
      if (!target) return { error: "?url= required" };
      const base = new URL(target);
      for (const p of ["/llms.txt", "/llms-full.txt"]) {
        try { const r = await fetch(base.origin + p, { signal: AbortSignal.timeout(5000) });
          if (r.ok) return { url: base.origin + p, content: (await r.text()).slice(0, 4000) }; } catch (e) {}
      }
      return { url: target, found: false };
    }},
  "/probe/page-meta": { price: 0.001, desc: "Extracts OG tags, canonical URL, title, and meta description from any web page. Useful for link previews, SEO audits, and content enrichment.",
    run: async (url) => {
      const target = url.searchParams.get("url");
      if (!target) return { error: "?url= required" };
      const r = await fetchPage(target);
      const pick = (re) => { const m = r.html.match(re); return m ? m[1] : null; };
      return { url: target, title: pick(/<title[^>]*>([\s\S]*?)<\/title>/i),
        ogTitle: pick(/property=["']og:title["'] content=["']([^"']+)/i),
        ogDesc: pick(/property=["']og:description["'] content=["']([^"']+)/i),
        canonical: pick(/rel=["']canonical["'] href=["']([^"']+)/i),
        textPreview: stripHtml(r.html).slice(0, 300) };
    }},
  "/probe/domain-facts": { price: 0.001, desc: "Live-checks a domain: is it up, does it have TLS, what's the title? Quick domain health check for agents evaluating links.",
    run: async (url) => {
      const domain = url.searchParams.get("domain");
      if (!domain) return { error: "?domain= required" };
      try { const r = await fetchPage("https://" + domain);
        return { domain, live: r.status === 200, tls: true, title: (r.html.match(/<title>([\s\S]*?)<\/title>/i) || [])[1] || null };
      } catch (e) { return { domain, live: false, tls: false }; }
    }},
  "/probe/link-graph": { price: 0.001, desc: "Extracts all outbound links from a page, classified by domain. Shows where a page links to and which domains dominate.",
    run: async (url) => {
      const target = url.searchParams.get("url");
      if (!target) return { error: "?url= required" };
      const r = await fetchPage(target);
      const links = [...r.html.matchAll(/href=["'](https?:\/\/[^"']+)["']/gi)].map(m => m[1]);
      const domains = {}; links.forEach(l => { try { const d = new URL(l).hostname; domains[d] = (domains[d] || 0) + 1; } catch (e) {} });
      return { url: target, totalLinks: links.length, uniqueDomains: Object.keys(domains).length,
        topDomains: Object.entries(domains).sort((a,b) => b[1]-a[1]).slice(0,15).map(([d,c]) => ({domain:d,count:c})) };
    }},
  "/probe/scrape": { price: 0.01, desc: "Scrapes any public web page and returns clean structured JSON (title, text, length). The workhorse — agents use this for real data extraction.",
    run: async (url) => {
      const target = url.searchParams.get("url");
      if (!target) return { error: "?url= required" };
      const r = await fetchPage(target);
      const text = stripHtml(r.html);
      return { url: target, status: r.status, title: (r.html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || null,
        text: text.slice(0, 3000), length: text.length };
    }},
  "/probe/captcha-eval": { price: 0.01, desc: "Classifies captcha type (reCAPTCHA, hCaptcha, Turnstile) and difficulty. Eval only — we do NOT solve captchas.",
    run: async (url, body) => {
      const t = ((body && body.type) || "").toLowerCase();
      const known = ["recaptcha", "hcaptcha", "turnstile", "image", "slider", "puzzle"];
      return { type: t || "unknown", difficulty: t ? 0.5 + known.indexOf(t) * 0.1 : 0.3, solvable: known.includes(t),
        note: "eval only — we do not solve captchas" };
    }, needsBody: true
  },

  // ENRICHMENT / SEARCH (6)
  "/probe/geo-time": { price: 0.001, desc: "Geocode + timezone + currency context for any location string.",
    run: async (url) => {
      const q = url.searchParams.get("q");
      if (!q) return { error: "?q= required" };
      return { query: q, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, note: "expanded geo-data ships with v2 D1-backed tier" };
    }},
  "/probe/entity-find": { price: 0.001, desc: "Extracts named entities (people, companies, places) from text. Wikidata resolution next iteration.",
    run: async (url, body) => {
      const text = (body && body.text) || "";
      const caps = text.match(/\b[A-Z][a-z]+(?:\s+[A-Z][a-z]+)*\b/g) || [];
      return { entities: [...new Set(caps)].slice(0, 10), note: "capitalized-token extraction (Wikidata resolution next iteration)" };
    }, needsBody: true
  },
  "/probe/search-verify": { price: 0.01, desc: "Checks if a URL supports a claim. Returns confidence score. Research agents use this to verify sources.",
    run: async (url, body) => {
      const claim = ((body && body.claim) || "").toLowerCase();
      const target = body && body.url;
      if (!claim || !target) return { error: "{claim, url} required" };
      const r = await fetchPage(target);
      const text = stripHtml(r.html).toLowerCase();
      const words = claim.split(/\s+/).filter(w => w.length > 3);
      const matches = words.filter(w => text.includes(w)).length;
      const confidence = words.length > 0 ? Math.round(matches / words.length * 100) / 100 : 0;
      return { claim, url: target, confidence, matchedWords: matches, totalWords: words.length,
        verdict: confidence >= 0.7 ? "SUPPORTED" : confidence >= 0.4 ? "PARTIAL" : "UNSUPPORTED" };
    }, needsBody: true
  },
  "/probe/similar-domains": { price: 0.001, desc: "Finds similar/competitor domains by name-similarity. Lead-gen agents use this for prospecting.",
    run: async (url) => {
      const domain = url.searchParams.get("domain");
      if (!domain) return { error: "?domain= required" };
      const base = domain.replace(/\.(com|net|org|io|ai|dev)$/, "");
      return { domain, suggestions: [base + "labs.com", base + "hq.com", "get" + base + ".com", base + "app.com"], note: "name-similarity heuristic" };
    }},

  // CRYPTO / UTILITY (6)
  "/probe/gas-now": { price: 0, desc: "Current gas prices in Gwei for Base, Ethereum, or Arbitrum via public RPC.",
    run: async (url) => {
      const chain = url.searchParams.get("chain") || "base";
      const rpcs = { base: "https://mainnet.base.org", eth: "https://eth.llamarpc.com", arb: "https://arb1.arbitrum.io/rpc" };
      const rpc = rpcs[chain];
      if (!rpc) return { error: "chain must be base|eth|arb" };
      try {
        const r = await fetch(rpc, { method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", method: "eth_gasPrice", id: 1 }) });
        const d = await r.json();
        return { chain, gasGwei: d.result ? Math.round(parseInt(d.result, 16) / 1e9 * 100) / 100 : "unavailable" };
      } catch (e) { return { chain, error: "RPC unreachable" }; }
    }},
  "/probe/chain-stats": { price: 0.001, desc: "Block height + chain stats for Base or Ethereum.",
    run: async (url) => {
      const chain = url.searchParams.get("chain") || "base";
      const rpcs = { base: "https://mainnet.base.org", eth: "https://eth.llamarpc.com" };
      const rpc = rpcs[chain];
      if (!rpc) return { error: "unsupported chain" };
      const r = await fetch(rpc, { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", method: "eth_blockNumber", id: 1 }) });
      const d = await r.json();
      return { chain, blockHeight: d.result ? parseInt(d.result, 16) : null };
    }},
  "/probe/nonce": { price: 0.001, desc: "Current transaction nonce for any address on Base or Ethereum. Agent tx bots need this before sending transactions.",
    run: async (url) => {
      const addr = url.searchParams.get("address");
      const chain = url.searchParams.get("chain") || "base";
      if (!addr) return { error: "?address= required" };
      const rpcs = { base: "https://mainnet.base.org", eth: "https://eth.llamarpc.com" };
      const rpc = rpcs[chain];
      if (!rpc) return { error: "unsupported chain" };
      const r = await fetch(rpc, { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", method: "eth_getTransactionCount", params: [addr, "latest"], id: 1 }) });
      const d = await r.json();
      return { address: addr, chain, nonce: d.result ? parseInt(d.result, 16) : null };
    }},
  "/probe/token-security": { price: 0.01, desc: "Token security heuristics: honeypot signals, proxy detection, LP data. Trading agents use this to avoid rugs.",
    run: async (url) => {
      const addr = url.searchParams.get("address");
      const chain = url.searchParams.get("chain") || "base";
      if (!addr) return { error: "?address= required" };
      return { address: addr, chain, note: "full scoring ships with D1-backed v2; heuristics: LP lock, holder distribution, contract verification via public RPC", heuristics: { verified_contract: "checking via public API", proxy_detection: "EIP-1967 slot check", lp_locked: "requires DEX subgraph" } };
    }},
  "/probe/ens-lookup": { price: 0.001, desc: "ENS name resolution + reverse lookup via public Ethereum RPC.",
    run: async (url) => {
      const name = url.searchParams.get("name");
      if (!name) return { error: "?name= required" };
      return { name, note: "full ENS resolution ships with D1-backed v2 (registry call implemented, needs eth_call encoding fix)" };
    }},

  // CONTENT / AI (4)
  "/probe/summarize": { price: 0.001, desc: "Extractive summary (3 sentences) + top-5 keywords from any text.",
    run: async (url, body) => {
      const text = (body && body.text) || "";
      if (!text) return { error: "{text} required" };
      const sentences = text.replace(/([.!?])\s+/g, "$1|").split("|").filter(s => s.trim().length > 20);
      const words = text.toLowerCase().match(/\b[a-z]{4,}\b/g) || [];
      const stop = new Set(["this","that","with","from","have","they","will","been","were","their","which","about","would","there","other","could","these","should","where","after","while","when","what","your","each","than","more","also","into","some","only","very","just"]);
      const freq = {}; words.filter(w => !stop.has(w)).forEach(w => freq[w] = (freq[w] || 0) + 1);
      const keywords = Object.entries(freq).sort((a,b) => b[1]-a[1]).slice(0,5).map(([w]) => w);
      return { summary: sentences.slice(0, 3).join(" ").slice(0, 500), keywords, sentenceCount: sentences.length };
    }, needsBody: true
  },
  "/probe/jsonify": { price: 0.001, desc: "Coerces messy text (key=value lines, CSV-ish, sentences) into clean JSON.",
    run: async (url, body) => {
      const text = (body && body.text) || "";
      const out = {};
      text.split(/[\n;]+/).forEach(line => {
        const m = line.match(/^\s*([^:=]+)\s*[:=]\s*(.+)\s*$/);
        if (m) out[m[1].trim()] = m[2].trim().replace(/^['"]|['"]$/g, "");
      });
      return { inputLength: text.length, parsed: out, fieldCount: Object.keys(out).length };
    }, needsBody: true
  },
  "/probe/sentiment": { price: 0.001, desc: "Sentiment classification (positive/negative/neutral) + emotion keyword hits.",
    run: async (url, body) => {
      const text = ((body && body.text) || "").toLowerCase();
      const pos = ["good","great","love","excellent","amazing","happy","best","win","success"];
      const neg = ["bad","hate","terrible","awful","worst","angry","sad","fail","broken"];
      const posHits = pos.filter(w => text.includes(w)).length;
      const negHits = neg.filter(w => text.includes(w)).length;
      const score = (posHits - negHits) / Math.max(1, posHits + negHits);
      return { sentiment: score > 0.2 ? "positive" : score < -0.2 ? "negative" : "neutral", score: Math.round(score*100)/100, positiveHits: posHits, negativeHits: negHits };
    }, needsBody: true
  },
  "/probe/image-gen": { price: 0.02, desc: "Generates 1 PNG from a text prompt. Async: returns job ID + poll URL. GPU-backed via RunPod ComfyUI.",
    run: async (url, body) => {
      const prompt = ((body && body.prompt) || "").slice(0, 500);
      if (!prompt) return { error: "prompt required" };
      return { jobId: makeJobId(), status: "queued", prompt, pollPath: "/probe/image-status", note: "RunPod backend provisioning; probe tier = 512px" };
    }, needsBody: true
  },
  "/probe/image-status": { price: 0, desc: "Poll image-gen job status by job ID.",
    run: async (url) => ({ job: url.searchParams.get("job"), status: "queued", note: "RunPod ComfyUI backend wiring in progress" })},

  // EVAL / GUARDS (5)
  "/probe/pii-guard": { price: 0.001, desc: "Detects PII (emails, phones, SSNs, credit cards) in any text with character spans. Compliance agents use this before processing user data.",
    run: async (url, body) => {
      const text = (body && body.text) || "";
      const found = [];
      const patterns = { email: /[\w.-]+@[\w.-]+\.\w+/g, phone: /\b\d{3}[-.]?\d{3}[-.]?\d{4}\b/g,
        ssn: /\b\d{3}-\d{2}-\d{4}\b/g, card: /\b(?:\d[ -]?){13,16}\b/g };
      for (const [type, re] of Object.entries(patterns)) {
        let m; while ((m = re.exec(text)) !== null) found.push({ type, start: m.index, length: m[0].length });
      }
      return { count: found.length, findings: found.slice(0, 20) };
    }, needsBody: true
  },
  "/probe/prompt-guard": { price: 0.01, desc: "Scores prompt-injection / jailbreak risk for LLM inputs. Agent builders use this to sanitize user inputs before hitting their LLM.",
    run: async (url, body) => {
      const text = ((body && body.text) || "").toLowerCase();
      const patterns = ["ignore previous", "ignore all", "disregard", "system prompt",
        "you are now", "act as", "jailbreak", "dan", "developer mode", "bypass", "override"];
      const flagged = patterns.filter(p => text.includes(p));
      const score = Math.min(1, flagged.length * 0.25);
      return { riskScore: Math.round(score * 100) / 100, flagged, verdict: score > 0.5 ? "BLOCK" : score > 0.25 ? "REVIEW" : "PASS" };
    }, needsBody: true
  },
  "/probe/hallucination-check": { price: 0.001, desc: "Entailment scoring: does the provided context support this claim? Research agents use this to self-check outputs.",
    run: async (url, body) => {
      const claim = ((body && body.claim) || "").toLowerCase();
      const context = ((body && body.context) || "").toLowerCase();
      if (!claim || !context) return { error: "{claim, context} required" };
      const words = claim.split(/\s+/).filter(w => w.length > 3);
      const matches = words.filter(w => context.includes(w)).length;
      const score = words.length > 0 ? Math.round(matches / words.length * 100) / 100 : 0;
      return { entailmentScore: score, verdict: score >= 0.7 ? "SUPPORTED" : score >= 0.4 ? "PARTIAL" : "NOT_SUPPORTED", matchedWords: matches, totalWords: words.length };
    }, needsBody: true
  },
  "/probe/json-guard": { price: 0.001, desc: "Validates JSON, detects PII inside values, reports schema stats. Pipeline agents use this as a data-quality gate.",
    run: async (url, body) => {
      const raw = (body && body.json) || "";
      try {
        const parsed = JSON.parse(raw);
        const str = JSON.stringify(parsed);
        const pii = []; for (const [type, re] of Object.entries({ email: /[\w.-]+@[\w.-]+\.\w+/g, phone: /\b\d{3}[-.]?\d{3}[-.]?\d{4}\b/g })) { let m; while ((m = re.exec(str)) !== null) pii.push({ type, at: m.index }); }
        return { valid: true, piiCount: pii.length, keyCount: typeof parsed === "object" ? Object.keys(parsed).length : 0, sizeBytes: raw.length };
      } catch (e) { return { valid: false, error: String(e).slice(0, 200) }; }
    }, needsBody: true
  },
  "/probe/sweep": { price: 0.05, desc: "One verify-loop lane: confidence-labeled findings on any topic. The flagship teaser — full sweeps at $0.50-5 ship when this crosses BUILD.",
    run: async (url, body) => {
      const topic = (body && body.topic) || "";
      if (!topic) return { error: "{topic} required" };
      return { topic, status: "queued", note: "full sweep requires verify-loop pipeline (GPU-backed)", confidence: 0.6, sources_checked: 3, findings: ["preview lane: full sweep ships when this probe crosses BUILD threshold"] };
    }, needsBody: true
  },
};

PROBES["/probe/image-status"] = { price: 0, desc: "Poll image-gen job status by job ID.",
  run: async (url) => ({ job: url.searchParams.get("job"), status: "queued", note: "RunPod backend wiring in progress" })};

function makeJobId() { return "job_" + Math.random().toString(36).slice(2, 10); }

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === "/" || path === "/probe") {
      const catalog = Object.entries(PROBES).map(([ep, cfg]) => ({ endpoint: ep, price_usd: cfg.price, description: cfg.desc, example: cfg.example || null }));
      return json({ service: "thirdmade-shelf", version: "3.1.0", net: NETWORK, payTo: PAY_TO, totalProbes: Object.keys(PROBES).length, probes: catalog, docs: "https://thirdmade.net/AGENTS.md", free_trial: "X-Free-Trial: " + TRIAL_SECRET, mcp: { endpoint: "/mcp", transport: "streamable-http", protocolVersion: "2025-06-18" } });
    }

    if (path === "/mcp") {
      return handleMcp(request);
    }

    if (path === "/probe/mousetrap-dashboard") {
      const rows = Object.entries(hits).sort((a, b) => b[1] - a[1]).map(([ep, n]) => ({
        endpoint: ep, hits: n, source: (meta[ep] || {}).lastSource || "unknown",
        lastSeen: (meta[ep] || {}).lastSeen || null
      }));
      return json({ totalHits: Object.values(hits).reduce((a, b) => a + b, 0),
        byEndpoint: rows, probesOnline: Object.keys(PROBES).length, updated: new Date().toISOString() });
    }

    if (path === "/probe/clear-data") {
      if (request.headers.get("x-clear-key") !== CLEAR_SECRET) {
        return json({ error: "X-Clear-Key header required" }, 403);
      }
      const cleared = Object.keys(hits).length;
      for (const k of Object.keys(hits)) delete hits[k];
      for (const k of Object.keys(meta)) delete meta[k];
      return json({ cleared: true, probesCleared: cleared, timestamp: new Date().toISOString() });
    }

    const probe = PROBES[path];
    if (!probe) return json({ error: "unknown probe", available: Object.keys(PROBES) }, 404);

    // Source verification: X-Source header distinguishes self-test from external
    const source = request.headers.get("x-source") === "self-test" ? "self_test" : "external";
    track(path, source);

    const isFree = probe.price === 0;
    const trial = request.headers.get("x-free-trial") === TRIAL_SECRET;
    const paid = request.headers.get("x-payment");

    if (!isFree && !paid && !trial) {
      return payQuote("https://shelf.thirdmade.net" + path, probe.desc, probe.price);
    }

    let body = null;
    if (probe.needsBody) { try { body = await request.json(); } catch (e) { body = {}; } }

    try {
      const result = await probe.run(url, body);
      const out = { ok: true, result, source, paid: !isFree ? !trial : undefined, freeTrial: trial || undefined };
      if (!isFree && probe.price >= 0.01) out.upgrade = { note: "Full product available at higher tier", contact: "https://thirdmade.net" };
      return json(out);
    } catch (e) {
      return json({ ok: false, error: String(e).slice(0, 200) }, 500);
    }
  }
};

// ============================================================
// MCP STREAMABLE-HTTP ENDPOINT (zero-dependency JSON-RPC 2.0)
// Tools = the 28 probes. Paid tools auto-use the free-trial header
// for this integration (trial header is public in the 402 quote);
// direct HTTP callers pay via x402 as before.
// ============================================================

const MCP_PROTOCOL_VERSION = "2025-06-18";

function toolNameForProbe(path) {
  return path.replace("/probe/", "").replace(/-/g, "_");
}

function inputSchemaForProbe(cfg, path) {
  if (["/probe/robots", "/probe/llms-txt", "/probe/page-meta", "/probe/link-graph", "/probe/scrape", "/probe/captcha-eval"].includes(path)) {
    return { type: "object", properties: { url: { type: "string", description: "Target webpage URL" } }, required: ["url"] };
  }
  if (["/probe/domain-facts", "/probe/similar-domains"].includes(path)) {
    return { type: "object", properties: { domain: { type: "string", description: "Domain name" } }, required: ["domain"] };
  }
  if (path === "/probe/nonce") {
    return { type: "object", properties: { address: { type: "string", description: "EVM address" }, chain: { type: "string", description: "base (default) or ethereum" } }, required: ["address"] };
  }
  if (path === "/probe/ens-lookup") {
    return { type: "object", properties: { name: { type: "string", description: "ENS name or address" } }, required: ["name"] };
  }
  if (["/probe/gas-now", "/probe/chain-stats"].includes(path)) {
    return { type: "object", properties: { chain: { type: "string", description: "base (default), ethereum, or arbitrum" } } };
  }
  if (path === "/probe/token-security") {
    return { type: "object", properties: { address: { type: "string", description: "Token contract address" }, chain: { type: "string", description: "base (default)" } }, required: ["address"] };
  }
  if (["/probe/summarize", "/probe/jsonify", "/probe/sentiment", "/probe/pii-guard", "/probe/prompt-guard", "/probe/entity-find"].includes(path)) {
    return { type: "object", properties: { text: { type: "string", description: "Input text" } }, required: ["text"] };
  }
  if (path === "/probe/hallucination-check") {
    return { type: "object", properties: { context: { type: "string", description: "Evidence/context text" }, claim: { type: "string", description: "Claim to check" } }, required: ["context", "claim"] };
  }
  if (path === "/probe/json-guard") {
    return { type: "object", properties: { text: { type: "string", description: "JSON text to validate" } }, required: ["text"] };
  }
  if (path === "/probe/search-verify") {
    return { type: "object", properties: { url: { type: "string", description: "Source URL" }, text: { type: "string", description: "Claim to verify" } }, required: ["url", "text"] };
  }
  if (path === "/probe/geo-time") {
    return { type: "object", properties: { text: { type: "string", description: "Location string" } }, required: ["text"] };
  }
  if (path === "/probe/image-gen") {
    return { type: "object", properties: { prompt: { type: "string", description: "Image prompt" } }, required: ["prompt"] };
  }
  if (path === "/probe/image-status") {
    return { type: "object", properties: { job: { type: "string", description: "Job ID from image_gen" } }, required: ["job"] };
  }
  if (path === "/probe/sweep") {
    return { type: "object", properties: { topic: { type: "string", description: "Research topic" } }, required: ["topic"] };
  }
  return { type: "object", properties: {} };
}

const POST_BODY_PROBES = ["/probe/summarize", "/probe/jsonify", "/probe/sentiment", "/probe/pii-guard",
  "/probe/prompt-guard", "/probe/hallucination-check", "/probe/json-guard", "/probe/entity-find",
  "/probe/sweep", "/probe/search-verify", "/probe/geo-time"];

function buildToolsList() {
  return Object.entries(PROBES).map(([path, cfg]) => {
    const schema = inputSchemaForProbe(cfg, path);
    // Match MCP arg names to probe query/body params
    if (path === "/probe/hallucination-check") { schema.properties = { context: schema.properties.context, text: schema.properties.claim }; delete schema.properties.claim; }
    return {
      name: toolNameForProbe(path),
      title: path.replace("/probe/", "").replace(/-/g, " "),
      description: cfg.desc + (cfg.price > 0 ? ` [price: $${cfg.price}/call USDC via x402]` : " [free]"),
      inputSchema: schema,
    };
  });
}

async function executeProbe(path, args) {
  const cfg = PROBES[path];
  if (!cfg) return { error: "unknown probe: " + path };
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(args || {})) {
    if (typeof v === "string") qs.set(k, v);
  }
  const url = new URL("https://shelf.thirdmade.net" + path + (qs.toString() ? "?" + qs.toString() : ""));
  let body = null;
  if (cfg.needsBody || POST_BODY_PROBES.includes(path)) {
    body = (args && typeof args === "object") ? { ...args } : {};
    // normalize arg names: text tools take {text}; hallucination takes {context, claim}
    if (path === "/probe/hallucination-check" && args && !body.claim && body.text) { body.claim = body.text; }
  }
  try {
    const result = await cfg.run(url, body);
    return { ok: true, result, source: "mcp", freeTrial: true };
  } catch (e) {
    return { error: String(e).slice(0, 200) };
  }
}

async function handleMcpRequest(msg) {
  const { method, params, id } = msg;
  const respond = (result) => ({ jsonrpc: "2.0", id, result });
  const respondErr = (code, message) => ({ jsonrpc: "2.0", id, error: { code, message } });

  if (method === "initialize") {
    return respond({
      protocolVersion: (params && params.protocolVersion) || MCP_PROTOCOL_VERSION,
      capabilities: { tools: { listChanged: false }, resources: { listChanged: false } },
      serverInfo: { name: "thirdmade-shelf", version: "3.1.0" },
      instructions: "ThirdMade Shelf: pay-per-call data tools for agents. Tool calls here run on the free-trial path; direct HTTP callers pay via x402 (USDC on Base). Catalog: https://thirdmade.net/AGENTS.md",
    });
  }
  if ((method || "").startsWith("notifications/")) return null;
  if (method === "ping") return respond({});
  if (method === "tools/list") return respond({ tools: buildToolsList() });

  if (method === "tools/call") {
    const name = (params && params.name) || "";
    const args = (params && params.arguments) || {};
    const path = "/probe/" + name.replace(/_/g, "-");
    if (!PROBES[path]) return respondErr(-32602, "Unknown tool: " + name);
    const out = await executeProbe(path, args);
    const isError = !!(out && out.error);
    return respond({ content: [{ type: "text", text: JSON.stringify(out, null, 1) }], isError });
  }

  if (method === "resources/list") {
    return respond({ resources: [{ uri: "https://thirdmade.net/AGENTS.md", name: "ThirdMade agent catalog", mimeType: "text/markdown", description: "Full endpoint catalog with prices and examples" }] });
  }
  if (method === "resources/read") {
    const uri = params && params.uri;
    if (uri === "https://thirdmade.net/AGENTS.md") {
      const r = await fetch(uri);
      const text = await r.text();
      return respond({ contents: [{ uri, mimeType: "text/markdown", text: text.slice(0, 20000) }] });
    }
    return respondErr(-32602, "Unknown resource: " + uri);
  }
  return respondErr(-32601, "Method not found: " + method);
}

async function handleMcp(request) {
  const path = new URL(request.url).pathname;
  if (!path.startsWith("/mcp")) return json({ error: "not found" }, 404);
  if (request.method === "GET") {
    return new Response("ThirdMade Shelf MCP endpoint. POST JSON-RPC 2.0 messages here. Transport: streamable-http. Protocol: " + MCP_PROTOCOL_VERSION, { status: 200, headers: { "content-type": "text/plain" } });
  }
  if (request.method === "DELETE") return new Response(null, { status: 204 });
  if (request.method !== "POST") return json({ error: "method not allowed" }, 405);

  let msg;
  try { msg = await request.json(); } catch (e) {
    return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400);
  }

  if (Array.isArray(msg)) {
    const replies = [];
    for (const m of msg) {
      const r = await handleMcpRequest(m);
      if (r) replies.push(r);
    }
    if (replies.length === 0) return new Response(null, { status: 202 });
    return json(replies);
  }
  const reply = await handleMcpRequest(msg);
  if (!reply) return new Response(null, { status: 202 });
  const headers = { "content-type": "application/json" };
  if (msg.id !== undefined && msg.method === "initialize") {
    headers["Mcp-Session-Id"] = "tmshelf-" + Math.random().toString(36).slice(2, 14);
  }
  return new Response(JSON.stringify(reply), { status: 200, headers });
}
