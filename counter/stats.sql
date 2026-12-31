-- SPDX-License-Identifier: MIT
-- Copyright (c) 2026 Max Boksem

SELECT day, sum(devices) AS devices, sum(first) AS new
FROM uses WHERE day >= date('now', '-30 days') GROUP BY day ORDER BY day DESC;

SELECT strftime('%G-W%V', day) AS week, sum(week) AS devices, sum(first) AS new
FROM uses WHERE day >= date('now', '-90 days') GROUP BY 1 ORDER BY 1 DESC;

SELECT substr(day, 1, 7) AS month, sum(month) AS devices, sum(first) AS new,
	sum(stayed) AS stayed
FROM uses GROUP BY 1 ORDER BY 1 DESC;

SELECT system, version, sum(devices) AS days_used
FROM uses WHERE day >= date('now', '-30 days') GROUP BY system, version ORDER BY 3 DESC;
