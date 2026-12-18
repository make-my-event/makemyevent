import {
	formatRupees,
	type OrgEventState,
	orgEventState,
	orgFinanceTotals,
	sortOrgEvents,
} from "@makemyevent/core";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { CancelWithdrawal } from "@/app/dashboard/[event]/finance/withdraw-panel";
import empty from "@/app/dashboard/dashboard.module.css";
import {
	saveBillingDetails,
	savePayoutDetails,
} from "@/app/dashboard/payouts/payout-actions";
import { savedBilling, savedPayout } from "@/app/dashboard/payouts/payout-data";
import { billingView, savedView } from "@/app/dashboard/payouts/saved-view";
import { asUser } from "@/lib/db";
import { requireUser } from "@/lib/require-user";
import { orgSettings, settingsPath } from "../load-org";
import {
	groupWithdrawals,
	type OrgEventRow,
	orgFinance,
	orgWithdrawals,
	type WithdrawalGroup,
} from "./finance-data";
import { OrgPayoutPanel, OrgWithdraw } from "./org-money";
import styles from "./org-finance.module.css";
import { cancelOrgWithdrawal, requestOrgWithdrawal } from "./withdraw-actions";

type Props = {
	params: Promise<{ handle: string }>;
	searchParams: Promise<{ all?: string | string[] }>;
};

export async function generateMetadata({ params }: Props): Promise<Metadata> {
	const { org } = await orgSettings((await params).handle);
	return {
		title: `Finance · ${org.name}`,
		robots: { index: false, follow: false },
	};
}

/** Events shown before "Show all". */
const EVENTS_SHOWN = 50;

/** Dates on this page: the organization's money is kept in India time. */
const TIME_ZONE = "Asia/Kolkata";
const day = new Intl.DateTimeFormat("en-IN", {
	timeZone: TIME_ZONE,
	dateStyle: "medium",
});
const moment = new Intl.DateTimeFormat("en-IN", {
	timeZone: TIME_ZONE,
	dateStyle: "medium",
	timeStyle: "short",
});

/**
 * An organization's money across all its events, on one page: what is
 * ready to withdraw (with one press), when the rest opens, where it goes,
 * and every withdrawal so far. Each event links to its own Finance page for
 * its transactions.
 *
 * Its owner and admins only, at the second sign-in step; anyone else on
 * the team gets "not found", as for a section their role doesn't open. The
 * database holds to the same rule (app.org_finance).
 */
