// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What the viewer's tabs share: a tab's loading and empty lines, the page
// of the shown PR, and the button that puts something of it in an agent's
// message.

import { useI18n } from "@maxhq/shared/i18n";

import { ChevronDown } from "lucide-react";
import { type ReactNode, useMemo } from "react";

import { Button } from "@/components/ui/button";
import { openAgent } from "@/app/open-agent";
import { useServices, useView } from "@/app/services";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "@/components/ui/menu";
import type { Agent } from "@maxhq/shared/bindings";
import { pullPage } from "@maxhq/shared/forge/forges";
import type { SnippetPill } from "@maxhq/shared/pills/draft";
import { quoteInbox } from "@maxhq/shared/pills/quote-inbox";
import { pullReaders } from "@maxhq/shared/pulls/to-agent";
import type { ShownPull } from "@maxhq/shared/ui/store";

import { usePull } from "./queries";

/**
 * The shown PR's page on its forge: the page maxd read once the PR itself
 * is read, else the one its key names.
 */
export const useShownPage = (shown: ShownPull): string => {
	const pr = usePull(shown.device, shown.key);
	return pullPage(shown.key, pr.data?.summary.pull);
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
			<Button
				size="sm"
				title={t("Goes in your message to {{agent}}", { agent: only.title })}
				onClick={() => add(only)}
			>
				{words}
			</Button>
		);
	return (
		<Menu>
			<MenuTrigger
				render={
					<Button size="sm">
						{words}
						<ChevronDown aria-hidden size={11} strokeWidth={2.4} />
					</Button>
				}
			/>
			<MenuPopup align="end">
				{readers.map((agent) => (
					<MenuItem key={agent.id} label={agent.title} onClick={() => add(agent)} />
				))}
			</MenuPopup>
		</Menu>
	);
};
