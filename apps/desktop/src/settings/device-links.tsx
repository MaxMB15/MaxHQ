// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The device links in a device's settings: each other device it links to,
// where the link stands, and a button that turns the pair off or allows
// it again. A device that waits hears once it's back.

import { useQuery, useQueryClient } from "@tanstack/react-query";

import { useServices } from "@/app/services";
import { useAction } from "@maxhq/shared/lib/use-action";
import type { DeviceId, PeerLink } from "@maxhq/shared/bindings";
import { linkAction, linkSub } from "@maxhq/shared/settings/device-links";

import { ConfirmButton, Row, SECONDARY, Section } from "./controls";
import { failureOf } from "./result";
import { t as translate, useI18n } from "@maxhq/shared/i18n";

const LINKS = "device-links";

/** The device links section, or nothing when there's no other device. */
export const DeviceLinks = ({ device, name }: { device: DeviceId; name: string }) => {
	useI18n();
	const { source } = useServices();
	const queries = useQueryClient();
	const links = useQuery({
		queryKey: [LINKS, device],
		queryFn: () => source.listDeviceLinks(device),
	});
	const { busy, noteAt, run } = useAction();
	const result = links.data;
	if (!result || (result.status === "ok" && result.data.length === 0)) return null;

	const press = async (link: PeerLink) => {
		await run(null, () => source.setDeviceLink(device, link.peer, linkAction(link).on), {
			at: link.peer,
			failed: translate("Couldn't change it. Try again."),
		});
		// Both devices' lists change.
		await queries.invalidateQueries({ queryKey: [LINKS] });
	};

	return (
		<Section
			title={translate("Device links")}
			label={translate("Device links for {{name}}", { name: name })}
			hint={translate("Lets agents here reach agents on the others")}
		>
			{result.status === "error" ? (
				<Row title={translate("Device links")} sub={failureOf(result)} />
			) : (
				result.data.map((link) => (
					<Row
						key={link.peer}
						title={<span className="selectable">{link.name}</span>}
						sub={linkSub(link)}
						note={noteAt(link.peer)}
					>
						{linkAction(link).on ? (
							<button
								type="button"
								className={SECONDARY}
								aria-label={`${linkAction(link).label} ${link.name}`}
								disabled={busy}
								onClick={() => void press(link)}
							>
								{linkAction(link).label}
							</button>
						) : (
							<ConfirmButton
								label={linkAction(link).label}
								name={`${linkAction(link).label} ${link.name}`}
								question={translate(
									"Agents on the two can't reach each other then."
								)}
								confirm={translate("Remove link")}
								disabled={busy}
								onConfirm={() => void press(link)}
							/>
						)}
					</Row>
				))
			)}
		</Section>
	);
};
