// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The GitLab page on the phone. Each device signs in to each GitLab host
// by itself, so the page lists the hosts devices are signed in to, each
// device with who it signs in as, how, and Forget. Under them the phone
// signs devices in through your OAuth application's device flow: the
// host, its address and client ID, read only or not, and the devices to
// tick, which then sign in one after the other, each showing its own code
// with a way to open the host's page. A token you made and a CA
// certificate of your own go in from the Mac, which keeps pasting secrets
// and picking files off the phone.

import { formatList, useI18n } from "@maxhq/shared/i18n";

import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import type { DeviceId } from "@maxhq/shared/bindings";
import { failureOf } from "@maxhq/shared/data/failure";
import { type GitlabSignInState, useGitlabSignIn } from "@maxhq/shared/forge/gitlab-sign-in";
import {
	clientIdProblem,
	type HostSetup,
	hostOf,
	hostProblem,
	hostSetupDefaults,
	hostSetupOf,
	isDefaultHostSetup,
	setupToSend,
	urlProblem,
} from "@maxhq/shared/forge/host-setup";
import {
	type GitlabSignIn,
	gitlabHosts,
	gitlabSignIns,
	signInLines,
} from "@maxhq/shared/forge/sign-ins";
import { useNow } from "@maxhq/shared/lib/clock";
import { gitlabTargets, usable } from "@maxhq/shared/settings/logins";
import { sentence } from "@maxhq/shared/status/format";
import type { ViewState } from "@maxhq/shared/view/replica";
import { deviceName } from "@maxhq/shared/view/select";
import { isLive } from "@maxhq/shared/workspaces/state";

import { useServices, useView } from "../../services";
import { color, font, size } from "../../theme";
import { Button } from "../../ui/Button";
import { Card } from "../../ui/Card";
import { confirm } from "../../ui/choose";
import { Toggle } from "../../ui/Toggle";
import { Buttons, CardBody, CopyTextButton, Muted, type Note, NoteLine } from "../devices/section";
import { tc } from "../macs/wording";
import { NeedsSwitch, useLetsEach } from "../phone/everything";
import { DeviceTicks, openPage, StepNote, StepsCard, TextRow, useGated } from "./login-parts";

/** The host a new sign-in starts on: one a device is signed in to, else gitlab.com. */
const firstHost = (hosts: readonly { readonly host: string }[]): string =>
	hosts[0]?.host ?? "gitlab.com";

/** Forgets one device's sign-in to a host, after asking. glab's own login stays. */
const ForgetSignIn = ({
	signIn,
	live,
	lets,
}: {
	signIn: GitlabSignIn;
	live: boolean;
	lets: boolean;
}) => {
	const { t } = useI18n();
	const { source } = useServices();
	const view = useView((s) => s.view);
	const [note, setNote] = useState<Note | null>(null);
	const name = deviceName(view, signIn.device);
	const forget = async () => {
		setNote({ text: t("Forgetting"), error: false });
		try {
			const failure = failureOf(
				await source.forgetForgeSignIn(signIn.device, "gitlab", signIn.host)
			);
			setNote(failure ? { text: `${sentence(failure)}.`, error: true } : null);
		} catch (error) {
			console.warn("Couldn't forget the GitLab sign-in", error);
			setNote({ text: t("Couldn't reach the device. Try again."), error: true });
		}
	};
	return (
		<>
			<Button
				label={t("Forget")}
				tone="danger"
				small
				disabled={!live || !lets}
				onPress={() =>
					confirm(
						{
							title: t("Forget the sign-in to {{host}} on {{name}}?", {
								host: signIn.host,
								name,
							}),
							detail: t(
								"The device deletes its token for {{host}}. To revoke it on GitLab too, use Authorized applications in your GitLab user settings.",
								{ host: signIn.host }
							),
						},
						t("Forget"),
						() => void forget()
					)
				}
			/>
			<NoteLine note={note} />
		</>
	);
};

/** The devices signed in to one host, each with Forget, and a way to sign in another. */
const HostCard = ({
	host,
	signIns,
	onSignInAnother,
}: {
	host: string;
	signIns: readonly GitlabSignIn[];
	onSignInAnother: () => void;
}) => {
	const { t } = useI18n();
	const view = useView((s) => s.view);
	const now = useNow(5000);
	const lets = useLetsEach();
	const url = signIns[0]?.url;
	const off = signIns.some((signIn) => signIn.method !== "glab" && !lets(signIn.device));
	return (
		<Card title={host} note={url && url !== `https://${host}` ? url : undefined}>
			{signIns.map((signIn, i) => {
				const name = deviceName(view, signIn.device);
				return (
					<CardBody key={signIn.credential} first={i === 0}>
						<View accessibilityLabel={t("On {{deviceName}}", { deviceName: name })}>
							<Text style={styles.name}>{name}</Text>
							{signInLines(signIn).map((line) => (
								<Text key={line} style={styles.meta}>
									{line}
								</Text>
							))}
							{signIn.problem ? (
								<Text style={[styles.meta, styles.error]}>
									{`${sentence(signIn.problem)}.`}
								</Text>
							) : null}
						</View>
						{signIn.method === "glab" ? (
							<StepNote
								text={t(
									"Sign glab out with `glab auth logout --hostname {{host}}` on {{name}}.",
									{ host, name }
								)}
							/>
						) : (
							<Buttons>
								<ForgetSignIn
									signIn={signIn}
									live={isLive(view, signIn.device, now)}
									lets={lets(signIn.device)}
								/>
							</Buttons>
						)}
					</CardBody>
				);
			})}
			<CardBody>
				<Buttons>
					<Button
						label={t("Sign in another device")}
						tone="link"
						small
						onPress={onSignInAnother}
					/>
				</Buttons>
				{off ? <NeedsSwitch /> : null}
			</CardBody>
		</Card>
	);
};

