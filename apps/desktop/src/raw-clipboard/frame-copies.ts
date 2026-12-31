// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Tells a frame the app draws in what the usual copy does, see frames.ts.

import { type RefObject, useEffect } from "react";

import { copyForm } from "./frames";
import { usualForms, usualFormsStore } from "./prefs";

/** Has copies inside a frame follow the setting, from when it loads. */
export const useFrameCopies = (frame: RefObject<HTMLIFrameElement | null>): void =>
	useEffect(() => {
		const element = frame.current;
		if (!element) return;
		// The frame's origin is opaque, so there's no name to send to.
		const tell = () => element.contentWindow?.postMessage(copyForm(usualForms().copy), "*");
		tell();
		element.addEventListener("load", tell);
		const stop = usualFormsStore().subscribe(tell);
		return () => {
			element.removeEventListener("load", tell);
			stop();
		};
	}, [frame]);
