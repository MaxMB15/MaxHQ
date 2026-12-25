// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Adding a project by its folder, at the end of the Projects card. Starting
// an agent in a folder adds its project too, so this is for one you want in
// the sidebar before that.

import { useState } from "react";

import { useServices, useView } from "@/app/services";
import { AGENT_FIELD } from "@/new-agent/agent-pickers";
import { Picker } from "@/new-agent/picker";
import { PathField } from "@/paths/path-field";
import { OWN_PROJECTS_SINCE, type DeviceId } from "@maxhq/shared/bindings";
import { failureOf } from "@maxhq/shared/data/failure";
import { isAbsolutePath } from "@maxhq/shared/folders/path";
import { t as translate, useI18n } from "@maxhq/shared/i18n";
import { deviceOptions } from "@maxhq/shared/new-agent/spec";
import { macDevice } from "@maxhq/shared/settings/logins";
import { sentence } from "@maxhq/shared/status/format";
import { linkForDevice } from "@maxhq/shared/view/select";

import { Row, SECONDARY } from "./controls";

/** The Add a project row, which opens a device and a folder to fill in. */
export const AddProject = () => {
	useI18n();
	const services = useServices();
	const view = useView((s) => s.view);
	const [open, setOpen] = useState(false);
	const [picked, setPicked] = useState<DeviceId | null>(null);
	const [path, setPath] = useState("");
	const [busy, setBusy] = useState(false);
	const [failure, setFailure] = useState<string | null>(null);
	const devices = deviceOptions(view).filter(
		(o) => (linkForDevice(view, o.value)?.protocol ?? 0) >= OWN_PROJECTS_SINCE
	);
	const device =
		devices.find((o) => o.value === (picked ?? macDevice(view)))?.value ??
		devices[0]?.value ??
		null;
	if (device === null) return null;
	const folder = path.trim();
	const add = async () => {
		setBusy(true);
		const why = failureOf(await services.source.addProjectFolder(device, folder));
		setBusy(false);
		setFailure(why);
		if (why !== null) return;
		setPath("");
		setOpen(false);
	};
	return (
		<>
			<Row
				title={translate("Add a project")}
				sub={translate("Starting an agent in a folder adds its project too.")}
			>
				<button
					type="button"
					aria-expanded={open}
					className={SECONDARY}
					onClick={() => setOpen(!open)}
				>
					{open ? translate("Cancel") : translate("Add…")}
				</button>
			</Row>
			{open ? (
				<div className="flex flex-col gap-2 px-4 pb-3">
					{devices.length > 1 ? (
						<div>
							<Picker
								label={translate("Device")}
								value={device}
								options={devices}
								onChange={setPicked}
							/>
						</div>
					) : null}
					<PathField
						device={device}
						value={path}
						onChange={(next) => {
							setPath(next);
							setFailure(null);
						}}
						label={translate("Folder")}
						title={translate("Choose the project's folder")}
						placeholder={translate("/Users/you/code/project")}
						className={`${AGENT_FIELD} h-8`}
					/>
					<div className="flex items-center justify-end gap-2">
						<p
							role="status"
							className="min-w-0 flex-1 text-[11.5px] text-status-error-text"
						>
							{failure === null ? null : `${sentence(failure)}.`}
						</p>
						<button
							type="button"
							className={SECONDARY}
							disabled={busy || !isAbsolutePath(folder)}
							onClick={() => void add()}
						>
							{translate("Add project")}
						</button>
					</div>
				</div>
			) : null}
		</>
	);
};
