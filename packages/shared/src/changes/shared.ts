// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The changes each agent's views read, shared by every view of the same
// agent, such as the header's count and the Changes pane. One stays for a
// minute after its last view goes, with its folds and patches.

import type { AgentId } from "../bindings";
import { sharedOpens } from "../data/shared-opens";
import type { DataSource } from "../data/source";
import { useSharedOpen } from "../data/use-shared-open";
import { type ChangesReader, type KeptTrust, openChanges } from "./reader";

/** Whose changes to read, and where the yes to its repository's settings is kept. */
export type ChangesKey = { readonly agent: AgentId; readonly trust: KeptTrust };

const changesOpens = sharedOpens<ChangesKey, ChangesReader>(
	(source, { agent, trust }) => openChanges((ask) => source.readChanges(agent, ask), trust),
	({ agent }) => agent
);

/** The agent's changes, open while the calling view is mounted. `key` keeps its identity. */
export const useChanges = (source: DataSource, key: ChangesKey): ChangesReader =>
	useSharedOpen(changesOpens, source, key);
