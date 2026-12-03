// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The Composer card's HEIC switch, on a Mac only. Only a Mac reads HEIC,
// the format an iPhone saves photos in, so with it on a HEIC photo you
// attach for an agent on Linux or Windows goes as a JPEG. Off sends it as
// it is, and that agent can't read it.

import { t, useI18n } from "@maxhq/shared/i18n";
import { showFailure } from "@maxhq/shared/ui/inbox-notice";

import { useEffect, useState } from "react";

import { useServices } from "@/app/services";
import { Switch } from "@/components/ui/switch";
import { heicToJpeg, setHeicToJpeg } from "@/native/heic";
import { noticesOf } from "@/sidebar/notices";

import { Row } from "./controls";

/** The switch, or nothing where no photo converts. */
export const HeicRow = () => {
	useI18n();
	const services = useServices();
	const [on, setOn] = useState<boolean | null>(null);
	useEffect(() => {
		let live = true;
		heicToJpeg().then(
			(saved) => {
				if (live) setOn(saved);
			},
			(error: unknown) => console.warn("Couldn't read the HEIC setting", error)
		);
		return () => {
			live = false;
		};
	}, []);
	if (on === null) return null;

	const change = (next: boolean) => {
		setOn(next);
		setHeicToJpeg(next).catch((error: unknown) => {
			setOn(!next);
			const message = error instanceof Error ? error.message : String(error);
			showFailure(
				noticesOf(services),
				t("Couldn't change the HEIC setting: {{message}}", { message })
			);
		});
	};
	return (
		<Row
			title={t("Convert HEIC photos to JPEG")}
			sub={t(
				"iPhone photos are often HEIC, which only a Mac reads. On, one you attach for an agent on Linux or Windows goes as a JPEG. Off sends it as it is, and that agent can't read it."
			)}
		>
			<Switch
				aria-label={t("Convert HEIC photos to JPEG")}
				checked={on}
				onCheckedChange={change}
			/>
		</Row>
	);
};
