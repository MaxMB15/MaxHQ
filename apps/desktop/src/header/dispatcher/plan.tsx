// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A dispatcher's plan, in the header's panel and over the composer in the
// dispatcher's own pane: what it would do, item by item, with the files that
// go along, and Confirm and Dismiss. Once it ran, how each item went, with
// links to the agent or task it made.

import type { Agent, Plan, PlanOutcome } from "@maxhq/shared/bindings";
import { CONFIRM_HINT } from "@maxhq/shared/dispatch/conversation";
import { confirm, dismiss, dispatchFlowOf } from "@maxhq/shared/dispatch/flow";
import {
	itemLines,
	itemMode,
	itemPhrase,
	itemPreview,
	planSummary,
	resultRows,
	resultsTitle,
	stepFiles,
} from "@maxhq/shared/dispatch/plan";
import { useI18n } from "@maxhq/shared/i18n";
import { MODE_LABEL } from "@maxhq/shared/settings/permission";
import { sentence } from "@maxhq/shared/status/format";
import { all } from "@maxhq/shared/view/replica";
import { ChevronDown, ChevronRight } from "lucide-react";
import { Fragment, useState } from "react";
import { useStore } from "zustand";

import { openAgent } from "@/app/open-agent";
import { useServices, useView } from "@/app/services";
import { useMeantKeys } from "@/lib/meant-keys";
import { cn } from "@/lib/utils";
import { PRIMARY, SECONDARY } from "@/settings/controls";
import { openSettings } from "@/settings/store";
import { tourMark } from "@/tour/mark";

import { StepFiles } from "./step-files";

/** A key hint inside a button, left out of its name. */
const Key = ({ children }: { children: string }) => {
	useI18n();
	return (
		<kbd aria-hidden className="font-sans text-[10.5px] opacity-70">
			{children}
		</kbd>
	);
};

/** A plan waiting on you: the summary, its items, and Confirm and Dismiss. */
export const PlanView = ({
	plan,
	busy,
	keys = false,
	onConfirm,
	onDismiss,
}: {
	plan: Plan;
	busy: boolean;
	/** Whether Enter confirms it and Esc dismisses it here, which the buttons say. */
	keys?: boolean;
	onConfirm: () => void;
	onDismiss: () => void;
}) => {
	const { t } = useI18n();

	const view = useView((s) => s.view);
	const [opened, setOpened] = useState<ReadonlySet<number>>(() => new Set());
	const toggle = (index: number) => {
		const next = new Set(opened);
		if (!next.delete(index)) next.add(index);
		setOpened(next);
	};
	return (
		<section
			aria-label={t("Plan")}
			{...tourMark("plan")}
			className="flex shrink-0 flex-col gap-2 border-t border-sidebar-border px-4 py-3"
		>
			<p className="text-[12.5px] font-[600] text-foreground">
				{sentence(planSummary(view, plan))}
			</p>
			<ol className="flex max-h-[260px] flex-col gap-1.5 overflow-y-auto">
				{plan.items.map((item, index) => {
					const open = opened.has(index);
					const mode = itemMode(view, item);
					const preview = itemPreview(item);
					return (
						<li key={index} className="rounded-[8px] border border-track bg-subpanel">
							<button
								type="button"
								aria-expanded={open}
								onClick={() => toggle(index)}
								className="flex w-full items-start gap-2 px-2.5 py-2 text-left"
							>
								{open ? (
									<ChevronDown
										size={12}
										aria-hidden
										className="mt-[3px] shrink-0"
									/>
								) : (
									<ChevronRight
										size={12}
										aria-hidden
										className="mt-[3px] shrink-0"
									/>
								)}
								<span className="flex min-w-0 flex-col gap-0.5">
									<span className="text-[12.5px] text-foreground">
										{sentence(itemPhrase(view, item))}
									</span>
									<span className="text-[11.5px] text-muted-foreground">
										{item.reason}
									</span>
									{mode ? (
										<span
											className={
												mode === "full_access"
													? "text-[11.5px] font-[600] text-status-error"
													: "text-[11.5px] text-muted-foreground"
											}
										>
											{t("Runs in {{value2}}", { value2: MODE_LABEL[mode] })}
										</span>
									) : null}
									{preview ? (
										<span className="text-[11.5px] break-words whitespace-pre-wrap text-muted-foreground">
											{preview}
										</span>
									) : null}
									<StepFiles files={stepFiles(item.step)} />
								</span>
							</button>
							{open ? (
								<dl className="grid grid-cols-[max-content_1fr] gap-x-3 gap-y-1 border-t border-sidebar-border px-2.5 py-2 text-[12px] select-text">
									{itemLines(view, plan, index).map((line, i) => (
										<Fragment key={`${i}:${line.label}`}>
											<dt className="text-muted-foreground">{line.label}</dt>
											<dd className="min-w-0 break-words whitespace-pre-wrap text-foreground">
												{line.value}
											</dd>
										</Fragment>
									))}
								</dl>
							) : null}
						</li>
					);
				})}
			</ol>
			<div className="flex items-center gap-2">
				<span className="mr-auto text-[11.5px] text-muted-foreground">{CONFIRM_HINT}</span>
				<button
					type="button"
					className={SECONDARY}
					disabled={busy}
					aria-keyshortcuts={keys ? "Escape" : undefined}
					onClick={onDismiss}
				>
					{t("Dismiss")}
					{keys ? <Key>Esc</Key> : null}
				</button>
				<button
					type="button"
					className={PRIMARY}
					disabled={busy}
					aria-keyshortcuts={keys ? "Enter" : undefined}
					{...tourMark("confirm")}
					onClick={onConfirm}
				>
					{t("Confirm")}
					{keys ? <Key>Enter</Key> : null}
				</button>
			</div>
		</section>
	);
};

