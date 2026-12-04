// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The Agent access sheet: which agents an agent, key or scheduled task can
// reach and at which level, and, apart from that, whether it may start
// agents and within which rules. A new grant reaches only its own agents.
// A grant on a device whose maxd keeps no reach gets the older sheet, which
// sets the start rules alone.

import { t as translate, useI18n } from "@maxhq/shared/i18n";
import { useNow } from "@maxhq/shared/lib/clock";

import { Dialog } from "@base-ui/react/dialog";
import { Plus, TriangleAlert, X } from "lucide-react";
import { type FormEvent, type ReactNode, useState } from "react";

import { useServices, useView } from "@/app/services";
import { Popover, PopoverPopup, PopoverTrigger } from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { ConfirmButton, Label, PRIMARY, SECONDARY, SEG, SEG_ITEM } from "@/settings/controls";
import type {
	AccessLevel,
	Actor,
	Agent,
	AgentDefaults,
	DeviceId,
	Permission,
	PickTarget,
	Reach,
	Timestamp,
} from "@maxhq/shared/bindings";
import type { ActionResult } from "@maxhq/shared/data/source";
import { controlFailure, takeBackGrant } from "@maxhq/shared/agent-access/control";
import {
	dropPick,
	dropTimed,
	grantOf,
	holderName,
	levelWord,
	madeBeforeReach,
	pickChoices,
	pickRow,
	pillPicks,
	type ReachDraft,
	reachDraft,
	reacherLine,
	reachWord,
	removedTimed,
	revokeLine,
	setPick,
	startsSummary,
	takesAgentAccess,
	takesTestDevices,
	timedRows,
	wideWarning,
	withReach,
} from "@maxhq/shared/agent-access/grant";
import { heldBy, offeredOnly, permissionFrom, scopeDraft } from "@maxhq/shared/agent-tools/scope";
import { agentDevice } from "@maxhq/shared/agent-view/move-agent";
import { formatWhen, plural } from "@maxhq/shared/status/format";
import { VENDOR_NAME } from "@maxhq/shared/status/usage";
import { all, type ViewState } from "@maxhq/shared/view/replica";
import { deviceName } from "@maxhq/shared/view/select";

import {
	useAgentDefaults,
	usePermissionList,
	usePermissions,
	useRefreshAgentTools,
} from "./queries";
import { ScopeFields } from "./scope-fields";
import { SECTION_HEADING, TestDevicesSection } from "./test-devices";

export { canAllow } from "@maxhq/shared/agent-tools/scope";

/** The agent, key or scheduled task a grant is for, as the sheet names it. */
export type AccessHolder = {
	readonly actor: Actor;
	readonly name: string;
	/** Its vendor and device, or the device that keeps its grant. */
	readonly detail: string;
	/** The device that keeps its grant, or null when an agent's workspace is gone. */
	readonly home: DeviceId | null;
};

/** An agent as the sheet's holder. */
export const agentHolder = (view: ViewState, agent: Agent): AccessHolder => {
	const home = agentDevice(view, agent);
	return {
		actor: { kind: "agent", agent: agent.id },
		name: agent.title || translate("This agent"),
		detail: [
			VENDOR_NAME[agent.vendor],
			...(home === null ? [] : [deviceName(view, home)]),
		].join(" · "),
		home,
	};
};

/** A grant's holder, as the Settings table opens it. */
export const grantHolder = (
	view: ViewState,
	permission: Permission,
	keys: readonly { readonly id: string; readonly name: string }[]
): AccessHolder => ({
	actor: permission.holder,
	name: holderName(view, permission.holder, keys),
	detail: deviceName(view, permission.home),
	home: permission.home,
});

/** The permission an agent holds, once the permissions are read. */
export const useHeld = (agent: Agent): Permission | undefined =>
	heldBy(usePermissionList(), agent.id);

/** The banner over a grant that reaches every agent on its devices. */
export const NarrowBanner = ({ text }: { text: string }) => {
	useI18n();
	return (
		<p
			role="note"
			className="flex items-start gap-2 rounded-[9px] border border-status-busy/30 bg-status-busy/8 px-3 py-2 text-[12px] text-foreground"
		>
			<TriangleAlert className="mt-px size-3.5 shrink-0 text-status-busy-text" aria-hidden />
			<span>{text}</span>
		</p>
	);
};

