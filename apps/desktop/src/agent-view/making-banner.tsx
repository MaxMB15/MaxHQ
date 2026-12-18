// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Over the composer of an agent whose move makes a place first: what's made
// and where, how far it is, and Stop, which calls the move off. One that
// ended says why until you dismiss it.

import { HardDriveDownload, TriangleAlert } from "lucide-react";

import { useServices, useSteadyView } from "@/app/services";
import { SECONDARY } from "@/settings/controls";
import { makingHome, makingLine } from "@maxhq/shared/agent-access/move-place";
import { useSend } from "@maxhq/shared/agent-view/answer";
import type { AgentId } from "@maxhq/shared/bindings";
import { useI18n } from "@maxhq/shared/i18n";

/** The place being made for a move of `agent`, or nothing when none is. */
export const MakingBanner = ({ agent }: { agent: AgentId }) => {
	const { t } = useI18n();
	const { source } = useServices();
	const view = useSteadyView();
	const line = makingLine(view, agent);
	const home = makingHome(view, agent);
	const [state, send] = useSend((key: string) => source.stopMaking(home ?? "", key));
	if (!line || home === null) return null;
	const Icon = line.ended ? TriangleAlert : HardDriveDownload;
	return (
		<div className="shrink-0 px-7 pb-2">
			<section
				aria-label={line.title}
				className="mx-auto flex max-w-[744px] items-center gap-[11px] rounded-[10px] border border-input bg-card py-2.5 pr-3 pl-3.5"
			>
				<span
					aria-hidden
					className="grid size-[26px] shrink-0 place-items-center rounded-md border border-input bg-hover-card text-secondary-foreground"
				>
					<Icon size={13} strokeWidth={2.2} />
				</span>
				<div className="flex min-w-0 flex-1 flex-col gap-[3px]">
					<h3 className="text-[13px] font-semibold text-foreground-strong">
						{line.title}
					</h3>
					<p
						role="status"
						className="text-[12px] leading-[1.45] break-words text-muted-foreground tabular-nums select-text"
					>
						{state.state === "failed" ? state.message : line.detail}
					</p>
					{line.percent !== null ? (
						<div
							role="progressbar"
							aria-label={line.title}
							aria-valuemin={0}
							aria-valuemax={100}
							aria-valuenow={line.percent}
							className="h-1 overflow-hidden rounded-full bg-hover-card"
						>
							<div
								className="h-full rounded-full bg-primary transition-[width] duration-300"
								style={{ width: `${line.percent}%` }}
							/>
						</div>
					) : null}
				</div>
				<button
					type="button"
					className={SECONDARY}
					disabled={state.state === "sending"}
					onClick={() => send(line.key)}
				>
					{line.ended ? t("Dismiss") : t("Stop")}
				</button>
			</section>
		</div>
	);
};
