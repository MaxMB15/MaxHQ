// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The agent tools cards in the Permissions group: the depth and limits a
// new permission starts with, the grants that let agents, scheduled tasks
// and keys start or reach agents, and the access keys that let tools
// outside MaxHQ run agents. A key's file stays on its device, so the card
// shows where it is and the command that uses it, never the key.

import { useState } from "react";

import { useServices, useView } from "@/app/services";
import {
	type AccessHolder,
	AccessSheet,
	grantHolder,
	NarrowBanner,
} from "@/agent-tools/access-sheet";
import {
	useAgentDefaults,
	useKeys,
	usePermissions,
	useRefreshAgentTools,
} from "@/agent-tools/queries";
import { MovesAllowed, useMovesAllowed } from "@/agent-tools/moves-allowed";
import { LimitFields, ScopeFields } from "@/agent-tools/scope-fields";
import { CopyButton } from "@/components/copy-button";
import { CopyIcon } from "@/components/copy-field";
import { cn } from "@/lib/utils";
import { Picker } from "@/new-agent/picker";
import { type AgentDefaults, DEPTH, type PermissionId } from "@maxhq/shared/bindings";
import {
	type GrantRow,
	grantRows,
	type KeyName,
	takesAgentAccess,
	wideBanner,
} from "@maxhq/shared/agent-access/grant";
import { type KeyGrantRow, keyRows } from "@maxhq/shared/agent-tools/grants";
import {
	depthFrom,
	keyNameError,
	limitsDraft,
	limitsFrom,
	offeredOnly,
	permissionFrom,
	scopeDraft,
	type ScopeDraft,
} from "@maxhq/shared/agent-tools/scope";
import { useNow } from "@maxhq/shared/lib/clock";
import { all } from "@maxhq/shared/view/replica";

import {
	ConfirmButton,
	FIELD,
	Label,
	PRIMARY,
	Row,
	SECONDARY,
	Section,
	StatusNote,
} from "./controls";
import { failureOf, type Note } from "./result";
import { t as translate, useI18n } from "@maxhq/shared/i18n";

const DefaultsForm = ({ saved }: { saved: AgentDefaults }) => {
	useI18n();
	const { source } = useServices();
	const refresh = useRefreshAgentTools();
	const [depth, setDepth] = useState(String(saved.depth));
	const [limits, setLimits] = useState(() => limitsDraft(saved.limits, Date.now()));
	const [note, setNote] = useState<Note | null>(null);

	const save = async () => {
		const parsedDepth = depthFrom(depth);
		if ("error" in parsedDepth) return setNote({ text: parsedDepth.error, error: true });
		const parsed = limitsFrom(limits, Date.now());
		if ("error" in parsed) return setNote({ text: parsed.error, error: true });
		setNote({ text: translate("Saving"), error: false });
		try {
			// A default has no expiry, since it would date from the save.
			const next = { depth: parsedDepth.ok, limits: { ...parsed.ok, expires_at: null } };
			const failure = failureOf(await source.setAgentDefaults(next));
			await refresh();
			setNote(
				failure
					? { text: failure, error: true }
					: { text: translate("Saved"), error: false }
			);
		} catch (error) {
			console.warn(translate("Couldn't save the agent tools defaults"), error);
			setNote({ text: translate("Couldn't save it. Try again."), error: true });
		}
	};

	return (
		<div className="flex flex-col gap-3 px-4 py-3">
			<LimitFields
				depth={depth}
				limits={limits}
				onChange={(change) => {
					setNote(null);
					if (change.depth !== undefined) setDepth(change.depth);
					if (change.limits) setLimits(change.limits);
				}}
				expiry={false}
			/>
			<p className="text-xs text-muted-foreground">
				{translate(
					"Depth counts the levels of agents below the one that holds the permission. Empty limits are off. Limits count agents and usage, they don't fence off files. An agent that should stay away from your files runs in a container, with its permission's Containers setting on Ask or Never."
				)}
			</p>
			<div className="flex items-center justify-end gap-2.5">
				<StatusNote note={note} />
				<button type="button" className={PRIMARY} onClick={() => void save()}>
					{translate("Save defaults")}
				</button>
			</div>
		</div>
	);
};

/** Takes a permission off every device, then reads the lists again. Says why when it can't. */
const useRevoke = (permission: PermissionId) => {
	const { source } = useServices();
	const refresh = useRefreshAgentTools();
	const [note, setNote] = useState<Note | null>(null);
	const revoke = async () => {
		try {
			const failure = failureOf(await source.revokePermission(permission));
			if (failure) setNote({ text: failure, error: true });
			await refresh();
		} catch (error) {
			console.warn(translate("Couldn't revoke the permission"), error);
			setNote({ text: translate("Couldn't revoke it. Try again."), error: true });
		}
	};
	return { note, revoke };
};

