// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Draws the README's metric badges as SVG files in the site-data branch. The
// README links them by a relative path into that branch,
// ../../raw/site-data/badges/<name>.svg, the same way it links the releases,
// so no tracked file names the repository's owner and no badge service sits in
// between. The jobs that write site-data run this just before they publish:
//
//   node scripts/site/badges.mjs --data <dataDir>
//
// It reads <dataDir>/quality/latest.json and <dataDir>/downloads/latest.json
// and replaces <dataDir>/badges/. A missing file or an unmeasured number gives
// a grey "pending" badge instead of failing the job.

import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

// The colours badges conventionally use, so these sit well next to the CI
// badge and any other badge in the row.
const COLORS = {
	brightgreen: "#4c1",
	green: "#97ca00",
	yellowgreen: "#a4a61d",
	yellow: "#dfb317",
	orange: "#fe7d37",
	red: "#e05d44",
	blue: "#007ec6",
	lightgrey: "#9f9f9f",
	label: "#555",
};

// Advance widths of printable ASCII (space to tilde) in Verdana at 11px,
// measured from the font. Verdana is what badges are drawn in, and each half
// of a badge is sized to its text, so the widths have to be close.
const VERDANA_11 = [
	3.87, 4.33, 5.05, 9.0, 6.99, 11.84, 7.99, 2.95, 5.0, 5.0, 6.99, 9.0, 4.0, 5.0, 4.0, 5.0, 6.99,
	6.99, 6.99, 6.99, 6.99, 6.99, 6.99, 6.99, 6.99, 6.99, 5.0, 5.0, 9.0, 9.0, 9.0, 6.0, 11.0, 7.52,
	7.54, 7.68, 8.48, 6.96, 6.32, 8.53, 8.27, 4.63, 5.0, 7.62, 6.12, 9.27, 8.23, 8.66, 6.63, 8.66,
	7.65, 7.52, 6.78, 8.05, 7.52, 10.88, 7.54, 6.77, 7.54, 5.0, 5.0, 5.0, 9.0, 6.99, 6.99, 6.61,
	6.85, 5.73, 6.85, 6.55, 3.87, 6.85, 6.96, 3.02, 3.79, 6.51, 3.02, 10.7, 6.96, 6.68, 6.85, 6.85,
	4.69, 5.73, 4.33, 6.96, 6.51, 9.0, 6.51, 6.51, 5.78, 6.98, 5.0, 6.98, 9.0,
];

// Characters outside the table, such as the en dash, take the width of a
// wide letter, which errs towards a little extra room.
export const textWidth = (text) =>
	[...text].reduce((sum, ch) => {
		const code = ch.codePointAt(0);
		return sum + (code >= 32 && code <= 126 ? VERDANA_11[code - 32] : 9);
	}, 0);

const escape = (text) =>
	text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const round = (n) => Math.round(n * 10) / 10;

// The flat badge style: a grey label half and a coloured message half, 20px
// tall with 3px corners, the text 5px in from each edge with a faint shadow.
export const renderBadge = ({ label, message, color }) => {
	const pad = 5;
	const labelWidth = Math.round(textWidth(label) + pad * 2);
	const messageWidth = Math.round(textWidth(message) + pad * 2);
	const width = labelWidth + messageWidth;
	const fill = COLORS[color] ?? color;
	const title = escape(`${label}: ${message}`);
	const text = (value, x, w) => {
		const shown = escape(value);
		const length = round(w - pad * 2);
		return (
			`<text x="${round(x)}" y="15" fill="#010101" fill-opacity=".3" textLength="${length}">${shown}</text>` +
			`<text x="${round(x)}" y="14" textLength="${length}">${shown}</text>`
		);
	};
	return (
		`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="20" role="img" aria-label="${title}">` +
		`<title>${title}</title>` +
		`<linearGradient id="s" x2="0" y2="100%"><stop offset="0" stop-color="#bbb" stop-opacity=".1"/><stop offset="1" stop-opacity=".1"/></linearGradient>` +
		`<clipPath id="r"><rect width="${width}" height="20" rx="3" fill="#fff"/></clipPath>` +
		`<g clip-path="url(#r)">` +
		`<rect width="${labelWidth}" height="20" fill="${COLORS.label}"/>` +
		`<rect x="${labelWidth}" width="${messageWidth}" height="20" fill="${fill}"/>` +
		`<rect width="${width}" height="20" fill="url(#s)"/>` +
		`</g>` +
		`<g fill="#fff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" font-size="11">` +
		text(label, labelWidth / 2, labelWidth) +
		text(message, labelWidth + messageWidth / 2, messageWidth) +
		`</g></svg>\n`
	);
};

