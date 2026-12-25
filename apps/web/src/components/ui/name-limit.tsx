"use client";

import {
	cleanName,
	nameProblem,
	PERSON_NAME_MAX,
	PERSON_NAME_NOTICE,
} from "@makemyevent/core";
import { useState } from "react";
import styles from "./ui.module.css";

/**
 * A person's name as it is typed (person-name.ts): the guest sees the limit
 * before they press Register, not after.
 *
 * - Over the limit: the problem shows at once, while typing.
 * - Links, emails, phone numbers, symbols: once they leave the box, so a
 *   half-typed word isn't flagged.
 * - Anything else (left empty): when the form is sent, as for every question.
 *
 * `problem` is the form's own, shown once it has been sent; it wins.
 */
export function useNameLimit(value: string, problem: string | null) {
	const [left, setLeft] = useState(false);
	const clean = cleanName(value);
	const length = Array.from(clean).length;
	const over = length > PERSON_NAME_MAX;
	const live = over || (left && clean) ? nameProblem(value) : null;
	return {
		problem: problem ?? live,
		onBlur: () => setLeft(true),
		count: { length, near: length >= PERSON_NAME_NOTICE, over },
	};
}

/**
 * "42 / 50" under the box, from 40 characters; red past 50. A screen reader
 * hears it only when it appears and when the name goes over, not per letter.
 */
export function NameCount({
	length,
	near,
	over,
}: {
	length: number;
	near: boolean;
	over: boolean;
}) {
	return (
		<>
			{near ? (
				<p className={styles.nameCount} data-over={over || undefined}>
					<span aria-hidden="true">
						{length} / {PERSON_NAME_MAX}
					</span>
				</p>
			) : null}
			<span className={styles.srOnly} aria-live="polite">
				{over
					? `Over the ${PERSON_NAME_MAX}-character limit for a name.`
					: near
						? `A name can be up to ${PERSON_NAME_MAX} characters.`
						: ""}
			</span>
		</>
	);
}
