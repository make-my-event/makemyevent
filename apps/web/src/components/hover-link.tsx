"use client";

import Link from "next/link";
import { type ComponentProps, useState } from "react";

/**
 * A link whose page starts loading as soon as someone means to open it: the
 * pointer rests on it, a finger touches it, or the keyboard reaches it. By
 * the click, the page is usually ready.
 *
 * A plain Link to a dashboard page prefetches only its loading skeleton:
 * the data waits for the click. Prefetching every link in full instead
 * would build every section of the sidebar on each page view. Turning the
 * full prefetch on only on intent is what Next's own (still unstable)
 * unstable_dynamicOnHover does, through the stable prefetch prop.
 */
export function HoverLink({
	onPointerEnter,
	onTouchStart,
	onFocus,
	...props
}: ComponentProps<typeof Link>) {
	const [wanted, setWanted] = useState(false);
	return (
		<Link
			{...props}
			prefetch={wanted ? true : null}
			onPointerEnter={(e) => {
				setWanted(true);
				onPointerEnter?.(e);
			}}
			onTouchStart={(e) => {
				setWanted(true);
				onTouchStart?.(e);
			}}
			onFocus={(e) => {
				setWanted(true);
				onFocus?.(e);
			}}
		/>
	);
}
