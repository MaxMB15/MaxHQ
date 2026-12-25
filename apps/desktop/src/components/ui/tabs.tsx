// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A page's or a dialog's tabs: a row of names, of which one is on, over the
// panel it shows.

import { Tabs as TabsPrimitive } from "@base-ui/react/tabs";

/** Holds the names and their panels. */
export const Tabs = TabsPrimitive.Root;

/** The row of names. */
export const TabsList = ({ children }: { children: TabsPrimitive.List.Props["children"] }) => (
	<TabsPrimitive.List className="flex min-w-0 gap-1">{children}</TabsPrimitive.List>
);

/** One name, which shows the panel with the same `value`. */
export const TabsTab = (props: Omit<TabsPrimitive.Tab.Props, "className">) => (
	<TabsPrimitive.Tab
		className="h-control-md min-w-0 truncate rounded-control px-2.5 text-control text-secondary-foreground hover:bg-secondary data-active:bg-selected data-active:text-foreground"
		{...props}
	/>
);

/** What shows while its tab is on. */
export const TabsPanel = TabsPrimitive.Panel;