const REACHES: readonly Reach[] = ["own", "picked", "all"];

const reachHint = (reach: Reach): string => {
	switch (reach) {
		case "own":
			return translate("Only the agents it starts, and the agents those start.");
		case "picked":
			return translate("Its own agents, plus the agents and projects below.");
		case "all":
			return translate("Every agent on the devices it may use.");
	}
};

/** The expiries the sheet offers, in days, with "" for never. */
const EXPIRIES = ["", "1", "7", "30"];

const expiryLabel = (days: string): string =>
	days === "" ? translate("Never") : plural(Number(days), "day");

const LEVELS: readonly AccessLevel[] = ["read", "control"];

const targetKey = (target: PickTarget): string =>
	target.type === "agent" ? `agent-${target.agent}` : `project-${target.project}`;

/** One row of what a grant reaches: a name, a line under it, and what it allows. */
export const ReachRow = ({
	title,
	detail,
	tag,
	children,
}: {
	title: string;
	detail: string;
	tag?: string;
	children: ReactNode;
}) => {
	useI18n();
	return (
		<li className="flex min-w-0 items-center gap-3 rounded-[8px] border border-border bg-subpanel px-3 py-2">
			<span className="flex min-w-0 flex-1 flex-col">
				<span className="flex min-w-0 items-center gap-1.5 text-[12.5px] font-[550] text-foreground">
					{tag ? (
						<span className="rounded-[4px] bg-secondary px-1 text-[10.5px] font-[600] text-secondary-foreground">
							{tag}
						</span>
					) : null}
					<span className="truncate">{title}</span>
				</span>
				<span className="truncate text-[11px] text-muted-foreground">{detail}</span>
			</span>
			{children}
		</li>
	);
};

/** Can read or Can control for one pick. */
export const LevelChoice = ({
	name,
	level,
	onChange,
}: {
	name: string;
	level: AccessLevel;
	onChange: (level: AccessLevel) => void;
}) => {
	useI18n();
	return (
		<span role="group" aria-label={name} className={SEG}>
			{LEVELS.map((each) => (
				<button
					key={each}
					type="button"
					aria-pressed={level === each}
					onClick={() => onChange(each)}
					className={SEG_ITEM}
				>
					{levelWord(each)}
				</button>
			))}
		</span>
	);
};

/** The button that adds an agent or a project to what a grant picks. */
const AddPick = ({
	holder,
	draft,
	onAdd,
}: {
	holder: Actor;
	draft: ReachDraft;
	onAdd: (target: PickTarget) => void;
}) => {
	const { t } = useI18n();
	const view = useView((s) => s.view);
	const [open, setOpen] = useState(false);
	const choices = open ? pickChoices(view, holder, draft.picks) : [];
	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger className={cn(SECONDARY, "w-fit")}>
				<Plus className="size-3.5" aria-hidden />
				{t("Add agents or a project")}
			</PopoverTrigger>
			<PopoverPopup align="start" className="flex w-[320px] flex-col p-1">
				{choices.length === 0 ? (
					<p className="px-2 py-1.5 text-[12px] text-muted-foreground">
						{t("Nothing more to add.")}
					</p>
				) : (
					choices.map((choice) => (
						<button
							key={targetKey(choice.target)}
							type="button"
							onClick={() => {
								onAdd(choice.target);
								setOpen(false);
							}}
							className="flex min-w-0 flex-col items-start rounded-md px-2 py-1.5 text-left hover:bg-accent"
						>
							<span className="max-w-full truncate text-[12.5px] font-[550] text-foreground">
								{choice.title}
							</span>
							<span className="max-w-full truncate text-[11px] text-muted-foreground">
								{choice.detail}
							</span>
						</button>
					))
				)}
			</PopoverPopup>
		</Popover>
	);
};

/**
 * The rights you gave a grant for a time from a card, each with its end and
 * a Remove that takes it off once you save. Nothing while there are none.
 */
