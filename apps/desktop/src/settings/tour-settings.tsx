// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The Tour and help card: the first tour, to take again or go on with, the
// sample project it left, whether the sidebar may offer help, and a Show
// me for each common job. A job there's nothing to show on now says what
// it needs.

import { CircleCheck } from "lucide-react";

import { useServices, useSteadyView } from "@/app/services";
import { Switch } from "@/components/ui/switch";
import { blockedNow, startTour, tidySample, tourPrefsOf, useTourPrefs } from "@/tour/store";
import { t as translate, useI18n } from "@maxhq/shared/i18n";
import { TOUR_IDS, TOUR_TITLE, type TourId } from "@maxhq/shared/tour/tour";
import { tourOf } from "@maxhq/shared/tour/tours";

import { Part, Row, SECONDARY, Section } from "./controls";

const JOBS = TOUR_IDS.filter((id) => id !== "first");

/** The labels on the card, as their keys, for the search and the guide. */
export const TOUR_TERMS: readonly string[] = [
	"Tour and help",
	TOUR_TITLE.first,
	"Start the tour",
	"Sample project",
	"Offer to show me how",
	"Show me how",
	...JOBS.map((id) => TOUR_TITLE[id]),
];

const Finished = ({ tour }: { tour: TourId }) => {
	const { t } = useI18n();
	const finished = useTourPrefs((p) => p.finished.includes(tour));
	return finished ? (
		<CircleCheck
			role="img"
			aria-label={t("Finished")}
			size={14}
			strokeWidth={2}
			className="shrink-0 text-status-ready-text"
		/>
	) : null;
};

const Job = ({ tour }: { tour: TourId }) => {
	const { t } = useI18n();
	const services = useServices();
	// What a job needs, such as an agent that waits, comes and goes with the view.
	useSteadyView();
	const blocked = blockedNow(services, tour);
	const title = t(TOUR_TITLE[tour]);
	return (
		<Row title={title} sub={blocked ?? tourOf(tour).detail}>
			<Finished tour={tour} />
			<button
				type="button"
				className={SECONDARY}
				disabled={blocked !== null}
				aria-label={t("Show me: {{title}}", { title })}
				onClick={() => startTour(services, tour)}
			>
				{t("Show me")}
			</button>
		</Row>
	);
};

/** The Tour and help card. */
export const TourSettings = () => {
	const { t } = useI18n();
	const services = useServices();
	const prefs = tourPrefsOf(services);
	const offers = useTourPrefs((p) => p.offers);
	const sample = useTourPrefs((p) => p.sample);
	const seen = useTourPrefs((p) => p.finished.includes("first"));
	return (
		<Section title={translate("Tour and help")}>
			<Row title={t(TOUR_TITLE.first)} sub={tourOf("first").detail}>
				<Finished tour="first" />
				<button
					type="button"
					className={SECONDARY}
					onClick={() => startTour(services, "first")}
				>
					{sample
						? t("Go on with the tour")
						: seen
							? t("Start the tour again")
							: t("Start the tour")}
				</button>
			</Row>
			{sample ? (
				<Row
					title={t("Sample project")}
					sub={t("The tour made {{path}}, and it's still there.", { path: sample.path })}
				>
					<button
						type="button"
						className={SECONDARY}
						onClick={() => tidySample(services)}
					>
						{t("Clean up…")}
					</button>
				</Row>
			) : null}
			<Row
				title={t("Offer to show me how")}
				sub={t("One line at the foot of the sidebar, when there's something new to show.")}
			>
				<Switch
					aria-label={t("Offer to show me how")}
					checked={offers}
					onCheckedChange={(on) => prefs.set({ offers: on })}
				/>
			</Row>
			<Part title={t("Show me how")}>
				{JOBS.map((id) => (
					<Job key={id} tour={id} />
				))}
			</Part>
		</Section>
	);
};
