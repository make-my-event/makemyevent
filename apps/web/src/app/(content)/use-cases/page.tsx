import { USE_CASES } from "@/lib/guides";
import { PAGE_UPDATED } from "@/lib/page-dates";
import { publicPageMetadata } from "@/lib/site";
import { GuideIndex } from "../guide-page";
import { USE_CASE_SECTION } from "./section";

const DESCRIPTION =
	"How colleges, clubs and organisers run their events on MakeMyEvent: fest ticketing, hackathon registration and club events, with QR passes and phone check-in.";

export const metadata = publicPageMetadata({
	path: "/use-cases",
	title: "Use cases",
	description: DESCRIPTION,
});

export default function UseCasesPage() {
	return (
		<GuideIndex
			section={USE_CASE_SECTION}
			h1="What people run on MakeMyEvent."
			lede="Event pages, registration, QR passes and check-in, put to work for different kinds of events."
			description={DESCRIPTION}
			updated={PAGE_UPDATED["/use-cases"]}
			pages={USE_CASES}
		/>
	);
}
