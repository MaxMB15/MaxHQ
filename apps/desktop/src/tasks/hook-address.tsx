// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// How a device's webhooks are reached: only on the device, over Tailscale
// Funnel, or at an address of your own such as a tunnel. Funnel asks first,
// since maxd then changes the device's Funnel setup. Each hook keeps its
// token, so only the start of its URL changes.

import { useI18n } from "@maxhq/shared/i18n";

import { useState } from "react";

import { useServices } from "@/app/services";
import { Picker } from "@/new-agent/picker";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogBody,
	DialogClose,
	DialogFooter,
	DialogHeader,
} from "@/components/ui/dialog";
import { FIELD, Row, StatusNote } from "@/settings/controls";
import { failureOf, type Note } from "@/settings/result";
import { cn } from "@/lib/utils";
import type { DeviceTasks, HookAddress } from "@maxhq/shared/bindings";
import { ADDRESS_LABEL, addressOf, ownAddressHint } from "@maxhq/shared/tasks/format";

import { AddressNote } from "./hook-fields";

const KINDS = Object.entries(ADDRESS_LABEL).map(([value, label]) => ({ value, label }));

/** Asks before maxd adds its paths to the device's Funnel. */
const FunnelConfirm = ({
	device,
	open,
	onAnswer,
}: {
	device: string;
	open: boolean;
	onAnswer: (yes: boolean) => void;
}) => {
	const { t } = useI18n();
	return (
		<Dialog
			size="sm"
			open={open}
			onOpenChange={(next) => {
				if (!next) onAnswer(false);
			}}
		>
			<DialogBody>
				<DialogHeader
					title={t("Use Tailscale Funnel on {{device}}?", { device: device })}
					description={t(
						"maxd runs tailscale funnel on {{device}} to add one path under /maxhq for each webhook that's on, and removes each path when its webhook goes. It leaves the rest of the device's Funnel and Serve setup alone. Anyone with a webhook's URL can reach it from the internet.",
						{ device: device }
					)}
				/>
				<DialogFooter>
					<DialogClose>{t("Cancel")}</DialogClose>
					<Button tone="primary" onClick={() => onAnswer(true)}>
						{t("Use Funnel")}
					</Button>
				</DialogFooter>
			</DialogBody>
		</Dialog>
	);
};

/** A device's webhook address, with the picker that changes it. */
export const AddressRow = ({ reach, name }: { reach: DeviceTasks; name: string }) => {
	const { t } = useI18n();

	const { source } = useServices();
	const { funnel } = reach;
	const address = addressOf(reach);
	// The own address being typed, before it's sent.
	const [own, setOwn] = useState<string | null>(null);
	const [asking, setAsking] = useState(false);
	const [note, setNote] = useState<Note | null>(null);

	const send = async (next: HookAddress) => {
		setNote(null);
		try {
			const failure = failureOf(await source.setHookAddress(reach.device, next));
			if (failure) return setNote({ text: failure, error: true });
			setOwn(null);
		} catch (error) {
			console.warn("Couldn't change the webhook address", error);
			setNote({ text: t("Couldn't change the address. Try again."), error: true });
		}
	};

	const pick = (kind: string) => {
		setNote(null);
		setOwn(null);
		if (kind === "funnel") setAsking(true);
		else if (kind === "own") setOwn(address.kind === "own" ? address.base : "");
		else if (address.kind !== "local") void send({ kind: "local" });
	};

	return (
		<>
			<Row
				title={t("Webhook address")}
				sub={
					own === null ? (
						<AddressNote reach={reach} device={name} />
					) : (
						<span className="block">{ownAddressHint(reach.port)}</span>
					)
				}
			>
				<StatusNote note={note} />
				{address.kind === "funnel" && funnel.state === "needs_setup" && own === null ? (
					<Button onClick={() => void send({ kind: "funnel" })}>{t("Try again")}</Button>
				) : null}
				<Picker
					label={t("Reached")}
					value={own === null ? address.kind : "own"}
					options={KINDS}
					onChange={pick}
				/>
			</Row>
			{own === null ? null : (
				<form
					aria-label={t("Your own address")}
					className="flex items-center gap-2 px-4 pb-3"
					onSubmit={(e) => {
						e.preventDefault();
						void send({ kind: "own", base: own.trim() });
					}}
				>
					<input
						aria-label={t("Address")}
						value={own}
						onChange={(e) => setOwn(e.target.value)}
						placeholder="https://hooks.example.com"
						spellCheck={false}
						autoComplete="off"
						className={cn(FIELD, "min-w-0 flex-1 font-mono text-xs")}
					/>
					<Button onClick={() => setOwn(null)}>{t("Cancel")}</Button>
					<Button tone="primary" type="submit" disabled={own.trim() === ""}>
						{t("Use address")}
					</Button>
				</form>
			)}
			<FunnelConfirm
				device={name}
				open={asking}
				onAnswer={(yes) => {
					setAsking(false);
					if (yes) void send({ kind: "funnel" });
				}}
			/>
		</>
	);
};
