// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The priority list a project's agents go by on a device: the device's, one
// of its own, or none. The accounts are the device's, so each device keeps
// its own. It saves apart from the project's other settings.

import { useState } from "react";

import { useServices, useSteadyView } from "@/app/services";
import type { DeviceId, ProjectId, RouteStep } from "@maxhq/shared/bindings";
import type { Note } from "@maxhq/shared/data/failure";
import { useI18n } from "@maxhq/shared/i18n";
import { useNow } from "@maxhq/shared/lib/clock";
import {
	listKind,
	listKinds,
	listsOn,
	ownFrom,
	pickedSteps,
	PRIORITY_WORDS,
	projectSteps,
	saveProjectSteps,
} from "@maxhq/shared/settings/priority-list";
import { deviceName } from "@maxhq/shared/view/select";
import { isLive } from "@maxhq/shared/workspaces/state";

import { Row, Section } from "./controls";
import { PrioritySteps } from "./priority-steps";
import { SettingPicker } from "./setting-picker";

/** The card's labels, for the settings search and the guide. */
export const PROJECT_PRIORITY_TERMS: readonly string[] = ["Priority list"];

export const ProjectPriorityList = ({
	project,
	device,
}: {
	project: ProjectId;
	device: DeviceId;
}) => {
	const { t } = useI18n();
	const { source } = useServices();
	const view = useSteadyView();
	const now = useNow(5000);
	const [note, setNote] = useState<Note | null>(null);
	if (!listsOn(view, device)) return null;
	const name = deviceName(view, device);
	const off = !isLive(view, device, now);
	const steps = projectSteps(view, project, device);
	const save = async (next: RouteStep[] | null) => {
		setNote({ text: t("Saving"), error: false });
		const failure = await saveProjectSteps(source, project, device, next);
		setNote(
			failure === null
				? { text: t("Saved"), error: false, passing: true }
				: { text: failure, error: true }
		);
	};
	return (
		<Section
			title={t("Priority list on {{name}}", { name })}
			hint={off ? t("Connect to {{name}} to change it", { name }) : undefined}
		>
			<Row title={PRIORITY_WORDS.title} sub={PRIORITY_WORDS.intro} note={note}>
				<SettingPicker
					label={PRIORITY_WORDS.title}
					value={listKind(steps)}
					options={listKinds(view, device, name)}
					disabled={off}
					onChange={(kind) =>
						void save(pickedSteps(view, device, kind, ownFrom(view, project, device)))
					}
				/>
			</Row>
			{steps !== null && steps.length > 0 ? (
				<PrioritySteps
					view={view}
					device={device}
					steps={steps}
					now={now}
					off={off}
					onSave={(next) => void save(next)}
				/>
			) : null}
		</Section>
	);
};
