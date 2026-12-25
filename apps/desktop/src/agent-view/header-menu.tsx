// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The More menu at the end of the agent's header. It opens what
// changed in the agent's checkout, opens its shell in the terminal panel,
// runs the project's commands where the header has no room for their
// button, ends the agent's process, which keeps the conversation, copies the
// ID the CLI resumes the session by, saves the conversation as Markdown in a
// file you pick or copies it, opens the agent's access sheet and who can
// reach it, says how its MCP servers do and lists them, links a PR when it
// has none, since the PR chips' menu links the rest, moves it to another
// device, shows what it uses of memory and CPU with their settings, and
// deletes an agent MaxHQ holds.

import {
	Bot,
	Check,
	CircleAlert,
	Copy,
	Ellipsis,
	FileDiff,
	FileDown,
	GitPullRequest,
	MonitorUp,
	Plug,
	Power,
	SquareTerminal,
	Trash2,
	Unplug,
	Users,
} from "lucide-react";

import { useEffect, useState } from "react";

import { IconButton } from "@/components/ui/button";
import { AgentLimitsItems } from "@/agent-limits/menu-items";
import { useServices, useView } from "@/app/services";
import { copyLabel, CopyStatus, useCopy } from "@/components/copy-button";
import {
	Menu,
	MenuFoot,
	MenuItem,
	MenuPopup,
	MenuSeparator,
	MenuTrigger,
} from "@/components/ui/menu";
import { agentRepoRef } from "@maxhq/shared/forge/sign-ins";
import { keyHint, SHORTCUTS } from "@/layout/shortcuts";
import { type RunLines, RunMenuItems } from "@/project-commands/run-menu";
import { inApp } from "@/native/platform";
import { canEnd, sessionIdName, STOP_AGENT } from "@maxhq/shared/agent-view/controls";
import { viewNames } from "@maxhq/shared/agent-view/agent-tools";
import { mcpLine } from "@maxhq/shared/agent-view/mcp";
import type { Agent } from "@maxhq/shared/bindings";
import { agentKind } from "@maxhq/shared/status/agent-kind";

import { conversationText, copyWhenReady, saveWhenReady } from "./export-conversation";
import { Spinner } from "./icons";
import { t as translate, useI18n } from "@maxhq/shared/i18n";

export { sessionIdName } from "@maxhq/shared/agent-view/controls";

// What an entry shows in its icon's place once it did its work, or couldn't.
const DONE = <Check aria-hidden className="size-icon shrink-0 text-primary" strokeWidth={2.4} />;
const FAILED = (
	<CircleAlert aria-hidden className="size-icon shrink-0 stroke-icon text-status-error-text" />
);

/**
 * A menu item that copies `text`, shown under its label. It stays open
 * long enough to say whether the text went to the clipboard.
 */
export const CopyItem = ({ label, text }: { label: string; text: string }) => {
	useI18n();
	const [copied, copy] = useCopy();
	return (
		<MenuItem
			closeOnClick={false}
			onClick={() => copy(text)}
			icon={copied === "copied" ? DONE : copied === "failed" ? FAILED : Copy}
			label={copyLabel(copied, label)}
			detail={
				<span title={text} className="block truncate font-mono">
					{text}
				</span>
			}
		>
			<CopyStatus state={copied} />
		</MenuItem>
	);
};

// Where an export is, and what to say once it's done or why it failed.
type Exporting =
	| { readonly step: "idle" | "loading" | "saving" }
	| { readonly step: "done"; readonly detail: string }
	| { readonly step: "failed"; readonly reason: string };

// How long the outcome shows before the item reads as it did.
const EXPORT_SHOWN_MS = { done: 2000, failed: 5000 } as const;

// What each export says before it starts and once it's done.
const EXPORT_WORDS = {
	save: {
		get label() {
			return translate("Export as Markdown…");
		},
		get detail() {
			return translate("Saves the whole conversation in a file.");
		},
		get done() {
			return translate("Saved as Markdown");
		},
	},
	copy: {
		get label() {
			return translate("Copy as Markdown");
		},
		get detail() {
			return translate("Copies the whole conversation to the clipboard.");
		},
		get done() {
			return translate("Copied as Markdown");
		},
	},
} as const;

