// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { afterEach, describe, expect, it } from "vitest";

import type { AgentUsage, DeviceLimits, Runaway, UsageProcess } from "../bindings";
import { setLanguageChoice } from "../i18n";
import { agent, entities, MIN, NOW } from "../test/build";
import { applySnapshot } from "../view/replica";

import {
	formatCpu,
	formatGb,
	GIB,
	memoryBar,
	memorySplit,
	openRunaways,
	pressureText,
	processKey,
	runawayText,
	usageChip,
	type UsageOf,
	waitingText,
} from "./usage";

const MIB = 1024 * 1024;

const usage = (over: Partial<AgentUsage> = {}): AgentUsage => ({
	memory: 0,
	cli: 0,
	cpu: null,
	...over,
});

const proc = (over: Partial<UsageProcess> & { pid: number }): UsageProcess => ({
	name: "node",
	start: over.pid,
	cpu: null,
	memory: 0,
	...over,
});

const device = (over: Partial<DeviceLimits> = {}): DeviceLimits => ({
	pressure: "normal",
	total: 32 * GIB,
	maxd: 0,
	agents: 0,
	...over,
});

const of = (id: string, memory: number, over: Partial<AgentUsage> = {}): UsageOf => ({
	agent: id,
	title: id,
	usage: usage({ memory, ...over }),
});

afterEach(() => setLanguageChoice("en"));

describe("formatGb", () => {
	it("writes megabytes under a tenth of a gigabyte", () => {
		expect(formatGb(0)).toBe("0 MB");
		expect(formatGb(-5)).toBe("0 MB");
		expect(formatGb(85 * MIB)).toBe("85 MB");
	});

	it("writes gigabytes with one decimal, none when whole", () => {
		expect(formatGb(GIB / 10)).toBe("0.1 GB");
		expect(formatGb(1.4 * GIB)).toBe("1.4 GB");
		expect(formatGb(36 * GIB)).toBe("36 GB");
		expect(formatGb(1536 * GIB)).toBe("1,536 GB");
	});

	it("writes them the reader's way", () => {
		setLanguageChoice("fr");
		expect(formatGb(1.4 * GIB)).toBe("1,4 Go");
		expect(formatGb(85 * MIB)).toBe("85 Mo");
	});
});

describe("formatCpu", () => {
	it("rounds to a whole percent of one core", () => {
		expect(formatCpu(380.4)).toBe("380% CPU");
		expect(formatCpu(null)).toBe("0% CPU");
		expect(formatCpu(-3)).toBe("0% CPU");
	});
});

describe("usageChip", () => {
	it("shows nothing for a small agent or none reported", () => {
		expect(usageChip(null)).toBeNull();
		expect(usageChip(undefined)).toBeNull();
		expect(usageChip(usage({ memory: 512 * MIB }))).toBeNull();
		expect(usageChip(usage({ memory: GIB }))).toBeNull();
	});

	it("shows memory past 1 GB or while it grows", () => {
		expect(usageChip(usage({ memory: 1.4 * GIB }))).toEqual({
			kind: "memory",
			text: "1.4 GB",
			growing: false,
		});
		expect(usageChip(usage({ memory: 300 * MIB, growing: true }))).toEqual({
			kind: "memory",
			text: "0.3 GB",
			growing: true,
		});
	});

	it("shows CPU over memory once maxd flags it busy", () => {
		expect(usageChip(usage({ memory: 3 * GIB, cpu: 250, cpu_busy: true }))).toEqual({
			kind: "cpu",
			text: "250% CPU",
		});
		expect(usageChip(usage({ memory: 3 * GIB, cpu: 250 }))?.kind).toBe("memory");
	});
});

describe("memorySplit", () => {
	it("names the tools the CLI started when they use some", () => {
		expect(memorySplit(usage({ memory: 1.4 * GIB, cli: 0.5 * GIB }))).toBe(
			"CLI 0.5 GB, tools it started 0.9 GB"
		);
	});

	it("names only the CLI when the rest is small", () => {
		expect(memorySplit(usage({ memory: 0.55 * GIB, cli: 0.5 * GIB }))).toBe("CLI 0.5 GB");
		expect(memorySplit(usage({ memory: 0.4 * GIB, cli: 0.5 * GIB }))).toBe("CLI 0.5 GB");
	});
});

