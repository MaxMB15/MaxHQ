// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it, vi } from "vitest";

import type { AgentId, DeviceId } from "@maxhq/shared/bindings";
import type { DataSource } from "@maxhq/shared/data/source";
import { agent, entities } from "@maxhq/shared/test/build";
import { applySnapshot } from "@maxhq/shared/view/replica";
import { createViewStore } from "@maxhq/shared/view/store";

import { boxOf, dropGoneBoxes } from "./box";
import { pickingOf } from "./picking";

const A = "agent-a" as AgentId;
const B = "agent-b" as AgentId;
const MAC = "mac" as DeviceId;

const loaded = (seq: number, ...ids: string[]) =>
	applySnapshot({ seq, entities: entities({ agents: ids.map((id) => agent({ id })) }) });

const withFile = (source: DataSource, id: AgentId) => {
	const box = boxOf(source, id, MAC);
	box.staging.getState().addReady({
		id: `ref-${id}`,
		name: "notes.txt",
		kind: "file",
		bytes: 3,
		mime: null,
		path: "/staged/notes.txt",
		thumbnail: null,
	});
	return box;
};

describe("dropGoneBoxes", () => {
	it("empties and forgets the box of an agent the view loses, until stopped", () => {
		const source = { cancelTransfer: vi.fn() } as unknown as DataSource;
		const view = createViewStore();
		const stop = dropGoneBoxes(view, source);
		const a = withFile(source, A);
		const b = withFile(source, B);
		pickingOf(b.staging)
			.getState()
			.start(() => new Promise(() => {}));

		view.setState({ view: loaded(4, A, B) });
		expect(boxOf(source, A, MAC)).toBe(a);
		view.setState({ view: loaded(5, A) });
		expect(boxOf(source, A, MAC)).toBe(a);
		expect(b.staging.getState().files).toEqual([]);
		expect(pickingOf(b.staging).getState().going).toBe(false);
		expect(boxOf(source, B, MAC)).not.toBe(b);

		stop();
		view.setState({ view: loaded(6) });
		expect(boxOf(source, A, MAC)).toBe(a);
		expect(a.staging.getState().files).toHaveLength(1);
	});
});
