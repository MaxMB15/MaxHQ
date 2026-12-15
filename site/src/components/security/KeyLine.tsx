// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { useI18n } from "../../lib/i18n";

/**
 * The line MaxHQ writes to a Linux device's authorized_keys, split into its
 * parts, each with what it does. The line is the one
 * crates/core/src/authorized_keys builds, with a made-up home folder and a
 * shortened key.
 */
export const KeyLine = () => {
	const { t } = useI18n();
	const parts = [
		{
			code: "restrict",
			body: t("Turns off terminals and port, agent and X11 forwarding."),
		},
		{
			code: 'command="…/maxd proxy"',
			body: t(
				"Whatever the connection asks to run, sshd runs maxd proxy instead. The key can't open a shell."
			),
		},
		{
			code: "ssh-ed25519 AAAA…",
			body: t("A key the app made for itself, not one of yours."),
		},
		{
			code: "maxhq",
			body: t("MaxHQ's tag. It changes only lines that end in one of its tags."),
		},
	];
	return (
		<figure className="card keyline">
			<figcaption className="small">
				{t("The line MaxHQ adds to ~/.ssh/authorized_keys on a Linux device")}
			</figcaption>
			<code className="keyline-code mono">
				<span className="kl kl-1">restrict</span>,
				<span className="kl kl-2">command="/home/you/.local/bin/maxd proxy"</span>{" "}
				<span className="kl kl-3">ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI…</span>{" "}
				<span className="kl kl-4">maxhq</span>
			</code>
			<ol className="keyline-parts">
				{parts.map((part, index) => (
					<li key={part.code}>
						<span className={`kl-num kl-${index + 1}`} aria-hidden="true">
							{index + 1}
						</span>
						<div>
							<code className="mono">{part.code}</code>
							<p>{part.body}</p>
						</div>
					</li>
				))}
			</ol>
			<p className="small" style={{ margin: 0 }}>
				{t(
					"On Windows the line names maxd.exe by its full path. Each linked device and each phone gets a line like it, for maxd proxy under its own name."
				)}
			</p>
		</figure>
	);
};
