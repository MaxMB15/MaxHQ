// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import type { SiteData } from "./data";

/**
 * Everything the test coverage page shows, formatted for its language.
 * A placeholder until the coverage page is built.
 */
export type CoverageModel = { measured: boolean };

export const coverageModel = (data: SiteData): CoverageModel => ({
	measured: data.qualityLatest !== null,
});
