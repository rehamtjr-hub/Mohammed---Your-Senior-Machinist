// Mohammed v2 — Cloudflare Worker (the middleman that hides the API key)
//
// Setup (Cloudflare dashboard):
//   1. Workers & Pages -> Create -> Worker -> paste this whole file -> Deploy.
//   2. Settings -> Variables and Secrets -> add a SECRET named ANTHROPIC_API_KEY.
//   3. (Recommended) Create a KV namespace, then Settings -> Bindings -> KV -> name it LIMITS.
//      Without it, the per-visitor daily limit is off (the prepaid $ cap still protects you).
//
// The prompt is read from GitHub Pages, so updating mohammed-prompt.md in the repo
// updates Mohammed without touching this Worker (takes up to 10 minutes).

const PROMPT_URL = "https://rehamtjr-hub.github.io/Mohammed---Your-Senior-Machinist/mohammed-prompt.md";
const ALLOWED_ORIGINS = ["https://rehamtjr-hub.github.io"];
const MODEL = "claude-haiku-5-5";
const MAX_TOKENS = 1000;      // longest answer
const MAX_CHARS = 1200;       // longest question
const MAX_TURNS = 10;         // messages of history sent
const PER_VISITOR_DAILY = 20; // questions per visitor per day (needs LIMITS)
const ALL_DAILY = 400;        // questions for everyone per day (needs LIMITS)

export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get("Origin") || "";
    const okOrigin = ALLOWED_ORIGINS.includes(origin);
    const cors = {
      "Access-Control-Allow-Origin": okOrigin ? origin : ALLOWED_ORIGINS[0],
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "content-type",
      "Vary": "Origin",
    };
    const reply = (obj, status) =>
      new Response(JSON.stringify(obj), { status, headers: { ...cors, "content-type": "application/json" } });

    if (request.method === "OPTIONS") return new Response(null, { headers: cors });
    if (request.method === "GET") return reply({ ok: true, name: "Mohammed v2" }, 200);
    if (request.method !== "POST") return reply({ error: "post_only" }, 405);
    if (!okOrigin) return reply({ error: "forbidden" }, 403);
    if (!env.ANTHROPIC_API_KEY) return reply({ error: "not_configured" }, 500);

    // Clean the conversation
    let body;
    try { body = await request.json(); } catch { return reply({ error: "bad_json" }, 400); }
    let msgs = (Array.isArray(body.messages) ? body.messages : [])
      .filter(m => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string" && m.content.trim())
      .map(m => ({ role: m.role, content: m.content.slice(0, m.role === "user" ? MAX_CHARS : 6000) }))
      .slice(-MAX_TURNS);
    while (msgs.length && msgs[0].role !== "user") msgs.shift();
    if (!msgs.length || msgs[msgs.length - 1].role !== "user") return reply({ error: "bad_messages" }, 400);
    for (let i = 1; i < msgs.length; i++) {
      if (msgs[i].role === msgs[i - 1].role) return reply({ error: "bad_messages" }, 400);
    }

    // Daily limits (only if the LIMITS KV binding exists)
    if (env.LIMITS) {
      const day = new Date().toISOString().slice(0, 10);
      const ip = request.headers.get("CF-Connecting-IP") || "unknown";
      const kUser = `u:${day}:${ip}`, kAll = `a:${day}`;
      const [u, a] = await Promise.all([env.LIMITS.get(kUser), env.LIMITS.get(kAll)]);
      const nUser = Number(u || 0), nAll = Number(a || 0);
      if (nUser >= PER_VISITOR_DAILY) return reply({ error: "limit_user" }, 429);
      if (nAll >= ALL_DAILY) return reply({ error: "limit_global" }, 429);
      ctx.waitUntil(Promise.all([
        env.LIMITS.put(kUser, String(nUser + 1), { expirationTtl: 172800 }),
        env.LIMITS.put(kAll, String(nAll + 1), { expirationTtl: 172800 }),
      ]).catch(() => {}));
    }

    // Mohammed's prompt from GitHub Pages (cached 10 minutes)
    let system;
    try {
      const p = await fetch(PROMPT_URL, { cf: { cacheTtl: 600, cacheEverything: true } });
      if (!p.ok) throw new Error("prompt " + p.status);
      system = await p.text();
    } catch {
      return reply({ error: "prompt_unavailable" }, 502);
    }

    // Ask Claude (prompt caching on the long system prompt keeps it cheap)
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": env.ANTHROPIC_API_KEY,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: MAX_TOKENS,
        system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
        messages: msgs,
      }),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) return reply({ error: "upstream", status: r.status, type: (d.error && d.error.type) || "" }, 502);
    const text = (d.content || []).filter(c => c.type === "text").map(c => c.text).join("\n").trim();
    if (!text) return reply({ error: "empty" }, 502);
    return reply({ text }, 200);
  },
};
