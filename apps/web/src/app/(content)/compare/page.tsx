import { COMPARISONS } from "@/lib/guides";
import { publicPageMetadata } from "@/lib/site";
import { GuideIndex } from "../guide-page";
import { COMPARE_SECTION } from "./section";

export const metadata = publicPageMetadata({
	path: "/compare",
	title: "MakeMyEvent alternatives and comparisons",
	description:
		"How MakeMyEvent compares with Google Forms + UPI, Eventbrite and Luma for events in India: fees in rupees, UPI payments, QR passes and check-in.",
});

export default function ComparePage() {
	return (
		<GuideIndex
			section={COMPARE_SECTION}
			h1="How MakeMyEvent compares."
			lede="Honest comparisons with the tools organisers in India use today, with sources for every fact about them."
			pages={COMPARISONS}
		/>
	);
}
