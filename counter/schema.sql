-- SPDX-License-Identifier: MIT
-- Copyright (c) 2026 Max Boksem

-- Everything the counter keeps: totals, with no row for a person or a message.
CREATE TABLE IF NOT EXISTS uses (
	day TEXT NOT NULL,
	system TEXT NOT NULL,
	version TEXT NOT NULL,
	-- How many devices were used that day.
	devices INTEGER NOT NULL,
	-- How many of them for the first time that week, that month and ever.
	week INTEGER NOT NULL,
	month INTEGER NOT NULL,
	first INTEGER NOT NULL,
	-- How many for the first time since 30 days after their first time.
	stayed INTEGER NOT NULL,
	PRIMARY KEY (day, system, version)
) STRICT, WITHOUT ROWID;
