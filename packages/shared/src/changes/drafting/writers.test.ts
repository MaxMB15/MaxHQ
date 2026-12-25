// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { type Account, type LoginKind, type ModelServer, WRITE_DRAFT_SINCE } from "../../bindings";
import { account, agent, device, entities, link, workspace } from "../../test/build";
import { applySnapshot, type ViewState } from "../../view/replica";
import { draftsBlocked, readDraftBy, writeDraftBy, writerChoices } from "./writers";

const server = (over: Partial<ModelServer> = {}) => ({
	entity: "model_server" as const,
	id: "server",
	device: "dev-mac",
	kind: { type: "managed" as const },
	label: "Studio",
	base_url: null,
	token: false,
	cloud: false,
	probe: null,
	models: [{ id: "qwen", label: "Qwen", catalog: null, context: null, load: null }],
	...over,
});

const viewOf = (
	accounts: Partial<Account>[],
	{ protocol = WRITE_DRAFT_SINCE as number, own = "own", servers = [server()] } = {}
): ViewState =>
	applySnapshot({
		seq: 1,
		entities: [
			...entities({
				agents: [agent({ id: "lead", workspace: "w", account: own })],
				links: [link({ id: "mac", device: "dev-mac", protocol })],
				devices: [device({ id: "dev-mac", name: "Mac" })],
				workspaces: [workspace({ id: "w" })],
				accounts: accounts.map((over) => account({ id: "own", ...over })),
			}),
			...servers,
		],
	});

const own = (view: ViewState) =>
	writerChoices(view, "lead", null).find(({ by }) => by.kind === "agent")!;

describe("the agent's own account", () => {
	const models = [
		{ id: "opus", label: "Opus", default: true },
		{ id: "haiku", label: "Haiku", default: false },
	];

	it("writes on its smallest model", () => {
		expect(own(viewOf([{ models }])).writer).toEqual({
			kind: "account",
			account: "own",
			model: "haiku",
		});
		expect(own(viewOf([{ vendor: "codex" }])).writer).toMatchObject({ model: null });
	});

	it("is the login a container's token stands for", () => {
		const token = { login: "setup_token" as LoginKind, origin: "mac-login" };
		const view = viewOf([token, { id: "mac-login", models }]);
		expect(own(view).writer).toMatchObject({ account: "mac-login" });
	});

	it("says why when it can't", () => {
		expect(own(viewOf([{ vendor: "cursor" }]))).toMatchObject({
			writer: null,
			why: "Cursor can't write drafts.",
		});
		expect(own(viewOf([{ login: "setup_token" }])).writer).toBeNull();
		expect(own(viewOf([], { own: "gone" })).why).toBe("This agent's account isn't here.");
	});
});

describe("writerChoices", () => {
	it("starts with this computer's model, which says what it's missing", () => {
		const view = viewOf([{}]);
		expect(writerChoices(view, "lead", "ready")[0]).toMatchObject({
			by: { kind: "computer" },
			writer: { kind: "computer" },
			why: null,
		});
		expect(writerChoices(view, "lead", "off")[0]).toMatchObject({ writer: null });
		expect(writerChoices(view, "lead", "off")[0]!.why).toMatch(/System Settings/);
		// A computer that never has one doesn't offer it.
		expect(writerChoices(view, "lead", null)[0]!.by).toEqual({ kind: "agent" });
	});

	it("offers each model server once, by the account on its own device", () => {
		const local = { login: "model_server" as LoginKind, model_server: "server" };
		const view = viewOf([
			{},
			{ id: "here", ...local },
			{ id: "elsewhere", device: "dev-linux", ...local },
		]);
		const servers = writerChoices(view, "lead", null).filter(({ by }) => by.kind === "server");
		expect(servers.map(({ by, name }) => [by, name])).toEqual([
			[{ kind: "server", account: "here" }, "Studio"],
		]);
	});
});

it("says what an agent's own server costs, and lists it once", () => {
	const local = { login: "model_server" as LoginKind, model_server: "server" };
	const cloud = viewOf([local], { servers: [server({ label: "Router", cloud: true })] });
	expect(own(cloud).note).toMatch(/costs credits/);
	expect(writerChoices(cloud, "lead", null)).toHaveLength(1);
	expect(own(viewOf([local])).note).toBe("One short run on its own model server.");
	const recommended = writerChoices(cloud, "lead", "ready").filter((one) => one.recommended);
	expect(recommended.map(({ by }) => by.kind)).toEqual(["computer"]);
});

it("drafts nothing where maxd is too old to say which files hold a secret", () => {
	expect(draftsBlocked(viewOf([{}]), "lead")).toBeNull();
	const old = viewOf([{}], { protocol: WRITE_DRAFT_SINCE - 1 });
	expect(draftsBlocked(old, "lead")).toMatch(/need a newer maxd/);
	expect(own(old).writer).toBeNull();
});

it("keeps the pick, and reads anything else as not picked", () => {
	for (const by of [
		{ kind: "computer" },
		{ kind: "agent" },
		{ kind: "server", account: "a:b" },
		{ kind: "ask" },
	] as const)
		expect(readDraftBy(writeDraftBy(by))).toEqual(by);
	for (const text of [null, "", "server:", "someone"])
		expect(readDraftBy(text)).toEqual({ kind: "ask" });
});
