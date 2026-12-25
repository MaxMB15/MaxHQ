// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A plain text box with the microphone in its corner. The words you say
// run along its foot while it listens, and the final text goes in at the
// caret.

import type { DictationTarget } from "@maxhq/shared/speech/dictation";
import { wordsSoFar } from "@maxhq/shared/speech/session";
import { type ReactNode, useLayoutEffect, useState } from "react";
import { useStore } from "zustand";

import { useServices } from "@/app/services";
import { cn } from "@/lib/utils";

import { DICTATES } from "./keys";
import "./live-words.css";
import { MicButton } from "./mic-button";
import { speechOf, useCanDictate } from "./store";
import { textBoxTarget } from "./text-box";

const Foot = ({ target }: { target: DictationTarget }) => {
	const words = useStore(speechOf(useServices()).dictation.view, (view) =>
		view.target === target && view.recording.at !== "idle" ? wordsSoFar(view.recording) : null
	);
	return (
		<div
			className={cn(
				"absolute right-1 bottom-1 flex min-w-0 items-center gap-2 rounded-md",
				words !== null && "left-1 bg-card pl-2"
			)}
		>
			{words !== null && (
				// Its end is what you just said, so the start is cut off.
				<span aria-hidden dir="rtl" className="min-w-0 flex-1 truncate text-left text-xs">
					<bdi className="live-words">{words}</bdi>
				</span>
			)}
			<MicButton target={target} />
		</div>
	);
};

/** `children`, a text box, with the microphone in its corner where the app can dictate. */
export const PlainBox = ({
	names,
	className,
	children,
}: {
	/** Names from what the box is about. */
	names?: () => readonly string[];
	className?: string;
	children: ReactNode;
}) => {
	const [{ target, hold, follow }] = useState(() => {
		let around: HTMLElement | null = null;
		let latest = names;
		return {
			target: textBoxTarget(() => around?.querySelector("textarea") ?? null, {
				names: () => latest?.() ?? [],
			}),
			hold: (element: HTMLElement | null) => {
				around = element;
			},
			follow: (next: typeof names) => {
				latest = next;
			},
		};
	});
	useLayoutEffect(() => follow(names));
	const can = useCanDictate();
	const { dictation } = speechOf(useServices());
	const on = useStore(
		dictation.view,
		(view) => view.target === target && view.recording.at !== "idle"
	);
	return (
		<div
			ref={hold}
			{...DICTATES}
			// Enter ends the recording first, so nothing goes out without
			// what you're still saying.
			onKeyDownCapture={(event) => {
				if (!on || event.key !== "Enter" || event.nativeEvent.isComposing) return;
				event.preventDefault();
				event.stopPropagation();
				dictation.press(target);
			}}
			className={cn(
				"relative flex min-w-0 flex-col",
				can && "[&>textarea]:pr-9",
				on && "[&>textarea]:pb-9",
				className
			)}
		>
			{children}
			{can && <Foot target={target} />}
		</div>
	);
};
