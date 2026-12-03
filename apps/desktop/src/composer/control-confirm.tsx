// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The confirm a send opens in the composer when the message's Control pills
// would give the agent you write to control it doesn't hold yet. It names
// what control lends and what each target can then be made to do, warns
// when the two would control each other, and lets you pick how long it
// lasts. With several targets, each has its own box. Return doesn't answer
// it, so a quick send can't give control by mistake; Escape keeps editing.

import { Repeat } from "lucide-react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";

import type { Agent, AgentId, ControlUntil, Permission } from "@maxhq/shared/bindings";
import { controlFacts, controlRisk } from "@maxhq/shared/agent-access/control";
import { holdsControl } from "@maxhq/shared/agent-access/grant";
import { modeRisk } from "@maxhq/shared/agent-access/reach-card";
import type { AgentRef } from "@maxhq/shared/pills/draft";
import { deviceName } from "@maxhq/shared/view/select";
import type { ViewState } from "@maxhq/shared/view/replica";
import { useView } from "@/app/services";
import { PrimaryButton, SecondaryButton } from "@/agent-view/items/card";
import { Checkbox } from "@/components/ui/checkbox";
import { SEG, SEG_ITEM } from "@/settings/controls";
import { t as translate, useI18n } from "@maxhq/shared/i18n";

/** How the confirm was answered. */
export type ControlAnswer =
	| { readonly type: "keep" }
	| { readonly type: "read" }
	| {
			readonly type: "allow";
			readonly until: ControlUntil;
			/** The targets ticked, which get control; the rest go as Read. */
			readonly agents: ReadonlySet<AgentId>;
	  };

/** What the confirm says about one target. */
type Target = {
	readonly agent: AgentId;
	readonly name: string;
	/** What control lends, and what a message can make it do where it runs. */
	readonly risk: string;
	/** The line when the target already controls the holder, else null. */
	readonly loop: string | null;
	/** The line when the two run on different devices, else null. */
	readonly across: string | null;
};

const targetOf = (
	view: ViewState,
	permissions: readonly Permission[],
	holder: Agent,
	holderName: string,
	ref: AgentRef
): Target => {
	const name = view.tables.agent.get(ref.agent)?.title || ref.title;
	const facts = controlFacts(view, holder.id, ref.agent);
	const where = facts.deviceName ?? deviceName(view, ref.device);
	const values = { holder: holderName, target: name };
	return {
		agent: ref.agent,
		name,
		risk: `${controlRisk(holderName, name)} ${modeRisk(name, where, facts.mode)}`,
		loop: holdsControl(view, permissions, ref.agent, holder.id)
			? translate(
					"{{target}} already controls {{holder}}, so they would control each other.",
					values
				)
			: null,
		across:
			facts.crossesDevices && facts.holderDevice !== null
				? translate("{{holder}} runs on {{device}}, so this reaches another device.", {
						holder: holderName,
						device: deviceName(view, facts.holderDevice),
					})
				: null,
	};
};

/** The confirm before a message gives `holder` control of `asks`. */
export const ControlConfirm = ({
	holder,
	asks,
	permissions,
	onAnswer,
}: {
	holder: Agent;
	asks: readonly AgentRef[];
	permissions: readonly Permission[];
	onAnswer: (answer: ControlAnswer) => void;
}) => {
	useI18n();
	const view = useView((state) => state.view);
	const [until, setUntil] = useState<ControlUntil>("revoked");
	const [ticked, setTicked] = useState<ReadonlySet<AgentId>>(
		() => new Set(asks.map((ref) => ref.agent))
	);
	const box = useRef<HTMLElement>(null);
	useEffect(() => box.current?.focus(), []);

	const holderName = holder.title || translate("This agent");
	const targets = asks.map((ref) => targetOf(view, permissions, holder, holderName, ref));
	const several = targets.length > 1;
	const [first] = targets;
	const title =
		first && !several
			? translate("Give {{holder}} control of {{target}}?", {
					holder: holderName,
					target: first.name,
				})
			: translate("Give {{holder}} control of {{count}} agents?", {
					holder: holderName,
					count: targets.length,
				});
	const tick = (agent: AgentId, on: boolean) =>
		setTicked((current) => {
			const next = new Set(current);
			if (on) next.add(agent);
			else next.delete(agent);
			return next;
		});

	const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
		// Return answers nothing here, so a quick send can't give control.
		if (event.key === "Enter") {
			event.preventDefault();
			event.stopPropagation();
		}
		if (event.key === "Escape") {
			event.preventDefault();
			event.stopPropagation();
			onAnswer({ type: "keep" });
		}
	};

	return (
		<section
			ref={box}
			aria-label={title}
			tabIndex={-1}
			onKeyDown={onKeyDown}
			className="mx-2 mb-2 flex flex-col gap-2.5 rounded-lg border border-status-busy/40 bg-status-busy/7 p-3 outline-none focus-visible:ring-2 focus-visible:ring-status-busy/30"
		>
			<h3 className="text-[13px] leading-5 font-semibold text-foreground-strong">{title}</h3>
			{targets.map((target) => (
				<div key={target.agent} className="flex items-start gap-2">
					{several ? (
						<Checkbox
							aria-label={translate("Give control of {{target}}", {
								target: target.name,
							})}
							checked={ticked.has(target.agent)}
							onCheckedChange={(on) => tick(target.agent, on)}
							className="mt-0.5"
						/>
					) : null}
					<div className="flex min-w-0 flex-col gap-1">
						{several ? (
							<span className="text-[12.5px] font-medium text-foreground">
								{target.name}
							</span>
						) : null}
						<p className="text-[12.5px] leading-normal text-foreground select-text">
							{target.risk}
						</p>
						{target.across ? (
							<p className="text-[11.5px] text-muted-foreground">{target.across}</p>
						) : null}
						{target.loop ? (
							<p className="flex items-start gap-1.5 text-[11.5px] font-medium text-status-busy-text">
								<Repeat
									size={12}
									strokeWidth={2}
									aria-hidden
									className="mt-0.5 shrink-0"
								/>
								<span>{target.loop}</span>
							</p>
						) : null}
					</div>
				</div>
			))}
			<div className="flex flex-wrap items-center gap-2">
				<span className="text-[11.5px] font-[550] text-secondary-foreground">
					{translate("Lasts")}
				</span>
				<span role="group" aria-label={translate("Lasts")} className={SEG}>
					<button
						type="button"
						aria-pressed={until === "revoked"}
						onClick={() => setUntil("revoked")}
						className={SEG_ITEM}
					>
						{translate("Until you take it back")}
					</button>
					<button
						type="button"
						aria-pressed={until === "reply_ends"}
						onClick={() => setUntil("reply_ends")}
						className={SEG_ITEM}
					>
						{translate("Until {{holder}} finishes this reply", { holder: holderName })}
					</button>
				</span>
			</div>
			<div className="flex flex-wrap items-center gap-1.5">
				<PrimaryButton
					hint={false}
					disabled={ticked.size === 0}
					onClick={() => onAnswer({ type: "allow", until, agents: ticked })}
				>
					{translate("Allow and send")}
				</PrimaryButton>
				<SecondaryButton onClick={() => onAnswer({ type: "read" })}>
					{translate("Send with Read only")}
				</SecondaryButton>
				<SecondaryButton keys="Escape" onClick={() => onAnswer({ type: "keep" })}>
					{translate("Keep editing")}
				</SecondaryButton>
			</div>
			<p className="text-[11px] text-muted-foreground">
				{translate(
					"Return doesn't answer this, so a quick send can't give control by mistake."
				)}
			</p>
		</section>
	);
};