const TimedRights = ({
	draft,
	now,
	onChange,
}: {
	draft: ReachDraft;
	now: Timestamp;
	onChange: (change: Partial<ReachDraft>) => void;
}) => {
	const { t } = useI18n();
	const view = useView((s) => s.view);
	const rows = timedRows(view, draft.timed, now);
	if (rows.length === 0) return null;
	return (
		<section aria-label={t("Allowed for a time")} className="flex flex-col gap-1.5">
			<Label>{t("Allowed for a time")}</Label>
			<ul className="flex flex-col gap-1.5">
				{rows.map((row) => (
					<ReachRow key={row.key} title={row.title} detail={row.detail}>
						<button
							type="button"
							aria-label={t("Remove {{name}}", { name: row.title })}
							onClick={() => onChange({ timed: dropTimed(draft.timed, row.right) })}
							className={SECONDARY}
						>
							{t("Remove")}
						</button>
					</ReachRow>
				))}
			</ul>
		</section>
	);
};

const TITLE = "text-[15px] font-[650] text-foreground-strong";
const HINT = "text-[11.5px] text-muted-foreground";

const Form = ({
	holder,
	held,
	defaults,
	onDone,
}: {
	holder: AccessHolder;
	held: Permission | undefined;
	defaults: AgentDefaults;
	onDone: () => void;
}) => {
	const { t } = useI18n();

	const { source } = useServices();
	const view = useView((s) => s.view);
	const refresh = useRefreshAgentTools();
	const [id] = useState(() => held?.id ?? crypto.randomUUID());
	const [draft, setDraft] = useState(() =>
		scopeDraft(
			held,
			defaults,
			all(view, "device").map((d) => d.id),
			Date.now()
		)
	);
	const [reach, setReach] = useState(() => reachDraft(held));
	// The rights given for a time as the sheet loaded them, which a save
	// names when you removed them.
	const [loaded] = useState(() => held?.timed ?? []);
	const [rules, setRules] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const home = holder.home;
	const takes = home !== null && takesAgentAccess(view, home);
	const modes = home !== null && takesTestDevices(view, home);
	const now = useNow(60_000);
	// A grant that starts no agents needs no vendor, account or place.
	const parsed =
		home === null
			? null
			: permissionFrom(
					offeredOnly(view, draft),
					{ id, holder: holder.actor, home },
					now,
					!takes || reach.starts
				);

	const act = async (
		what: string,
		action: () => Promise<ActionResult>,
		done: (() => void) | null = onDone
	) => {
		setBusy(true);
		setError(null);
		try {
			const failure = controlFailure(await action());
			await refresh();
			if (failure) setError(failure);
			else done?.();
		} catch (e) {
			console.warn(`Couldn't ${what}`, e);
			setError(t("Couldn't {{what}}. Try again.", { what: what }));
		} finally {
			setBusy(false);
		}
	};

	const editReach = (change: Partial<ReachDraft>) => {
		setReach({ ...reach, ...change });
		setError(null);
	};

	const save = () => {
		if (parsed === null) {
			setError(t("Its workspace is gone, so it can't hold a permission."));
			return;
		}
		if ("error" in parsed) {
			setError(parsed.error);
			return;
		}
		const permission = takes ? withReach(parsed.ok, reach) : parsed.ok;
		const removed = takes ? removedTimed(loaded, reach.timed) : [];
		void act(t("save it"), () => source.grantPermission(permission, removed));
	};

	const fields = (expiry: boolean) => (
		<ScopeFields
			draft={draft}
			expiry={expiry}
			tests={!takes}
			onChange={(next) => {
				setDraft(next);
				setError(null);
			}}
		/>
	);

	const buttons = (
		<div className="flex items-center gap-2">
			{held ? (
				<span className="mr-auto">
					<ConfirmButton
						label={t("Revoke")}
						question={
							home === null
								? t("It can't start agents after this.")
								: revokeLine(view, home)
						}
						confirm={t("Revoke")}
						disabled={busy}
						onConfirm={() =>
							void act(t("revoke it"), () => source.revokePermission(held.id))
						}
					/>
				</span>
			) : null}
			<Dialog.Close className={SECONDARY} disabled={busy}>
				{t("Cancel")}
			</Dialog.Close>
			<button type="submit" className={PRIMARY} disabled={busy}>
				{held ? t("Save") : t("Allow")}
			</button>
		</div>
	);

	const alert = error ? (
		<p role="alert" className="text-[11.5px] text-status-error-text">
			{error}
		</p>
	) : null;

	const submit = (e: FormEvent) => {
		e.preventDefault();
		save();
	};

	if (!takes) {
		return (
			<form className="flex flex-col gap-4" onSubmit={submit}>
				<div className="flex flex-col gap-1">
					<Dialog.Title className={TITLE}>{t("Allow to run agents")}</Dialog.Title>
					<Dialog.Description className="text-[12.5px] text-muted-foreground">
						{t(
							"{{value2}} can start, message and stop agents within these bounds. Depth counts the levels of agents below it.",
							{ value2: holder.name }
						)}
					</Dialog.Description>
				</div>
				{fields(true)}
				{alert}
				{buttons}
			</form>
		);
	}

	const summary =
		parsed === null ? null : "error" in parsed ? null : startsSummary(view, parsed.ok, now);
	const pills = held ? pillPicks(held) : [];
	const holderAgent = holder.actor.kind === "agent" ? holder.actor.agent : null;
	const days = draft.limits.days.trim();
	const expiries = EXPIRIES.includes(days) ? EXPIRIES : [...EXPIRIES, days];
	const setDays = (next: string) => {
		setDraft({ ...draft, limits: { ...draft.limits, days: next } });
		setError(null);
	};

	return (
		<form className="flex flex-col gap-4" onSubmit={submit}>
			<div className="flex flex-col gap-1">
				<Dialog.Title className={TITLE}>{t("Agent access")}</Dialog.Title>
				<Dialog.Description className="text-[12.5px] text-muted-foreground">
					{[holder.name, holder.detail].filter(Boolean).join(" · ")}
				</Dialog.Description>
			</div>

			<h3 className={SECTION_HEADING}>{t("Other agents")}</h3>

			<section aria-label={t("Start agents")} className="flex flex-col gap-2">
				<div className="flex items-start justify-between gap-3">
					<span className="flex min-w-0 flex-col gap-0.5">
						<span className="text-[13px] font-[600] text-foreground">
							{t("Start agents")}
						</span>
						<span className={HINT}>
							{reach.starts ? summary : t("It reaches agents but doesn't start any.")}
						</span>
					</span>
					<Switch
						aria-label={t("Start agents")}
						checked={reach.starts}
						onCheckedChange={(starts) => editReach({ starts })}
					/>
				</div>
				{reach.starts ? (
					<button
						type="button"
						aria-expanded={rules}
						onClick={() => setRules(!rules)}
						className="w-fit text-[12px] text-primary hover:underline"
					>
						{t("Change start rules")}
					</button>
				) : null}
				{reach.starts && rules ? fields(false) : null}
			</section>

			<section aria-label={t("Agents it can reach")} className="flex flex-col gap-2">
				<Label>{t("Agents it can reach")}</Label>
				<div role="group" aria-label={t("Agents it can reach")} className={SEG}>
					{REACHES.map((each) => (
						<button
							key={each}
							type="button"
							aria-pressed={reach.reach === each}
							onClick={() => editReach({ reach: each })}
							className={SEG_ITEM}
						>
							{reachWord({ reach: each })}
						</button>
					))}
				</div>
				<p className={HINT}>{reachHint(reach.reach)}</p>
				<ul className="flex flex-col gap-1.5">
					{reach.reach === "all" ? null : (
						<ReachRow
							title={t("Agents it starts")}
							detail={t("and the agents those start")}
						>
							<span className="text-[11.5px] text-secondary-foreground">
								{levelWord("control")}
							</span>
						</ReachRow>
					)}
					{pills.map((pick) => {
						const target = pick.target;
						const row = pickRow(view, pick);
						return (
							<ReachRow
								key={`pill-${targetKey(target)}`}
								title={row.title}
								detail={reacherLine({
									level: "control",
									why: t("from your message, {{when}}", {
										when: formatWhen(pick.pill?.at ?? now, now),
									}),
								})}
							>
								{holderAgent !== null && target.type === "agent" ? (
									<button
										type="button"
										className={SECONDARY}
										disabled={busy}
										onClick={() =>
											void act(
												t("take back control"),
												() =>
													takeBackGrant(source, view, {
														holder: holderAgent,
														target: target.agent,
														target_device: target.device,
													}),
												null
											)
										}
									>
										{t("Take back")}
									</button>
								) : null}
							</ReachRow>
						);
					})}
					{reach.reach === "picked"
						? reach.picks.map((pick) => {
								const row = pickRow(view, pick);
								return (
									<ReachRow
										key={targetKey(pick.target)}
										title={row.title}
										detail={row.detail}
										tag={row.project ? t("Project") : undefined}
									>
										<LevelChoice
											name={row.title}
											level={row.level}
											onChange={(level) =>
												editReach({
													picks: setPick(reach.picks, pick.target, level),
												})
											}
										/>
										<button
											type="button"
											aria-label={t("Remove {{name}}", { name: row.title })}
											onClick={() =>
												editReach({
													picks: dropPick(reach.picks, pick.target),
												})
											}
											className="grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
										>
											<X className="size-3.5" aria-hidden />
										</button>
									</ReachRow>
								);
							})
						: null}
				</ul>
				{reach.reach === "picked" ? (
					<AddPick
						holder={holder.actor}
						draft={reach}
						onAdd={(target) =>
							editReach({ picks: setPick(reach.picks, target, "read") })
						}
					/>
				) : null}
				{reach.reach === "all" ? (
					<NarrowBanner
						text={wideWarning(
							view,
							{
								holder: holder.actor,
								devices: [...draft.devices],
								reach: held && madeBeforeReach(held) ? null : "all",
							},
							holder.name
						)}
					/>
				) : null}
			</section>

			<div className="border-t border-border" />

			<TestDevicesSection
				modes={modes}
				draft={draft}
				reach={reach}
				onKinds={(testKinds) => {
					setDraft({ ...draft, testKinds });
					setError(null);
				}}
				onReach={editReach}
			/>

			<TimedRights draft={reach} now={now} onChange={editReach} />

			<section aria-label={t("Expires after")} className="flex flex-col gap-1.5">
				<Label>{t("Expires after")}</Label>
				<div role="group" aria-label={t("Expires after")} className={SEG}>
					{expiries.map((each) => (
						<button
							key={each}
							type="button"
							aria-pressed={days === each}
							onClick={() => setDays(each)}
							className={SEG_ITEM}
						>
							{expiryLabel(each)}
						</button>
					))}
				</div>
			</section>

			{alert}
			{buttons}
		</form>
	);
};

