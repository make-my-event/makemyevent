import type { Metadata } from "next";
import { PostEmailPage } from "../email/post-email-page";

export const metadata: Metadata = {
	title: "Thank-you email",
	robots: { index: false, follow: false },
};

type Props = { params: Promise<{ event: string }> };

/** Post Event's thank-you email, to guests who were checked in. */
export default async function ThankYouPage({ params }: Props) {
	const { event } = await params;
	return <PostEmailPage slug={event} kind="thank_you" />;
}
