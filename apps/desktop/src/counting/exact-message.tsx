// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The message counting sends, word for word, folded until you ask for it.

import { type ReactNode, useState } from "react";

import { TextButton } from "@/components/ui/button";
import { COUNTING_WORDS } from "@maxhq/shared/counting/counting";
import { useI18n } from "@maxhq/shared/i18n";

/** A message's own words. */
export const MessageText = ({ message }: { message: string }) => (
	<code className="selectable block rounded-[6px] border border-border bg-subpanel px-2 py-1.5 font-mono text-[11px] leading-4 break-all text-foreground">
		{message}
	</code>
);

/** The message, one click away, with `children` beside what you click. */
export const ExactMessage = ({ message, children }: { message: string; children?: ReactNode }) => {
	useI18n();
	const [open, setOpen] = useState(false);
	return (
		<>
			<div className="flex flex-wrap gap-x-3 gap-y-1">
				<TextButton aria-expanded={open} onClick={() => setOpen((was) => !was)}>
					{open ? COUNTING_WORDS.hideMessage : COUNTING_WORDS.showMessage}
				</TextButton>
				{children}
			</div>
			{open ? <MessageText message={message} /> : null}
		</>
	);
};
