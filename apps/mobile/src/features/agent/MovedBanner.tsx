// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";

import { movedBanner } from "@maxhq/shared/agent-view/move-agent";
import type { Agent } from "@maxhq/shared/bindings";
import { useI18n } from "@maxhq/shared/i18n";

import type { Screens } from "../../navigation";
import { useSteadyView } from "../../services";
import { BannerBar, BannerCard } from "../../ui/BannerCard";
import { Button } from "../../ui/Button";

/**
 * For an agent that moved to or from another device, as the desktop has
 * it: over the composer of the old one, opening the new one, and at the
 * top of the new one's feed, opening the old one.
 */
export const MovedBanner = ({ agent, way }: { agent: Agent; way: "to" | "from" }) => {
	const { t } = useI18n();
	const navigation = useNavigation<NativeStackNavigationProp<Screens>>();
	const view = useSteadyView();
	const banner = movedBanner(view, agent);
	if (banner?.way !== way) return null;
	const { other } = banner;
	const box = (
		<BannerCard
			label={banner.title}
			title={banner.title}
			body={banner.detail}
			foot={
				other ? (
					<Button
						label={way === "to" ? t("Open") : t("Open the old agent")}
						tone={way === "to" ? "primary" : "secondary"}
						small
						onPress={() => navigation.navigate("Agent", { agent: other })}
					/>
				) : null
			}
		/>
	);
	return way === "to" ? <BannerBar>{box}</BannerBar> : box;
};
