// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The window's renames. The sidebar's rows and the agent's header reach
// the same one through `renamesOf`, so both show a new name at once.

import { useStore } from "zustand";

import type { Agent } from "@maxhq/shared/bindings";
import { renamesOf, shownTitle } from "@maxhq/shared/ui/rename-agent";

import { useServices } from "./services";

export { renamesOf };

/** The agent's title, or the name you just gave it while maxd stores it. */
export const useShownTitle = (agent: Agent): string =>
	useStore(renamesOf(useServices()).store, (state) => shownTitle(state, agent));
