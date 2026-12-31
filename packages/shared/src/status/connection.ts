// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The connection dot from decision N-2. A device's dot comes from its link.
// An agent's dot is its device's, except that a connected device with an
// agent that doesn't run shows purple, and one whose idle CLI `maxd`
// stopped shows asleep. The hover names where the chain from this Mac
// stops, using the checks below. The chain starts at the network of the
// device the client runs on, where the client reads it, and shows only
// checks something runs. On a phone, a route to a device's network access
// has no SSH leg. While a try runs after one that failed, the row it runs
// in keeps saying why the last one failed and what to check.

import { t } from "../i18n";

import type {
	Agent,
	AgentLink,
	Device,
	DeviceLink,
	Network,
	NetworkState,
	Timestamp,
} from "../bindings";

import { type ClaimNames, heldConnection, heldLook } from "../ui/link-claim";

import type { Check, CheckId, CheckState, Fact, HoverCard } from "./card";
import { formatAgo, formatWhen, plural, sentence, tryText } from "./format";
import type { LocalNetworkAccess, PhoneNetwork } from "./phone-network";
import { failureHint, linkRoutes, networkAddress, networkRouteLabel } from "./routes";
import { wslHere, wslLabel } from "./wsl";

/** How the connection dot looks. */
export type ConnectionLook =
	"live" | "asleep" | "connecting" | "agent_down" | "unreachable" | "unknown";

/**
 * Worst first, for the second dot on a device row. Asleep is no trouble,
 * so it shows there only once every agent sleeps.
 */
const SEVERITY: Record<ConnectionLook, number> = {
	unreachable: 5,
	agent_down: 4,
	connecting: 3,
	unknown: 2,
	live: 1,
	asleep: 0,
};

/** The worst of several looks, or undefined when there are none. */
export const worstLook = (looks: readonly ConnectionLook[]): ConnectionLook | undefined =>
	looks.reduce<ConnectionLook | undefined>(
		(worst, look) => (worst === undefined || SEVERITY[look] > SEVERITY[worst] ? look : worst),
		undefined
	);

/** The words a screen reader hears for each look. */
export const CONNECTION_LABEL: Record<ConnectionLook, string> = {
	get live() {
		return t("Live");
	},
	get asleep() {
		return t("Asleep");
	},
	get connecting() {
		return t("Connecting");
	},
	get agent_down() {
		return t("Device up, agent not running");
	},
	get unreachable() {
		return t("Not reachable");
	},
	get unknown() {
		return t("Unknown");
	},
};

/** A connection dot and its hover. */
export type Connection = {
	/** How the dot looks. */
	readonly look: ConnectionLook;
	/** What the hover says. */
	readonly card: HoverCard;
};

/** What the connection helpers need to know about a device. */
export type LinkContext = {
	/** The client's connection to the device. */
	readonly link: DeviceLink;
	/** The device, once its `maxd` has answered. */
	readonly device?: Device;
	/** The network the route goes over, when there is one. */
	readonly network?: Network;
	/** The links for the hosts in `link.via`, nearest first, where the client has them. */
	readonly jumpHosts?: readonly DeviceLink[];
	/** Every agent on the device, sub-agents included. */
	readonly agents?: readonly Agent[];
	/** The names in the question the link waits on, while it's held. */
	readonly claimed?: ClaimNames;
	/**
	 * For a WSL distro on another Windows machine, that machine's name.
	 * See `wslMachine`.
	 */
	readonly machine?: string;
	/**
	 * On a phone, the network it's on, or null while it can't tell. Left
	 * out on a computer.
	 */
	readonly phoneNetwork?: PhoneNetwork | null;
	/**
	 * On a computer, whether its system says it's online. Left out where
	 * nothing reads it, which leaves the computer's network out of the
	 * chain rather than showing a check nobody runs.
	 */
	readonly computerOnline?: boolean;
	/**
	 * On a phone, whether iOS lets MaxHQ on the local network, where the
	 * page has asked. Left out reads as unknown.
	 */
	readonly localNetwork?: LocalNetworkAccess;
};

// A device is never asleep: only its agents are.
const lookOfLink = (link: DeviceLink): Exclude<ConnectionLook, "asleep"> => {
	switch (link.state.state) {
		case "connected":
			return "live";
		case "connecting":
			return "connecting";
		case "unreachable":
			return "unreachable";
		case "unknown":
			return "unknown";
	}
};

