// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The chip in an agent's header that says how many files changed in its
// checkout and opens them. It reads the count for an agent you have open,
// and again when its turn ends, and shows only once there's something to
// see. Why a read failed is for the Changes pane to say.

import { FileDiff } from "lucide-react";
import { useStore } from "zustand";

import { useServices } from "@/app/services";
import { ariaKeys, keyHint, SHORTCUTS } from "@/layout/shortcuts";
import { panesOf } from "@/layout/panes";
import { useWindowVisible } from "@/layout/shown";
import { tourMark } from "@/tour/mark";
import type { AgentId } from "@maxhq/shared/bindings";
import { filesText } from "@maxhq/shared/changes/look";
import { t, formatNumber, useI18n } from "@maxhq/shared/i18n";

import { useAgentChanges, useReadsOnTurns } from "./state";

/** How many files changed in the agent's checkout, or 0 until that's known. */
export const useChangedFiles = (agent: AgentId): number => {
	const reader = useAgentChanges(agent);
	useReadsOnTurns(agent, reader, useWindowVisible());
	return useStore(reader.store, ({ shown }) =>
		shown?.kind === "files" ? shown.changes.files_total : 0
	);
};

/** The chip. Folded, it keeps its number. */
export const ChangesChip = ({
	agent,
	files,
	folded,
}: {
	agent: AgentId;
	files: number;
	folded: boolean;
}) => {
	useI18n();
	const services = useServices();
	const label = t("Show what changed in {{files}}", { files: filesText(files) });
	return (
		<button
			type="button"
			{...tourMark("changes")}
			aria-label={label}
			aria-keyshortcuts={ariaKeys(SHORTCUTS.changes)}
			title={`${label} ${keyHint(SHORTCUTS.changes)}`}
			onClick={() => panesOf(services).openChanges(agent)}
			className="hit inline-flex shrink-0 items-center gap-[5px] tabular-nums hover:text-foreground"
		>
			<FileDiff size={12} strokeWidth={2} aria-hidden className="shrink-0" />
			{folded ? formatNumber(files) : filesText(files)}
		</button>
	);
};
