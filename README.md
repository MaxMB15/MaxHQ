<div align="center">

<a href="https://maxmb15.github.io/MaxHQ/"><img src="site/public/favicon.svg" width="76" height="76" alt="MaxHQ"></a>

# MaxHQ

**Any agent. Any machine. One window.**

Claude Code, Codex, Cursor and any ACP agent, on your computer, your Linux servers, their containers and WSL.<br>
Watch them on macOS, Windows or Linux, and answer from your phone when you're away.

[**Website**](https://maxmb15.github.io/MaxHQ/) ·
[Download](https://maxmb15.github.io/MaxHQ/download/) ·
[Features](https://maxmb15.github.io/MaxHQ/features/) ·
[How it works](https://maxmb15.github.io/MaxHQ/how-it-works/) ·
[Security](https://maxmb15.github.io/MaxHQ/security/) ·
[Privacy](https://maxmb15.github.io/MaxHQ/privacy/) ·
[Guide](guide/index.md) ·
[Test coverage](https://maxmb15.github.io/MaxHQ/quality/coverage/) ·
[Releases](../../releases)

[![Release](../../raw/site-data/badges/release.svg)](../../releases/latest)
[![CI](../../actions/workflows/ci.yml/badge.svg)](../../actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![Installs](../../raw/site-data/badges/installs.svg)](https://maxmb15.github.io/MaxHQ/quality/downloads/)<br>
[![Tests](../../raw/site-data/badges/tests.svg)](https://maxmb15.github.io/MaxHQ/quality/)
[![TS coverage](../../raw/site-data/badges/coverage-typescript.svg)](https://maxmb15.github.io/MaxHQ/quality/coverage/)
[![Rust coverage](../../raw/site-data/badges/coverage-rust.svg)](https://maxmb15.github.io/MaxHQ/quality/coverage/)
[![Clippy](../../raw/site-data/badges/clippy.svg)](https://maxmb15.github.io/MaxHQ/quality/)
[![Advisories](../../raw/site-data/badges/advisories.svg)](https://maxmb15.github.io/MaxHQ/quality/)
[![Lines of code](../../raw/site-data/badges/lines-of-code.svg)](https://maxmb15.github.io/MaxHQ/quality/)

</div>

<br>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/screenshot-dark.png">
  <img alt="The MaxHQ window. On the left, a Needs you list of five agents waiting for an answer, above projects and their agents. On the right, a Claude Code agent on a Linux server explains why subtitles drift and asks whether the sync offset should apply per file or per show." src=".github/assets/screenshot-light.png">
</picture>

<p align="center"><sub>The desktop app with its sample data. A Claude Code agent in a container on a Linux server waits for an answer.</sub></p>

## What MaxHQ is

MaxHQ is a desktop app for macOS, Windows and Linux that runs coding agents on several machines at once. You start, watch and answer Claude Code, Codex, Cursor and other ACP agents from one window, including agents on models you host yourself. They can run on the computer in front of you, on a Linux server or another Windows PC, in Incus containers on a Linux server, or in WSL. Apps for iPhone and Android show the same agents, so you can answer them away from your desk.

A daemon called `maxd` runs on every device. It starts the agent CLIs, keeps them running after you close the app, and tells the apps what they're doing. The apps reach each `maxd` over your own SSH, and a WSL distribution's through `wsl.exe`. Nothing sits between the app and your devices: no MaxHQ server, no account and no relay.

<table>
<tr>
<td width="33%" valign="top">

**Every agent in one list**<br>
Each agent shows what it's doing, where it runs and whether it needs you. Permission prompts and questions wait at the top, on every device.

</td>
<td width="33%" valign="top">

**Restart-proof**<br>
Quit, update or restart MaxHQ while agents work, and they keep going. Reboot, and each machine brings its agents back and tells you once if it cut any off.

</td>
<td width="33%" valign="top">

**Your machines, your keys**<br>
No MaxHQ server in between and no account. The key MaxHQ adds to a device can only run `maxd proxy`, and updates are signed.

</td>
</tr>
<tr>
<td valign="top">

**Containers on tap**<br>
Create Incus workspaces on a Linux host, with snapshots and egress rules, and give each agent its own.

</td>
<td valign="top">

**Answer from your phone**<br>
Pair a phone by QR code. It reaches your devices directly. Deny a prompt from the notification, or open it to answer.

</td>
<td valign="top">

**Limits at a glance**<br>
See how much of your Claude and Codex rate limits you've used, and let an agent carry on by itself when a limit resets.

</td>
</tr>
</table>

## Download

The [download page](https://maxmb15.github.io/MaxHQ/download/) picks the right file for your system. These links point at the latest release.

| System               | Download                                                                                                                                                                                |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| macOS, Apple silicon | [MaxHQ_aarch64.dmg](../../releases/latest/download/MaxHQ_aarch64.dmg)                                                                                                                   |
| macOS, Intel         | [MaxHQ_x64.dmg](../../releases/latest/download/MaxHQ_x64.dmg)                                                                                                                           |
| Windows, x64         | [MaxHQ_x64-setup.exe](../../releases/latest/download/MaxHQ_x64-setup.exe) or [MaxHQ_x64.msi](../../releases/latest/download/MaxHQ_x64.msi)                                              |
| Windows, arm64       | [MaxHQ_aarch64-setup.exe](../../releases/latest/download/MaxHQ_aarch64-setup.exe) or [MaxHQ_aarch64.msi](../../releases/latest/download/MaxHQ_aarch64.msi)                              |
| Linux, x64           | [AppImage](../../releases/latest/download/MaxHQ_x64.AppImage), [.deb](../../releases/latest/download/MaxHQ_x64.deb) or [.rpm](../../releases/latest/download/MaxHQ_x64.rpm)             |
| Linux, arm64         | [AppImage](../../releases/latest/download/MaxHQ_aarch64.AppImage), [.deb](../../releases/latest/download/MaxHQ_aarch64.deb) or [.rpm](../../releases/latest/download/MaxHQ_aarch64.rpm) |
| iPhone               | A TestFlight beta, by invitation for now                                                                                                                                                |
| Android              | Build it from source for now. The APK joins the releases once the release pipeline can sign it.                                                                                         |

- **macOS 15 or later.** Open the DMG and drag MaxHQ to Applications. The app is signed and notarized.
- **Windows 10 or later.** The setup installs for your user alone and needs no admin rights. It has no code signature yet, so SmartScreen warns the first time: choose More info, then Run anyway. The MSI is for installs that Group Policy or Intune manage.
- **Linux.** The AppImage runs on most distributions without installing. The `.deb` is for Debian and Ubuntu, the `.rpm` for Fedora and RHEL. Each needs Ubuntu 22.04's glibc or newer.
- **Android 7.0 or later**, once the APK ships.

**A Mac you use as a server needs no app.** [Add it over SSH](guide/devices.md#add-a-mac-over-ssh), and MaxHQ puts `maxd`, its service, there. If you'd rather open a file on that Mac, the [download page](https://maxmb15.github.io/MaxHQ/download/) has `maxd_aarch64.pkg` for Apple silicon and `maxd_x64.pkg` for Intel. It installs `maxd` for you alone, without an admin password, and ends by saying how to add the Mac from the app.

Each desktop app carries its own `maxd`, plus a static `maxd` for x86_64 and arm64 Linux that it copies to the Linux devices you add. The Windows and Linux apps also carry `maxd` for both Windows CPUs, for the Windows PCs you add. For a Mac whose CPU isn't your own Mac's, or from Windows or Linux, the app fetches the signed `maxd` from its release. The same binaries are on each release, with their checksums in `SHA256SUMS`. The app updates itself from the latest release, and Update everything copies the new `maxd` to your devices, which check its signature before they run it.

## Features

### Agents

- Runs Claude Code, Codex and Cursor, and any agent that speaks the Agent Client Protocol (ACP), added as a local command or installed from the ACP registry.
- Runs Local agents on models you host: llama.cpp on an Apple-silicon Mac, or any server that speaks the Anthropic Messages API, such as Ollama, LM Studio or vLLM. OpenRouter and other cloud APIs work the same way.
- Keeps each agent's CLI in a small holder process, so it works on when the app quits or `maxd` updates, crashes or restarts. A reboot does stop the CLIs. `maxd` then resumes agents from their saved sessions and tells the busy ones what got cut off. It starts when you log in, or at boot on Linux with lingering on.
- Puts permission prompts and questions in front of you as cards. Allow once, always allow a command, or deny. Needs you lists everything waiting on you, from every device.
- Sets each agent's permission mode, effort and the context size it compacts at, with a default for each device.
- Lists each CLI's `/` commands as you type. `@` attaches files, folders, agents and notes, `#` pull and merge requests, and `$` skills.
- Lets an agent ask you to do something outside the chat, such as plug in a phone or sign in somewhere. MaxHQ reminds you, checks some actions itself, and wakes the agent when you're done.
- Moves an agent to another device, account or model. Tracks each agent's memory and CPU, and offers to stop a process that runs away.

### Devices, servers and containers

- Adds a Linux machine, a Mac or a Windows PC from your SSH config. The app checks the host key with you, copies `maxd` there, and adds a key to `authorized_keys` that can only run `maxd proxy`. A Windows PC needs the OpenSSH Server that comes with Windows, and a Mac needs Remote Login. A Mac can start `maxd` before anyone logs in, through one command you run with `sudo`.
- Adds each WSL distribution on a Windows PC as a device of its own, reached through `wsl.exe`.
- Creates container workspaces on a Linux host with Incus, with start, stop, snapshots and egress rules, and copies a project to another device.
- Checks a Linux host against one spec file, `maxhq-host.toml`, and fixes what it can (`maxd host check`, `maxd host apply`). On NixOS the module in `nix/` reads the same file.
- Lends test machines to agents: Linux containers, macOS VMs, the iOS Simulator and the Android emulator.
- Keeps the computer from sleeping always, only on the charger, or only while agents work, on macOS, Windows and Linux.

### Phones

- Pairs an iPhone or Android phone with a QR code, and one phone with several computers.
- Reaches your devices over SSH, or over a device's network access, which uses TLS pinned at pairing and tokens you can revoke.
- Sends pushes when an agent needs you, fails, finishes or hits a limit. Deny a permission prompt from the notification, or open it to answer. iPhone pushes need your own APNs key, Android pushes a build with your own Firebase project.
- Watches and answers by default. A phone starts agents, changes settings and forwards ports only after you turn on Let this phone do everything for it on your computer.

### Dispatcher and agent tools

- Has a dispatcher on your computer. Ask in plain words: it makes safe changes at once, with Undo, and puts risky ones in a plan you confirm. It also answers how-to questions from the [guide](guide/index.md).
- Lets an agent start, message, wait on and stop other agents, on its own device or another one, within grants you set. `maxd mcp` serves the same tools to other programs, with access keys and limits.
- Keeps a library of agent skills and copies them into projects. Changes agents suggest come to you as proposals.
- Draws workflow runs that follow the `maxhq.workflow` spec in `spec/workflow`. It reads their files and never runs their scripts.

### Pull requests and automation

- Lists GitHub pull requests and GitLab merge requests, on gitlab.com or your own GitLab, with files, checks and comments. Links them to agents, and approves or merges them.
- Shows GitHub workflow runs that wait for your review, such as a release's signing step, as cards and pushes.
- Runs scheduled tasks on a timer, from a webhook, or on GitHub events.

### Notes, files and terminals

- Keeps Markdown notes per project, synced between your devices, with earlier versions to restore. Notes and the desktop message box use [Quietmark](https://www.npmjs.com/package/@quietmark/prosemirror), a live-preview editor that never rewrites your text.
- Opens files on any device: code, Markdown, pictures and PDFs. Agents can show HTML pages such as charts, diagrams and mockups in the chat and in notes, and Markdown renders Mermaid diagrams and math.
- Opens a terminal beside an agent, and runs `!` commands from the message box in the agent's shell.
- Finds the ports an agent's programs listen on and forwards them to your computer. Uploads and downloads files and folders.
- Opens a project in Cursor or VS Code. A project in a container opens through Remote-SSH.

### Usage and limits

- Shows how much of your Claude and Codex rate limits you've used, and a calendar of the past year's activity. Cursor usage is off by default, since it reads Cursor's dashboard API.
- Can continue an agent by itself when its limit resets, and snoozes agents that a limit stopped.
- Lists banked Codex resets with their expiry, and spends one when you confirm.

### Everywhere

- Speaks English, Dutch, German, French and Spanish.
- Signs app and `maxd` updates. The app updates itself, and Update everything updates `maxd` and the agent CLIs on all your devices.

The [features page](https://maxmb15.github.io/MaxHQ/features/) describes each one, and the [guide](guide/index.md) shows how to use it.

## How it works

```mermaid
flowchart LR
    app["MaxHQ app<br/>macOS · Windows · Linux"]
    phone["Phone app<br/>iPhone · Android"]
    local["maxd on this computer"]
    host["maxd on a Linux host<br/>or a Windows PC"]
    guest["guest maxd in each<br/>Incus container"]
    wsl["maxd in a WSL distribution"]
    clis["Claude Code · Codex · Cursor<br/>and other ACP agents"]

    app -- local socket --> local
    app -- SSH --> host
    app -- wsl.exe --> wsl
    host --> guest
    phone -- "SSH, or TLS pinned at pairing" --> local
    phone -.-> host
    local --> clis
    host --> clis
    guest --> clis
    wsl --> clis
```

The local socket is a Unix socket on macOS and Linux and a named pipe on Windows. The app runs `maxd proxy` on each host through your system's `ssh`, so your SSH config, keys and jump hosts apply. Devices also link to each other's `maxd`, which is how notes sync and how an agent reaches agents on another device. The [How it works page](https://maxmb15.github.io/MaxHQ/how-it-works/) goes through each piece, and [SECURITY.md](SECURITY.md) says what is in scope for security reports.

Tailscale is optional. If you use it, adding a device lists your tailnet's machines, and webhooks can use Tailscale Funnel. Everything works without it over plain SSH.

## Security

MaxHQ starts agents that read files and run commands on every device you add, so it keeps each path to those devices narrow and lets you see it.

- **Nothing in between.** There's no MaxHQ account or relay, and no server of ours in between. The apps reach your devices directly, over your own SSH or a local socket.
- **A key that does one thing.** Adding a Linux machine, a Mac or a Windows PC asks you to confirm its host key, copies `maxd` there, and adds a key whose forced command can only run `maxd proxy`.
- **No program gets in unasked.** A program on a device that wants to control `maxd` without a key it trusts waits behind a "Let this program control …?" card until you allow it.
- **Phones pinned at pairing.** A phone pairs with a one-time QR code and reaches your devices over SSH, or over TLS pinned at pairing with tokens you can revoke. It watches and answers until you let it do more.
- **You set what agents may do.** Each agent's permission mode decides what it may do on its own, and everything else comes to you as a prompt. An agent needs a grant before it starts or reaches another agent, and a container workspace can't reach your LAN or tailnet.
- **Secrets stay on the device.** Keys and tokens you give MaxHQ stay with the `maxd` that uses them, in files only your user can read.
- **No data collected about you.** MaxHQ never collects data about you. The one thing it can tell us, and only after you say yes, is that someone used it: at most one message a day with the kind of device, the version, and whether it's their first time that week, that month, ever or since 30 days after that. It has no ID and says nothing about how you use MaxHQ, and everything works the same if you say no. `maxd` never sends one. The [Privacy page](https://maxmb15.github.io/MaxHQ/privacy/) has it word for word.
- **Signed updates.** App updates and new `maxd` versions are signed, and `maxd` checks the signature before it runs one.

Some limits are worth knowing. Agents run with your user's permissions on each device. New agents on a Linux or Windows device start in Full access, which never asks, until you change that device's default. On Windows agents run without a sandbox, and the Windows installer has no code signature yet.

The [Security page](https://maxmb15.github.io/MaxHQ/security/) explains each part. To report a vulnerability, use GitHub's private reporting as [SECURITY.md](SECURITY.md) explains, not a public issue.

## Documentation

The [guide](guide/index.md) covers MaxHQ page by page, and the app's dispatcher answers how-to questions from it, so it matches the version you run.

| Page                                                 | What it covers                                                             |
| ---------------------------------------------------- | -------------------------------------------------------------------------- |
| [Getting started](guide/getting-started.md)          | What MaxHQ does, a tour of its window, and your first agent                |
| [Agents and the composer](guide/agents-composer.md)  | Starting agents, talking to them, answering them and keeping track of many |
| [The dispatcher](guide/dispatcher.md)                | Asking for work in plain words, plans you confirm, changes you can undo    |
| [Projects and workspaces](guide/projects.md)         | Projects, their settings, container workspaces and pull requests           |
| [Devices and links](guide/devices.md)                | Adding devices, `maxd`, links between devices and each device's settings   |
| [Local models](guide/local-models.md)                | Agents on models that run on your own hardware or a server you pick        |
| [Phones](guide/phones.md)                            | Pairing an iPhone or Android phone, what the phone app does, and pushes    |
| [Notes](guide/notes.md)                              | Markdown notes for you and a project's agents                              |
| [Terminals and ! commands](guide/terminals.md)       | Terminals beside an agent and commands from the composer                   |
| [Ports and forwards](guide/ports.md)                 | Ports agents listen on, and forwarding them to this computer               |
| [Skills](guide/skills.md)                            | The skill library, global skills and each project's skills                 |
| [Scheduled tasks](guide/scheduled-tasks.md)          | Prompts on a schedule, from a webhook or on GitHub events                  |
| [Notifications](guide/notifications.md)              | Alerts, sounds, the app's badge and phone pushes                           |
| [Runs that wait for your review](guide/approvals.md) | GitHub runs held for your review, such as a release's signing step         |
| [Permissions](guide/permissions.md)                  | What agents may do without asking, and how far agent tools go              |
| [Updates](guide/updates.md)                          | Keeping the app, `maxd` and the agent CLIs up to date                      |
| [Settings](guide/settings.md)                        | Every Settings page and what its labels do                                 |
| [Keyboard shortcuts](guide/shortcuts.md)             | Every key MaxHQ listens for                                                |
| [Troubleshooting](guide/troubleshooting.md)          | Devices that won't connect, expired sign-ins, limits and stuck agents      |

## Status

MaxHQ is pre-release software under active development. Releases come out often, and the protocol between the apps and `maxd` still changes between them. When a device's `maxd` is older than the app, the features that need a newer one say so, and Update everything in the sidebar's Devices view brings every device up to date.

The macOS and iPhone apps have had the most use. The Windows, Linux and Android apps are newer: CI builds and tests each of them on every change, but expect rough edges, and please [open an issue](../../issues/new/choose) when you hit one.

## Quality

Every merge to `main` is measured: test coverage for Rust and TypeScript, test counts, lint warnings, type errors, advisories, size and dependencies. The [quality page](https://maxmb15.github.io/MaxHQ/quality/) keeps the history, and the [test coverage page](https://maxmb15.github.io/MaxHQ/quality/coverage/) breaks coverage down by package, folder and file, with the full line-by-line reports. CI fails on any clippy or ESLint warning and on any type error.

## Build from source

You need Rust stable through [rustup](https://rustup.rs), Node 24, and pnpm 12 through Corepack. Then:

```sh
corepack enable
pnpm install
cargo build -p maxd
pnpm dev
```

`pnpm install` also points git at the hooks in `.githooks`. `pnpm dev` runs `tauri dev`, which builds the app and serves the frontend on `localhost:1420`. The app looks for `maxd` beside its own binary, so build `maxd` first. On a new computer, open its own device page and click Start maxd. To work on the frontend alone, `pnpm dev:web` serves it in a browser with sample data and no Rust.

<details>
<summary><b>System requirements for building</b></summary>

- One of:
    - macOS 15 or later, with the Xcode Command Line Tools.
    - Windows 10 or later, with the Visual Studio Build Tools' C++ workload and WebView2, which Windows 11 has already.
    - Linux with the GTK and WebKitGTK 4.1 development packages that `.github/actions/install-linux-deps/action.yml` lists.
- Rust stable, through [rustup](https://rustup.rs).
- Node 24 and pnpm 12. Run `corepack enable` and pnpm picks up the version in `package.json`.
- The agent CLIs you want, signed in on each device. A device's page in the app can install and update them.
- For a Linux host, x86_64 or aarch64 Linux with systemd. `maxd` runs as a systemd user service. Turn on lingering (`sudo loginctl enable-linger <user>`) to keep it running after you log out. The app tells you when it's off.
- On a Windows PC, `maxd` runs as a task that starts when you sign in.
- For container workspaces, Incus on a Linux host.
- For the iPhone app, Xcode, an Apple developer team and an iPhone. TestFlight uploads need Xcode 26.
- For the Android app, JDK 17, the Android SDK with the NDK version `apps/mobile/scripts/native.ts` pins, and `cargo-ndk`.

</details>

<details>
<summary><b>Release builds</b></summary>

`pnpm build` runs `tauri build`, which makes the app without `maxd` or the Linux binaries. `scripts/release/package-macos.sh` makes the full Mac bundle the releases ship, with both of them inside, and `scripts/release/package-desktop.mjs` makes the Windows and Linux installers. [.github/RELEASING.md](.github/RELEASING.md) explains the release pipeline.

</details>

<details>
<summary><b>Linux binaries for a dev build</b></summary>

Adding or updating a Linux device copies a static `maxd` built for musl. A dev build of the app reads them from the folder `MAXHQ_FLEET_BIN_DIR` names. Each file is named for its target, such as `maxd-x86_64-unknown-linux-musl`. A `SHA256SUMS` file beside them is optional, and when it's there the sums must match.

Build one on Linux with musl tools installed:

```sh
cargo build --release --locked -p maxd --target x86_64-unknown-linux-musl
```

The Linux binaries workflow builds the x86_64 file for every pull request and every push to `main` and `dev`. Download it with `gh run download` (the artifact is `maxd-linux-<commit>`), then start the app with the folder set:

```sh
MAXHQ_FLEET_BIN_DIR=/Users/me/maxd-linux pnpm dev
```

</details>

<details>
<summary><b>NixOS</b></summary>

The flake lives in `nix/`, so point a system flake at it with `?dir=nix`:

```nix
{
  inputs.maxhq.url = "github:<owner>/<repo>?dir=nix";

  outputs = { nixpkgs, maxhq, ... }: {
    nixosConfigurations.devbox = nixpkgs.lib.nixosSystem {
      system = "x86_64-linux";
      modules = [
        maxhq.nixosModules.default
        {
          services.maxd = {
            enable = true;
            user = "me";
            host = nixpkgs.lib.importTOML ./maxhq-host.toml;
          };
        }
      ];
    };
  };
}
```

`nix/maxhq-host.example.toml` shows every section of the host spec. `host` is optional. Without it the module only runs `maxd`.

</details>

<details>
<summary><b>iPhone app</b></summary>

Copy `apps/mobile/ios.local.example.json` to `apps/mobile/ios.local.json` and fill in your team ID and bundle ID. Git ignores that file. Then:

```sh
rustup target add aarch64-apple-ios aarch64-apple-ios-sim
pnpm mobile:dev --simulator   # or without --simulator for a connected iPhone
```

`mobile:dev` builds the Rust core, makes a new dev build when the native parts changed, and starts Metro. `pnpm mobile:install` puts a release build on your iPhone, and `pnpm mobile:testflight` uploads one with the account signed in to Xcode. If `pod install` crashes, set `LANG=en_US.UTF-8`.

</details>

<details>
<summary><b>Android app</b></summary>

The Android app's package name is the bundle ID from `apps/mobile/ios.local.json` when that file exists. With a phone or an emulator that `adb devices` lists:

```sh
rustup target add aarch64-linux-android x86_64-linux-android
cargo install cargo-ndk
pnpm mobile mobile:android:dev
```

`mobile:android:dev` builds the Rust core for both ABIs, makes a new debug APK when the native parts changed, installs it, and starts Metro. `pnpm mobile mobile:android:apk` makes the release APK. For pushes, put your Firebase project's `google-services.json` in `apps/mobile`. Git ignores it.

</details>

### Checks

```sh
pnpm test             # Rust tests, then the desktop, phone, shared, site and script tests
pnpm typecheck
pnpm lint
pnpm format:check
cargo fmt --all --check
cargo clippy --workspace --all-targets --locked -- -D warnings
pnpm check:licenses   # needs cargo-deny
```

The pre-commit hook and CI run the ones a change affects, and `pnpm check:all` runs every one. [CONTRIBUTING.md](CONTRIBUTING.md) has the details.

## Repository layout

| Path                | What it holds                                                                     |
| ------------------- | --------------------------------------------------------------------------------- |
| `apps/desktop`      | The desktop app: Tauri 2, React and TypeScript                                    |
| `apps/mobile`       | The phone app: Expo and React Native, calling the Rust core through UniFFI        |
| `packages/shared`   | TypeScript both apps use, including the bindings generated from the Rust types    |
| `counter`           | The Cloudflare worker that adds up how many devices use MaxHQ, after a yes        |
| `crates/daemon`     | `maxd`                                                                            |
| `crates/app`        | What both apps do apart from their windows                                        |
| `crates/client`     | Connecting to `maxd` over SSH, a socket or TLS, and setting up a new device       |
| `crates/core`       | Logic and storage shared by `maxd` and the app                                    |
| `crates/protocol`   | The wire types, which the TypeScript bindings and JSON Schemas are generated from |
| `crates/os`         | The system calls MaxHQ makes, behind one API for Unix and Windows                 |
| `crates/hold`       | The holder that keeps one agent CLI alive across `maxd` restarts                  |
| `crates/wire`       | One writer per connection, so control messages overtake file data                 |
| `crates/transfer`   | File and folder transfers that stay inside their folder                           |
| `crates/pq`         | Post-quantum key exchange for TLS and pushes, always beside X25519                |
| `crates/term`       | Headless terminal emulation                                                       |
| `crates/vm`         | The macOS test VM helper                                                          |
| `crates/workflow`   | The `maxhq.workflow` reader                                                       |
| `crates/mobile`     | The phone app's Rust side                                                         |
| `crates/fake-agent` | A stand-in agent CLI for tests and benchmarks                                     |
| `guide`             | The user guide, which the dispatcher answers from                                 |
| `site`              | The website, prerendered in five languages                                        |
| `scripts`           | Checks, release packaging and the jobs that feed the website's numbers            |
| `nix`               | A flake with `maxd`, a NixOS module and its VM test                               |
| `spec/workflow`     | The `maxhq.workflow` spec and its JSON Schemas                                    |

## Contributing

Bug reports, ideas and pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) covers the setup, the pre-commit hook, CI, protocol changes and commit messages. For a large change, open an issue first so we can agree on the approach.

## License

MaxHQ is under the [MIT License](LICENSE). The `maxhq.workflow` spec in `spec/workflow` is under the Apache License 2.0, as `spec/workflow/LICENSE` says. [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES) lists the third-party copyright notices.