/**
 * How the client reaches a device, such as "SSH as dev@devbox" or
 * "Tailnet, 100.101.102.103" for a phone's route to its network access.
 */
export const routeText = (link: DeviceLink, machine?: string): string => {
	if (link.route.type === "local") return t("This Mac");
	if (link.route.type === "wsl") return wslLabel(link.route, machine ?? link.route.via);
	const address = networkAddress(link.route.host);
	return address === null
		? t("SSH as {{host}}", { host: link.route.host })
		: networkRouteLabel(address);
};

/** The phone's own network, the first check on a phone. */
const PHONE_NETWORK: Record<PhoneNetwork, { state: CheckState; detail: string }> = {
	wifi: {
		state: "passed",
		get detail() {
			return t("Online, on Wi-Fi");
		},
	},
	cellular: {
		state: "passed",
		get detail() {
			return t("Online, on cellular");
		},
	},
	none: {
		state: "failed",
		get detail() {
			return t("Offline. Connect this phone to Wi-Fi or cellular data");
		},
	},
};

const NETWORK_DETAIL: Record<NetworkState, { state: CheckState; detail: string; hint?: string }> = {
	up: {
		state: "passed",
		get detail() {
			return t("Running, signed in");
		},
	},
	starting: {
		state: "running",
		get detail() {
			return t("Starting up");
		},
	},
	off: {
		state: "failed",
		get detail() {
			return t("Tailscale is off on this Mac");
		},
		get hint() {
			return t("Open Tailscale and connect, then try again.");
		},
	},
	needs_login: {
		state: "failed",
		get detail() {
			return t("Tailscale wants you to log in again");
		},
		get hint() {
			return t("Open Tailscale and log in, then try again.");
		},
	},
	needs_approval: {
		state: "failed",
		get detail() {
			return t("An admin has to approve this Mac on the tailnet");
		},
	},
	not_running: {
		state: "failed",
		get detail() {
			return t("Tailscale isn't running on this Mac");
		},
		get hint() {
			return t("Start the Tailscale app, then try again.");
		},
	},
	unknown: {
		state: "unknown",
		get detail() {
			return t("Not checked yet");
		},
	},
};

const check = (
	id: CheckId,
	short: string,
	title: string,
	state: CheckState,
	detail: string
): Check => ({
	id,
	short,
	title,
	state,
	detail,
});

/** What a check with no reading of its own says once a later one passed. */
const IMPLIED: Record<CheckId, string> = {
	get net() {
		return t("Online");
	},
	get tailnet() {
		return t("Running");
	},
	get peer() {
		return t("Reachable");
	},
	get ssh() {
		return t("Connected");
	},
	get maxd() {
		return t("Answered");
	},
	get agents() {
		return t("Running");
	},
};

/**
 * The first check, on the network of the device the client runs on, or
 * null where nothing reads it. A phone reads its own and a computer what
 * its system says, though either can say it's offline a moment before a
 * connected link drops.
 */
const ownNetwork = (ctx: LinkContext, connected: boolean): Check | null => {
	const phone = ctx.phoneNetwork;
	if (phone === undefined) {
		if (ctx.computerOnline === undefined) return null;
		const offline = !ctx.computerOnline;
		return offline && !connected
			? check(
					"net",
					t("Net"),
					t("This Mac's network"),
					"failed",
					t("Offline. Connect this Mac to a network")
				)
			: check(
					"net",
					t("Net"),
					t("This Mac's network"),
					offline ? "unknown" : "passed",
					t("Online")
				);
	}
	const reading = phone === null || (phone === "none" && connected) ? null : PHONE_NETWORK[phone];
	return check(
		"net",
		t("Net"),
		t("This phone's network"),
		reading?.state ?? "unknown",
		reading?.detail ?? t("Not checked yet")
	);
};

/**
 * What to check after a phone's route to the device's network access
 * failed for `reason`, for every address the link dials, or null when
 * there's nothing to check.
 */
const directHint = (ctx: LinkContext, reason: string): string | null =>
	failureHint(
		ctx.link.name,
		linkRoutes(ctx.link).map((choice) => choice.route),
		reason,
		ctx.phoneNetwork,
		ctx.localNetwork
	);

