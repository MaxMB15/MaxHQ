// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The inside of the Settings window: the left column with the search and
// the groups, and the group you're in beside it. A view of its own, such as
// a login or a project, shows in place of the group with Back, and coming
// back finds the group scrolled where it was. A search looks through every
// group while the one you're in stays, until you pick what it found.

import { Dialog } from "@base-ui/react/dialog";
import { X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { useServices } from "@/app/services";
import { IconButton } from "@/components/ui/button";
import { holdsCommand } from "@/layout/shortcuts";
import { t as translate, useI18n } from "@maxhq/shared/i18n";
import { searchWords } from "@maxhq/shared/lib/words";

import { useSettings } from "../store";
import { buildIndex } from "./cards";
import { Detail } from "./detail";
import { searchSettings } from "./find";
import { Group } from "./group";
import { Nav } from "./nav";

// The view while you search, and nothing otherwise, so the window doesn't
// render again for every change while you aren't searching.
const useSearchView = (searching: boolean) => {
	const store = useServices().view;
	const get = () => (searching ? store.getState().view : null);
	return useSyncExternalStore(store.subscribe, get, get);
};

/** What the settings window shows. */
export const SettingsWindow = () => {
	const { language } = useI18n();
	const detail = useSettings((s) => s.detail);
	const opened = useSettings((s) => s.opened);
	const device = useSettings((s) => s.device);
	const [query, setQuery] = useState("");
	const field = useRef<HTMLInputElement>(null);

	// Command-F finds in the settings while they're open, before the
	// window's own find sees the key.
	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if (!holdsCommand(e) || e.shiftKey || e.altKey || e.key.toLowerCase() !== "f") return;
			e.preventDefault();
			field.current?.focus();
			field.current?.select();
		};
		window.addEventListener("keydown", onKey, true);
		return () => window.removeEventListener("keydown", onKey, true);
	}, []);

	const words = searchWords(query);
	const view = useSearchView(words.length > 0);
	const searched = words.join(" ");
	const index = useMemo(
		() => (view ? buildIndex(view) : null),
		// The labels change with the language.
		// eslint-disable-next-line react-hooks/exhaustive-deps
		[view, language]
	);
	const results = useMemo(
		() => (index ? searchSettings(index, searched.split(" "), device) : null),
		[index, searched, device]
	);

	return (
		<div className="flex h-full min-h-0">
			<Nav results={results} field={field} query={query} onQuery={setQuery} />
			{detail ? (
				<Detail key={`${opened}:${JSON.stringify(detail)}`} detail={detail} />
			) : (
				<Group key={opened} />
			)}
			<Dialog.Close
				render={<IconButton icon={X} label={translate("Close settings")} size="lg" />}
				className="absolute top-3 right-3 z-[3]"
			/>
		</div>
	);
};
