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

## Encryption

Someone can record encrypted traffic now and open it once quantum computers can break the key exchange. So where both ends have it, MaxHQ agrees on keys with ML-KEM-768 and X25519 together, and a recording stays closed while either one holds. ML-KEM never runs alone, and an end without it gets a classical exchange.

- TLS, for network access and for HTTPS to services such as GitHub and APNs: X25519MLKEM768.
- SSH from the desktop app on macOS and Linux: the system's OpenSSH, asked for the post-quantum exchanges it has before any other. That's `mlkem768x25519-sha256`, or `sntrup761x25519-sha512` when either end is older than OpenSSH 9.9. The device needs OpenSSH 9.0 or later. An order in your own `~/.ssh/config` stands, and so does a machine's list that leaves these out, as one for FIPS does. A jump host's own connection keeps your ssh's order; what goes through it is encrypted to the device as above.
- SSH between devices: the system's OpenSSH with the order it comes with, which starts with the same exchanges from OpenSSH 9.0 on. Both devices need that version, or the exchange is a classical one.
- SSH with MaxHQ's own client or server, on phones, on Windows and in container workspaces: `mlkem768x25519-sha256` only. A phone or a Windows PC needs OpenSSH 9.9 or later on the device.
- Not covered: ssh that other programs start, such as an editor's to a device, git's, or your own in a terminal. They use your ssh's order, and macOS puts a classical exchange, `ecdh-sha2-nistp256`, first in its own.
- Pushes: HPKE (RFC 9180) with X-Wing, for Android phones and for iPhones on iOS 26 and later. Other iPhones, and phones whose app is from before this, get X25519, HKDF-SHA256 and ChaCha20-Poly1305. A push's timing and size, the agent's ID and the kind of notification aren't sealed.

These still use classical signatures, which nobody can forge after the fact: the signatures on updates (Ed25519), app keys, SSH host and user keys, and the certificate for network access. They hold until someone has such a computer, and change once the tools that check them read a post-quantum kind.

The ML-KEM, X-Wing and HPKE code comes from the Rust crates `ml-kem`, `x-wing` and `hpke`, and from CryptoKit on iPhones. The three crates have had no independent audit, which is one more reason X25519 always runs beside them.

## What MaxHQ does by design

The agents MaxHQ starts are Claude Code, Codex, Cursor and other agent CLIs. They read files, run commands and reach the network with the permissions of the user that runs them, on every device you add. That's what they're for. Each CLI's own permission settings decide what it may do without asking, and MaxHQ passes its prompts on to you. An agent doing what its settings allow isn't a MaxHQ vulnerability. MaxHQ letting an agent or another program past a check it should have stopped at is one.

Agents on Windows run without a sandbox, so a command you let one run can do whatever your user can. That is a known limit, not a vulnerability.

Problems in the agent CLIs themselves, or in OpenSSH, Tailscale, Incus, WSL, GitHub, GitLab, the model servers you connect, macOS, Windows or Linux, belong with those projects. If MaxHQ uses one of them in an unsafe way, that's in scope here.