const KeyRow = ({ row }: { row: KeyGrantRow }) => {
	useI18n();
	const { note, revoke } = useRevoke(row.permission);
	return (
		<Row
			title={<span className="selectable">{row.name}</span>}
			sub={
				<>
					<span className="block">{row.line}</span>
					<span className="flex min-w-0 items-center gap-0.5">
						<span title={row.path} className="min-w-0 truncate font-mono">
							{row.path}
						</span>
						<CopyIcon
							text={row.path}
							label={translate("Copy path")}
							className="size-[18px]"
						/>
					</span>
				</>
			}
		>
			<StatusNote note={note} />
			<CopyButton
				text={row.command}
				label={translate("Copy MCP command")}
				className={SECONDARY}
			/>
			<ConfirmButton
				label={translate("Revoke")}
				question={translate("Tools using it stop working.")}
				confirm={translate("Revoke")}
				onConfirm={() => void revoke()}
			/>
		</Row>
	);
};

const MintForm = ({ defaults }: { defaults: AgentDefaults }) => {
	useI18n();
	const { source } = useServices();
	const view = useView((s) => s.view);
	const refresh = useRefreshAgentTools();
	const devices = all(view, "device").sort((a, b) => a.name.localeCompare(b.name));
	const [device, setDevice] = useState(devices[0]?.id ?? "");
	const [name, setName] = useState("");
	const [draft, setDraft] = useState<ScopeDraft>(() =>
		scopeDraft(
			undefined,
			defaults,
			devices.map((d) => d.id),
			Date.now()
		)
	);
	const [note, setNote] = useState<Note | null>(null);
	const [busy, setBusy] = useState(false);

	const mint = async () => {
		const nameError = keyNameError(name);
		if (nameError) return setNote({ text: nameError, error: true });
		if (!device)
			return setNote({ text: translate("Pick the device that keeps the key."), error: true });
		const id = crypto.randomUUID();
		const parsed = permissionFrom(
			offeredOnly(view, draft),
			{ id, holder: { kind: "key", key: id }, home: device },
			Date.now()
		);
		if ("error" in parsed) return setNote({ text: parsed.error, error: true });
		setBusy(true);
		setNote({ text: translate("Making the key"), error: false });
		try {
			const result = await source.mintKey(device, name.trim(), parsed.ok);
			// A key can be made even when a device missed its permission, so
			// the list is read again either way.
			await refresh();
			const failure = failureOf(result);
			if (failure) {
				setNote({ text: failure, error: true });
			} else if (result.status === "ok" && result.data?.status === "key_minted") {
				setNote({
					text: translate("Made {{value1}}. Its file is {{path}}", {
						value1: name.trim(),
						path: result.data.path,
					}),
					error: false,
				});
				setName("");
			}
		} catch (error) {
			console.warn(translate("Couldn't make the key"), error);
			setNote({ text: translate("Couldn't make the key. Try again."), error: true });
		} finally {
			setBusy(false);
		}
	};

	return (
		<form
			aria-label={translate("New access key")}
			className="flex flex-col gap-4 border-t border-sidebar-border px-4 py-3"
			onSubmit={(e) => {
				e.preventDefault();
				void mint();
			}}
		>
			<div className="flex flex-wrap items-end gap-3">
				<label className="flex min-w-[180px] flex-1 flex-col gap-1.5">
					<Label>{translate("Name")}</Label>
					<input
						aria-label={translate("Key name")}
						value={name}
						placeholder={translate("slack-bot")}
						onChange={(e) => {
							setName(e.target.value);
							setNote(null);
						}}
						spellCheck={false}
						autoComplete="off"
						className={FIELD}
					/>
				</label>
				<Picker
					label={translate("Kept on")}
					value={device}
					options={devices.map((d) => ({ value: d.id, label: d.name }))}
					onChange={setDevice}
				/>
			</div>
			<ScopeFields
				draft={draft}
				onChange={(next) => {
					setDraft(next);
					setNote(null);
				}}
			/>
			<div className="flex items-center justify-end gap-2.5">
				<StatusNote note={note} className="min-w-0 break-all" />
				<button type="submit" className={PRIMARY} disabled={busy}>
					{translate("Make key")}
				</button>
			</div>
		</form>
	);
};

/** The New permissions card's labels, for the settings search. */
export const NEW_PERMISSIONS_TERMS: readonly string[] = [
	"Depth",
	"Agents started",
	"Agents at once",
	"Usage cap",
	"Expires after",
	"Devices",
	"Vendors",
	"Accounts",
	"Places",
	"Test hosts",
	"Save defaults",
];

/** The Grants card's labels, for the settings search. */
export const GRANTS_TERMS: readonly string[] = [
	"Agents allowed to run or reach agents",
	"Who",
	"Starts agents",
	"Reaches",
	"Test devices",
	"Expires",
	"Moves without asking",
];

/** The Access keys card's labels, for the settings search. */
export const ACCESS_KEYS_TERMS: readonly string[] = [
	"For tools outside MaxHQ, such as a bot",
	"New access key",
	"Key name",
	"Copy MCP command",
	"Revoke",
];

/** The New permissions card: the depth and limits a new permission starts with. */
export const NewPermissionsCard = () => {
	useI18n();
	const defaults = useAgentDefaults();
	return (
		<Section
			title={translate("New permissions")}
			hint={translate("{{DEPTH}} levels deep and no limits by default", { DEPTH: DEPTH })}
		>
			{defaults.data ? (
				<DefaultsForm saved={defaults.data} />
			) : (
				<Row
					title={
						defaults.error
							? translate("Couldn't read the defaults")
							: translate("Reading the defaults")
					}
				/>
			)}
		</Section>
	);
};

