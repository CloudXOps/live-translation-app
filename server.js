// Live translator (Hindi, Telugu, Garhwali) — server
// Holds the Claude API key, relays messages between the two phones in a room,
// and streams translations from Claude to the listener as they are generated.

import express from "express";
import { createServer } from "http";
import { WebSocketServer } from "ws";
import Anthropic from "@anthropic-ai/sdk";
import path from "path";
import { fileURLToPath } from "url";
import crypto from "crypto";
import fs from "fs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3000;
const MODEL = process.env.MODEL || "claude-haiku-5-5"; // fast + cheap; good for conversation

if (!process.env.ANTHROPIC_API_KEY) {
  console.warn("⚠️  ANTHROPIC_API_KEY is not set — translations will fail.");
}

const anthropic = new Anthropic(); // reads ANTHROPIC_API_KEY from the environment

const LANGS = {
  hi: { name: "Hindi", script: "Devanagari" },
  te: { name: "Telugu", script: "Telugu" },
  gbm: {
    name: "Garhwali", script: "Devanagari",
    note: "Garhwali (गढ़वाली) is the language of Garhwal, Uttarakhand, written in Devanagari. " +
      "When translating INTO Garhwali, write natural spoken Garhwali, not Hindi (Garhwali words and verb forms, e.g. कख = where, छौं/छ = am/is); " +
      "if unsure of a Garhwali word, use the form most Garhwali speakers would understand. " +
      "When translating FROM Garhwali, note that it reaches you through a Hindi speech recognizer, so it may be spelled like Hindi.",
  },
};

const MAX_TEXT = 1000;     // characters per utterance
const HISTORY_TURNS = 6;   // recent turns sent as context

const app = express();
// Serve only the app's own files (everything sits in one folder for easy upload).
// Works whether the files were uploaded flat or inside a "public" folder.
const PUBLIC_FILES = ["index.html", "learn.html", "manifest.json", "manifest-learn.json", "sw.js", "icon-192.png", "icon-512.png"];
function findFile(name) {
  for (const dir of [__dirname, path.join(__dirname, "public")]) {
    const p = path.join(dir, name);
    if (fs.existsSync(p)) return p;
  }
  return null;
}
app.get(["/", "/index.html"], (_req, res) => {
  const p = findFile("index.html");
  res.set("Cache-Control", "no-cache"); // phones always check for the newest version
  p ? res.sendFile(p) : res.status(500).send("index.html is missing — upload it to the same place as server.js.");
});
app.get("/learn", (_req, res) => {
  const p = findFile("learn.html");
  res.set("Cache-Control", "no-cache");
  p ? res.sendFile(p) : res.status(404).send("learn.html is missing.");
});
app.get("/:file", (req, res, next) => {
  const p = PUBLIC_FILES.includes(req.params.file) && findFile(req.params.file);
  p ? res.sendFile(p) : next();
});
app.get("/health", (_req, res) => res.send("ok"));

// =====================================================================
// Language practice (Hindi, French): tutor conversation + sentence drills (plain HTTP, one user)
// =====================================================================
app.use("/api", express.json({ limit: "32kb" }));

// Light per-IP rate limit so a leaked link can't burn through your credits.
const hits = new Map();
function rateLimited(req) {
  const ip = String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").split(",")[0].trim();
  const now = Date.now();
  const recent = (hits.get(ip) || []).filter((t) => now - t < 60000);
  recent.push(now);
  hits.set(ip, recent);
  return recent.length > 40;
}
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of hits) if (!v.some((t) => now - t < 60000)) hits.delete(k);
}, 60000);

