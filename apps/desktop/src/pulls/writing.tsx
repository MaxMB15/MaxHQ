// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Where you write what goes out under your name: a reply or a review. The
// text stays until it's sent, so looking at another tab, PR or agent in
// between loses nothing. Quitting MaxHQ does.

import { type KeyboardEvent, type ReactNode, useEffect, useRef } from "react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";

import { cn } from "@/lib/utils";
import { PlainBox } from "@/speech/plain-box";

const texts = createStore<Readonly<Record<string, string>>>()(() => ({}));

/** The text kept under `key`, and a setter for it. */
export const useWritten = (key: string): readonly [string, (text: string) => void] => [
	useStore(texts, (all) => all[key] ?? ""),
	(text) => texts.setState({ [key]: text }),
];

/**
 * The field, focused as it opens, with its buttons under it as `children`.
 * ⌘↩ sends from anywhere in it and Esc closes it, before the viewer takes
 * Esc for itself.
 */
export const Writing = ({
	text,
	onText,
	label,
	hint,
	rows,
	busy,
	onSend,
	onClose,
	children,
}: {
	text: string;
	onText: (text: string) => void;
	label: string;
	hint: string;
	rows: number;
	/** While it's being sent, when the text can't change. */
	busy: boolean;
	onSend: () => void;
	onClose: () => void;
	children: ReactNode;
}) => {
	const field = useRef<HTMLTextAreaElement>(null);
	useEffect(() => {
		const input = field.current;
		input?.focus();
		input?.setSelectionRange(input.value.length, input.value.length);
	}, []);
	const onKeyDown = (event: KeyboardEvent) => {
		if (event.nativeEvent.isComposing) return;
		const does =
			event.key === "Escape"
				? onClose
				: event.key === "Enter" && (event.metaKey || event.ctrlKey)
					? onSend
					: null;
		if (!does) return;
		event.preventDefault();
		event.stopPropagation();
		does();
	};
	return (
		<div className="flex flex-col gap-2" onKeyDown={onKeyDown}>
			<PlainBox>
				<textarea
					ref={field}
					rows={rows}
					value={text}
					readOnly={busy}
					onChange={(event) => onText(event.target.value)}
					aria-label={label}
					placeholder={hint}
					className={cn(
						"block max-h-[40vh] w-full resize-y rounded-[7px] border border-border bg-background px-2.5 py-1.5 text-[12.5px] leading-[18px] text-foreground outline-none placeholder:text-subtle-foreground focus:border-primary focus:shadow-focus",
						busy && "opacity-60"
					)}
				/>
			</PlainBox>
			{children}
		</div>
	);
};
