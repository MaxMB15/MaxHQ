// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import type { ReleaseView } from "../lib/home";

/** Every download for every system. A placeholder until the page is built. */
export const Download = ({ release }: { release: ReleaseView }) => (
	<div className="wrap" data-version={release.tag} />
);
