// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { useEffect, useState } from "react";

/**
 * Whether what this shows has been there for `ms`, so a card that takes
 * another's place under your pointer doesn't take the click meant for the
 * first. With 0 it's true at once.
 */
export const useShownFor = (ms: number): boolean => {
	const [shown, setShown] = useState(ms <= 0);
	useEffect(() => {
		if (ms <= 0) return;
		const timer = setTimeout(() => setShown(true), ms);
		return () => clearTimeout(timer);
	}, [ms]);
	return shown;
};
