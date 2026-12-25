// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The one line that tells someone who had agents before the tours came
// that they're there, at the foot of the sidebar. It goes for good once
// you open or close it, and Settings can turn it off.

import { X } from "lucide-react";

import { useServices, useSteady } from "@/app/services";
import { openSettings } from "@/settings/store";
import { useI18n } from "@maxhq/shared/i18n";
import { neverStarted } from "@maxhq/shared/tour/setup";

import { tourPrefsOf, useTourPrefs } from "./store";

const Line = () => {
	const { t } = useI18n();
	const services = useServices();
	const told = () => tourPrefsOf(services).set({ told: true });
	return (
		<div className="mx-1 mt-1.5 flex shrink-0 items-center gap-1 pl-2 text-[11.5px] text-muted-foreground">
			<button
				type="button"
				className="min-w-0 flex-1 py-1 text-left hover:text-foreground"
				onClick={() => {
					told();
					openSettings(services, { kind: "page", at: "tour" });
				}}
			>
				{t("New: MaxHQ can show you how things work")}
			</button>
			<button
				type="button"
				aria-label={t("Dismiss")}
				onClick={told}
				className="grid size-[18px] shrink-0 cursor-pointer place-items-center rounded-[5px] hover:bg-border hover:text-foreground"
			>
				<X aria-hidden size={11} strokeWidth={2.4} />
			</button>
		</div>
	);
};

/** The line, until it's been opened or closed once. */
export const TourOffer = () => {
	const offers = useTourPrefs((p) => p.offers && !p.told);
	const started = useSteady((view) => !neverStarted(view));
	return offers && started ? <Line /> : null;
};