const clip = (x, n) => String(x ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, n);
const TOPICS = ["Everyday chat", "Introduce yourself", "Food & cooking", "Shopping", "Directions & travel", "Family", "Work", "Health"];
// Languages the practice page can teach. Field "hi" in answers always holds the sentence in the
// language being learned; "roman" holds the reading aid (transliteration or pronunciation).
const LEARN = {
  hi: {
    name: "Hindi",
    level: "an English speaker who already knows some Hindi (about A2: basic phrases, simple present and past tense)",
    script: "Devanagari",
    roman: "roman = simple English-letter transliteration as Indians type it in chats (e.g. \"aap kaise hain\"), no diacritics",
    checks: "wrong verb endings or tense, gender agreement (gaya/gayi, accha/acchi), wrong postpositions (ko, se, mein, par), " +
      "word order, aap/tum/tu politeness mismatches, missing words, English words that have a common Hindi word, and unnatural phrasing",
    ignore: "speech-recognition spelling slips, missing punctuation, or chandrabindu/anusvara spelling differences",
    hintEx: "paani = water, chahiye = need",
    replyLen: "1–2 short sentences, common words",
    drillLen: "4–9 words",
  },
  kn: {
    name: "Kannada",
    level: "an English speaker who already knows some Kannada (about A2: understands everyday speech, can say basic phrases)",
    script: "Kannada script",
    roman: "roman = simple English-letter transliteration as people type Kannada in chats (e.g. \"neevu hegiddira\"), no diacritics",
    checks: "verb endings for person, number, gender and tense (bandenu/bandanu/bandaLu, hogtini/hogtidini), case suffixes " +
      "(-ge, -alli, -inda, -annu, -a), neevu/neenu politeness, word order (verb at the end), missing words, " +
      "English words that have a common Kannada word, and unnatural phrasing (prefer natural spoken Kannada as in Bengaluru)",
    ignore: "speech-recognition spelling slips, missing punctuation, or spoken vs written spelling differences (e.g. ide/aite)",
    hintEx: "neeru = water, beku = need",
    replyLen: "1–2 short sentences, common words",
    drillLen: "4–9 words",
  },
  fr: {
    name: "French",
    level: "an English speaker who is a COMPLETE BEGINNER in French: knows no French yet. They may answer in English, or mix English and French",
    beginner: true,
    script: "standard French spelling with correct accents",
    roman: "roman = an easy pronunciation guide for English speakers, syllables separated by hyphens and the stressed syllable in CAPITALS " +
      "(e.g. \"bohn-ZHOOR, kuh-MAHN sah VAH?\"); no IPA",
    checks: "articles and noun gender (le/la/les, un/une), adjective agreement, verb conjugation and tense (passé composé with avoir or être, " +
      "agreement of the past participle with être), tu/vous politeness, prepositions (à, de, en, au, chez), contractions (du, au, j'ai), " +
      "negation (ne … pas), question forms, word order, English words that have a common French word, and unnatural phrasing",
    ignore: "speech-recognition slips, missing punctuation, capital letters, or a missing accent that the recognizer dropped",
    hintEx: "gare = station, où = where",
    replyLen: "ONE very short sentence (3–6 words) with only the most basic words (bonjour, je suis, j'aime, oui, non, merci…)",
    drillLen: "2–5 words, the most basic everyday phrases (greetings, I am…, I like…, numbers, please/thank you, where is…)",
  },
};
const learnLang = (code) => LEARN[code] || LEARN.hi;

