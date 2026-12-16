// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The list of agents a restart of a device cut off, which its one
// notification and its row in the bell open: those that wait for you
// first, then those that carry on by themselves. Each row opens its agent
// and closes the list. One lives with each window.

import { useI18n } from "@maxhq/shared/i18n";

import { Dialog } from "@base-ui/react/dialog";
import { ChevronRight } from "lucide-react";
import { useMemo } from "react";
import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";

import { openAgent } from "@/app/open-agent";
import { type Services, useServices, useView } from "@/app/services";
import { cn } from "@/lib/utils";
import { SECONDARY } from "@/settings/controls";
import { BACKDROP, POPUP } from "@/workspaces/new-workspace";
import { useNow } from "@maxhq/shared/lib/clock";
import { formatAgo } from "@maxhq/shared/status/format";
import {
	RESTART_WORDS,
	type RestartRow,
	type RestartShown,
	restartList,
	restartText,
	restartTitle,
} from "@maxhq/shared/notices/restart";

type ShownState = { readonly shown: RestartShown | null };

const stores = new WeakMap<Services, StoreApi<ShownState>>();

const storeOf = (services: Services): StoreApi<ShownState> => {
	let store = stores.get(services);
	if (!store) {
		store = createStore<ShownState>(() => ({ shown: null }));
		stores.set(services, store);
	}
	return store;
};

/** Opens the list of the agents `shown` cut off, in place of any list open. */
export const showRestart = (services: Services, shown: RestartShown): void =>
	storeOf(services).setState({ shown });

/** The restart whose list is open, outside React, as for tests. */
export const restartShownNow = (services: Services): RestartShown | null =>
	storeOf(services).getState().shown;

const close = (services: Services) => storeOf(services).setState({ shown: null });

const Section = ({
	label,
	hint,
	rows,
	onOpen,
}: {
	label: string;
	hint: string;
	rows: readonly RestartRow[];
	onOpen: (row: RestartRow) => void;
}) =>
	rows.length === 0 ? null : (
		<section aria-label={label} className="flex flex-col gap-1">
			<h3 className="text-[11.5px] font-[650] text-muted-foreground uppercase">{label}</h3>
			<p className="text-[11.5px] text-subtle-foreground">{hint}</p>
			<ul className="mt-1 flex flex-col">
				{rows.map((row) => (
					<li key={row.agent}>
						<button
							type="button"
							disabled={row.gone}
							onClick={() => onOpen(row)}
							className={cn(
								"flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[12.5px] outline-none focus-visible:ring-2 focus-visible:ring-ring",
								row.gone
									? "cursor-default text-subtle-foreground"
									: "cursor-pointer text-foreground hover:bg-accent"
							)}
						>
							<span className="min-w-0 flex-1 truncate">{row.title}</span>
							{row.gone ? null : (
								<ChevronRight
									aria-hidden
									size={13}
									className="shrink-0 text-subtle-foreground"
								/>
							)}
						</button>
					</li>
				))}
			</ul>
		</section>
	);

const Body = ({ shown }: { shown: RestartShown }) => {
	const { t } = useI18n();
	const services = useServices();
	const view = useView((s) => s.view);
	const now = useNow(60_000);
	const title = restartTitle(view, shown.device);
	const list = useMemo(() => restartList(view, shown.restart), [view, shown.restart]);
	const { restart } = shown;
	const open = (row: RestartRow) => {
		close(services);
		openAgent(services, row.agent);
	};
	const empty = list.waiting.length === 0 && list.carrying.length === 0;
	return (
		<div className="flex flex-col gap-4">
			<div className="flex flex-col gap-1">
				<Dialog.Title className="text-[15px] font-[650] text-foreground-strong">
					{title}
				</Dialog.Title>
				<Dialog.Description className="text-[12.5px] text-muted-foreground">
					{`${restartText(restart.resumed.length, restart.stopped.length)} ${formatAgo(restart.at, now)}`}
				</Dialog.Description>
			</div>
			{empty ? (
				<p className="text-[12.5px] text-muted-foreground">{RESTART_WORDS.none}</p>
			) : (
				<div className="flex max-h-[50vh] flex-col gap-4 overflow-y-auto">
					<Section
						label={RESTART_WORDS.waiting}
						hint={RESTART_WORDS.waitingHint}
						rows={list.waiting}
						onOpen={open}
					/>
					<Section
						label={RESTART_WORDS.carrying}
						hint={RESTART_WORDS.carryingHint}
						rows={list.carrying}
						onOpen={open}
					/>
				</div>
			)}
			<div className="flex justify-end">
				<button type="button" className={SECONDARY} onClick={() => close(services)}>
					{t("Close")}
				</button>
			</div>
		</div>
	);
};

/** The list, shown while a restart's notification or bell row asked for it. */
export const RestartListHost = () => {
	useI18n();
	const services = useServices();
	const shown = useStore(storeOf(services), (s) => s.shown);
	return (
		<Dialog.Root
			open={shown !== null}
			onOpenChange={(open) => {
				if (!open) close(services);
			}}
		>
			<Dialog.Portal>
				<Dialog.Backdrop className={BACKDROP} />
				<Dialog.Popup className={POPUP}>
					{shown ? <Body shown={shown} /> : null}
				</Dialog.Popup>
			</Dialog.Portal>
		</Dialog.Root>
	);
};
