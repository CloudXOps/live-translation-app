# हिंदी ⇄ తెలుగు — Live two-phone translator

One person speaks Hindi on their phone and the other person hears Telugu on theirs, and the other way round. It uses the Claude API (Haiku) for translation and the phone's built-in speech recognition and voice.

## How it works

```
Phone A (Hindi)                    Server (holds API key)                  Phone B (Telugu)
 🎤 speech → Hindi text  ──────▶   Claude: Hindi → Telugu (streaming)  ──▶  Telugu text + 🔊 voice
 Hindi text + 🔊 voice   ◀──────   Claude: Telugu → Hindi (streaming)  ◀──  🎤 speech → Telugu text
```

## Run it on your computer (for testing)

1. Install Node.js 18 or newer.
2. In this folder, run:
   ```bash
   npm install
   export ANTHROPIC_API_KEY=sk-ant-...      # Windows PowerShell: $env:ANTHROPIC_API_KEY="sk-ant-..."
   npm start
   ```
3. Open http://localhost:3000 in Chrome.

Phones only allow the microphone on **https** pages, so to test with two real phones you need to deploy the app (below) or use a tunnel like `ngrok http 3000`.

## Put it online (free tier, about 10 minutes)

These steps use **Render** (render.com). Railway, Fly.io and similar hosts work the same way.

1. Upload this folder to a GitHub repository.
2. On Render, choose **New → Web Service** and pick the repository.
3. Use these settings:
   - Build command: `npm install`
   - Start command: `npm start`
   - Environment variable: `ANTHROPIC_API_KEY` = your key from platform.claude.com
4. Deploy. You'll get a link like `https://your-app.onrender.com`.

Free hosts may go to sleep when unused, so the first load can take about 30 seconds.

## Using it

1. Person 1 opens the link, taps **हिंदी**, and then taps **🔗 Share** to send the room link on WhatsApp.
2. Person 2 opens the shared link and taps **తెలుగు**.
3. Both tap **Start**. When the green dot shows, the other person is connected.
4. Tap the big button once to turn on the mic. Then just talk: **each time you pause, that sentence is translated automatically**. The other phone shows the translation and reads it aloud. Tap 🔊 to hear it again, and tap the big button to turn the mic off.

While a phone is reading a translation aloud, its mic pauses, so it doesn't pick up its own speaker.

## Tips

- **Use Google Chrome**, on Android especially. Speech recognition is most reliable there.
- **Telugu voice:** if Telugu text appears but isn't read aloud, open Android **Settings → Text-to-speech → Google → install voice data → Telugu**. iPhones may not have a Telugu voice.
- **Speak in short sentences.** Speech recognition makes fewer mistakes, and translations arrive faster.
- **Model:** the app uses `claude-haiku-5-5` by default (fast and cheap). To try another model, set the `MODEL` environment variable, for example `claude-sonnet-5-5`.
- **Security:** the API key stays on the server and never reaches the phones. Anyone with the link can use the app, so share it only with the two users.

## Files

- `server.js` — receives the text, asks Claude for the translation, and streams it to the other phone
- `public/index.html` — the phone app (language choice, talk button, messages, voice)
