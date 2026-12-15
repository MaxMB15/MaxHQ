// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { QualityNav } from "../components/QualityNav";
import type { CoverageModel } from "../lib/coverage";

/** Test coverage by language, package, folder and file. A placeholder until the page is built. */
export const Coverage = ({ coverage }: { coverage: CoverageModel }) => (
	<div className="wrap wrap-wide" data-measured={coverage.measured}>
		<QualityNav page="coverage" />
	</div>
);
