// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A line in the composer, over the text box, that offers something and takes
// your answer, such as suggested replies or compacting a large conversation,
// or that only says something, such as where your message goes.

import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

/** One answer to an offer. The one that takes it up is `primary`. */
export const OfferButton = ({
	children,
	onClick,
	primary = false,
	disabled = false,
	title,
	className,
}: {
	children: ReactNode;
	onClick: () => void;
	primary?: boolean;
	disabled?: boolean;
	title?: string;
	className?: string;
}) => (
	<button
		type="button"
		disabled={disabled}
		title={title}
		onClick={onClick}
		className={cn(
			"shrink-0 cursor-pointer rounded-[4px] font-medium outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-60",
			primary && "text-primary",
			className
		)}
	>
		{children}
	</button>
);

/** What it offers or says, with any answers at the end. */
export const OfferLine = ({ text, children }: { text: ReactNode; children?: ReactNode }) => (
	<div className="flex min-h-[30px] items-center gap-3 border-b border-secondary px-3 py-1.5 text-[11.5px] text-muted-foreground">
		<span className="min-w-0 flex-1" aria-live="polite">
			{text}
		</span>
		{children}
	</div>
);
