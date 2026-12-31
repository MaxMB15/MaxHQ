// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The checkouts this window's editor has open: one session each, held by
// every tab and column that shows it and stopped with the last of them, so a
// closed editor asks nothing of a device. An agent and its sub-agents, and
// two agents in one folder, share a session, and so share a file's text.

import { useEffect, useState } from "react";
import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";

import { type Services, useServices } from "@/app/services";
import { TRUST_KEY, trustOf } from "@/changes/state";
import { editorParams, editorPanes } from "@/layout/editor-tabs";
import { panesOf } from "@/layout/panes";
import { storageAt } from "@/lib/window-storage";
import type { AgentId, DeviceId, FilesAt, FilesRoot, WorkspaceId } from "@maxhq/shared/bindings";
import { trustIn } from "@maxhq/shared/changes/trust";
import type { OpenDocument } from "@maxhq/shared/editor/documents";
import { createEditorSession, type EditorSession } from "@maxhq/shared/editor/session";
import { perSource } from "@maxhq/shared/lib/per-source";
import type { ViewState } from "@maxhq/shared/view/replica";
import { linkForDevice } from "@maxhq/shared/view/select";

import { makeBuffer } from "./buffer";
import { loadMonaco, type ModelPlace } from "./monaco";

/** A checkout's name in this window. */
export const keyOf = (at: FilesAt): string =>
	at.kind === "agent" ? `agent:${at.agent}` : `workspace:${at.workspace}`;

const sameAt = (a: FilesAt, b: FilesAt) => keyOf(a) === keyOf(b);

/** The workspace a checkout is in. */
export const workspaceAt = (view: ViewState, at: FilesAt): WorkspaceId | undefined =>
	at.kind === "workspace" ? at.workspace : view.tables.agent.get(at.agent)?.workspace;

/** The device a checkout is on. */
export const deviceAt = (view: ViewState, at: FilesAt): DeviceId | undefined => {
	const workspace = workspaceAt(view, at);
	return workspace && view.tables.workspace.get(workspace)?.device;
};

/** Whether a checkout is a folder on this computer, which its own file manager shows. */
export const onThisComputer = (view: ViewState, at: FilesAt): boolean => {
	const id = workspaceAt(view, at);
	const workspace = id && view.tables.workspace.get(id);
	return (
		!!workspace &&
		workspace.location.type === "folder" &&
		linkForDevice(view, workspace.device)?.route.type === "local"
	);
};

/** What names a file's text in Monaco. */
export const placeAt = (services: Services, at: FilesAt, path: string): ModelPlace => ({
	device: deviceAt(services.view.getState().view, at) ?? "",
	checkout: keyOf(at),
	path,
});

// The folder an agent works in, as far as the view tells. A sub-agent has its
// lead's, and each agent in a container one of its own.
const folderOf = (view: ViewState, id: AgentId): string => {
	const agent = view.tables.agent.get(id);
	if (!agent) return id;
	if (agent.parent && view.tables.agent.has(agent.parent)) return folderOf(view, agent.parent);
	const inside = view.tables.workspace.get(agent.workspace)?.location.type === "container";
	return inside ? id : `${agent.workspace}\n${agent.worktree?.path ?? ""}`;
};

/**
 * The agent to ask about a checkout's files: the one you're with when it
 * works there, or else the one whose files they are. Null when it takes no
 * messages here.
 */
export const agentOf = (services: Services, at: FilesAt): AgentId | null => {
	const { view } = services.view.getState();
	const { selectedAgent } = services.ui.getState();
	const takes = (id: AgentId) => {
		const control = view.tables.agent.get(id)?.control;
		return control !== undefined && control !== "observed";
	};
	const own = at.kind === "agent" ? at.agent : null;
	const near =
		selectedAgent !== null &&
		view.tables.agent.has(selectedAgent) &&
		(own !== null
			? folderOf(view, own) === folderOf(view, selectedAgent)
			: workspaceAt(view, at) === view.tables.agent.get(selectedAgent)?.workspace);
	if (near && takes(selectedAgent)) return selectedAgent;
	return own !== null && takes(own) ? own : null;
};

