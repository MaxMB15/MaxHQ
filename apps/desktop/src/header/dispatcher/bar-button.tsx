// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import type { LucideIcon } from "lucide-react";

import { Button, type ButtonProps } from "@/components/ui/button";

/**
 * A quiet button in the bar over the dispatcher's conversation. The bar is
 * one line in every language: where it's narrow each button is its icon,
 * with the words on hover.
 */
export const BarButton = ({
	icon: Icon,
	label,
	...props
}: { icon: LucideIcon; label: string } & Omit<ButtonProps, "children" | "className" | "title">) => (
	<Button
		tone="ghost"
		size="md"
		title={label}
		className="@max-[40rem]/bar:w-control-md @max-[40rem]/bar:px-0"
		{...props}
	>
		<Icon aria-hidden className="hidden size-icon stroke-icon @max-[40rem]/bar:block" />
		<span className="@max-[40rem]/bar:sr-only">{label}</span>
	</Button>
);
