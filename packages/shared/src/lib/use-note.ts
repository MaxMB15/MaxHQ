// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The short note beside what you changed or pressed: that it's on its way,
// that it went through, or why it didn't. One that it went through passes
// after a moment. The others stay until the next one.

import { useCallback, useEffect, useRef, useState } from "react";

import type { Note } from "../data/failure";

/** How long a passing note stays, in milliseconds. */
export const NOTE_MS = 2000;

/** One note at a time, and what it's about, such as the setting a save changed. */
export const useNote = <At>() => {
	const [said, setSaid] = useState<{ readonly at: At; readonly note: Note } | null>(null);
	const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	useEffect(() => () => clearTimeout(timer.current), []);
	const say = useCallback((at: At, note: Note | null) => {
		clearTimeout(timer.current);
		setSaid(note && { at, note });
		if (note?.passing) timer.current = setTimeout(() => setSaid(null), NOTE_MS);
	}, []);
	return { said, say };
};
