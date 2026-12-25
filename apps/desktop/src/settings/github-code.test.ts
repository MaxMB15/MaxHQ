// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The device code steps GitHub and GitLab share, run through GitHub's hook.

import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ActionResult } from "@maxhq/shared/data/source";
import { CODE_CHECK_MS } from "@maxhq/shared/forge/device-code";
import { useGithubSignIn } from "@maxhq/shared/settings/github-sign-in";
import { EMPTY_VIEW } from "@maxhq/shared/view/replica";

const code = (signIn: string) =>
	({
		status: "ok",
		data: {
			status: "device_code",
			sign_in: signIn,
			user_code: "WDJB-MJHT",
			verification_uri: "https://github.com/login/device",
			expires_at: Date.now() + 15 * 60_000,
		},
	}) as ActionResult;

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	vi.useRealTimers();
});

const signIn = () => {
	const answers: ((result: ActionResult) => void)[] = [];
	const source = {
		beginGithubSignIn: vi.fn(
			() => new Promise<ActionResult>((resolve) => answers.push(resolve))
		),
		checkGithubSignIn: vi.fn(async (): Promise<ActionResult> => ({
			status: "ok",
			data: { status: "done" },
		})),
		cancelGithubSignIn: vi.fn(async (): Promise<ActionResult> => ({
			status: "ok",
			data: { status: "done" },
		})),
	};
	const hook = renderHook(() => useGithubSignIn(source, EMPTY_VIEW)).result;
	return { source, hook, answers };
};

describe("a device code sign-in", () => {
	it("leaves out a code that comes back after you canceled", async () => {
		const { hook, answers } = signIn();
		act(() => void hook.current.begin("dev-box"));
		expect(hook.current.state).toEqual({ state: "starting", device: "dev-box" });
		await act(() => hook.current.cancel());
		await act(async () => answers[0]!(code("one")));
		expect(hook.current.state).toEqual({ state: "idle" });
	});

	it("keeps the last device's code when you begin again", async () => {
		const { hook, answers } = signIn();
		act(() => void hook.current.begin("dev-box"));
		act(() => void hook.current.begin("dev-mac"));
		await act(async () => answers[1]!(code("two")));
		await act(async () => answers[0]!(code("one")));
		expect(hook.current.state).toMatchObject({ state: "waiting", device: "dev-mac" });
	});

	it("asks the device now and then, and says why GitHub turned the code down", async () => {
		const { source, hook, answers } = signIn();
		act(() => void hook.current.begin("dev-box"));
		await act(async () => answers[0]!(code("one")));
		await act(() => vi.advanceTimersByTimeAsync(CODE_CHECK_MS));
		expect(source.checkGithubSignIn).toHaveBeenCalledWith("dev-box", "one");
		expect(hook.current.state.state).toBe("waiting");
		source.checkGithubSignIn.mockResolvedValue({
			status: "ok",
			data: { status: "refused", reason: "The sign-in was declined." },
		});
		await act(() => vi.advanceTimersByTimeAsync(CODE_CHECK_MS));
		expect(hook.current.state).toEqual({
			state: "failed",
			device: "dev-box",
			reason: "The sign-in was declined.",
		});
	});

	it("goes on waiting when a check doesn't get through", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const { source, hook, answers } = signIn();
		source.checkGithubSignIn.mockRejectedValue(new Error("No link"));
		act(() => void hook.current.begin("dev-box"));
		await act(async () => answers[0]!(code("one")));
		await act(() => vi.advanceTimersByTimeAsync(CODE_CHECK_MS));
		expect(hook.current.state.state).toBe("waiting");
		expect(warn).toHaveBeenCalled();
		warn.mockRestore();
	});
});
