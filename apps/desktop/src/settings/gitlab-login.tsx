// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The GitLab page: the steps to make your own OAuth application on a host,
// signing devices in to a host, and the hosts the devices are signed in to.
// Each device signs in by itself, so the form takes a host, how GitLab
// there is reached, and the devices to sign in: through the application's
// device flow, one device and one code after the other, or with a token
// you paste, which only the computer takes. A self-managed GitLab may sit
// under a path or behind a CA of your own, whose certificate the form
// reads from a file you choose and sends with the sign-in. Reset to default
// puts a host's setup back. Under it each host lists the devices signed in
// there, how, and Forget; a host glab is signed in to on a device shows
// that too, which glab signs out of itself.

import { type ChangeEvent, useRef, useState } from "react";

import { useServices, useView } from "@/app/services";
import { CopyButton } from "@/components/copy-button";
import { CopyIcon } from "@/components/copy-field";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import type { DeviceId } from "@maxhq/shared/bindings";
import { useGitlabSignIn } from "@maxhq/shared/forge/gitlab-sign-in";
import {
	clientIdProblem,
	hostOf,
	hostProblem,
	type HostSetup,
	hostSetupDefaults,
	hostSetupOf,
	isDefaultHostSetup,
	setupToSend,
	urlProblem,
} from "@maxhq/shared/forge/host-setup";
import { type GitlabSignIn, gitlabSignIns, signInLines } from "@maxhq/shared/forge/sign-ins";
import { t as translate, useI18n } from "@maxhq/shared/i18n";
import { useNow } from "@maxhq/shared/lib/clock";
import { forgetNote } from "@maxhq/shared/settings/login-parts";
import { gitlabTargets, macDevice } from "@maxhq/shared/settings/logins";
import { listInWords, sentence } from "@maxhq/shared/status/format";
import type { ViewState } from "@maxhq/shared/view/replica";
import { deviceName } from "@maxhq/shared/view/select";
import { isLive } from "@maxhq/shared/workspaces/state";

import {
	ConfirmButton,
	ErrorCopy,
	FIELD,
	Label,
	PRIMARY,
	SECONDARY,
	Section,
	SEG,
	SEG_ITEM,
	StatusNote,
} from "./controls";
import { useOpenOnce } from "./github-sign-in";
import { DeviceTicks, SecretField, SendFooter, useSecretSend, useTicks } from "./login-parts";
import { Steps } from "./login-steps";
import type { Note } from "./result";

/** The host the form starts on, when no device is signed in to one yet. */
const FIRST_HOST = "gitlab.com";

/** The most a CA certificate file may hold, in bytes. */
const MAX_CA_BYTES = 64 * 1024;

/** What a PEM certificate starts with. */
const PEM = "-----BEGIN CERTIFICATE-----";

const LINK = "text-xs text-primary hover:underline";

/** The page's headings and labels, for the settings search and the guide. */
export const GITLAB_LOGIN_TERMS: readonly string[] = [
	"Sign in to a GitLab",
	"Host",
	"Where GitLab is",
	"Device flow",
	"Token",
	"Client ID",
	"Read only",
	"CA certificate",
	"Choose file",
	"Reset to default",
	"Devices to sign in",
	"Sign in",
	"Hosts",
	"Forget",
];

/** How a sign-in goes: through your application's device flow, or a token. */
type Way = "device_flow" | "token";

/** The hosts the devices are signed in to, with gitlab.com first while none is. */
const knownHosts = (view: ViewState): string[] => {
	const hosts = [...new Set(gitlabSignIns(view).map((signIn) => signIn.host))];
	return hosts.length > 0 ? hosts : [FIRST_HOST];
};

