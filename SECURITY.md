# Security policy

## Reporting a vulnerability

Please report security problems privately through GitHub. Open the repository's Security tab and click "Report a vulnerability". Don't open a public issue or pull request for them.

A useful report says:

- what an attacker can do, and what they need first (a network position, a paired phone, a shell on one of your devices)
- the commit you tested
- steps or a test that shows it

I read every report, but I can't promise a reply time. Once I've looked at it, I'll tell you what I plan to do.

## Supported versions

MaxHQ is pre-release. Fixes go into the next release, and only the latest release gets them. There are no backports to older versions. The app updates itself, and Update everything in the sidebar's Devices view updates `maxd` and the agent CLIs on your devices.

## Scope

These are in scope:

- `maxd`: its local socket, `maxd proxy` and the key checks behind it, links between devices, the network access endpoints for phones, the webhook listener, and the guest `maxd` in container workspaces
- the desktop apps for macOS, Windows and Linux, including what their web view can reach on disk and the program admission prompts
- the iPhone and Android apps, and the Rust core they share with the desktop apps
- WSL devices: the `maxd` the app installs in a distribution and the `wsl.exe` channel to it
- the updater, the signatures on app and `maxd` updates, and the checks that run before a new `maxd` starts
- pairing a phone, network access tokens, and the TLS pinning between them
- adding a device: the host key check, the `maxd` it copies there, and the forced-command key it adds to `authorized_keys`
- agent tools that start or message other agents, the grants and permission checks on them, and `maxd mcp` with its access keys
- the secrets `maxd` keeps for you, such as OpenRouter keys, Claude setup-tokens, GitLab tokens and the values you type for an agent's action
- the promise that MaxHQ never collects data about you, and the one message the apps send after someone says yes, and the counter in `counter/`: anything sent without a yes, anything in the message past what the [Privacy page](https://maxmb15.github.io/MaxHQ/privacy/) lists, or a way to tie a count to a person or a device
- the web views that show agents' HTML visuals, and the rule that keeps them off the network unless you let a host through
- the claude.ai page tools that Claude agents can use once you allow them
- `maxd host apply`, `maxd service install`, `maxd service start-at`, which `sudo` runs on a Mac, and the NixOS module

## What MaxHQ does by design

The agents MaxHQ starts are Claude Code, Codex, Cursor and other agent CLIs. They read files, run commands and reach the network with the permissions of the user that runs them, on every device you add. That's what they're for. Each CLI's own permission settings decide what it may do without asking, and MaxHQ passes its prompts on to you. An agent doing what its settings allow isn't a MaxHQ vulnerability. MaxHQ letting an agent or another program past a check it should have stopped at is one.

Agents on Windows run without a sandbox, so a command you let one run can do whatever your user can. That is a known limit, not a vulnerability.

Problems in the agent CLIs themselves, or in OpenSSH, Tailscale, Incus, WSL, GitHub, GitLab, the model servers you connect, macOS, Windows or Linux, belong with those projects. If MaxHQ uses one of them in an unsafe way, that's in scope here.
