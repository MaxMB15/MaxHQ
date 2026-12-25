// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Finds layout trouble in the page it runs in, for scripts/bench/layout.mjs.
// It goes to the browser as text, so it uses nothing from here. It looks at
// everything that's drawn or can be scrolled to, not at what the style sheet
// means to do, so a cut that only shows with a long name counts, and a class
// that could cut but doesn't is left alone.

/** Installs `window.layoutCheck`, which gives what's wrong on the page now. */
export const inPage = () => {
	/** The smallest a control may be, in either direction. */
	const TARGET = 22;
	const SLACK = 1.5;
	const CONTROL =
		'button, a[href], input, select, textarea, [role="button"], [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="option"], [role="tab"], [role="switch"], [role="checkbox"], [role="radio"], [role="slider"]';
	/** What scrolls sideways on purpose. */
	const WIDE =
		"pre, table, .xterm, .react-flow, [data-wide], diffs-container, .dv-tabs-container, .cm-editor";
	/** Drawn by something that isn't ours to lay out. */
	const FOREIGN = ".xterm, iframe, .react-flow__minimap, diffs-container, .katex, svg svg";

	const styles = new Map();
	const styleOf = (el) => {
		let style = styles.get(el);
		if (!style) styles.set(el, (style = getComputedStyle(el)));
		return style;
	};
	const cuts = (value) => value === "hidden" || value === "clip";
	const scrolls = (value) => value === "auto" || value === "scroll";

	const box = (r) => ({ left: r.left, top: r.top, right: r.right, bottom: r.bottom });
	const width = (b) => b.right - b.left;
	const height = (b) => b.bottom - b.top;
	const meet = (a, b) => ({
		left: Math.max(a.left, b.left),
		top: Math.max(a.top, b.top),
		right: Math.min(a.right, b.right),
		bottom: Math.min(a.bottom, b.bottom),
	});

	// Read out by a screen reader and not drawn.
	const unseen = (el) => {
		// What's folded away under a summary keeps its place, but doesn't show.
		const folded = el.closest("details:not([open])");
		if (folded && !folded.querySelector("summary")?.contains(el) && folded !== el) return true;
		for (let at = el; at && at !== document.body; at = at.parentElement) {
			const s = styleOf(at);
			if (s.display === "none" || s.visibility === "hidden" || s.opacity === "0") return true;
			if (s.position === "absolute" && at.offsetWidth <= 1 && at.offsetHeight <= 1)
				return true;
			if (s.clipPath === "inset(50%)") return true;
		}
		return false;
	};

	/**
	 * What's left of `rect` once every box around it had its say, and which one
	 * took something off it for good, rather than let you scroll to it.
	 */
	const clipped = (el, rect) => {
		let left = rect;
		let by = null;
		let freeX = false;
		let freeY = false;
		let fixed = styleOf(el).position === "fixed";
		let absolute = styleOf(el).position === "absolute";
		for (
			let at = el.parentElement;
			at && at !== document.documentElement;
			at = at.parentElement
		) {
			const s = styleOf(at);
			if (fixed) break;
			const holds = !absolute || s.position !== "static" || s.transform !== "none";
			if (holds) {
				const inner = at.getBoundingClientRect();
				if (scrolls(s.overflowX)) freeX = true;
				if (scrolls(s.overflowY)) freeY = true;
				const next = { ...left };
				if (cuts(s.overflowX) && !freeX) {
					next.left = Math.max(next.left, inner.left);
					next.right = Math.min(next.right, inner.right);
				}
				if (cuts(s.overflowY) && !freeY) {
					next.top = Math.max(next.top, inner.top);
					next.bottom = Math.min(next.bottom, inner.bottom);
				}
				const lost =
					width(left) - width(next) > SLACK || height(left) - height(next) > SLACK;
				if (lost && !by) by = at;
				left = next;
				absolute = s.position === "absolute";
				fixed = s.position === "fixed";
			}
		}
		return { left, by, freeX, freeY };
	};

	const scrollerOf = (el) => {
		for (let at = el.parentElement; at; at = at.parentElement)
			if (scrolls(styleOf(at).overflowY) || scrolls(styleOf(at).overflowX)) return at;
		return document.body;
	};

	/** What of `rect` is on the screen now, with everything scrolled as it is. */
	const onScreen = (el, rect) => {
		let left = meet(rect, { left: 0, top: 0, right: innerWidth, bottom: innerHeight });
		for (let at = el.parentElement; at && at !== document.body; at = at.parentElement) {
			const s = styleOf(at);
			if (s.overflowX === "visible" && s.overflowY === "visible") continue;
			left = meet(left, box(at.getBoundingClientRect()));
		}
		return left;
	};

	// Who drew it, from the names React keeps in a build made with BENCH_PROFILE.
	const owners = (el) => {
		const key = Object.keys(el).find((name) => name.startsWith("__reactFiber$"));
		const names = [];
		for (let at = key ? el[key] : null; at && names.length < 5; at = at.return) {
			const type = at.type;
			const name = typeof type === "function" ? type.name : type?.type?.name;
			if (name && /^[A-Z]/.test(name) && !/Provider|Boundary|^Primitive/.test(name))
				names.push(name);
		}
		return names;
	};

	const words = (el) => (el.innerText ?? el.textContent ?? "").replace(/\s+/g, " ").trim();

	// Whether the app's own tooltip opens over it.
	const tipped = (el) => {
		const key = Object.keys(el).find((name) => name.startsWith("__reactFiber$"));
		let hosts = 0;
		for (let at = key ? el[key] : null; at && hosts < 6; at = at.return) {
			if (typeof at.type === "string") hosts += 1;
			if (at.type?.name === "Tooltip") return true;
		}
		return false;
	};

	// Whether its full words are anywhere besides in what's drawn.
	const told = (el, text) => {
		if (window.layoutTells && el.closest('[data-cut-text], .truncate, [class*="line-clamp-"]'))
			return true;
		if (tipped(el)) return true;
		const same = text.replace(/\s+/g, " ").trim();
		for (let at = el, n = 0; at && n < 6; at = at.parentElement, n++) {
			const tip = at.getAttribute("title")?.replace(/\s+/g, " ") ?? "";
			if (tip.includes(same) || (tip.length > 0 && same.startsWith(tip))) return true;
			if (at.matches("input, textarea, [contenteditable=true]")) return true;
		}
		return false;
	};

	const check = (scrolled = false) => {
		styles.clear();
		const found = [];
		const view = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
		const add = (kind, el, detail, at = el.getBoundingClientRect(), text = words(el)) =>
			found.push({
				kind,
				owners: owners(el),
				look: `${el.tagName.toLowerCase()}.${(el.getAttribute("class") ?? "").split(/\s+/).slice(0, 12).join(".")}`,
				text: text.slice(0, 90),
				label: el.getAttribute("aria-label") ?? "",
				detail,
				at: {
					x: at.left,
					y: at.top,
					width: at.right - at.left,
					height: at.bottom - at.top,
				},
			});

		// While a dialog or a menu is open, the page under it can't be used.
		const layers = [
			...document.querySelectorAll(
				'[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]'
			),
		].filter((el) => !el.closest("#root") && el.getClientRects().length > 0);
		const root = layers.length > 0 ? layers : [document.body];
		const elements = [
			...new Set(root.flatMap((el) => [el, ...el.querySelectorAll("*")])),
		].filter((el) => !el.closest(FOREIGN) && el.getClientRects().length > 0 && !unseen(el));

		// Text --------------------------------------------------------------
		const texts = [];
		for (const el of elements) {
			const own = [...el.childNodes].filter(
				(node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim() !== ""
			);
			if (own.length === 0) continue;
			const range = document.createRange();
			range.setStartBefore(own[0]);
			range.setEndAfter(own.at(-1));
			const rects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
			if (rects.length === 0) continue;
			const all = rects.map(box).reduce((a, b) => ({
				left: Math.min(a.left, b.left),
				top: Math.min(a.top, b.top),
				right: Math.max(a.right, b.right),
				bottom: Math.max(a.bottom, b.bottom),
			}));
			const text = own.map((node) => node.textContent).join(" ");
			const s = styleOf(el);
			const mono = el.closest(WIDE) !== null;
			const inner = el.getBoundingClientRect();

			// Its own box cuts it.
			const over = el.scrollWidth - el.clientWidth;
			const clamp = s.webkitLineClamp !== "none" && s.webkitLineClamp !== "";
			if (cuts(s.overflowX) && over > SLACK && !mono) {
				if (s.textOverflow !== "ellipsis" && !clamp)
					add(
						"cut hard",
						el,
						`${Math.round(over)} px of it are gone, with no …`,
						inner,
						text
					);
				else if (!told(el, text))
					add(
						"cut, not readable",
						el,
						`${Math.round(over)} px behind …, and no way to read them`,
						inner,
						text
					);
				const kept = el.clientWidth / el.scrollWidth;
				// A path's folders go before its file's name does.
				const folders = text.endsWith("/") && told(el, text);
				if (!folders && (el.clientWidth < 28 || (kept < 0.25 && el.clientWidth < 60)))
					add(
						"cut to nothing",
						el,
						`${el.clientWidth} px of ${el.scrollWidth} left`,
						inner,
						text
					);
			}
			if (clamp && el.scrollHeight - el.clientHeight > 4 && !told(el, text))
				add(
					"cut, not readable",
					el,
					"lines behind …, and no way to read them",
					inner,
					text
				);

			// A box around it does.
			const held = clipped(el, cuts(s.overflowX) ? meet(all, box(inner)) : all);
			const shown = held.left;
			if (held.by && (width(shown) <= 0 || height(shown) <= 0)) {
				// A row that drops a part it has no room for does so on purpose, and
				// so does a tab strip, whose other tabs are in its menu.
				const row = styleOf(held.by);
				const drops = row.flexWrap === "wrap" && shown.top >= shown.bottom;
				const tail = row.textOverflow === "ellipsis" && told(el, text);
				if (!drops && !tail && !el.closest("[data-drops], .dv-tabs-container"))
					add("cut away", el, "none of it shows", all, text);
				continue;
			}
			// A box around several texts can cut them with one "…".
			const soft = held.by !== null && styleOf(held.by).textOverflow === "ellipsis";
			if (soft && s.display === "inline") {
				if (width(all) - width(shown) > 2 && !told(el, text))
					add(
						"cut, not readable",
						el,
						`${Math.round(width(all) - width(shown))} px behind …, and no way to read them`,
						all,
						text
					);
				texts.push({ el, rects: rects.map(box), shown, scroller: scrollerOf(el) });
				continue;
			}
			if (held.by && !mono) {
				const lostX = width(all) - width(shown);
				const lostY = height(all) - height(shown);
				if (!cuts(s.overflowX) || held.by) {
					if (lostX > 2 && !cuts(s.overflowX))
						add(
							"cut hard",
							el,
							`its ${held.by.tagName.toLowerCase()} takes ${Math.round(lostX)} px off its side`,
							all,
							text
						);
					else if (lostY > 3)
						add(
							"cut hard",
							el,
							`its ${held.by.tagName.toLowerCase()} takes ${Math.round(lostY)} px off its height`,
							all,
							text
						);
				}
			}

			// It runs out of the box that has its look.
			if (!cuts(s.overflowX) && !mono) {
				for (let at = el; at && at !== document.body; at = at.parentElement) {
					const look = styleOf(at);
					const framed =
						look.borderLeftWidth !== "0px" ||
						look.backgroundColor !== "rgba(0, 0, 0, 0)";
					if (!framed) continue;
					const frame = at.getBoundingClientRect();
					if (!held.freeX && all.right - frame.right > 2 && frame.width > 0)
						add(
							"outside its box",
							el,
							`${Math.round(all.right - frame.right)} px past its ${at.tagName.toLowerCase()}`,
							all,
							text
						);
					else if (!held.freeY && frame.height > 0 && all.bottom - frame.bottom > 3)
						add(
							"outside its box",
							el,
							`${Math.round(all.bottom - frame.bottom)} px under its ${at.tagName.toLowerCase()}`,
							all,
							text
						);
					break;
				}
			}
			if (!held.freeX && (all.left < -2 || (!held.by && shown.right > innerWidth + 2)))
				add("outside the window", el, "to the side", all, text);
			if (!held.freeY && !held.by && (all.bottom > innerHeight + 2 || all.top < -2))
				add("outside the window", el, "above or below", all, text);

			// One word a line is a column too narrow for its words.
			const lines = new Set(rects.map((r) => Math.round(r.top))).size;
			const longest = text.trim().split(/\s+/);
			if (lines >= 4 && longest.length / lines < 1.6 && !mono && !clamp)
				add(
					"squeezed",
					el,
					`${longest.length} words on ${lines} lines, ${Math.round(inner.width)} px wide`,
					inner,
					text
				);

			texts.push({ el, rects: rects.map(box), shown, scroller: scrollerOf(el) });
		}

		// Two texts at one place --------------------------------------------
		const lines = texts.flatMap(({ el, rects, shown, scroller }) =>
			rects
				.map((r) => ({ el, scroller, r: meet(r, shown) }))
				.filter(({ r }) => width(r) > 2 && height(r) > 4)
		);
		lines.sort((a, b) => a.r.top - b.r.top);
		// What lies over the rest on purpose: a heading that sticks, or something
		// placed there with a level of its own, as a floating card or a panel is.
		const sticky = (el) => {
			for (let at = el; at; at = at.parentElement) {
				const { position, zIndex } = styleOf(at);
				if (["sticky", "fixed"].includes(position)) return true;
				if (position === "absolute" && zIndex !== "auto" && Number(zIndex) >= 10)
					return true;
			}
			return false;
		};
		const pairs = new Set();
		for (let i = 0; i < lines.length; i++) {
			for (let j = i + 1; j < lines.length && lines[j].r.top < lines[i].r.bottom - 3; j++) {
				const [a, b] = [lines[i], lines[j]];
				if (a.el === b.el || a.el.contains(b.el) || b.el.contains(a.el)) continue;
				// Two texts that scroll together are over each other anywhere. Others
				// only are where both show now.
				const both =
					a.scroller === b.scroller
						? meet(a.r, b.r)
						: meet(onScreen(a.el, a.r), onScreen(b.el, b.r));
				if (width(both) < 4 || height(both) < 4) continue;
				if (sticky(a.el) || sticky(b.el)) continue;
				const x = (both.left + both.right) / 2;
				const y = (both.top + both.bottom) / 2;
				const inside = x > 0 && y > 0 && x < innerWidth && y < innerHeight;
				const top = inside ? document.elementFromPoint(x, y) : null;
				if (
					inside &&
					(!top ||
						!(
							a.el.contains(top) ||
							b.el.contains(top) ||
							top.contains(a.el) ||
							top.contains(b.el)
						))
				)
					continue;
				const key = `${a.el.className}|${b.el.className}`;
				if (pairs.has(key)) continue;
				pairs.add(key);
				add("over each other", a.el, `with “${words(b.el).slice(0, 40)}”`, both);
			}
		}

		// Controls ----------------------------------------------------------
		for (const el of elements) {
			if (!el.matches(CONTROL) || el.closest("[inert]")) continue;
			const s = styleOf(el);
			const rect = box(el.getBoundingClientRect());
			const { left: shown, by, freeX, freeY } = clipped(el, rect);
			if (by && el.closest(".dv-tabs-container")) continue;
			if (by && (width(shown) < 4 || height(shown) < 4)) {
				if (!el.closest("[data-drops]"))
					add("control cut away", el, "it can't be seen or pressed", rect);
				continue;
			}
			if (by && (width(rect) - width(shown) > 3 || height(rect) - height(shown) > 3))
				add(
					"control cut",
					el,
					`${Math.round(width(rect) - width(shown))} by ${Math.round(height(rect) - height(shown))} px of it are gone`,
					rect
				);
			if (
				(!freeX && (rect.right > innerWidth + 2 || rect.left < -2)) ||
				(!freeY && !by && (rect.bottom > innerHeight + 2 || rect.top < -2))
			) {
				add("control outside the window", el, "it can't be reached", rect);
				continue;
			}
			if (s.display === "inline" || el.type === "hidden") continue;
			// Only what isn't scrolled out of sight can be pressed at.
			const seen = onScreen(el, rect);
			if (width(seen) < width(shown) - 1 || height(seen) < height(shown) - 1) continue;
			const x = (shown.left + shown.right) / 2;
			const y = (shown.top + shown.bottom) / 2;
			const mine = (at) =>
				at !== null &&
				(el.contains(at) || at.contains(el) || at.closest("label")?.contains(el) === true);
			const hit = document.elementFromPoint(x, y);
			if (hit === null) continue;
			if (!mine(hit)) {
				if (!sticky(hit) && !scrolls(styleOf(el.parentElement).overflowY))
					add(
						"control covered",
						el,
						`by “${words(hit).slice(0, 40) || hit.tagName.toLowerCase()}”`,
						rect
					);
				continue;
			}
			// What can be pressed can be larger than what's drawn.
			const reach = (dx, dy) => {
				const at = document.elementFromPoint(x + dx, y + dy);
				return at !== null && el.contains(at);
			};
			const half = TARGET / 2 - 0.75;
			const wide = width(shown) >= TARGET - 0.5 || (reach(-half, 0) && reach(half, 0));
			const tall = height(shown) >= TARGET - 0.5 || (reach(0, -half) && reach(0, half));
			if (!wide || !tall)
				add(
					"control too small",
					el,
					`${Math.round(width(shown))} by ${Math.round(height(shown))} px`,
					rect
				);
		}

		// The open tab, which shows whole however many there are.
		for (const tab of document.querySelectorAll(".dv-tabs-container > .dv-active-tab")) {
			const rect = box(tab.getBoundingClientRect());
			const strip = box(tab.parentElement.getBoundingClientRect());
			const lost = width(rect) - Math.max(0, width(meet(rect, strip)));
			if (width(rect) > 0 && !unseen(tab) && lost > 2)
				add(
					"open tab cut",
					tab,
					`${Math.round(lost)} of ${Math.round(width(rect))} px are out of the strip`,
					rect
				);
		}

		// Rows --------------------------------------------------------------
		const lists = new Map();
		for (const el of elements) {
			if (!el.parentElement) continue;
			const row = el.matches(
				'[role="option"], [role="row"], [role="treeitem"], [role="menuitem"], [role="tab"], li, tr'
			);
			if (!row || styleOf(el).position === "absolute") continue;
			const held = lists.get(el.parentElement) ?? [];
			held.push(el);
			lists.set(el.parentElement, held);
		}
		for (const [list, rows] of lists) {
			if (rows.length < 3 || list.closest("[data-quote-item]")) continue;
			const heights = rows.map((el) => Math.round(el.getBoundingClientRect().height * 2) / 2);
			const low = Math.min(...heights);
			const high = Math.max(...heights);
			if (high - low >= 1 && high - low <= 12)
				add("uneven rows", rows[heights.indexOf(high)], `${low} to ${high} px in one list`);
			const tops = rows.map((el) => el.getBoundingClientRect());
			const gaps = tops
				.slice(1)
				.map((r, n) => Math.round((r.top - tops[n].bottom) * 2) / 2)
				.filter((gap) => gap >= 0);
			if (
				gaps.length > 2 &&
				Math.max(...gaps) - Math.min(...gaps) >= 1 &&
				Math.max(...gaps) - Math.min(...gaps) <= 8
			)
				add(
					"uneven gaps",
					list,
					`${Math.min(...gaps)} to ${Math.max(...gaps)} px between its rows`,
					list.getBoundingClientRect(),
					""
				);
		}

		// Scroll bars -------------------------------------------------------
		for (const el of elements) {
			const s = styleOf(el);
			const sideways = el.scrollWidth - el.clientWidth;
			const down = el.scrollHeight - el.clientHeight;
			if (
				scrolls(s.overflowX) &&
				sideways > 1 &&
				!el.matches(WIDE) &&
				!el.closest(WIDE) &&
				!el.querySelector("pre, table, .xterm")
			)
				add("scrolls sideways", el, `${sideways} px`, el.getBoundingClientRect(), "");
			if (scrolls(s.overflowY) && down > 0 && down < 12 && !el.matches("textarea"))
				add("scrolls by a hair", el, `${down} px`, el.getBoundingClientRect(), "");
		}
		const page = document.scrollingElement;
		if (page.scrollHeight - page.clientHeight > 0 || page.scrollWidth - page.clientWidth > 0)
			add(
				"the page scrolls",
				page,
				`${page.scrollWidth - page.clientWidth} by ${page.scrollHeight - page.clientHeight} px`,
				page.getBoundingClientRect(),
				""
			);

		// What waits for you --------------------------------------------------
		for (const card of document.querySelectorAll("[data-waiting-card]")) {
			// An answer over the title lets you allow what you can't read.
			const title = card.querySelector("h3");
			const seen = title && onScreen(title, box(title.getBoundingClientRect()));
			for (let y = (seen?.top ?? 0) + 4; seen && y < seen.bottom - 4; y += 8) {
				const over = document.elementFromPoint(seen.left + 8, y);
				if (!over || !card.contains(over) || title.parentElement.contains(over)) continue;
				add("question covered", title, `“${words(over).slice(0, 40)}” lies over it`);
				break;
			}
			// The answers stick to the end of what shows of the card.
			const bar = [...card.querySelectorAll("*")].find(
				(el) => styleOf(el).position === "sticky" && el.querySelector("button")
			);
			const place = bar && box(bar.getBoundingClientRect());
			const part = bar && box(bar.parentElement.getBoundingClientRect());
			if (place && height(onScreen(bar, part)) > height(place) + 40) {
				const lost = height(place) - height(onScreen(bar, place));
				if (lost > 8)
					add("answer out of sight", bar, `they don't stick, ${Math.round(lost)} px off`);
			}
			// You scrolled away from it yourself.
			if (scrolled) break;
			if (layers.length > 0 || card.getClientRects().length === 0 || unseen(card)) continue;
			for (const button of card.querySelectorAll("button")) {
				const r = button.getBoundingClientRect();
				const [x, y] = [(r.left + r.right) / 2, (r.top + r.bottom) / 2];
				const over =
					height(onScreen(button, box(r))) > r.height - 1
						? document.elementFromPoint(x, y)
						: null;
				if (!over || card.contains(over) || over.contains(card)) continue;
				// A tour's card and a dialog are there because you asked for them.
				if (over.closest("[data-tour-card], [role=dialog]")) break;
				// Nor is another page over the panes.
				if (!over.closest("[data-agent-pane]")) break;
				add("answer out of sight", button, `“${words(over).slice(0, 40)}” lies over it`);
				break;
			}
			const scroller = (() => {
				for (let at = card.parentElement; at; at = at.parentElement)
					if (scrolls(styleOf(at).overflowY)) return at;
				return document.body;
			})();
			const room = meet(box(scroller.getBoundingClientRect()), view);
			const asked = meet(box(card.getBoundingClientRect()), room);
			const rect = card.getBoundingClientRect();
			if (
				height(asked) < Math.min(rect.height, height(room)) - 4 ||
				rect.height > height(room) + 4
			)
				add(
					"waiting card hidden",
					card,
					`${Math.max(0, Math.round(height(asked)))} of ${Math.round(rect.height)} px show, in ${Math.round(height(room))} px`
				);
			for (const button of card.querySelectorAll("button")) {
				const r = button.getBoundingClientRect();
				if (r.height > 0 && (r.top < room.top - 1 || r.bottom > room.bottom + 1)) {
					add(
						"answer out of sight",
						button,
						`the button is ${Math.round(Math.max(r.bottom - room.bottom, room.top - r.top))} px off`
					);
					break;
				}
			}
		}
		for (const pane of document.querySelectorAll("[data-agent-pane]")) {
			const talk = pane.querySelector('[role="region"]');
			if (!talk || layers.length > 0 || unseen(pane)) continue;
			const [part, whole] = [
				talk.getBoundingClientRect().height,
				pane.getBoundingClientRect().height,
			];
			if (part > 0 && part < 160)
				add(
					"no room to read",
					talk,
					`the conversation has ${Math.round(part)} of ${Math.round(whole)} px`,
					talk.getBoundingClientRect(),
					""
				);
		}
		return found;
	};
	window.layoutCheck = check;

	/**
	 * Goes into the composer beside a waiting card, as you are when it comes, and
	 * gives the places of the card's buttons that show. The card's own fields
	 * are the same kind of text box, so it asks for the composer's.
	 */
	window.layoutAnswers = (compose) => {
		styles.clear();
		const card = [...document.querySelectorAll("[data-waiting-card]")].find(
			(el) => el.getClientRects().length > 0
		);
		if (compose)
			card?.closest("[data-agent-pane]")
				?.querySelector(".composer .composer-editor")
				?.focus();
		return [...(card?.querySelectorAll("button:not(:disabled)") ?? [])].map((el) => {
			const { x, y, width: w, height: h } = el.getBoundingClientRect();
			const at = document.elementFromPoint(x + w / 2, y + h / 2);
			return {
				at: { x, y, width: w, height: h },
				shows: at !== null && el.contains(at),
				owners: owners(el),
				text: words(el),
			};
		});
	};

	/** Whether the app shows a cut text whole on hover, tried on one of its own. */
	window.layoutHovers = async () => {
		const el = document.createElement("div");
		el.className = "truncate";
		el.style.cssText = "position:fixed;top:0;left:0;width:20px;z-index:99999";
		el.textContent = "a text that has no room here";
		document.body.append(el);
		el.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" }));
		await new Promise((resolve) => setTimeout(resolve, 900));
		const tells = [...document.querySelectorAll("[data-side]")].some((tip) =>
			tip.textContent.includes("no room here")
		);
		el.remove();
		return tells;
	};
};