/** One device's sign-in to a host, with Forget unless it's glab's. */
const SignInRow = ({ signIn, live }: { signIn: GitlabSignIn; live: boolean }) => {
	useI18n();
	const { source } = useServices();
	const view = useView((s) => s.view);
	const [note, setNote] = useState<Note | null>(null);
	const name = deviceName(view, signIn.device);
	const forget = async () => {
		setNote({ text: translate("Forgetting"), error: false });
		try {
			setNote(
				forgetNote(await source.forgetForgeSignIn(signIn.device, "gitlab", signIn.host))
			);
		} catch (error) {
			console.warn(translate("Couldn't forget the sign-in"), error);
			setNote({ text: translate("Couldn't reach the device. Try again."), error: true });
		}
	};
	return (
		<div
			role="group"
			aria-label={translate("On {{deviceName}}", { deviceName: name })}
			className="flex items-start gap-4 border-t border-sidebar-border px-4 py-3 first:border-t-0"
		>
			<div className="flex min-w-0 flex-1 flex-col gap-0.5">
				<span className="selectable text-[12.5px] text-foreground">{name}</span>
				{signInLines(signIn).map((line) => (
					<span key={line} className="selectable text-xs text-muted-foreground">
						{line}
					</span>
				))}
				{signIn.problem ? (
					<span className="text-xs text-status-error-text">
						<span className="selectable">{`${sentence(signIn.problem)}.`}</span>
						<ErrorCopy text={signIn.problem} />
					</span>
				) : null}
			</div>
			<div className="flex shrink-0 items-center gap-2.5">
				<StatusNote note={note} />
				{signIn.method === "glab" ? (
					<span className="text-xs text-muted-foreground">
						{translate("glab signs out with glab auth logout")}
					</span>
				) : (
					<ConfirmButton
						label={translate("Forget")}
						question={translate("Forget the sign-in to {{host}} on {{name}}?", {
							host: signIn.host,
							name,
						})}
						confirm={translate("Forget")}
						disabled={!live}
						onConfirm={() => void forget()}
					/>
				)}
			</div>
		</div>
	);
};

/** The hosts the devices are signed in to, each with its devices. */
const Hosts = ({ onSignIn }: { onSignIn: (host: string) => void }) => {
	useI18n();
	const view = useView((s) => s.view);
	const now = useNow(5000);
	const signIns = gitlabSignIns(view);
	const hosts = [...new Set(signIns.map((signIn) => signIn.host))];
	if (hosts.length === 0) {
		return (
			<Section title={translate("Hosts")} hint={translate("Forget deletes the sign-in")}>
				<p className="px-4 py-3 text-xs text-muted-foreground">
					{translate("No device is signed in to a GitLab yet.")}
				</p>
			</Section>
		);
	}
	return (
		<>
			{hosts.map((host) => (
				<Section
					key={host}
					title={host}
					label={translate("Signed in to {{host}}", { host })}
					hint={
						<button type="button" className={LINK} onClick={() => onSignIn(host)}>
							{translate("Sign in another device")}
						</button>
					}
				>
					{signIns
						.filter((signIn) => signIn.host === host)
						.map((signIn) => (
							<SignInRow
								key={signIn.credential}
								signIn={signIn}
								live={isLive(view, signIn.device, now)}
							/>
						))}
				</Section>
			))}
		</>
	);
};

/**
 * The CA certificate a host's TLS chains to: the system's own roots until
 * you choose a file, whose PEM the form keeps until it signs in.
 */
const CaCertificate = ({
	caCert,
	onChange,
}: {
	caCert: string | null;
	onChange: (caCert: string | null) => void;
}) => {
	useI18n();
	const input = useRef<HTMLInputElement>(null);
	const [wrong, setWrong] = useState<string | null>(null);
	const read = async (event: ChangeEvent<HTMLInputElement>) => {
		const file = event.target.files?.[0];
		event.target.value = "";
		if (!file) return;
		if (file.size > MAX_CA_BYTES) {
			setWrong(translate("That file is too big for a CA certificate."));
			return;
		}
		const text = await file.text();
		if (!text.includes(PEM)) {
			setWrong(translate("That file holds no PEM certificate."));
			return;
		}
		setWrong(null);
		onChange(text);
	};
	return (
		<div className="flex flex-col gap-1.5">
			<Label>{translate("CA certificate")}</Label>
			<div className="flex items-center gap-2.5">
				<span className="min-w-0 flex-1 text-xs text-muted-foreground">
					{caCert
						? translate("A certificate of your own, besides the system's roots")
						: translate("The system's own roots")}
				</span>
				{caCert ? (
					<button type="button" className={SECONDARY} onClick={() => onChange(null)}>
						{translate("Remove")}
					</button>
				) : null}
				<button type="button" className={SECONDARY} onClick={() => input.current?.click()}>
					{caCert ? translate("Choose another") : translate("Choose file")}
				</button>
				<input
					ref={input}
					type="file"
					accept=".pem,.crt,.cer"
					aria-label={translate("CA certificate file")}
					className="hidden"
					onChange={(event) => void read(event)}
				/>
			</div>
			{wrong ? (
				<span role="alert" className="text-[11.5px] text-status-error-text">
					{wrong}
				</span>
			) : (
				<span className="text-[11.5px] text-muted-foreground">
					{translate(
						"Only for a GitLab whose certificate chains to a CA of your own. Each device keeps it with its sign-in."
					)}
				</span>
			)}
		</div>
	);
};

