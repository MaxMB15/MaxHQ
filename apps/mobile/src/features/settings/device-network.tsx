// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Whether phones reach a device over the network, on which port and at
// which addresses, the phones signed in to it there, each with Revoke, and
// how long and how many of its old addresses the phones keep. Then what
// only the Mac changes: its app keys and its device links.

import { useI18n } from "@maxhq/shared/i18n";

import { StyleSheet, Text } from "react-native";

import { useNow } from "@maxhq/shared/lib/clock";
import {
	DEFAULT_PORT,
	parsePort,
	sessionLine,
	signedIn,
	type SignedIn,
} from "@maxhq/shared/settings/network-access";
import {
	countInRange,
	DEFAULT_REMEMBERED,
	daysInRange,
	filledRemembered,
	type Remembered,
	REMEMBERED_WORDS,
	rememberDaysOptions,
	rememberedCountOptions,
	rememberedIsDefault,
} from "@maxhq/shared/settings/remembered-addresses";
import { RANGES } from "@maxhq/shared/settings/custom-number";

import { useServices } from "../../services";
import { color, size } from "../../theme";
import { Button } from "../../ui/Button";
import { Card, CardRow } from "../../ui/Card";
import { confirm } from "../../ui/choose";
import { Buttons, CardBody, NoteLine, useAction } from "../devices/section";
import { PresetRow } from "./custom-value";
import { type CardProps, isOff, NumberRow, PartNote, SwitchRow } from "./device-parts";
import { mayRevoke } from "./device-settings";
import { usePhoneId } from "../phone/everything";
import { onTheComputer } from "../macs/wording";

/**
 * A phone signed in to the device over the network, with its Revoke, which
 * needs the switch (`lets`) unless it's this phone.
 */
const PhoneSessionRow = ({ signed, lets }: { signed: SignedIn; lets: boolean }) => {
	const { t } = useI18n();
	const { source } = useServices();
	const now = useNow(60_000);
	const { busy, note, run } = useAction();
	const may = mayRevoke(signed.session, usePhoneId(), lets);
	const revoke = () =>
		confirm(
			{ title: signed.name, detail: t("The phone has to pair again to reach it.") },
			t("Revoke"),
			() => void run(null, () => source.revokePhoneSession(signed.session.id))
		);
	return (
		<>
			<CardRow label={signed.name} note={sessionLine(signed.session, now)}>
				<Button
					small
					tone="danger"
					label={t("Revoke")}
					disabled={busy || !may}
					onPress={revoke}
				/>
			</CardRow>
			{note ? (
				<CardBody>
					<NoteLine note={note} />
				</CardBody>
			) : null}
		</>
	);
};

export const NetworkCard = ({ view, device, name, lets, why, saver }: CardProps) => {
	const { t } = useI18n();
	const { shown, save, noteFor, reject } = saver;
	const access = view.tables.network_access.get(device);
	if (!access) return null;
	const off = isOff(why.offline, lets);
	return (
		<Card title={t("Network access")} note={t("Off by default")}>
			<SwitchRow
				label={t("Network access")}
				sub={
					why.offline ??
					t("Phones on the same network or tailnet can reach {{name}} while it's on.", {
						name,
					})
				}
				value={shown.network.on ?? false}
				off={off}
				onChange={(on) => void save("network", { network: { ...shown.network, on } })}
			/>
			{access.problem ? (
				<CardBody>
					<Text style={styles.warn}>{access.problem}</Text>
				</CardBody>
			) : null}
			<NumberRow
				label={t("Port")}
				sub={
					why.offline ??
					t("The port phones reach {{name}} on. {{DEFAULT_PORT}} by default.", {
						name,
						DEFAULT_PORT,
					})
				}
				value={shown.network.port ?? DEFAULT_PORT}
				off={off}
				onCommit={(text) => {
					const parsed = parsePort(text);
					if (parsed.ok)
						void save("network", { network: { ...shown.network, port: parsed.port } });
					else reject("network", parsed.reason);
				}}
			/>
			<PartNote note={noteFor("network")} />
			{access.on && access.hosts.length > 0 ? (
				<CardRow label={t("Addresses for phones")} note={access.hosts.join(", ")} />
			) : null}
			{signedIn(view, device).map((signed) => (
				<PhoneSessionRow key={signed.session.id} signed={signed} lets={lets} />
			))}
		</Card>
	);
};

/**
 * How long and how many of the device's old addresses the phones keep,
 * with Reset to default once it's changed. Keep at most stays off while
 * they keep none.
 */
export const RememberedCard = ({ view, device, name, lets, why, saver }: CardProps) => {
	const { t } = useI18n();
	const { shown, save, noteFor } = saver;
	if (!view.tables.network_access.get(device)) return null;
	const off = isOff(why.remembered, lets);
	const remembered = filledRemembered(shown.remembered_addresses);
	const remember = (change: Partial<Remembered>) =>
		void save("remembered", { remembered_addresses: { ...remembered, ...change } });
	return (
		<Card title={REMEMBERED_WORDS.group} note={REMEMBERED_WORDS.hint}>
			<PresetRow
				label={REMEMBERED_WORDS.keepFor}
				sub={why.remembered ?? REMEMBERED_WORDS.keepForHint(name)}
				value={remembered.days}
				options={rememberDaysOptions(remembered.days)}
				range={RANGES.rememberedDays}
				off={off}
				note={noteFor("remembered")}
				onSave={(days) => remember({ days: daysInRange(days) })}
			/>
			<PresetRow
				label={REMEMBERED_WORDS.keepAtMost}
				sub={why.remembered ?? REMEMBERED_WORDS.keepAtMostHint(name)}
				value={remembered.count}
				options={rememberedCountOptions(remembered.count)}
				range={RANGES.rememberedCount}
				off={off || remembered.days === 0}
				onSave={(count) => remember({ count: countInRange(count) })}
			/>
			{rememberedIsDefault(remembered) || off ? null : (
				<CardBody>
					<Buttons>
						<Button
							label={t("Reset to default")}
							small
							onPress={() => remember(DEFAULT_REMEMBERED)}
						/>
					</Buttons>
				</CardBody>
			)}
		</Card>
	);
};

/** App keys and device links, which only the Mac changes, so they say so. */
export const OnTheMacCard = ({ appKeys }: { appKeys: boolean }) => {
	const { t } = useI18n();
	return (
		<Card label={onTheComputer()}>
			{appKeys ? (
				<CardRow first label={t("App keys")} note={t("Apps that may do everything here")}>
					<Text style={styles.value}>{onTheComputer()}</Text>
				</CardRow>
			) : null}
			<CardRow
				first={!appKeys}
				label={t("Device links")}
				note={t("Lets agents here reach agents on the others")}
			>
				<Text style={styles.value}>{onTheComputer()}</Text>
			</CardRow>
		</Card>
	);
};

const styles = StyleSheet.create({
	warn: { color: color.busyText, fontSize: size.meta },
	value: { color: color.secondaryForeground, fontSize: size.small },
});
