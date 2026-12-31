// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The one question whether MaxHQ may count you, as a dialog with all that a
// yes sends. It opens on the no, and closing it is a no, so a stray key
// agrees to nothing. It only comes while this window has the focus and
// nothing else has the floor: no tour, no other dialog or menu, and no
// typing or dictating.

import { useState, useSyncExternalStore } from "react";
import { useStore } from "zustand";

import { useServices } from "@/app/services";
import { OutLink } from "@/components/out-link";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogBody,
	DialogClose,
	DialogFooter,
	DialogHeader,
} from "@/components/ui/dialog";
import { windowLabel } from "@/layout/storage";
import { OVER } from "@/lib/focus";
import { useAfterTyping } from "@/lib/meant-keys";
import { noticesOf } from "@/sidebar/notices";
import { speechOf } from "@/speech/store";
import { useTour } from "@/tour/store";
import {
	answerCounting,
	COUNTING_WORDS,
	PRIVACY_URL,
	useAsksCounting,
	useCountingDue,
} from "@maxhq/shared/counting/counting";
import { useI18n } from "@maxhq/shared/i18n";

const nothingOver = (): boolean =>
	document.hasFocus() && document.querySelector(OVER) === null && windowLabel() === "main";

const never = () => () => {};

// Dialogs and menus are drawn at the end of the page itself.
const watchPage = (changed: () => void) => {
	const page = new MutationObserver(changed);
	page.observe(document.body, { childList: true });
	window.addEventListener("focus", changed);
	window.addEventListener("blur", changed);
	return () => {
		page.disconnect();
		window.removeEventListener("focus", changed);
		window.removeEventListener("blur", changed);
	};
};

/** Whether nothing else has the floor, looked at only while `due`. */
const useFloor = (due: boolean): boolean => {
	const clear = useSyncExternalStore(due ? watchPage : never, nothingOver);
	const touring = useTour((s) => s.run !== null);
	const dictating = useStore(
		speechOf(useServices()).dictation.view,
		(view) => view.recording.at !== "idle"
	);
	return useAfterTyping(due && clear && !touring && !dictating);
};

/** The question, once it's time for it and until it's answered. */
export const CountingQuestion = () => {
	useI18n();
	const services = useServices();
	const { source } = services;
	const asks = useAsksCounting(source, useFloor(useCountingDue(services)));
	// Gone as you answer, also when the answer couldn't be saved.
	const [answered, setAnswered] = useState(false);
	const answer = (allowed: boolean) => {
		setAnswered(true);
		void answerCounting(source, noticesOf(services), allowed);
	};
	return (
		<Dialog
			alert
			size="sm"
			open={asks && !answered}
			onOpenChange={(open) => {
				if (!open) answer(false);
			}}
		>
			<DialogBody>
				<DialogHeader
					title={COUNTING_WORDS.question}
					description={COUNTING_WORDS.promise}
				/>
				<div className="flex flex-col gap-2 text-control text-muted-foreground">
					<p>{COUNTING_WORDS.ifYes}</p>
					<ul className="flex list-disc flex-col gap-1 pl-5">
						{COUNTING_WORDS.sends.map((line) => (
							<li key={line}>{line}</li>
						))}
					</ul>
					<p>
						{COUNTING_WORDS.never}{" "}
						<OutLink
							href={PRIVACY_URL}
							className="text-muted-foreground underline hover:text-foreground"
						>
							{COUNTING_WORDS.policy}
						</OutLink>
					</p>
				</div>
				<DialogFooter>
					<span className="w-full text-[11.5px] text-muted-foreground">
						{COUNTING_WORDS.change}
					</span>
					<DialogClose>{COUNTING_WORDS.no}</DialogClose>
					<Button tone="primary" onClick={() => answer(true)}>
						{COUNTING_WORDS.yes}
					</Button>
				</DialogFooter>
			</DialogBody>
		</Dialog>
	);
};