/** A plan that ran: how each item went, with links to what it made. */
export const Results = ({
	plan,
	results,
	onOpen,
	onClose,
}: {
	plan: Plan;
	results: readonly PlanOutcome[];
	/** Hears when a link leaves for what the plan made. */
	onOpen?: () => void;
	/** Puts the results away, where nothing else does. */
	onClose?: () => void;
}) => {
	const { t } = useI18n();

	const services = useServices();
	const view = useView((s) => s.view);
	const rows = resultRows(view, plan, results);
	return (
		<section
			aria-label={t("Plan results")}
			className="flex shrink-0 flex-col gap-2 border-t border-sidebar-border px-4 py-3"
		>
			<div className="flex items-center gap-2">
				<p className="mr-auto text-[12.5px] font-[600] text-foreground">
					{resultsTitle(results)}
				</p>
				{onClose ? (
					<button type="button" className={SECONDARY} onClick={onClose}>
						{t("Close")}
					</button>
				) : null}
			</div>
			<ol className="flex flex-col gap-1.5">
				{rows.map((row, index) => {
					const { agent } = row;
					return (
						<li
							key={index}
							className="flex items-center gap-3 rounded-[8px] border border-track bg-subpanel px-2.5 py-2"
						>
							<span className="flex min-w-0 flex-1 flex-col gap-0.5">
								<span className="text-[12.5px] text-foreground">{row.phrase}</span>
								<span
									className={cn(
										"text-[11.5px]",
										row.failed
											? "text-status-error-text"
											: "text-muted-foreground"
									)}
								>
									{row.line}
								</span>
							</span>
							{agent ? (
								<button
									type="button"
									className={SECONDARY}
									onClick={() => {
										onOpen?.();
										openAgent(services, agent);
									}}
								>
									{t("Open agent")}
								</button>
							) : null}
							{row.task !== null ? (
								<button
									type="button"
									className={SECONDARY}
									onClick={() => {
										onOpen?.();
										openSettings(services, { kind: "scheduled-tasks" });
									}}
								>
									{t("Open task")}
								</button>
							) : null}
						</li>
					);
				})}
			</ol>
		</section>
	);
};

/**
 * The plan of the dispatcher that `agent` is, over its composer in its own
 * pane, or how the last one went. Nothing for any other agent.
 */
export const PanePlan = ({ agent }: { agent: Agent }) => {
	const { t } = useI18n();
	const { guard } = useMeantKeys<HTMLDivElement>();
	const { source } = useServices();
	const flow = dispatchFlowOf(source);
	const { busy, note, ran } = useStore(flow.store);
	const dispatcher = useView((s) =>
		all(s.view, "dispatcher").find((each) => each.agent === agent.id)
	);
	if (!dispatcher) return null;
	const { device, plan } = dispatcher;
	if (!plan && !ran) return null;
	return (
		<div className="shrink-0 px-7 pb-3.5">
			<div
				data-card={t("Plan")}
				{...guard}
				className="mx-auto max-w-[744px] overflow-hidden rounded-xl border border-input bg-card [&>section]:border-t-0"
			>
				{plan ? (
					<PlanView
						key={plan.id}
						plan={plan}
						busy={busy}
						onConfirm={() => void confirm(flow, device, plan)}
						onDismiss={() => void dismiss(flow, device, plan)}
					/>
				) : ran ? (
					<Results
						plan={ran.plan}
						results={ran.results}
						onClose={() => flow.store.setState({ ran: null })}
					/>
				) : null}
				{note ? (
					<p
						role="alert"
						className="border-t border-sidebar-border px-4 py-2 text-[12px] text-status-error-text"
					>
						{note}
					</p>
				) : null}
			</div>
		</div>
	);
};
