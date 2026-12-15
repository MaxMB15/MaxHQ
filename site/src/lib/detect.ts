// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { useEffect, useState } from "react";
import type { Arch, System } from "./files";

/**
 * The visitor's system from the user agent. It only chooses which download
 * tab opens first, so a wrong guess costs one click.
 */
export const systemOf = (userAgent: string, maxTouchPoints: number): System | null => {
	if (/iPhone|iPad|iPod/.test(userAgent)) return "iphone";
	if (/Android/.test(userAgent)) return "android";
	// iPadOS asks for the desktop site as a Mac, but a Mac has no touch screen.
	if (/Macintosh|Mac OS X/.test(userAgent)) return maxTouchPoints > 1 ? "iphone" : "macos";
	if (/Windows/.test(userAgent)) return "windows";
	if (/CrOS/.test(userAgent)) return null;
	if (/Linux|X11/.test(userAgent)) return "linux";
	return null;
};

/** The architecture a user agent names. Browsers on Macs and Windows say x86 either way. */
export const archOfUserAgent = (userAgent: string): Arch | null => {
	if (/aarch64|arm64/i.test(userAgent)) return "arm64";
	if (/x86_64|x64|amd64/i.test(userAgent) && !/Macintosh/.test(userAgent)) return "x64";
	return null;
};

/** The `architecture` hint Chromium browsers give: "arm" or "x86". */
export const archOfHint = (architecture: unknown): Arch | null => {
	if (architecture === "arm") return "arm64";
	if (architecture === "x86") return "x64";
	return null;
};

type HighEntropy = {
	getHighEntropyValues?: (hints: string[]) => Promise<{ architecture?: unknown }>;
};

export type Detected = { system: System | null; arch: Arch | null };

/**
 * The visitor's system and architecture. Only Chromium browsers can tell
 * Apple silicon from Intel, through the architecture hint, so elsewhere a
 * Mac's arch stays null and the page suggests Apple silicon.
 */
export const detect = async (nav: {
	userAgent: string;
	maxTouchPoints?: number;
	userAgentData?: HighEntropy;
}): Promise<Detected> => {
	const system = systemOf(nav.userAgent, nav.maxTouchPoints ?? 0);
	let arch = archOfUserAgent(nav.userAgent);
	try {
		const hints = await nav.userAgentData?.getHighEntropyValues?.(["architecture"]);
		arch = archOfHint(hints?.architecture) ?? arch;
	} catch {
		// A browser may refuse the hint. The user agent's answer stands.
	}
	return { system, arch };
};

/**
 * The visitor's system once the browser has said. Null on the server and on
 * the first render in the browser, so the two match; it arrives in an effect.
 */
export const useDetected = (): Detected | null => {
	const [detected, setDetected] = useState<Detected | null>(null);
	useEffect(() => {
		let live = true;
		void detect(navigator).then((found) => {
			if (live) setDetected(found);
		});
		return () => {
			live = false;
		};
	}, []);
	return detected;
};