export default async function OrgFinancePage({ params, searchParams }: Props) {
	const [{ handle }, query] = await Promise.all([params, searchParams]);
	const { org, role } = await orgSettings(handle);
	if (role !== "owner" && role !== "admin") notFound();
	const page = settingsPath(handle, "finance");
	const user = await requireUser(page, "people");
	const scope = { kind: "org", orgId: org.id, handle: org.handle } as const;

	const { rows, withdrawals, bank, billing, ownDetails } = await asUser(
		user,
		async (tx) => {
			const rows = await orgFinance(tx, org.id);
			const withdrawals = await orgWithdrawals(tx, org.id);
			const bank = await savedPayout(tx, scope);
			const billing = await savedBilling(tx, scope);
			const now = new Date();
			const ready = rows
				.filter((r) => orgEventState(r, now) === "ready")
				.map((r) => r.eventId);
			// Ready events with details of their own: their share goes there.
			const own =
				ready.length > 0
					? await tx.payoutDetails.findMany({
							where: { eventId: { in: ready } },
							select: { eventId: true },
						})
					: [];
			return { rows, withdrawals, bank, billing, ownDetails: own.length };
		},
	);

	const now = new Date();
	const totals = orgFinanceTotals(rows, now);
	const sorted = sortOrgEvents(rows, now);
	const all = query.all === "1";
	const shown = all ? sorted : sorted.slice(0, EVENTS_SHOWN);
	const groups = groupWithdrawals(withdrawals);
	const bankView = savedView(bank);
	const billingDetails = billingView(billing);
	const saveBank = savePayoutDetails.bind(null, scope);
	const saveBilling = saveBillingDetails.bind(null, scope);
	const ready = totals.ready.amount > 0n;

	const payoutPanel = (
		<OrgPayoutPanel
			orgName={org.name}
			bank={bankView}
			billing={billingDetails}
			saveBank={saveBank}
			saveBilling={saveBilling}
		/>
	);

	if (rows.length === 0)
		return (
			<div className={styles.page}>
				<h2 className={styles.srOnly}>Finance</h2>
				<div className={styles.top}>
					<div className={empty.empty}>
						<p className={empty.emptyTitle}>No paid sales yet</p>
						<p className={empty.emptyBody}>
							Once one of {org.name}'s events sells a paid ticket, its sales,
							your earnings and withdrawals show here. You can add payout
							details now, so the first withdrawal is one press.
						</p>
					</div>
					{payoutPanel}
				</div>
			</div>
		);

	return (
		<div className={styles.page}>
			<h2 className={styles.srOnly}>Finance</h2>

			<div className={styles.top}>
				<section className={styles.card} aria-labelledby="org-finance-summary">
					<header className={styles.header}>
						<h3 className={styles.title} id="org-finance-summary">
							Summary
						</h3>
					</header>
					<dl className={styles.tiles}>
						<Tile
							label="Ready to withdraw"
							value={formatRupees(totals.ready.amount)}
							note={
								ready
									? `From ${totals.ready.events} ${totals.ready.events === 1 ? "event" : "events"}`
									: "Nothing ready yet"
							}
							strong
						/>
						<Tile
							label="Opens next"
							value={formatRupees(totals.waiting.amount)}
							note={
								totals.waiting.next
									? `From ${day.format(totals.waiting.next)}`
									: "Nothing waiting"
							}
						/>
						{totals.processing > 0n ? (
							<Tile
								label="Processing"
								value={formatRupees(totals.processing)}
								note="Ready once Cashfree pays it out to us"
							/>
						) : null}
						{totals.requested > 0n ? (
							<Tile
								label="Asked for"
								value={formatRupees(totals.requested)}
								note="On its way to you"
							/>
						) : null}
						<Tile
							label="Paid out"
							value={formatRupees(totals.paidOut)}
							note="Sent to your bank or UPI"
						/>
						<Tile
							label="Ticket sales"
							value={formatRupees(totals.sales)}
							note={`Fees from your share: ${formatRupees(totals.fees)}`}
						/>
						{totals.held > 0n ? (
							<Tile
								label="Held"
								value={formatRupees(totals.held)}
								note="Cancelled events, while guests are refunded"
							/>
						) : null}
					</dl>
					<OrgWithdraw
						text={withdrawText(totals)}
						amount={formatRupees(totals.ready.amount)}
						events={totals.ready.events}
						ready={ready}
						bank={bankView}
						billing={billingDetails}
						ownDetails={ownDetails}
						withdraw={requestOrgWithdrawal.bind(null, {
							orgId: org.id,
							handle: org.handle,
						})}
						saveBank={saveBank}
						saveBilling={saveBilling}
					/>
				</section>

				{payoutPanel}
			</div>

			<section className={styles.card} aria-labelledby="org-finance-events">
				<header className={styles.header}>
					<h3 className={styles.title} id="org-finance-events">
						Events
					</h3>
				</header>
				<EventTable rows={shown} now={now} />
				{sorted.length > EVENTS_SHOWN ? (
					<nav className={styles.pager} aria-label="Events">
						<Link
							className={styles.pagerLink}
							href={all ? page : `${page}?all=1`}
							scroll={false}
						>
							{all ? "Show fewer" : `Show all ${sorted.length} events`}
						</Link>
					</nav>
				) : null}
			</section>

			<section className={styles.card} aria-labelledby="org-finance-payouts">
				<header className={styles.header}>
					<h3 className={styles.title} id="org-finance-payouts">
						Withdrawals
					</h3>
				</header>
				{groups.length === 0 ? (
					<p className={styles.emptyRow}>
						No withdrawals yet. Each one shows here, with its bank reference
						once it's sent.
					</p>
				) : (
					<WithdrawalTable groups={groups} handle={org.handle} />
				)}
			</section>
		</div>
	);
}

