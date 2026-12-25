// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The agent's MCP servers that don't work: a card over the composer that
// names each one, says why and what helps, and a dialog behind the More
// menu's MCP servers that lists them all with their state. The command that
// signs in sits in a block of its own with Copy and Run, as a command in a
// reply does. Dismiss puts the card away for every agent on the login until
// the server connects. The dialog keeps saying it for whoever looks.

import { Unplug } from "lucide-react";

import { askRestart, restartCli } from "@maxhq/shared/agent-limits/actions";
import { mcpCard, mcpRows, type McpRow } from "@maxhq/shared/agent-view/mcp";
import type { Agent, AgentId } from "@maxhq/shared/bindings";
import { t, useI18n } from "@maxhq/shared/i18n";
import { type Action, useAction } from "@maxhq/shared/lib/use-action";

import { useServices, useSteadyView } from "@/app/services";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogHeader } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

import { CodeBlock } from "./code-block";

const TONE: Readonly<Record<McpRow["tone"], string>> = {
	works: "text-status-ready-text",
	trouble: "text-status-busy-text",
	quiet: "text-muted-foreground",
};

/** The command that helps with a server, in a block with Copy and Run. */
const Help = ({ agent, row }: { agent: AgentId; row: McpRow }) =>
	row.help ? (
		<CodeBlock code={row.help.command} lang="sh" title={row.help.what} agent={agent} />
	) : null;

/** Why the last press didn't work, if it didn't. */
const Failure = ({ action }: { action: Action }) =>
	action.note?.error ? (
		<p role="alert" className="text-[11.5px] text-status-error-text">
			{action.note.text}
		</p>
	) : null;

/** Restart CLI, as the agent's menu has it, which has the CLI try every server again. */
const RestartButton = ({ agent, action }: { agent: Agent; action: Action }) => {
	const { source } = useServices();
	const { label, detail, off, ask } = restartCli(useSteadyView(), agent);
	return (
		<Button
			size="md"
			disabled={action.busy || off !== null}
			title={off ?? detail}
			onClick={() => void action.run(null, () => askRestart(source, agent.id, ask))}
		>
			{label}
		</Button>
	);
};

/** The card over the composer, or nothing while every server works or is dismissed. */
export const McpCard = ({ agent }: { agent: Agent }) => {
	useI18n();
	const { source } = useServices();
	const card = mcpCard(useSteadyView(), agent);
	const action = useAction();
	if (!card) return null;
	const { title, body, rows } = card;
	return (
		<div className="flex shrink-0 flex-col px-7 pb-2">
			<section
				aria-label={title}
				data-card={title}
				className="mx-auto flex w-full max-w-[744px] flex-col gap-2 rounded-[10px] border border-status-busy/45 bg-card py-2.5 pr-3 pl-3.5"
			>
				{/* The buttons go under the words where the pane is narrow. */}
				<div className="flex flex-wrap items-start justify-end gap-x-[11px] gap-y-2">
					<div className="flex min-w-0 flex-[1_1_280px] items-start gap-[11px]">
						<span
							aria-hidden
							className="grid size-[26px] shrink-0 place-items-center rounded-md border border-input bg-hover-card text-status-busy-text"
						>
							<Unplug size={13} strokeWidth={2.2} />
						</span>
						<div className="flex min-w-0 flex-1 flex-col gap-[3px]">
							<h3 className="text-[13px] font-semibold wrap-anywhere text-foreground-strong">
								{title}
							</h3>
							<p className="text-[12px] leading-[1.45] text-muted-foreground">
								{body}
							</p>
							<Failure action={action} />
						</div>
					</div>
					<div className="flex shrink-0 gap-2">
						<RestartButton agent={agent} action={action} />
						<Button
							size="md"
							disabled={action.busy}
							onClick={() => void action.run(null, () => source.dismissMcp(agent.id))}
						>
							{t("Dismiss")}
						</Button>
					</div>
				</div>
				{/* Cards that float scroll together once they're opened. */}
				<ul className="flex max-h-[32vh] flex-col gap-2 overflow-y-auto pl-[37px] in-data-[cards=floating]:max-h-none">
					{rows.map((row) => (
						<li key={row.key} className="flex flex-col gap-1.5">
							<p className="text-[12px] leading-[1.45] wrap-anywhere text-muted-foreground">
								{rows.length > 1 ? (
									<>
										<span className="font-medium text-secondary-foreground">
											{row.name}
										</span>{" "}
									</>
								) : null}
								{row.note}
							</p>
							<Help agent={agent.id} row={row} />
						</li>
					))}
				</ul>
			</section>
		</div>
	);
};

/** Every server of the agent with its state, those that need you first. */
export const McpDialog = ({
	agent,
	open,
	onOpenChange,
}: {
	agent: Agent;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) => {
	useI18n();
	const rows = mcpRows(useSteadyView(), agent, "desktop");
	const action = useAction();
	return (
		<Dialog open={open} onOpenChange={onOpenChange} size="lg">
			<DialogBody>
				<DialogHeader
					title={t("MCP servers")}
					description={t("What this agent's CLI last said about each one.")}
					end={
						rows.some((row) => row.tone === "trouble") ? (
							<RestartButton agent={agent} action={action} />
						) : null
					}
					closes
				>
					<Failure action={action} />
				</DialogHeader>
				<ul className="flex flex-col divide-y divide-border">
					{rows.map((row) => (
						<li
							key={row.key}
							className="flex flex-col gap-1.5 py-2.5 first:pt-0 last:pb-0"
						>
							<div className="flex items-baseline gap-3">
								<span className="min-w-0 flex-1 text-[12.5px] font-medium wrap-anywhere text-foreground">
									{row.name}
								</span>
								<span className={cn("shrink-0 text-[12px]", TONE[row.tone])}>
									{row.status}
								</span>
							</div>
							{row.note ? (
								<p className="text-[12px] leading-[1.45] wrap-anywhere text-muted-foreground">
									{row.note}
								</p>
							) : null}
							<Help agent={agent.id} row={row} />
						</li>
					))}
				</ul>
			</DialogBody>
		</Dialog>
	);
};
