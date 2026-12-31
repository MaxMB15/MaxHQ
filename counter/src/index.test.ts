// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker, { type Env } from "./index";

const read = (name: string) => readFileSync(new URL(`../${name}`, import.meta.url), "utf8");

const USE = {
	system: "mac",
	version: "1.2.0",
	week: true,
	month: false,
	first: false,
	stayed: false,
};

/** The real SQL on a real SQLite, which is what D1 runs. */
let db: DatabaseSync;
let env: Env;
const rows = () => db.prepare("SELECT * FROM uses ORDER BY day, system, version").all();

const send = (body: unknown, path = "/count", method = "POST") =>
	worker.fetch(
		new Request(`https://counter.test${path}`, {
			method,
			body: method === "GET" ? null : typeof body === "string" ? body : JSON.stringify(body),
		}),
		env
	);

describe("the counter", () => {
	beforeEach(() => {
		vi.useFakeTimers({ now: new Date("2027-01-04T23:59:00Z") });
		db = new DatabaseSync(":memory:");
		db.exec(read("schema.sql"));
		env = {
			DB: {
				prepare: (sql) => ({
					bind: (...values) => ({ run: async () => db.prepare(sql).run(...values) }),
				}),
			},
		};
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it("adds each message to the day's totals", async () => {
		expect((await send(USE)).status).toBe(204);
		await send({ ...USE, month: true, first: true });
		await send({ ...USE, week: false, stayed: true });
		expect(rows()).toEqual([
			{
				day: "2027-01-04",
				system: "mac",
				version: "1.2.0",
				devices: 3,
				week: 2,
				month: 1,
				first: 1,
				stayed: 1,
			},
		]);
	});

	it("takes the bytes the app sends", async () => {
		// The same message as in crates/app/src/counting/tests.rs.
		const message =
			'{"system":"mac","version":"1.2.0","week":true,"month":true,"first":true,"stayed":false}';
		expect((await send(message)).status).toBe(204);
	});

	it("keeps days, systems and versions apart", async () => {
		await send(USE);
		await send({ ...USE, system: "android" });
		await send({ ...USE, version: "1.2.1" });
		vi.setSystemTime(new Date("2027-01-05T00:00:00Z"));
		await send(USE);
		expect(rows().map((row) => row.devices)).toEqual([1, 1, 1, 1]);
	});

	it("reads nothing but the message", async () => {
		const request = new Request("https://counter.test/count", {
			method: "POST",
			body: JSON.stringify(USE),
		});
		const looked: PropertyKey[] = [];
		const watched = new Proxy(request, {
			get: (target, key) => {
				looked.push(key);
				const value: unknown = Reflect.get(target, key, target);
				return typeof value === "function" ? value.bind(target) : value;
			},
		});
		expect((await worker.fetch(watched, env)).status).toBe(204);
		expect(new Set(looked)).toEqual(new Set(["method", "url", "text"]));
	});

	it.each([
		["a system it doesn't know", { ...USE, system: "Sam's Mac" }],
		["no system", { ...USE, system: undefined }],
		["a version that isn't one", { ...USE, version: "1.2.0-sam" }],
		["no version", { ...USE, version: null }],
		["a flag that isn't one", { ...USE, week: 5 }],
		["a missing flag", { ...USE, month: undefined }],
		["no word on the first time", { ...USE, first: undefined }],
		["no word on staying", { ...USE, stayed: undefined }],
		["anything more", { ...USE, id: 1 }],
		["a list", [USE]],
		["nothing", null],
		["something else", "hello"],
		["a long message", `${JSON.stringify(USE)}${" ".repeat(200)}`],
	])("turns away %s", async (_, body) => {
		expect((await send(body)).status).toBe(400);
		expect(rows()).toEqual([]);
	});

	it("only takes a message to /count", async () => {
		expect((await send(USE, "/")).status).toBe(404);
		expect((await send(USE, "/count", "GET")).status).toBe(404);
		expect((await send(USE, "/count", "PUT")).status).toBe(404);
		expect(rows()).toEqual([]);
	});

	it("keeps no logs, which could hold an IP address", () => {
		expect(read("wrangler.toml")).toMatch(/^\[observability\]\nenabled = false$/m);
	});

	it("sums up days, weeks and months", async () => {
		await send({ ...USE, month: true, first: true });
		await send({ ...USE, month: true });
		vi.setSystemTime(new Date("2027-01-05T12:00:00Z"));
		await send({ ...USE, week: false, stayed: true });
		const [days, weeks, months, systems] = read("stats.sql")
			.replaceAll("'now'", "'2027-01-05'")
			.split(/;\s*/)
			.filter(Boolean)
			.map((sql) => db.prepare(sql).all());
		expect(days).toEqual([
			{ day: "2027-01-05", devices: 1, new: 0 },
			{ day: "2027-01-04", devices: 2, new: 1 },
		]);
		expect(weeks).toEqual([{ week: "2027-W01", devices: 2, new: 1 }]);
		expect(months).toEqual([{ month: "2027-01", devices: 2, new: 1, stayed: 1 }]);
		expect(systems).toEqual([{ system: "mac", version: "1.2.0", days_used: 3 }]);
	});
});
