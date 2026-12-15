// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from "vitest";

import { Shell } from "@/App";
import { ServicesProvider } from "@/app/services";
import { mockSource } from "@/data/mock-source";
import { openLogin } from "@/test/settings";
import { SIGN_IN_MS } from "@maxhq/shared/data/mock-pulls";
import { DEVBOX, MAC } from "@maxhq/shared/data/mock-view";
import { GITLAB_CHECK_MS } from "@maxhq/shared/forge/gitlab-sign-in";
import type { ActionResult } from "@maxhq/shared/data/source";
import { FixedNow } from "@maxhq/shared/lib/clock";
import { NOW } from "@maxhq/shared/test/build";
import { createUiStore } from "@maxhq/shared/ui/store";

const CODE_PAGE = "https://gitlab.com/oauth/device";

let opened: MockInstance<typeof window.open>;

beforeEach(() => {
	opened = vi.spyOn(window, "open").mockImplementation(() => null);
});

afterEach(() => {
	opened.mockRestore();
});

const renderGitlab = async () => {
	const source = mockSource({ now: () => NOW, tick: false });
	render(
		<FixedNow value={NOW}>
			<ServicesProvider source={source} ui={createUiStore()}>
				<Shell />
			</ServicesProvider>
		</FixedNow>
	);
	await screen.findAllByRole("button", { name: /devbox/ });
	const dialog = await openLogin("GitLab");
	const form = within(dialog).getByRole("region", { name: "Sign in to a GitLab" });
	return { source, dialog, form };
};

