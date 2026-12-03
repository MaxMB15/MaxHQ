// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The chips a Control pill's grant puts in both agents' headers: "Controls
// Release notes" on the holder's and "Controlled by Planner" on the
// target's. Each opens a popover that says since when and until when, with
// Take back control and a way to the other agent; the target's also opens
// "Who can reach this agent".

import { useI18n } from "@maxhq/shared/i18n";

import { ChevronRight, Link2 } from "lucide-react";
import { useState } from "react";

import { openAgent } from "@/app/open-agent";
import { useServices, useView } from "@/app/services";
import { Popover, PopoverPopup, PopoverTrigger } from "@/components/ui/popover";
import { SECONDARY } from "@/settings/controls";
import type { Agent, ControlGrant } from "@maxhq/shared/bindings";
import {
	controlFailure,
	controlsHeldBy,
	controlsOver,
	takeBackGrant,
} from "@maxhq/shared/agent-access/control";
import { formatClock } from "@maxhq/shared/status/format";

/** The look of a header chip. */
const CHIP =
	"inline-flex h-[22px] shrink-0 items-center gap-[5px] rounded-md border border-track bg-secondary px-[7px] text-[11.5px] whitespace-nowrap text-secondary-foreground hover:bg-accent";

const LINK =
	"flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-[12.5px] text-foreground hover:bg-accent";

/** One chip and its popover. `side` says which end of the grant this header is. */
const ControlChip = ({
	grant,
	side,
	folded,
	onReachers,
}: {
	grant: ControlGrant;
	side: "holder" | "target";
	folded: boolean;
	onReachers?: () => void;
}) => {
	const { t } = useI18n();

	const services = useServices();
	const view = useView((s) => s.view);
	const [open, setOpen] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const name = (agent: string) => view.tables.agent.get(agent)?.title || t("This agent is gone");
	const holder = name(grant.holder);
	const target = name(grant.target);
	const other = side === "holder" ? grant.target : grant.holder;
	const label =
		side === "holder"
			? t("Controls {{target}}", { target })
			: t("Controlled by {{holder}}", { holder });
	const time = formatClock(grant.pill.at);
	const since =
		grant.pill.until === "reply_ends"
			? t("Since your message at {{time}} · until {{holder}} finishes this reply", {
					time,
					holder,
				})
			: t("Since your message at {{time}} · until you take it back", { time });

	const takeBack = async () => {
		setBusy(true);
		setError(null);
		try {
			const failure = controlFailure(await takeBackGrant(services.source, view, grant));
			if (failure) setError(failure);
			else setOpen(false);
		} catch (e) {
			console.warn("Couldn't take back control", e);
			setError(t("Couldn't {{what}}. Try again.", { what: t("take back control") }));
		} finally {
			setBusy(false);
		}
	};

	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger title={label} className={CHIP}>
				<Link2 aria-hidden size={12} strokeWidth={2} />
				<span className={folded ? "sr-only" : undefined}>{label}</span>
			</PopoverTrigger>
			<PopoverPopup align="start" className="flex w-[280px] flex-col gap-2 p-3">
				<p className="text-[12.5px] font-[600] text-foreground">{label}</p>
				<p className="text-[11.5px] text-muted-foreground">{since}</p>
				{error ? (
					<p role="alert" className="text-[11.5px] text-status-error-text">
						{error}
					</p>
				) : null}
				<button
					type="button"
					className={SECONDARY}
					disabled={busy}
					onClick={() => void takeBack()}
				>
					{t("Take back control")}
				</button>
				<div className="-mx-1 flex flex-col">
					<button
						type="button"
						className={LINK}
						onClick={() => {
							setOpen(false);
							openAgent(services, other);
						}}
					>
						{t("Open {{name}}", { name: name(other) })}
						<ChevronRight aria-hidden size={13} className="text-muted-foreground" />
					</button>
					{side === "target" && onReachers ? (
						<button
							type="button"
							className={LINK}
							onClick={() => {
								setOpen(false);
								onReachers();
							}}
						>
							{t("Who can reach this agent")}
							<ChevronRight aria-hidden size={13} className="text-muted-foreground" />
						</button>
					) : null}
				</div>
			</PopoverPopup>
		</Popover>
	);
};

/** How many control chips `agent`'s header shows, so it can fold its labels. */
export const useControlChipCount = (agent: Agent): number => {
	const view = useView((s) => s.view);
	return controlsHeldBy(view, agent.id).length + controlsOver(view, agent.id).length;
};

/** The control chips in `agent`'s header: what it controls, then what controls it. */
export const ControlChips = ({
	agent,
	folded,
	onReachers,
}: {
	agent: Agent;
	folded: boolean;
	onReachers?: () => void;
}) => {
	useI18n();
	const view = useView((s) => s.view);
	return (
		<>
			{controlsHeldBy(view, agent.id).map((grant) => (
				<ControlChip
					key={`holds-${grant.target}`}
					grant={grant}
					side="holder"
					folded={folded}
				/>
			))}
			{controlsOver(view, agent.id).map((grant) => (
				<ControlChip
					key={`held-by-${grant.holder}`}
					grant={grant}
					side="target"
					folded={folded}
					onReachers={onReachers}
				/>
			))}
		</>
	);
};
