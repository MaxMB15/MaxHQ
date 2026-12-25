// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The commands a project keeps on a device: a row each with its name, the
// command, whether it keeps running and its key, in the order the Run menu
// shows them. Under them is what the files in the project's folder offer, and
// what its other devices keep. An offer shows the text it runs, and says when
// it can run more than that. Adding it only makes a row: nothing is kept or
// run before Save.

import { ChevronDown, ChevronUp, Plus, X } from "lucide-react";
import { useId } from "react";

import { useServices, useSteadyView } from "@/app/services";
import { IconButton } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { type Chord, chordFrom, chordHint, sameChord } from "@/keys/chord";
import { KeyConflicts, KeyRecorder } from "@/keys/recorder";
import { cn } from "@/lib/utils";
import { shortcutConflicts } from "@/raw-clipboard/conflicts";
import { useRawKeys, useUsualForms } from "@/raw-clipboard/prefs";
import type { DeviceId, FoundCommand, ProjectId } from "@maxhq/shared/bindings";
import { t as translate, useI18n } from "@maxhq/shared/i18n";
import { useNow } from "@maxhq/shared/lib/clock";
import {
	type CommandRow,
	type CommandsForm,
	useCommandsForm,
} from "@maxhq/shared/project-commands/form";
import { deviceName } from "@maxhq/shared/view/select";
import { isLive } from "@maxhq/shared/workspaces/state";

import { FIELD, PRIMARY, SECONDARY, Section, StatusNote } from "./controls";

/** The card's labels, for the settings search and the guide. */
export const PROJECT_COMMAND_TERMS: readonly string[] = [
	"Commands",
	"Name",
	"Command",
	"Keeps running",
	"Key",
	"Add a command",
	"Found for this project",
];

const SUB = "text-xs text-muted-foreground";
const MONO = "font-mono text-xs";

/** What keeps a typed command as you typed it. */
const PLAIN = {
	spellCheck: false,
	autoComplete: "off",
	autoCorrect: "off",
	autoCapitalize: "off",
} as const;

/** One command's row. */
const CommandFields = ({
	row,
	place,
	count,
	taken,
	off,
	form,
}: {
	row: CommandRow;
	place: number;
	count: number;
	/** What its key does already, which goes first. */
	taken: readonly string[];
	off: boolean;
	form: CommandsForm;
}) => {
	useI18n();
	const switchId = useId();
	const set = (change: Partial<Omit<CommandRow, "id">>) => form.change(row.id, change);
	const chord = chordFrom(row.key);
	const hint = chord ? chordHint(chord) : null;
	const name = row.name.trim() || translate("Command {{place}}", { place: place + 1 });
	return (
		<li
			aria-label={name}
			className="flex flex-col gap-2 border-t border-sidebar-border px-4 py-3"
		>
			<div className="flex items-center gap-2">
				<input
					aria-label={translate("Name of command {{place}}", { place: place + 1 })}
					value={row.name}
					onChange={(e) => set({ name: e.target.value })}
					placeholder={translate("Such as Test")}
					disabled={off}
					{...PLAIN}
					className={cn(FIELD, "w-[136px] shrink-0")}
				/>
				<input
					aria-label={translate("What {{name}} runs", { name })}
					value={row.command}
					onChange={(e) => set({ command: e.target.value })}
					placeholder={translate("Such as pnpm test")}
					disabled={off}
					{...PLAIN}
					className={cn(FIELD, MONO, "min-w-0 flex-1")}
				/>
				<span className="flex shrink-0 items-center">
					<IconButton
						icon={ChevronUp}
						label={translate("Move {{name}} up", { name })}
						disabled={off || place === 0}
						onClick={() => form.move(row.id, -1)}
					/>
					<IconButton
						icon={ChevronDown}
						label={translate("Move {{name}} down", { name })}
						disabled={off || place === count - 1}
						onClick={() => form.move(row.id, 1)}
					/>
					<IconButton
						icon={X}
						label={translate("Remove {{name}}", { name })}
						disabled={off}
						onClick={() => form.remove(row.id)}
					/>
				</span>
			</div>
			<div className="flex flex-wrap items-center gap-x-5 gap-y-2">
				<span className="flex items-center gap-2">
					<Switch
						id={switchId}
						aria-label={translate("{{name}} keeps running", { name })}
						checked={row.keeps_running}
						disabled={off}
						onCheckedChange={(on) => set({ keeps_running: on })}
					/>
					<label
						htmlFor={switchId}
						title={translate(
							"For a dev server or a watcher. The Run button shows its name while it runs."
						)}
						className={SUB}
					>
						{translate("Keeps running")}
					</label>
				</span>
				<span className="flex items-center gap-2">
					<span className={SUB}>{translate("Key")}</span>
					<KeyRecorder
						label={translate("Run {{name}}", { name })}
						hint={hint ?? translate("no key")}
						onRecord={(key) => set({ key })}
						onClear={() => set({ key: null })}
						className="inline-flex min-h-[26px] cursor-pointer items-center rounded-[6px] border border-input px-2 text-[11.5px] outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
					>
						{hint ? (
							<kbd className="font-mono text-foreground">{hint}</kbd>
						) : (
							<span className="text-muted-foreground">{translate("No key")}</span>
						)}
					</KeyRecorder>
				</span>
				<span className="text-xs">
					<KeyConflicts uses={taken} yields />
				</span>
			</div>
		</li>
	);
};

