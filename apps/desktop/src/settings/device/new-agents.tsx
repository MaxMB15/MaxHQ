// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The New agents card of a device: the mode, effort and compaction agents
// start with, and the guidance on replies.

import { useServices } from "@/app/services";
import { requestConfirm } from "@/components/confirm";
import { Switch } from "@/components/ui/switch";

import type { PermissionMode } from "@maxhq/shared/bindings";
import { t as translate, useI18n } from "@maxhq/shared/i18n";
import { modeOptions } from "@maxhq/shared/new-agent/spec";
import { GUIDANCE_WORDS, knowsGuidance } from "@maxhq/shared/settings/agent-guidance";
import { fullAccessQuestion, osDefaultNote } from "@maxhq/shared/settings/permission";

import { pickMode } from "../auto-consent";
import { Part as CardPart, Row, Section } from "../controls";
import { CompactAtDefaultRows, EffortDefaultRows } from "../effort-defaults";
import { NoSandboxNote } from "../no-sandbox-note";
import { SettingPicker } from "../setting-picker";
import { deviceCardId } from "../store";
import type { DeviceCardProps } from "./card";

/** What agents that start on the device get. */
export const NewAgentsCard = ({ device, name, os, live, view, saver, why }: DeviceCardProps) => {
	useI18n();
	const { shown, save, noteFor } = saver;
	const services = useServices();
	const pickDefault = async (mode: PermissionMode) => {
		if (mode === shown.default_permission) return;
		if (mode === "full_access" && !(await requestConfirm(services, fullAccessQuestion(name))))
			return;
		pickMode(
			services,
			mode,
			() => void save("default_permission", { default_permission: mode })
		);
	};
	return (
		<Section
			title={translate("New agents")}
			id={deviceCardId("new-agents")}
			label={translate("Settings for {{name}}", { name: name })}
			hint={osDefaultNote(os)}
		>
			<Row
				title={translate("Default mode")}
				sub={translate(
					"New agents here start in this mode unless you pick another. Running agents keep theirs."
				)}
				note={noteFor("default_permission")}
			>
				<SettingPicker
					label={translate("Mode")}
					value={shown.default_permission}
					options={modeOptions(undefined)}
					onChange={(picked) => void pickDefault(picked as PermissionMode)}
					disabled={!live}
				/>
			</Row>
			<NoSandboxNote os={os} className="border-t border-sidebar-border px-4 py-2.5" />
			<EffortDefaultRows
				view={view}
				device={device}
				why={why.effort}
				shown={shown}
				noteFor={noteFor}
				onSave={(at, change) => void save(at, change)}
			/>
			<CompactAtDefaultRows
				why={why.compactAt}
				shown={shown}
				noteFor={noteFor}
				onSave={(at, change) => void save(at, change)}
			/>
			<CardPart
				title={GUIDANCE_WORDS.group}
				label={translate("Replies on {{name}}", { name: name })}
				hint={translate("On by default")}
			>
				<Row
					title={GUIDANCE_WORDS.label}
					sub={why.guidance.reason ?? GUIDANCE_WORDS.sub}
					note={noteFor("agent_guidance")}
				>
					<Switch
						aria-label={GUIDANCE_WORDS.label}
						checked={knowsGuidance(view, device) && shown.agent_guidance}
						disabled={why.guidance.off}
						onCheckedChange={(on) =>
							void save("agent_guidance", { agent_guidance: on })
						}
					/>
				</Row>
			</CardPart>
		</Section>
	);
};
