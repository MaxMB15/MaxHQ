// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { Credential, Entity } from "../bindings";
import { applySnapshot, type ViewState } from "../view/replica";
import {
	CONTAINER_TOKEN_LIMITS,
	CONTAINER_TOKEN_WORDS,
	containerTokens,
	containerTokensChange,
	DEFAULT_CONTAINER_TOKENS,
	filledContainerTokens,
	isDefaultContainerTokens,
	projectPathProblem,
	rotateHourOptions,
	sameContainerTokens,
	scopesOf,
	tokenDayOptions,
} from "./container-tokens";

const credential = (id: string, kind: Credential["kind"], device = "dev-devbox"): Credential => ({
	id,
	device,
	kind,
	stored_at: 0,
	problem: null,
});

/** A view with `credentials` alone. */
const withCredentials = (credentials: Credential[]): ViewState =>
	applySnapshot({
		seq: 1,
		entities: credentials.map((one): Entity => ({ entity: "credential", ...one })),
	});

describe("container token settings", () => {
	it("default to what maxd does: a day, six hours before, with the API", () => {
		expect(DEFAULT_CONTAINER_TOKENS).toEqual({ token_days: 1, rotate_hours: 6, api: true });
		expect(filledContainerTokens(undefined)).toEqual(DEFAULT_CONTAINER_TOKENS);
		expect(isDefaultContainerTokens(filledContainerTokens({ token_days: 1 }))).toBe(true);
		expect(CONTAINER_TOKEN_LIMITS).toEqual({ days: 30, hours: 23 });
	});

	it("offer presets with the value set elsewhere, and say what a token may do", () => {
		expect(tokenDayOptions(1).map((option) => option.label)).toEqual([
			"1 day",
			"2 days",
			"7 days",
		]);
		expect(tokenDayOptions(14).map((option) => option.value)).toEqual(["1", "2", "7", "14"]);
		expect(rotateHourOptions(6).map((option) => option.label)).toEqual([
			"1 hour",
			"6 hours",
			"12 hours",
		]);
		expect(scopesOf(DEFAULT_CONTAINER_TOKENS)).toEqual([
			"read_repository",
			"write_repository",
			"api",
		]);
		expect(scopesOf({ ...DEFAULT_CONTAINER_TOKENS, api: false })).toEqual([
			"read_repository",
			"write_repository",
		]);
		expect(CONTAINER_TOKEN_WORDS.groupHint).toContain("never goes into a container");
	});

	it("fill in what a device leaves out, compare, and make the change", () => {
		const kept = filledContainerTokens({ token_days: 7, api: false });
		expect(kept.rotate_hours).toBe(6);
		expect(sameContainerTokens(kept, DEFAULT_CONTAINER_TOKENS)).toBe(false);
		expect(containerTokensChange(kept)).toEqual({ field: "gitlab_containers", value: kept });
	});

	it("list a device's tokens, the ones you gave first, without the tokens", () => {
		const view = withCredentials([
			credential("made", {
				type: "gitlab_project",
				host: "gitlab.com",
				path: "group/app",
				workspace: "ws-1",
				name: "MaxHQ workspace mhq-app",
				scopes: ["read_repository", "write_repository", "api"],
				expires_at: 1_800_000_000_000,
			}),
			credential("given", {
				type: "gitlab_project",
				host: "gitlab.com",
				path: "group/app",
				scopes: ["write_repository"],
			}),
			credential(
				"elsewhere",
				{ type: "gitlab_project", host: "gitlab.com", path: "group/other", scopes: [] },
				"dev-mac"
			),
		]);
		const tokens = containerTokens(view, "dev-devbox");
		expect(tokens.map((token) => token.credential)).toEqual(["given", "made"]);
		expect(tokens[0]).toMatchObject({ workspace: null, name: null, expiresAt: null });
		expect(tokens[1]).toMatchObject({
			workspace: "ws-1",
			name: "MaxHQ workspace mhq-app",
			expiresAt: 1_800_000_000_000,
		});
	});

	it("take a project's full path only", () => {
		expect(projectPathProblem("group/app")).toBeNull();
		expect(projectPathProblem("/group/sub/app/")).toBeNull();
		expect(projectPathProblem("app")).toContain("full path");
		expect(projectPathProblem("group/my app")).toContain("full path");
	});
});