// Ask Claude for a structured answer. Claude must "call" a tool whose input matches the
// schema, so the answer always arrives as valid JSON (no broken quotes or cut-off text).
// One automatic retry if anything still goes wrong.
const S = { type: "string" };
const HI_ITEM = { type: "object", properties: { hi: S, roman: S, en: S }, required: ["hi", "roman", "en"] };
const SCHEMAS = {
  tutor: {
    type: "object",
    properties: {
      feedback: {
        type: "object",
        description: "Feedback on the learner's last message. Always filled when the learner said something.",
        properties: {
          status: { type: "string", enum: ["perfect", "minor", "mistakes"] },
          summary: { type: "string", description: "One short, encouraging English sentence about their sentence." },
          corrected: { type: "object", properties: { hi: S, roman: S, en: S }, required: ["hi", "roman", "en"],
            description: "The full natural sentence they meant (their own sentence if perfect), with English meaning." },
          fixes: {
            type: "array", maxItems: 4,
            items: {
              type: "object",
              properties: { wrong: S, right: S, why: { type: "string", description: "Simple English, max 15 words" } },
              required: ["wrong", "right", "why"],
            },
          },
        },
        required: ["status", "summary", "corrected", "fixes"],
      },
      reply: HI_ITEM,
      suggest: { ...HI_ITEM, description: "A short example answer the learner could say next, in the language being learned." },
      words: { type: "array", items: HI_ITEM, maxItems: 2 },
    },
    required: ["feedback", "reply", "suggest", "words"],
  },
  drillNext: {
    type: "object",
    properties: { en: S, hi: S, roman: S, hint: S },
    required: ["en", "hi", "roman", "hint"],
  },
  drillCheck: {
    type: "object",
    properties: {
      verdict: { type: "string", enum: ["correct", "close", "wrong"] },
      better: { type: "object", properties: { hi: S, roman: S }, required: ["hi", "roman"] },
      note: S,
    },
    required: ["verdict", "better", "note"],
  },
};

async function askJSON(system, messages, maxTokens, schemaName) {
  const tool = { name: "answer", description: "Return your answer.", input_schema: SCHEMAS[schemaName] };
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const msg = await anthropic.messages.create({
        model: MODEL,
        max_tokens: maxTokens,
        system: system + "\nGive your answer by calling the answer tool.",
        messages,
        tools: [tool],
        tool_choice: { type: "tool", name: "answer" },
      });
      const use = msg.content.find((b) => b.type === "tool_use");
      if (use && use.input && typeof use.input === "object") return use.input;
      // Fallback: JSON in plain text.
      const text = msg.content.filter((b) => b.type === "text").map((b) => b.text).join("");
      const a = text.indexOf("{"), b = text.lastIndexOf("}");
      if (a >= 0 && b > a) return JSON.parse(text.slice(a, b + 1));
      throw new Error("no structured answer");
    } catch (err) {
      lastErr = err;
      if (err?.status && err.status !== 529 && err.status !== 500) break; // auth, credits, etc.: don't retry
    }
  }
  if (lastErr && !lastErr.status) {
    const e = new Error("The tutor's reply came out garbled. Please tap send again.");
    throw e;
  }
  throw lastErr;
}

function apiHandler(fn) {
  return async (req, res) => {
    if (rateLimited(req)) return res.status(429).json({ error: "Too many requests. Wait a minute and try again." });
    try {
      res.json(await fn(req.body || {}));
    } catch (err) {
      console.error("Learn API failed:", err?.status || "", err?.message || err);
      res.status(500).json({ error: explainError(err) });
    }
  };
}