export const compact = (n) => {
	if (n < 1000) return String(n);
	if (n < 10_000) return `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k`;
	if (n < 1_000_000) return `${Math.round(n / 1000)}k`;
	return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
};

export const coverageColor = (pct) => {
	if (pct >= 80) return "brightgreen";
	if (pct >= 70) return "green";
	if (pct >= 60) return "yellowgreen";
	if (pct >= 50) return "yellow";
	if (pct >= 40) return "orange";
	return "red";
};

const badge = (label, message, color) => ({ label, message, color });
const pending = (label) => badge(label, "pending", "lightgrey");
const isNumber = (v) => typeof v === "number" && Number.isFinite(v);
const sum = (values) => values.reduce((a, b) => a + b, 0);

const coverage = (label, summary) =>
	isNumber(summary?.lines)
		? badge(label, `${summary.lines.toFixed(1)}%`, coverageColor(summary.lines))
		: pending(label);

const tests = (quality) => {
	const t = quality?.tests;
	const counts = [t?.rust, t?.typescript, t?.scripts].filter(isNumber);
	if (counts.length === 0) return pending("tests");
	if (isNumber(t.failed) && t.failed > 0) return badge("tests", `${t.failed} failing`, "red");
	return badge("tests", `${compact(sum(counts))} passing`, "brightgreen");
};

const clippy = (quality) => {
	const n = quality?.lint?.clippyWarnings;
	if (!isNumber(n)) return pending("clippy");
	return badge(
		"clippy",
		n === 1 ? "1 warning" : `${n} warnings`,
		n === 0 ? "brightgreen" : "yellow"
	);
};

const advisories = (quality) => {
	const a = quality?.advisories;
	const counts = [a?.rust, a?.npm].filter(isNumber);
	if (counts.length === 0) return pending("advisories");
	const total = sum(counts);
	return badge(
		"advisories",
		total === 0 ? "none" : String(total),
		total === 0 ? "brightgreen" : "orange"
	);
};

const linesOfCode = (quality) => {
	const loc = quality?.size?.linesOfCode;
	const values = loc ? Object.values(loc).filter(isNumber) : [];
	if (values.length === 0) return pending("lines of code");
	return badge("lines of code", compact(sum(values)), "blue");
};

const installs = (downloads) => {
	const n = downloads?.totals?.installer;
	return isNumber(n) ? badge("installs", compact(n), "blue") : pending("installs");
};

// The newest full release, or the newest pre-release when there's no full one
// yet. Releases are listed newest first.
const release = (downloads) => {
	const releases = Array.isArray(downloads?.releases) ? downloads.releases : [];
	const latest = releases.find((r) => r && !r.prerelease) ?? releases[0];
	return typeof latest?.tag === "string"
		? badge("release", latest.tag, "blue")
		: pending("release");
};

// Returns { "<name>": { label, message, color } } for the given data, either of
// which may be null.
export const buildBadges = ({ quality = null, downloads = null } = {}) => ({
	release: release(downloads),
	installs: installs(downloads),
	tests: tests(quality),
	"coverage-typescript": coverage("TS coverage", quality?.coverage?.typescript),
	"coverage-rust": coverage("Rust coverage", quality?.coverage?.rust),
	clippy: clippy(quality),
	advisories: advisories(quality),
	"lines-of-code": linesOfCode(quality),
});

const readJson = (path) => {
	try {
		return JSON.parse(readFileSync(path, "utf8"));
	} catch (error) {
		// A file that's missing or half-written gives pending badges, as the
		// header says, rather than stopping the publish.
		if (error.code === "ENOENT" || error instanceof SyntaxError) return null;
		throw error;
	}
};

// Replaces <data>/badges, so a badge that's been dropped doesn't linger.
export const writeBadges = (data) => {
	const badges = buildBadges({
		quality: readJson(join(data, "quality", "latest.json")),
		downloads: readJson(join(data, "downloads", "latest.json")),
	});
	const out = join(data, "badges");
	rmSync(out, { recursive: true, force: true });
	mkdirSync(out, { recursive: true });
	for (const [name, value] of Object.entries(badges)) {
		writeFileSync(join(out, `${name}.svg`), renderBadge(value));
	}
	return badges;
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const { values } = parseArgs({ options: { data: { type: "string" } } });
	if (!values.data) {
		console.error("usage: node scripts/site/badges.mjs --data <dataDir>");
		process.exit(2);
	}
	for (const [name, { message }] of Object.entries(writeBadges(values.data))) {
		console.log(`${name}: ${message}`);
	}
}
