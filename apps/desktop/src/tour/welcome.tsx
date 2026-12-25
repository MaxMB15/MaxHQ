// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The main area for someone MaxHQ never ran an agent for: what an agent
// is, which CLIs this computer has, the tour, and New agent for who'd
// rather look around alone. It says before you start that the tour's agent
// is a real one, which uses a little of your plan.

import { useEffect } from "react";

import { useServices, useSteadyView } from "@/app/services";
import { cn } from "@/lib/utils";
import { openNewAgent } from "@/new-agent/store";
import { PRIMARY, SECONDARY } from "@/settings/controls";
import type { DeviceId } from "@maxhq/shared/bindings";
import { useI18n } from "@maxhq/shared/i18n";
import { canStart } from "@maxhq/shared/tour/setup";

import { SetupList } from "./setup-list";
import { startTour, tourPrefsOf, useTour, useTourPrefs } from "./store";

/** The first screen's words, list and buttons, for the device the app runs on. */
export const Welcome = ({ device }: { device: DeviceId }) => {
	const { t } = useI18n();
	const services = useServices();
	const ready = canStart(useSteadyView(), device);
	const running = useTour((s) => s.run !== null);
	const halfway = useTourPrefs((p) => p.sample !== null);
	const seen = useTourPrefs((p) => p.finished.includes("first"));
	// Whoever sees this needs no line in the sidebar that says it's there.
	useEffect(() => tourPrefsOf(services).set({ told: true }), [services]);
	return (
		<div className="flex flex-col gap-5">
			<header className="flex flex-col gap-1">
				<h2 className="text-[17px] font-[680] text-foreground-strong">
					{t("Start your first agent")}
				</h2>
				<p className="text-[13px] leading-[19px] text-muted-foreground">
					{t(
						"An agent works in a folder of yours. You answer what it asks and look at what it changed."
					)}
				</p>
			</header>
			<SetupList device={device} />
			<div className="flex flex-col gap-2.5">
				<div className="flex flex-wrap gap-2">
					<button
						type="button"
						className={seen ? SECONDARY : PRIMARY}
						disabled={running}
						onClick={() => startTour(services, "first")}
					>
						{halfway ? t("Go on with the tour") : t("Show me around")}
					</button>
					<button
						type="button"
						className={cn(seen && ready ? PRIMARY : SECONDARY)}
						onClick={() => openNewAgent(services)}
					>
						{t("New agent")}
					</button>
				</div>
				<p className="text-[11.5px] leading-4 text-muted-foreground">
					{ready
						? t(
								"The tour takes about two minutes. It makes a small sample project and starts a real agent in it, so it uses a little of your plan."
							)
						: t(
								"One agent is enough to begin with. It works with the plan you have with its vendor."
							)}
				</p>
			</div>
		</div>
	);
};
