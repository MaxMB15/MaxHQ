// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Who can write a draft for an agent's work: the model that's part of this
// computer, the agent's own account on its smallest model, or a model
// server you set up. You pick one the first time and it's kept on this
// device. An agent's work never goes to another login than its own unless
// you picked that server.

import {
	type Account,
	type AccountId,
	type AgentId,
	type DeviceId,
	type ModelState,
	WRITE_DRAFT_SINCE,
} from "../../bindings";
import { t } from "../../i18n";
import { isCloudAccount, serverOf, usableServer } from "../../local-models/models";
import { accountKindName, isLocalAccount } from "../../status/agent-kind";
import { all, type ViewState } from "../../view/replica";
import { deviceName, linkForDevice, modelsOf } from "../../view/select";

/** Who writes drafts: `ask` until you said, this computer's model, the agent's own account, or a server's. */
export type DraftBy =
	| { readonly kind: "ask" | "computer" | "agent" }
	| { readonly kind: "server"; readonly account: AccountId };

export const ASK_BY: DraftBy = { kind: "ask" };

/** The pick as text, to keep. */
export const writeDraftBy = (by: DraftBy): string =>
	by.kind === "server" ? `server:${by.account}` : by.kind;

/** The pick kept as text. Anything else reads as not picked yet. */
export const readDraftBy = (text: string | null): DraftBy => {
	if (text === "computer" || text === "agent") return { kind: text };
	return text?.startsWith("server:") && text.length > 7
		? { kind: "server", account: text.slice(7) }
		: ASK_BY;
};

/** What writes a draft. */
export type DraftWriter =
	| { readonly kind: "computer" }
	| { readonly kind: "account"; readonly account: AccountId; readonly model: string | null };

/** One you can pick, with what it means for you. */
export type WriterChoice = {
	readonly by: DraftBy;
	readonly name: string;
	/** What it costs and where the change goes. */
	readonly note: string;
	/** Whether it's the one to take when you have no reason for another. */
	readonly recommended: boolean;
	/** What writes, or null while it can't. */
	readonly writer: DraftWriter | null;
	/** Why it can't, or null. */
	readonly why: string | null;
};

/** The names vendors give their smallest models. */
const SMALLEST = /haiku|\bmini\b|\bnano\b|\bluna\b|flash-lite/i;

/** The account's smallest model by its name, or null to leave the choice to its device. */
const smallestOf = (view: ViewState, account: Account): string | null =>
	modelsOf(view, account).find(({ id, label }) => SMALLEST.test(id) || SMALLEST.test(label))
		?.id ?? null;

const writes = (view: ViewState, device: DeviceId): boolean =>
	(linkForDevice(view, device)?.protocol ?? 0) >= WRITE_DRAFT_SINCE;

const tooOld = (view: ViewState, device: DeviceId): string =>
	t("Drafts need a newer maxd on {{device}}.", { device: deviceName(view, device) });

/**
 * Why no draft can be made of an agent's work, whoever writes it, or null.
 * An older maxd doesn't say which files look like they hold a secret.
 */
export const draftsBlocked = (view: ViewState, agent: AgentId): string | null => {
	const workspace = view.tables.agent.get(agent)?.workspace;
	const device = workspace && view.tables.workspace.get(workspace)?.device;
	if (!device) return t("This agent isn't here. It may still be starting.");
	return writes(view, device) ? null : tooOld(view, device);
};

