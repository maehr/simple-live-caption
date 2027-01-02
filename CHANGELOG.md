# Changelog

All notable changes to this project are recorded in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). The project uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Automatic language detection for English, German, French, Spanish, Italian, and Portuguese after each Start. The status shows the language.
- **Language** menu to select the speech language instead of the automatic detection, also during a recording. The browser keeps the selection.
- Dimmed provisional text.
- Optional translation to English with the built-in translator of Chrome and Edge. The English text appears below the original text, and in Copy and Download TXT.

### Changed

- **BREAKING:** TinyASR with automatic language detection replaces Nemotron.
- The model download is 70 MB instead of 791 MB.
- Speech recognition runs on WebAssembly on the CPU. WebGPU is not necessary.

### Removed

- Nemotron and ONNX Runtime.
- The service worker. At startup, the app deletes the old model cache.

## [0.1.0] - 2026-12-09

### Added

- Live captions from the microphone with local Nemotron 3.5 ASR on WebGPU (English, German, French; automatic language mode).
- Normal view with model download and progress bar, Start/Stop, transcript, Copy, Download TXT, and Clear.
- Fullscreen captions with font size controls.
- Model cache in the browser for later launches.
- GitHub Pages deployment.
