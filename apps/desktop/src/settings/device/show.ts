// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Leaves Settings for a device's page in the main area.

import type { Services } from "@/app/services";

import { closeSettings } from "../store";

/** Shows the page of the device `link` reaches, and closes the settings. */
export const showDevicePage = (services: Services, link: string): void => {
	const ui = services.ui.getState();
	ui.setMode("devices");
	ui.selectLink(link);
	closeSettings(services);
};
