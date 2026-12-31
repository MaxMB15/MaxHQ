// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// An agent's own priority list, in a dialog the model picker opens: its
// project's or device's list, one of its own, or none. One dialog lives
// with each window.

import { useState } from "react";
import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";

import { type Services, useServices, useSteadyView } from "@/app/services";
import { Dialog, DialogClose, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import type { Agent, AgentId, RouteStep } from "@maxhq/shared/bindings";
import { failureFrom, type Note } from "@maxhq/shared/data/failure";
import { useI18n } from "@maxhq/shared/i18n";
import { useNow } from "@maxhq/shared/lib/clock";
import {
	agentList,
	listKind,
	pickedSteps,
	PRIORITY_WORDS,
} from "@maxhq/shared/settings/priority-list";
import type { ViewState } from "@maxhq/shared/view/replica";

import { Row } from "./controls";
import { PrioritySteps } from "./priority-steps";
import { SettingPicker } from "./setting-picker";

const stores = new WeakMap<Services, StoreApi<{ readonly agent: AgentId | null }>>();

const openOf = (services: Services) => {
	let store = stores.get(services);
	if (!store) {
		store = createStore<{ readonly agent: AgentId | null }>(() => ({ agent: null }));
		stores.set(services, store);
	}
	return store;
};

/** Opens the agent's list, or undefined for an agent that can't have one. */
export const editsList = (
	services: Services,
	view: ViewState,
	agent: Agent
): (() => void) | undefined =>
	agentList(view, agent) === null
		? undefined
		: () => openOf(services).setState({ agent: agent.id });

const Body = ({ agent }: { agent: Agent }) => {
	const { t } = useI18n();
	const { source } = useServices();
	const view = useSteadyView();
	const now = useNow(30_000);
	const [note, setNote] = useState<Note | null>(null);
	const list = agentList(view, agent);
	const device = view.tables.workspace.get(agent.workspace)?.device;
	if (!list || device === undefined) return null;
	const save = async (steps: RouteStep[] | null) => {
		setNote({ text: t("Saving"), error: false });
		const failure = await failureFrom(async () => {
			const [result] = await source.setInbox([agent.id], { change: "routing", steps });
			if (!result) throw new Error("It didn't go through.");
			return result;
		});
		setNote(
			failure === null
				? { text: t("Saved"), error: false, passing: true }
				: { text: failure, error: true }
		);
	};
	return (
		<>
			<DialogHeader
				title={t("Priority list of {{title}}", { title: agent.title })}
				description={PRIORITY_WORDS.intro}
			/>
			<div className="-mx-4 flex flex-col">
				<Row title={PRIORITY_WORDS.title} note={note}>
					<SettingPicker
						label={PRIORITY_WORDS.title}
						value={listKind(list.steps)}
						options={list.kinds}
						onChange={(kind) => void save(pickedSteps(view, device, kind, list.from))}
					/>
				</Row>
				{list.steps !== null && list.steps.length > 0 ? (
					<PrioritySteps
						view={view}
						device={device}
						steps={list.steps}
						now={now}
						off={false}
						onSave={(steps) => void save(steps)}
					/>
				) : null}
			</div>
			<DialogFooter>
				<DialogClose>{t("Done")}</DialogClose>
			</DialogFooter>
		</>
	);
};

/** The dialog, shown while an agent's list is open. */
export const AgentListHost = () => {
	const services = useServices();
	const view = useSteadyView();
	const id = useStore(openOf(services), (s) => s.agent);
	const agent = id === null ? undefined : view.tables.agent.get(id);
	return (
		<Dialog
			size="lg"
			open={agent !== undefined}
			onOpenChange={(open) => {
				if (!open) openOf(services).setState({ agent: null });
			}}
		>
			{agent ? <Body key={agent.id} agent={agent} /> : null}
		</Dialog>
	);
};
