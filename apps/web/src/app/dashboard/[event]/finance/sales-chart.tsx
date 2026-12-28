"use client";

import { formatRupees } from "@makemyevent/core";
import { useId, useState } from "react";
import type { SalesDay as ChartDay } from "./finance-data";
import styles from "./finance.module.css";

const dayName = new Intl.DateTimeFormat("en-IN", {
	day: "numeric",
	month: "short",
	timeZone: "UTC",
});
const count = new Intl.NumberFormat("en-IN");

function label(day: string): string {
	return dayName.format(new Date(`${day}T00:00:00Z`));
}

/**
 * Ticket sales by day, as bars from the first sale to the last (empty days
 * included, so the gaps show). Hover or touch a bar for its day; the same
 * numbers are in a table below for keyboards and screen readers, which the
 * bars themselves are hidden from.
 */
export function SalesChart({ days }: { days: ChartDay[] }) {
	const [at, setAt] = useState<number | null>(null);
	const tableId = useId();
	const most = days.reduce((m, d) => (d.sales > m ? d.sales : m), 0n);
	if (days.length === 0 || most === 0n) return null;
	const shown = at === null ? null : days[at];
	const sold = days.filter((d) => d.tickets > 0);

	return (
		<div className={styles.chart}>
			<p className={styles.chartReadout} aria-hidden="true">
				{shown
					? `${label(shown.day)}: ${formatRupees(shown.sales)} · ${count.format(shown.tickets)} ${shown.tickets === 1 ? "ticket" : "tickets"}`
					: `Busiest day ${formatRupees(most)}. Point at a bar for its day.`}
			</p>
			<div
				className={styles.chartBars}
				aria-hidden="true"
				onPointerLeave={() => setAt(null)}
			>
				{days.map((d, i) => (
					<span
						key={d.day}
						className={styles.chartSlot}
						data-active={at === i || undefined}
						onPointerEnter={() => setAt(i)}
						onPointerDown={() => setAt(i)}
					>
						<span
							className={styles.chartBar}
							style={{
								blockSize: `${d.sales === 0n ? 0 : Math.max(2, Number((d.sales * 1000n) / most) / 10)}%`,
							}}
						/>
					</span>
				))}
			</div>
			<div className={styles.chartAxis} aria-hidden="true">
				<span>{label(days[0]?.day ?? "")}</span>
				{days.length > 1 ? <span>{label(days.at(-1)?.day ?? "")}</span> : null}
			</div>
			<details className={styles.chartTable}>
				<summary aria-controls={tableId}>Show as a table</summary>
				<table className={styles.table} id={tableId}>
					<thead>
						<tr className={styles.head}>
							<th scope="col">Day</th>
							<th scope="col" className={styles.end}>
								Tickets
							</th>
							<th scope="col" className={styles.end}>
								Sales
							</th>
						</tr>
					</thead>
					<tbody>
						{sold.map((d) => (
							<tr key={d.day} className={styles.row}>
								<th scope="row" className={styles.rowName}>
									{label(d.day)}
								</th>
								<td className={`${styles.end} ${styles.num}`}>
									{count.format(d.tickets)}
								</td>
								<td className={`${styles.end} ${styles.num}`}>
									{formatRupees(d.sales)}
								</td>
							</tr>
						))}
					</tbody>
				</table>
			</details>
		</div>
	);
}
