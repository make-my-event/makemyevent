import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ErrorIcon } from "@/components/error-icon";
import { asUser } from "@/lib/db";
import { lastMailFailure } from "@/lib/event-email";
import { requireUser } from "@/lib/require-user";
import { orgSettings, settingsPath } from "../load-org";
import { saveMailServer, sendTestMail } from "./mail-actions";
import { MailActions, type SavedMail } from "./mail-settings";
import styles from "./mail.module.css";

type Props = { params: Promise<{ handle: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
	const { org } = await orgSettings((await params).handle);
	return {
		title: `Email · ${org.name}`,
		robots: { index: false, follow: false },
	};
}

const moment = new Intl.DateTimeFormat("en-IN", {
	timeZone: "Asia/Kolkata",
	dateStyle: "medium",
	timeStyle: "short",
});

/**
 * Custom mail: whether the organization's events email their guests from
 * MakeMyEvent's address or through the organization's own mail server, and
 * the way to change it. Its owner and admins only, at the second sign-in
 * step, as Finance; the database holds to the same rule.
 */
export default async function EmailSettingsPage({ params }: Props) {
	const { handle } = await params;
	const { org, role } = await orgSettings(handle);
	if (role !== "owner" && role !== "admin") notFound();
	const user = await requireUser(settingsPath(handle, "email"), "people");

	const [saved, failure] = await Promise.all([
		asUser(user, (tx) =>
			tx.orgMailServer.findUnique({
				where: { organizationId: org.id },
				select: { host: true, port: true, username: true, fromAddress: true },
			}),
		),
		lastMailFailure(org.id),
	]);
	const current: SavedMail = saved;
	const shownFailure = saved && failure ? failure : null;

	return (
		<section className={styles.card} aria-labelledby="mail-heading">
			<div className={styles.cardHead}>
				<h2 className={styles.title} id="mail-heading">
					Custom mail
				</h2>
				<MailActions
					saved={current}
					save={saveMailServer.bind(null, handle)}
					test={sendTestMail.bind(null, handle)}
				/>
			</div>
			<p className={styles.lead}>
				Passes, cancellations, waiting-list offers and ticket invites from{" "}
				{org.name}'s events can go out through your own mail server, from your
				address. Sign-in and account emails always come from MakeMyEvent. If
				your server fails, the email is sent from MakeMyEvent instead, so guests
				still get it.
			</p>
			{saved ? (
				<dl className={styles.details}>
					<dt>Status</dt>
					<dd>On</dd>
					<dt>Sent from</dt>
					<dd>{saved.fromAddress}</dd>
					<dt>Server</dt>
					<dd className={styles.mono}>
						{saved.host}:{saved.port}
					</dd>
					<dt>Username</dt>
					<dd>{saved.username}</dd>
				</dl>
			) : (
				<p className={styles.status}>
					Off. Guest emails come from MakeMyEvent's address.
				</p>
			)}
			{shownFailure ? (
				<p className={styles.warning} role="alert">
					<ErrorIcon />
					<span>
						On {moment.format(new Date(shownFailure.at))}, your server failed:{" "}
						{shownFailure.message} Those emails were sent from MakeMyEvent
						instead.
					</span>
				</p>
			) : null}
		</section>
	);
}
