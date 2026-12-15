import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import styles from "@/app/dashboard/payouts/payouts.module.css";
import { asUser } from "@/lib/db";
import { requireUser } from "@/lib/require-user";
import admin from "../withdrawals/admin.module.css";
import { resumeInviteMail, unverifyOrgMail, verifyOrgMail } from "./actions";
import { ResumeForm, UnverifyForm, VerifyForm } from "./mail-forms";

export const metadata: Metadata = {
	title: "Mail access",
	robots: { index: false, follow: false },
};

const HERE = "/admin/mail";

type Row = {
	organization_id: string;
	handle: string;
	name: string;
	verified: boolean;
	weekly_limit: number;
	used: number;
	note: string | null;
	verified_at: Date | null;
	own_server: boolean;
};

type Pause = {
	id: bigint;
	organization_id: string | null;
	handle: string | null;
	name: string | null;
	host_email: string | null;
	reason: "complaints" | "bounces";
	sent: number;
	bounces: number;
	complaints: number;
	paused_at: Date;
};

const when = new Intl.DateTimeFormat("en-IN", {
	timeZone: "Asia/Kolkata",
	dateStyle: "medium",
});

const count = (n: number) => n.toLocaleString("en-IN");

/**
 * The weekly limit on ticket invite emails sent through MakeMyEvent's mail
 * (20261219130000_invite_mail_limit): 15 a week for an organization until
 * it's verified here, as Luma verifies a calendar before raising its sends.
 * Lists the verified ones, and those at the limit this week that aren't.
 * Platform admins only, with both sign-in steps; to anyone else this page
 * doesn't exist.
 */
