// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Whether this phone may take a project out of yours, from its menu or from
// the row that says what added it. No React Native here, so the tests use it.

import type { DeviceId, ProjectId } from "@maxhq/shared/bindings";
import { namedBy } from "@maxhq/shared/view/own-projects";
import type { ViewState } from "@maxhq/shared/view/replica";

/**
 * Whether every device that names `project` as yours `lets` this phone do
 * everything, which taking it out needs on each of them.
 */
export const letsTakeOut = (
	view: ViewState,
	project: ProjectId,
	lets: (device: DeviceId) => boolean
): boolean => namedBy(view, project).every(lets);
