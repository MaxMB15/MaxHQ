// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

/** The part of Cloudflare's D1 database this uses. */
interface Database {
	prepare: (sql: string) => {
		bind: (...values: (string | number)[]) => { run: () => Promise<unknown> };
	};
}

export interface Env {
	DB: Database;
}

/** What an app sends the first time it's used on a day. */
type Use = {
	system: string;
	version: string;
	/** Whether it's the first time that week and that month. */
	week: boolean;
	month: boolean;
	/** Whether it's the first time ever. */
	first: boolean;
	/** Whether it's the first time since 30 days after `first`. */
	stayed: boolean;
};

const SYSTEMS = ["mac", "windows", "linux", "ios", "android"];
const VERSION = /^\d{1,3}\.\d{1,3}\.\d{1,3}$/;
const FIELDS = "first,month,stayed,system,version,week";
/** Far more than any message needs. */
const MAX_LENGTH = 200;

// Exactly the message, with nothing left out and nothing more in it.
const isUse = (value: unknown): value is Use => {
	if (typeof value !== "object" || value === null) return false;
	const { system, version, week, month, first, stayed } = value as Partial<Use>;
	return (
		Object.keys(value).sort().join() === FIELDS &&
		typeof system === "string" &&
		SYSTEMS.includes(system) &&
		typeof version === "string" &&
		VERSION.test(version) &&
		typeof week === "boolean" &&
		typeof month === "boolean" &&
		typeof first === "boolean" &&
		typeof stayed === "boolean"
	);
};

const parse = (text: string): unknown => {
	try {
		return JSON.parse(text);
	} catch {
		return null;
	}
};

const ADD = `
	INSERT INTO uses (day, system, version, devices, week, month, first, stayed)
	VALUES (?, ?, ?, 1, ?, ?, ?, ?)
	ON CONFLICT (day, system, version) DO UPDATE SET
		devices = devices + 1,
		week = week + excluded.week,
		month = month + excluded.month,
		first = first + excluded.first,
		stayed = stayed + excluded.stayed`;

const answer = (status: number) => new Response(null, { status });

/**
 * Adds one to the totals of the day. It reads nothing but the message: not
 * the IP address it came from, nor any header.
 */
export default {
	fetch: async (request: Request, env: Env): Promise<Response> => {
		if (request.method !== "POST" || new URL(request.url).pathname !== "/count") {
			return answer(404);
		}
		const text = await request.text();
		const use = text.length > MAX_LENGTH ? null : parse(text);
		if (!isUse(use)) return answer(400);
		const day = new Date().toISOString().slice(0, 10);
		await env.DB.prepare(ADD)
			.bind(
				day,
				use.system,
				use.version,
				Number(use.week),
				Number(use.month),
				Number(use.first),
				Number(use.stayed)
			)
			.run();
		return answer(204);
	},
};
