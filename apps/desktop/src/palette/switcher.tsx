// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Going round the agents you opened last, or in the editor the files: hold
// Control and press Tab, and let go on the one you want. Shift goes back and Esc stays where you are.
// A quick press goes straight to the agent you were on before, so the list
// shows only once you hold on. The focus stays where it was until then.
//
// A terminal hands Control and Tab on, as terminal apps do for their own
// tabs, but a card that holds your keys for a program keeps them.

import { type CSSProperties, type ReactNode, useEffect, useMemo } from "react";
import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";

import { focusActivePane } from "@/agent-view/pane-focus";
import { openAgent } from "@/app/open-agent";
import { type Services, useServices, useView } from "@/app/services";
import { ActivityDot } from "@/components/status/dots";
import { FileIcon } from "@/editor/file-icon";
import { inEditor } from "@/editor/keys";
import { showFile } from "@/editor/open";
import { recentFiles } from "@/layout/editor-tabs";
import { paneParams } from "@/layout/pane-id";
import { panesOf } from "@/layout/panes";
import { matches, SHORTCUTS } from "@/layout/shortcuts";
import { cn } from "@/lib/utils";
import { nameOf, parentOf } from "@maxhq/shared/folders/path";
import { useI18n } from "@maxhq/shared/i18n";
import { useNow } from "@maxhq/shared/lib/clock";
import { agentEntries, type Entry } from "@maxhq/shared/palette/entries";
import { startSwitch, stepSwitch, type Switch } from "@maxhq/shared/palette/switch";
import { agentLook, agentStatusText } from "@maxhq/shared/status/activity";

import { loadRecent } from "./recent";

/** How long the key is held before the list shows. */
const SHOW_AFTER_MS = 150;

type State = {
	readonly on: Switch | null;
	/** What it goes round: agents, or the panes files are open in, by their IDs. */
	readonly what: "agents" | "files";
	readonly shown: boolean;
};

const IDLE: State = { on: null, what: "agents", shown: false };

const stores = new WeakMap<Services, StoreApi<State>>();

const storeOf = (services: Services): StoreApi<State> => {
	let store = stores.get(services);
	if (!store) {
		store = createStore<State>(() => IDLE);
		stores.set(services, store);
	}
	return store;
};

// The key without Shift, which goes back.
const stepOf = (e: KeyboardEvent): 1 | -1 | null => {
	const { recent } = SHORTCUTS;
	if (matches(e, recent)) return 1;
	if (!e.shiftKey) return null;
	const { key, code, ctrlKey, metaKey, altKey } = e;
	return matches({ key, code, ctrlKey, metaKey, altKey, shiftKey: false }, recent) ? -1 : null;
};

const inDialog = (at: EventTarget | null): boolean =>
	at instanceof Element && at.closest('[role="dialog"], [role="alertdialog"]') !== null;

/** Listens for the key across the window. Returns a call that stops. */
export const watchSwitcher = (services: Services): (() => void) => {
	const store = storeOf(services);
	let timer: ReturnType<typeof setTimeout> | undefined;
	const end = () => {
		clearTimeout(timer);
		store.setState(IDLE);
	};
	const begin = (on: Switch, what: State["what"]) => {
		store.setState({ on, what, shown: false });
		timer = setTimeout(() => store.setState({ shown: true }), SHOW_AFTER_MS);
	};
	const step = (by: 1 | -1) => {
		const { on } = store.getState();
		if (on) return store.setState({ on: stepSwitch(on, by), shown: true });
		const api = panesOf(services).api();
		if (api && inEditor(document.activeElement)) {
			const files = startSwitch(recentFiles(api), api.activePanel?.id ?? null, by);
			if (files) begin(files, "files");
			return;
		}
		const { agent } = services.view.getState().view.tables;
		const { selectedAgent, mode } = services.ui.getState();
		const here = mode === "projects" ? selectedAgent : null;
		const lead = (here && agent.get(here)?.parent) ?? here;
		const started = startSwitch(
			loadRecent().filter((id) => agent.has(id)),
			lead,
			by
		);
		if (started) begin(started, "agents");
	};
	const onDown = (e: KeyboardEvent) => {
		const { on } = store.getState();
		const by = stepOf(e);
		if (by !== null) {
			if (e.defaultPrevented || inDialog(e.target)) return;
			e.preventDefault();
			return step(by);
		}
		if (!on || e.key !== "Escape") return;
		e.preventDefault();
		e.stopPropagation();
		end();
	};
	const onUp = (e: KeyboardEvent) => {
		const { on, what } = store.getState();
		if (!on || e.ctrlKey || e.metaKey || e.altKey) return;
		const picked = on.agents[on.at];
		end();
		if (picked === undefined) return;
		if (what === "files") return showFile(services, picked);
		openAgent(services, picked);
		focusActivePane(services);
	};
	window.addEventListener("keydown", onDown);
	window.addEventListener("keyup", onUp, true);
	// Another app came up with the key still down, so its end is never heard.
	window.addEventListener("blur", end);
	return () => {
		end();
		window.removeEventListener("keydown", onDown);
		window.removeEventListener("keyup", onUp, true);
		window.removeEventListener("blur", end);
	};
};