/**
 * The Agent access sheet for one agent, key or scheduled task, open while
 * `open` is.
 */
export const AccessSheet = ({
	holder,
	open,
	onOpenChange,
}: {
	holder: AccessHolder;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) => {
	const { t } = useI18n();

	const view = useView((s) => s.view);
	const permissions = usePermissions();
	const defaults = useAgentDefaults();
	const ready = permissions.data?.status === "ok" && defaults.data;
	const failed = permissions.error || defaults.error || permissions.data?.status === "error";
	const held =
		permissions.data?.status === "ok"
			? grantOf(permissions.data.data, holder.actor)
			: undefined;
	const title =
		holder.home !== null && takesAgentAccess(view, holder.home)
			? t("Agent access")
			: t("Allow to run agents");
	return (
		<Dialog.Root open={open} onOpenChange={onOpenChange}>
			<Dialog.Portal>
				<Dialog.Backdrop className="fixed inset-0 z-[120] bg-scrim transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0" />
				<Dialog.Popup
					aria-label={title}
					className="fixed top-1/2 left-1/2 z-[121] max-h-[calc(100vh-64px)] w-[min(560px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-xl border border-input bg-card p-5 shadow-popup outline-none"
				>
					{ready && defaults.data ? (
						<Form
							holder={holder}
							held={held}
							defaults={defaults.data}
							onDone={() => onOpenChange(false)}
						/>
					) : failed ? (
						<p role="alert" className="text-[12.5px] text-status-error-text">
							{t("Couldn't read the permissions. Try again.")}
						</p>
					) : (
						<p className="text-[12.5px] text-muted-foreground">
							{t("Reading permissions")}
						</p>
					)}
				</Dialog.Popup>
			</Dialog.Portal>
		</Dialog.Root>
	);
};
