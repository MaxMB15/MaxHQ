// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What the viewer's tabs share: a tab's loading and empty lines, the page
// of the shown PR, and the button that puts something of it in an agent's
// message.

import { useI18n } from "@maxhq/shared/i18n";

import { Menu } from "@base-ui/react/menu";
import { ChevronDown } from "lucide-react";
import { type ReactNode, useMemo } from "react";

import { openAgent } from "@/app/open-agent";
import { useServices, useView } from "@/app/services";
import { MENU_ITEM, MENU_POPUP } from "@/composer";
import { cn } from "@/lib/utils";
import { SECONDARY } from "@/settings/controls";
import type { Agent } from "@maxhq/shared/bindings";
import { pullPage, type PullPage } from "@maxhq/shared/forge/forges";
import type { SnippetPill } from "@maxhq/shared/pills/draft";
import { quoteInbox } from "@maxhq/shared/pills/quote-inbox";
import { pullReaders } from "@maxhq/shared/pulls/to-agent";
import type { ShownPull } from "@maxhq/shared/ui/store";

import { usePull } from "./queries";

/** The size of a button in a tab. */
export const SMALL = "h-[22px] px-2 text-[11.5px]";

/**
 * The shown PR's page on its forge, or a part of it: the page maxd read
 * once the PR itself is read, else the one its key names.
 */
export const useShownPage = (shown: ShownPull, page?: PullPage): string => {
	const pr = usePull(shown.device, shown.key);
	return pullPage(shown.key, pr.data?.summary.pull, page);
};

/** A tab's loading line, or its failure in words. */
export const Status = ({ error, what }: { error: Error | null; what: string }) => {
	const { t } = useI18n();
	return error ? (
		<p role="alert" className="text-[12.5px] text-status-error-text">
			{t("Couldn't read the {{what}}. {{message}}", { what: what, message: error.message })}
		</p>
	) : (
		<p className="text-[12.5px] text-muted-foreground">
			{t("Reading the {{what}}", { what: what })}
		</p>
	);
};

/** A line that says there's nothing, or why. */
export const Quiet = ({ children }: { children: ReactNode }) => (
	<p className="text-[12.5px] text-muted-foreground">{children}</p>
);

/** The agents that can take something of the shown PR: the one it's open beside, else each linked one. */
export const useReaders = (shown: ShownPull): readonly Agent[] => {
	const { ui } = useServices();
	const view = useView((s) => s.view);
	return useMemo(() => {
		const { pullsOf, selectedAgent } = ui.getState();
		const readers = pullReaders(view, shown.key);
		const beside = pullsOf === null && readers.find((agent) => agent.id === selectedAgent);
		return beside ? [beside] : readers;
	}, [ui, view, shown.key]);
};

/**
 * Puts something of the PR in an agent's message, where you can add to it
 * before it goes. With several agents you pick one, and the PR opens beside
 * the agent it went to.
 */
export const AddToMessage = ({
	shown,
	readers,
	snippet,
	label,
}: {
	shown: ShownPull;
	readers: readonly Agent[];
	snippet: () => SnippetPill;
	/** What the button says, "Add to message" unless given. */
	label?: string;
}) => {
	const { t } = useI18n();
	const services = useServices();
	const words = label ?? t("Add to message");
	const add = (agent: Agent) => {
		quoteInbox.send(agent.id, snippet(), true);
		openAgent(services, agent.id);
		services.ui.getState().openPull(shown);
	};
	const [only] = readers;
	if (!only) return null;
	if (readers.length === 1)
		return (
			<button
				type="button"
				title={t("Goes in your message to {{agent}}", { agent: only.title })}
				className={cn(SECONDARY, SMALL)}
				onClick={() => add(only)}
			>
				{words}
			</button>
		);
	return (
		<Menu.Root>
			<Menu.Trigger className={cn(SECONDARY, SMALL)}>
				{words}
				<ChevronDown aria-hidden size={11} strokeWidth={2.4} />
			</Menu.Trigger>
			<Menu.Portal>
				<Menu.Positioner side="bottom" align="end" sideOffset={4} className="z-[130]">
					<Menu.Popup className={cn(MENU_POPUP, "w-[240px]")}>
						{readers.map((agent) => (
							<Menu.Item
								key={agent.id}
								className={MENU_ITEM}
								onClick={() => add(agent)}
							>
								<span className="min-w-0 truncate text-[12.5px] font-[550]">
									{agent.title}
								</span>
							</Menu.Item>
						))}
					</Menu.Popup>
				</Menu.Positioner>
			</Menu.Portal>
		</Menu.Root>
	);
};
