// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What the pickers say about the CLI that lists their models: that a newer
// one is out and may bring the model you miss, with Update where MaxHQ may,
// and at an agent, that its own CLI is older than the one installed, with
// Restart CLI now. They show nothing while everything is current.

import { Menu } from "@base-ui/react/menu";
import type { ReactNode } from "react";

import { Spinner } from "@/agent-view/icons";
import { useServices, useView } from "@/app/services";
import { MENU_ITEM } from "@/composer/pickers";
import { cn } from "@/lib/utils";
import { StatusNote } from "@/settings/controls";
import { openSettings } from "@/settings/store";
import type { Account, Agent } from "@maxhq/shared/bindings";
import { askRestart } from "@maxhq/shared/agent-limits/actions";
import { newerCli, type NewerCli, oldCliNote, type OldCliNote } from "@maxhq/shared/fleet/clis";
import { t as translate, useI18n } from "@maxhq/shared/i18n";
import { useAction } from "@maxhq/shared/lib/use-action";

/** What the line's button does and says, or null while the update runs. */
const useNewerCli = (newer: NewerCli) => {
	const services = useServices();
	const { busy, note, run } = useAction();
	const { row } = newer;
	const running = row.status.tone === "busy";
	return {
		note,
		text: running ? row.status.text : newer.text,
		running,
		button: running
			? null
			: row.canUpdate
				? {
						label: translate("Update"),
						off: busy,
						act: () =>
							void run(translate("Sending"), () =>
								services.source.updateTools(row.device, [row.target])
							),
					}
				: {
						// The page says why MaxHQ can't, with the command to run.
						label: translate("See how to update"),
						off: false,
						act: () => openSettings(services, { kind: "clis", device: row.device }),
					},
	};
};

const Line = ({ running = false, children }: { running?: boolean; children: ReactNode }) => (
	<span className="flex min-w-0 flex-1 items-center gap-1.5 text-[11.5px] leading-[1.4] text-muted-foreground">
		{running ? <Spinner size={10} /> : null}
		<span>{children}</span>
	</span>
);

/** The line under a form's model picker, for the account it picks from. */
export const NewerCliLine = ({
	account,
	workspace,
}: {
	account: Account;
	workspace: string | null;
}) => {
	useI18n();
	const newer = newerCli(
		useView((s) => s.view),
		account,
		workspace
	);
	return newer ? <NewerLine newer={newer} /> : null;
};

const NewerLine = ({ newer }: { newer: NewerCli }) => {
	const { note, text, running, button } = useNewerCli(newer);
	return (
		<p className="flex items-center gap-2">
			<Line running={running}>{text}</Line>
			<StatusNote note={note} />
			{button ? (
				<button
					type="button"
					disabled={button.off}
					onClick={button.act}
					className="shrink-0 rounded-[4px] text-[11.5px] text-primary hover:underline disabled:opacity-50"
				>
					{button.label}
				</button>
			) : null}
		</p>
	);
};

/** A line of an agent's model menu, readable while its action, under it, is off. */
const MenuLine = ({
	text,
	running = false,
	action,
	off,
	stays = true,
	onClick,
}: {
	text: string;
	running?: boolean;
	/** What you can do about it, or null while it's being done. */
	action: string | null;
	off: boolean;
	/** Whether the menu stays open, to show how it goes. */
	stays?: boolean;
	onClick?: () => void;
}) => (
	<>
		<p className="flex px-2 pt-1 pb-0.5">
			<Line running={running}>{text}</Line>
		</p>
		{action === null ? null : (
			<Menu.Item
				closeOnClick={!stays}
				disabled={off}
				onClick={onClick}
				className={cn(MENU_ITEM, "text-[12.5px] font-[550] text-primary")}
			>
				{action}
			</Menu.Item>
		)}
	</>
);

const NewerItem = ({ newer }: { newer: NewerCli }) => {
	const { note, text, running, button } = useNewerCli(newer);
	return (
		<MenuLine
			text={note?.error ? note.text : text}
			running={running}
			action={button?.label ?? null}
			off={button?.off ?? true}
			stays={newer.row.canUpdate}
			onClick={button?.act}
		/>
	);
};

const OldItem = ({ agent, old }: { agent: Agent; old: OldCliNote }) => {
	const { source } = useServices();
	const { busy, note, run } = useAction();
	const { label, off, ask } = old.restart;
	return (
		<MenuLine
			text={note?.error ? note.text : off ? `${old.text} ${off}` : old.text}
			action={label}
			off={busy || off !== null}
			onClick={() => void run(translate("Sending"), () => askRestart(source, agent.id, ask))}
		/>
	);
};

/** The end of an agent's model menu, which says nothing while its CLI is the newest. */
export const AgentCliItems = ({ agent }: { agent: Agent }) => {
	useI18n();
	const view = useView((s) => s.view);
	const account = agent.account ? view.tables.account.get(agent.account) : undefined;
	const newer = account ? newerCli(view, account, agent.workspace) : null;
	const old = oldCliNote(view, agent);
	if (!newer && !old) return null;
	return (
		<div className="mt-[5px] border-t border-track pt-[5px]">
			{newer ? <NewerItem newer={newer} /> : null}
			{old ? <OldItem agent={agent} old={old} /> : null}
		</div>
	);
};
