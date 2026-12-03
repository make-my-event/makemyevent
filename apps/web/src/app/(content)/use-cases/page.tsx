import { USE_CASES } from "@/lib/guides";
import { publicPageMetadata } from "@/lib/site";
import { GuideIndex } from "../guide-page";
import { USE_CASE_SECTION } from "./section";

export const metadata = publicPageMetadata({
	path: "/use-cases",
	title: "Use cases",
	description:
		"How colleges, clubs and organisers run their events on MakeMyEvent: fest ticketing, hackathon registration and club events, with QR passes and phone check-in.",
});

export default function UseCasesPage() {
	return (
		<GuideIndex
			section={USE_CASE_SECTION}
			h1="What people run on MakeMyEvent."
			lede="Event pages, registration, QR passes and check-in, put to work for different kinds of events."
			pages={USE_CASES}
		/>
	);
}
