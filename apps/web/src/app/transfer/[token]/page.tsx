import { type FormField, readForm } from "@makemyevent/core";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { SiteHeader } from "@/components/site-header";
import { whenText } from "@/lib/event-text";
import { limited } from "@/lib/rate-limit";
import { transferHash } from "@/lib/transfer-token";
import { AcceptForm } from "./accept-form";
import { loadTransfer } from "./transfer-data";
import styles from "./transfer.module.css";

export const metadata: Metadata = {
	title: "A ticket for you",
	robots: { index: false, follow: false },
	referrer: "no-referrer",
};

type Props = { params: Promise<{ token: string }> };

/**
 * Accepting a ticket someone sent, from the link in the email to the new
 * person (Luma's flow). Who sent it, for which event and ticket, then the
 * event's questions. Taken back, already accepted, or no longer possible
 * (the holder checked in or cancelled, or the event started): the page
 * says so instead.
 *
 * The link is the only key, as a pass link is: anyone with the email can
 * accept it, and only for the address it was sent to.
 */
export default async function TransferPage({ params }: Props) {
	const { token } = await params;
	const secret = decodeURIComponent(token);
	const hash = transferHash(secret);
	if (!hash) notFound();

	const slow = await limited("ticket.view", {});
	if (slow)
		return (
			<Shell>
				<p className={styles.notice} role="alert">
					{slow.message}
				</p>
			</Shell>
		);

	const found = await loadTransfer(hash);
	if (!found) notFound();
	const { view } = found;
	const read = readForm(found.formFields);
	const form: FormField[] = read.ok ? read.fields : [];
	const when = whenText(view.starts_at, view.time_zone);

	const closed =
		view.state === "accepted"
			? "This ticket was accepted. Its pass was emailed to the address it was sent to."
			: view.state === "withdrawn"
				? `${view.from_name} took this ticket back, so it can't be accepted.`
				: view.state === "lapsed"
					? "This ticket can't be accepted any more: it was used or cancelled, or the event has started."
					: form.some((f) => f.kind === "file")
						? "This event's form asks for a file, which can't be added here yet. Contact the organizer."
						: null;

	return (
		<Shell>
			<section className={styles.card} aria-labelledby="transfer-title">
				<div className={styles.head}>
					<p className={styles.kicker}>A ticket for you</p>
					<h1 className={styles.title} id="transfer-title">
						{view.event_title}
					</h1>
					<p className={styles.lead}>
						{when ? `${when}. ` : ""}
						{view.from_name} sent you their {view.ticket_name} ticket.
						{closed
							? ""
							: " Answer the event's questions to accept it and get your own pass."}
					</p>
				</div>
				{closed ? (
					<p className={styles.notice} role="status">
						{closed}
					</p>
				) : (
					<AcceptForm
						token={secret}
						form={form}
						ticketId={view.ticket_id}
						name={view.to_name}
						email={view.to_email}
					/>
				)}
			</section>
		</Shell>
	);
}

function Shell({ children }: { children: React.ReactNode }) {
	return (
		<>
			<SiteHeader />
			<main className={styles.page}>{children}</main>
		</>
	);
}
