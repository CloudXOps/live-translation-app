// Hindi <-> Telugu live translator — server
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
};
const OTHER = { hi: "te", te: "hi" };

const MAX_TEXT = 1000;     // characters per utterance
const HISTORY_TURNS = 6;   // recent turns sent as context

const app = express();
// Serve only the app's own files (everything sits in one folder for easy upload).
// Works whether the files were uploaded flat or inside a "public" folder.
const PUBLIC_FILES = ["index.html", "manifest.json", "sw.js", "icon-192.png", "icon-512.png"];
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
app.get("/:file", (req, res, next) => {
  const p = PUBLIC_FILES.includes(req.params.file) && findFile(req.params.file);
  p ? res.sendFile(p) : next();
});
app.get("/health", (_req, res) => res.send("ok"));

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
  return (
    `You are a live interpreter between two people talking on their phones. ` +
    `One speaks only Hindi, the other speaks only Telugu.\n\n` +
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
  const tgt = OTHER[src];
  const id = crypto.randomUUID();
  const listeners = partnersOf(ws);

  send(ws, { type: "sent", id, text });

  if (listeners.length === 0) {
    send(ws, { type: "error", id, code: "no_partner" });
    return;
  }

  for (const l of listeners) send(l, { type: "incoming_start", id });

  const history = room.history.slice(-HISTORY_TURNS);
  let translation = "";

  try {
    const stream = anthropic.messages.stream({
      model: MODEL,
      max_tokens: 400,
      system: buildSystemPrompt(src, tgt),
      messages: [{ role: "user", content: buildUserContent(history, text) }],
    });

    stream.on("text", (chunk) => {
      translation += chunk;
      for (const l of listeners) send(l, { type: "chunk", id, text: chunk });
    });

    await stream.finalMessage();
    translation = translation.trim();

    for (const l of listeners) send(l, { type: "done", id, text: translation });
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
