// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The steps of a priority list, as every place that keeps one edits them: a
// device's settings, a project's and an agent's own. Each step has its
// account, model and effort level, moves up and down, and goes. Every
// change saves at once.

import { ChevronDown, ChevronUp, X } from "lucide-react";

import { IconButton } from "@/components/ui/button";
import type { DeviceId, RouteStep } from "@maxhq/shared/bindings";
import { useI18n } from "@maxhq/shared/i18n";
import {
	addOptions,
	PRIORITY_WORDS,
	stepRows,
	withAccount,
	withChoice,
	withMoved,
	without,
} from "@maxhq/shared/settings/priority-list";
import type { ViewState } from "@maxhq/shared/view/replica";

import { SettingPicker } from "./setting-picker";

const SMALL_PICKER = "max-w-[220px] min-w-[130px]";

export const PrioritySteps = ({
	view,
	device,
	steps,
	now,
	off,
	onSave,
}: {
	view: ViewState;
	device: DeviceId;
	steps: readonly RouteStep[];
	now: number;
	/** Whether they can't change now. */
	off: boolean;
	onSave: (steps: RouteStep[]) => void;
}) => {
	const { t } = useI18n();
	const rows = stepRows(view, steps, now);
	const more = addOptions(view, device, steps);
	return (
		<div className="flex flex-col gap-2 px-4 py-3">
			<ol className="flex flex-col gap-2 empty:hidden">
				{rows.map((row, at) => (
					<li
						key={row.key}
						className="flex flex-wrap items-center gap-x-2.5 gap-y-2 rounded-md border border-sidebar-border px-3 py-2"
					>
						<span
							aria-hidden
							className="w-4 shrink-0 text-center text-xs text-muted-foreground tabular-nums"
						>
							{at + 1}
						</span>
						<span className="flex min-w-[14ch] flex-1 flex-col">
							<span className="text-[12.5px] font-[550] wrap-anywhere">
								{row.name}
							</span>
							{row.note ? (
								<span className="text-[11.5px] text-status-busy-text">
									{row.note}
								</span>
							) : null}
						</span>
						<SettingPicker
							label={t("{{what}} of step {{step}}", {
								what: PRIORITY_WORDS.model,
								step: at + 1,
							})}
							value={row.model}
							options={row.models}
							disabled={off}
							className={SMALL_PICKER}
							onChange={(model) => onSave(withChoice(steps, at, { model }))}
						/>
						{row.efforts.length > 0 ? (
							<SettingPicker
								label={t("{{what}} of step {{step}}", {
									what: PRIORITY_WORDS.effort,
									step: at + 1,
								})}
								value={row.effort}
								options={row.efforts}
								disabled={off}
								className={SMALL_PICKER}
								onChange={(effort) => onSave(withChoice(steps, at, { effort }))}
							/>
						) : null}
						{row.whens.length > 0 ? (
							<SettingPicker
								label={t("{{what}} of step {{step}}", {
									what: PRIORITY_WORDS.when,
									step: at + 1,
								})}
								value={row.when}
								options={row.whens}
								disabled={off}
								className={SMALL_PICKER}
								onChange={(when) =>
									onSave(withChoice(steps, at, { spare: when === "spare" }))
								}
							/>
						) : null}
						<span className="flex shrink-0 items-center">
							<IconButton
								icon={ChevronUp}
								label={`${PRIORITY_WORDS.up}: ${row.name}`}
								disabled={off || at === 0}
								onClick={() => onSave(withMoved(steps, at, -1))}
							/>
							<IconButton
								icon={ChevronDown}
								label={`${PRIORITY_WORDS.down}: ${row.name}`}
								disabled={off || at === rows.length - 1}
								onClick={() => onSave(withMoved(steps, at, 1))}
							/>
							<IconButton
								icon={X}
								label={`${PRIORITY_WORDS.drop}: ${row.name}`}
								disabled={off}
								onClick={() => onSave(without(steps, at))}
							/>
						</span>
					</li>
				))}
			</ol>
			<div className="flex flex-wrap items-center gap-2">
				{more.length > 0 ? (
					<SettingPicker
						label={PRIORITY_WORDS.add}
						value=""
						options={[
							{ value: "", label: PRIORITY_WORDS.add, disabled: true },
							...more,
						]}
						disabled={off}
						className={SMALL_PICKER}
						onChange={(id) => {
							const account = view.tables.account.get(id);
							if (account) onSave(withAccount(view, steps, account));
						}}
					/>
				) : rows.length === 0 ? (
					<span className="text-xs text-muted-foreground">{PRIORITY_WORDS.nothing}</span>
				) : null}
			</div>
		</div>
	);
};
