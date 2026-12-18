// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The place a move makes first, when the agent's project isn't on the device
// it goes to: a container or a checkout. A card and the Move to dialog say
// exactly what gets made from these facts, and let you pick the other kind
// when both can be made. While it's made, a line with the agent says how far
// it is, and Stop calls the move off.

import { formatGb } from "../agent-limits/usage";
import {
	type AgentId,
	type AttentionAnswer,
	type DeviceId,
	type MakeOffer,
	type MakeOption,
	type MoveMaking,
	type MoveRoom,
	type MoveShort,
	MOVE_MAKES_SINCE,
	type NewPlace,
} from "../bindings";
import { t } from "../i18n";
import { all, type ViewState } from "../view/replica";
import { deviceName, linkForDevice } from "../view/select";

/** The question ID of a card whose move makes its place first. */
export const MAKES_QUESTION = "agent-move-makes";

/** The answer that says which place you picked, beside the card's own. */
const PICKED = "agent-move-place";

/** The two kinds of place, as maxd names them. */
export type PlacePick = NewPlace["kind"]["kind"];

/** One labeled detail of a place. */
type Fact = { readonly label: string; readonly value: string };

/** Whether the maxd on `device` can make a place for a move. */
export const makesPlaces = (view: ViewState, device: DeviceId): boolean =>
	(linkForDevice(view, device)?.protocol ?? 0) >= MOVE_MAKES_SINCE;

/** What a place goes by: the container's name or the folder. */
const placeName = (place: NewPlace): string =>
	place.kind.kind === "container" ? place.kind.name : place.kind.folder;

/** What gets made, in a sentence about `device`. */
export const makesLine = (place: NewPlace, device: string): string =>
	place.kind.kind === "container"
		? t(
				"{{device}} doesn't have this project yet, so MaxHQ first makes the container {{name}} there.",
				{ device, name: placeName(place) }
			)
		: t(
				"{{device}} doesn't have this project yet, so MaxHQ first makes a checkout in {{name}} there.",
				{ device, name: placeName(place) }
			);

/** What follows from making it: when it happens, and when it goes again. */
export const makesNote = (): string =>
	t(
		"The agent works on until it's there. If the move doesn't happen, what was made is removed again. Once the agent moved, it's a workspace like any other, and stays when the agent leaves."
	);

/** Why the first place is the recommended one, or null when it's the only one. */
export const whyLine = (offer: MakeOffer): string | null => {
	switch (offer.why) {
		case "contained":
			return t(
				"Recommended, since a container keeps the agent away from your other files there."
			);
		case "folders":
			return t("Recommended, since the agents on that device work in folders.");
		default:
			return null;
	}
};

/** The place of the kind you picked, or the recommended one. */
export const pickedPlace = (
	offer: MakeOffer | null | undefined,
	pick: PlacePick | null
): MakeOption | null =>
	offer?.options.find((option) => option.place.kind.kind === pick) ?? offer?.options[0] ?? null;

/** A kind of place in a word or two, for a picker. */
const kindWord = (kind: PlacePick): string =>
	kind === "container" ? t("New container") : t("New checkout");

/** The places you can pick from, the recommended one first. Empty with one. */
export const placeChoices = (
	offer: MakeOffer | null | undefined
): { readonly value: PlacePick; readonly label: string }[] => {
	const options = offer?.options ?? [];
	if (options.length < 2) return [];
	return options.map((option) => ({
		value: option.place.kind.kind,
		label: kindWord(option.place.kind.kind),
	}));
};

/** Everything about a place that gets made. `from` is the device the agent leaves. */
export const placeFacts = (place: NewPlace, from: string): Fact[] => {
	const { kind, code } = place;
	const size = formatGb(place.bytes);
	return [
		{ label: kindWord(kind.kind), value: placeName(place) },
		...(kind.kind === "container"
			? [
					{
						label: t("Image"),
						value: kind.image_there
							? t("{{image}}, there already", { image: kind.image })
							: t("{{image}}, downloaded first", { image: kind.image }),
					},
					{ label: t("Storage pool"), value: kind.pool },
					{
						label: t("Memory limit"),
						value: kind.memory === null ? t("None") : formatGb(kind.memory),
					},
					{
						label: t("Starts with the device"),
						value: kind.starts_with_device ? t("Yes") : t("No"),
					},
				]
			: []),
		{
			label: t("Code"),
			value:
				code.from === "remote"
					? t("Cloned from {{url}}", { url: code.url })
					: t("Sent from {{device}} over MaxHQ's own link", { device: from }),
		},
		{
			label: t("Disk it takes"),
			value: place.sized
				? t("About {{size}}", { size })
				: place.bytes === 0
					? t("Not checked")
					: t("About {{size}}, and the project, whose size isn't known", { size }),
		},
	];
};