/** The device flow as it goes: the code to enter, why it stopped, or who's signed in. */
const DeviceFlow = ({
	flow,
	view,
}: {
	flow: ReturnType<typeof useGitlabSignIn>;
	view: ViewState;
}) => {
	useI18n();
	const { state, next, host } = flow;
	const waiting = state.state === "waiting" ? state : null;
	useOpenOnce(waiting);
	const later =
		next.length > 0
			? translate("Then {{names}}, each with a code of its own.", {
					names: listInWords(next.map((device) => deviceName(view, device))),
				})
			: null;

	if (waiting) {
		return (
			<div className="flex flex-col gap-3">
				<span className="text-[12.5px] text-foreground">
					{translate("Enter this code on {{host}} for {{name}}, then click Authorize.", {
						host: host ?? "",
						name: deviceName(view, waiting.device),
					})}
				</span>
				<div className="flex items-center gap-3">
					<span className="selectable font-mono text-[24px] font-[650] tracking-[0.12em] text-foreground-strong">
						{waiting.userCode}
					</span>
					<CopyButton text={waiting.userCode} className={SECONDARY} />
				</div>
				<div className="flex items-center gap-3">
					<span role="status" className="min-w-0 flex-1 text-xs text-muted-foreground">
						{translate("Waiting for GitLab. If its page didn't open,")}{" "}
						<a
							href={waiting.verificationUri}
							target="_blank"
							rel="noreferrer"
							className={LINK}
						>
							{translate("open it here")}
						</a>
						.
						<CopyIcon
							text={waiting.verificationUri}
							label={translate("Copy URL")}
							className="-my-1 ml-1 size-[18px]"
						/>
						{later ? <span className="block">{later}</span> : null}
					</span>
					<button type="button" className={SECONDARY} onClick={() => void flow.cancel()}>
						{translate("Cancel")}
					</button>
				</div>
			</div>
		);
	}
	if (state.state === "starting") {
		return (
			<StatusNote
				note={{
					text: translate("Asking {{deviceName}} for a code", {
						deviceName: deviceName(view, state.device),
					}),
					error: false,
				}}
			/>
		);
	}
	if (state.state === "done") {
		return (
			<div className="flex items-center gap-3">
				<span role="status" className="min-w-0 flex-1 text-xs text-status-ready-text">
					{translate("Signed in to {{host}} on {{names}}.", {
						host: host ?? "",
						names: listInWords(state.devices.map((device) => deviceName(view, device))),
					})}
				</span>
				<button type="button" className={SECONDARY} onClick={() => void flow.cancel()}>
					{translate("Done")}
				</button>
			</div>
		);
	}
	if (state.state === "expired" || state.state === "failed") {
		return (
			<div className="flex items-center gap-3">
				<span role="alert" className="min-w-0 flex-1 text-xs text-status-error-text">
					<span className="selectable">
						{state.state === "expired"
							? translate("The code for {{name}} ran out.", {
									name: deviceName(view, state.device),
								})
							: `${deviceName(view, state.device)}: ${sentence(state.reason)}.`}
					</span>
					{later ? <span className="block text-muted-foreground">{later}</span> : null}
				</span>
				<button type="button" className={SECONDARY} onClick={() => void flow.cancel()}>
					{translate("Cancel")}
				</button>
				<button type="button" className={PRIMARY} onClick={() => void flow.retry()}>
					{translate("Try again")}
				</button>
			</div>
		);
	}
	return null;
};

