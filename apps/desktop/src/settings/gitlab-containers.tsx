// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The GitLab containers card on a device's tab. A container workspace of a
// GitLab project gets a token for that project alone, never your own
// sign-in: one the device makes with your sign-in, or one you give it. The
// card holds how long a token the device makes lasts, how long before it
// ends the next is made, and whether agents may use GitLab's API, each
// from presets or a value you type, with Reset to default for the three.
// Under them each token the device holds, with Revoke for one it made and
// Forget for one you gave, and a form that gives it a token for a project,
// which only the computer takes.

import { useState } from "react";

import { useServices, useSteadyView } from "@/app/services";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import type { DeviceId } from "@maxhq/shared/bindings";
import {
	CONTAINER_TOKEN_LIMITS,
	CONTAINER_TOKEN_WORDS as WORDS,
	type ContainerToken,
	type ContainerTokenFields,
	containerTokens,
	DEFAULT_CONTAINER_TOKENS,
	isDefaultContainerTokens,
	projectPathProblem,
	rotateHourOptions,
	tokenDayOptions,
} from "@maxhq/shared/forge/container-tokens";
import { hostOf, hostProblem } from "@maxhq/shared/forge/host-setup";
import { gitlabSignIns } from "@maxhq/shared/forge/sign-ins";
import { formatDate, t as translate, useI18n } from "@maxhq/shared/i18n";
import { forgetNote } from "@maxhq/shared/settings/login-parts";

import { ConfirmButton, FIELD, Label, Row, Section, StatusNote } from "./controls";
import { SecretField, SendFooter, useSecretSend } from "./login-parts";
import { type Custom, PresetPick, ResetRow } from "./prompts-settings";
import type { Note } from "./result";
import type { PartSave } from "@maxhq/shared/settings/use-device-save";
import { deviceCardId } from "./store";

/** Days typed after Custom… for how long a token lasts. */
const days = (most: number): Custom => ({
	get unit() {
		return translate("days");
	},
	least: 1,
	most,
});

/** Hours typed after Custom… for how long before a token ends the next is made. */
const hours = (most: number): Custom => ({
	get unit() {
		return translate("hours");
	},
	least: 1,
	most,
});

/** The card's headings and labels, for the settings search and the guide. */
export const gitlabContainersTerms = (): string[] => [
	WORDS.group,
	WORDS.days,
	WORDS.rotate,
	WORDS.api,
	WORDS.reset,
	WORDS.tokens,
	WORDS.give,
];

/** One token, with what it's for and Revoke or Forget. */
const TokenRow = ({ token }: { token: ContainerToken }) => {
	useI18n();
	const { source } = useServices();
	const [note, setNote] = useState<Note | null>(null);
	const made = token.workspace !== null;
	const drop = async () => {
		setNote({ text: made ? translate("Revoking") : translate("Forgetting"), error: false });
		try {
			setNote(forgetNote(await source.forgetCredential(token.device, token.credential)));
		} catch (error) {
			console.warn(translate("Couldn't drop the container token"), error);
			setNote({ text: translate("Couldn't reach the device. Try again."), error: true });
		}
	};
	const lines = [
		made ? WORDS.madeFor(token.name ?? token.path) : WORDS.given,
		token.scopes.length > 0 ? token.scopes.join(", ") : null,
		token.expiresAt !== null
			? translate("Ends {{date}}", { date: formatDate(token.expiresAt) })
			: null,
	].filter((line): line is string => line !== null);
	return (
		<div
			role="group"
			aria-label={translate("{{path}} on {{host}}", { path: token.path, host: token.host })}
			className="flex items-start gap-4 border-t border-sidebar-border px-4 py-3"
		>
			<div className="flex min-w-0 flex-1 flex-col gap-0.5">
				<span className="selectable font-mono text-[12px] text-foreground">
					{`${token.host}/${token.path}`}
				</span>
				{lines.map((line) => (
					<span key={line} className="selectable text-xs text-muted-foreground">
						{line}
					</span>
				))}
			</div>
			<div className="flex shrink-0 items-center gap-2.5">
				<StatusNote note={note} />
				<ConfirmButton
					label={made ? WORDS.revoke : WORDS.forget}
					question={
						made
							? translate(
									"Revoke it on GitLab? The workspace's next clone or push makes another."
								)
							: translate(
									"Forget it here? It stays on GitLab until you revoke it there."
								)
					}
					confirm={made ? WORDS.revoke : WORDS.forget}
					onConfirm={() => void drop()}
				/>
			</div>
		</div>
	);
};