// Conversation with a tutor. Body: { topic, history: [{role:"assistant"|"user", text}], text }
app.post("/api/tutor", apiHandler(async (body) => {
  const L = learnLang(body.lang);
  const topic = TOPICS.includes(body.topic) ? body.topic : TOPICS[0];
  let history = Array.isArray(body.history) ? body.history : [];
  history = history
    .filter((h) => h && (h.role === "user" || h.role === "assistant"))
    .map((h) => ({ role: h.role, content: clip(h.text, 600) }))
    .filter((h) => h.content);
  // Keep the last turns, starting on a tutor turn so roles alternate after the opening line.
  if (history.length > 15) history = history.slice(history.length - 15);
  while (history.length && history[0].role !== "assistant") history.shift();
  const text = clip(body.text, 600);

  const system =
    `You are a warm, patient ${L.name} tutor having a spoken conversation with ${L.level}. Topic: ${topic}.\n` +
    `The learner's words come from speech recognition, so they may contain recognition slips or English words.\n` +
    `Your main job is to TEACH. Every turn:\n` +
    `1. feedback: check the learner's last message carefully, like a good teacher.\n` +
    `   - Look for: ${L.checks}.\n` +
    `   - Do NOT count ${L.ignore} as mistakes.\n` +
    `   - status: "perfect" (natural and correct), "minor" (understandable, small slip or more natural option), "mistakes" (grammar errors).\n` +
    `   - fixes: one entry per mistake: wrong = the learner's words, right = the corrected words (${L.script}, then the roman reading aid in brackets), why = simple English reason. Empty list if perfect.\n` +
    `   - corrected: the full natural sentence they meant, with English meaning.\n` +
    `   - summary: one short encouraging English sentence (e.g. "Great sentence!" or "Nearly — just one verb ending to fix.").\n` +
    `   On the very first turn (no learner message yet) use status "perfect", empty fixes, and empty strings.\n` +
    (L.beginner
      ? `   - If they answered in English (or partly in English), that is fine: status "minor", summary like "Here's how to say that in ${L.name}", ` +
        `put the ${L.name} version in corrected, and in fixes show English words → ${L.name} words.\n`
      : "") +
    `2. reply: answer naturally in simple everyday ${L.name}: ${L.replyLen}, then one easy question to keep them talking. ` +
    `If they made a mistake, you may naturally reuse the correct form in your reply.\n` +
    `3. suggest: one short, natural example answer to your question that the learner could say next (at their level).\n` +
    `4. words: 0 to 2 useful words from your reply, each {hi, roman, en}.\n` +
    `In every field named "hi", write ${L.name} in ${L.script}.\n` +
    L.roman + ".";

  const messages = [{ role: "user", content: "(Start the conversation: greet me and ask a simple question about the topic.)" }];
  for (const h of history) messages.push(h);
  if (text) messages.push({ role: "user", content: text });
  else if (messages.length > 1) messages.push({ role: "user", content: "(I didn't say anything. Ask me again more simply.)" });
  // Roles must alternate: merge any accidental repeats.
  const merged = [];
  for (const m of messages) {
    const last = merged[merged.length - 1];
    if (last && last.role === m.role) last.content += "\n" + m.content;
    else merged.push({ ...m });
  }
  const out = await askJSON(system, merged, 1500, "tutor");
  if (!text) out.feedback = null; // first turn: nothing to give feedback on
  return out;
}));

// Next drill sentence. Body: { topic, previous: ["english sentence", ...] }
app.post("/api/drill/next", apiHandler(async (body) => {
  const L = learnLang(body.lang);
  const topic = TOPICS.includes(body.topic) ? body.topic : TOPICS[0];
  const previous = (Array.isArray(body.previous) ? body.previous : []).slice(-15).map((p) => clip(p, 120));
  const system =
    `You create speaking drills for ${L.level}. Topic: ${topic}.\n` +
    `Give ONE everyday English sentence (${L.drillLen}) that is useful in real life, and its most natural spoken ${L.name}.\n` +
    `${L.beginner ? "Keep it very simple and build up slowly; present tense only." : "Vary grammar (questions, past tense, polite requests, negatives)."} Do not repeat or closely copy these: ${JSON.stringify(previous)}.\n` +
    `Fields: en, hi (the ${L.name} sentence in ${L.script}), roman, hint (1–3 key ${L.name} words with meanings, e.g. ${L.hintEx}).\n` +
    L.roman + ".";
  return askJSON(system, [{ role: "user", content: "Next sentence, please." }], 500, "drillNext");
}));

