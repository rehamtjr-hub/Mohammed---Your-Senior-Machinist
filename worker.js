// Mohammed v2 — Cloudflare Worker (the middleman that hides the API key)
//
// Setup (Cloudflare dashboard):
//   1. Workers & Pages -> Create -> Worker -> paste this whole file -> Deploy.
//   2. Settings -> Variables and Secrets -> add a SECRET named ANTHROPIC_API_KEY.
//   3. (Recommended) Create a KV namespace, then Settings -> Bindings -> KV -> name it LIMITS.
//      Without it, the per-visitor daily limit is off (the prepaid $ cap still protects you).
//   4. (Optional, for voice) Add a SECRET named ELEVENLABS_API_KEY.
//      Without it, Mohammed answers in text only.
//   5. Speech-to-text for the mic uses Cloudflare Workers AI (binding "AI" in wrangler.toml). No key needed.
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

// Voice (ElevenLabs). Only for questions asked with the microphone.
const VOICE_ID = "nPczCjzI2devNBz1zQrb"; // ElevenLabs voice "Brian" (deep, calm). Change to any voice ID you like.
const VOICE_MODEL = "eleven_flash_v2_5"; // cheapest ElevenLabs model (half a credit per character)
const VOICE_PER_VISITOR_DAILY = 3;       // spoken replies per visitor per day (needs LIMITS)
const VOICE_ALL_DAILY = 15;              // spoken replies for everyone per day (needs LIMITS)
const VOICE_MAX_CHARS = 600;             // never send more than this to ElevenLabs
const STT_MODEL = "@cf/openai/whisper-large-v3-turbo"; // Cloudflare Workers AI speech-to-text
const STT_PER_VISITOR_DAILY = 30;        // mic recordings per visitor per day (needs LIMITS)
const STT_MAX_BYTES = 3000000;           // about a minute of audio
const VOICE_RULES = "VOICE MODE: The user asked this out loud and your answer will be spoken. " +
  "Reply like you're talking at the machine: 2 to 4 short sentences, under 70 words. " +
  "No lists, no bold, no symbols, no tables. Say units in words (inches per minute, surface feet per minute). " +
  "Same honesty and safety rules. If a full answer needs more detail, give the key point and tell them to type the question for the full breakdown.";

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
    if (request.method === "GET" && new URL(request.url).pathname === "/test") {
      // Health check: shows what is set up and whether Claude accepts the key. Never shows the keys.
      const out = { anthropic_key_set: !!env.ANTHROPIC_API_KEY, elevenlabs_key_set: !!env.ELEVENLABS_API_KEY, kv_bound: !!env.LIMITS, ai_bound: !!env.AI };
      try { out.prompt_status = (await fetch(PROMPT_URL)).status; } catch (e) { out.prompt_status = "error"; }
      if (env.ANTHROPIC_API_KEY) {
        out.key_prefix = env.ANTHROPIC_API_KEY.slice(0, 10) + "...";
        try {
          const t = await fetch("https://api.anthropic.com/v1/messages", {
            method: "POST",
            headers: { "content-type": "application/json", "x-api-key": env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01" },
            body: JSON.stringify({ model: MODEL, max_tokens: 5, messages: [{ role: "user", content: "Say OK" }] }),
          });
          const j = await t.json().catch(() => ({}));
          out.claude_status = t.status;
          if (!t.ok) out.claude_error = j.error ? (j.error.type + ": " + String(j.error.message || "").slice(0, 200)) : "unknown";
        } catch (e) { out.claude_status = "network_error"; }
      }
      return reply(out, 200);
    }
    if (request.method === "GET") return reply({ ok: true, name: "Mohammed v2" }, 200);
    if (request.method !== "POST") return reply({ error: "post_only" }, 405);
    if (!okOrigin) return reply({ error: "forbidden" }, 403);

    // Mic audio -> text (Cloudflare Workers AI Whisper)
    if (new URL(request.url).pathname === "/stt") {
      if (!env.AI) return reply({ error: "stt_not_configured" }, 500);
      const day0 = new Date().toISOString().slice(0, 10);
      const ip0 = request.headers.get("CF-Connecting-IP") || "unknown";
      const kStt = `s:${day0}:${ip0}`;
      let nStt = 0;
      if (env.LIMITS) {
        nStt = Number((await env.LIMITS.get(kStt)) || 0);
        if (nStt >= STT_PER_VISITOR_DAILY) return reply({ error: "limit_stt" }, 429);
      }
      const bytes = new Uint8Array(await request.arrayBuffer());
      if (!bytes.length) return reply({ error: "no_audio" }, 400);
      if (bytes.length > STT_MAX_BYTES) return reply({ error: "audio_too_long" }, 413);
      let bin = "";
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
      try {
        const out = await env.AI.run(STT_MODEL, { audio: btoa(bin), language: "en" });
        if (env.LIMITS) ctx.waitUntil(env.LIMITS.put(kStt, String(nStt + 1), { expirationTtl: 172800 }).catch(() => {}));
        return reply({ text: String((out && out.text) || "").trim() }, 200);
      } catch (e) {
        return reply({ error: "stt_failed", detail: String(e && e.message || e).slice(0, 200) }, 502);
      }
    }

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
    const day = new Date().toISOString().slice(0, 10);
    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    if (env.LIMITS) {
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

    // Voice: only when asked with the mic, a key exists, and today's voice quota allows it
    let voice = "off";
    const kVoiceUser = `v:${day}:${ip}`, kVoiceAll = `va:${day}`;
    let nVoiceUser = 0, nVoiceAll = 0;
    if (body.voice === true && env.ELEVENLABS_API_KEY) {
      voice = "on";
      if (env.LIMITS) {
        const [vu, va] = await Promise.all([env.LIMITS.get(kVoiceUser), env.LIMITS.get(kVoiceAll)]);
        nVoiceUser = Number(vu || 0); nVoiceAll = Number(va || 0);
        if (nVoiceUser >= VOICE_PER_VISITOR_DAILY || nVoiceAll >= VOICE_ALL_DAILY) voice = "limit";
      }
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
        max_tokens: voice === "on" ? 300 : MAX_TOKENS,
        system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }]
          .concat(voice === "on" ? [{ type: "text", text: VOICE_RULES }] : []),
        messages: msgs,
      }),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) return reply({ error: "upstream", status: r.status, type: (d.error && d.error.type) || "" }, 502);
    const text = (d.content || []).filter(c => c.type === "text").map(c => c.text).join("\n").trim();
    if (!text) return reply({ error: "empty" }, 502);
    if (voice !== "on") return reply({ text, voice }, 200);

    // Speak it with ElevenLabs
    try {
      const spoken = text.replace(/[*_#`>|]/g, "").slice(0, VOICE_MAX_CHARS);
      const t = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${VOICE_ID}?output_format=mp3_22050_32`, {
        method: "POST",
        headers: { "content-type": "application/json", "xi-api-key": env.ELEVENLABS_API_KEY, "accept": "audio/mpeg" },
        body: JSON.stringify({ text: spoken, model_id: VOICE_MODEL }),
      });
      if (!t.ok) return reply({ text, voice: "error", voice_status: t.status }, 200);
      const bytes = new Uint8Array(await t.arrayBuffer());
      let bin = "";
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
      if (env.LIMITS) {
        ctx.waitUntil(Promise.all([
          env.LIMITS.put(kVoiceUser, String(nVoiceUser + 1), { expirationTtl: 172800 }),
          env.LIMITS.put(kVoiceAll, String(nVoiceAll + 1), { expirationTtl: 172800 }),
        ]).catch(() => {}));
      }
      return reply({ text, voice: "on", audio: btoa(bin) }, 200);
    } catch {
      return reply({ text, voice: "error" }, 200);
    }
  },
};
