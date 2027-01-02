# AGENTS.md

This repo is a static web app that shows live microphone captions with local speech recognition (TinyASR, WASM on the CPU, no WebGPU). It can translate them to English with the built-in Translator API of the browser.

It follows the shared TypeScript specification (`20-AGENTS.typescript.md`) with these local limits. The app keeps the npm and Vite setup of People-11/Nemotron_Web. Biome, Vitest, Zod, and Node runtime rules do not apply. Issue #1 holds the original specification for v0.1.0. If it differs from `README.md` or this file, ignore issue #1.

## 1. Tooling

Use Node.js LTS and ESM. Pin exact versions in `package.json`. Commit `package-lock.json`. Install with `npm ci`. Never ship a development tool to runtime. Do not run a package lifecycle script unless it is required.

Do not add a backend, a framework, a database, or a Python runtime. Playwright is a development dependency for `scripts/e2e/` only.

Commands:

```bash
npm ci
npm run dev        # development server
npm run build      # tsc --noEmit, then vite build to dist/
npm run preview    # serve dist/ on localhost
npm test           # scripts/selfcheck.ts
```

## 2. Standards

* [SemVer 2.0.0](https://semver.org/) for versions.
* [Conventional Commits 1.0.0](https://www.conventionalcommits.org/en/v1.0.0/) for commit messages.
* [Contributor Covenant 3.0](https://www.contributor-covenant.org/version/3/0/code_of_conduct/) as `CODE_OF_CONDUCT.md`.
* [AGPL-3.0](https://www.gnu.org/licenses/agpl-3.0.en.html) as `LICENSE`. SPDX identifier `AGPL-3.0-only`.

## 3. Code

**Structure.** Use ESM only. Keep pure logic in small modules, for example `src/transcript.ts`. Keep DOM, audio, and worker access in `src/main.ts`. Keep Translator API access in `src/translation.ts`. `src/vendor/tinyasr.wasm` is a vendored binary. Do not change it without an update of the checksum in `README.md`. The microphone capture code in `src/main.ts` is from Nemotron_Web.

**Types.** Keep `strict` TypeScript. Use `unknown` for untrusted input. Never use `any` to suppress an error. Use `import type` for a type-only import.

Keep a comment for a contract or for a non-obvious decision.

Run this gate before each commit:

```bash
npm run build
npm test
```

Run the browser tests in `scripts/e2e/` after a change to capture, streaming, or session logic. They need Chrome and a running `npm run preview`.

## 4. GitHub Workflow

Topic branch and pull request, unless this file says `Git workflow: main`. No push access: `gh repo fork OWNER/REPO --clone`.

PR title: a Conventional Commit. One logical change per PR.

## 5. CI/CD Security

Follow [secure use of Actions](https://docs.github.com/en/actions/reference/security/secure-use).

* Set `permissions: contents: read` at the top level. Widen it per job only where a job needs more.
* Default the repository token to read: `gh api -X PUT repos/OWNER/REPO/actions/permissions/workflow -f default_workflow_permissions=read`.
* Pin an action to a full commit SHA. Verify the SHA against the upstream repository, not a fork. Let Dependabot bump it.
* Never check out fork code under `pull_request_target`. Prefer `workflow_run`, and treat its artifacts as untrusted.
* Never interpolate `github.event.*` into `run:`. Pass the value through `env:` and quote `"$VAR"`.
* Use OIDC and a short-lived cloud role. Do not store a long-lived secret. Keep a secret a scalar, never a JSON blob. Rotate it.
* Gate a deploy on an Environment with required reviewers. Prefer an environment secret over a repository secret.
* Do not use a self-hosted runner on a public repository.
* Cover `.github/workflows/**` in `CODEOWNERS`.
* Require the section 3 gate, CodeQL, and `dependency-review-action`. Run the same gate locally, so CI gives no surprise. On a private repository, confirm the plan covers CodeQL and dependency review first.

## 6. Browser and WASM

These rules apply only to TypeScript that runs in a browser.

* Prefer a Web Platform API. Ship pure TypeScript or JavaScript.
* Use `fetch`, Web Crypto, and Web Streams.
* Do not depend on a Node built-in, on filesystem access, or on a subprocess.
* Keep Node-specific code behind a separate entry point. Choose a browser-compatible shared dependency.
* Use WASM only with an explicit browser build and a version check.
* Do not polyfill Node to support a server-oriented package.
* Add Vite only when a browser application needs a bundle or a development server.

Local rules:

* Keep microphone audio and transcript text on the device. Send no data to a server, an analytics service, or an external API.
* Fetch model files only from the pinned Hugging Face revision. Exception: the browser can supply and update the translation model of its built-in Translator API.
* Never use a cloud translation service.
* Never show simulated captions as recognition output.
