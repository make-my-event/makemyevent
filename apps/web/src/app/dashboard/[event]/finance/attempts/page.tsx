import {
	type AttemptKind,
	attemptState,
	formatRupees,
	paymentMethodLabel,
} from "@makemyevent/core";
import type { Metadata } from "next";
import Link from "next/link";
import { ChevronDownIcon } from "@/components/icons";
import { asUser } from "@/lib/db";
import { loadManagedEvent } from "../../load-event";
import { exactTime } from "../../overview/time-ago";
import {
	ATTEMPT_SELECT,
	type Attempt,
	attemptCounts,
	attemptWhere,
	readCursor,
	TRANSACTION_ORDER,
	writeCursor,
} from "../finance-data";
import styles from "../finance.module.css";
import { shortTime, TapLine } from "../tap-row";

export const metadata: Metadata = {
	title: "Payment attempts",
	robots: { index: false, follow: false },
};

type Props = {
	params: Promise<{ event: string }>;
	searchParams: Promise<{ before?: string | string[] }>;
};

const PAGE = 25;
const count = new Intl.NumberFormat("en-IN");

/**
 * Every checkout on the event, paid or not: who began paying, for what,
 * and how it ended (paid, failed, left the payment page, or still open).
 * Where a guest says "I paid but got no ticket", this is the first place
 * to look. Behind the Finance gate, like the rest of Finance.
 */
export default async function PaymentAttemptsPage({
	params,
	searchParams,
}: Props) {
	const [{ event: slug }, query] = await Promise.all([params, searchParams]);
	const event = await loadManagedEvent(slug, "finance");
	const before = readCursor(
		typeof query.before === "string" ? query.before : undefined,
	);
	const base = `/dashboard/${encodeURIComponent(event.slug)}`;
	const now = new Date();

	const { rows, counts } = await asUser(event.viewer, async (tx) => {
		const rows = await tx.order.findMany({
			where: attemptWhere(event.id, before),
			orderBy: [...TRANSACTION_ORDER],
			take: PAGE + 1,
			select: ATTEMPT_SELECT,
		});
		const counts = await attemptCounts(tx, event.id);
		return { rows, counts };
	});
	const more = rows.length > PAGE;
	const shown = rows.slice(0, PAGE);
	const last = shown.at(-1);

	const tally: Record<AttemptKind, number> = {
		paid: 0,
		failed: 0,
		open: 0,
		ended: 0,
	};
	let total = 0;
	for (const c of counts) {
		const { kind } = attemptState(
			{
				status: c.status,
				lastAttempt: c.lastAttempt,
				// Only open or not matters for the tally.
				expiresAt: c.open ? new Date(now.getTime() + 1) : now,
				totalMinor: 1n,
				quantity: 1,
				refundedPlaces: 0,
			},
			now,
		);
		tally[kind] += c.orders;
		total += c.orders;
	}

	return (
		<main className={styles.page}>
			<h2 className={styles.srOnly}>Payment attempts</h2>
			<section className={styles.card} aria-labelledby="attempts-title">
				<header className={styles.header}>
					<h3 className={styles.title} id="attempts-title">
						Payment attempts
					</h3>
					<div className={styles.headerActions}>
						<Link className={styles.headerAction} href={`${base}/finance`}>
							Back to Finance
						</Link>
						{total > 0 ? (
							<a
								className={styles.headerAction}
								href={`${base}/finance/attempts/export`}
								download
							>
								Download CSV
							</a>
						) : null}
					</div>
				</header>
				<p className={styles.cardLead}>
					{total === 0
						? "Every checkout on a paid ticket shows here, paid or not."
						: `${count.format(total)} ${total === 1 ? "checkout" : "checkouts"}: ${count.format(tally.paid)} paid, ${count.format(tally.failed)} failed, ${count.format(tally.ended)} not completed${tally.open > 0 ? `, ${count.format(tally.open)} paying now` : ""}.`}
				</p>
				{shown.length === 0 ? (
					<p className={styles.emptyRow}>
						{before ? "No older attempts." : "No checkouts yet."}
					</p>
				) : (
					<>
						<AttemptTable rows={shown} timeZone={event.timeZone} now={now} />
						<AttemptList rows={shown} timeZone={event.timeZone} now={now} />
					</>
				)}
				{before || more ? (
					<nav className={styles.pager} aria-label="Payment attempts pages">
						{before ? (
							<Link
								className={styles.pagerLink}
								href={`${base}/finance/attempts`}
							>
								Newest
							</Link>
						) : null}
						{more && last ? (
							<Link
								className={styles.pagerLink}
								href={`${base}/finance/attempts?before=${encodeURIComponent(writeCursor(last))}`}
							>
								Older
							</Link>
						) : null}
					</nav>
				) : null}
			</section>
		</main>
	);
}

