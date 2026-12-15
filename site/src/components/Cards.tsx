// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { ArrowIcon } from "./icons";
import { Reveal } from "./Reveal";

/**
 * A grid of short cards, each a heading and a paragraph. Its class follows
 * the count, so four or eight sit in rows of four and five in three over two.
 */
export const Cards = ({ items }: { items: { title: string; body: string }[] }) => (
	<Reveal className={`grid-cards cards-${items.length}`}>
		{items.map((item) => (
			<div key={item.title} className="card piece">
				<h3 className="h">{item.title}</h3>
				<p>{item.body}</p>
			</div>
		))}
	</Reveal>
);

/** A link to a page of the guide, or another page, under a section. */
export const GuideLink = ({ href, label }: { href: string; label: string }) => (
	<a className="guide-link" href={href}>
		{label}
		<ArrowIcon />
	</a>
);
