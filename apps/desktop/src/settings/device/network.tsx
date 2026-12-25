// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Whether phones reach a device over the network, on which port and
// addresses, the phones signed in there, each with Revoke, and in a card of
// its own how long phones keep the device's old addresses.
// Its `maxd` keeps those and reports them, and a save sends them all, so
// changing one keeps the others as the device has them. On this Mac the
// card warns while Tailscale is installed but not connected, since phones
// can't reach it over the tailnet until it is.

import { useServices } from "@/app/services";
import { Switch } from "@/components/ui/switch";

import { t as translate, useI18n } from "@maxhq/shared/i18n";
import { useNow } from "@maxhq/shared/lib/clock";
import { useAction } from "@maxhq/shared/lib/use-action";
import { RANGES } from "@maxhq/shared/settings/custom-number";
import {
	DEFAULT_PORT,
	parsePort,
	sessionLine,
	signedIn,
	type SignedIn,
	tailnetWarning,
} from "@maxhq/shared/settings/network-access";
import {
	countInRange,
	daysInRange,
	DEFAULT_REMEMBERED,
	filledRemembered,
	rememberDaysOptions,
	REMEMBERED_WORDS,
	rememberedCountOptions,
	rememberedIsDefault,
} from "@maxhq/shared/settings/remembered-addresses";
import { savePart } from "@maxhq/shared/settings/use-device-save";

import { ConfirmButton, Row, Section } from "../controls";
import { NumberField } from "../number-field";
import { PresetPick, ResetRow } from "../preset-pick";
import { deviceCardId } from "../store";
import type { DeviceCardProps } from "./card";

/** A phone signed in to the device over the network, with its Revoke. */
const PhoneSessionRow = ({ signed }: { signed: SignedIn }) => {
	useI18n();
	const { source } = useServices();
	const now = useNow(60_000);
	const { note, run } = useAction();
	const revoke = () =>
		run(null, () => source.revokePhoneSession(signed.session.id), {
			failed: translate("Couldn't revoke it. Try again."),
		});
	return (
		<Row
			title={<span className="selectable">{signed.name}</span>}
			sub={sessionLine(signed.session, now)}
			note={note}
		>
			<ConfirmButton
				label={translate("Revoke")}
				question={translate("The phone has to pair again to reach it.")}
				confirm={translate("Revoke")}
				onConfirm={() => void revoke()}
			/>
		</Row>
	);
};

/** Whether and how phones reach the device over the network. */
export const NetworkCard = ({ device, name, live, view, saver }: DeviceCardProps) => {
	useI18n();
	const { shown, save, reject, noteFor } = saver;
	// A maxd from before network access publishes none.
	const access = view.tables.network_access.get(device);
	const tailnet = tailnetWarning(view, device, name);
	if (!access) return null;
	return (
		<Section
			title={translate("Network access")}
			id={deviceCardId("network")}
			label={translate("Network access for {{name}}", { name: name })}
			hint={translate("Off by default")}
		>
			<Row
				title={translate("Network access")}
				sub={
					<>
						<span className="block">
							{translate(
								"Phones on the same network or tailnet can reach {{name}} while it's on.",
								{ name: name }
							)}
						</span>
						{access.problem ? (
							<span className="block text-status-busy-text">{access.problem}</span>
						) : null}
					</>
				}
				note={noteFor("network.on")}
			>
				<Switch
					aria-label={translate("Network access")}
					checked={shown.network.on ?? false}
					disabled={!live}
					onCheckedChange={(on) =>
						void save("network.on", { network: { ...shown.network, on } })
					}
				/>
			</Row>
			<Row
				title={translate("Port")}
				sub={translate(
					"The port phones reach {{name}} on. {{DEFAULT_PORT}} by default.",
					// As text, since a port is a name and takes no separator.
					{ name: name, DEFAULT_PORT: String(DEFAULT_PORT) }
				)}
				note={noteFor("network.port")}
			>
				<NumberField
					label={translate("Port")}
					value={shown.network.port ?? DEFAULT_PORT}
					disabled={!live}
					onCommit={(text) => {
						const parsed = parsePort(text);
						if (parsed.ok) {
							void save("network.port", {
								network: { ...shown.network, port: parsed.port },
							});
						} else reject("network.port", parsed.reason);
						return parsed.ok;
					}}
					onRevert={() => reject("network.port", null)}
				/>
			</Row>
			{access.on && access.hosts.length > 0 ? (
				<Row title={translate("Addresses for phones")} sub={access.hosts.join(", ")} />
			) : null}
			{tailnet ? (
				<Row
					title={<span className="text-status-busy-text">{tailnet.title}</span>}
					sub={tailnet.sub}
				/>
			) : null}
			{signedIn(view, device).map((signed) => (
				<PhoneSessionRow key={signed.session.id} signed={signed} />
			))}
		</Section>
	);
};

/** How long phones keep addresses the device no longer lists. */
export const RememberedAddressesCard = ({ name, saver, why }: DeviceCardProps) => {
	useI18n();
	const remembered = filledRemembered(saver.shown.remembered_addresses);
	const addresses = savePart(saver, "remembered_addresses");
	const remember = (change: Partial<typeof remembered>, key?: string) =>
		addresses.save({ ...remembered, ...change }, key);
	return (
		<Section
			title={REMEMBERED_WORDS.group}
			id={deviceCardId("remembered-addresses")}
			label={translate("Remembered addresses for {{name}}", { name: name })}
			hint={REMEMBERED_WORDS.hint}
		>
			<Row
				title={REMEMBERED_WORDS.keepFor}
				sub={why.remembered.reason ?? REMEMBERED_WORDS.keepForHint(name)}
				note={addresses.noteFor("days")}
			>
				<PresetPick
					label={REMEMBERED_WORDS.keepFor}
					value={remembered.days}
					options={rememberDaysOptions(remembered.days)}
					range={RANGES.rememberedDays}
					onPick={(value) => remember({ days: daysInRange(value) }, "days")}
					disabled={why.remembered.off}
				/>
			</Row>
			<Row
				title={REMEMBERED_WORDS.keepAtMost}
				sub={why.remembered.reason ?? REMEMBERED_WORDS.keepAtMostHint(name)}
				note={addresses.noteFor("count")}
			>
				<PresetPick
					label={REMEMBERED_WORDS.keepAtMost}
					value={remembered.count}
					options={rememberedCountOptions(remembered.count)}
					range={RANGES.rememberedCount}
					onPick={(value) => remember({ count: countInRange(value) }, "count")}
					disabled={why.remembered.off || remembered.days === 0}
				/>
			</Row>
			<ResetRow
				note={addresses.noteFor()}
				disabled={why.remembered.off || rememberedIsDefault(remembered)}
				onReset={() => remember(DEFAULT_REMEMBERED)}
			/>
		</Section>
	);
};
