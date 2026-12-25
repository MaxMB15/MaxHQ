// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// One changed file on a line: how it changed, its path and how many lines
// it adds and deletes. A PR's files, an agent's changes and the files that
// go back with a conversation share it.

import type { ReactNode } from "react";

import { t, useI18n } from "@maxhq/shared/i18n";
import { withParts } from "@/lib/parts";
import { cn } from "@/lib/utils";

import { PullSize } from "./look";

export const FileLine = ({
	status,
	alert,
	path,
	from,
	size,
	quiet = false,
	children,
}: {
	/** How it changed, in words, or empty for nothing to say. */
	status: string;
	/** Whether the status needs you, such as a conflict. */
	alert?: boolean;
	path: string;
	/** Where it was before it moved. */
	from?: string | null;
	/** How many lines it adds and deletes, when that's known. */
	size?: { readonly additions: number; readonly deletions: number };
	/** Whether its name steps back, as one you're done with does. */
	quiet?: boolean;
	/** What goes before the size. */
	children?: ReactNode;
}) => {
	useI18n();
	const cut = path.lastIndexOf("/") + 1;
	return (
		<>
			{status ? (
				<span
					className={cn(
						"shrink-0",
						alert ? "font-[600] text-status-error-text" : "text-muted-foreground"
					)}
				>
					{status}
				</span>
			) : null}
			{/* Where it's narrow the folder gives way first, and the name last. */}
			<span
				className={cn(
					"flex min-w-0 flex-1 text-left font-mono whitespace-pre",
					quiet ? "text-muted-foreground" : "text-foreground"
				)}
				title={from ? t("{{path}}, moved from {{from}}", { path, from }) : path}
			>
				<span data-find="plain" className="contents">
					<span className="min-w-0 truncate">{path.slice(0, cut)}</span>
					<span className="max-w-full shrink-0 truncate">{path.slice(cut)}</span>
				</span>
				{from ? (
					<span className="ml-[1ch] min-w-0 shrink-[1000] truncate text-muted-foreground">
						{" "}
						{withParts("moved from {{from}}", {
							from: <span data-find="plain">{from}</span>,
						})}
					</span>
				) : null}
			</span>
			{children}
			{size ? <PullSize pull={size} /> : null}
		</>
	);
};
