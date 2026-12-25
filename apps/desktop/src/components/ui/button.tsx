// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Every button of the app that has a shape of its own: one with words, and a
// square one with an icon. Their look also comes as classes, from
// `buttonLook`, for an element that isn't a button but reads as one.

import type { LucideIcon } from "lucide-react";
import type { ComponentProps } from "react";

import { cn } from "@/lib/utils";

const TONE = {
	/** The one that does the view's job. */
	primary: "bg-primary font-[650] text-primary-foreground shadow-lit hover:brightness-110",
	secondary: "border-input bg-secondary text-foreground hover:bg-accent",
	/** It throws something away. */
	danger: "border-status-error/45 bg-status-error/12 font-[600] text-status-error-text hover:bg-status-error/20",
	/** Words alone until you point at it, for a row that has enough boxes. */
	ghost: "text-secondary-foreground hover:bg-accent hover:text-foreground",
} as const;

const SIZE = {
	sm: "h-control-sm gap-1 rounded-chip px-2 text-control-sm",
	md: "h-control-md gap-1.5 rounded-control px-2.5 text-control-md",
	lg: "h-control-lg gap-1.5 rounded-control px-3 text-control",
} as const;

// Off, every tone is the same gray, whose words still read.
const OFF =
	"disabled:cursor-default disabled:border-input disabled:bg-secondary disabled:text-muted-foreground disabled:shadow-none disabled:brightness-100";

type Look = {
	tone?: keyof typeof TONE;
	/** `lg` in a dialog, a form or a page, `md` in a card or a pane's bar, `sm` in a row. */
	size?: keyof typeof SIZE;
};

/** A button's classes, for what looks like one but is a link or a trigger. */
export const buttonLook = ({ tone = "secondary", size = "lg" }: Look = {}): string =>
	cn(
		"inline-flex shrink-0 items-center justify-center border border-transparent whitespace-nowrap",
		SIZE[size],
		TONE[tone],
		tone === "ghost" ? "disabled:opacity-50" : OFF
	);

export type ButtonProps = Look & ComponentProps<"button">;

/** A button with words, and an icon beside them if it has one. */
export const Button = ({ tone, size, className, type = "button", ...props }: ButtonProps) => (
	<button type={type} className={cn(buttonLook({ tone, size }), className)} {...props} />
);

/**
 * Words you press in a line of text, such as "Show checks", in the line's own
 * size. It's pressed as tall as any other control.
 */
export const TextButton = ({ className, type = "button", ...props }: ComponentProps<"button">) => (
	<button
		type={type}
		className={cn(
			"hit shrink-0 rounded-chip text-primary hover:underline disabled:no-underline disabled:opacity-50",
			className
		)}
		{...props}
	/>
);

/**
 * The look of a chip you press, in a row of chips that mostly tell, such as
 * an agent's header.
 */
export const CHIP_LOOK =
	"inline-flex h-control-sm shrink-0 items-center gap-[5px] rounded-md border border-track bg-secondary px-[7px] text-control-sm whitespace-nowrap text-secondary-foreground hover:bg-border hover:text-foreground data-popup-open:bg-border data-popup-open:text-foreground";

const SQUARE = {
	md: "size-6 rounded-chip [&_svg]:size-3.5",
	lg: "size-control-lg rounded-control [&_svg]:size-4",
} as const;

/** A square button with an icon alone, which `label` names and explains on hover. */
export const IconButton = ({
	icon: Icon,
	label,
	size = "md",
	className,
	type = "button",
	...props
}: {
	icon: LucideIcon;
	label: string;
	/** `lg` in a dialog's or a page's corner and the window's header, `md` anywhere else. */
	size?: keyof typeof SQUARE;
} & Omit<ComponentProps<"button">, "aria-label" | "children">) => (
	<button
		type={type}
		aria-label={label}
		title={label}
		className={cn(
			"grid shrink-0 place-items-center text-muted-foreground hover:bg-accent hover:text-foreground disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-muted-foreground aria-pressed:bg-accent aria-pressed:text-foreground data-popup-open:bg-accent data-popup-open:text-foreground",
			SQUARE[size],
			className
		)}
		{...props}
	>
		<Icon aria-hidden className="stroke-icon" />
	</button>
);