function Tile({
	label,
	value,
	note,
	strong = false,
}: {
	label: string;
	value: string;
	note: string;
	strong?: boolean;
}) {
	return (
		<div
			className={strong ? `${styles.tile} ${styles.tileStrong}` : styles.tile}
		>
			<dt className={styles.tileLabel}>{label}</dt>
			<dd className={styles.tileValue}>{value}</dd>
			<dd className={styles.tileNote}>{note}</dd>
		</div>
	);
}

/** The line beside Withdraw: what is ready, or why nothing is. */
function withdrawText(totals: ReturnType<typeof orgFinanceTotals>): string {
	if (totals.ready.amount > 0n)
		return `${formatRupees(totals.ready.amount)} from ${totals.ready.events} ${
			totals.ready.events === 1 ? "event is" : "events is"
		} ready to withdraw, in one transfer.`;
	if (totals.requested > 0n)
		return `${formatRupees(totals.requested)} is asked for. We email you once it's sent.`;
	if (totals.processing > 0n)
		return `No balance in your wallet yet: ${formatRupees(totals.processing)} is processing. It becomes ready once Cashfree pays it out to us, usually within a few working days.`;
	if (totals.waiting.next)
		return `Nothing is ready yet. The next opens on ${moment.format(totals.waiting.next)}, ${
			totals.paidOut > 0n ? "a day" : "3 days"
		} after its event ends.`;
	if (totals.held > 0n)
		return "What's left is on cancelled events, held while guests are refunded.";
	return "Everything earned has been paid out.";
}

const STATE_TEXT: Record<OrgEventState, string> = {
	ready: "Ready",
	requested: "Asked for",
	waiting: "Opens",
	processing: "Processing",
	held: "Held",
	paid: "Paid out",
};

