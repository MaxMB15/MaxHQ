// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The Agent access sheet's Test devices section, beside Other agents: whether
// the grant leases test devices, asking each time, the kinds you tick
// without asking, or never. A maxd before the modes takes the kind ticks
// alone.

import { formatList, useI18n } from "@maxhq/shared/i18n";

import { useView } from "@/app/services";
import { SEG, SEG_ITEM } from "@/settings/controls";
import type { TestKind } from "@maxhq/shared/bindings";
import { kindHosts, type ReachDraft, TEST_DEVICES } from "@maxhq/shared/agent-access/grant";
import type { ScopeDraft } from "@maxhq/shared/agent-tools/scope";
import { kindLabel, TEST_KINDS } from "@maxhq/shared/test-hosts/hosts";

import { Tick } from "./scope-fields";

const HINT = "text-[11.5px] text-muted-foreground";

/** A section's name, over its fields. */
export const SECTION_HEADING = "text-[13.5px] font-[650] text-foreground-strong";

/** The kinds a grant leases, each with the devices that host it. */
const KindTicks = ({
	devices,
	kinds,
	onChange,
}: {
	devices: readonly string[];
	kinds: readonly TestKind[];
	onChange: (kinds: TestKind[]) => void;
}) => {
	const { t } = useI18n();
	const view = useView((s) => s.view);
	return (
		<div role="group" aria-label={t("Test hosts")} className="flex flex-col gap-1.5">
			{TEST_KINDS.map((kind) => {
				const hosts = kindHosts(view, devices, kind);
				return (
					<div key={kind} className="flex min-w-0 items-center justify-between gap-3">
						<Tick
							label={kindLabel(kind)}
							checked={kinds.includes(kind)}
							onChange={(on) =>
								onChange(on ? [...kinds, kind] : kinds.filter((k) => k !== kind))
							}
						/>
						<span className={`${HINT} truncate`}>
							{hosts.length > 0
								? formatList(hosts)
								: t("None of its devices host it.")}
						</span>
					</div>
				);
			})}
		</div>
	);
};

/** The Test devices section of a grant on a maxd that keeps reach. */
export const TestDevicesSection = ({
	modes,
	draft,
	reach,
	onKinds,
	onReach,
}: {
	/** Whether its maxd keeps the modes; one before them takes the kinds alone. */
	modes: boolean;
	draft: ScopeDraft;
	reach: ReachDraft;
	onKinds: (kinds: TestKind[]) => void;
	onReach: (change: Partial<ReachDraft>) => void;
}) => {
	const { t } = useI18n();
	const mode = TEST_DEVICES.find((each) => each.value === reach.tests);
	return (
		<section aria-label={t("Test devices")} className="flex flex-col gap-2">
			<h3 className={SECTION_HEADING}>{t("Test devices")}</h3>
			{modes ? (
				<>
					<div role="group" aria-label={t("Test devices")} className={SEG}>
						{TEST_DEVICES.map((each) => (
							<button
								key={each.value}
								type="button"
								aria-pressed={reach.tests === each.value}
								onClick={() => onReach({ tests: each.value })}
								className={SEG_ITEM}
							>
								{each.label}
							</button>
						))}
					</div>
					{mode ? <p className={HINT}>{mode.hint}</p> : null}
				</>
			) : (
				<p className={HINT}>
					{t("It leases the kinds you tick, from the devices that host them.")}
				</p>
			)}
			{!modes || reach.tests === "allowed" ? (
				<KindTicks devices={draft.devices} kinds={draft.testKinds} onChange={onKinds} />
			) : null}
		</section>
	);
};
