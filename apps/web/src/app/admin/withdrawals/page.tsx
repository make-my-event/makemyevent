import { formatRupees } from "@makemyevent/core";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import styles from "@/app/dashboard/payouts/payouts.module.css";
import { asUser } from "@/lib/db";
import { requireUser } from "@/lib/require-user";
import {
	payWithdrawal,
	payWithdrawalBatch,
	rejectWithdrawal,
	rejectWithdrawalBatch,
	revealWithdrawal,
} from "./actions";
import { DecideWithdrawal } from "./decide";
import admin from "./admin.module.css";

export const metadata: Metadata = {
	title: "Withdrawals",
	robots: { index: false, follow: false },
};

const HERE = "/admin/withdrawals";

type Row = {
	id: string;
	event_title: string;
	event_slug: string;
	organization_name: string | null;
	requested_by_email: string | null;
	amount_minor: bigint;
	method: string;
	holder_name: string;
	ifsc: string | null;
	destination_hint: string;
	pan_hint: string | null;
	new_destination: boolean;
	held_until: Date | null;
	status: string;
	utr: string | null;
	reason: string | null;
	created_at: Date;
	decided_at: Date | null;
	batch_id: string | null;
};

const when = new Intl.DateTimeFormat("en-IN", {
	timeZone: "Asia/Kolkata",
	dateStyle: "medium",
	timeStyle: "short",
});

const STATUS: Record<string, string> = {
	paid: "Sent",
	rejected: "Not sent",
	cancelled: "Cancelled by the organizer",
};

/** Where a request goes, as one transfer needs it the same for all. */
function destinationOf(r: Row): string {
	return [r.method, r.destination_hint, r.ifsc, r.holder_name, r.pan_hint].join(
		"|",
	);
}

/**
 * The requests to send, as transfers: a press's batch is one, with one
 * reference, when everything in it goes to the same place; otherwise (an
 * event with details of its own) each request is its own.
 */
function transfers(open: readonly Row[]): Row[][] {
	const batches = new Map<string, Row[]>();
	const out: Row[][] = [];
	for (const r of open) {
		if (!r.batch_id) {
			out.push([r]);
			continue;
		}
		const list = batches.get(r.batch_id);
		if (list) list.push(r);
		else {
			const fresh = [r];
			batches.set(r.batch_id, fresh);
			out.push(fresh);
		}
	}
	return out.flatMap((group) =>
		group.length > 1 &&
		group.every((r) => destinationOf(r) === destinationOf(group[0] as Row))
			? [group]
			: group.map((r) => [r]),
	);
}

/**
 * MakeMyEvent's side of withdrawals: what organizers asked for, oldest
 * first; reveal where to send it (logged), send it from the bank, then mark
 * it sent with the bank's reference. Platform admins only, with both
 * sign-in steps; to anyone else this page doesn't exist.
 */