function EventTable({
	rows,
	now,
}: {
	rows: readonly OrgEventRow[];
	now: Date;
}) {
	return (
		<section
			className={styles.scroll}
			aria-label="Events table"
			// biome-ignore lint/a11y/noNoninteractiveTabindex: a region that scrolls sideways must take focus so a keyboard can scroll it (WCAG 2.1.1)
			tabIndex={0}
		>
			<table className={`${styles.table} ${styles.events}`}>
				<thead>
					<tr className={styles.head}>
						<th scope="col">Event</th>
						<th scope="col" className={styles.end}>
							Sales
						</th>
						<th scope="col" className={styles.end}>
							Fees
						</th>
						<th scope="col" className={styles.end}>
							Your share
						</th>
						<th scope="col" className={styles.end}>
							Paid out
						</th>
						<th scope="col" className={styles.end}>
							Balance
						</th>
						<th scope="col">Status</th>
					</tr>
				</thead>
				<tbody>
					{rows.map((r) => {
						const state = orgEventState(r, now);
						const balance = r.share - r.paidOut;
						return (
							<tr key={r.eventId} className={styles.row}>
								<th scope="row" className={styles.eventCell}>
									<Link
										className={styles.eventLink}
										href={`/dashboard/${encodeURIComponent(r.slug)}/finance`}
										title={r.title}
									>
										{r.title}
									</Link>
									<span className={styles.caption}>
										{day.format(r.startsAt)}
									</span>
								</th>
								<td className={`${styles.end} ${styles.num}`}>
									{formatRupees(r.sales)}
								</td>
								<td className={`${styles.end} ${styles.num}`}>
									{formatRupees(r.sales - r.share)}
								</td>
								<td className={`${styles.end} ${styles.num}`}>
									{formatRupees(r.share)}
								</td>
								<td className={`${styles.end} ${styles.num}`}>
									{formatRupees(r.paidOut)}
								</td>
								<td className={`${styles.end} ${styles.num}`}>
									{formatRupees(balance > 0n ? balance : 0n)}
								</td>
								<td>
									<span
										className={
											state === "ready"
												? `${styles.status} ${styles.statusReady}`
												: state === "held"
													? `${styles.status} ${styles.statusHeld}`
													: styles.status
										}
									>
										{STATE_TEXT[state]}
									</span>
									{state === "waiting" && r.opensAt ? (
										<span className={styles.caption}>
											{moment.format(r.opensAt)}
										</span>
									) : state === "held" ? (
										<span className={styles.caption}>Event cancelled</span>
									) : state === "processing" ? (
										<span className={styles.caption}>With Cashfree</span>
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

const PAYOUT_STATUS: Record<string, string> = {
	requested: "Asked for",
	paid: "Sent",
	rejected: "Not sent",
	cancelled: "Cancelled",
};

function WithdrawalTable({
	groups,
	handle,
}: {
	groups: readonly WithdrawalGroup[];
	handle: string;
}) {
	const now = Date.now();
	return (
		<section
			className={styles.scroll}
			aria-label="Withdrawals table"
			// biome-ignore lint/a11y/noNoninteractiveTabindex: a region that scrolls sideways must take focus so a keyboard can scroll it (WCAG 2.1.1)
			tabIndex={0}
		>
			<table className={`${styles.table} ${styles.payouts}`}>
				<thead>
					<tr className={styles.head}>
						<th scope="col">Asked for</th>
						<th scope="col" className={styles.end}>
							Amount
						</th>
						<th scope="col">From</th>
						<th scope="col">To</th>
						<th scope="col">Status</th>
						<th scope="col">Reference</th>
					</tr>
				</thead>
				<tbody>
					{groups.map((g) => {
						const held = g.heldUntil !== null && g.heldUntil.getTime() > now;
						return (
							<tr key={g.key} className={styles.row}>
								<td className={styles.when}>{moment.format(g.createdAt)}</td>
								<td className={`${styles.end} ${styles.num}`}>
									{formatRupees(g.amount)}
								</td>
								<td className={styles.from}>
									<span title={g.events.join(", ")}>
										{g.events.length === 1
											? g.events[0]
											: `${g.events.length} events`}
									</span>
								</td>
								<td>{g.destinations.join("; ")}</td>
								<td>
									<span
										className={
											g.status === "rejected"
												? `${styles.status} ${styles.statusHeld}`
												: styles.status
										}
									>
										{held ? "Held" : (PAYOUT_STATUS[g.status] ?? g.status)}
									</span>
									{held && g.heldUntil ? (
										<span className={styles.caption}>
											Until {moment.format(g.heldUntil)}
										</span>
									) : g.decidedAt ? (
										<span className={styles.caption}>
											{moment.format(g.decidedAt)}
										</span>
									) : null}
								</td>
								<td>
									{g.status === "requested" ? (
										<CancelWithdrawal
											action={cancelOrgWithdrawal.bind(
												null,
												g.batchId
													? { handle, batchId: g.batchId }
													: { handle, withdrawalId: g.withdrawalId },
											)}
											title={`Cancel the ${formatRupees(g.amount)} withdrawal?`}
											body={
												g.events.length > 1
													? `All ${g.events.length} events come out of it. Nothing is sent, and the money stays yours, ready to withdraw again.`
													: "Nothing is sent. The money stays yours and is ready to withdraw again."
											}
											confirmLabel={`Cancel ${formatRupees(g.amount)} withdrawal`}
										/>
									) : g.utr ? (
										<span className={styles.num} title="Bank reference (UTR)">
											{g.utr}
										</span>
									) : g.reason ? (
										<span className={styles.reason}>{g.reason}</span>
									) : (
										"—"
									)}
								</td>
							</tr>
						);
					})}
				</tbody>
			</table>
		</section>
	);
}
