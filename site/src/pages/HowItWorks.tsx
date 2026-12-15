// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import type { ReactNode } from "react";
import { Cards, GuideLink } from "../components/Cards";
import { Command } from "../components/Command";
import { Topology } from "../components/how/Topology";
import { ArrowIcon } from "../components/icons";
import { PageHead } from "../components/PageHead";
import { SectionHead } from "../components/SectionHead";
import { useI18n } from "../lib/i18n";
import { pathOf } from "../lib/routes";
import { guideUrl, useSite } from "../lib/site";

const SECTION = "clamp(28px, 3.4vw, 40px)";

const Step = ({ title, children }: { title: string; children: ReactNode }) => (
	<li className="step">
		<h3 className="h">{title}</h3>
		{children}
	</li>
);

/** The apps, maxd on each device, how they reach each other, and where trust comes in. */
export const HowItWorks = () => {
	const { locale, t } = useI18n();
	const site = useSite();
	return (
		<>
			<div className="wrap" style={{ paddingTop: 56, paddingBottom: 48 }}>
				<PageHead
					eyebrow={t("How it works")}
					title={t("One small daemon on every device. Your SSH in between.")}
				>
					<p className="lede">
						{t(
							"A daemon called maxd starts the agent CLIs and keeps them running. The app reaches each maxd through your own ssh, so your config, keys and jump hosts apply. There's no MaxHQ server in the middle."
						)}
					</p>
				</PageHead>
			</div>

			<section aria-label={t("How the parts connect")} className="deep-band">
				<div className="wrap">
					<Topology />
				</div>
			</section>

			<div className="wrap page" style={{ gap: 96 }}>
				<section id="pieces" aria-labelledby="pieces-title" className="stack">
					<SectionHead
						id="pieces-title"
						eyebrow={t("The pieces")}
						title={t("What runs where")}
						size={SECTION}
					/>
					<Cards
						items={[
							{
								title: t("The apps"),
								body: t(
									"The desktop app runs on macOS, Windows and Linux, and the phone app on iPhone and Android. Both show what each maxd reports, and send your answers back."
								),
							},
							{
								title: "maxd",
								body: t(
									"MaxHQ's service on each device. It runs the agents, keeps their history, and serves the app, your phone and your other devices. It starts as a login item on a Mac, a task at sign-in on Windows, and a systemd user service on Linux."
								),
							},
							{
								title: t("The holder"),
								body: t(
									"Each agent CLI runs inside a small holder process. When you quit the app or maxd restarts for an update, the holder keeps the CLI working, and maxd picks it up again."
								),
							},
							{
								title: t("The local socket"),
								body: t(
									"The app talks to the maxd on the same computer over a Unix socket, or a named pipe on Windows. MaxHQ asks you before a program it doesn't know connects."
								),
							},
							{
								title: t("Links between devices"),
								body: t(
									"Each device you add links to the others, over SSH with the device's own key. Agents use the links to reach agents elsewhere, and notes sync over them, even with the app closed."
								),
							},
						]}
					/>
				</section>

				<section id="restarts" aria-labelledby="restarts-title" className="stack">
					<SectionHead
						id="restarts-title"
						eyebrow={t("Restarts")}
						title={t("What a restart stops, and what it doesn't")}
						size={SECTION}
					/>
					<Cards
						items={[
							{
								title: t("Restarting MaxHQ"),
								body: t(
									"Holders run apart from maxd, so agents work on through an update, a crash or a restart of maxd. maxd reconnects and reads on from the last line it saw. Terminals carry on too."
								),
							},
							{
								title: t("Rebooting the machine"),
								body: t(
									"A reboot stops every CLI. Once maxd is back, it resumes agents from their saved sessions and tells the busy ones what got cut off. Agents you paused stay paused. If any were busy, you get one notification for all of them."
								),
							},
							{
								title: t("When maxd starts"),
								body: t(
									"On a Mac or a Windows PC, maxd starts when you log in, so agents wait until then. On Linux it starts at boot if lingering is on, and at login if it isn't."
								),
							},
							{
								title: t("What it can't save"),
								body: t(
									"A command that a reboot stops halfway stays half done. An agent that can't start again, such as one whose folder is gone, shows why and waits for you. A local model MaxHQ runs on your Mac stops with maxd and loads again at the next request."
								),
							},
						]}
					/>
				</section>

				<section id="add-a-device" aria-labelledby="add-title" className="stack">
					<SectionHead
						id="add-title"
						eyebrow={t("Adding a device")}
						title={t("A Linux machine, from SSH login to agents")}
						size={SECTION}
					>
						<p className="lede">
							{t(
								"All you need is an SSH login to the machine. The app does the rest, and shows each step as it runs."
							)}
						</p>
					</SectionHead>
					<ol className="steps">
						<Step title={t("Pick the host")}>
							<p>
								{t(
									"Click Add device and pick a host from your SSH config, or type user@host the way ssh takes it. With Tailscale, your tailnet's machines show up too."
								)}
							</p>
						</Step>
						<Step title={t("Check its host key")}>
							<p>
								{t(
									"If ssh doesn't know the host yet, MaxHQ shows its key. Compare it with what the host prints, then trust it. Nothing runs on the host until you do."
								)}
							</p>
							<Command label={t("On the host")}>
								ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub
							</Command>
						</Step>
						<Step title={t("MaxHQ copies maxd")}>
							<p>
								{t(
									"The app carries a static maxd for x86_64 and arm64 Linux. It copies the one for the host's processor and starts it as a systemd user service. There's nothing to install by hand."
								)}
							</p>
						</Step>
						<Step title={t("It adds a key that only runs maxd proxy")}>
							<p>
								{t(
									"MaxHQ adds a key of its own to authorized_keys, with a forced command that allows nothing but maxd proxy. The key reaches maxd and can't open a shell. From then on, the app connects with it."
								)}
							</p>
						</Step>
						<Step title={t("Keep maxd running after you log out")}>
							<p>
								{t(
									"If lingering is off, the dialog says so and gives you the command with your user name. Run it once on the host."
								)}
							</p>
							<Command label={t("On the host")}>
								sudo loginctl enable-linger $USER
							</Command>
						</Step>
					</ol>
					<p style={{ margin: 0, color: "#b8c0cc", maxWidth: 760 }}>
						{t(
							"A Windows PC joins the same way, through the OpenSSH Server that comes with Windows. MaxHQ can't set up a Mac over SSH yet."
						)}
					</p>
					<GuideLink
						href={guideUrl(site, "devices")}
						label={t("Devices and links in the guide")}
					/>
				</section>

				<section id="wsl-and-containers" aria-labelledby="inner-title" className="stack">
					<SectionHead
						id="inner-title"
						eyebrow={t("WSL and containers")}
						title={t("Devices inside devices")}
						size={SECTION}
					/>
					<Cards
						items={[
							{
								title: t("WSL distributions"),
								body: t(
									"On Windows, each WSL 2 distribution is a device of its own, with maxd running inside it. MaxHQ reaches one on this PC through wsl.exe, without SSH, and one on another PC over SSH to that PC. The distribution needs systemd."
								),
							},
							{
								title: t("Incus containers"),
								body: t(
									"On a Linux host with Incus, MaxHQ makes workspace containers that hold a clone of a project. Each runs a guest maxd, so its agents show up like any other. An agent inside asks before it reaches outside the container."
								),
							},
						]}
					/>
					<GuideLink
						href={guideUrl(site, "projects")}
						label={t("Projects and workspaces in the guide")}
					/>
				</section>

				<section id="phones" aria-labelledby="phones-title" className="stack">
					<SectionHead
						id="phones-title"
						eyebrow={t("Phones")}
						title={t("How phones reach your devices")}
						size={SECTION}
					/>
					<Cards
						items={[
							{
								title: t("Pairing"),
								body: t(
									"Pair from Settings on your computer with a QR code that works once, for 10 minutes. The phone then lists the devices you picked."
								),
							},
							{
								title: t("SSH or pinned TLS"),
								body: t(
									"By default the phone reaches each device over SSH. Turn on a device's network access, and phones on the same network or tailnet reach it directly, over TLS pinned at pairing."
								),
							},
							{
								title: t("Pushes with your own keys"),
								body: t(
									"Each device pushes to the phone itself, with your own APNs key for an iPhone or Firebase project for Android. What a push says is sealed to the phone's own key."
								),
							},
							{
								title: t("Limited until you allow more"),
								body: t(
									"A phone can follow and answer agents. Starting agents, changing settings and forwarding ports need Let this phone do everything, which is off by default."
								),
							},
						]}
					/>
					<GuideLink href={guideUrl(site, "phones")} label={t("Phones in the guide")} />
				</section>

				<section id="trust" aria-labelledby="trust-title" className="stack">
					<SectionHead
						id="trust-title"
						eyebrow={t("Trust")}
						title={t("Your machines, your keys, your code.")}
						size={SECTION}
					>
						<p className="lede">
							{t(
								"There's no MaxHQ server in between, the key MaxHQ adds runs only maxd proxy, and updates are signed. The security page covers each part and its limits."
							)}
						</p>
					</SectionHead>
					<div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
						<a className="btn btn-s" href={pathOf("security", locale)}>
							{t("Read the security model")}
							<ArrowIcon />
						</a>
						<a className="btn btn-p" href={pathOf("download", locale)}>
							{t("Download")}
						</a>
					</div>
				</section>
			</div>
		</>
	);
};
