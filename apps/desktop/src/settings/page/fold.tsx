// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What most people leave as it is, folded behind one line that says what's
// in it. A search or a link that leads to a card inside opens it first.

import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";

import { useServices } from "@/app/services";
import { cn } from "@/lib/utils";
import type { SettingsFold } from "@maxhq/shared/guide/settings-link";

import { setFold, useSettings } from "../store";

/** A fold in Settings. What's in it mounts once it's open. */
export const Fold = ({
	fold,
	title,
	hint,
	starts = false,
	children,
}: {
	fold: SettingsFold;
	title: string;
	/** What's in it, which shows while it's closed. */
	hint: string;
	/** Whether it's open until you close it. */
	starts?: boolean;
	children: ReactNode;
}) => {
	const services = useServices();
	const open = useSettings((s) => s.folds[fold] ?? starts);
	return (
		<section aria-label={title} className="flex flex-col gap-3">
			<button
				type="button"
				aria-expanded={open}
				onClick={() => setFold(services, fold, !open)}
				className="flex min-w-0 items-center gap-3 rounded-[11px] border border-track bg-card px-4 py-2.5 text-left hover:bg-secondary"
			>
				<h3 className="shrink-0 text-[12.5px] text-foreground">{title}</h3>
				<span className="min-w-0 flex-1 truncate text-right text-[11.5px] text-muted-foreground">
					{open ? null : hint}
				</span>
				<ChevronRight
					aria-hidden
					size={14}
					className={cn("shrink-0 text-muted-foreground", open && "rotate-90")}
				/>
			</button>
			{open ? children : null}
		</section>
	);
};
