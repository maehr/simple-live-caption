# Changelog

All notable changes to this project are recorded in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). The project uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- TinyASR prototype: a second engine for English, German, or French on WebAssembly, selected with the Speech engine list or `?engine=`.

## [0.1.0] - 2026-12-09

### Added

- Live captions from the microphone with local Nemotron 3.5 ASR on WebGPU (English, German, French; automatic language mode).
- Normal view with model download and progress bar, Start/Stop, transcript, Copy, Download TXT, and Clear.
- Fullscreen captions with font size controls.
- Model cache in the browser for later launches.
- GitHub Pages deployment.