describe("the GitLab page", () => {
	it("shows the steps for your own OAuth application", async () => {
		const { dialog } = await renderGitlab();
		const steps = within(dialog).getByRole("region", { name: "Steps for GitLab" });
		expect(steps).toHaveTextContent("Untick Confidential.");
		expect(steps).toHaveTextContent("read_api");
		expect(
			within(dialog).getByText("No device is signed in to a GitLab yet.")
		).toBeInTheDocument();
	});

	it("signs this computer in through the device flow, then lists it under its host", async () => {
		const { source, dialog, form } = await renderGitlab();
		const begin = vi.spyOn(source, "beginForgeSignIn");
		expect(within(form).getByRole("combobox", { name: "Host" })).toHaveValue("gitlab.com");
		const signIn = within(form).getByRole("button", { name: "Sign in on Mac" });
		expect(signIn).toBeDisabled();

		fireEvent.change(within(form).getByRole("textbox", { name: "Client ID" }), {
			target: { value: "app-client-id" },
		});
		fireEvent.click(signIn);

		expect(await within(form).findByText("GLAB-2026")).toBeInTheDocument();
		expect(begin).toHaveBeenCalledWith(MAC, "gitlab", "gitlab.com", {
			client_id: "app-client-id",
			read_only: false,
		});
		expect(opened).toHaveBeenCalledWith(CODE_PAGE, "_blank", "noreferrer");
		expect(within(form).getByText(/for Mac, then click Authorize/)).toBeInTheDocument();

		expect(
			await within(form).findByText(
				"Signed in to gitlab.com on Mac.",
				{},
				{ timeout: SIGN_IN_MS + 2000 }
			)
		).toBeInTheDocument();
		const host = within(dialog).getByRole("region", { name: "Signed in to gitlab.com" });
		const row = within(host).getByRole("group", { name: "On Mac" });
		expect(row).toHaveTextContent("Through your OAuth application");
		expect(row).toHaveTextContent("Signed in as @example-user");

		fireEvent.click(within(form).getByRole("button", { name: "Done" }));
		expect(within(form).getByRole("textbox", { name: "Client ID" })).toHaveValue(
			"app-client-id"
		);
	}, 10_000);

	it("signs each ticked device in one after the other, each with its own code", async () => {
		const { source, form } = await renderGitlab();
		const begin = vi.spyOn(source, "beginForgeSignIn");
		fireEvent.click(within(form).getByRole("checkbox", { name: "devbox" }));
		fireEvent.change(within(form).getByRole("textbox", { name: "Client ID" }), {
			target: { value: "app-client-id" },
		});
		fireEvent.click(within(form).getByRole("button", { name: "Sign in" }));

		await within(form).findByText("GLAB-2026");
		expect(begin).toHaveBeenCalledTimes(1);
		expect(
			within(form).getByText(/Then (Mac|devbox), each with a code of its own/)
		).toBeInTheDocument();
		await waitFor(() => expect(begin).toHaveBeenCalledTimes(2), {
			timeout: SIGN_IN_MS + 2000,
		});
		expect(new Set(begin.mock.calls.map((call) => call[0]))).toEqual(new Set([MAC, DEVBOX]));
		expect(
			await within(form).findByText(
				/^Signed in to gitlab.com on/,
				{},
				{ timeout: SIGN_IN_MS + 2000 }
			)
		).toHaveTextContent(/Mac/);
	}, 15_000);

	it("says why when GitLab turns the code down, and tries again", async () => {
		const denied: ActionResult = {
			status: "ok",
			data: { status: "refused", reason: "The sign-in was canceled on GitLab." },
		};
		const { source, form } = await renderGitlab();
		const begin = vi.spyOn(source, "beginForgeSignIn");
		vi.spyOn(source, "checkForgeSignIn").mockResolvedValue(denied);
		fireEvent.change(within(form).getByRole("textbox", { name: "Client ID" }), {
			target: { value: "app-client-id" },
		});
		fireEvent.click(within(form).getByRole("button", { name: "Sign in on Mac" }));
		await within(form).findByText("GLAB-2026");
		expect(
			await within(form).findByText(
				"Mac: The sign-in was canceled on GitLab.",
				{},
				{ timeout: GITLAB_CHECK_MS + 500 }
			)
		).toBeInTheDocument();
		fireEvent.click(within(form).getByRole("button", { name: "Try again" }));
		await waitFor(() => expect(begin).toHaveBeenCalledTimes(2));
	});

	it("signs in with a pasted token, read only and with your own CA, then forgets it", async () => {
		const { source, dialog, form } = await renderGitlab();
		const setToken = vi.spyOn(source, "setForgeToken");
		const forget = vi.spyOn(source, "forgetForgeSignIn");
		fireEvent.change(within(form).getByRole("combobox", { name: "Host" }), {
			target: { value: "code.example.test" },
		});
		expect(within(form).getByRole("textbox", { name: "Where GitLab is" })).toHaveValue(
			"https://code.example.test"
		);
		fireEvent.click(within(form).getByRole("button", { name: "Token" }));
		fireEvent.click(within(form).getByRole("switch", { name: "Read only" }));
		const pem = "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n";
		fireEvent.change(within(form).getByLabelText("CA certificate file"), {
			target: { files: [new File([pem], "ca.pem", { type: "application/x-pem-file" })] },
		});
		expect(
			await within(form).findByText("A certificate of your own, besides the system's roots")
		).toBeInTheDocument();
		const reset = within(form).getByRole("button", { name: "Reset to default" });
		expect(reset).toBeEnabled();

		const field = within(form).getByLabelText("Token");
		fireEvent.input(field, { target: { value: " test-not-a-real-token \n" } });
		fireEvent.click(within(form).getByRole("button", { name: "Send" }));

		await waitFor(() =>
			expect(setToken).toHaveBeenCalledWith(
				MAC,
				"gitlab",
				"code.example.test",
				"test-not-a-real-token",
				{ read_only: true, ca_cert: pem }
			)
		);
		expect(field).toHaveValue("");
		const host = await within(dialog).findByRole("region", {
			name: "Signed in to code.example.test",
		});
		const row = within(host).getByRole("group", { name: "On Mac" });
		expect(row).toHaveTextContent("With a token you made");
		expect(row).toHaveTextContent("Reads only");
		expect(row).toHaveTextContent("Trusts your own CA certificate");

		fireEvent.click(within(row).getByRole("button", { name: "Forget" }));
		const buttons = within(row).getAllByRole("button", { name: "Forget" });
		fireEvent.click(buttons[buttons.length - 1]!);
		await waitFor(() =>
			expect(forget).toHaveBeenCalledWith(MAC, "gitlab", "code.example.test")
		);
		expect(
			await within(dialog).findByText("No device is signed in to a GitLab yet.")
		).toBeInTheDocument();
	});

	it("puts a host's setup back with Reset to default, and says what's wrong with a host", async () => {
		const { form } = await renderGitlab();
		const reset = within(form).getByRole("button", { name: "Reset to default" });
		expect(reset).toBeDisabled();
		fireEvent.change(within(form).getByRole("textbox", { name: "Where GitLab is" }), {
			target: { value: "https://gitlab.com/sub" },
		});
		fireEvent.click(within(form).getByRole("switch", { name: "Read only" }));
		expect(reset).toBeEnabled();
		fireEvent.click(reset);
		expect(within(form).getByRole("textbox", { name: "Where GitLab is" })).toHaveValue(
			"https://gitlab.com"
		);
		expect(within(form).getByRole("switch", { name: "Read only" })).not.toBeChecked();
		expect(reset).toBeDisabled();

		fireEvent.change(within(form).getByRole("textbox", { name: "Where GitLab is" }), {
			target: { value: "https://elsewhere.example.com" },
		});
		expect(within(form).getByText("That address isn't at gitlab.com.")).toBeInTheDocument();
		fireEvent.change(within(form).getByRole("combobox", { name: "Host" }), {
			target: { value: "not a host" },
		});
		expect(
			within(form).getByText("Type a host, such as gitlab.example.com.")
		).toBeInTheDocument();
	});
});
