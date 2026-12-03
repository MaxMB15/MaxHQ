// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The Full Disk Access card, on a Mac only. Without it, macOS asks once
// before MaxHQ or an agent reads each protected folder, disk or other app's
// data. With it, nothing asks, and agents can read anything your account
// can. The card names that trade before its button, says On once macOS
// gives it, and says whether this Mac's maxd needs a switch of its own. It
// reads again whenever the window comes back to the front, since that's
// changed in System Settings. The folder browser links here when it opens
// a folder macOS asks about.

import { useCallback, useEffect, useState } from "react";

import { useServices } from "@/app/services";
import {
	type FullDiskAccess,
	fullDiskAccess,
	openFullDiskAccessSettings,
} from "@/native/full-disk-access";
import { onMac } from "@/native/platform";
import { t as translate, useI18n } from "@maxhq/shared/i18n";

import { Row, SECONDARY, Section, StatusNote } from "./controls";
import type { Note } from "./result";
import { openSettings } from "./store";

/** The card's headings and labels, for the settings search. */
export const FULL_DISK_ACCESS_TERMS: readonly string[] = [
	"Full Disk Access",
	"This Mac's maxd",
	"Open System Settings",
];

/** What the card says of the switch: On, Off, or that macOS didn't say. */
export const accessStatus = (access: FullDiskAccess | null): string => {
	if (access === null) return translate("Checking…");
	if (access.granted === null) return translate("macOS didn't say");
	return access.granted ? translate("On") : translate("Off");
};

/** What the card says of this Mac's maxd. */
export const maxdLine = (access: FullDiskAccess | null): string =>
	access?.separate_maxd
		? translate(
				"This Mac's maxd runs from {{path}}, outside MaxHQ, so macOS asks about it apart. Add that file under Full Disk Access too, with the + button.",
				{ path: access.separate_maxd }
			)
		: translate("One switch covers MaxHQ, this Mac's maxd and the agents they start.");

/** The parts of a path, without empty ones. */
const partsOf = (path: string): string[] => path.split("/").filter(Boolean);

/**
 * Whether macOS asks before a program reads `path` on a Mac whose home
 * folder is `home`: a disk under /Volumes, Desktop, Documents and Downloads
 * and what's in them, and what's in Library, which holds other apps' data.
 */
export const asksBeforeReading = (path: string, home: string | null): boolean => {
	const parts = partsOf(path);
	if (parts[0] === "Volumes" && parts.length >= 2) return true;
	if (home === null) return false;
	const mine = partsOf(home);
	if (parts.length <= mine.length || mine.some((part, at) => parts[at] !== part)) return false;
	const [first, ...rest] = parts.slice(mine.length);
	return (
		first === "Desktop" ||
		first === "Documents" ||
		first === "Downloads" ||
		(first === "Library" && rest.length > 0)
	);
};

/** Whether MaxHQ has Full Disk Access, null until read, read again on focus. */
export const useFullDiskAccess = (): FullDiskAccess | null => {
	const [access, setAccess] = useState<FullDiskAccess | null>(null);
	const check = useCallback(() => {
		void fullDiskAccess()
			.then(setAccess)
			.catch(() => setAccess({ granted: null, separate_maxd: null }));
	}, []);
	useEffect(() => {
		check();
		window.addEventListener("focus", check);
		return () => window.removeEventListener("focus", check);
	}, [check]);
	return access;
};

const said = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** The Full Disk Access card. Nothing off a Mac. */
export const FullDiskAccessSection = () => {
	useI18n();
	const access = useFullDiskAccess();
	const [note, setNote] = useState<Note | null>(null);
	if (!onMac()) return null;

	const open = () => {
		setNote(null);
		openFullDiskAccessSettings().catch((error: unknown) =>
			setNote({ text: said(error), error: true })
		);
	};

	return (
		<Section title={translate("Full Disk Access")}>
			<p className="selectable px-4 py-3 text-xs text-muted-foreground">
				{translate(
					"Without it, macOS asks before MaxHQ or an agent reads your Desktop, Documents or Downloads folder, a disk, or another app's data, once for each. System Settings may ask to quit and reopen MaxHQ after you turn it on."
				)}
			</p>
			<Row
				title={translate("Full Disk Access")}
				sub={
					note ? (
						<StatusNote note={note} />
					) : (
						translate(
							"With it, agents can read anything your account can, including Mail, Messages and browser data. Without it, macOS asks once for each folder."
						)
					)
				}
			>
				<span role="status" className="text-[12px] font-[600] text-foreground">
					{accessStatus(access)}
				</span>
				<button type="button" className={SECONDARY} onClick={open}>
					{translate("Open System Settings")}
				</button>
			</Row>
			<Row title={translate("This Mac's maxd")} sub={maxdLine(access)} />
		</Section>
	);
};

/** The folder browser's line about a folder macOS asks about, with a way to the card. */
const AccessHint = ({ onLeave }: { onLeave: () => void }) => {
	useI18n();
	const services = useServices();
	const access = useFullDiskAccess();
	if (access?.granted !== false) return null;
	return (
		<p className="text-[11.5px] text-muted-foreground">
			{translate("macOS asks once before MaxHQ reads a folder like this.")}{" "}
			<button
				type="button"
				onClick={() => {
					onLeave();
					openSettings(services, { kind: "page", at: "full-disk-access" });
				}}
				className="cursor-pointer text-primary hover:underline"
			>
				{translate("Full Disk Access settings")}
			</button>
		</p>
	);
};

/**
 * A line for the folder browser while it shows `path` on this Mac, when
 * macOS asks before reading it and MaxHQ has no Full Disk Access. The link
 * calls `onLeave`, to close the browser, then opens the card.
 */
export const FolderAccessHint = ({
	path,
	home,
	here,
	onLeave,
}: {
	path: string;
	home: string | null;
	/** Whether the folder is on this Mac. */
	here: boolean;
	onLeave: () => void;
}) => (here && onMac() && asksBeforeReading(path, home) ? <AccessHint onLeave={onLeave} /> : null);
