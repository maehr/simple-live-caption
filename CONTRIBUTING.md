# Contributing

Thank you for your help. This project follows the [Code of Conduct](CODE_OF_CONDUCT.md).

## Set up

Use Node.js 20.19 or later and a desktop Chromium browser with WebGPU.

```bash
npm ci
npm run dev
```

## Make a change

1. Open an issue first for a large change.
2. Create a topic branch from `main`.
3. Keep one logical change per pull request.
4. Run the gate before you push:

   ```bash
   npm run build
   npm test
   ```

5. If the change affects capture, streaming, or session logic, run the browser tests in `scripts/e2e/`. See the README.
6. Open a pull request. Use a [Conventional Commit](https://www.conventionalcommits.org/en/v1.0.0/) as the title.

## Rules

- Keep audio and transcript text on the device. Do not add analytics or calls to external services.
- Do not rewrite the vendored engine code only to change its style. Mark each local change with a `Local change:` comment.
- Record user-facing changes in `CHANGELOG.md`.

## Versions

The project uses [Semantic Versioning 2.0.0](https://semver.org/).

## License

The project is licensed under AGPL-3.0-only. By contributing, you agree to license your contribution under the same terms.
