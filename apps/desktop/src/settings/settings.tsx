// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The header's gear, and the settings window it opens. Cmd+, opens it too,
// or Ctrl+, off a Mac. Esc leaves a view of its own for the page first,
// and closes the window from the page. Every opening starts the forms and
// the search fresh. What the window holds is in page/.

import { Dialog } from "@base-ui/react/dialog";
import { Settings } from "lucide-react";
import { useEffect, useRef } from "react";

import { useServices } from "@/app/services";
import { ariaKeys, matches, SHORTCUTS } from "@/layout/shortcuts";
import { onMac } from "@/native/platform";
import { t as translate, useI18n } from "@maxhq/shared/i18n";

import { SettingsWindow } from "./page/window";
import { closeSettings, escapeSettings, openSettings, settingsOf, useSettings } from "./store";

// Whether another window shows over `popup`: dialogs join the page in the
// order they open, so one that comes after it and isn't inside is on top.
const covered = (popup: HTMLElement | null): boolean =>
	popup !== null &&
	[...document.querySelectorAll("[role=dialog], [role=alertdialog]")].some(
		(other) => popup.compareDocumentPosition(other) === Node.DOCUMENT_POSITION_FOLLOWING
	);

/** The header's gear, with the settings window it opens. */
export const SettingsButton = () => {
	useI18n();
	const services = useServices();
	const open = useSettings((s) => s.open);
	const popup = useRef<HTMLDivElement>(null);

	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if (e.repeat || !matches(e, SHORTCUTS.settings)) return;
			e.preventDefault();
			if (!settingsOf(services).getState().open) openSettings(services);
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [services]);

	return (
		<Dialog.Root
			open={open}
			onOpenChange={(next, details) => {
				if (next) return;
				if (details.reason !== "escape-key") return closeSettings(services);
				// A window over the settings, such as a sign-in, takes its own Esc.
				if (covered(popup.current)) return details.cancel();
				if (escapeSettings(services)) details.cancel();
			}}
		>
			<button
				type="button"
				aria-label={translate("Settings")}
				aria-keyshortcuts={ariaKeys(SHORTCUTS.settings)}
				title={onMac() ? translate("Settings ⌘,") : translate("Settings Ctrl+,")}
				onClick={() => openSettings(services)}
				className="grid size-[30px] place-items-center rounded-[7px] text-secondary-foreground hover:bg-secondary"
			>
				<Settings aria-hidden size={17} strokeWidth={1.8} />
			</button>
			<Dialog.Portal>
				<Dialog.Backdrop className="fixed inset-0 z-[120] bg-scrim transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0" />
				{/* Centered by its margins, since a transform by half its size can
				    land between two of the screen's pixels and blur what's inside. */}
				<Dialog.Popup
					ref={popup}
					aria-label={translate("Settings")}
					className="fixed inset-0 z-[121] m-auto h-[min(720px,calc(100vh-64px))] w-[min(980px,calc(100vw-32px))] overflow-hidden rounded-xl border border-input bg-card shadow-popup outline-none"
				>
					<SettingsWindow />
				</Dialog.Popup>
			</Dialog.Portal>
		</Dialog.Root>
	);
};