/** A command to add, with what it runs as the file has it. */
const OfferRow = ({
	offer: { command, from, runs, more },
	off,
	onAdd,
}: {
	offer: FoundCommand;
	off: boolean;
	onAdd: () => void;
}) => {
	useI18n();
	return (
		<li className="flex items-start gap-3">
			<span className="flex min-w-0 flex-1 flex-col gap-0.5">
				<span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
					<span className="text-[12.5px] text-foreground">{command.name}</span>
					<code className={cn(MONO, "selectable wrap-anywhere text-foreground")}>
						{command.command}
					</code>
					<span className="text-[11.5px] text-muted-foreground">
						{translate("from {{place}}", { place: from })}
					</span>
				</span>
				{runs === null ? null : (
					<pre
						className={cn(
							MONO,
							"selectable max-h-[120px] overflow-auto whitespace-pre-wrap text-muted-foreground wrap-anywhere"
						)}
					>
						{runs}
					</pre>
				)}
				{more ? (
					<span className="text-[11.5px] text-status-busy-text">
						{translate(
							"It can run more than this shows. Read {{file}} before you add it.",
							{
								file: from,
							}
						)}
					</span>
				) : null}
			</span>
			<button
				type="button"
				aria-label={translate("Add {{name}}: {{command}}", {
					name: command.name,
					command: command.command,
				})}
				className={cn(SECONDARY, "h-[26px] shrink-0 px-2.5 text-xs")}
				disabled={off}
				onClick={onAdd}
			>
				{translate("Add")}
			</button>
		</li>
	);
};

/** The card for one device, or nothing where the project is in no folder there. */
export const ProjectCommands = ({ project, device }: { project: ProjectId; device: DeviceId }) => {
	useI18n();
	const { source } = useServices();
	const view = useSteadyView();
	const now = useNow(5000);
	const raw = useRawKeys();
	const forms = useUsualForms();
	const live = isLive(view, device, now);
	const form = useCommandsForm(source, view, project, device, live);
	if (!form.shows) return null;
	const name = deviceName(view, device);
	const projectName = view.tables.project.get(project)?.name ?? project;
	const off = !live || !form.knows;

	// The app's own uses of a row's key, and the other rows that have it.
	const takenBy = (row: CommandRow): string[] => {
		const chord: Chord | null = chordFrom(row.key);
		if (!chord) return [];
		const others = form.rows.filter((other) => {
			const own = chordFrom(other.key);
			return other.id !== row.id && own !== null && sameChord(own, chord);
		});
		return [
			...shortcutConflicts(null, chord, raw, forms),
			...others.map((other) => other.name.trim() || other.command),
		];
	};

	return (
		<Section
			title={translate("Commands on {{name}}", { name })}
			label={translate("{{projectName}} commands on {{name}}", { projectName, name })}
			hint={
				live
					? translate("Kept on the device")
					: translate("Connect to {{name}} to change it", { name })
			}
		>
			<form
				onSubmit={(e) => {
					e.preventDefault();
					if (!off) void form.save();
				}}
			>
				<p className={cn(SUB, "px-4 pb-3")}>
					{form.knows
						? translate(
								"Run them from an agent's header, the command palette or with a key. Each runs as you in the agent's folder, as a command typed after ! does, and at most once in a folder. The agent doesn't see its output."
							)
						: translate("{{name}}'s maxd is too old for these. Update it first.", {
								name,
							})}
				</p>
				{form.rows.length > 0 ? (
					<ul aria-label={translate("Commands")}>
						{form.rows.map((row, place) => (
							<CommandFields
								key={row.id}
								row={row}
								place={place}
								count={form.rows.length}
								taken={takenBy(row)}
								off={off}
								form={form}
							/>
						))}
					</ul>
				) : null}
				{form.offers.length > 0 ? (
					<div className="flex flex-col gap-2.5 border-t border-sidebar-border bg-subpanel px-4 py-3">
						<div className="flex flex-col gap-0.5">
							<span className="text-[12.5px] text-foreground">
								{translate("Found for this project")}
							</span>
							<span className={SUB}>
								{translate(
									"From the files in its folder and your other devices. Read what one runs before you add it. None is kept or run until you save."
								)}
							</span>
						</div>
						<ul
							aria-label={translate("Found for this project")}
							className="flex flex-col gap-3"
						>
							{form.offers.map((offer) => (
								<OfferRow
									key={offer.command.command}
									offer={offer}
									off={off || form.full}
									onAdd={() => form.add(offer.command)}
								/>
							))}
						</ul>
					</div>
				) : null}
				<div className="flex items-center gap-3 border-t border-sidebar-border px-4 py-2.5">
					<button
						type="button"
						className={cn(SECONDARY, "gap-1.5")}
						disabled={off || form.full}
						onClick={() => form.add()}
					>
						<Plus aria-hidden size={12} strokeWidth={2.2} />
						{translate("Add a command")}
					</button>
					<span className="min-w-0 flex-1 text-right">
						<StatusNote note={form.note} />
					</span>
					<button
						type="submit"
						className={PRIMARY}
						disabled={off || !form.changed || form.busy}
					>
						{translate("Save")}
					</button>
				</div>
			</form>
		</Section>
	);
};
