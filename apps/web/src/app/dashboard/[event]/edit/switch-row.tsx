"use client";

import { useId } from "react";
import styles from "./event-page.module.css";

/**
 * One setting: its name, a switch, and, only where the name doesn't say it
 * all, a line on what it does (design-spec.md, Helper text).
 */
export function SwitchRow({
	label,
	description,
	checked,
	onChange,
	disabled = false,
}: {
	label: string;
	description?: string | null | undefined;
	checked: boolean;
	onChange: (value: boolean) => void;
	disabled?: boolean;
}) {
	const labelId = useId();
	const descriptionId = useId();
	return (
		<div className={styles.row}>
			<div className={styles.rowText}>
				<p className={styles.rowLabel} id={labelId}>
					{label}
				</p>
				{description ? (
					<p className={styles.rowDescription} id={descriptionId}>
						{description}
					</p>
				) : null}
			</div>
			<button
				type="button"
				role="switch"
				aria-checked={checked}
				aria-labelledby={labelId}
				aria-describedby={description ? descriptionId : undefined}
				className={styles.switch}
				disabled={disabled}
				onClick={() => onChange(!checked)}
			>
				<span className={styles.switchThumb} />
			</button>
		</div>
	);
}
