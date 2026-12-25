// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Agent views on their own, on the sample data, for a look without the rest
// of the app. Only the dev server serves this page, at
// /src/agent-view/dev/preview.html. Add `?agents=a,b` to pick the views, or
// `?bench` to open eight and run the benchmark, with `&runs=2` to run it
// twice, `&only=resizing` to run only the phases with that in their names,
// and `&report=<url>` to post the results there. `&dock` lays the views out
// in dockview panes, as the app does, instead of a plain grid, and
// `&deferred` leaves their layout to dockview alone, a frame late, to compare.
// `&cards` gives every view several cards over and under its conversation.

import { formatNumber } from "@maxhq/shared/i18n";
import {
	DockviewReact,
	type DockviewApi,
	type DockviewReadyEvent,
	type IDockviewPanelProps,
} from "dockview-react";
import "dockview-react/dist/styles/dockview.css";
import { initInline as loadQuietmark } from "@quietmark/core/inline";
import { StrictMode, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";

import { ServicesProvider, useView } from "@/app/services";
import { mockSource } from "@/data/mock-source";
import { listening, runawayUsage } from "@/dev/crowded";
import {
	createMockTimelines,
	LONG_HISTORY,
	MOCK_CLIENT,
	STREAMING,
} from "@maxhq/shared/data/mock-timeline";
import type { DataSource } from "@maxhq/shared/data/source";
import type { Delta, Entity } from "@maxhq/shared/bindings";
import "@/styles/globals.css";
import "@/main-area/panes.css";
import { useDockSize } from "@/main-area/dock-size";

import { AgentView } from "../agent-view";
import { type BenchResult, reportErrors, runBench } from "./bench";

// Agents MaxHQ holds here, so their cards can be answered.
const HELD = new Set([
	"agent-usage-popover",
	"agent-hdr",
	"agent-release",
	"agent-sync-drift",
	STREAMING,
]);
// A session from a terminal that has ended, for the banner that offers to continue it.
const ENDED = "agent-sidebar-sort";

const PREVIEW = ["agent-usage-popover", "agent-hdr"];
const BENCH = [
	LONG_HISTORY,
	STREAMING,
	"agent-usage-popover",
	"agent-hdr",
	"agent-release",
	"agent-sync-drift",
	"agent-bindings",
	ENDED,
];

// A process that uses too much memory, a stopped agent and a clone that failed.
const crowded = (entity: Entity, now: number): Entity => {
	if (entity.entity === "workspace")
		return Object.assign({}, entity, {
			clone: { state: { state: "failed", reason: "the remote hung up unexpectedly" } },
		});
	if (entity.entity !== "agent") return entity;
	return {
		...entity,
		control: "held",
		activity: { state: "paused", reason: "by_you" },
		usage: runawayUsage(now),
	};
};
const CARDS = new URLSearchParams(location.search).has("cards");

const adjust = (entity: Entity, now: number): Entity => {
	if (CARDS) return crowded(entity, now);
	if (entity.entity !== "agent") return entity;
	if (HELD.has(entity.id)) return { ...entity, control: "held" };
	if (entity.id === ENDED) {
		return {
			...entity,
			link: { state: "down", reason: "exited", since: now - 2 * 60_000 },
			vendor_session_id: entity.vendor_session_id ?? "6b1f0c2e-58a4-4d7e-9a35-0e8f2b7d41c9",
		};
	}
	return entity;
};

// While an agent streams, the manager sends it up to four times a second, for
// its context, and the sample data only every few seconds. The preview sends
// the streaming agent that often, so the views pay for each send as in the app.
const PACE_MS = 250;

const previewSource = (): DataSource => {
	const base = mockSource();
	const timelines = createMockTimelines({ now: Date.now, stream: true });
	// The preview numbers the deltas itself, since it adds its own.
	let seq = 0;
	let streaming: Entity | undefined;
	const shown = (entity: Entity): Entity => {
		const shown = adjust(entity, Date.now());
		if (shown.entity === "agent" && shown.id === STREAMING) streaming = shown;
		return shown;
	};
	return {
		...base,
		snapshot: async () => {
			const snapshot = await base.snapshot();
			const entities = snapshot.entities.map(shown);
			// And a port at the top of each.
			const ports = entities.flatMap((entity): Entity[] =>
				CARDS && entity.entity === "agent"
					? [{ entity: "listening_port", ...listening(Date.now(), entity) }]
					: []
			);
			return { ...snapshot, seq, entities: [...entities, ...ports] };
		},
		subscribe: async (onDelta) => {
			const send = (changes: Delta["changes"]) => {
				seq += 1;
				onDelta({ seq, changes });
			};
			const stop = await base.subscribe((delta) =>
				send(
					delta.changes.map((change) =>
						change.op === "upsert" ? { ...change, value: shown(change.value) } : change
					)
				)
			);
			const pace = setInterval(() => {
				if (streaming?.entity !== "agent" || !streaming.context) return;
				const context = {
					...streaming.context,
					used_tokens: streaming.context.used_tokens + 40,
				};
				// A copy, as each send from the manager is parsed afresh.
				const value: Entity = structuredClone({
					...streaming,
					context,
					last_activity_at: Date.now(),
				});
				send([{ op: "upsert", value: shown(value) }]);
			}, PACE_MS);
			return () => {
				clearInterval(pace);
				stop();
			};
		},
		openTimeline: async (agent, onUpdate) => timelines.open(agent, onUpdate),
		loadOlder: async (agent, before) => timelines.older(agent, before),
		answer: async (attention, answer) => {
			timelines.decide(attention, answer, MOCK_CLIENT);
			return { status: "ok", data: { status: "done" } };
		},
	};
};

const Pane = ({ id }: { id: string }) => {
	const agent = useView((s) => s.view.tables.agent.get(id));
	return (
		<div data-agent={id} className="h-full min-h-0 min-w-0 bg-background">
			{agent ? (
				<AgentView agent={agent} />
			) : (
				<p className="p-4 text-[12px] text-muted-foreground">No agent {id}</p>
			)}
		</div>
	);
};

const DockPane = ({ params }: IDockviewPanelProps<{ id: string }>) => <Pane id={params.id} />;

// The views in dockview panes, four to a row, the way the app splits them.
// `deferred` leaves the layout to dockview alone, a frame late, to compare.
const Dock = ({
	ids,
	columns,
	deferred,
}: {
	ids: readonly string[];
	columns: number;
	deferred: boolean;
}) => {
	const [api, setApi] = useState<DockviewApi | null>(null);
	const root = useRef<HTMLDivElement>(null);
	useDockSize(deferred ? null : api, root);
	const onReady = ({ api }: DockviewReadyEvent) => {
		setApi(api);
		ids.forEach((id, n) => {
			const above = n >= columns ? ids[n - columns] : undefined;
			const left = n % columns > 0 ? ids[n - 1] : undefined;
			api.addPanel({
				id,
				component: "agent",
				params: { id },
				title: id,
				position: above
					? { referencePanel: above, direction: "below" }
					: left
						? { referencePanel: left, direction: "right" }
						: undefined,
			});
		});
	};
	return (
		<DockviewReact
			ref={root}
			theme={{ name: "maxhq", className: "dockview-theme-maxhq", gap: 4 }}
			components={{ agent: DockPane }}
			onReady={onReady}
		/>
	);
};

const Results = ({ results }: { results: readonly BenchResult[] }) => (
	<table className="absolute top-2 right-2 z-50 rounded-md border border-input bg-popover text-[11.5px] tabular-nums shadow-lg [&_td]:px-2 [&_td]:py-0.5 [&_th]:px-2 [&_th]:py-1 [&_th]:text-left">
		<thead>
			<tr>
				<th>Phase</th>
				<th>Frames</th>
				<th>p50 ms</th>
				<th>p95 ms</th>
				<th>Max ms</th>
				<th>Dropped</th>
				<th>Stale</th>
			</tr>
		</thead>
		<tbody>
			{results.map((r) => (
				<tr key={r.phase}>
					<td>{r.phase}</td>
					<td>{r.frames}</td>
					<td>
						{formatNumber(r.p50, {
							minimumFractionDigits: 1,
							maximumFractionDigits: 1,
						})}
					</td>
					<td>
						{formatNumber(r.p95, {
							minimumFractionDigits: 1,
							maximumFractionDigits: 1,
						})}
					</td>
					<td>
						{formatNumber(r.max, {
							minimumFractionDigits: 1,
							maximumFractionDigits: 1,
						})}
					</td>
					<td>{r.dropped}</td>
					<td>{r.stale ?? ""}</td>
				</tr>
			))}
		</tbody>
	</table>
);

const Preview = ({ bench }: { bench: boolean }) => {
	const params = new URLSearchParams(location.search);
	const ids = bench ? BENCH : (params.get("agents")?.split(",") ?? PREVIEW);
	const [results, setResults] = useState<readonly BenchResult[] | null>(null);

	useEffect(() => {
		if (!bench) return;
		let stopped = false;
		const runs = Number(params.get("runs") ?? 1);
		void runBench(params.get("report"), runs, params.get("only")).then((r) => {
			if (!stopped) setResults(r);
		});
		return () => {
			stopped = true;
		};
		// The page runs it once.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	const columns = Math.min(ids.length, 4);
	const rows = Math.ceil(ids.length / columns);
	if (params.has("dock"))
		return (
			<div data-bench-area className="relative h-full bg-background">
				<Dock ids={ids} columns={columns} deferred={params.has("deferred")} />
				{results ? <Results results={results} /> : null}
			</div>
		);
	return (
		<div
			data-bench-area
			className="relative grid h-full gap-px bg-border"
			style={{
				gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
				gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))`,
			}}
		>
			{ids.map((id) => (
				<Pane key={id} id={id} />
			))}
			{results ? <Results results={results} /> : null}
		</div>
	);
};

// The text boxes draw Markdown with Quietmark, whose core has to load before
// anything draws, as in the app.
loadQuietmark();

const source = previewSource();
const bench = new URLSearchParams(location.search).has("bench");
if (bench) reportErrors(new URLSearchParams(location.search).get("report"));

createRoot(document.getElementById("root")!).render(
	<StrictMode>
		<ServicesProvider source={source}>
			<Preview bench={bench} />
		</ServicesProvider>
	</StrictMode>
);
