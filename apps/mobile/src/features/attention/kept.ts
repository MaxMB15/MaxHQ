// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { useCallback } from "react";
import { AppState } from "react-native";
import { useStore } from "zustand";

import type { AttentionId } from "@maxhq/shared/bindings";
import { laterStorage } from "@maxhq/shared/lib/later-storage";

import { documentStorage } from "../../platform/storage";
import { createTypedAnswers, NOTHING, type Typed } from "./typed";

const storage = laterStorage(documentStorage("typed-answers.json"));

/** What you typed on this phone's cards. */
export const typedAnswers = createTypedAnswers(storage);

AppState.addEventListener("change", (state) => {
	if (state !== "active") storage.flush();
});

/** What you typed for a request, on whichever card, and how to add to it. Never pass it a secret. */
export const useTyped = (request: AttentionId): [Typed, (more: Partial<Typed>) => void] => {
	const typed = useStore(typedAnswers.store, (state) => state[request] ?? NOTHING);
	const type = useCallback((more: Partial<Typed>) => typedAnswers.type(request, more), [request]);
	return [typed, type];
};