// Exports the conversation to a file or the clipboard. It stays open while
// older pages load, and says how it went.
const ExportItem = ({ agent, to }: { agent: Agent; to: "save" | "copy" }) => {
	useI18n();
	const services = useServices();
	const [state, setState] = useState<Exporting>({ step: "idle" });
	const words = EXPORT_WORDS[to];

	useEffect(() => {
		if (state.step !== "done" && state.step !== "failed") return;
		const timer = setTimeout(() => setState({ step: "idle" }), EXPORT_SHOWN_MS[state.step]);
		return () => clearTimeout(timer);
	}, [state]);

	const run = () => {
		if (state.step === "loading" || state.step === "saving") return;
		setState({ step: "loading" });
		const view = services.view.getState().view;
		const names = viewNames(view);
		const text = conversationText(
			services.source,
			agent,
			names,
			agentKind(agent, view.tables.account)
		);
		if (to === "copy") {
			void copyWhenReady(text).then((result) =>
				setState(
					result.ok
						? {
								step: "done",
								detail: translate("The whole conversation is on the clipboard."),
							}
						: { step: "failed", reason: result.reason }
				)
			);
			return;
		}
		void saveWhenReady(text, agent.title, () => setState({ step: "saving" })).then((result) =>
			setState(
				result.step === "saved"
					? { step: "done", detail: result.name }
					: result.step === "failed"
						? { step: "failed", reason: result.reason }
						: { step: "idle" }
			)
		);
	};

	const label =
		state.step === "loading"
			? translate("Loading earlier messages")
			: state.step === "saving"
				? translate("Saving as Markdown")
				: state.step === "done"
					? words.done
					: state.step === "failed"
						? translate("Couldn't export")
						: words.label;
	const detail =
		state.step === "failed"
			? state.reason
			: state.step === "done"
				? state.detail
				: state.step === "saving"
					? translate("Choose where the file goes.")
					: null;
	const icon =
		state.step === "loading" || state.step === "saving" ? (
			<Spinner size={13} />
		) : state.step === "done" ? (
			DONE
		) : state.step === "failed" ? (
			FAILED
		) : to === "save" ? (
			FileDown
		) : (
			Copy
		);
	return (
		<MenuItem
			closeOnClick={false}
			onClick={run}
			icon={icon}
			label={label}
			detail={detail}
			title={words.detail}
		>
			<span role="status" className="sr-only">
				{state.step === "idle" ? "" : label}
			</span>
		</MenuItem>
	);
};

