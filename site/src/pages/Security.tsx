// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { Cards, GuideLink } from "../components/Cards";
import {
	ArrowIcon,
	CodeIcon,
	DirectIcon,
	KeyIcon,
	LockIcon,
	PhoneIcon,
	PlugIcon,
	PromptIcon,
	ShieldIcon,
	SignedIcon,
	WarnIcon,
} from "../components/icons";
import { PageHead } from "../components/PageHead";
import { SectionHead } from "../components/SectionHead";
import { Connections } from "../components/security/Connections";
import { KeyLine } from "../components/security/KeyLine";
import { useI18n } from "../lib/i18n";
import { pathOf } from "../lib/routes";
import { advisoryUrl, buildUrl, guideUrl, securityUrl, useSite } from "../lib/site";

const SECTION = "clamp(28px, 3.4vw, 40px)";

/**
 * The security model for someone deciding whether to let MaxHQ onto their
 * machines: how each part connects, what each key may do, what agents ask
 * first, where secrets stay, how updates are checked, and the limits.
 * Keep each claim to what the code and the guide say today.
 */
export const Security = () => {
	const { locale, t } = useI18n();
	const site = useSite();
	const sections = [
		{ id: "no-middleman", label: t("No middleman") },
		{ id: "ssh", label: "SSH" },
		{ id: "local-socket", label: t("The local socket") },
		{ id: "phones", label: t("Phones") },
		{ id: "encryption", label: t("Encryption") },
		{ id: "agents", label: t("Agents") },
		{ id: "secrets", label: t("Secrets") },
		{ id: "updates", label: t("Signed updates") },
		{ id: "open-source", label: t("Open source") },
		{ id: "limits", label: t("Limits") },
		{ id: "report", label: t("Report a vulnerability") },
	];
	return (
		<>
			<div className="wrap" style={{ paddingTop: 56, paddingBottom: 40 }}>
				<PageHead
					eyebrow={t("Security")}
					title={t("Your SSH and your keys, with no server in between.")}
				>
					<p className="lede">
						{t(
							"MaxHQ runs agents on the machines you add, with your user's rights there. This page shows how it reaches each machine, what each key may do, what agents ask you first, and what it doesn't protect against."
						)}
					</p>
					<nav aria-label={t("On this page")} className="jump">
						<ul>
							{sections.map((section) => (
								<li key={section.id}>
									<a href={`#${section.id}`}>{section.label}</a>
								</li>
							))}
						</ul>
					</nav>
				</PageHead>
			</div>

			<section aria-labelledby="map-title" className="deep-band">
				<div className="wrap stack" style={{ gap: 24 }}>
					<SectionHead
						id="map-title"
						eyebrow={t("At a glance")}
						title={t("What connects to what, and what guards it")}
						size="clamp(24px, 2.6vw, 30px)"
					/>
					<Connections />
				</div>
			</section>

			<div className="wrap page" style={{ gap: 96 }}>
				<section id="no-middleman" aria-labelledby="middleman-title" className="stack">
					<SectionHead
						id="middleman-title"
						icon={<DirectIcon />}
						eyebrow={t("No middleman")}
						title={t("No MaxHQ server, account or relay")}
						size={SECTION}
					>
						<p className="lede">
							{t(
								"MaxHQ is an app on your computer and your phone, and a service called maxd on each device you add. They talk to each other directly. None of it passes through a server of ours."
							)}
						</p>
					</SectionHead>
					<Cards
						items={[
							{
								title: t("No account"),
								body: t(
									"You don't sign up for anything. The app keeps its own keys on your computer, and each maxd keeps its device's settings."
								),
							},
							{
								title: t("No relay"),
								body: t(
									"The desktop app reaches devices over your SSH, and a phone over SSH or the device's own TLS endpoint. Pushes go through Apple or Google with your own key."
								),
							},
							{
								title: t("No data collected about you"),
								body: t(
									"MaxHQ never collects data about you. The one thing it can tell us, and only after you say yes, is that someone used it. maxd sends us nothing. The agent CLIs still talk to their own vendors, as they do without MaxHQ."
								),
							},
						]}
					/>
					<GuideLink
						href={pathOf("privacy", locale)}
						label={t("What a yes sends, word for word")}
					/>
				</section>

				<section id="ssh" aria-labelledby="ssh-title" className="stack">
					<SectionHead
						id="ssh-title"
						icon={<KeyIcon />}
						eyebrow="SSH"
						title={t("Your own ssh, and a key that runs one command")}
						size={SECTION}
					>
						<p className="lede">
							{t(
								"The app runs the ssh on your computer, so your config, keys and jump hosts apply. It sets a device up with your login, then connects with a key of its own that can do one thing."
							)}
						</p>
					</SectionHead>
					<KeyLine />
					<Cards
						items={[
							{
								title: t("You confirm new host keys"),
								body: t(
									"If ssh doesn't know a host yet, MaxHQ shows its key and runs nothing there until you trust it. No answer in 10 minutes counts as Don't trust."
								),
							},
							{
								title: t("Devices link with their own keys"),
								body: t(
									"Each device reaches your others with a key of its own, which runs only maxd proxy for that device. A link opens for a call and closes when nothing uses it."
								),
							},
							{
								title: t("Removing a device"),
								body: t(
									"Remove device makes your other devices take out its key, cut their link to it and stop what it started on them."
								),
							},
						]}
					/>
					<GuideLink
						href={guideUrl(site, "devices")}
						label={t("Devices and links in the guide")}
					/>
				</section>

				<section id="local-socket" aria-labelledby="socket-title" className="stack">
					<SectionHead
						id="socket-title"
						icon={<PlugIcon />}
						eyebrow={t("The local socket")}
						title={t("Only programs you trust can control maxd")}
						size={SECTION}
					>
						<p className="lede">
							{t(
								"On each computer, the app talks to maxd over a local socket. A program that connects has to prove it holds a key the device trusts."
							)}
						</p>
					</SectionHead>
					<Cards
						items={[
							{
								title: t("Your user only"),
								body: t(
									"On macOS and Linux it's a Unix socket in a folder only your user can open. On Windows it's a named pipe that lets in your user alone and refuses remote clients."
								),
							},
							{
								title: t("App keys"),
								body: t(
									"A program proves it holds an app key by signing a fresh random challenge. The app keeps its key in the Keychain on a Mac, Credential Manager on Windows and the system keyring on Linux."
								),
							},
							{
								title: t("New programs ask first"),
								body: t(
									"A program without a trusted key waits while MaxHQ asks you, with what the device knows about it. No answer in 10 minutes counts as Don't allow."
								),
							},
						]}
					/>
				</section>

				<section id="phones" aria-labelledby="phones-title" className="stack">
					<SectionHead
						id="phones-title"
						icon={<PhoneIcon />}
						eyebrow={t("Phones")}
						title={t("A phone does only what you let it")}
						size={SECTION}
					/>
					<Cards
						items={[
							{
								title: t("One-time pairing"),
								body: t(
									"Pair with a QR code from your computer. It works once, for 10 minutes, and the phone reaches only the devices you tick."
								),
							},
							{
								title: t("SSH or pinned TLS"),
								body: t(
									"Over SSH, the phone's key runs only maxd proxy. With a device's network access on, the phone pins its certificate at pairing, and its token works only with proofs signed by the phone's key. Revoke ends it."
								),
							},
							{
								title: t("Limited until you allow more"),
								body: t(
									"A phone follows and answers agents. Starting agents, setting Auto or Full access, running commands and opening shells need Let this phone do everything, which is off by default."
								),
							},
							{
								title: t("Pushes with your own keys"),
								body: t(
									"Each device pushes through your own APNs key or Firebase project. Apple and Google see only that an agent needs you. The rest is sealed to the phone's key. Each button waits until the phone is unlocked."
								),
							},
						]}
					/>
					<GuideLink href={guideUrl(site, "phones")} label={t("Phones in the guide")} />
				</section>

				<section id="encryption" aria-labelledby="encryption-title" className="stack">
					<SectionHead
						id="encryption-title"
						icon={<LockIcon />}
						eyebrow={t("Encryption")}
						title={t("A recording made today stays closed later")}
						size={SECTION}
					>
						<p className="lede">
							{t(
								"Someone could record a connection now and open it with a quantum computer years from now. So MaxHQ agrees on its keys with ML-KEM-768 and X25519 together, and a recording stays closed while either one holds."
							)}
						</p>
					</SectionHead>
					<Cards
						items={[
							{
								title: t("Connections"),
								body: t(
									"A device's network access, HTTPS and MaxHQ's SSH do this by default where the other end can. A device needs OpenSSH 9.0 or later, or 9.9 for a phone or a Windows PC. Other programs' ssh on a Mac, such as an editor's, keeps Apple's order, which starts with a classical exchange."
								),
							},
							{
								title: t("Pushes"),
								body: t(
									"What a push says passes through Apple or Google, so it's sealed the same way, to an Android phone and to an iPhone on iOS 26 or later."
								),
							},
							{
								title: t("Older versions"),
								body: t(
									"An end that lacks ML-KEM gets X25519 alone, as an older iPhone's pushes do. The card on a device's connection dot says Post-quantum or Standard when MaxHQ can tell."
								),
							},
							{
								title: t("Signatures come later"),
								body: t(
									"Updates, app keys and SSH keys still use Ed25519 signatures. Nobody can break those after the fact, so they change once the tools that check them can."
								),
							},
						]}
					/>
				</section>

				<section id="agents" aria-labelledby="agents-title" className="stack">
					<SectionHead
						id="agents-title"
						icon={<PromptIcon />}
						eyebrow={t("Agents")}
						title={t("Each agent's mode decides what it asks you first")}
						size={SECTION}
					>
						<p className="lede">
							{t(
								"Agents do what their CLI's permission settings allow, with your user's rights on each device. MaxHQ passes their prompts on to you."
							)}
						</p>
					</SectionHead>
					<Cards
						items={[
							{
								title: t("Permission modes"),
								body: t(
									"Each agent runs in a mode: Ask first, Accept edits, Auto, Plan only or Full access. Its prompts come to your computer and your phone as cards."
								),
							},
							{
								title: t("What Auto allows"),
								body: t(
									"Commands that only read, inside the agent's folders, and the repo's own test, build and lint scripts. Everything else still asks."
								),
							},
							{
								title: t("Files that run later"),
								body: t(
									"In Accept edits and Auto, Cursor and other ACP agents ask before they change git hooks, CI workflows, editor tasks or package manager hooks."
								),
							},
							{
								title: t("Containers kept off your network"),
								body: t(
									"Agents start in an Incus workspace only once a check shows it reaches the internet and nothing private. An agent that wants to reach outside it asks first."
								),
							},
							{
								title: t("Agents that run agents"),
								body: t(
									"An agent starts, messages or stops other agents only once you allow it, on the devices and to the depth you pick."
								),
							},
							{
								title: t("Requests you didn't prompt"),
								body: t(
									"When an agent asks to reach an agent you never named, the card warns that the idea may come from text it read, puts Deny first and offers no Always."
								),
							},
							{
								title: t("Keys for outside tools"),
								body: t(
									"An access key lets a bot or script run agents through maxd mcp, within the limits you set. Revoke stops every tool that uses it."
								),
							},
							{
								title: t("Visuals stay offline"),
								body: t(
									"An agent's HTML visual runs in a sandboxed frame with no network. A blocked host loads only when you click Load this time."
								),
							},
						]}
					/>
					<GuideLink
						href={guideUrl(site, "permissions")}
						label={t("Permissions in the guide")}
					/>
				</section>

				<section id="secrets" aria-labelledby="secrets-title" className="stack">
					<SectionHead
						id="secrets-title"
						icon={<LockIcon />}
						eyebrow={t("Secrets")}
						title={t("Secrets stay with the maxd that uses them")}
						size={SECTION}
					/>
					<Cards
						items={[
							{
								title: t("Kept on the device"),
								body: t(
									"maxd keeps OpenRouter keys, Claude setup-tokens and GitLab sign-ins on the device that uses them, each in a file only your user can read. It never writes their values to a log."
								),
							},
							{
								title: t("Tokens that stay put"),
								body: t(
									"A GitLab token never leaves maxd. The app, your other devices, containers and agents never see it. The app keeps no copy of a setup-token it sends."
								),
							},
							{
								title: t("Values you type for an agent"),
								body: t(
									"When an agent asks you for a secret, maxd writes it to a file only your user can read, outside every repository. The agent gets the path, not the value. maxd deletes the file when the agent stops, or after 24 hours by default."
								),
							},
						]}
					/>
				</section>

				<section id="updates" aria-labelledby="updates-title" className="stack">
					<SectionHead
						id="updates-title"
						icon={<SignedIcon />}
						eyebrow={t("Signed updates")}
						title={t("Signed, and checked before anything runs")}
						size={SECTION}
					/>
					<Cards
						items={[
							{
								title: t("App updates"),
								body: t(
									"The release key signs each update, and the app checks the signature before it installs one. Apple notarizes the Mac app, which also carries a Developer ID signature."
								),
							},
							{
								title: t("maxd on your devices"),
								body: t(
									"Update everything sends a new maxd with the release's signed list of builds. The maxd already there runs it only if the signature holds, the version isn't older and the list names its SHA-256. MaxHQ asks before it sends a build no release signed."
								),
							},
							{
								title: t("The model catalog"),
								body: t(
									"The release key signs the list of local models too, and maxd checks each model file against its SHA-256 as it downloads."
								),
							},
							{
								title: t("Builds hold no keys"),
								body: t(
									"The jobs that build a release get no secrets. Separate jobs sign after one approval, and run nothing the builds made."
								),
							},
						]}
					/>
					<GuideLink href={guideUrl(site, "updates")} label={t("Updates in the guide")} />
				</section>

				<section id="open-source" aria-labelledby="source-title" className="stack">
					<SectionHead
						id="source-title"
						icon={<CodeIcon />}
						eyebrow={t("Open source")}
						title={t("Read the code, or build it yourself")}
						size={SECTION}
					/>
					<div className="card source-card">
						<p style={{ margin: 0, color: "#b8c0cc", flex: "1 1 420px" }}>
							{t(
								"MaxHQ is MIT licensed, and every line that runs on your devices is in the repository. Each merge to main is measured: coverage, tests, lint and dependency checks."
							)}
						</p>
						<div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
							<a className="btn btn-s" href={pathOf("quality", locale)}>
								{t("Code quality")}
							</a>
							<a className="btn btn-s" href={pathOf("coverage", locale)}>
								{t("Test coverage")}
							</a>
							<a className="btn btn-s" href={buildUrl(site)}>
								{t("Build from source")}
							</a>
						</div>
					</div>
				</section>

				<section id="limits" aria-labelledby="limits-title" className="stack">
					<SectionHead
						id="limits-title"
						icon={<WarnIcon />}
						eyebrow={t("Limits")}
						title={t("What MaxHQ doesn't stop")}
						size={SECTION}
					>
						<p className="lede">{t("Read these before you add a device.")}</p>
					</SectionHead>
					<div className="card notes-card limits-card">
						<ul>
							<li>
								{t(
									"Agents run with your user's permissions on every device you add. They read files, run commands and reach the network as their mode allows."
								)}
							</li>
							<li>
								{t(
									"New agents on a Linux or Windows device start in Full access, which never asks. Change Default mode on the device's New agents card."
								)}
							</li>
							<li>
								{t(
									"Agents on Windows run without a sandbox, so a command you let one run can do whatever your user can. They still ask as their permission mode says."
								)}
							</li>
							<li>
								{t(
									"Any agent on a device can read your other agents' conversations until you turn that off on the Other agents card."
								)}
							</li>
							<li>
								{t(
									"On Windows and Linux, maxd doesn't check a connecting program's code signature, and a device that trusts no app key yet takes the first one offered."
								)}
							</li>
							<li>
								{t(
									"The Windows installer has no code signature yet, so SmartScreen warns the first time. The updater still checks each update's signature."
								)}
							</li>
							<li>
								{t(
									"MaxHQ is pre-release. Fixes go into the next release, with no backports."
								)}
							</li>
						</ul>
					</div>
				</section>

				<section id="report" aria-labelledby="report-title" className="stack">
					<SectionHead
						id="report-title"
						icon={<ShieldIcon />}
						eyebrow={t("Report a vulnerability")}
						title={t("Found a problem? Report it privately.")}
						size={SECTION}
					/>
					<div className="card source-card">
						<p style={{ margin: 0, color: "#b8c0cc", flex: "1 1 420px" }}>
							{t(
								"Use the Security tab on GitHub, not a public issue. Say what an attacker can do and what they need first, the commit you tested, and the steps or a test that shows it. The policy says what's in scope."
							)}
						</p>
						<div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
							<a className="btn btn-p" href={advisoryUrl(site)}>
								{t("Report a vulnerability")}
								<ArrowIcon />
							</a>
							<a className="btn btn-s" href={securityUrl(site)}>
								{t("Security policy")}
							</a>
						</div>
					</div>
				</section>
			</div>
		</>
	);
};