type Held = {
	readonly at: FilesAt;
	readonly session: EditorSession;
	/** Where its files are, once the device says. */
	readonly root: Promise<FilesRoot>;
	holds: number;
	/** How many panes show each open file. */
	readonly shown: Map<string, number>;
	drop: ReturnType<typeof setTimeout> | null;
};

type Kept = { readonly open: ReadonlyMap<string, Held> };

const storeOf = perSource<Services, StoreApi<Kept>>(() =>
	createStore<Kept>(() => ({ open: new Map() }))
);

/**
 * Whose files an agent's paths open in: the checkout already open here when
 * it's the same folder, or else the agent's own.
 */
export const checkoutOf = (services: Services, agent: AgentId): FilesAt => {
	const { view } = services.view.getState();
	const folder = folderOf(view, agent);
	const api = panesOf(services).api();
	const places = [
		...[...storeOf(services).getState().open.values()].map((held) => held.at),
		...(api ? editorPanes(api).map((pane) => editorParams(pane)!.at) : []),
	];
	const open = places.find(
		(at) =>
			at.kind === "agent" &&
			view.tables.agent.has(at.agent) &&
			folderOf(view, at.agent) === folder
	);
	return open ?? { kind: "agent", agent };
};

const trustAt = (services: Services, at: FilesAt) =>
	at.kind === "agent"
		? trustOf(services, at.agent)
		: trustIn(storageAt(TRUST_KEY), () => at.workspace);

const start = (services: Services, at: FilesAt): Held => {
	const session = createEditorSession(services.source, at, (path, text) =>
		makeBuffer(placeAt(services, at, path), text)
	);
	const trust = trustAt(services, at);
	// The settings you agreed to in the Changes pane count here too.
	session.explorer.store.subscribe(({ trust: asked }, before) => {
		if (asked && asked !== before.trust && asked.token === trust.read())
			void session.explorer.readMarks(asked.token).catch(() => {});
	});
	void session.start();
	const root = new Promise<FilesRoot>((resolve, reject) => {
		const look = () => {
			const state = session.explorer.store.getState();
			if (!state.root && state.failure === null) return;
			stop();
			if (state.root) resolve(state.root);
			else reject(new Error(state.failure!));
		};
		const stop = session.explorer.store.subscribe(look);
		look();
	});
	root.catch(() => {});
	return { at, session, root, holds: 0, shown: new Map(), drop: null };
};

/** Holds a checkout's session. Returns it with the call that lets it go. */
export const holdSession = (
	services: Services,
	at: FilesAt
): { readonly held: Held; readonly release: () => void } => {
	const store = storeOf(services);
	const key = keyOf(at);
	let held = store.getState().open.get(key);
	if (!held) {
		held = start(services, at);
		store.setState(({ open }) => ({ open: new Map(open).set(key, held!) }));
	}
	const one = held;
	one.holds += 1;
	if (one.drop) clearTimeout(one.drop);
	one.drop = null;
	let on = true;
	return {
		held: one,
		release: () => {
			if (!on) return;
			on = false;
			one.holds -= 1;
			if (one.holds > 0) return;
			// The next tab may be a moment away, as when one takes another's place.
			one.drop = setTimeout(() => {
				if (one.holds > 0) return;
				one.session.stop();
				store.setState(({ open }) => {
					const next = new Map(open);
					next.delete(key);
					return { open: next };
				});
			}, 0);
		},
	};
};

/** The checkout's session, while something in this window holds it. */
export const sessionAt = (services: Services, at: FilesAt): EditorSession | null =>
	storeOf(services).getState().open.get(keyOf(at))?.session ?? null;