/** The header's More menu. */
export const AgentMenu = ({
	agent,
	onChanges,
	onTerminal,
	commands,
	commandsFolded,
	onEnd,
	onAllow,
	allowed,
	access,
	onReachers,
	reachers = 0,
	onLink,
	onMove,
	moveOff,
	onServers,
	onDelete,
	onFail,
}: {
	agent: Agent;
	/** Opens what changed in the agent's checkout. */
	onChanges: () => void;
	/** Opens the agent's shell in the terminal panel, while its device has terminals. */
	onTerminal?: () => void;
	/** The commands its project keeps, once they're known. */
	commands: RunLines | null;
	/** Whether the header has no room for their button, so they're here. */
	commandsFolded: boolean;
	onEnd: () => void;
	/** Opens the access sheet, when the agent can hold a permission. */
	onAllow?: () => void;
	/** Whether it holds one. */
	allowed?: boolean;
	/**
	 * What it reaches, such as "Picked", when its device takes agent access;
	 * the entry then reads Agent access.
	 */
	access?: string;
	/** Opens "Who can reach this agent", when its device takes agent access. */
	onReachers?: () => void;
	/** How many agents, keys and tasks reach it. */
	reachers?: number;
	/** Opens the field that links a PR, when the agent has none. */
	onLink?: () => void;
	/** Opens the Move dialog, when the agent can move. */
	onMove?: () => void;
	/** Why it can't move now, which turns the entry off. */
	moveOff?: string | null;
	/** Opens the list of its MCP servers. */
	onServers: () => void;
	/** Asks, then deletes the agent, when MaxHQ can. */
	onDelete?: () => void;
	/** Shows why a command didn't run, or a memory or CPU change didn't happen. */
	onFail: (text: string) => void;
}) => {
	useI18n();
	const id = agent.vendor_session_id;
	const end = canEnd(agent);
	const servers = mcpLine(agent);
	// An agent in a GitLab project links merge requests.
	const gitlab = useView((s) => agentRepoRef(s.view, agent.id)?.forge === "gitlab");

	return (
		<Menu>
			<MenuTrigger render={<IconButton icon={Ellipsis} label={translate("More")} />} />
			<MenuPopup align="end">
				<MenuItem
					icon={FileDiff}
					label={translate("Show changes")}
					title={translate("The files it changed, each with its diff.")}
					keys={keyHint(SHORTCUTS.changes)}
					onClick={onChanges}
				/>
				{onTerminal ? (
					<>
						<MenuItem
							icon={SquareTerminal}
							label={translate("Open terminal")}
							title={translate("Work by hand where the agent works.")}
							keys={keyHint(SHORTCUTS.terminal)}
							onClick={onTerminal}
						/>
						<RunMenuItems
							agent={agent.id}
							kept={commands}
							folded={commandsFolded}
							onFail={onFail}
						/>
						<MenuSeparator />
					</>
				) : null}
				{id ? (
					<CopyItem
						label={translate("Copy {{sessionIdName}}", {
							sessionIdName: sessionIdName(agent),
						})}
						text={id}
					/>
				) : null}
				{inApp() ? <ExportItem agent={agent} to="save" /> : null}
				<ExportItem agent={agent} to="copy" />
				{onAllow ? (
					<MenuItem
						icon={Bot}
						label={
							access !== undefined
								? translate("Agent access")
								: allowed
									? translate("Change what it can run")
									: translate("Allow to run agents")
						}
						end={access}
						title={
							access ??
							(allowed
								? translate("Change or revoke its permission.")
								: translate("Let it start and manage other agents."))
						}
						onClick={onAllow}
					/>
				) : null}
				{onReachers ? (
					<MenuItem
						icon={Users}
						label={translate("Who can reach this agent")}
						end={reachers}
						onClick={onReachers}
					/>
				) : null}
				{servers ? (
					<MenuItem
						icon={servers.trouble ? Unplug : Plug}
						label={translate("MCP servers")}
						detail={
							<span className={servers.trouble ? "text-status-busy-text" : undefined}>
								{servers.text}
							</span>
						}
						onClick={onServers}
					/>
				) : null}
				{onLink ? (
					<MenuItem
						icon={GitPullRequest}
						label={
							gitlab
								? translate("Link a merge request")
								: translate("Link a pull request")
						}
						title={translate("Show its state and checks here.")}
						onClick={onLink}
					/>
				) : null}
				{onMove ? (
					<MenuItem
						icon={MonitorUp}
						label={translate("Move to…")}
						detail={moveOff}
						title={
							moveOff ??
							translate("Go on in a new agent on another device, from a summary.")
						}
						disabled={moveOff != null}
						onClick={onMove}
					/>
				) : null}
				<AgentLimitsItems agent={agent.id} submenu onFail={onFail} />
				{end || onDelete ? (
					<MenuFoot>
						{end ? (
							<MenuItem
								icon={Power}
								label={STOP_AGENT.label}
								title={STOP_AGENT.detail}
								onClick={onEnd}
							/>
						) : null}
						{onDelete ? (
							<MenuItem
								icon={Trash2}
								label={translate("Delete agent")}
								title={translate(
									"Stops it and removes it from MaxHQ. Its folder stays."
								)}
								danger
								onClick={onDelete}
							/>
						) : null}
					</MenuFoot>
				) : null}
			</MenuPopup>
		</Menu>
	);
};