const ROW = "flex h-8 items-center gap-2.5 rounded-[7px] px-2.5 text-[13px]";
const PICKED = "bg-selected shadow-[inset_0_0_0_1px_var(--selected-ring)]";

const Row = ({ entry, picked }: { entry: Entry; picked: boolean }) => {
	const now = useNow(30_000);
	const target = entry.target;
	const agent = useView((s) =>
		target.kind === "agent" ? s.view.tables.agent.get(target.agent) : undefined
	);
	return (
		<li role="option" aria-selected={picked} className={cn(ROW, picked && PICKED)}>
			<span className="grid size-4 shrink-0 place-items-center">
				{agent ? (
					<ActivityDot look={agentLook(agent, now)} label={agentStatusText(agent, now)} />
				) : null}
			</span>
			<span
				className={cn(
					"min-w-0 shrink truncate",
					picked ? "text-foreground-strong" : "text-foreground"
				)}
			>
				{entry.title}
			</span>
			<span className="min-w-12 flex-1 shrink-[2] truncate text-[12px] text-muted-foreground">
				{entry.detail}
			</span>
			{entry.hint ? (
				<span className="shrink-0 text-[11px] text-muted-foreground">{entry.hint}</span>
			) : null}
		</li>
	);
};

const AgentList = ({ on }: { on: Switch }) => {
	const view = useView((s) => s.view);
	const now = useNow(30_000);
	const entries = useMemo(() => {
		const byAgent = new Map(
			agentEntries(view, now).map((entry) => [
				entry.target.kind === "agent" ? entry.target.agent : "",
				entry,
			])
		);
		return on.agents.map((id) => byAgent.get(id));
	}, [view, now, on.agents]);
	return (
		<List said={entries[on.at]?.title}>
			{entries.map((entry, at) =>
				entry ? <Row key={entry.key} entry={entry} picked={at === on.at} /> : null
			)}
		</List>
	);
};

const FileList = ({ on }: { on: Switch }) => {
	const paths = on.agents.map((id) => {
		const params = paneParams(id);
		return params.kind === "editor" ? params.path : "";
	});
	return (
		<List said={paths[on.at]}>
			{paths.map((path, at) => (
				<li
					key={on.agents[at]}
					role="option"
					aria-selected={at === on.at}
					className={cn(ROW, at === on.at && PICKED)}
				>
					<FileIcon path={path} size={15} />
					<span className="min-w-0 shrink truncate text-foreground">{nameOf(path)}</span>
					<span className="min-w-12 flex-1 shrink-[2] truncate text-[12px] text-muted-foreground">
						{parentOf(path)}
					</span>
				</li>
			))}
		</List>
	);
};

const List = ({ said, children }: { said: string | undefined; children: ReactNode }) => {
	const { t } = useI18n();
	return (
		<div
			className="pointer-events-none fixed inset-0 z-[140] grid place-items-start justify-center pt-[14vh]"
			style={{ "--dot-surface": "var(--card)" } as CSSProperties}
		>
			<div className="flex max-h-[60vh] w-[min(520px,calc(100vw-32px))] flex-col overflow-hidden rounded-xl border border-input bg-card p-1.5 shadow-large">
				<p className="px-2.5 pt-1.5 pb-1 text-[11px] font-[650] tracking-[0.04em] text-muted-foreground uppercase">
					{t("Opened last")}
				</p>
				<ul role="listbox" aria-label={t("Opened last")} className="flex flex-col">
					{children}
				</ul>
			</div>
			<p role="status" className="sr-only">
				{said}
			</p>
		</div>
	);
};

/** Listens for the key, and shows the list while it's held. */
export const SwitcherHost = () => {
	const services = useServices();
	const { on, what, shown } = useStore(storeOf(services));
	useEffect(() => watchSwitcher(services), [services]);
	if (!on || !shown) return null;
	return what === "files" ? <FileList on={on} /> : <AgentList on={on} />;
};
