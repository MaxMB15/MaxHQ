// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Whether this Mac turns HEIC photos into JPEGs before they upload to a
// device whose `maxd` can't read HEIC. The app saves it, so it lasts. In a
// browser, or off a Mac, where nothing converts, there's no switch.

import { commands } from "@/data/tauri-commands";

import { unwrap } from "./failure";
import { inApp } from "./platform";

/** Whether HEIC photos go as JPEGs, or null when there's no switch to show. */
export const heicToJpeg = (): Promise<boolean | null> =>
	inApp() ? commands.heicToJpeg() : Promise.resolve(null);

/** Turns it on or off. */
export const setHeicToJpeg = (on: boolean): Promise<void> =>
	inApp() ? unwrap(commands.setHeicToJpeg(on)).then(() => undefined) : Promise.resolve();