/**
 * How a sign-in goes: the code the current device waits on, with the
 * devices after it, or how the run ended.
 */
const Progress = ({
	state,
	host,
	next,
	onAgain,
	onClose,
}: {
	state: GitlabSignInState;
	host: string;
	next: readonly DeviceId[];
	onAgain: () => void;
	onClose: () => void;
}) => {
	const { t } = useI18n();
	const view = useView((s) => s.view);
	const nameOf = (device: DeviceId) => deviceName(view, device);
	switch (state.state) {
		case "idle":
			return null;
		case "starting":
			return (
				<NoteLine
					note={{
						text: t("Asking {{deviceName}} for a code", {
							deviceName: nameOf(state.device),
						}),
						error: false,
					}}
				/>
			);
		case "waiting":
			return (
				<View style={styles.progress}>
					<Text style={styles.title}>{nameOf(state.device)}</Text>
					<Text style={styles.body}>
						{t("Enter this code on {{host}}, then press Authorize.", { host })}
					</Text>
					<View style={styles.codeRow}>
						<Text selectable style={styles.code}>
							{state.userCode}
						</Text>
						<CopyTextButton label={t("Copy")} text={state.userCode} />
					</View>
					<Text accessibilityLiveRegion="polite" style={styles.meta}>
						{t("Waiting for you to sign in")}
					</Text>
					{next.length > 0 ? (
						<Text style={styles.meta}>
							{t("Then {{names}}, each with a code of its own.", {
								names: formatList(next.map(nameOf)),
							})}
						</Text>
					) : null}
					<Buttons>
						<Button
							label={t("Open the sign-in page")}
							tone="primary"
							small
							onPress={() => openPage(state.verificationUri)}
						/>
						<CopyTextButton label={t("Copy URL")} text={state.verificationUri} />
						<Button label={t("Cancel")} small onPress={onClose} />
					</Buttons>
				</View>
			);
		case "done":
			return (
				<View style={styles.progress}>
					<Text accessibilityLiveRegion="polite" style={[styles.body, styles.ready]}>
						{t("{{names}} signed in to {{host}}.", {
							names: formatList(state.devices.map(nameOf)),
							host,
						})}
					</Text>
					<Buttons>
						<Button label={t("Done")} small onPress={onClose} />
					</Buttons>
				</View>
			);
		case "expired":
		case "failed":
			return (
				<View style={styles.progress}>
					<Text style={[styles.body, styles.error]} accessibilityRole="alert">
						{state.state === "expired"
							? t("The code for {{name}} ran out.", { name: nameOf(state.device) })
							: `${nameOf(state.device)}: ${sentence(state.reason)}.`}
					</Text>
					<Buttons>
						<Button label={t("Try again")} tone="primary" small onPress={onAgain} />
						<Button label={t("Cancel")} small onPress={onClose} />
					</Buttons>
				</View>
			);
	}
};

/** What the sign-in form holds: the host, its setup, and whether you changed the setup. */
type Form = { readonly host: string; readonly setup: HostSetup; readonly touched: boolean };

/** The form on `host`, its setup as a device already signed in to it there. */
const formOn = (view: ViewState, host: string): Form => ({
	host,
	setup: hostSetupOf(view, hostOf(host) ?? host),
	touched: false,
});

/**
 * The sign-in form: a host, where GitLab is there, your OAuth
 * application's client ID, read only or not, and the devices to sign in.
 */
