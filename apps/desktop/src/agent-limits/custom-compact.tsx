// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Custom… under Compact at: a field for a point of your own, in thousands
// of tokens, for an agent from its menus or for a device's agents from
// Settings. A menu asks through `requestCompactAt` and waits for the
// point. One lives with each window.

import { useI18n } from "@maxhq/shared/i18n";
import { compactAtField, compactAtHint, compactAtTyped } from "@maxhq/shared/settings/compact-at";

import { Dialog } from "@base-ui/react/dialog";
import { useEffect, useId, useState } from "react";
import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";

import { type Services, useServices } from "@/app/services";
import { cn } from "@/lib/utils";
import { FIELD, Label, PRIMARY, SECONDARY } from "@/settings/controls";
import { BACKDROP, POPUP } from "@/workspaces/new-workspace";

/** What Custom… asks about. */
export type CompactAtQuestion = {
	/** The row it came from, such as "Compact at" or "Claude Code compacts at". */
	readonly title: string;
	/** What the point does, under the title. */
	readonly detail: string;
	/** Where it compacts now, in tokens, to start the field at, or null for none. */
	readonly tokens: number | null;
};

type Request = CompactAtQuestion & { readonly resolve: (tokens: number | null) => void };
type RequestState = { readonly request: Request | null };

const stores = new WeakMap<Services, StoreApi<RequestState>>();

const requestsOf = (services: Services): StoreApi<RequestState> => {
	let store = stores.get(services);
	if (!store) {
		store = createStore<RequestState>(() => ({ request: null }));
		stores.set(services, store);
	}
	return store;
};

/**
 * Asks for a point in the Custom… dialog. Resolves with it in tokens, or
 * null when you cancel. A new request cancels the one before.
 */
export const requestCompactAt = (
	services: Services,
	question: CompactAtQuestion
): Promise<number | null> => {
	const store = requestsOf(services);
	store.getState().request?.resolve(null);
	return new Promise((resolve) => store.setState({ request: { ...question, resolve } }));
};

const finish = (services: Services, tokens: number | null) => {
	const store = requestsOf(services);
	const request = store.getState().request;
	store.setState({ request: null });
	request?.resolve(tokens);
};

const Form = ({ request }: { request: Request }) => {
	const { t } = useI18n();
	const services = useServices();
	const id = useId();
	const [text, setText] = useState(() => compactAtField(request.tokens));
	const [wrong, setWrong] = useState(false);
	return (
		<form
			className="flex flex-col gap-4"
			onSubmit={(e) => {
				e.preventDefault();
				const tokens = compactAtTyped(text);
				if (tokens === null) setWrong(true);
				else finish(services, tokens);
			}}
		>
			<div className="flex flex-col gap-1">
				<Dialog.Title className="text-[15px] font-[650] text-foreground-strong">
					{request.title}
				</Dialog.Title>
				<Dialog.Description className="text-[12.5px] text-muted-foreground">
					{request.detail}
				</Dialog.Description>
			</div>
			<div className="flex flex-col gap-1.5">
				<label htmlFor={`${id}-point`}>
					<Label>{t("Tokens")}</Label>
				</label>
				<span className="flex items-center gap-2">
					<input
						id={`${id}-point`}
						autoFocus
						inputMode="numeric"
						autoComplete="off"
						spellCheck={false}
						placeholder="250"
						aria-invalid={wrong}
						aria-describedby={`${id}-hint`}
						value={text}
						onChange={(e) => {
							setText(e.target.value);
							setWrong(false);
						}}
						className={cn(FIELD, "w-[120px] tabular-nums")}
					/>
					<span aria-hidden className="text-[12.5px] text-muted-foreground">
						k
					</span>
				</span>
				<span
					id={`${id}-hint`}
					role={wrong ? "alert" : undefined}
					className={cn(
						"text-[11.5px]",
						wrong ? "text-status-error-text" : "text-muted-foreground"
					)}
				>
					{compactAtHint(wrong)}
				</span>
			</div>
			<div className="flex items-center justify-end gap-2">
				<button type="button" onClick={() => finish(services, null)} className={SECONDARY}>
					{t("Cancel")}
				</button>
				<button type="submit" className={PRIMARY}>
					{t("Save")}
				</button>
			</div>
		</form>
	);
};

/** The Custom… dialog, shown while a request waits for a point. */
export const CompactAtHost = () => {
	useI18n();
	const services = useServices();
	const request = useStore(requestsOf(services), (s) => s.request);
	// A request left open when the host goes away answers as canceled.
	useEffect(() => () => finish(services, null), [services]);
	return (
		<Dialog.Root
			open={request !== null}
			onOpenChange={(open) => {
				if (!open) finish(services, null);
			}}
		>
			<Dialog.Portal>
				<Dialog.Backdrop className={BACKDROP} />
				<Dialog.Popup className={cn(POPUP, "w-[min(380px,calc(100vw-32px))]")}>
					{/* A fresh form each time, so it starts at the point it has now. */}
					{request ? <Form request={request} /> : null}
				</Dialog.Popup>
			</Dialog.Portal>
		</Dialog.Root>
	);
};
