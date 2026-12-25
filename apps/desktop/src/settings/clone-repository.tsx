// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Cloning a repository from its address, at the end of the Projects card, for
// one you want on a device before you start an agent in it. The clones that
// run, failed or were stopped show under it, also one the New agent form
// started, until they're done or you remove them.

import { useServices, useView } from "@/app/services";
import { CloneBanner } from "@/agent-view/clone-banner";
import { cn } from "@/lib/utils";
import { CloneFields, useCheckout } from "@/new-agent/clone-fields";
import { canClone } from "@maxhq/shared/clone/clone-form";
import { useCloneForm } from "@maxhq/shared/clone/use-clone-form";
import { t, useI18n } from "@maxhq/shared/i18n";
import { all } from "@maxhq/shared/view/replica";
import { deviceName } from "@maxhq/shared/view/select";
import { checkoutOf } from "@maxhq/shared/workspaces/copy";
import { cloneOf } from "@maxhq/shared/workspaces/state";

import { PRIMARY, Row, SECONDARY } from "./controls";

/** The Clone a repository row, with its fields once it's open. */
export const CloneRepository = () => {
	useI18n();
	const { source } = useServices();
	const view = useView((s) => s.view);
	const form = useCloneForm({ source, view, onCloning: () => {} });
	const use = useCheckout();
	const clones = all(view, "workspace").filter((w) => cloneOf(w) !== null);
	if (!form.open && clones.length === 0 && !canClone(view)) return null;
	return (
		<>
			<Row
				title={t("Clone a repository")}
				sub={t("From GitHub, GitLab or another git server, by its address.")}
			>
				<button
					type="button"
					aria-expanded={form.open}
					className={SECONDARY}
					disabled={form.busy}
					onClick={() => form.show(!form.open)}
				>
					{form.open ? t("Cancel") : t("Clone…")}
				</button>
			</Row>
			{form.open ? (
				<form
					className="flex flex-col gap-3 px-4 pb-3"
					onSubmit={(e) => {
						e.preventDefault();
						void form.clone();
					}}
				>
					<CloneFields form={form} onUse={use} />
					<div className="flex items-center justify-end gap-2">
						<p
							role="status"
							className={cn(
								"min-w-0 flex-1 text-[11.5px]",
								form.failed ? "text-status-error-text" : "text-muted-foreground"
							)}
						>
							{form.status}
						</p>
						<button type="submit" className={PRIMARY} disabled={!form.ready}>
							{form.busy ? t("Starting") : t("Clone")}
						</button>
					</div>
				</form>
			) : null}
			{clones.map((workspace) => (
				<div key={workspace.id} className="flex flex-col gap-1.5 px-4 pb-3">
					<p className="truncate text-[11.5px] text-muted-foreground">
						{t("{{path}} on {{device}}", {
							path: checkoutOf(workspace),
							device: deviceName(view, workspace.device),
						})}
					</p>
					<CloneBanner workspace={workspace.id} />
				</div>
			))}
		</>
	);
};
