import type { ComponentProps } from "react";
import { ChevronDownIcon } from "@/components/icons";
import styles from "./select.module.css";

/**
 * A native <select> with the app's own chevron in place of the browser's
 * arrow, drawn where SuggestInput draws its arrow, so every dropdown in the
 * app has the same one. The list itself stays the browser's: it is right
 * for a short fixed choice, on phones above all.
 *
 * The select sits in a box that holds the chevron. The box fills its row,
 * as a field does; `fit` makes it as wide as the select instead, for one
 * that sizes to its words or sits in a sentence. `boxClassName` places the
 * box in its row (a flex item's grow, say), since the box is now the item.
 */
export function Select({
	className,
	boxClassName,
	fit = false,
	...select
}: ComponentProps<"select"> & {
	boxClassName?: string | undefined;
	fit?: boolean;
}) {
	return (
		<span
			className={[styles.box, fit ? styles.fit : "", boxClassName ?? ""]
				.filter(Boolean)
				.join(" ")}
		>
			<select {...select} className={`${className ?? ""} ${styles.select}`} />
			<ChevronDownIcon className={styles.chevron} />
		</span>
	);
}