const HEAD = "px-4 py-1.5 font-[550]";
const CELL = "px-4 py-2 text-muted-foreground";

/** The grants as a table, each holder opening its access sheet. */
const GrantsTable = ({ rows, keys }: { rows: readonly GrantRow[]; keys: readonly KeyName[] }) => {
	useI18n();
	const view = useView((s) => s.view);
	const [open, setOpen] = useState<AccessHolder | null>(null);
	return (
		<div className="overflow-x-auto">
			<table className="w-full border-collapse text-left text-[12.5px]">
				<thead>
					<tr className="border-b border-sidebar-border text-[11.5px] text-muted-foreground">
						<th scope="col" className={HEAD}>
							{translate("Who")}
						</th>
						<th scope="col" className={HEAD}>
							{translate("Starts agents")}
						</th>
						<th scope="col" className={HEAD}>
							{translate("Reaches")}
						</th>
						<th scope="col" className={HEAD}>
							{translate("Test devices")}
						</th>
						<th scope="col" className={HEAD}>
							{translate("Expires")}
						</th>
					</tr>
				</thead>
				<tbody>
					{rows.map((row) => (
						<tr
							key={row.permission.id}
							className="border-t border-sidebar-border first:border-t-0"
						>
							<th scope="row" className="px-4 py-2 font-[600] text-foreground">
								<button
									type="button"
									title={translate("Open {{name}}'s access", { name: row.name })}
									onClick={() => setOpen(grantHolder(view, row.permission, keys))}
									className="text-left hover:underline"
								>
									{row.name}
								</button>
							</th>
							<td className={CELL}>{row.starts}</td>
							<td className={CELL}>{row.reaches}</td>
							<td className={CELL}>{row.tests}</td>
							<td className={cn(CELL, "whitespace-nowrap")}>{row.expires}</td>
						</tr>
					))}
				</tbody>
			</table>
			{open ? (
				<AccessSheet
					holder={open}
					open
					onOpenChange={(still) => {
						if (!still) setOpen(null);
					}}
				/>
			) : null}
		</div>
	);
};

/**
 * The Grants card: every agent, scheduled task and key that may start or
 * reach agents, as a table whose rows open the access sheet, under a banner
 * while grants still reach every agent on their devices.
 */
export const GrantsCard = () => {
	useI18n();
	const view = useView((s) => s.view);
	const now = useNow(60_000);
	const permissions = usePermissions();
	const keys = useKeys();
	const moves = useMovesAllowed(null);
	const held = permissions.data?.status === "ok" ? permissions.data.data : null;
	const named = keys.data?.status === "ok" ? keys.data.data : [];
	const rows = held ? grantRows(view, held, named, now) : null;
	// Only a device that keeps reach can narrow its grants.
	const banner = held
		? wideBanner(held.filter((permission) => takesAgentAccess(view, permission.home)))
		: null;
	return (
		<Section
			title={translate("Grants")}
			label={translate("Agents allowed to run or reach agents")}
			hint={translate("Give access from the agent's menu")}
		>
			{rows === null ? (
				<Row
					title={
						permissions.data?.status === "error" || permissions.error
							? translate("Couldn't read the permissions. Try again.")
							: translate("Reading permissions")
					}
				/>
			) : rows.length === 0 ? (
				<Row title={translate("None yet.")} />
			) : (
				<>
					{banner ? (
						<div className="px-4 pt-1 pb-2">
							<NarrowBanner text={banner} />
						</div>
					) : null}
					<GrantsTable rows={rows} keys={named} />
				</>
			)}
			{moves.length > 0 ? (
				<div className="border-t border-sidebar-border px-4 py-3">
					<MovesAllowed agent={null} />
				</div>
			) : null}
		</Section>
	);
};

/** The Access keys card: the keys that let tools outside MaxHQ run agents, and a form for a new one. */
export const AccessKeysCard = () => {
	useI18n();
	const view = useView((s) => s.view);
	const now = useNow(60_000);
	const defaults = useAgentDefaults();
	const keys = useKeys();
	const permissions = usePermissions();
	const held = permissions.data?.status === "ok" ? permissions.data.data : null;
	const listed =
		keys.data?.status === "ok" ? keyRows(view, keys.data.data, held ?? [], now) : null;
	return (
		<Section
			title={translate("Access keys")}
			hint={translate("For tools outside MaxHQ, such as a bot")}
		>
			{listed === null ? (
				<Row
					title={
						keys.data?.status === "error" || keys.error
							? translate("Couldn't read the keys")
							: translate("Reading the keys")
					}
				/>
			) : listed.length === 0 ? (
				<Row title={translate("No keys yet")} />
			) : (
				listed.map((row) => <KeyRow key={row.id} row={row} />)
			)}
			{defaults.data ? <MintForm defaults={defaults.data} /> : null}
		</Section>
	);
};