/** The form that gives the device a token for one project. */
const GiveForm = ({ device, disabled }: { device: DeviceId; disabled: boolean }) => {
	useI18n();
	const { source } = useServices();
	const view = useSteadyView();
	const hosts = [
		...new Set(
			gitlabSignIns(view)
				.filter((signIn) => signIn.device === device)
				.map((signIn) => signIn.host)
		),
	];
	const [host, setHost] = useState(hosts[0] ?? "gitlab.com");
	const [path, setPath] = useState("");
	const named = hostOf(host);
	const wrongHost = host.trim() === "" ? null : hostProblem(host);
	const wrongPath = path.trim() === "" ? null : projectPathProblem(path);
	const ready = !disabled && named !== null && path.trim() !== "" && wrongPath === null;
	const secret = useSecretSend({
		deliver: (to, token) =>
			named === null
				? Promise.resolve([])
				: Promise.all(
						to.map((one) =>
							source.setForgeProjectToken(one, "gitlab", named, path.trim(), token, {
								read_only: false,
							})
						)
					),
		what: translate("project token"),
		retry: translate("Couldn't send it. Try again."),
	});
	return (
		<form
			aria-label={WORDS.give}
			className="flex flex-col gap-3 border-t border-sidebar-border px-4 py-3.5"
			onSubmit={(e) => {
				e.preventDefault();
				if (ready) void secret.send([device]);
			}}
		>
			<div className="flex flex-col gap-0.5">
				<span className="text-[12.5px] text-foreground">{WORDS.give}</span>
				<span className="selectable text-xs text-muted-foreground">{WORDS.giveHint}</span>
			</div>
			<div className="flex gap-3">
				<label className="flex flex-col gap-1.5">
					<Label>{WORDS.host}</Label>
					<input
						aria-label={WORDS.host}
						value={host}
						list="container-token-hosts"
						onChange={(e) => setHost(e.target.value)}
						spellCheck={false}
						autoComplete="off"
						disabled={disabled}
						className={cn(FIELD, "w-[200px] font-mono text-xs")}
					/>
					<datalist id="container-token-hosts">
						{hosts.map((known) => (
							<option key={known} value={known} />
						))}
					</datalist>
				</label>
				<label className="flex min-w-0 flex-1 flex-col gap-1.5">
					<Label>{WORDS.path}</Label>
					<input
						aria-label={WORDS.path}
						value={path}
						onChange={(e) => setPath(e.target.value)}
						placeholder="group/app"
						spellCheck={false}
						autoComplete="off"
						disabled={disabled}
						className={cn(FIELD, "font-mono text-xs")}
					/>
				</label>
			</div>
			{wrongHost || wrongPath ? (
				<span className="text-[11.5px] text-status-error-text">
					{wrongHost ?? wrongPath}
				</span>
			) : null}
			<SecretField
				field={secret.field}
				onTyped={secret.setTyped}
				label={WORDS.token}
				placeholder={translate("A token made for this project alone")}
			/>
			<SendFooter
				view={view}
				secret={secret}
				ready={ready}
				done={() => translate("Kept for {{path}}'s containers.", { path: path.trim() })}
			/>
		</form>
	);
};

/** The GitLab containers card of a device's tab. */
export const GitlabContainersCard = ({
	device,
	name,
	shown,
	why,
	saver,
}: {
	device: DeviceId;
	/** The device's name, as the sidebar shows it. */
	name: string;
	/** The device's container token settings, with the defaults filled in. */
	shown: ContainerTokenFields;
	/** Why they can't change now, such as the device being offline. */
	why: string | null;
	saver: PartSave<"gitlab_containers">;
}) => {
	useI18n();
	const view = useSteadyView();
	const off = why !== null;
	const save = <Key extends keyof ContainerTokenFields>(
		key: Key,
		value: ContainerTokenFields[Key]
	) => saver.save({ ...shown, [key]: value }, key);
	const tokens = containerTokens(view, device);
	return (
		<Section
			title={WORDS.group}
			id={deviceCardId("gitlab-containers")}
			label={translate("GitLab containers on {{name}}", { name })}
			hint={WORDS.hint}
		>
			<p className="selectable px-4 pb-2.5 text-xs text-muted-foreground">
				{why ?? WORDS.groupHint}
			</p>
			<Row title={WORDS.days} sub={WORDS.daysHint} note={saver.noteFor("token_days")}>
				<PresetPick
					label={WORDS.days}
					value={shown.token_days}
					options={tokenDayOptions(shown.token_days)}
					custom={days(CONTAINER_TOKEN_LIMITS.days)}
					onPick={(value) => save("token_days", value)}
					disabled={off}
				/>
			</Row>
			<Row title={WORDS.rotate} sub={WORDS.rotateHint} note={saver.noteFor("rotate_hours")}>
				<PresetPick
					label={WORDS.rotate}
					value={shown.rotate_hours}
					options={rotateHourOptions(shown.rotate_hours)}
					custom={hours(CONTAINER_TOKEN_LIMITS.hours)}
					onPick={(value) => save("rotate_hours", value)}
					disabled={off}
				/>
			</Row>
			<Row title={WORDS.api} sub={WORDS.apiHint} note={saver.noteFor("api")}>
				<Switch
					aria-label={WORDS.api}
					checked={shown.api}
					disabled={off}
					onCheckedChange={(api) => save("api", api)}
				/>
			</Row>
			<ResetRow
				note={saver.noteFor()}
				disabled={off || isDefaultContainerTokens(shown)}
				onReset={() => saver.save(DEFAULT_CONTAINER_TOKENS)}
			/>
			<div role="list" aria-label={WORDS.tokens} className="border-t border-sidebar-border">
				<div className="px-4 pt-3 text-[12.5px] text-foreground">{WORDS.tokens}</div>
				{tokens.length === 0 ? (
					<p className="selectable px-4 pt-1 pb-3 text-xs text-muted-foreground">
						{WORDS.noTokens}
					</p>
				) : (
					tokens.map((token) => (
						<div role="listitem" key={token.credential}>
							<TokenRow token={token} />
						</div>
					))
				)}
			</div>
			<GiveForm device={device} disabled={off} />
		</Section>
	);
};