/** Holds a checkout's session while mounted. Null on the first draw. */
export const useSession = (at: FilesAt | null): EditorSession | null => {
	const services = useServices();
	const key = at && keyOf(at);
	const store = storeOf(services);
	useEffect(() => {
		if (!key) return;
		const [kind, id] = [key.slice(0, key.indexOf(":")), key.slice(key.indexOf(":") + 1)];
		const { release } = holdSession(
			services,
			kind === "agent" ? { kind, agent: id } : { kind: "workspace", workspace: id }
		);
		return release;
	}, [services, key]);
	return useStore(store, (state) => (key ? (state.open.get(key)?.session ?? null) : null));
};

/** Agrees to a repository's git settings, here and in the Changes pane. */
export const agree = (services: Services, at: FilesAt, token: string): void => {
	trustAt(services, at).write(token);
	void sessionAt(services, at)
		?.explorer.readMarks(token)
		.catch(() => {});
};

/**
 * Holds the file at `path` open while mounted, with the text every pane of
 * it shares. The last pane that lets go forgets it.
 */
export const useDocument = (
	at: FilesAt,
	session: EditorSession | null,
	path: string
): OpenDocument | null => {
	const services = useServices();
	const key = keyOf(at);
	useEffect(() => {
		const held = storeOf(services).getState().open.get(key);
		if (!session || held?.session !== session) return;
		const { shown } = held;
		shown.set(path, (shown.get(path) ?? 0) + 1);
		let on = true;
		loadMonaco().then(
			() => on && void session.documents.open(path),
			(error: unknown) => console.error("Couldn't load the editor", error)
		);
		return () => {
			on = false;
			// Another pane of it may be a moment away, as after a move.
			setTimeout(() => {
				const left = (shown.get(path) ?? 1) - 1;
				if (left > 0) return void shown.set(path, left);
				shown.delete(path);
				session.documents.close(path);
			}, 0);
		};
	}, [services, key, session, path]);
	const [none] = useState(() => createStore(() => ({ open: new Map<string, OpenDocument>() })));
	return useStore(session?.documents.store ?? none, (state) => state.open.get(path) ?? null);
};

/** How many panes in this window show a file. */
export const panesShowing = (services: Services, at: FilesAt, path: string): number => {
	const api = panesOf(services).api();
	if (!api) return 0;
	return editorPanes(api).filter((pane) => {
		const params = editorParams(pane)!;
		return params.path === path && sameAt(params.at, at);
	}).length;
};

/** Each open checkout with the files that have unsaved changes. */
export const unsavedFiles = (
	services: Services
): { readonly at: FilesAt; readonly session: EditorSession; readonly path: string }[] =>
	[...storeOf(services).getState().open.values()].flatMap(({ at, session }) =>
		[...session.documents.store.getState().open.values()]
			.filter((doc) => doc.dirty)
			.map((doc) => ({ at, session, path: doc.path }))
	);

/** Hears each time a file may have become unsaved, or saved again. Returns a call that stops. */
export const watchUnsaved = (services: Services, heard: () => void): (() => void) => {
	const store = storeOf(services);
	const watched = new Map<EditorSession, () => void>();
	const look = () => {
		const open = new Set([...store.getState().open.values()].map(({ session }) => session));
		for (const [session, stop] of watched)
			if (!open.has(session)) {
				stop();
				watched.delete(session);
			}
		for (const session of open)
			if (!watched.has(session))
				watched.set(session, session.documents.store.subscribe(look));
		heard();
	};
	const stop = store.subscribe(look);
	look();
	return () => {
		stop();
		for (const one of watched.values()) one();
	};
};

/** Where a checkout's files are, once its device says. It's held until then. */
export const rootOf = async (services: Services, at: FilesAt): Promise<FilesRoot> => {
	const { held, release } = holdSession(services, at);
	try {
		// It may have moved since, and been opened there.
		return held.session.explorer.store.getState().root ?? (await held.root);
	} finally {
		// Long enough for what asked to open its tab.
		setTimeout(release, 1_000);
	}
};
