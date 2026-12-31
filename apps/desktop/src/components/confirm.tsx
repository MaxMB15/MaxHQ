// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The window's confirmation, as asked before deleting an agent: a
// question, what it means, Cancel and the button that does it. A menu asks
// through `requestConfirm` and waits for the answer. A question with two
// answers, such as Use Auto or Ask first instead, shows the other in
// Cancel's place and asks through `requestAnswer`. A question with
// another way to do it, such as Stop now, shows that beside Cancel. One
// that opens an address shows it in full, and one about a repository's own
// git settings lists them. One that can take something along has a box to
// tick, and asks through `requestTicked`. A question asked while one is open
// waits its turn, and comes a moment after it as a new dialog. One lives with
// each window.

import { useI18n } from "@maxhq/shared/i18n";

import { useEffect } from "react";
import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";

import { type Services, useServices } from "@/app/services";
import { LineList } from "@/components/line-list";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogBody,
	DialogClose,
	DialogFooter,
	DialogHeader,
} from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { lately, SETTLE_MS } from "@/lib/meant-keys";

/** What a confirmation asks. */
export type Question = {
	/** The question, such as `Delete agent "Release checklist"?`. */
	readonly title: string;
	/** What saying yes means. */
	readonly detail: string;
	/** The button that does it, such as "Delete". */
	readonly action: string;
	/** Whether the button that does it throws nothing away, such as "Save". */
	readonly safe?: boolean;
	/** A second answer in Cancel's place, such as "Ask first instead". */
	readonly other?: string;
	/** Another button that does it differently, beside Cancel, such as "Stop now". */
	readonly alternative?: string;
	/** An address it opens, shown in full under what it means. */
	readonly link?: string;
	/** Lines it's about, each shown in full, with a line under them. */
	readonly lines?: {
		readonly label: string;
		readonly items: readonly string[];
		readonly note?: string;
	};
	/** A box to tick, off until you do, and what ticking it means. */
	readonly box?: { readonly label: string; readonly detail: string };
};

/** Which button you pressed, or null when you closed the question. */
export type Answer = "action" | "other" | "alternative" | null;

type Request = Question & { readonly resolve: (answer: Answer) => void };
type RequestState = {
	readonly request: Request | null;
	/** The questions that wait for it, in turn. */
	readonly next: readonly Request[];
	/** When the last one closed. */
	readonly closedAt: number;
	/** Whether the question's box is ticked. */
	readonly ticked: boolean;
};

const stores = new WeakMap<Services, StoreApi<RequestState>>();

const requestsOf = (services: Services): StoreApi<RequestState> => {
	let store = stores.get(services);
	if (!store) {
		store = createStore<RequestState>(() => ({
			request: null,
			next: [],
			closedAt: -Infinity,
			ticked: false,
		}));
		stores.set(services, store);
	}
	return store;
};

// Shows the next question once none is open. Its buttons sit where the last
// one's did, so it comes a moment later, out of reach of a second click.
const showNext = (store: StoreApi<RequestState>): void => {
	const { request, next, closedAt } = store.getState();
	const [first, ...rest] = next;
	if (request !== null || !first) return;
	if (lately(closedAt)) return void setTimeout(showNext, SETTLE_MS, store);
	store.setState({ request: first, next: rest, ticked: false });
};

/**
 * Asks the question in the window's confirmation, once the ones before it are
 * answered. Resolves with the button you pressed.
 */
export const requestAnswer = (services: Services, question: Question): Promise<Answer> => {
	const store = requestsOf(services);
	return new Promise((resolve) => {
		store.setState(({ next }) => ({ next: [...next, { ...question, resolve }] }));
		showNext(store);
	});
};

/** Asks the question, and resolves with whether you said yes. */
export const requestConfirm = async (services: Services, question: Question): Promise<boolean> =>
	(await requestAnswer(services, question)) === "action";

/** Asks a question with a box. Resolves with whether you ticked it, or null when you said no. */
export const requestTicked = async (
	services: Services,
	question: Question
): Promise<{ readonly ticked: boolean } | null> => {
	const yes = await requestConfirm(services, question);
	// What you ticked stays until the next question.
	return yes ? { ticked: requestsOf(services).getState().ticked } : null;
};

/** Whether a question waits for an answer now. */
export const asking = (services: Services): boolean => {
	const { request, next } = requestsOf(services).getState();
	return request !== null || next.length > 0;
};

const answer = (services: Services, pressed: Answer) => {
	const store = requestsOf(services);
	const { request } = store.getState();
	if (!request) return;
	store.setState({ request: null, closedAt: Date.now() });
	request.resolve(pressed);
	showNext(store);
};

// Answers no to every question, the ones that wait their turn too.
const answerNone = (services: Services) => {
	const store = requestsOf(services);
	const { request, next } = store.getState();
	store.setState({ request: null, next: [] });
	for (const { resolve } of request ? [request, ...next] : next) resolve(null);
};

/** The confirmation, shown while a question waits for an answer. */
export const ConfirmHost = () => {
	const { t } = useI18n();

	const services = useServices();
	const store = requestsOf(services);
	const request = useStore(store, (s) => s.request);
	const ticked = useStore(store, (s) => s.ticked);
	// What's left to ask when the host goes away gets a no.
	useEffect(() => () => answerNone(services), [services]);
	return (
		<Dialog
			alert
			size="sm"
			open={request !== null}
			onOpenChange={(open) => {
				if (!open) answer(services, null);
			}}
		>
			{request ? (
				<DialogBody>
					<DialogHeader title={request.title} description={request.detail} />
					{request.link === undefined ? null : (
						<p className="max-h-[120px] overflow-y-auto rounded-[6px] border border-border bg-subpanel px-2 py-1.5 font-mono text-[11.5px] break-all text-foreground select-text">
							{request.link}
						</p>
					)}
					{request.lines === undefined ? null : (
						<div className="flex flex-col gap-1.5">
							<LineList
								label={request.lines.label}
								items={request.lines.items}
								className="max-h-[30vh] overflow-y-auto"
							/>
							{request.lines.note === undefined ? null : (
								<p className="text-[11.5px] wrap-anywhere text-muted-foreground">
									{request.lines.note}
								</p>
							)}
						</div>
					)}
					{request.box === undefined ? null : (
						<label className="flex items-start gap-2.5">
							<Checkbox
								aria-label={request.box.label}
								checked={ticked}
								onCheckedChange={(on) => store.setState({ ticked: on })}
								className="mt-px"
							/>
							<span className="flex min-w-0 flex-col gap-0.5">
								<span className="text-[12.5px] text-foreground">
									{request.box.label}
								</span>
								<span className="text-[11.5px] text-muted-foreground">
									{request.box.detail}
								</span>
							</span>
						</label>
					)}
					<DialogFooter>
						{request.other === undefined ? (
							<DialogClose>{t("Cancel")}</DialogClose>
						) : (
							<Button onClick={() => answer(services, "other")}>
								{request.other}
							</Button>
						)}
						{request.alternative === undefined ? null : (
							<Button tone="danger" onClick={() => answer(services, "alternative")}>
								{request.alternative}
							</Button>
						)}
						<Button
							tone={request.safe ? "primary" : "danger"}
							onClick={() => answer(services, "action")}
						>
							{request.action}
						</Button>
					</DialogFooter>
				</DialogBody>
			) : null}
		</Dialog>
	);
};