/**
 * Phones: one short row per checkout (who, how much, when, how it ended)
 * that opens in place to the rest. Computers get the table.
 */
function AttemptList({
	rows,
	timeZone,
	now,
}: {
	rows: readonly Attempt[];
	timeZone: string | null;
	now: Date;
}) {
	return (
		<ul className={styles.tapList} aria-label="Payment attempts">
			{rows.map((o) => {
				const state = attemptState(o, now);
				const method = paymentMethodLabel(o.paymentMethod);
				return (
					<li key={o.id} className={styles.tapItem}>
						<details className={styles.tap}>
							<summary className={styles.tapSummary}>
								<span className={styles.tapName}>{o.purchaserName}</span>
								<span className={styles.tapAmount}>
									{formatRupees(o.totalMinor)}
								</span>
								<span className={styles.tapMeta}>
									{shortTime(o.createdAt, timeZone)} · {o.ticketType.name}
									{o.quantity > 1 ? ` × ${count.format(o.quantity)}` : ""}
								</span>
								<span className={styles.tapState}>
									<span
										className={
											state.kind === "failed"
												? `${styles.status} ${styles.refund}`
												: styles.status
										}
									>
										{state.label}
									</span>
									<ChevronDownIcon className={styles.tapChevron} />
								</span>
							</summary>
							<dl className={`${styles.tapBody} ${styles.tapBodyLast}`}>
								<TapLine label="Email" value={o.purchaserEmail} />
								{method ? <TapLine label="Paid by" value={method} /> : null}
								{o.paidAt ? (
									<TapLine label="Paid" value={exactTime(o.paidAt, timeZone)} />
								) : null}
								{o.couponCode ? (
									<TapLine label="Code" value={o.couponCode} />
								) : null}
								<TapLine label="Order ID" value={o.id} mono />
								{o.cfPaymentId ? (
									<TapLine label="Payment ID" value={o.cfPaymentId} mono />
								) : null}
							</dl>
						</details>
					</li>
				);
			})}
		</ul>
	);
}

function AttemptTable({
	rows,
	timeZone,
	now,
}: {
	rows: readonly Attempt[];
	timeZone: string | null;
	now: Date;
}) {
	return (
		<section
			className={styles.scroll}
			aria-label="Payment attempts table"
			data-wide-only
			// biome-ignore lint/a11y/noNoninteractiveTabindex: a region that scrolls sideways must take focus so a keyboard can scroll it (WCAG 2.1.1)
			tabIndex={0}
		>
			<table className={`${styles.table} ${styles.wide}`}>
				<thead>
					<tr className={styles.head}>
						<th scope="col">Started</th>
						<th scope="col">Buyer</th>
						<th scope="col">Ticket</th>
						<th scope="col" className={styles.end}>
							Qty
						</th>
						<th scope="col" className={styles.end}>
							Amount
						</th>
						<th scope="col">Outcome</th>
					</tr>
				</thead>
				<tbody>
					{rows.map((o) => {
						const state = attemptState(o, now);
						const method = paymentMethodLabel(o.paymentMethod);
						return (
							<tr key={o.id} className={styles.row}>
								<td className={styles.when}>
									{exactTime(o.createdAt, timeZone)}
								</td>
								<td className={styles.buyer}>
									<span className={styles.name} title={o.purchaserName}>
										{o.purchaserName}
									</span>
									<span className={styles.email} title={o.purchaserEmail}>
										{o.purchaserEmail}
									</span>
								</td>
								<td
									data-label="Ticket"
									className={styles.ticket}
									title={o.ticketType.name}
								>
									{o.ticketType.name}
									{o.couponCode ? (
										<span className={styles.caption}>Code {o.couponCode}</span>
									) : null}
								</td>
								<td data-label="Qty" className={`${styles.end} ${styles.num}`}>
									{count.format(o.quantity)}
								</td>
								<td
									data-label="Amount"
									className={`${styles.end} ${styles.num}`}
								>
									{formatRupees(o.totalMinor)}
									{method ? (
										<span className={styles.caption}>{method}</span>
									) : null}
								</td>
								<td data-label="Outcome">
									<span
										className={
											state.kind === "failed"
												? `${styles.status} ${styles.refund}`
												: styles.status
										}
										data-kind={state.kind}
									>
										{state.label}
									</span>
									{o.paidAt ? (
										<span className={styles.caption}>
											Paid {exactTime(o.paidAt, timeZone)}
										</span>
									) : null}
									<span className={styles.caption} title="Order ID">
										{o.id}
									</span>
									{o.cfPaymentId ? (
										<span
											className={styles.caption}
											title="Cashfree payment ID"
										>
											{o.cfPaymentId}
										</span>
									) : null}
								</td>
							</tr>
						);
					})}
				</tbody>
			</table>
		</section>
	);
}
