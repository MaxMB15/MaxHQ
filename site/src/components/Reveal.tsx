// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { useEffect, useRef, type CSSProperties, type ReactNode } from "react";

/**
 * Lets a block below the fold rise in when it scrolls into view. The
 * prerendered page shows it in place; the attribute that hides it is set only
 * after hydration, and only for a block the reader hasn't reached yet, so
 * nothing on screen blinks out. It sets the attribute on the element itself,
 * outside React's props, so a render never puts it back.
 */
export const useReveal = <T extends HTMLElement>() => {
	const ref = useRef<T>(null);
	useEffect(() => {
		const el = ref.current;
		if (!el || typeof IntersectionObserver === "undefined") return;
		if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
		if (el.getBoundingClientRect().top < window.innerHeight) return;
		el.dataset.reveal = "pending";
		const observer = new IntersectionObserver(
			(entries) => {
				if (entries.some((e) => e.isIntersecting)) {
					el.dataset.reveal = "shown";
					observer.disconnect();
				}
			},
			{ rootMargin: "0px 0px -8% 0px" }
		);
		observer.observe(el);
		return () => observer.disconnect();
	}, []);
	return ref;
};

export const Reveal = ({
	children,
	className,
	style,
}: {
	children: ReactNode;
	className?: string;
	style?: CSSProperties;
}) => {
	const ref = useReveal<HTMLDivElement>();
	return (
		<div ref={ref} className={className} style={style}>
			{children}
		</div>
	);
};
