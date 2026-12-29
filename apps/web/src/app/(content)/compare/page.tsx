import Link from "next/link";
import { COMPARE_ALL, COMPARISONS } from "@/lib/guides";
import { PAGE_UPDATED } from "@/lib/page-dates";
import { publicPageMetadata } from "@/lib/site";
import { ComparisonTable, GuideIndex } from "../guide-page";
import guide from "../guide.module.css";
import { COMPARE_SECTION } from "./section";

const DESCRIPTION =
	"MakeMyEvent, Google Forms + UPI, Eventbrite and Luma side by side for events in India: fees in rupees, UPI payments, QR passes and check-in.";

export const metadata = publicPageMetadata({
	path: "/compare",
	// Absolute: the template would add "— MakeMyEvent" a second time.
	title: { absolute: "MakeMyEvent alternatives and comparisons" },
	description: DESCRIPTION,
});

const checkedFormat = new Intl.DateTimeFormat("en-IN", {
	day: "numeric",
	month: "long",
	year: "numeric",
	timeZone: "UTC",
});

// The oldest reading among the sources, so the date never overstates.
const checked = COMPARISONS.flatMap((page) => page.checked ?? []).sort()[0];
const sources = COMPARISONS.flatMap((page) => page.sources ?? []);

export default function ComparePage() {
	return (
		<GuideIndex
			section={COMPARE_SECTION}
			h1="How MakeMyEvent compares."
			lede="Honest comparisons with the tools organisers in India use today, with sources for every fact about them."
			description={DESCRIPTION}
			updated={PAGE_UPDATED["/compare"]}
			pages={COMPARISONS}
			cardsHeading="Each one in detail"
		>
			<ComparisonTable
				caption="Every option, side by side"
				products={COMPARE_ALL.products}
				rows={COMPARE_ALL.rows}
			/>
			<p className={guide.tableNote}>
				Facts about other products come from their own pages
				{checked && (
					<>
						, read on{" "}
						<time dateTime={checked}>
							{checkedFormat.format(new Date(checked))}
						</time>
					</>
				)}
				:{" "}
				{sources.map((source, i) => (
					<span key={source.url}>
						{i > 0 && ", "}
						<a href={source.url} rel="noopener" target="_blank">
							{source.label}
						</a>
					</span>
				))}
				. Prices change, so check the latest there. Spotted something out of
				date? <Link href="/contact">Tell us</Link>.
			</p>
		</GuideIndex>
	);
}