export default async function AdminWithdrawalsPage() {
	const user = await requireUser(HERE, "people");
	const rows = await asUser(user, async (tx) => {
		const [me] = await tx.$queryRaw<{ ok: boolean }[]>`
			SELECT app.is_platform_admin() AS ok`;
		if (!me?.ok) return null;
		return tx.$queryRaw<Row[]>`SELECT * FROM app.admin_withdrawals()`;
	});
	if (!rows) notFound();

	const open = rows.filter((r) => r.status === "requested");
	const decided = rows.filter((r) => r.status !== "requested");
	const now = Date.now();

	return (
		<main className={admin.page}>
			<h1 className={styles.pageTitle}>Withdrawals</h1>

			<section className={styles.card} aria-labelledby="open-withdrawals">
				<div className={styles.cardHead}>
					<h2 className={styles.title} id="open-withdrawals">
						To send
					</h2>
				</div>
				{open.length === 0 ? (
					<p className={styles.empty}>Nothing to send.</p>
				) : (
					<ul className={admin.list}>
						{transfers(open).map((group) => {
							const r = group[0] as Row;
							const batch = group.length > 1 ? r.batch_id : null;
							const amount = group.reduce((n, w) => n + w.amount_minor, 0n);
							const held = group.some(
								(w) => w.held_until !== null && w.held_until.getTime() > now,
							);
							const heldUntil = group
								.map((w) => w.held_until)
								.filter((at): at is Date => at !== null)
								.sort((a, b) => b.getTime() - a.getTime())[0];
							const target = { id: r.id, slug: r.event_slug };
							return (
								<li key={batch ?? r.id} className={admin.item}>
									<div className={admin.itemHead}>
										<p className={admin.amount}>{formatRupees(amount)}</p>
										<p className={admin.event}>
											{batch ? (
												`${group.length} events in one press`
											) : (
												<Link
													href={`/dashboard/${encodeURIComponent(r.event_slug)}/finance`}
												>
													{r.event_title}
												</Link>
											)}
											{r.organization_name ? ` · ${r.organization_name}` : ""}
										</p>
									</div>
									{batch ? (
										<ul className={admin.members}>
											{group.map((w) => (
												<li key={w.id}>
													<Link
														href={`/dashboard/${encodeURIComponent(w.event_slug)}/finance`}
													>
														{w.event_title}
													</Link>
													<span className={styles.mono}>
														{formatRupees(w.amount_minor)}
													</span>
												</li>
											))}
										</ul>
									) : null}
									<dl className={styles.details}>
										<dt>To</dt>
										<dd>
											{r.method === "upi" ? "UPI " : "Bank account "}
											<span className={styles.mono}>{r.destination_hint}</span>
											{r.ifsc ? (
												<>
													{" · "}
													<span className={styles.mono}>{r.ifsc}</span>
												</>
											) : null}
										</dd>
										<dt>Name on account</dt>
										<dd>{r.holder_name}</dd>
										<dt>PAN</dt>
										<dd className={styles.mono}>{r.pan_hint ?? "—"}</dd>
										<dt>Asked by</dt>
										<dd>
											{r.requested_by_email ?? "—"}, {when.format(r.created_at)}
										</dd>
										<dt>Destination</dt>
										<dd>
											{group.some((w) => w.new_destination)
												? held && heldUntil
													? `New: held until ${when.format(heldUntil)}`
													: "New: hold ended"
												: "Their saved payout details"}
										</dd>
									</dl>
									<DecideWithdrawal
										held={held}
										reveal={revealWithdrawal.bind(null, r.id)}
										pay={
											batch
												? payWithdrawalBatch.bind(null, batch)
												: payWithdrawal.bind(null, target)
										}
										reject={
											batch
												? rejectWithdrawalBatch.bind(null, batch)
												: rejectWithdrawal.bind(null, target)
										}
									/>
								</li>
							);
						})}
					</ul>
				)}
			</section>

			<section className={styles.card} aria-labelledby="decided-withdrawals">
				<div className={styles.cardHead}>
					<h2 className={styles.title} id="decided-withdrawals">
						Decided
					</h2>
				</div>
				{decided.length === 0 ? (
					<p className={styles.empty}>None yet.</p>
				) : (
					<ul className={admin.list}>
						{decided.map((r) => (
							<li key={r.id} className={admin.decided}>
								<span className={admin.amountSmall}>
									{formatRupees(r.amount_minor)}
								</span>
								<span className={admin.decidedText}>
									{r.event_title} · {r.destination_hint} ·{" "}
									{STATUS[r.status] ?? r.status}
									{r.utr ? ` · UTR ${r.utr}` : ""}
									{r.reason ? ` · ${r.reason}` : ""}
								</span>
								<span className={admin.when}>
									{r.decided_at ? when.format(r.decided_at) : ""}
								</span>
							</li>
						))}
					</ul>
				)}
			</section>
		</main>
	);
}