describe("memoryBar", () => {
	const agents = [
		of("e", 0.5 * GIB),
		of("a", 4 * GIB, { growing: true }),
		of("c", 2 * GIB),
		of("idle", 0),
		of("b", 3 * GIB),
		of("f", 0.25 * GIB),
		of("d", 1 * GIB),
	];

	it("names the top agents, then the rest, then maxd", () => {
		const bar = memoryBar(device({ agents: 11 * GIB, maxd: 0.25 * GIB }), agents, 16 * GIB);
		expect(bar.segments.map((segment) => segment.label)).toEqual([
			"a",
			"b",
			"c",
			"d",
			"2 other agents",
			"maxd",
		]);
		expect(bar.segments[0]).toEqual({
			kind: "agent",
			agent: "a",
			label: "a",
			bytes: 4 * GIB,
			share: 0.125,
			growing: true,
		});
		// The rest takes what the device counts beyond the named agents.
		expect(bar.segments[4]).toMatchObject({ kind: "others", count: 2, bytes: GIB });
		expect(bar.segments[5]).toMatchObject({ kind: "maxd", share: 0.25 / 32 });
		expect(bar.cap).toEqual({ share: 0.5, label: "16 GB" });
		expect(bar.summary).toBe("Agents use 11 GB of 32 GB");
	});

	it("keeps the rest at least what its agents report", () => {
		const bar = memoryBar(device({ agents: 5 * GIB }), agents);
		expect(bar.segments.find((segment) => segment.kind === "others")?.bytes).toBe(0.75 * GIB);
	});

	it("leaves out the rest, maxd and the cap when there are none", () => {
		const bar = memoryBar(device({ agents: 9 * GIB }), agents, null, 6);
		expect(bar.segments.map((segment) => segment.kind)).toEqual(Array(6).fill("agent"));
		expect(bar.cap).toBeNull();
		expect(memoryBar(device(), [], 0).cap).toBeNull();
	});

	it("names one other agent and orders equal ones by title", () => {
		const bar = memoryBar(
			device({ agents: 3 * GIB }),
			[of("y", GIB), of("x", GIB), of("z", GIB)],
			null,
			2
		);
		expect(bar.segments.map((segment) => segment.label)).toEqual(["x", "y", "1 other agent"]);
	});

	it("keeps shares within the device", () => {
		const bar = memoryBar(device({ total: 0, agents: GIB }), [of("a", GIB)], GIB);
		expect(bar.segments[0]?.share).toBe(0);
		const over = memoryBar(
			device({ total: GIB, agents: 2 * GIB }),
			[of("a", 2 * GIB)],
			4 * GIB
		);
		expect(over.segments[0]?.share).toBe(1);
		expect(over.cap?.share).toBe(1);
	});
});

describe("pressureText", () => {
	it("names each level", () => {
		expect(pressureText("normal")).toBe("Normal");
		expect(pressureText("warning")).toBe("Warning");
		expect(pressureText("critical")).toBe("Critical");
	});
});

describe("waitingText", () => {
	it("says when the message is next", () => {
		expect(waitingText({ place: 1, frees: 1.2 * GIB })).toBe(
			"Waiting for memory. Next in line, starts when about 1.2 GB frees up."
		);
		expect(waitingText({ place: 1 })).toBe("Waiting for memory. Next in line.");
		expect(waitingText({ place: 1, frees: 0 })).toBe("Waiting for memory. Next in line.");
	});

	it("gives its place as an ordinal", () => {
		expect(waitingText({ place: 2, frees: 1.2 * GIB })).toBe(
			"Waiting for memory. 2nd in line, starts when about 1.2 GB frees up."
		);
		expect(waitingText({ place: 3, frees: null })).toBe("Waiting for memory. 3rd in line.");
		expect(waitingText({ place: 4 })).toBe("Waiting for memory. 4th in line.");
		expect(waitingText({ place: 11 })).toBe("Waiting for memory. 11th in line.");
		expect(waitingText({ place: 21 })).toBe("Waiting for memory. 21st in line.");
		expect(waitingText({ place: 22 })).toBe("Waiting for memory. 22nd in line.");
	});

	it("gives the place in other languages", () => {
		setLanguageChoice("nl");
		expect(waitingText({ place: 2 })).toBe("Wacht op geheugen. 2e in de rij.");
		setLanguageChoice("de");
		expect(waitingText({ place: 3 })).toBe("Wartet auf Arbeitsspeicher. An 3. Stelle.");
		setLanguageChoice("fr");
		expect(waitingText({ place: 2, frees: 1.2 * GIB })).toBe(
			"En attente de mémoire. 2e dans la file, démarre dès qu'environ 1,2 Go se libère."
		);
		setLanguageChoice("es");
		expect(waitingText({ place: 5 })).toBe("Esperando memoria. Puesto 5 en la cola.");
	});
});

