# Live Captions

Live Captions is a static web app. It shows live microphone speech as large captions. [TinyASR](https://huggingface.co/TelegramMessenger/TinyASR) recognizes the speech locally in the browser. It runs on WebAssembly on the CPU, with one thread. The app uses no inference server.

Use it on a laptop display or a projector during a conversation, a meeting, or a presentation.

**Live app:** <https://maehr.github.io/simple-live-caption/>
## Features

- English, German, French, Spanish, Italian, and Portuguese. The app detects the language after **Start**, or you select it in the **Language** menu.
- The status shows the language, for example **Listening: German**.
- Streaming recognition. Text appears while the speaker talks.
- Provisional text is dimmed. Provisional text can change. Final text does not change.
- Optional translation to English. The English text appears below the original text.
- Normal view: status, Start/Stop, transcript, Copy, Download TXT, Clear.
- Fullscreen captions: the last 3–5 lines, white text on near-black, font size controls. With a translation, two lines for each language.
- Audio and transcript text stay on the device. The app stores no audio.
- After the first download, the browser keeps the model. Later launches load it from the cache.

## Requirements

- A current desktop Chrome or Edge. WebGPU is not necessary.
- The app must be served over HTTPS or from `localhost`.
- About 75 MB of browser storage for the model cache.
- For the translation: desktop Chrome 138 or later, or Edge 148 or later. Other browsers do not show the switch.

## Run and build

Use Node.js 22.12 or later.

```bash
npm ci
npm run dev        # development server on http://localhost:5173
npm run build      # type check, then build to dist/
npm run preview    # serve dist/ on http://localhost:4173
npm test           # self-checks for transcript and speech event helpers
```

### Static hosting

`dist/` is a static site. It needs no special response headers.

To serve the app under a sub-path, set `BASE_PATH` when you build:

```bash
BASE_PATH=/simple-live-caption/ npm run build
```

The `Deploy` workflow builds the app this way and publishes it to GitHub Pages on each push to `main`.

## Use

1. Open the app.
2. On the first launch, click **Download model (70 MB)**. A progress bar shows the download.
3. Wait for the status **Ready**.
4. Click **Start**.
5. Allow the microphone.
6. Speak. The status shows **Listening: detecting language…**.
7. About 3 s after you begin to speak, the status shows the language, and the first text appears. The text includes the speech from before the detection.

Other controls:

- **Fullscreen captions** opens the large view. Press Escape or **Exit** to go back. Recognition continues.
- **Stop** releases the microphone. The transcript stays. **Start** adds new text. With **Auto**, it detects the language again.
- **Copy** and **Download TXT** give the full transcript.
- **Clear** deletes the transcript. During a recording, the language stays.

### Select the language

If the app detects the wrong language, select the correct one in the **Language** menu. You can do this before or during a recording.

- **Auto** detects the language. This is the default.
- A selected language turns off the detection. The browser keeps your selection for later visits.
- During a recording, the new language applies to the speech after the change. The earlier final text stays as it is.
- Change the language in a pause between sentences. If you change it during a sentence, the rest of that sentence can be missing. Dimmed text can also disappear.
- To detect the language again during a recording, select a language and then **Auto**. If a language is already selected, select **Auto**.
- The menu is not visible in fullscreen. Select the language in the normal view.

### Translate to English

1. Turn on **Translate to English**. You can do this before or during a recording.
2. If the app shows **Download … translation**, click it. The browser downloads the language pack one time.

- The app translates each sentence when its text is final. It does not translate provisional text.
- If a language pack is missing, only the sentences in that language wait.
- The switch is off after each page load.
- English speech is not translated.
- With the switch on, **Copy** and **Download TXT** give the original text and then the English text.
- If a sentence cannot be translated, the app shows a message and the original sentence. The captions continue.

The browser supplies the translator and its language packs. The app sends no text to a translation service. Microsoft states that the text never leaves the device in Edge. The web specification does not guarantee local translation.

### Stop before the detection

With **Auto**, if you click **Stop** before the detection, the app detects the language from the available audio. Audio without speech gives no text. Before the detection, the app keeps the newest 10 s of silence, or 30 s if there was some speech.

## Model and sources

| Item | Value |
| --- | --- |
| Models | [TelegramMessenger/TinyASR](https://huggingface.co/TelegramMessenger/TinyASR), revision `688bb321efd4609a4ff1378647faba0a6ce4e48e` |
| English, Spanish, Italian, and Portuguese | `en-es-it-pt.tzf.gz`, 32,201,841 bytes |
| German and French | `fr-de.tzf.gz`, 32,274,593 bytes |
| Voice activity detection | `silero_vad.onnx.gz`, 1,936,861 bytes |
| Language detection | `tinylid.bin.gz`, 3,877,996 bytes |
| Total model download | 70,291,291 bytes |
| Translation | [Translator API](https://developer.chrome.com/docs/ai/translator-api) of the browser. The browser supplies and updates the language packs. |
| Runtime | `src/vendor/tinyasr.wasm`, 885,977 bytes. Copy of `web/tinyasr.wasm` from [dkaraush/tinyasr](https://github.com/dkaraush/tinyasr), commit `82df8aaa266baacd80f54f80459028dd24e55b31` |
| Runtime SHA-256 | `feaf674f85b66ff80243397f3c10f103d5eef92ffae277490601ea45af2eb0e7` |
| Microphone capture code | In `src/main.ts`. From [People-11/Nemotron_Web](https://github.com/People-11/Nemotron_Web), commit `5b37ff1d9fb021db6d9db2ec3a4768e5ee6310e0` (MIT) |

### Licenses

- This project: AGPL-3.0-only (`LICENSE`). If you run a changed version as a public service, offer its source code to its users.
- TinyASR: Apache-2.0 (`public/LICENSE.Apache-2.0.txt`).
- Silero VAD: MIT.
- Nemotron_Web code: © 2026 People-11 (MIT). Its permission notice must stay with the code.
- Third-party notices: `public/THIRD_PARTY_NOTICES.txt`. They ship with the app.

## Test results

The browser tests use Playwright with Chrome. A fake microphone plays WAV files made with macOS `say`. The audio script needs `ffmpeg`.

```bash
scripts/e2e/make-audio.sh
npm run build && npm run preview   # in a second terminal
node scripts/e2e/run.mjs lang --wav scripts/e2e/audio/de.wav
node scripts/e2e/run.mjs session   # also: offline, relaunch, denied, earlystop, switch, language, missingpack, notranslator, soak --minutes 60
node scripts/e2e/run.mjs translate --wav scripts/e2e/audio/de.wav
```

The `lang` test gets the expected language from the WAV file name, for example `de.wav`. The `silence` test needs `--wav` with 15 s of silence before the German clip.

Tested configuration: MacBook Pro, Apple M5 Pro, 48 GB RAM, macOS 26.7.3, Google Chrome. All speech is synthetic, with one clip for each language.

| Test | Result |
| --- | --- |
| Language detection, EN / DE / FR / ES / IT / PT | Correct for all six clips. No first words are lost. The model writes "Norgen" for "Morgen" in the German clip, also with a fixed language. |
| Time from speech start to the first caption | 2.7–2.9 s. The app detects the language in this time. |
| Detection threshold, 234 start points in the clips, in Node.js | 1.5 s of speech: one error (Portuguese detected as Spanish). 1 s: seven errors. 3 s: no error. |
| Session: restart, copy, export, fullscreen, clear | Pass |
| Offline after load, relaunch from cache, denied microphone | Pass |
| 15 s of silence before speech, Stop before the detection | Pass |
| German and then English in one session | Pass |
| Selected language: Clear, reload, change before the detection, change from English to German during a recording, back to Auto | Pass |
| Translation of the DE / FR / ES / IT / PT clips: download, second recording, reload without network, Clear, error | Pass |
| Time from a final sentence to its English text | Less than 50 ms, with the translator loaded. Sampled every 10 ms. |
| Largest audio backlog, translation off / on | 400–800 ms / 400–800 ms |
| Browser without the Translator API | The switch is hidden. The captions work. |
| Sub-path on a static server without COOP/COEP headers | Pass |
| Memory of the browser tab process, model loaded / during a recording | 608 MB / 635 MB, measured with the earlier English model and without translation |

## Known limitations

- With **Auto**, the app detects the language one time for each recording. Another language later in the recording can give wrong text or no text. Select that language in the **Language** menu.
- Only English, German, French, Spanish, Italian, and Portuguese are available. The app shows other speech as one of these languages.
- The translation follows the recognized text, so recognition errors also change the English text.
- The button for a language pack is not visible in fullscreen. Download the pack in the normal view.
- Not tested: the translation in Edge.
- Swiss German and code-switching are not claimed.
- TinyASR sometimes drops or changes a word at the start of a sentence.
- With **Auto**, the first text appears about 3 s after the speaker begins. The detection needs 1.5 s of speech.
- If recognition falls more than 4 s behind live audio, capture stops with an error. The transcript stays.
- Recognition uses about 40% of the time of the audio on an Apple M5 Pro. A computer that is more than two times slower can reach this limit.
- The browser must give a 16 kHz `AudioContext`. Chrome and Edge do this.
- A cold launch without network is not supported. The page itself is not cached for offline use.
- Clearing site data removes the model. The next launch downloads it again.
- Not tested: real speakers, slower computers, noise, a 60-minute run, Firefox, and Safari.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md). Report security problems as described in [SECURITY.md](SECURITY.md). Changes are recorded in [CHANGELOG.md](CHANGELOG.md).

## License

AGPL-3.0-only. See [LICENSE](LICENSE). Third-party notices, including the model licenses, are in [public/THIRD_PARTY_NOTICES.txt](public/THIRD_PARTY_NOTICES.txt).