// Check a drill answer. Body: { en, hi, said }
app.post("/api/drill/check", apiHandler(async (body) => {
  const L = learnLang(body.lang);
  const en = clip(body.en, 200), hi = clip(body.hi, 200), said = clip(body.said, 400);
  if (!said) return { verdict: "wrong", better: { hi, roman: "" }, note: "I didn't hear anything. Tap the mic and try again." };
  const system =
    `You check spoken ${L.name} answers from ${L.level}. Be encouraging and fair.\n` +
    `The answer came through speech recognition: ignore spelling slips, punctuation and small recognition errors.\n` +
    `Accept any natural ${L.name} with the same meaning, not only the model answer.\n` +
    `Check especially: ${L.checks}. Do not count ${L.ignore}.\n` +
    `verdict: "correct" (right meaning, natural grammar), "close" (meaning clear but a small grammar or word mistake), "wrong" (meaning not conveyed).\n` +
    `better: the best correct version, staying as close as possible to what the learner said.\n` +
    `Fields: verdict, better {hi: ${L.name} in ${L.script}, roman}, note (max 25 English words: what was good, and the one thing to fix).\n` +
    L.roman + ".";
  const content = `English: ${en}\nModel ${L.name} answer: ${hi}\nLearner said: ${said}`;
  return askJSON(system, [{ role: "user", content }], 600, "drillCheck");
}));

const server = createServer(app);
const wss = new WebSocketServer({ server });

// roomCode -> { clients: Set<ws>, history: [{lang, text}] }
const rooms = new Map();

function send(ws, obj) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
}

function partnersOf(ws) {
  const room = rooms.get(ws.room);
  if (!room) return [];
  return [...room.clients].filter((c) => c !== ws);
}

function broadcastPresence(roomCode) {
  const room = rooms.get(roomCode);
  if (!room) return;
  for (const c of room.clients) {
    const partner = [...room.clients].find((o) => o !== c);
    send(c, { type: "presence", partnerOnline: !!partner, partnerName: partner?.name || "" });
  }
}

function buildSystemPrompt(src, tgt) {
  const notes = [LANGS[src].note, LANGS[tgt].note].filter(Boolean).filter((n, i, a) => a.indexOf(n) === i);
  return (
    `You are a live interpreter between two people talking on their phones. ` +
    `One speaks only ${LANGS[src].name}, the other speaks only ${LANGS[tgt].name}.\n` +
    (notes.length ? notes.join("\n") + "\n" : "") + `\n` +
    `Translate the speaker's message from ${LANGS[src].name} into natural, everyday spoken ` +
    `${LANGS[tgt].name}, written in ${LANGS[tgt].script} script.\n` +
    `- Translate the meaning, tone and politeness level — not word for word.\n` +
    `- The text comes from speech recognition, so it may have mistakes or no punctuation. ` +
    `Infer the most likely intended meaning.\n` +
    `- Keep people's names and place names as they are (written in ${LANGS[tgt].script} script).\n` +
    `- Output ONLY the translation. No notes, quotes, explanations or transliteration.`
  );
}

function buildUserContent(history, text) {
  let content = "";
  if (history.length) {
    content += "Recent conversation, for context only (do not translate this part):\n";
    for (const h of history) content += `[${LANGS[h.lang].name}] ${h.text}\n`;
    content += "\n";
  }
  content += `Translate this message:\n${text}`;
  return content;
}

// A short, plain reason for the person setting the app up (shown small under the ⚠).
function explainError(err) {
  const status = err?.status;
  const msg = String(err?.error?.error?.message || err?.message || err || "").slice(0, 160);
  if (!process.env.ANTHROPIC_API_KEY) return "API key missing: add ANTHROPIC_API_KEY on Render.";
  if (status === 401) return "API key not accepted (401). Check ANTHROPIC_API_KEY on Render.";
  if (status === 403) return "API key not allowed (403): " + msg;
  if (status === 404) return "Model not found (404): " + msg;
  if (status === 429) return "Rate limit (429). Wait a moment and try again.";
  if (status === 400 && /credit/i.test(msg)) return "No API credits left: add credits at platform.claude.com → Billing.";
  if (status === 529 || status === 503) return "Claude is busy. Try again.";
  return (status ? status + ": " : "") + msg;
}

