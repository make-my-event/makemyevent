import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { SiteHeader } from "@/components/site-header";
import { feedbackForm } from "@/lib/feedback";
import { startingRating } from "@/lib/feedback-token";
import { FeedbackFormView } from "./feedback-form";
import styles from "./feedback.module.css";

export const metadata: Metadata = {
	title: "Rate the event",
	robots: { index: false, follow: false },
	referrer: "no-referrer",
};

type Props = {
	params: Promise<{ token: string }>;
	searchParams: Promise<{ r?: string | string[] }>;
};

/**
 * The rating links in the thank-you email open here. Opening it saves
 * nothing: mail scanners open every link, so the number tapped in the email
 * is only picked, and the guest presses Send.
 */
export default async function FeedbackPage({ params, searchParams }: Props) {
	const [{ token: raw }, { r }] = await Promise.all([params, searchParams]);
	const token = decodeURIComponent(raw);
	// A test email's rating links come here, to say so; nothing is saved.
	if (token === "test")
		return (
			<>
				<SiteHeader />
				<main className={styles.page}>
					<div className={styles.card}>
						<h1 className={styles.title}>This is a test</h1>
						<p className={styles.body}>
							{startingRating(r) ? `You tapped ${startingRating(r)}. ` : ""}
							In the real email, each guest's numbers open their own page, where
							they can send their rating and a comment. Nothing was saved.
						</p>
					</div>
				</main>
			</>
		);
	const form = await feedbackForm(token);
	if (!form) notFound();

	return (
		<>
			<SiteHeader />
			<main className={styles.page}>
				<div className={styles.card}>
					{form.open ? (
						<FeedbackFormView
							token={token}
							eventTitle={form.eventTitle}
							guestName={form.guestName}
							saved={
								form.rating === null
									? null
									: { rating: form.rating, comment: form.comment ?? "" }
							}
							picked={startingRating(r)}
						/>
					) : (
						<>
							<h1 className={styles.title}>{form.eventTitle}</h1>
							<p className={styles.body}>
								{form.asked
									? "Answers for this event have closed."
									: "Ratings aren't open for this event."}
							</p>
							{form.rating !== null ? (
								<p className={styles.done}>
									You rated it {form.rating} out of 5. Thank you.
								</p>
							) : null}
						</>
					)}
				</div>
			</main>
		</>
	);
}
