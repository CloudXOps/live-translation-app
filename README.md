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

## Languages

Each phone picks its own language: **Hindi**, **Telugu** or **Garhwali**. The app translates between whatever the two phones chose (for example Garhwali ⇄ Hindi, or Hindi ⇄ Telugu). Phones have no Garhwali speech recognition or voice, so Garhwali uses the Hindi mic and voice (same Devanagari script). Claude's Garhwali is less polished than its Hindi.

## Using it

1. Each person opens the app link, picks their language and types their name once. The phone remembers both.
2. Tap ▶. The two phones connect automatically, with no room number needed. When the other person is connected, their icon turns green and shows their name.
3. The mic listens for at least 10 seconds, so short pauses don't cut you off.
4. Tap **🎤** and speak. Your words appear on screen in your own language. Check them, then tap **➤** to send. If something was heard wrong, tap **🗑** and speak again, or tap **🎤** again to add more. The other phone shows the translation and reads it aloud. Tap 🔊 to hear it again.

While a phone is reading a translation aloud, its mic pauses, so it doesn't pick up its own speaker.

## Install it like an app (no APK needed)

On each Android phone, open the app link in Chrome, tap **⋮ → Install app** (or **Add to Home screen**), and confirm. The app gets its own home-screen icon and opens full screen like any other app.

To get a real `.apk` file, paste the app link into **pwabuilder.com**, choose **Android → Generate**, and download the APK.

## Language practice (Hindi, Kannada, French)

Pick **Hindi**, **Kannada** or **French** from the title at the top of `/learn`, or open `/learn?lang=fr` to go straight to French. Hindi and Kannada show English letters under each sentence (level: understands and speaks a little); French is set for a complete beginner (English answers are fine) and shows an easy pronunciation guide (e.g. *bohn-ZHOOR*).


Open `/learn` (for example `https://your-app.onrender.com/learn`), or tap **Learn Hindi** on the start screen.

- **Conversation:** chat by voice with a Hindi tutor. It shows a better way to say what you meant, then replies in simple Hindi with English letters. Tap **Show meaning** for the English.
- **Drills:** you get an English sentence, say it in Hindi, and it is checked and scored. **Hint** and **Show answer** help when you're stuck.
- Pick a topic at the top. 🔊 plays the Hindi, and the turtle button plays it slowly.
- Add it to the home screen separately: open `/learn` in Chrome, then **⋮ → Install app**.

## Tips

- **Use Google Chrome**, on Android especially. Speech recognition is most reliable there.
- **Telugu voice:** if Telugu text appears but isn't read aloud, open Android **Settings → Text-to-speech → Google → install voice data → Telugu**. iPhones may not have a Telugu voice.
- **Speak in short sentences.** Speech recognition makes fewer mistakes, and translations arrive faster.
- **Model:** the app uses `claude-haiku-5-5` by default (fast and cheap). To try another model, set the `MODEL` environment variable, for example `claude-sonnet-5-5`.
- **Security:** the API key stays on the server and never reaches the phones. Anyone with the link can use the app, so share it only with the two users.

## Files

- `server.js` — receives the text, asks Claude for the translation, and streams it to the other phone
- `index.html` — the phone app (language choice, talk button, messages, voice)
- `manifest.json`, `sw.js`, `icon-*.png` — let phones install it as an app
