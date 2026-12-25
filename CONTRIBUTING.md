# Contributing

Bug reports and pull requests are welcome. For a large change, open an issue first so we can agree on the approach before you spend time on it. For a security problem, follow [SECURITY.md](SECURITY.md) instead of opening an issue.

## Setup

You need the tools listed under [Build from source](README.md#build-from-source) in the README. Then:

```sh
corepack enable
pnpm install
```

`pnpm install` runs `scripts/install-hooks.sh`, which sets `core.hooksPath` to `.githooks` in your clone. Check it with `git config core.hooksPath`.

The Rust tests build on macOS, Linux and Windows. On Linux the desktop crate links WebKitGTK, so install the packages that `.github/actions/install-linux-deps/action.yml` lists first. The desktop app targets all three, and the phone app iOS and Android.

## The pre-commit hook

The hook is required. Don't commit with `--no-verify`, and don't turn it off in your git config. It runs these steps in order and stops at the first that fails:

1. `scripts/check-ai-files.sh` refuses any staged file that `.gitignore` excludes. That covers agent instruction and settings files such as `CLAUDE.md`, `AGENTS.md`, `.claude/`, `.codex/` and `.cursor/`, even when they're added with `git add -f`. Keep those files in your clone and out of commits.
2. `scripts/check-license-headers.sh` refuses any file that still carries the proprietary license MaxHQ had before it became MIT licensed. A branch started before the switch can bring one back when it merges.
3. If your clone has a `docs/private-patterns.txt`, the hook refuses added lines that match any pattern in it, one extended regex per line. Use it for your own host names, network names and paths. A `docs/private-allow.txt` in the same form lists text a commit may add even though a pattern matches it, such as a public address that contains your user name. The hook takes each allowed match out of the line before it checks the rest. `docs/` is ignored, so a fresh clone has neither file and skips this step.
4. lint-staged runs Prettier, ESLint with `--fix`, and rustfmt on the staged files.
5. `scripts/affected.mjs` checks what the staged files touch: the types of the packages they reach, clippy with warnings as errors on the crates they're in, and the tests beside them. For a Rust file those are its module's own tests, and for a TypeScript file the test files in its folder that import it. `maxd`'s tests take minutes to build, so they're left to CI. It prints what runs, and what it leaves to CI.

A commit doesn't wait for everything its change could break. CI runs all of that on every push, on Linux, macOS and Windows, and `dev` is good only when its CI run is green. To run it on your machine first, use `pnpm check:affected <ref>` for the changes since `<ref>`, `pnpm check:all` for every check, or commit with `MAXHQ_FULL_CHECK=1 git commit ...`, which does the same.

The hook checks your working tree, not only what you staged. Don't edit files in the clone until it finishes.

## CI

CI runs on every pull request and on every push to `main` or `dev`. Its first job, `changes`, uses `scripts/affected.mjs` to pick every check a change could fail: the crates and packages it's in, everything that builds on them, and the tests that read its files in some other way. A push to `dev` is compared with the last commit there whose run passed, so a change that a red run didn't get to is checked again. A job it skips counts as passed. A push to `main`, a manual run and the release's run check everything, and so does a change to a workflow or to a file everything depends on. A release's own commit on `main` is checked by the release's run alone. The jobs:

- `ai-files` runs the same checks as steps 1 and 2 of the hook.
- `rust` runs `cargo fmt --check`, and clippy with warnings as errors, on Ubuntu.
- `rust-linux` and `rust-macos` run `cargo test --workspace --locked`. When the desktop app changes, `rust-macos` also starts it, as `pnpm dev` runs it, and fails if it quits within a minute.
- `rust-windows` runs the workspace tests on Windows, all but the phone core, and `rust-windows-lint` runs clippy there.
- `desktop-linux` packs the Linux app as a release does, as an AppImage, a `.deb` and an `.rpm`, on Ubuntu 22.04. It installs the `.deb`, starts the app and fails if it quits within a minute.
- `desktop-windows` packs the Windows app as a release does, installs it, starts it and fails if it quits within a minute.
- `android` builds the phone's Rust core for both Android ABIs and the debug APK, and runs the app's JVM tests.
- `frontend` runs `pnpm typecheck`, `pnpm lint`, `pnpm format:check` and the phone, shared, site and script tests, and `desktop-tests` the desktop app's, in three parts. `pnpm lint` first checks that every English string has a translation in each of the other four languages, with the same placeholders, and that the guide covers every entry of its map (`pnpm check:guide`).
- `licenses` runs cargo-deny's license, advisory and source checks, and `node scripts/check-licenses.mjs`.
- `no-runner` runs last. GitHub sometimes has no runner to give and cancels a job that waited 15 minutes for one. The run's summary then names those jobs, so you can tell them from a failed check, and **Re-run failed jobs** starts them again.
- The Linux binaries workflow builds a static `maxd` for `x86_64-unknown-linux-musl` and uploads it as an artifact.

Two more workflows feed the website. `quality.yml` measures `main` after each merge (coverage, test counts, lint, type errors, advisories, size) and records the numbers on the `site-data` branch. `site.yml` builds the site in `site/` and publishes it to GitHub Pages, from `main` only. Pull requests that change the site build it with the fixtures in `site/fixtures` and publish nothing.

CI can't run the private names check, since `docs/private-patterns.txt` stays on your machine. CI runs clippy on Linux and Windows. The hook runs it on your machine, so on a Mac it also covers code behind `cfg(target_os = "macos")`.

### The Rust version

Every workflow, a release's included, installs the Rust version that `.github/actions/setup-rust/action.yml` names. It's pinned because each new Rust brings new clippy lints, which would fail a change that did nothing wrong, and empties every Rust cache. To raise it:

1. Run `rustup toolchain install <version> --component clippy`, then `cargo +<version> clippy --workspace --all-targets --locked -- -D warnings`, and fix what it finds.
2. Change the version in that file, in the same commit. CI then checks everything and saves new caches.

## Text the apps show

- The apps speak English, Dutch, German, French and Spanish. Every string a user sees goes through `t()`, keyed by its English text, and needs a translation in each language under `packages/shared/src/i18n/locales/<language>/`. `pnpm check:translations` (part of `pnpm lint`) fails on a missing one or a placeholder that differs.
- The desktop app's buttons, menus, tabs and dialogs come from `apps/desktop/src/components/ui`, and ESLint fails on one drawn by hand. `eslint-suppressions.json` counts the ones still left, by file, and a file can only have fewer. `pnpm lint:prune` writes a lower count down, and CI says on `dev` when one is due.
- A string that names the Mac and reads differently on Windows or Linux gets `_windows` and `_linux` variants of the same key, as the existing files show.
- Write US English: color, behavior, canceled. Keep it short and plain, and use the words the app already uses for the same thing.
- The website in `site/` has its own strings in `site/src/i18n/`, in the same five languages, and its tests check them the same way.

## The user guide

`guide/` is the user guide. The dispatcher answers how-to questions from it, and `guide/map.json` ties each Settings page and view to the guide section that explains it. When a change alters what users see or do, update the guide in the same pull request, with the app's exact labels. `pnpm check:guide` checks that the guide covers every entry of its map, and `pnpm guide:map` regenerates the map after you add a section.

## The website

`pnpm --filter ./site dev` serves the site with the fixture data in `site/fixtures`. `pnpm --filter ./site build` prerenders every page in every language into `site/dist`. A build reads the latest release from GitHub's API unless `SITE_RELEASE_FIXTURE=1` is set, and the numbers from the folder `SITE_DATA_DIR` names, or the fixtures without it. The site never names its repository: the build reads it from `GITHUB_REPOSITORY` or the `origin` remote.

## Releases

A release is a `vX.Y.Z` tag on `main`, made by the Release pipeline workflow in one click. [.github/RELEASING.md](.github/RELEASING.md) explains how to run it, what it builds, the secrets it needs, and what to do when a step fails.

## Changing the protocol

`crates/protocol` holds the types that `maxd`, the desktop app and the phone app send each other. The TypeScript bindings in `packages/shared/src/bindings.ts` and the JSON Schemas in `crates/protocol/schema` are generated from them. After you change a type, regenerate them:

```sh
pnpm bindings
```

The tests fail while the committed files don't match the Rust types.

Devices often run a different commit from the app, so a protocol change has to say who can still read it. The comment above `PROTOCOL_VERSION` in `crates/protocol/src/lib.rs` has the rules. In short:

- An additive change, such as a new message or a new field with `#[serde(default)]`, bumps `PROTOCOL_VERSION`.
- A breaking change, such as a renamed or removed field or a field with no default, bumps `OLDEST_PROTOCOL_VERSION` too.

## Tests

- Use placeholders for every host, user, network and path, such as `devbox.example.ts.net`, `hooks.example.com`, `/home/me` and `/Users/me`. Never put a real host name, IP address, token or account in a test.
- Tests don't reach the internet and don't need a signed-in agent CLI. `crates/fake-agent` stands in for one.
- A test that has to read the real machine, such as its processes, its agent sessions or the Tailscale client, gets `#[ignore = "<why>"]` so `cargo test` skips it. Run one on purpose with `cargo test -p <crate> <name> -- --ignored`.
- A test that runs git clears the `GIT_*` variables first. The hook sets some of them, and a test that inherits them can change your clone's git config.

## Dependencies

- Each new dependency's license has to be on the allowlist in `deny.toml`, which `scripts/check-licenses.mjs` repeats for npm. `pnpm check:licenses` runs both. It needs [cargo-deny](https://github.com/EmbarkStudios/cargo-deny).
- pnpm only installs versions that are at least three days old, and runs no install scripts unless `pnpm-workspace.yaml` lists the package under `allowBuilds`.
- Rust crates come from crates.io only.

## Commit messages

Commits follow the conventional commit style, with a lowercase summary in plain words:

```
fix(maxd): show a process's new command after it execs

The Mac's scanner kept each process's command line by pid and start, and
an exec keeps both. A shell that exec'd into a server went on showing as
the shell. The name changes on exec, so a new name now reads the command
line again. The live process-list test waits for the new commands too.
```

Common types are `feat`, `fix`, `test`, `refactor`, `docs`, `chore` and `ci`. The scope names the part you changed, such as `maxd`, `daemon`, `app`, `desktop`, `mobile`, `protocol`, `core` or `shared`. The body says what changed and why, wrapped at 72 columns. Keep one change per commit.

## File headers

New source files start with these two lines, in the comment style of the file type:

```
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem
```

Markdown and JSON files go without. If you wrote a new file and want your name on it too, add your own copyright line under that one. If you copy code from another project, keep its license notice at the top of the file and add the project to [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES).

## License

MaxHQ is under the [MIT License](LICENSE). By sending a pull request, you agree that your contribution is under the same license. There's no contributor license agreement to sign. Changes to `spec/workflow` are under the Apache License 2.0, like the rest of that folder.