/**
 * Why a phone's route to the device's network access failed, and what to
 * check.
 */
const directFailure = (
	ctx: LinkContext,
	reason: string,
	lastSeen: Timestamp | null,
	now: Timestamp
): string => {
	const more = [
		directHint(ctx, reason),
		lastSeen === null
			? null
			: t("Last worked at {{when}}.", { when: formatWhen(lastSeen, now) }),
	].filter((part) => part !== null);
	return more.length > 0 ? `${sentence(reason)}. ${more.join(" ")}` : sentence(reason);
};

/**
 * Why the try before this one failed, and on a route to network access
 * what to check, for the row a try runs in.
 */
const lastTry = (ctx: LinkContext, reason: string, direct: boolean): string => {
	const said = t("Last try: {{reason}}.", { reason: reason });
	const hint = direct ? directHint(ctx, reason) : null;
	return hint === null ? said : `${said} ${hint}`;
};

/**
 * The chain of checks from this Mac, or this phone, to the device's agents,
 * in the order they run. Each check runs only if the one above passed, so
 * everything after a failure reads "Not run". A check with no reading of
 * its own passed when a later one did.
 */
export const linkChecks = (ctx: LinkContext, now: Timestamp): Check[] => {
	const { link, device, network, agents = [] } = ctx;
	const name = link.name;
	const local = link.route.type === "local";
	// A distro on this PC is reached through `wsl.exe`, with no network
	// between, and one on another PC through SSH to that PC.
	const distroHere = wslHere(link.route);
	const host =
		link.route.type === "ssh"
			? link.route.host
			: link.route.type === "wsl"
				? (link.route.via ?? name)
				: name;
	// A phone's route to the device's network access dials its address
	// itself, with no SSH leg.
	const direct = networkAddress(host) !== null;
	const target = host.replace(/^wss:\/\//, "");
	const state = link.state;
	const checks: Check[] = [];

	const own = local || distroHere ? null : ownNetwork(ctx, state.state === "connected");
	if (own) checks.push(own);

	if (!local && link.network !== null) {
		const reading = network ? NETWORK_DETAIL[network.state] : NETWORK_DETAIL.unknown;
		const version =
			network?.state === "up" && network.kind.client_version
				? t("Running {{network_kind_client_version}}, signed in", {
						network_kind_client_version: network.kind.client_version,
					})
				: reading.detail;
		checks.push({
			...check("tailnet", t("Tailnet"), t("Tailscale on this Mac"), reading.state, version),
			...(reading.hint === undefined ? {} : { hint: reading.hint }),
		});

		const peer = link.peer;
		let peerState: CheckState = "unknown";
		let peerDetail = t("Not checked yet");
		if (peer?.online) {
			peerState = "passed";
			peerDetail =
				peer.path.type === "direct"
					? t("Online, direct at {{peer_path_address}}", {
							peer_path_address: peer.path.address,
						})
					: peer.path.type === "relayed"
						? t("Online, relayed through {{peer_path_region}}", {
								peer_path_region: peer.path.region,
							})
						: t("Online");
		} else if (peer) {
			peerState = "failed";
			peerDetail = peer.last_seen
				? t(
						"Offline since {{formatWhen_peer_last_seen__now}}. Tailscale says the peer is gone, so the checks below can't run",
						{ formatWhen_peer_last_seen__now: formatWhen(peer.last_seen, now) }
					)
				: t("Offline. Tailscale says the peer is gone, so the checks below can't run");
		}
		checks.push(
			check(
				"peer",
				t("Peer"),
				t("{{name}} on the tailnet", { name: name }),
				peerState,
				peerDetail
			)
		);
	}

	const connectedText = () =>
		direct
			? t("Connected to {{address}}", { address: target })
			: t("Connected as {{host}}", { host: host });
	let sshState: CheckState = "unknown";
	let sshDetail = t("Not checked yet");
	let sshHint: string | undefined;
	let maxdState: CheckState = "unknown";
	let maxdDetail = t("Not checked yet");
	switch (state.state) {
		case "connected":
			sshState = "passed";
			sshDetail = connectedText();
			maxdState = "passed";
			maxdDetail = device
				? t("Answered, maxd {{device_maxd_version}}", {
						device_maxd_version: device.maxd_version,
					})
				: t("Answered");
			break;
		case "connecting":
			if (state.step === "dialing") {
				sshState = "running";
				sshDetail = direct
					? t("Connecting to {{address}}. {{attempt}}", {
							address: target,
							attempt: tryText(state.attempt),
						})
					: t("Connecting as {{host}}. {{attempt}}", {
							host: host,
							attempt: tryText(state.attempt),
						});
				if (state.last_failure) sshHint = lastTry(ctx, state.last_failure, direct);
				maxdState = "not_run";
				maxdDetail = t("Not run");
			} else if (state.step === "waiting_for_reboot") {
				sshState = "running";
				sshDetail = t("Waiting for {{name}} to come back from a restart", { name: name });
				maxdState = "not_run";
				maxdDetail = t("Not run");
			} else {
				sshState = "passed";
				sshDetail = connectedText();
				maxdState = "running";
				maxdDetail =
					state.step === "installing_maxd"
						? t("Installing maxd")
						: state.step === "waiting_for_approval"
							? t("Waiting for you to let this app in")
							: t("Saying hello to maxd");
			}
			break;
		case "unreachable":
			sshState = "failed";
			sshDetail = direct
				? directFailure(ctx, state.reason, state.last_seen, now)
				: state.last_seen
					? t("{{value1}}. Last worked at {{value2}} as {{value3}}", {
							value1: sentence(state.reason),
							value2: formatWhen(state.last_seen, now),
							value3: host,
						})
					: `${sentence(state.reason)}`;
			maxdState = "not_run";
			break;
		case "unknown":
			break;
	}
	if (local) {
		// The local route has no SSH leg, so its one check is maxd itself.
		const maxdLocal: CheckState = sshState === "failed" ? "failed" : maxdState;
		const detail =
			state.state === "unreachable"
				? sentence(state.reason)
				: state.state === "connected"
					? t("Answered on the local socket{{device______maxd___device_maxd_version}}", {
							device______maxd___device_maxd_version: device
								? t(", maxd {{value1}}", { value1: device.maxd_version })
								: "",
						})
					: maxdDetail;
		checks.push(check("maxd", "maxd", "maxd", maxdLocal, detail));
	} else {
		const [short, title] = direct
			? [t("Access"), t("Network access")]
			: distroHere
				? ["WSL", "WSL"]
				: ["SSH", "SSH"];
		const row = check("ssh", short, title, sshState, sshDetail);
		checks.push(sshHint === undefined ? row : { ...row, hint: sshHint });
		checks.push(check("maxd", "maxd", "maxd", maxdState, maxdDetail));
	}

	const top = agents.filter((a) => a.parent === null);
	const down = top.filter((a) => a.link.state === "down").length;
	const asleep = top.filter((a) => a.link.state === "live" && a.asleep === true).length;
	const live = top.filter((a) => a.link.state === "live").length - asleep;
	let agentsState: CheckState = "unknown";
	let agentsDetail =
		top.length > 0
			? t("Unknown. {{plural_top_length___agent}} last seen here", {
					plural_top_length___agent: plural(top.length, "agent"),
				})
			: t("Unknown");
	if (state.state === "connected") {
		agentsState = "passed";
		agentsDetail =
			top.length === 0
				? t("None running")
				: down > 0 || asleep > 0
					? [
							t("{{value1}} running", { value1: live }),
							...(asleep > 0 ? [t("{{value1}} asleep", { value1: asleep })] : []),
							...(down > 0 ? [t("{{down}} not running", { down: down })] : []),
						].join(", ")
					: t("{{value1}} running", { value1: plural(live, "agent") });
	}
	checks.push(check("agents", t("Agent"), t("Agents"), agentsState, agentsDetail));

	// A check with no reading passed if any later one did.
	for (let i = checks.length - 1, later = false; i >= 0; i--) {
		const c = checks[i]!;
		if (c.state === "passed") later = true;
		else if (c.state === "unknown" && later) {
			checks[i] = { ...c, state: "passed", detail: IMPLIED[c.id] };
		}
	}
	// Nothing after a failure runs.
	const failed = checks.findIndex((c) => c.state === "failed");
	if (failed >= 0) {
		for (let i = failed + 1; i < checks.length; i++) {
			const c = checks[i]!;
			checks[i] = {
				...c,
				state: c.id === "agents" ? "unknown" : "not_run",
				detail: c.id === "agents" ? c.detail : t("Not run"),
			};
		}
	}
	return checks;
};

/** A jump host in front of the device that isn't connected, if any. */
const brokenJumpHost = (ctx: LinkContext): DeviceLink | undefined =>
	ctx.jumpHosts?.find((j) => j.state.state === "unreachable" || j.state.state === "connecting");

/** The dot of a link no claim holds, sharing a broken jump host's problem. */
const openLinkLook = (ctx: LinkContext): Exclude<ConnectionLook, "asleep"> => {
	const look = lookOfLink(ctx.link);
	const jump = brokenJumpHost(ctx);
	if (jump && look === "unknown")
		return jump.state.state === "unreachable" ? "unreachable" : "connecting";
	return look;
};

/**
 * The device's dot alone, the same as {@link deviceConnection}'s. Lists that
 * redraw often use it and build the hover only when it opens, since the hover's
 * words and times cost far more than the dot.
 */
export const deviceLook = (ctx: LinkContext): ConnectionLook =>
	heldLook(ctx.link) ?? openLinkLook(ctx);

/**
 * The device's own dot and hover. A device behind a jump host that can't be
 * reached shares that host's problem.
 */
export const deviceConnection = (ctx: LinkContext, now: Timestamp): Connection => {
	const { link, device } = ctx;
	const held = heldConnection(link, ctx.claimed);
	if (held) return held;
	const name = link.name;
	const facts: Fact[] = [{ label: t("Route"), value: routeText(link, ctx.machine) }];
	if (link.via.length > 0) facts.push({ label: t("Through"), value: link.via.join(", ") });
	const jump = brokenJumpHost(ctx);
	const look = openLinkLook(ctx);
	const state = link.state;

	switch (look) {
		case "live": {
			if (link.peer?.path.type === "direct")
				facts.push({
					label: t("Path"),
					value: t("Direct, {{link_peer_path_address}}", {
						link_peer_path_address: link.peer.path.address,
					}),
				});
			if (link.peer?.path.type === "relayed")
				facts.push({
					label: t("Path"),
					value: t("Relayed through {{link_peer_path_region}}", {
						link_peer_path_region: link.peer.path.region,
					}),
				});
			// OpenSSH only says how it agreed on the keys from 10.1 on.
			if (typeof link.post_quantum === "boolean")
				facts.push({
					label: t("Encryption"),
					value: link.post_quantum ? t("Post-quantum") : t("Standard"),
				});
			if (state.state === "connected")
				facts.push({ label: t("Since"), value: formatWhen(state.since, now) });
			return {
				look,
				card: {
					title: t("Connected to {{name}}", { name: name }),
					body: device
						? t("maxd {{value1}} answers.", { value1: device.maxd_version })
						: t("maxd answers."),
					facts,
				},
			};
		}
		case "connecting": {
			const checks = linkChecks(ctx, now);
			if (state.state !== "connecting") {
				return {
					look,
					card: {
						title: t("Waiting for {{jump__name____name}}", {
							jump__name____name: jump?.name ?? name,
						}),
						body: t(
							"{{name}} is reached through {{jump__name_____a_jump_host}}, which is still connecting.",
							{
								name: name,
								jump__name_____a_jump_host: jump?.name ?? t("a jump host"),
							}
						),
						facts,
					},
				};
			}
			const title =
				state.step === "installing_maxd"
					? t("Installing maxd on {{name}}", { name: name })
					: state.step === "handshake"
						? t("Connecting to maxd on {{name}}", { name: name })
						: state.step === "waiting_for_reboot"
							? t("Waiting for {{name}} to restart", { name: name })
							: state.step === "waiting_for_approval"
								? t("Waiting for approval on {{name}}", { name: name })
								: state.attempt > 1
									? t("Reconnecting to {{name}}", { name: name })
									: t("Connecting to {{name}}", { name: name });
			const body =
				state.step === "waiting_for_reboot"
					? t("{{name}} is restarting. MaxHQ connects again once it's back.", {
							name: name,
						})
					: state.step === "waiting_for_approval"
						? t(
								"{{name}} doesn't know this app's key yet. Allow it from the card on another device where MaxHQ is open, and this one connects.",
								{ name: name }
							)
						: `${tryText(state.attempt)}.`;
			return {
				look,
				card: {
					title,
					body,
					facts,
					checks,
					foot:
						state.step === "waiting_for_reboot"
							? undefined
							: t("Agents on {{name}} keep running meanwhile", { name: name }),
				},
			};
		}
		case "unreachable": {
			let body: string;
			if (state.state === "unreachable") {
				const seen = state.last_seen
					? t(
							" Last reachable at {{formatWhen_state_last_seen__now}}, {{formatAgo_state_last_seen__now}}.",
							{
								formatWhen_state_last_seen__now: formatWhen(state.last_seen, now),
								formatAgo_state_last_seen__now: formatAgo(state.last_seen, now),
							}
						)
					: t(" Never reached yet.");
				body = `${sentence(state.reason)}.${seen}`;
			} else {
				body = t(
					"{{name}} is reached through {{jump__name_____a_jump_host}}, which isn't reachable.",
					{ name: name, jump__name_____a_jump_host: jump?.name ?? t("a jump host") }
				);
			}
			if (jump && state.state === "unreachable") {
				body += t(" It's reached through {{jump_name}}, which isn't reachable either.", {
					jump_name: jump.name,
				});
			}
			return {
				look,
				card: {
					title: t("Can't reach {{name}}", { name: name }),
					body,
					facts,
					foot: t("MaxHQ keeps trying in the background"),
				},
			};
		}
		case "agent_down":
		case "unknown":
			return {
				look: "unknown",
				card: {
					title: t("Not checked yet"),
					body: t("MaxHQ hasn't reached {{name}} yet, which isn't the same as offline.", {
						name: name,
					}),
					facts,
				},
			};
	}
};

const agentLinkLook = (link: AgentLink): ConnectionLook =>
	link.state === "live" ? "live" : link.state === "down" ? "agent_down" : "unknown";

/** The agent's own part of its dot, once its device is connected. */
const agentLook = (agent: Agent): ConnectionLook =>
	agent.link.state === "live" && agent.asleep ? "asleep" : agentLinkLook(agent.link);

/**
 * The agent's dot alone, the same as {@link agentConnection}'s, for lists that
 * redraw often. See {@link deviceLook}.
 */
export const agentConnectionLook = (agent: Agent, ctx: LinkContext | undefined): ConnectionLook => {
	if (!ctx) return "unknown";
	const device = deviceLook(ctx);
	return device === "live" ? agentLook(agent) : device;
};

/** The agent's dot and hover, from its device's link and its own. */
export const agentConnection = (
	agent: Agent,
	ctx: LinkContext | undefined,
	now: Timestamp
): Connection => {
	if (!ctx) {
		return {
			look: "unknown",
			card: {
				title: t("Device not known yet"),
				body: t("MaxHQ hasn't matched this agent's workspace to a device it connects to."),
				facts: [],
			},
		};
	}
	const device = deviceConnection(ctx, now);
	if (device.look !== "live") return device;

	const name = ctx.link.name;
	const look = agentLook(agent);
	const facts: Fact[] = [
		{ label: t("Device"), value: name },
		...device.card.facts.filter((f) => f.label !== "Since"),
	];
	if (agent.pid !== null) facts.push({ label: t("Process"), value: String(agent.pid) });
	switch (agent.link.state) {
		case "live":
			return look === "asleep"
				? {
						look,
						card: {
							title: t("Asleep"),
							body: t(
								"{{name}} stopped this agent's CLI after it sat idle. Your next message starts it again, with nothing lost.",
								{ name: name }
							),
							facts,
						},
					}
				: {
						look,
						card: {
							title: t("Live"),
							body: t("{{name}} answers and the agent runs.", { name: name }),
							facts,
						},
					};
		case "down": {
			const when = agent.link.since
				? t(" at {{value1}}", { value1: formatWhen(agent.link.since, now) })
				: "";
			return {
				look,
				card: {
					title: t("Agent not running"),
					body: t(
						"{{name}} answers, but the agent doesn't run. {{sentence_agent_link_reason}}{{when}}.",
						{
							name: name,
							sentence_agent_link_reason: sentence(agent.link.reason),
							when: when,
						}
					),
					facts,
				},
			};
		}
		case "unknown":
			return {
				look,
				card: {
					title: t("Agent state unknown"),
					body: t("{{name}} answers, but maxd can't tell yet whether the agent runs.", {
						name: name,
					}),
					facts,
				},
			};
	}
};
