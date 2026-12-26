"use client";

import { useId } from "react";
import styles from "./tickets.module.css";

/**
 * One rule: its name, a short hint in brackets, a switch, and what it opens
 * when on. The full sentence is for screen readers; the hint is the glance.
 */
export function SwitchRow({
	label,
	hint,
	description,
	checked,
	onChange,
	disabled = false,
	soon = false,
	children,
}: {
	label: string;
	hint?: string | undefined;
	description: string;
	checked: boolean;
	onChange: (value: boolean) => void;
	disabled?: boolean;
	/** Not built yet: shown with a Soon tag, its switch off and inert. */
	soon?: boolean;
	children?: React.ReactNode;
}) {
	const labelId = useId();
	const descriptionId = useId();
	return (
		<div className={styles.row}>
			<div className={styles.rowHead}>
				<p className={styles.rowLabel} id={labelId}>
					{label}
					{hint ? <span className={styles.rowHint}> ({hint})</span> : null}
					{soon ? <span className={styles.soonTag}>Soon</span> : null}
				</p>
				<span className={styles.srOnly} id={descriptionId}>
					{description}
				</span>
				<button
					type="button"
					role="switch"
					aria-checked={checked}
					aria-labelledby={labelId}
					aria-describedby={descriptionId}
					className={styles.switch}
					disabled={disabled || soon}
					onClick={() => onChange(!checked)}
				>
					<span className={styles.switchThumb} />
				</button>
			</div>
			{children}
		</div>
	);
}