const SignInCard = ({
	form,
	onForm,
	device,
}: {
	form: Form;
	onForm: (form: Form) => void;
	device?: DeviceId;
}) => {
	const { t } = useI18n();
	const { source } = useServices();
	const view = useView((s) => s.view);
	const now = useNow(5000);
	const { targets, someOff } = useGated(gitlabTargets(view, now));
	const flow = useGitlabSignIn(source, view);
	const { host, setup } = form;
	const lower = hostOf(host);
	const [ticked, setTicked] = useState<ReadonlySet<DeviceId>>(() => {
		const ready = targets.filter(usable).map((target) => target.device);
		if (device !== undefined && ready.includes(device)) return new Set([device]);
		return new Set(ready.length === 1 ? ready : []);
	});

	// The address, client ID and read only follow the host until you change one.
	const changeHost = (text: string) =>
		onForm(form.touched ? { ...form, host: text } : formOn(view, text));
	const edit = (change: Partial<HostSetup>) =>
		onForm({ ...form, setup: { ...setup, ...change }, touched: true });

	const problems = [
		hostProblem(host),
		lower ? urlProblem(lower, setup.url) : null,
		clientIdProblem(setup.clientId),
	].filter((problem): problem is string => problem !== null);
	const picked = targets.filter((target) => ticked.has(target.device) && usable(target));
	const running = flow.state.state === "starting" || flow.state.state === "waiting";

	const signIn = () => {
		if (!lower || problems.length > 0 || picked.length === 0) return;
		void flow.begin(
			lower,
			setupToSend(lower, setup, true),
			picked.map((target) => target.device)
		);
	};

	return (
		<Card title={t("Sign in")} note={t("Through your OAuth application, one code per device")}>
			<CardBody first>
				<TextRow
					label={t("Host")}
					value={host}
					placeholder="gitlab.com"
					onChange={changeHost}
				/>
				<TextRow
					label={t("Address")}
					value={setup.url}
					placeholder={hostSetupDefaults(lower ?? "gitlab.com").url}
					onChange={(url) => edit({ url })}
				/>
				<TextRow
					label={t("Client ID")}
					value={setup.clientId}
					placeholder={t("Your application's ID")}
					mono
					onChange={(clientId) => edit({ clientId })}
				/>
				<View style={styles.toggleRow}>
					<View style={styles.toggleText}>
						<Text style={styles.name}>{t("Read only")}</Text>
						<Text style={styles.meta}>
							{t(
								"Asks for read_api and read_user alone, so nothing merges or approves as you."
							)}
						</Text>
					</View>
					<Toggle
						label={t("Read only")}
						value={setup.readOnly}
						onChange={(readOnly) => edit({ readOnly })}
					/>
				</View>
				{problems.map((problem) => (
					<Text key={problem} style={styles.meta}>
						{problem}
					</Text>
				))}
				{lower && !isDefaultHostSetup(lower, setup) ? (
					<Buttons>
						<Button
							label={t("Reset to default")}
							tone="link"
							small
							onPress={() =>
								onForm({ host, setup: hostSetupDefaults(lower), touched: false })
							}
						/>
					</Buttons>
				) : null}
			</CardBody>
			<CardBody>
				<DeviceTicks
					targets={targets}
					ticked={ticked}
					onChange={setTicked}
					label={t("Devices to sign in")}
					empty={t("MaxHQ doesn't know a device yet.")}
				/>
				<Buttons>
					<Button
						label={
							picked.length === 1
								? t("Sign in on {{name}}", { name: picked[0]!.name })
								: t("Sign in")
						}
						tone="primary"
						disabled={!lower || problems.length > 0 || picked.length === 0 || running}
						onPress={signIn}
					/>
				</Buttons>
				{someOff ? <NeedsSwitch /> : null}
				<Muted>
					{tc(
						"To sign in with a token you made, or to trust a CA certificate of your own, use Settings on your Mac."
					)}
				</Muted>
			</CardBody>
			{flow.state.state === "idle" ? null : (
				<CardBody>
					<Progress
						state={flow.state}
						host={flow.host ?? lower ?? host}
						next={flow.next}
						onAgain={() => void flow.retry()}
						onClose={() => void flow.cancel()}
					/>
				</CardBody>
			)}
		</Card>
	);
};

/** The GitLab page. `device` ticks that device for a sign-in. */
export const GitlabLogin = ({ device }: { device?: DeviceId }) => {
	const { t } = useI18n();
	const view = useView((s) => s.view);
	const signIns = gitlabSignIns(view);
	const hosts = [...new Set(signIns.map((signIn) => signIn.host))];
	const [form, setForm] = useState<Form>(() => formOn(view, firstHost(gitlabHosts(view))));
	return (
		<>
			<StepsCard login="gitlab" />
			{hosts.length === 0 ? (
				<Card title={t("Signed in")}>
					<CardBody first>
						<Muted>{t("No device is signed in to a GitLab yet.")}</Muted>
					</CardBody>
				</Card>
			) : (
				hosts.map((one) => (
					<HostCard
						key={one}
						host={one}
						signIns={signIns.filter((signIn) => signIn.host === one)}
						onSignInAnother={() => setForm(formOn(view, one))}
					/>
				))
			)}
			<SignInCard form={form} onForm={setForm} device={device} />
		</>
	);
};

const styles = StyleSheet.create({
	name: { color: color.foreground, fontSize: size.body, fontWeight: "600" },
	title: { color: color.foreground, fontSize: size.body, fontWeight: "600" },
	body: { color: color.foreground, fontSize: size.small },
	meta: { color: color.mutedForeground, fontSize: size.meta, lineHeight: 18 },
	error: { color: color.errorText },
	ready: { color: color.readyText },
	progress: { gap: 8 },
	toggleRow: { flexDirection: "row", alignItems: "center", gap: 12 },
	toggleText: { flex: 1, gap: 2 },
	codeRow: { flexDirection: "row", alignItems: "center", gap: 12 },
	code: {
		fontFamily: font.mono,
		fontSize: 24,
		fontWeight: "600",
		letterSpacing: 2.5,
		color: color.foregroundStrong,
	},
});
