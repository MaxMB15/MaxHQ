// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// How a device fits pictures for its agents: whether it fits them at all,
// and for each vendor the long edge and the size cap, where Default takes
// the number from the vendor's own documentation. A `maxd` from before
// PICTURE_SETTINGS_SINCE keeps none of them.

import {
	type DeviceId,
	PICTURE_DEFAULTS,
	PICTURE_SETTINGS_SINCE,
	type PictureLimit,
	type PictureSettings,
	type PictureVendor,
} from "../bindings";
import { formatNumber, t } from "../i18n";
import type { Option } from "../new-agent/spec";
import type { ViewState } from "../view/replica";
import { linkForDevice } from "../view/select";

/** Whether `device`'s `maxd` takes these choices. */
export const keepsPictureSettings = (view: ViewState, device: DeviceId): boolean => {
	const protocol = linkForDevice(view, device)?.protocol ?? null;
	return protocol !== null && protocol >= PICTURE_SETTINGS_SINCE;
};

/** The settings with every part present, each limit as it is set. */
export type Pictures = Required<PictureSettings>;

/** Every vendor, in the order the settings list them. */
export const PICTURE_VENDORS: readonly PictureVendor[] = PICTURE_DEFAULTS.map(
	(entry) => entry.vendor
);

/** `pictures` with the defaults for what it leaves out: fitting on, no limit set. */
export const filledPictures = (pictures: PictureSettings | null | undefined): Pictures => ({
	fit: pictures?.fit ?? true,
	claude: pictures?.claude ?? {},
	codex: pictures?.codex ?? {},
	cursor: pictures?.cursor ?? {},
	open_router: pictures?.open_router ?? {},
	local: pictures?.local ?? {},
	other: pictures?.other ?? {},
});

/** Whether two sets of choices say the same. */
export const samePictures = (a: Pictures, b: Pictures): boolean =>
	a.fit === b.fit &&
	PICTURE_VENDORS.every(
		(vendor) =>
			(a[vendor].long_edge ?? null) === (b[vendor].long_edge ?? null) &&
			(a[vendor].size_kb ?? null) === (b[vendor].size_kb ?? null)
	);

/** A vendor's name in the settings. Product names stay as they are. */
export const pictureVendorLabel = (vendor: PictureVendor): string => {
	switch (vendor) {
		case "claude":
			return "Claude Code";
		case "codex":
			return "Codex";
		case "cursor":
			return "Cursor";
		case "open_router":
			return t("Cloud services");
		case "local":
			return t("Local models");
		case "other":
			return t("Other agents");
	}
};

/** Which agents a vendor's limits apply to, where its name doesn't say. */
export const pictureVendorDetail = (vendor: PictureVendor): string | null => {
	switch (vendor) {
		case "claude":
			return t("Claude Code signed in to Anthropic.");
		case "codex":
		case "cursor":
			return null;
		case "open_router":
			return t("Claude Code on a cloud service, such as OpenRouter.");
		case "local":
			return t("Claude Code on a model server you run.");
		case "other":
			return t("ACP agents, and pictures sent with no agent named.");
	}
};

/** The vendor's own long edge in pixels and size cap in kilobytes. */
const defaultsOf = (vendor: PictureVendor): { long_edge: number; size_kb: number } =>
	PICTURE_DEFAULTS.find((entry) => entry.vendor === vendor) ?? PICTURE_DEFAULTS[0];

/** A long edge, such as "2,000 px". */
export const pixelsLabel = (px: number): string => t("{{value}} px", { value: formatNumber(px) });

/** A size cap in kilobytes of 1000 bytes, such as "3.75 MB". */
export const sizeCapLabel = (kb: number): string =>
	t("{{value}} MB", { value: formatNumber(kb / 1000, { maximumFractionDigits: 2 }) });

/** The long edges Settings offers, in pixels, after Default. */
export const LONG_EDGES_PX = [1024, 1568, 2000, 2048, 2576, 4096, 8000] as const;

/** The size caps Settings offers, in kilobytes, after Default. */
export const SIZE_CAPS_KB = [1000, 2000, 3750, 5000, 10_000, 20_000] as const;

/** A picker value: "default", or the number set. */
export const limitValue = (value: number | null | undefined): string =>
	value == null ? "default" : String(value);

/** The number a picker value stands for, or null for Default. */
export const limitFrom = (value: string): number | null => {
	const number = Number(value);
	return Number.isInteger(number) && number > 0 ? number : null;
};

/** Default with the vendor's number, then the choices with the one set among them. */
const limitOptions = (
	choices: readonly number[],
	fallback: number,
	current: number | null | undefined,
	label: (value: number) => string
): Option[] => {
	const values = [...choices];
	if (current && !values.includes(current)) values.push(current);
	values.sort((a, b) => a - b);
	return [
		{ value: "default", label: t("Default ({{value}})", { value: label(fallback) }) },
		...values.map((value) => ({ value: String(value), label: label(value) })),
	];
};

/** The long edges to pick from for `vendor`. */
export const longEdgeOptions = (vendor: PictureVendor, current: PictureLimit): Option[] =>
	limitOptions(LONG_EDGES_PX, defaultsOf(vendor).long_edge, current.long_edge, pixelsLabel);

/** The size caps to pick from for `vendor`. */
export const sizeCapOptions = (vendor: PictureVendor, current: PictureLimit): Option[] =>
	limitOptions(SIZE_CAPS_KB, defaultsOf(vendor).size_kb, current.size_kb, sizeCapLabel);

/** `pictures` with one of `vendor`'s limits changed, null for its Default. */
export const withLimit = (
	pictures: Pictures,
	vendor: PictureVendor,
	part: keyof PictureLimit,
	value: number | null
): Pictures => {
	const limit: PictureLimit = { ...pictures[vendor] };
	if (value === null) delete limit[part];
	else limit[part] = value;
	return { ...pictures, [vendor]: limit };
};

/** What fitting does, under its switch. */
export const fitDetail = (): string =>
	t(
		"maxd converts a picture an agent can't read and shrinks one past its vendor's limits below, before the agent gets it. Off sends each picture as it came, and an agent may refuse a big one."
	);

/** Under the vendors' rows. */
export const limitsDetail = (): string =>
	t(
		"Default takes the vendor's own limit, or 2,000 px and 3.75 MB where it gives none. Project folders are never changed."
	);
