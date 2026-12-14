// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { gitlabUser } from "../test/pulls";
import { applySnapshot } from "../view/replica";

import {
	clientIdProblem,
	hostOf,
	hostProblem,
	hostSetupDefaults,
	hostSetupOf,
	isDefaultHostSetup,
	setupToSend,
	urlProblem,
} from "./host-setup";

describe("a host's setup", () => {
	it("starts from the defaults and resets to them", () => {
		const defaults = hostSetupDefaults("GitLab.Example.com");
		expect(defaults).toEqual({
			url: "https://gitlab.example.com",
			clientId: "",
			readOnly: false,
			caCert: null,
		});
		expect(isDefaultHostSetup("gitlab.example.com", defaults)).toBe(true);
		expect(isDefaultHostSetup("gitlab.example.com", { ...defaults, readOnly: true })).toBe(
			false
		);
	});

	it("starts from what a device signed in with", () => {
		const view = applySnapshot({
			seq: 1,
			entities: [
				gitlabUser("dev-a", "code.example.test", {
					url: "https://code.example.test/gitlab",
					method: "device_flow",
					client_id: "abc",
					read_only: true,
				}),
			],
		});
		expect(hostSetupOf(view, "code.example.test")).toEqual({
			url: "https://code.example.test/gitlab",
			clientId: "abc",
			readOnly: true,
			caCert: null,
		});
		expect(hostSetupOf(view, "gitlab.com")).toEqual(hostSetupDefaults("gitlab.com"));
	});

	it("says what won't do", () => {
		expect(hostOf(" https://GitLab.Example.com/ ")).toBe("gitlab.example.com");
		expect(hostProblem("not a host")).not.toBeNull();
		expect(hostProblem("gitlab.example.com")).toBeNull();
		expect(urlProblem("gitlab.example.com", "https://gitlab.example.com/gitlab")).toBeNull();
		expect(urlProblem("gitlab.example.com", "http://gitlab.example.com")).not.toBeNull();
		expect(urlProblem("gitlab.example.com", "https://other.example.com")).toBe(
			"That address isn't at gitlab.example.com."
		);
		expect(clientIdProblem("")).not.toBeNull();
		expect(clientIdProblem("has space")).toBe("That doesn't read as a client ID.");
		expect(clientIdProblem(" 0a1b2c ")).toBeNull();
	});

	it("sends only what isn't the default", () => {
		const host = "gitlab.example.com";
		const setup = { ...hostSetupDefaults(host), clientId: " abc " };
		expect(setupToSend(host, setup, true)).toEqual({ client_id: "abc", read_only: false });
		expect(setupToSend(host, setup, false)).toEqual({ read_only: false });
		const under = { ...setup, url: "https://gitlab.example.com/gitlab/", caCert: "PEM" };
		expect(setupToSend(host, under, false)).toEqual({
			url: "https://gitlab.example.com/gitlab",
			read_only: false,
			ca_cert: "PEM",
		});
	});
});
