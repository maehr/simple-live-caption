# Live Captions

Live Captions is a static web app. It shows live microphone speech as large captions. Speech recognition runs locally in the browser. Nemotron uses WebGPU. The app uses no inference server.

Use it on a laptop display or a projector during a conversation, a meeting, or a presentation.

**Live app:** <https://maehr.github.io/simple-live-caption/> · **Specification:** [#1](https://github.com/maehr/simple-live-caption/issues/1)

## Features

- One multilingual model for English, German, and French. The model detects the language itself.
- Streaming recognition. Text appears while the speaker talks.
- Normal view: model status, Start/Stop, transcript, Copy, Download TXT, Clear.
- Fullscreen captions: the last 3–5 lines, white text on near-black, font size controls.
- Audio and transcript text stay on the device. The app stores no audio.
- After the first download, the browser keeps the model. Later launches load it from the cache.

## Requirements

- A desktop Chromium browser (Chrome or Edge). Nemotron also needs WebGPU.
- The app must be served over HTTPS or from `localhost`.
- About 800 MB of free browser storage for the model cache.

For Nemotron, WebGPU is required. Nemotron does not support a CPU (WASM) backend. If WebGPU is not available, Nemotron shows an error. TinyASR needs no WebGPU.

## Run and build

Use Node.js 20.19 or later.

```bash
npm ci
npm run dev        # development server on http://localhost:5173
npm run build      # type check, then build to dist/
npm run preview    # serve dist/ on http://localhost:4173
npm test           # self-checks for feature extraction and transcript helpers
```

### Static hosting

`dist/` is a static site. It needs no special response headers, because ONNX Runtime uses one WASM thread. The dev and preview servers still send COOP/COEP headers.

To serve the app under a sub-path, set `BASE_PATH` when you build:

```bash
BASE_PATH=/simple-live-caption/ npm run build
```

The `Deploy` workflow builds the app this way and publishes it to GitHub Pages on each push to `main`.

## Use

1. Open the app. On the first launch, click **Download model (791 MB)**. A progress bar shows the download.
2. Wait for the status **Ready**.
3. Click **Start**. Allow the microphone.
4. Click **Fullscreen captions** for the large view. Press Escape or **Exit** to go back. Recognition continues.
5. Click **Stop** to release the microphone. The transcript stays. **Start** adds new text to the end.
6. Use **Copy** or **Download TXT** for the full transcript. **Clear** deletes the transcript.

## Model and sources