async function handleSpeech(ws, rawText) {
  const room = rooms.get(ws.room);
  if (!room) return;

  const text = String(rawText || "").trim().slice(0, MAX_TEXT);
  if (!text) return;

  const src = ws.lang;
  const id = crypto.randomUUID();
  const listeners = partnersOf(ws);

  send(ws, { type: "sent", id, text });

  if (listeners.length === 0) {
    send(ws, { type: "error", id, code: "no_partner" });
    return;
  }

  for (const l of listeners) send(l, { type: "incoming_start", id });

  const history = room.history.slice(-HISTORY_TURNS);

  try {
    // Each listener hears the message in their own language (same language: passed through as is).
    for (const tgt of [...new Set(listeners.map((l) => l.lang))]) {
      const group = listeners.filter((l) => l.lang === tgt);
      if (tgt === src) {
        for (const l of group) send(l, { type: "done", id, text });
        continue;
      }
      let translation = "";
      const stream = anthropic.messages.stream({
        model: MODEL,
        max_tokens: 400,
        system: buildSystemPrompt(src, tgt),
        messages: [{ role: "user", content: buildUserContent(history, text) }],
      });
      stream.on("text", (chunk) => {
        translation += chunk;
        for (const l of group) send(l, { type: "chunk", id, text: chunk });
      });
      await stream.finalMessage();
      for (const l of group) send(l, { type: "done", id, text: translation.trim() });
    }
    send(ws, { type: "delivered", id });

    room.history.push({ lang: src, text });
    if (room.history.length > HISTORY_TURNS * 2) room.history.splice(0, room.history.length - HISTORY_TURNS);
  } catch (err) {
    console.error("Translation failed:", err?.status || "", err?.message || err);
    const detail = explainError(err);
    for (const l of listeners) send(l, { type: "error", id, code: "translate_failed", detail });
    send(ws, { type: "error", id, code: "translate_failed", detail });
  }
}

wss.on("connection", (ws) => {
  ws.isAlive = true;
  ws.on("pong", () => (ws.isAlive = true));

  ws.on("message", async (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }

    if (msg.type === "join") {
      // Everyone joins one shared conversation, whatever link or app version they opened.
      // (Set SEPARATE_ROOMS=1 on Render to honour ?room=… links instead.)
      const code = process.env.SEPARATE_ROOMS
        ? String(msg.room || "").replace(/[^0-9A-Za-z]/g, "").slice(0, 12) || "main"
        : "main";
      const lang = LANGS[msg.lang] ? msg.lang : null;
      const name = String(msg.name || "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, 24);
      if (!code || !lang) return send(ws, { type: "error", code: "bad_join" });

      if (!rooms.has(code)) rooms.set(code, { clients: new Set(), history: [] });
      const room = rooms.get(code);

      // Same person reopening the app (or a dropped connection): replace the old connection.
      if (name) {
        for (const c of room.clients) {
          if (c !== ws && c.name && c.name.toLowerCase() === name.toLowerCase()) {
            room.clients.delete(c);
            c.room = null;
            c.terminate();
          }
        }
      }

      if (room.clients.size >= 2 && !room.clients.has(ws)) {
        return send(ws, { type: "error", code: "room_full" });
      }

      ws.room = code;
      ws.lang = lang;
      ws.name = name;
      room.clients.add(ws);
      send(ws, { type: "joined", room: code });
      broadcastPresence(code);
      return;
    }

    if (msg.type === "speech" && ws.room) {
      await handleSpeech(ws, msg.text);
    }
  });

  ws.on("close", () => {
    const room = rooms.get(ws.room);
    if (!room) return;
    room.clients.delete(ws);
    if (room.clients.size === 0) rooms.delete(ws.room);
    else broadcastPresence(ws.room);
  });
});

// Keep connections alive on hosts that drop idle sockets, and clean up dead ones.
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) {
      ws.terminate();
      continue;
    }
    ws.isAlive = false;
    ws.ping();
  }
}, 25000);

server.listen(PORT, () => {
  console.log(`Translator running on http://localhost:${PORT}  (model: ${MODEL})`);
});
