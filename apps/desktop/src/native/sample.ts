// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The tour's sample project on this computer's disk. In a browser, on the
// sample data, nothing is made or removed.

import type { SampleFolder } from "@maxhq/shared/bindings";
import { SAMPLE_NAME } from "@maxhq/shared/tour/sample";

import { commands } from "@/data/tauri-commands";

import { unwrap } from "./failure";
import { inApp } from "./platform";

/** Makes the sample project in your home folder. */
export const makeSampleProject = (): Promise<SampleFolder> =>
	inApp()
		? unwrap(commands.makeSampleProject())
		: Promise.resolve({ path: `/Users/me/${SAMPLE_NAME}`, git: true });

/** Moves a sample project the app made to the Trash. */
export const removeSampleProject = (path: string): Promise<void> =>
	inApp() ? unwrap(commands.removeSampleProject(path)).then(() => undefined) : Promise.resolve();