describe("runawayText", () => {
	const runaway = (over: Partial<Runaway> & Pick<Runaway, "kind">): Runaway => ({
		process: proc({ pid: 4100, name: "vitest", memory: 5.1 * GIB, cpu: 410 }),
		since: NOW - 12 * MIN,
		cpu: 410,
		...over,
	});
	const big = usage({ memory: 6.2 * GIB, cli: 0.6 * GIB, cpu: 430 });

	it("words a memory runaway", () => {
		expect(runawayText("Fix login", big, runaway({ kind: "memory" }), NOW)).toEqual({
			title: "Fix login is using 6.2 GB",
			body: "Most of it is vitest (5.1 GB). Memory is short.",
		});
		expect(runawayText("Fix login", big, runaway({ kind: "memory" }), NOW, true).body).toBe(
			"Most of it is vitest (5.1 GB). Memory is short and other agents are waiting."
		);
	});

	it("words a CPU runaway with its minutes", () => {
		expect(runawayText("Fix login", big, runaway({ kind: "cpu" }), NOW)).toEqual({
			title: "Fix login is using 410% CPU",
			body: "It has used more than 4 cores for 12 minutes. The busiest process is vitest.",
		});
		expect(
			runawayText("Fix login", big, runaway({ kind: "cpu", since: NOW - 20_000 }), NOW).body
		).toBe("It has used more than 4 cores for 1 minute. The busiest process is vitest.");
	});

	it("words a process left running after the turn", () => {
		const left = runaway({
			kind: "leftover",
			cpu: 98.6,
			process: proc({ pid: 4200, name: "vite" }),
		});
		expect(runawayText("Fix login", big, left, NOW)).toEqual({
			title: "Fix login left vite running",
			body: "Its turn ended 12 minutes ago and vite has used 99% CPU since.",
		});
	});
});

describe("openRunaways", () => {
	it("lists every agent's runaways, newest first, with stable keys", () => {
		const view = applySnapshot({
			seq: 1,
			entities: entities({
				agents: [
					agent({
						id: "a1",
						usage: usage({
							memory: 6 * GIB,
							runaways: [
								{
									kind: "memory",
									process: proc({ pid: 7, start: 70 }),
									since: NOW - 5 * MIN,
									cpu: null,
								},
								{
									kind: "cpu",
									process: proc({ pid: 8, start: 80 }),
									since: NOW - MIN,
									cpu: 500,
								},
							],
						}),
					}),
					agent({ id: "a2", usage: null }),
					agent({
						id: "a3",
						usage: usage({
							runaways: [
								{
									kind: "leftover",
									process: proc({ pid: 9, start: 90 }),
									since: NOW - 2 * MIN,
									cpu: 90,
								},
							],
						}),
					}),
				],
			}),
		});
		expect(openRunaways(view).map((open) => open.key)).toEqual([
			"a1:cpu:8:80",
			"a3:leftover:9:90",
			"a1:memory:7:70",
		]);
		expect(openRunaways(view)[1]?.agent).toBe("a3");
	});

	it("leaves out the runaways someone cleared", () => {
		const view = applySnapshot({
			seq: 1,
			entities: entities({
				agents: [
					agent({
						id: "a1",
						usage: usage({
							runaways: [
								{
									kind: "memory",
									process: proc({ pid: 7, start: 70 }),
									since: NOW - 5 * MIN,
									cpu: null,
									cleared: true,
								},
								{
									kind: "cpu",
									process: proc({ pid: 8, start: 80 }),
									since: NOW - MIN,
									cpu: 500,
									cleared: false,
								},
							],
						}),
					}),
				],
			}),
		});
		expect(openRunaways(view).map((open) => open.key)).toEqual(["a1:cpu:8:80"]);
	});

	it("names a process by its pid and start", () => {
		expect(processKey({ pid: 12, start: 3456 })).toBe("12:3456");
	});
});
