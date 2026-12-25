// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A pill field for what you type outside a message, such as a request to
// the dispatcher: text with a mark where each pill sits, and the pills. It
// takes no pull requests, as the desktop's answer field takes none where no
// agent's repo is near: `@` names the agents in the place, and a note only
// when the place has a project. One with files, as the dispatcher's, finds
// a project's files with `@` too, and names any project and note.

import { type RefObject, useMemo, useState } from "react";
import type { TextInputInstance } from "react-native";

import type { Agent, DeviceId } from "@maxhq/shared/bindings";
import { agentPillOf } from "@maxhq/shared/pills/agent-pill";
import { factsOfStaged, type Staging } from "@maxhq/shared/composer/staging";
import { type AnswerPlace, draftOf, type Typed, typedOf } from "@maxhq/shared/pills/answer";
import type { AgentRef, Segment } from "@maxhq/shared/pills/draft";
import { createGitPills } from "@maxhq/shared/pills/git-pills";
import type { TriggerKind } from "@maxhq/shared/pills/trigger";

import { useServices } from "../../services";
import { type PillField, usePillField } from "./PillField";

const PATHS: readonly TriggerKind[] = ["path"];

const NOTHING_FOUND = async () => null;

export type TypedFieldSetup = {
	readonly ref: RefObject<TextInputInstance | null>;
	/** What you typed, with a mark where each pill sits. */
	readonly text: string;
	/** The pills in it. */
	readonly refs: Typed["refs"];
	readonly onChange: (typed: Typed) => void;
	/** Where what you type goes, which says which agents and notes `@` names. */
	readonly place: AnswerPlace;
	/** The device an agent pill names when the place has none, such as the dispatcher's. */
	readonly device: DeviceId | null;
	/** The files its pills name, when it takes them, staged on `device`. */
	readonly files?: Staging | null;
	/** Set when `@` names projects, with their files as an agent on `device` sees them. */
	readonly projects?: boolean;
};

/** A field for what you typed, with the menu `@` opens. */
export const useTypedField = ({
	ref,
	text,
	refs,
	onChange,
	place,
	device,
	files = null,
	projects = false,
}: TypedFieldSetup): PillField => {
	const services = useServices();
	const segments = useMemo(() => draftOf({ text, refs }).segments, [text, refs]);
	// No `#` opens a menu here, so nothing is ever looked up.
	const [gitPills] = useState(() => createGitPills(NOTHING_FOUND));
	return usePillField({
		ref,
		segments,
		onChange: (next: Segment[]) =>
			onChange(typedOf({ segments: next, gitItems: [] }, files !== null)),
		factsOf: (key) => {
			const file = files?.getState().files.find((each) => each.key === key);
			return file && factsOfStaged(file);
		},
		gitPills,
		agent: null,
		kinds: PATHS,
		onPath:
			files === null || device === null
				? null
				: (_path, from): Segment[] => {
						if (!from) return [];
						const key = files.getState().addFound(from.agent, device, from.path);
						return [{ type: "pill", pill: { type: "attachment", key } }];
					},
		agentsOn: place.device,
		notes:
			files !== null
				? { own: null, only: false }
				: place.project === null
					? null
					: { own: place.project, only: true },
		projectsOn: projects ? device : undefined,
		agentPill: (other: Agent): AgentRef | null => {
			const view = services.view.getState().view;
			const fallback = place.device ?? device;
			if (fallback === null && !view.tables.workspace.has(other.workspace)) return null;
			return agentPillOf(view, other, fallback ?? ("" as DeviceId));
		},
	});
};
