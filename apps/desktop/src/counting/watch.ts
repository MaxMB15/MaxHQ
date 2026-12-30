// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Has this window look at counting as it opens and whenever it gets the
// focus back, so an app that stays open for days still counts each one.

import type { Services } from "@/app/services";
import { watchCounting } from "@maxhq/shared/counting/counting";
import type { Unsubscribe } from "@maxhq/shared/data/source";

export const watchWindowCounting = (services: Services): Unsubscribe =>
	watchCounting(services, (look) => {
		if (!document.hidden) look();
		window.addEventListener("focus", look);
		return () => window.removeEventListener("focus", look);
	});
