// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { useI18n } from "../../lib/i18n";
import { ArrowIcon, CheckIcon } from "../icons";
import { Reveal } from "../Reveal";

type Link = { from: string; to: string; via: string; guards: string[]; section: string };

/**
 * Each connection MaxHQ makes, what it runs over, and what guards it, with
 * a link to the section that explains it. None of them goes through a
 * server of MaxHQ's own.
 */
export const Connections = () => {
	const { t } = useI18n();
	const links: Link[] = [
		{
			from: t("MaxHQ app"),
			to: t("maxd on this computer"),
			via: t("Unix socket or named pipe"),
			guards: [t("Your user only"), t("A trusted app key"), t("New programs ask first")],
			section: "local-socket",
		},
		{
			from: t("MaxHQ app"),
			to: t("maxd on a Linux host or Windows PC"),
			via: t("your own ssh"),
			guards: [t("Host keys you confirm"), t("A key that runs only maxd proxy")],
			section: "ssh",
		},
		{
			from: "maxd",
			to: t("maxd on your other devices"),
			via: t("SSH, with each device's own key"),
			guards: [t("A key that runs only maxd proxy"), t("Cut when you remove a device")],
			section: "ssh",
		},
		{
			from: t("Phone app"),
			to: "maxd",
			via: t("SSH or pinned TLS"),
			guards: [
				t("One-time pairing"),
				t("A token bound to the phone's key"),
				t("Revoke at any time"),
			],
			section: "phones",
		},
		{
			from: "maxd",
			to: t("Phone app"),
			via: t("APNs or Firebase"),
			guards: [t("Your own push key"), t("Sealed to the phone")],
			section: "phones",
		},
		{
			from: t("GitHub releases"),
			to: t("The app and maxd"),
			via: "HTTPS",
			guards: [t("Signed with the release key"), t("Checked before install")],
			section: "updates",
		},
	];
	return (
		<Reveal>
			<ul className="conns">
				{links.map((link) => (
					<li key={`${link.from}-${link.to}`} className="card conn">
						<div className="conn-route">
							<a className="conn-ends" href={`#${link.section}`}>
								<span>{link.from}</span>
								<ArrowIcon />
								<span className="sr-only">{t("to")}</span>
								<span>{link.to}</span>
							</a>
							<span className="mono small">{link.via}</span>
						</div>
						<ul className="conn-guards">
							{link.guards.map((guard) => (
								<li key={guard}>
									<CheckIcon />
									{guard}
								</li>
							))}
						</ul>
					</li>
				))}
			</ul>
		</Reveal>
	);
};
