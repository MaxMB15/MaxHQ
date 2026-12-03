// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The level on an agent pill in the text box: Read, or Control. Control
// shows dashed while the agent you write to doesn't hold it, since only the
// confirm at send gives it, and solid once it does. A click switches the
// level, and your pick beats the words before the pill. A pill across a
// device too old for control reads only, and says why.

import type { AccessLevel } from "@maxhq/shared/bindings";
import { type PillAccess, pillLevelWord } from "@maxhq/shared/agent-access/pill-level";
import { t as translate, useI18n } from "@maxhq/shared/i18n";

/** Keeps the caret in the text box when the badge is pressed. */
const keepFocus = (event: { preventDefault: () => void }) => event.preventDefault();

/** What the badge says on hover, and to a screen reader. */
const levelHint = (level: AccessLevel, held: boolean): string => {
	if (level === "read") return translate("Read. Click to ask for Control when you send.");
	return held
		? translate("Control, already given. Click for Read.")
		: translate("Control, asked for when you send. Click for Read.");
};

/** An agent pill's level, which a click switches. */
export const LevelBadge = ({
	level,
	access,
	olderName,
	onPick,
}: {
	level: AccessLevel;
	access: PillAccess;
	/** The name of the device too old for control, when there's one. */
	olderName: string | null;
	onPick: (level: AccessLevel) => void;
}) => {
	useI18n();
	if (access.older !== null) {
		const why = translate("{{device}} runs an older maxd, so this pill can only read.", {
			device: olderName ?? access.older,
		});
		return (
			<span className="pill-level" data-level="read" data-fixed="" title={why}>
				{pillLevelWord("read")}
				<span className="sr-only">. {why}</span>
			</span>
		);
	}
	const hint = levelHint(level, access.held);
	return (
		<button
			type="button"
			className="pill-level"
			data-level={level}
			data-held={access.held ? "" : undefined}
			title={hint}
			aria-label={hint}
			onMouseDown={keepFocus}
			onClick={(event) => {
				event.stopPropagation();
				onPick(level === "control" ? "read" : "control");
			}}
		>
			{pillLevelWord(level)}
		</button>
	);
};
