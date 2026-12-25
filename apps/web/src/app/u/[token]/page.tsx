import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { SiteHeader } from "@/components/site-header";
import { asVisitor } from "@/lib/db";
import { masterKey } from "@/lib/pass-token";
import { readUnsubscribe } from "@/lib/unsubscribe-token";
import { UnsubscribeButton } from "./unsubscribe-button";
import styles from "./unsubscribe.module.css";

export const metadata: Metadata = {
	title: "Unsubscribe",
	robots: { index: false, follow: false },
	referrer: "no-referrer",
};

type Props = { params: Promise<{ token: string }> };

/**
 * The unsubscribe link in an event's thank-you and sorry emails. Opening it
 * changes nothing: mail scanners open every link, so the guest presses the
 * button. Mail apps' own unsubscribe buttons post to /api/unsubscribe.
 */
export default async function UnsubscribePage({ params }: Props) {
	const { token: raw } = await params;
	const token = decodeURIComponent(raw);
	const master = masterKey();
	const read = master ? readUnsubscribe(master, token) : null;
	if (!read) notFound();

	const event = await asVisitor((tx) =>
		tx.event.findFirst({
			where: { id: read.eventId },
			select: { title: true },
		}),
	);
	const from = event?.title ?? "this event";

	return (
		<>
			<SiteHeader />
			<main className={styles.page}>
				<div className={styles.card}>
					<h1 className={styles.title}>Unsubscribe from {from}</h1>
					<p className={styles.body}>
						{read.address} will stop getting emails like the thank-you and
						sorry-we-missed-you emails from {from}. Your tickets and anything
						you need for an event still come.
					</p>
					<UnsubscribeButton token={token} />
				</div>
			</main>
		</>
	);
}
