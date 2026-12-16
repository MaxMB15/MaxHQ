// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Text with the words a search found marked, as Settings and the command
// palette show their matches.

import { Fragment } from "react";

import type { Span } from "@/settings/search";

/** The spans, the ones that matched marked. */
export const Marked = ({ spans }: { spans: readonly Span[] }) =>
	spans.map((span, at) =>
		span.hit ? (
			<mark
				key={at}
				className="rounded-[2px] bg-[var(--find-match-bg)] text-[var(--find-match-text)]"
			>
				{span.text}
			</mark>
		) : (
			<Fragment key={at}>{span.text}</Fragment>
		)
	);
