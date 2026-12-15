// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { useEffect, useRef, useState } from "react";
import { ArrowIcon } from "../components/icons";
import { PageHead } from "../components/PageHead";
import { featureAreas, type Tag } from "../lib/features";
import { useI18n, type Translate } from "../lib/i18n";
import { pathOf } from "../lib/routes";
import { guideUrl, useSite } from "../lib/site";

const tagLabel = (tag: Tag, t: Translate): string =>
	tag === "desktop"
		? t("Desktop")
		: tag === "phone"
			? t("Phone")
			: tag === "macos"
				? "macOS"
				: "Windows";

/**
 * The area the reader is in: the last one whose top has passed a line a
 * little below the header. Null until the script runs, so the server and the
 * first render agree.
 */
const useCurrentArea = (): string | null => {
	const [current, setCurrent] = useState<string | null>(null);
	useEffect(() => {
		const sections = [...document.querySelectorAll<HTMLElement>(".area[id]")];
		if (!sections.length) return;
		let frame = 0;
		const update = () => {
			frame = 0;
			const line = window.innerHeight * 0.3;
			let found = sections[0]!.id;
			for (const section of sections) {
				if (section.getBoundingClientRect().top <= line) found = section.id;
			}
			setCurrent(found);
		};
		const onScroll = () => {
			if (!frame) frame = window.requestAnimationFrame(update);
		};
		update();
		window.addEventListener("scroll", onScroll, { passive: true });
		window.addEventListener("resize", onScroll);
		return () => {
			window.removeEventListener("scroll", onScroll);
			window.removeEventListener("resize", onScroll);
			if (frame) window.cancelAnimationFrame(frame);
		};
	}, []);
	return current;
};

/** Every feature, grouped by area, with a list of the areas that stays in view. */
export const Features = () => {
	const { locale, t } = useI18n();
	const site = useSite();
	const areas = featureAreas(t);
	const current = useCurrentArea();
	const toc = useRef<HTMLUListElement>(null);

	// On a narrow screen the list is one row that scrolls sideways; keep the
	// current area's chip in it without moving the page.
	useEffect(() => {
		const list = toc.current;
		const link = current ? list?.querySelector<HTMLElement>(`a[href="#${current}"]`) : null;
		if (!list || !link || list.scrollWidth <= list.clientWidth) return;
		const left = link.offsetLeft - list.clientWidth / 2 + link.offsetWidth / 2;
		list.scrollTo({ left, behavior: "auto" });
	}, [current]);

	return (
		<>
			<div className="wrap wrap-wide" style={{ paddingTop: 56, paddingBottom: 32 }}>
				<PageHead eyebrow={t("Features")} title={t("Everything MaxHQ does.")}>
					<p className="lede">
						{t(
							"The desktop app runs on macOS, Windows and Linux, and the phone app has most of it too. A tag marks a feature that's on one of them only."
						)}
					</p>
				</PageHead>
			</div>
			<div className="wrap wrap-wide features-layout">
				<nav className="toc" aria-label={t("Feature areas")}>
					<ul ref={toc}>
						{areas.map((area) => (
							<li key={area.id}>
								<a
									href={`#${area.id}`}
									aria-current={current === area.id ? "true" : undefined}
								>
									{area.title}
								</a>
							</li>
						))}
					</ul>
				</nav>
				<div className="areas">
					{areas.map((area) => (
						<section
							key={area.id}
							id={area.id}
							aria-labelledby={`${area.id}-title`}
							className="area"
						>
							<div className="area-head">
								<h2 id={`${area.id}-title`} className="h">
									{area.title}
								</h2>
								<p>{area.lede}</p>
							</div>
							<ul className="feature-grid">
								{area.items.map((item) => (
									<li key={item.title} className="card feature">
										<h3 className="h">{item.title}</h3>
										<p>{item.body}</p>
										{item.tags ? (
											<span className="feature-tags">
												{item.tags.map((tag) => (
													<span key={tag} className="chip">
														{tagLabel(tag, t)}
													</span>
												))}
											</span>
										) : null}
									</li>
								))}
							</ul>
							<a className="guide-link" href={guideUrl(site, area.guide)}>
								{t("Read the guide")}
								<span className="sr-only">: {area.title}</span>
								<ArrowIcon />
							</a>
						</section>
					))}
					<div className="card more-row" style={{ padding: "22px 24px" }}>
						<p style={{ margin: 0, color: "#b8c0cc" }}>
							{t("See how the pieces fit together, or get the app.")}
						</p>
						<div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
							<a className="btn btn-s" href={pathOf("how", locale)}>
								{t("How it works")}
							</a>
							<a className="btn btn-p" href={pathOf("download", locale)}>
								{t("Download")}
							</a>
						</div>
					</div>
				</div>
			</div>
		</>
	);
};
