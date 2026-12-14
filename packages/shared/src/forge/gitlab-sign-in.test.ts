// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { ActionOutcome, Entity } from "../bindings";
import type { ActionResult } from "../data/source";
import { MIN, NOW } from "../test/build";
import { gitlabUser } from "../test/pulls";
import { applySnapshot } from "../view/replica";

import { gitlabStartedFrom, gitlabStateOf, signedInAt } from "./gitlab-sign-in";

const viewOf = (entities: Entity[] = []) => applySnapshot({ seq: 1, entities });

const ok = (data: object): ActionResult => ({ status: "ok", data: data as ActionOutcome });

const code = (verification_uri = "https://gitlab.example.com/oauth/device"): ActionResult =>
	ok({
		status: "device_code",
		sign_in: "sign-1",
		user_code: "ABCD-1234",
		verification_uri,
		expires_at: NOW + 15 * MIN,
	});

const HOST = "gitlab.example.com";

describe("gitlabStartedFrom", () => {
	it("waits on the code the device gave", () => {
		expect(gitlabStartedFrom(code(), "dev-box", HOST, null)).toEqual({
			state: "waiting",
			code: {
				device: "dev-box",
				signIn: "sign-1",
				userCode: "ABCD-1234",
				verificationUri: "https://gitlab.example.com/oauth/device",
				expiresAt: NOW + 15 * MIN,
				before: null,
			},
		});
	});

	it("opens no page off the host, and says why the device gave no code", () => {
		for (const uri of ["https://elsewhere.example/oauth/device", "http://gitlab.example.com/x"])
			expect(gitlabStartedFrom(code(uri), "dev-box", HOST, null)).toEqual({
				state: "failed",
				device: "dev-box",
				reason: "The device named a page that isn't on gitlab.example.com.",
			});
		expect(
			gitlabStartedFrom(ok({ status: "refused", reason: "Too old." }), "dev-box", HOST, null)
		).toEqual({ state: "failed", device: "dev-box", reason: "Too old." });
	});
});

describe("signedInAt", () => {
	it("is when the device stored its own sign-in to the host, not glab's", () => {
		const view = viewOf([
			gitlabUser("dev-box", HOST),
			gitlabUser("dev-mac", HOST, { method: "glab", read_only: true }),
		]);
		expect(signedInAt(view, "dev-box", "GitLab.Example.com")).toBe(NOW - 60 * MIN);
		expect(signedInAt(view, "dev-mac", HOST)).toBeNull();
		expect(signedInAt(view, "dev-box", "gitlab.com")).toBeNull();
	});
});

describe("gitlabStateOf", () => {
	const waiting = (before: number | null, left = ["dev-box"]) => ({
		host: HOST,
		setup: { client_id: "abc" },
		left,
		done: [],
		step: {
			state: "waiting" as const,
			code: {
				device: "dev-box",
				signIn: "sign-1",
				userCode: "ABCD-1234",
				verificationUri: "https://gitlab.example.com/oauth/device",
				expiresAt: NOW + 15 * MIN,
				before,
			},
		},
	});

	it("waits until the device stores a newer sign-in, then moves on", () => {
		expect(gitlabStateOf(null, viewOf(), NOW)).toEqual({ state: "idle" });
		expect(gitlabStateOf(waiting(null), viewOf(), NOW)).toMatchObject({ state: "waiting" });
		const signed = viewOf([gitlabUser("dev-box", HOST)]);
		expect(gitlabStateOf(waiting(NOW - 60 * MIN), signed, NOW)).toMatchObject({
			state: "waiting",
		});
		expect(gitlabStateOf(waiting(null), signed, NOW)).toEqual({
			state: "done",
			devices: ["dev-box"],
		});
		expect(gitlabStateOf(waiting(null, ["dev-box", "dev-mac"]), signed, NOW)).toEqual({
			state: "starting",
			device: "dev-mac",
		});
	});

	it("says a code ran out", () => {
		expect(gitlabStateOf(waiting(null), viewOf(), NOW + 16 * MIN)).toEqual({
			state: "expired",
			device: "dev-box",
		});
	});
});
