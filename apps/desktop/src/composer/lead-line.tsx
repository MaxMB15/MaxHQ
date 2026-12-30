// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The line in a sub-agent's composer that says its messages go to its lead,
// or that one just went, with the lead's name as a link to its pane.

import type { AgentId } from "@maxhq/shared/bindings";
import { memo } from "react";

import { openAgent } from "@/app/open-agent";
import { useServices } from "@/app/services";

import { OfferButton, OfferLine } from "./offer-line";

// Each value on its own, so typing in the box doesn't draw the line again.
const LeadLineView = ({
	lead,
	title,
	before,
	after,
}: {
	lead: AgentId;
	title: string;
	before: string;
	after: string;
}) => {
	const services = useServices();
	return (
		<OfferLine
			text={
				// One line, where a long name gives way.
				<span className="flex whitespace-pre">
					{before}
					<OfferButton
						primary
						title={title}
						className="min-w-0 shrink truncate"
						onClick={() => openAgent(services, lead)}
					>
						{title}
					</OfferButton>
					{after}
				</span>
			}
		/>
	);
};

export const LeadLine = memo(LeadLineView);