export default async function AdminMailPage() {
	const user = await requireUser(HERE, "people");
	const read = await asUser(user, async (tx) => {
		const [me] = await tx.$queryRaw<{ ok: boolean }[]>`
			SELECT app.is_platform_admin() AS ok`;
		if (!me?.ok) return null;
		const orgs = await tx.$queryRaw<Row[]>`SELECT * FROM app.admin_mail_orgs()`;
		const pauses = await tx.$queryRaw<
			Pause[]
		>`SELECT * FROM app.admin_mail_pauses()`;
		return { orgs, pauses };
	});
	if (!read) notFound();
	const { orgs: rows, pauses } = read;
	const verified = rows.filter((r) => r.verified);
	const atLimit = rows.filter((r) => !r.verified);

	return (
		<main className={admin.page}>
			<h1 className={styles.pageTitle}>Mail access</h1>
			<p className={styles.lead}>
				Ticket invites sent through MakeMyEvent&rsquo;s mail are limited to 15 a
				week for each organization, and for each person&rsquo;s own events.
				Verify an organization to raise its limit for all its events. An
				organization with its own mail server has no limit. A sender whose
				invites bounce or get marked as spam too often is paused until you
				resume it.
			</p>

			<section className={styles.card} aria-labelledby="paused">
				<div className={styles.cardHead}>
					<h2 className={styles.title} id="paused">
						Paused for bounces or spam
					</h2>
				</div>
				<p className={styles.help}>
					Paused automatically, in the last 30 days or since the last resume: 2
					or more spam reports above 0.08% of its invite emails, or 3 or more
					hard bounces above 4%. Resend&rsquo;s own limits for the whole site.
				</p>
				{pauses.length === 0 ? (
					<p className={styles.empty}>Nothing is paused.</p>
				) : (
					<table className={admin.table}>
						<thead>
							<tr>
								<th scope="col">Sender</th>
								<th scope="col">Why</th>
								<th scope="col" className={admin.end}>
									Sent
								</th>
								<th scope="col" className={admin.end}>
									Bounced
								</th>
								<th scope="col" className={admin.end}>
									Spam
								</th>
								<th scope="col">Paused</th>
								<th scope="col">
									<span className={styles.srOnly}>Action</span>
								</th>
							</tr>
						</thead>
						<tbody>
							{pauses.map((p) => (
								<tr key={String(p.id)}>
									<td>
										{p.handle ? (
											<>
												<Link href={`/${encodeURIComponent(p.handle)}`}>
													{p.name}
												</Link>{" "}
												<span className={styles.mono}>@{p.handle}</span>
											</>
										) : (
											<>
												{p.name}{" "}
												<span className={styles.help}>
													(own events, {p.host_email})
												</span>
											</>
										)}
									</td>
									<td>
										{p.reason === "complaints" ? "Spam reports" : "Bounces"}
									</td>
									<td className={`${admin.end} ${styles.mono}`}>
										{count(p.sent)}
									</td>
									<td className={`${admin.end} ${styles.mono}`}>
										{count(p.bounces)}
									</td>
									<td className={`${admin.end} ${styles.mono}`}>
										{count(p.complaints)}
									</td>
									<td className={admin.when}>{when.format(p.paused_at)}</td>
									<td>
										<ResumeForm
											action={resumeInviteMail.bind(null, String(p.id))}
											name={p.name ?? p.handle ?? "this sender"}
										/>
									</td>
								</tr>
							))}
						</tbody>
					</table>
				)}
			</section>

			<section className={styles.card} aria-labelledby="verify-org">
				<div className={styles.cardHead}>
					<h2 className={styles.title} id="verify-org">
						Verify an organization
					</h2>
				</div>
				<VerifyForm action={verifyOrgMail} />
				<p className={styles.help}>
					Already verified? Enter its handle again to change the limit or note.
				</p>
			</section>

			<section className={styles.card} aria-labelledby="at-limit">
				<div className={styles.cardHead}>
					<h2 className={styles.title} id="at-limit">
						At the limit this week
					</h2>
				</div>
				{atLimit.length === 0 ? (
					<p className={styles.empty}>No organization is at its limit.</p>
				) : (
					<table className={admin.table}>
						<thead>
							<tr>
								<th scope="col">Organization</th>
								<th scope="col" className={admin.end}>
									Sent this week
								</th>
								<th scope="col">
									<span className={styles.srOnly}>Action</span>
								</th>
							</tr>
						</thead>
						<tbody>
							{atLimit.map((r) => (
								<tr key={r.organization_id}>
									<td>
										<OrgName row={r} />
									</td>
									<td className={`${admin.end} ${styles.mono}`}>
										{count(r.used)} of {count(r.weekly_limit)}
									</td>
									<td>
										<VerifyForm
											action={verifyOrgMail}
											handle={r.handle}
											submit="Verify"
										/>
									</td>
								</tr>
							))}
						</tbody>
					</table>
				)}
			</section>

			<section className={styles.card} aria-labelledby="verified-orgs">
				<div className={styles.cardHead}>
					<h2 className={styles.title} id="verified-orgs">
						Verified
					</h2>
				</div>
				{verified.length === 0 ? (
					<p className={styles.empty}>None yet.</p>
				) : (
					<table className={admin.table}>
						<thead>
							<tr>
								<th scope="col">Organization</th>
								<th scope="col" className={admin.end}>
									Sent this week
								</th>
								<th scope="col">Note</th>
								<th scope="col">Verified</th>
								<th scope="col">
									<span className={styles.srOnly}>Action</span>
								</th>
							</tr>
						</thead>
						<tbody>
							{verified.map((r) => (
								<tr key={r.organization_id}>
									<td>
										<OrgName row={r} />
									</td>
									<td className={`${admin.end} ${styles.mono}`}>
										{count(r.used)} of {count(r.weekly_limit)}
									</td>
									<td>{r.note ?? "—"}</td>
									<td className={admin.when}>
										{r.verified_at ? when.format(r.verified_at) : "—"}
									</td>
									<td>
										<UnverifyForm
											action={unverifyOrgMail.bind(null, r.organization_id)}
											name={r.name}
										/>
									</td>
								</tr>
							))}
						</tbody>
					</table>
				)}
			</section>
		</main>
	);
}

function OrgName({ row }: { row: Row }) {
	return (
		<>
			<Link href={`/${encodeURIComponent(row.handle)}`}>{row.name}</Link>{" "}
			<span className={styles.mono}>@{row.handle}</span>
			{row.own_server ? (
				<>
					{" "}
					<span className={styles.help}>(own mail server)</span>
				</>
			) : null}
		</>
	);
}