/** That too little disk stays free once a place is made, or null for another shortage. */
export const placeShort = (
	short: MoveShort,
	room: MoveRoom,
	place: NewPlace,
	device: string
): string | null =>
	short === "disk"
		? t(
				"{{device}} has {{free}} of disk free there, and this takes about {{size}}, which leaves less than the {{limit}} GB it wants left.",
				{
					device,
					free: formatGb(room.disk_free ?? 0),
					size: formatGb(place.bytes),
					limit: room.limits.disk_gb,
				}
			)
		: null;

/** The answer that also names the place you picked. */
export const withPick = (label: string, pick: PlacePick): AttentionAnswer => ({
	type: "questions",
	answers: [
		{ id: MAKES_QUESTION, values: [label] },
		{ id: PICKED, values: [pick] },
	],
});

/** A place that's being made for an agent's move, as a line with the agent. */
export type MakingLine = {
	/** Names the move, for Stop. */
	readonly key: string;
	/** Such as "Making the container mhq-app on devbox". */
	readonly title: string;
	/** How far it is, or why it ended. */
	readonly detail: string;
	/** From 0 to 100, or null when that isn't known. */
	readonly percent: number | null;
	/** Whether it ended, so the line only waits for you to dismiss it. */
	readonly ended: boolean;
};

/** The share of the steps done, with how far the one that runs is. */
const percentOf = (done: number, of: number, percent: number | null | undefined): number | null =>
	of > 0 ? Math.min(100, Math.round((done / of) * 100)) : (percent ?? null);

/** The words for how a place stands. maxd names the step it's at in English. */
const standsLine = (stands: MoveMaking["stands"], from: string): string => {
	switch (stands.at) {
		case "making":
			if (stands.of > 0) {
				return t("Step {{done}} of {{of}}: {{step}}", {
					done: Math.min(stands.done + 1, stands.of),
					of: stands.of,
					step: stands.step,
				});
			}
			return stands.percent == null
				? t("{{step}}…", { step: stands.step })
				: t("{{step}}, {{percent}}%", { step: stands.step, percent: stands.percent });
		case "wants_code":
			return t("Getting the project from {{device}}…", { device: from });
		case "made":
			return t("It's there. The agent moves once its turn ends.");
		case "ended":
			return stands.reason;
	}
};

/** How the place being made for a move of `agent` stands, or null when none is. */
export const makingLine = (view: ViewState, agent: AgentId): MakingLine | null => {
	const makings = all(view, "agent_controls").flatMap((controls) => controls.making ?? []);
	const making = makings.filter((one) => one.agent.agent === agent).at(-1);
	if (!making) return null;
	const { place, stands } = making;
	const ended = stands.at === "ended";
	const device = deviceName(view, making.to);
	const name = placeName(place);
	return {
		key: making.key,
		title: ended
			? t("This agent didn't move to {{device}}", { device })
			: place.kind.kind === "container"
				? t("Making the container {{name}} on {{device}}", { name, device })
				: t("Making a checkout in {{name}} on {{device}}", { name, device }),
		detail: standsLine(stands, deviceName(view, making.agent.device)),
		percent:
			stands.at === "making"
				? percentOf(stands.done, stands.of, stands.percent)
				: stands.at === "made"
					? 100
					: null,
		ended,
	};
};

/** The device that runs the app and keeps what's being made, which takes Stop. */
export const makingHome = (view: ViewState, agent: AgentId): DeviceId | null =>
	all(view, "agent_controls").find((controls) =>
		controls.making?.some((one) => one.agent.agent === agent)
	)?.device ?? null;
