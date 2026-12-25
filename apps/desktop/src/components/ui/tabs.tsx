// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A page's or a dialog's tabs: a row of names, of which one is on, over the
// panel it shows.

import { Tabs as TabsPrimitive } from "@base-ui/react/tabs";

/** Holds the names and their panels. */
export const Tabs = TabsPrimitive.Root;

/**
 * The row of names. Each is as wide as its word, and where they don't all
 * fit the row scrolls sideways. Its edges leave room for a name's focus ring,
 * and it's placed, as Base UI scrolls to the one that's on by where it is in it.
 */
export const TabsList = ({ children }: { children: TabsPrimitive.List.Props["children"] }) => (
	<TabsPrimitive.List className="relative -m-1 flex min-w-0 gap-1 overflow-x-auto overscroll-x-contain p-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
		{children}
	</TabsPrimitive.List>
);

/** One name, which shows the panel with the same `value`. */
export const TabsTab = (props: Omit<TabsPrimitive.Tab.Props, "className">) => (
	<TabsPrimitive.Tab
		className="h-control-md shrink-0 rounded-control px-2.5 whitespace-nowrap text-control text-secondary-foreground hover:bg-secondary data-active:bg-selected data-active:text-foreground"
		{...props}
	/>
);

/** What shows while its tab is on. */
export const TabsPanel = TabsPrimitive.Panel;