| Item | Value |
| --- | --- |
| Model | NVIDIA Nemotron 3.5 ASR Streaming 0.6B, INT4 ONNX conversion |
| Model files | [`onnx-community/nemotron-3.5-asr-streaming-0.6b-onnx-int4`](https://huggingface.co/onnx-community/nemotron-3.5-asr-streaming-0.6b-onnx-int4), revision `8364d9e2dd9da23789b480bdbba9e423717e42ee` |
| Required model download | 791,030,625 bytes: `encoder.onnx` + `.data`, `decoder.onnx` + `.data`, `joint.onnx.data`, `tokenizer.json` |
| Local model file | `public/joint-argmax.onnx` (2,158 bytes, from upstream) |
| App code | Vendored from [People-11/Nemotron_Web](https://github.com/People-11/Nemotron_Web), commit `5b37ff1d9fb021db6d9db2ec3a4768e5ee6310e0` |
| Runtime | `onnxruntime-web` 1.27.0, WebGPU execution provider. The WASM runtime (24 MB) is bundled in `dist/`. |
| Language mode | `lang_id = 101` (model auto mode). The app removes the language tags (for example `<de-DE>`) from the text. |

Local changes to the vendored engine:

- `src/nemotron.ts`: WebGPU is required. A WebGPU failure is an error, not a silent WASM fallback. ORT uses one WASM thread, because the multi-thread build hangs during session creation in the Vite production build.
- `src/nemotron-client.ts`: a worker crash rejects all pending requests.
- `src/main.ts`, `index.html`, `src/style.css`: new UI and session logic. `src/transcript.ts`: new text helpers.

### Licenses

- This project: AGPL-3.0-only (`LICENSE`). If you run a changed version as a public service, offer its source code to its users.
- Vendored Nemotron_Web code: © 2026 People-11. Its original permission notice must stay with the code. It is in `public/THIRD_PARTY_NOTICES.txt` and ships with the app.
- The ONNX model card states the NVIDIA Open Model License. The upstream NVIDIA model card states OpenMDW-1.1. Both license texts are in `public/`. Check the model terms before you redistribute the model.
- Third-party notices: `public/THIRD_PARTY_NOTICES.txt`.

## TinyASR (prototype)

TinyASR is a second speech engine. It is a prototype for [#14](https://github.com/maehr/simple-live-caption/issues/14). Nemotron stays the default engine.

To select TinyASR, use the **Speech engine** list in the page. You can also set the URL parameter `engine`:

- `?engine=nemotron`: Nemotron. This is the default.
- `?engine=tiny-en`: TinyASR, English.
- `?engine=tiny-de`: TinyASR, German.
- `?engine=tiny-fr`: TinyASR, French.

Select one language. TinyASR has no automatic language detection in this app.

TinyASR runs on WebAssembly on the CPU. It uses one thread. It needs no WebGPU.

The model download is about 35 MB for each language group. German and French share one file.

TinyASR shows provisional text dimmed. Provisional text can change. Final text does not change.

| Item | Value |
| --- | --- |
| Models | [TelegramMessenger/TinyASR](https://huggingface.co/TelegramMessenger/TinyASR), revision `688bb321efd4609a4ff1378647faba0a6ce4e48e` |
| Language file, English | `en-ru-uk.tzf.gz`, 33,400,935 bytes |
| Language file, German and French | `fr-de.tzf.gz`, 32,274,593 bytes |
| Voice activity detection | `silero_vad.onnx.gz`, 1,936,861 bytes |
| Runtime | `src/vendor/tinyasr.wasm`, 885,977 bytes. Copy of `web/tinyasr.wasm` from [dkaraush/tinyasr](https://github.com/dkaraush/tinyasr), commit `82df8aaa266baacd80f54f80459028dd24e55b31` |
| Runtime SHA-256 | `feaf674f85b66ff80243397f3c10f103d5eef92ffae277490601ea45af2eb0e7` |
| Licenses | Apache-2.0 (`public/LICENSE.Apache-2.0.txt`). Silero VAD: MIT. Notices: `public/THIRD_PARTY_NOTICES.txt`. |

First results with synthetic speech. Each language has one short recording, so the error rates are only an indication. The configuration is the same as in "Test results".

| Test | TinyASR | Nemotron |
| --- | --- | --- |
| Word error rate EN / DE / FR (61 / 65 / 72 words) | 3.3% / 1.5% / 1.4% | 0.0% / 3.1% / 1.4% |
| First text after Start, EN / DE / FR (the audio starts with about 0.8 s of silence) | 1.4 s / 2.3 s / 1.8 s | 2.1 s / 2.0 s / 2.1 s |
| Session, fullscreen, copy, export, clear | Pass | Pass |
| Offline after load, relaunch from cache, sub-path without COOP/COEP | Pass | See "Test results" |
| Audio backlog in a 6-minute run | 0–200 ms | Not measured |

Limits of the prototype:

- If the speaker uses another language than the selected one, TinyASR can show no text. French with German speech gave no text.
- TinyASR sometimes drops or changes a word at the start of a sentence.
- Not tested: real speakers, Swiss German, noise, a 60-minute run, Firefox, and Safari.

## Test results

Tested configuration: MacBook Pro, Apple M5 Pro (20-core GPU), 48 GB RAM, macOS 26.7.3, Google Chrome 159.0.8154.59, WebGPU on Metal.

The automated tests use Playwright with Chrome. A fake microphone plays WAV files made with macOS `say` (voices Samantha, Anna, Thomas). Commands:

```bash
scripts/e2e/make-audio.sh
npm run build && npm run preview   # in a second terminal
node scripts/e2e/run.mjs lang --wav scripts/e2e/audio/de.wav
node scripts/e2e/run.mjs session   # also: offline, relaunch, denied, soak --minutes 60
```

| Test | Result | Evidence |
| --- | --- | --- |
| Setup | Pass | The first launch downloads the model (about 30 s on this network) and shows Ready only after load. The model is 791,030,625 bytes. |
| Languages (synthetic speech) | Pass | EN, DE, and FR text is correct and readable with the same model in auto mode. Some sentence boundaries lack punctuation. |
| Languages (real speech) | **Manual** | Not tested with a real speaker. See [#2](https://github.com/maehr/simple-live-caption/issues/2). |
| Live captions | Pass (synthetic) | Text grows during speech. The first text appears 2–4 s after Start; the test audio starts with 1 s of silence. No duplicated text. |
| Fullscreen | Pass (automated) | Escape and Exit do not stop recognition. A+ and A− change the font size. |
| Fullscreen readability at a distance | **Manual** | Not tested. See [#2](https://github.com/maehr/simple-live-caption/issues/2). |
| Session | Pass | Stop releases the microphone track. Restart appends. Copy and TXT contain the full text. Clear removes the text, and old text does not come back. |
| Hosting without COOP/COEP | Pass | The session test passes on a static server without these headers. The sub-path build loads under `/simple-live-caption/`. |
| Local operation | Pass | Offline after load: recognition continues. Relaunch: 0 model requests go to the network; all 6 come from the service worker cache. Only `localhost` and Hugging Face hosts are contacted. |
| Failure | Pass | Denied microphone, blocked model download, and missing WebGPU each show an error message. |
| Live reliability, 60 min | **Manual** | See [#2](https://github.com/maehr/simple-live-caption/issues/2). A fake-microphone run stopped early at 18 min with an audio backlog of 0–200 ms. |
| Nemotron CPU backend | Not supported | Not exposed and not tested. |

## Known limitations

- For Nemotron, WebGPU is required. Safari, Firefox, and mobile browsers are not supported for Nemotron.
- The model processes audio in 560 ms chunks. Text appears in steps of about half a second.
- Nemotron has no provisional versus final text. For Nemotron, the app shows all text the same way.
- Auto language mode can misread the first words of an utterance. Swiss German and code-switching are not claimed.
- The browser must give a 16 kHz `AudioContext`. Chromium does this.
- If recognition falls more than 4 s behind live audio, capture stops with an error. The transcript stays.
- A cold launch without network is not supported. The page itself is not cached for offline use.
- Clearing site data removes the model cache. The next launch downloads the model again.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md). Report security problems as described in [SECURITY.md](SECURITY.md). Changes are recorded in [CHANGELOG.md](CHANGELOG.md).

## License

AGPL-3.0-only. See [LICENSE](LICENSE). Third-party notices, including the model licenses, are in [public/THIRD_PARTY_NOTICES.txt](public/THIRD_PARTY_NOTICES.txt).
