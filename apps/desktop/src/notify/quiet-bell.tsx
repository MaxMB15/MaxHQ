// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The small mark on an agent whose notifications you or the agent that
// started it turned down, which says so as you point at it. The agent
// itself shows like any other.

import { BellOff } from "lucide-react";

import type { Agent } from "@maxhq/shared/bindings";
import { useI18n } from "@maxhq/shared/i18n";
import { quietMark } from "@maxhq/shared/notices/quiet";

import { useView } from "@/app/services";

/** The mark, or nothing for an agent that only follows its settings. */
export const QuietBell = ({ agent }: { agent: Agent }) => {
	useI18n();
	const text = useView((s) => quietMark(s.view, agent)?.text ?? null);
	const spoken = useView((s) => quietMark(s.view, agent)?.spoken ?? null);
	return text === null ? null : (
		<span title={text} data-quiet className="shrink-0 text-subtle-foreground">
			<BellOff aria-hidden size={11} strokeWidth={2.2} />
			<span className="sr-only">{`, ${spoken}`}</span>
		</span>
	);
};
