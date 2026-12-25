// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Whether the panel under the dispatcher's box is open, in each window. It
// lies over the panes, so a tour closes it when it points at one of those.

import { useMemo } from "react";
import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";

import { type Services, useServices } from "@/app/services";
import { perSource } from "@maxhq/shared/lib/per-source";

const panelOf = perSource<Services, StoreApi<{ readonly open: boolean }>>(() =>
	createStore(() => ({ open: false }))
);

/** Opens or closes the dispatcher's panel. Its conversation carries on. */
export const showDispatcher = (services: Services, open: boolean): void =>
	panelOf(services).setState({ open });

/** Whether the dispatcher's panel is open, and what opens or closes it. */
export const useDispatcherPanel = (): readonly [boolean, (open: boolean) => void] => {
	const services = useServices();
	const show = useMemo(() => (open: boolean) => showDispatcher(services, open), [services]);
	return [useStore(panelOf(services), ({ open }) => open), show];
};