const agentChoice = (view: ViewState, id: AgentId): WriterChoice => {
	const agent = view.tables.agent.get(id);
	const own = agent?.account ? view.tables.account.get(agent.account) : undefined;
	// A container's token stands for a login on a device, which writes for it.
	const account =
		own && !isLocalAccount(own) && (own.login ?? "config_dir") !== "config_dir" && own.origin
			? view.tables.account.get(own.origin)
			: own;
	const name = account
		? t("The agent's own account, {{name}}", {
				name: accountKindName(account, view.tables.model_server),
			})
		: t("The agent's own account");
	const local = account !== undefined && isLocalAccount(account);
	const choice = {
		by: { kind: "agent" } as const,
		name,
		recommended: false,
		note: !local
			? t("One short run of its smallest model. Counts toward your plan.")
			: isCloudAccount(view, account)
				? t("One short run on its cloud service. It costs credits.")
				: t("One short run on its own model server."),
	};
	const cannot = (why: string): WriterChoice => ({ ...choice, writer: null, why });
	if (!account) return cannot(t("This agent's account isn't here."));
	const able =
		local ||
		((account.login ?? "config_dir") === "config_dir" &&
			(account.vendor === "claude" || account.vendor === "codex"));
	if (!able)
		return cannot(
			t("{{name}} can't write drafts.", {
				name: accountKindName(account, view.tables.model_server),
			})
		);
	if (!writes(view, account.device)) return cannot(tooOld(view, account.device));
	const model = local ? (agent?.model ?? null) : smallestOf(view, account);
	return { ...choice, writer: { kind: "account", account: account.id, model }, why: null };
};

/** The model servers you set up, each by the account on its own device. */
const serverChoices = (view: ViewState): WriterChoice[] =>
	all(view, "account").flatMap((account): WriterChoice[] => {
		const server = isLocalAccount(account) ? serverOf(view, account) : undefined;
		if (!server || server.device !== account.device || !usableServer(server)) return [];
		if (server.models.length === 0) return [];
		const able = writes(view, account.device);
		return [
			{
				by: { kind: "server", account: account.id },
				name: server.label,
				recommended: false,
				note: server.cloud
					? t("A cloud service. The change goes there, and it costs credits.")
					: t("Your own model server on {{device}}. No plan used.", {
							device: deviceName(view, account.device),
						}),
				writer: able ? { kind: "account", account: account.id, model: null } : null,
				why: able ? null : tooOld(view, account.device),
			},
		];
	});

/** What this computer's own model is missing, in words, or null while it's ready. */
const computerWhy = (state: ModelState): string | null => {
	switch (state) {
		case "ready":
			return null;
		case "off":
			return t(
				"It comes with Apple Intelligence, which is off. Turn it on in System Settings."
			);
		case "preparing":
			return t("macOS is still downloading it.");
		case "none":
			return t("It takes Apple silicon, macOS 26 and Apple Intelligence.");
	}
};

/**
 * Everyone who could write for an agent's work, the recommended one first.
 * Only this computer's own model is that, since it's free and private.
 * `computer` is where this computer's own model stands, or null where a
 * computer never has one, such as on Windows or a phone.
 */
export const writerChoices = (
	view: ViewState,
	agent: AgentId,
	computer: ModelState | null
): WriterChoice[] => {
	const why = computer === null ? null : computerWhy(computer);
	const own = agentChoice(view, agent);
	// The agent's own server is there once, as its account.
	const uses = own.writer?.kind === "account" ? own.writer.account : null;
	return [
		...(computer === null
			? []
			: [
					{
						by: { kind: "computer" } as const,
						name: t("The model in macOS"),
						recommended: true,
						note: t(
							"Free, and nothing leaves this Mac. It goes by what the agent said when it finished."
						),
						writer: why === null ? ({ kind: "computer" } as const) : null,
						why,
					},
				]),
		own,
		...serverChoices(view).filter(({ by }) => by.kind !== "server" || by.account !== uses),
	];
};

/**
 * The picks for the setting, which holds for every agent. `computer` says
 * whether this computer may have a model of its own.
 */
export const draftByOptions = (
	view: ViewState,
	computer: boolean
): { readonly by: DraftBy; readonly name: string }[] => [
	{ by: ASK_BY, name: t("Ask the first time") },
	...(computer ? [{ by: { kind: "computer" } as const, name: t("The model in macOS") }] : []),
	{ by: { kind: "agent" }, name: t("The agent's own account") },
	...serverChoices(view).map(({ by, name }) => ({ by, name })),
];

/** Whether two picks are the same one. */
export const sameBy = (a: DraftBy, b: DraftBy): boolean => writeDraftBy(a) === writeDraftBy(b);
