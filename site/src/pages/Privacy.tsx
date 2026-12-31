// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { Cards } from "../components/Cards";
import { CodeIcon, DirectIcon, LockIcon, PromptIcon, ShieldIcon } from "../components/icons";
import { PageHead } from "../components/PageHead";
import { SectionHead } from "../components/SectionHead";
import { useI18n } from "../lib/i18n";
import { fileUrl, issuesUrl, useSite } from "../lib/site";

const SECTION = "clamp(28px, 3.4vw, 40px)";

/** The message crates/app/src/counting.rs sends, whose tests hold its bytes. */
const MESSAGE = '{"system":"mac","version":"1.2.0","week":true,"month":false,"stayed":false}';

const Points = ({ items }: { items: string[] }) => (
	<div className="card notes-card">
		<ul>
			{items.map((item) => (
				<li key={item}>{item}</li>
			))}
		</ul>
	</div>
);

/**
 * The privacy policy, which the apps and the stores link to. What the app
 * sends and what the counter does with it are listed in full, so a change
 * to crates/app/src/counting.rs or counter/ needs one here.
 */
export const Privacy = ({ updated }: { updated: string }) => {
	const { t } = useI18n();
	const site = useSite();
	return (
		<>
			<div className="wrap" style={{ paddingTop: 56, paddingBottom: 40 }}>
				<PageHead
					eyebrow={t("Privacy")}
					title={t("One thing we'd like to know, and only if you say yes.")}
				>
					<p className="lede">
						{t(
							"MaxHQ has no account, no ads and no analytics company in it. Your code, your prompts and what your agents do never reach us. The app can tell us one thing, after you say yes: that someone uses it, and never how."
						)}
					</p>
					<p className="small" style={{ margin: 0 }}>
						{t("Last updated {{date}}", { date: updated })}
					</p>
				</PageHead>
			</div>

			<div className="wrap page" style={{ gap: 96 }}>
				<section id="message" aria-labelledby="message-title" className="stack">
					<SectionHead
						id="message-title"
						icon={<PromptIcon />}
						eyebrow={t("What's sent")}
						title={t("One short message on a day you use it")}
						size={SECTION}
					>
						<p className="lede">
							{t(
								"The app asks once, after an agent has finished a turn. Until you say yes it sends nothing, not even that it asked. No and closing the question mean the same, and it doesn't ask again."
							)}
						</p>
					</SectionHead>
					<figure className="card keyline">
						<figcaption className="small">
							{t("The whole message, at most once a day")}
						</figcaption>
						<code className="keyline-code mono">{MESSAGE}</code>
					</figure>
					<Cards
						items={[
							{
								title: t("The system"),
								body: t("One of mac, windows, linux, ios and android."),
							},
							{
								title: t("The version"),
								body: t("Which MaxHQ it is, as three numbers."),
							},
							{
								title: t("New, or still here"),
								body: t(
									"Three yeses or noes: the first message this week, the first this month, and, once only, the first after 30 days. Your device works them out itself, so it needs no ID."
								),
							},
							{
								title: t("Never in it"),
								body: t(
									"No name, account or ID, no computer name, language or location, and nothing about your code, prompts, projects, agents, models or devices."
								),
							},
						]}
					/>
				</section>

				<section id="handling" aria-labelledby="handling-title" className="stack">
					<SectionHead
						id="handling-title"
						icon={<LockIcon />}
						eyebrow={t("What happens to it")}
						title={t("It adds one to a total, and then it's gone")}
						size={SECTION}
					/>
					<Points
						items={[
							t(
								"We only ever count that someone uses MaxHQ, never how: not which agents, models or features, not even as a number."
							),
							t(
								"Our counter adds one to that day's total for your system and version, and doesn't keep the message. We can't tell which messages came from the same device."
							),
							t(
								"Everything sent over the internet comes from an IP address. Our counter doesn't read it, and its logs are off. Cloudflare, which runs the counter for us, handles the address to deliver the message, under its own privacy policy."
							),
							t(
								"The totals are stored in the EU. We keep them to see how many people use MaxHQ, on what, and in which version."
							),
							t(
								"The totals count devices. A Mac and a phone count as two, and servers and containers never count, since maxd sends nothing."
							),
							t(
								"Your answer and the last message stay on your device, so Settings can show you what was sent and when, word for word. The day of the first one stays there too, until the message after 30 days is sent or you say no."
							),
						]}
					/>
				</section>

				<section id="choice" aria-labelledby="choice-title" className="stack">
					<SectionHead
						id="choice-title"
						icon={<ShieldIcon />}
						eyebrow={t("Your choice")}
						title={t("Change your mind at any time")}
						size={SECTION}
					/>
					<Points
						items={[
							t(
								"We count you only with your consent. That's also our legal ground for it under the GDPR and the ePrivacy rules in the EU. MaxHQ works exactly the same without it."
							),
							t(
								"Turn off Count this device in Settings, under Privacy, and it stops at once, even for a message on its way."
							),
							t(
								"On computers you manage for others, set MAXHQ_NO_COUNTING=1 or DO_NOT_TRACK=1 where MaxHQ starts. Then it never asks there and never counts."
							),
							t(
								"Nothing in the totals leads back to you, so there's nothing in them we could look up, correct or delete for you."
							),
							t("A copy you build yourself never asks and never counts."),
						]}
					/>
				</section>

				<section id="others" aria-labelledby="others-title" className="stack">
					<SectionHead
						id="others-title"
						icon={<DirectIcon />}
						eyebrow={t("Who else it talks to")}
						title={t("Your devices, and the services you use")}
						size={SECTION}
					>
						<p className="lede">
							{t(
								"None of this goes through us. Each service handles what it gets under its own privacy policy."
							)}
						</p>
					</SectionHead>
					<Cards
						items={[
							{
								title: t("The agents' makers"),
								body: t(
									"Each agent CLI talks to its own maker, such as Anthropic, OpenAI or Cursor, with your account, as it does without MaxHQ. maxd also asks them how much of your limits is left."
								),
							},
							{
								title: t("Services you connect"),
								body: t(
									"GitHub, GitLab, OpenRouter, model servers and webhooks, once you set them up."
								),
							},
							{
								title: t("Updates and downloads"),
								body: t(
									"MaxHQ looks for new versions on GitHub, and gets the CLIs, tools and models you ask for from the sites that offer them."
								),
							},
							{
								title: t("Apple and Google"),
								body: t(
									"Phone pushes go through them, sealed to your phone's key. MaxHQ sends no crash reports, but TestFlight shares those of a beta, and how often you open it, with its developer."
								),
							},
						]}
					/>
				</section>

				<section id="check" aria-labelledby="check-title" className="stack">
					<SectionHead
						id="check-title"
						icon={<CodeIcon />}
						eyebrow={t("Check it, or ask")}
						title={t("You don't have to take our word for it")}
						size={SECTION}
					/>
					<div className="card source-card">
						<p style={{ margin: 0, color: "#b8c0cc", flex: "1 1 420px" }}>
							{t(
								"We are Max Boksem, who makes MaxHQ. The code that sends the message and the code that counts it are both public. For a question, open an issue on GitHub. Issues are public too, so leave out anything private."
							)}
						</p>
						<div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
							<a
								className="btn btn-s"
								href={fileUrl(site, "crates/app/src/counting.rs")}
							>
								{t("What the app sends")}
							</a>
							<a className="btn btn-s" href={fileUrl(site, "counter/src/index.ts")}>
								{t("What the counter does")}
							</a>
							<a className="btn btn-s" href={issuesUrl(site)}>
								{t("Ask a question")}
							</a>
						</div>
					</div>
				</section>
			</div>
		</>
	);
};
