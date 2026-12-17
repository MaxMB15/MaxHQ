// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Opening an agent made from this one's conversation, such as a fork.

import { useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { useCallback } from "react";

import type { AgentId } from "@maxhq/shared/bindings";
import { quoteInbox } from "@maxhq/shared/pills/quote-inbox";

import type { Screens } from "../../navigation";

/**
 * Opens the new agent ready to type in, or does nothing for null. Copying a
 * conversation takes up to a minute, so if you went elsewhere by then it
 * stays closed: it's in the list of agents too.
 */
export const useOpenMade = (): ((made: AgentId | null) => void) => {
	const navigation = useNavigation<NativeStackNavigationProp<Screens>>();
	return useCallback(
		(made) => {
			if (made === null || !navigation.isFocused()) return;
			quoteInbox.focus(made);
			navigation.push("Agent", { agent: made });
		},
		[navigation]
	);
};
