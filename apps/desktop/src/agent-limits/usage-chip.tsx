// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The chip on an agent's sidebar row for what it uses: its CPU once it
// keeps more than one core busy, else its memory past 1 GB, with an arrow
// while that keeps growing. Most rows show none. Pointing at it shows both
// readings.

import { processDetail } from "@maxhq/shared/agent-limits/actions";
import { usageChip } from "@maxhq/shared/agent-limits/usage";
import type { AgentUsage } from "@maxhq/shared/bindings";
import { t as translate, useI18n } from "@maxhq/shared/i18n";

import { cn } from "@/lib/utils";

/** The usage chip for an agent's row, when the shared rule shows one. */
export const RowUsageChip = ({ usage }: { usage: AgentUsage | null | undefined }) => {
	useI18n();
	const chip = usageChip(usage);
	if (!chip || !usage) return null;
	const growing = chip.kind === "memory" && chip.growing;
	return (
		<span
			data-usage-chip={chip.kind}
			title={processDetail({ cpu: usage.cpu, memory: usage.memory })}
			// A reading cut short would mislead, so it never shrinks; the row
			// hides it whole when it runs out of room.
			className={cn(
				"inline-flex h-4 shrink-0 items-center gap-0.5 rounded-[4px] border px-1 font-mono text-[10.5px] whitespace-nowrap tabular-nums",
				chip.kind === "cpu" || growing
					? "border-status-busy/45 text-status-busy-text"
					: "border-track text-muted-foreground"
			)}
		>
			{chip.text}
			{growing ? (
				<>
					<span aria-hidden>↗</span>
					<span className="sr-only">{`, ${translate("Growing")}`}</span>
				</>
			) : null}
		</span>
	);
};
