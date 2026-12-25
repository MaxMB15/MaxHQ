// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What a screen reader says of the agents, wherever you are in the window:
// that one finished, failed or waits on you, once each. For the pane you're
// in it says how the reply starts too. Nothing shows. Mount it once.

import { useEffect, useState } from "react";

import { useServices } from "@/app/services";
import { shownNow } from "@/layout/shown";
import { useI18n } from "@maxhq/shared/i18n";
import { watchNews } from "@maxhq/shared/view/news";

/** How many lines stay, so one that comes right after another doesn't cut it off. */
const LINES = 4;

type Line = { readonly id: number; readonly text: string };

/** The window's one live region. */
export const Announcer = () => {
	useI18n();
	const services = useServices();
	const [lines, setLines] = useState<readonly Line[]>([]);
	useEffect(() => {
		// A line of its own each time, so the same words are said again.
		let count = 0;
		return watchNews({
			source: services.source,
			view: services.view,
			front: () => shownNow(services).focused,
			say: (texts) => {
				const next = texts.map((text): Line => ({ id: ++count, text }));
				setLines((before) => [...before, ...next].slice(-LINES));
			},
		});
	}, [services]);
	return (
		<div aria-live="polite" className="sr-only">
			{lines.map(({ id, text }) => (
				<p key={id}>{text}</p>
			))}
		</div>
	);
};
