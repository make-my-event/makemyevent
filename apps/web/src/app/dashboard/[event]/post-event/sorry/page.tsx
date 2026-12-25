import type { Metadata } from "next";
import { PostEmailPage } from "../email/post-email-page";

export const metadata: Metadata = {
	title: "Sorry we missed you",
	robots: { index: false, follow: false },
};

type Props = { params: Promise<{ event: string }> };

/** Post Event's sorry email, to confirmed guests who weren't checked in. */
export default async function SorryPage({ params }: Props) {
	const { event } = await params;
	return <PostEmailPage slug={event} kind="missed" />;
}
