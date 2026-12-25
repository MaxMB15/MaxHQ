// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The picker of a settings row. It shows only its pick, at one width, since
// the row beside it says what it picks. A screen reader hears both.

import type { ComponentProps } from "react";

import { cn } from "@/lib/utils";
import { Picker } from "@/new-agent/picker";
import type { Option } from "@maxhq/shared/new-agent/spec";

/** One choice, whose value is one of a setting's own. */
export type Choice<T extends string> = Option & { readonly value: T };

/** A picker beside the name of the setting it picks. */
export const SettingPicker = <T extends string>({
	options,
	onChange,
	className,
	...rest
}: Omit<ComponentProps<typeof Picker>, "value" | "options" | "onChange" | "valueOnly"> & {
	value: T;
	options: readonly Choice<T>[];
	onChange: (value: T) => void;
}) => (
	<Picker
		{...rest}
		valueOnly
		options={options}
		onChange={(next) => {
			const found = options.find((option) => option.value === next);
			if (found) onChange(found.value);
		}}
		className={cn("w-[180px]", className)}
	/>
);