/** The form that signs devices in to a host. */
const SignInForm = ({
	host,
	onHost,
	device,
}: {
	host: string;
	onHost: (host: string) => void;
	/** The device the page opened for, which starts ticked alone. */
	device?: DeviceId;
}) => {
	useI18n();
	const { source } = useServices();
	const view = useView((s) => s.view);
	const now = useNow(5000);
	const targets = gitlabTargets(view, now);
	const [ticked, setTicked] = useTicks(targets, device ?? macDevice(view) ?? undefined);
	const [way, setWay] = useState<Way>("device_flow");
	// What you changed of a host's setup, until you pick another host.
	const [edited, setEdited] = useState<{ host: string; setup: HostSetup } | null>(null);
	const flow = useGitlabSignIn(source, view);

	const named = hostOf(host);
	const setup =
		named !== null && edited?.host === named ? edited.setup : hostSetupOf(view, named ?? host);
	const change = (part: Partial<HostSetup>) =>
		named !== null && setEdited({ host: named, setup: { ...setup, ...part } });
	const wrongHost = host.trim() === "" ? null : hostProblem(host);
	const wrongUrl = named === null ? null : urlProblem(named, setup.url);
	const wrongClient = setup.clientId.trim() === "" ? null : clientIdProblem(setup.clientId);
	const devices = [...ticked];
	const fieldsReady = named !== null && wrongUrl === null && devices.length > 0;
	const running = flow.state.state !== "idle";

	const secret = useSecretSend({
		deliver: (to, token) =>
			named === null
				? Promise.resolve([])
				: Promise.all(
						to.map((one) =>
							source.setForgeToken(
								one,
								"gitlab",
								named,
								token,
								setupToSend(named, setup, false)
							)
						)
					),
		what: translate("GitLab token"),
		retry: translate("Couldn't send it. Try again."),
	});

	const signIn = () => {
		if (named === null || clientIdProblem(setup.clientId) !== null) return;
		void flow.begin(named, setupToSend(named, setup, true), devices);
	};

	return (
		<Section title={translate("Sign in to a GitLab")} hint={translate("Each device by itself")}>
			<form
				className="flex flex-col gap-4 px-4 py-3.5"
				onSubmit={(e) => {
					e.preventDefault();
					if (way === "token" && fieldsReady) void secret.send(devices);
				}}
			>
				<label className="flex flex-col gap-1.5">
					<Label>{translate("Host")}</Label>
					<input
						aria-label={translate("Host")}
						value={host}
						list="gitlab-hosts"
						onChange={(e) => onHost(e.target.value)}
						placeholder={FIRST_HOST}
						spellCheck={false}
						autoComplete="off"
						disabled={running}
						className={cn(FIELD, "w-[320px] font-mono text-xs")}
					/>
					<datalist id="gitlab-hosts">
						{knownHosts(view).map((known) => (
							<option key={known} value={known} />
						))}
					</datalist>
					{wrongHost ? (
						<span className="text-[11.5px] text-status-error-text">{wrongHost}</span>
					) : null}
				</label>

				<label className="flex flex-col gap-1.5">
					<Label>{translate("Where GitLab is")}</Label>
					<input
						aria-label={translate("Where GitLab is")}
						value={setup.url}
						onChange={(e) => change({ url: e.target.value })}
						spellCheck={false}
						autoComplete="off"
						disabled={named === null || running}
						className={cn(FIELD, "font-mono text-xs")}
					/>
					<span
						className={cn(
							"text-[11.5px]",
							wrongUrl ? "text-status-error-text" : "text-muted-foreground"
						)}
					>
						{wrongUrl ??
							translate(
								"Change it only for a GitLab installed under a path, such as https://example.com/gitlab."
							)}
					</span>
				</label>

				<div className="flex flex-col gap-1.5">
					<Label>{translate("Sign in with")}</Label>
					<div role="group" aria-label={translate("Sign in with")} className={SEG}>
						{(
							[
								["device_flow", translate("Device flow")],
								["token", translate("Token")],
							] as const
						).map(([value, label]) => (
							<button
								key={value}
								type="button"
								aria-pressed={way === value}
								className={SEG_ITEM}
								disabled={running}
								onClick={() => setWay(value)}
							>
								{label}
							</button>
						))}
					</div>
				</div>

				{way === "device_flow" ? (
					<label className="flex flex-col gap-1.5">
						<Label>{translate("Client ID")}</Label>
						<input
							aria-label={translate("Client ID")}
							value={setup.clientId}
							onChange={(e) => change({ clientId: e.target.value })}
							placeholder={translate("The Application ID of your OAuth application")}
							spellCheck={false}
							autoComplete="off"
							disabled={named === null || running}
							className={cn(FIELD, "font-mono text-xs")}
						/>
						<span
							className={cn(
								"text-[11.5px]",
								wrongClient ? "text-status-error-text" : "text-muted-foreground"
							)}
						>
							{wrongClient ??
								translate(
									"Each GitLab needs an application of its own. The steps above make one."
								)}
						</span>
					</label>
				) : (
					<SecretField
						field={secret.field}
						onTyped={secret.setTyped}
						label={translate("Token")}
						placeholder={translate("A personal access token with the api scope")}
					/>
				)}

				<div className="flex items-center gap-3">
					<div className="flex min-w-0 flex-1 flex-col gap-0.5">
						<span className="text-[12.5px] text-foreground">
							{translate("Read only")}
						</span>
						<span className="text-xs text-muted-foreground">
							{way === "device_flow"
								? translate(
										"Asks for read_api, so nothing merges or approves as you on this host."
									)
								: translate(
										"Nothing merges or approves as you on this host, whatever the token may do."
									)}
						</span>
					</div>
					<Switch
						aria-label={translate("Read only")}
						checked={setup.readOnly}
						disabled={named === null || running}
						onCheckedChange={(on) => change({ readOnly: on })}
					/>
				</div>

				<CaCertificate caCert={setup.caCert} onChange={(caCert) => change({ caCert })} />

				<div>
					<button
						type="button"
						className={SECONDARY}
						disabled={named === null || running || isDefaultHostSetup(named, setup)}
						onClick={() =>
							named !== null &&
							setEdited({ host: named, setup: hostSetupDefaults(named) })
						}
					>
						{translate("Reset to default")}
					</button>
				</div>

				<DeviceTicks
					targets={targets}
					ticked={ticked}
					onChange={setTicked}
					disabled={running}
					label={translate("Devices to sign in")}
					empty={translate(
						"MaxHQ doesn't know any device yet, so there's nowhere to sign in."
					)}
				/>

				{way === "token" ? (
					<SendFooter
						view={view}
						secret={secret}
						ready={fieldsReady}
						done={() => translate("Signed in to {{host}}.", { host: named ?? "" })}
					/>
				) : running ? (
					<DeviceFlow flow={flow} view={view} />
				) : (
					<div className="flex items-center justify-end gap-3">
						<button
							type="button"
							className={PRIMARY}
							disabled={!fieldsReady || clientIdProblem(setup.clientId) !== null}
							onClick={signIn}
						>
							{devices.length === 1
								? translate("Sign in on {{name}}", {
										name: deviceName(view, devices[0]!),
									})
								: translate("Sign in")}
						</button>
					</div>
				)}
			</form>
		</Section>
	);
};

/** The GitLab page. `device` starts ticked alone, as when it opened for that device. */
export const GitlabLogin = ({ device }: { device?: DeviceId }) => {
	useI18n();
	const view = useView((s) => s.view);
	const [host, setHost] = useState(() => knownHosts(view)[0] ?? FIRST_HOST);
	const form = useRef<HTMLDivElement>(null);
	return (
		<div className="flex flex-col gap-[18px]">
			<Steps login="gitlab" />
			<div ref={form}>
				<SignInForm host={host} onHost={setHost} device={device} />
			</div>
			<Hosts
				onSignIn={(picked) => {
					setHost(picked);
					form.current?.scrollIntoView?.({ block: "start", behavior: "smooth" });
				}}
			/>
		</div>
	);
};
