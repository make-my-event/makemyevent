import { PAID_TICKET_FEE_TEXT } from "@/lib/business";

/**
 * The use-case and comparison pages, as content. app/(content)/use-cases and
 * app/(content)/compare render them; the sitemap and llms.txt list them.
 *
 * Rules for what goes in here:
 * - Only features that are live on the site. Nothing planned ("soon",
 *   certificates, offline scanning, WhatsApp delivery) until it ships.
 * - Every fact about another product comes from that product's own page,
 *   linked in `sources` with the day it was read. Re-read them before
 *   changing a figure, and update `checked`.
 * - Say plainly where the other product is the better pick.
 */

export type GuideSection = {
	heading: string;
	paragraphs?: string[];
	points?: string[];
};

export type Comparison = {
	/** The other product's name, as the table's column heading. */
	them: string;
	rows: { label: string; us: string; them: string }[];
};

export type Guide = {
	slug: string;
	/** Short name for lists and the footer. */
	label: string;
	/** The page's <title>, before " — MakeMyEvent". */
	title: string;
	description: string;
	h1: string;
	lede: string;
	/** One self-contained paragraph that answers the page's question. */
	answer: string;
	comparison?: Comparison;
	sections: GuideSection[];
	questions: { q: string; a: string }[];
	sources?: { label: string; url: string }[];
	/** When the sources were last read, ISO date. */
	checked?: string;
	/**
	 * When this page's words last changed, ISO date: shown under its heading,
	 * in its structured data and in the sitemap. Change it only with the
	 * content, never on a timer.
	 */
	updated: string;
};

const FEE = PAID_TICKET_FEE_TEXT;

export const USE_CASES: readonly Guide[] = [
	{
		slug: "college-fest-ticketing",
		updated: "2026-12-09",
		label: "College fest ticketing",
		title: "College fest ticketing and registration",
		description: `Run your college fest’s registrations and passes on MakeMyEvent: day passes and pro-show tickets, UPI payments, a QR pass per student and fast gate check-in. Free events cost nothing; paid tickets ${FEE}.`,
		h1: "Ticketing for college fests.",
		lede: "Day passes, pro-show tickets and free workshops on one event page, with a QR pass for every student and volunteers scanning at the gate.",
		answer: `MakeMyEvent lets a fest team publish one event page, sell several ticket types on it, such as a free day pass and a paid pro-show ticket, and collect the details they need through their own registration form. Each student gets a signed QR pass by email. On fest day, volunteers scan passes at the gate from their own phones, and the scanner says at once whether to let someone in, whether they are already in, or whether the pass is not valid. Free tickets cost nothing; each paid ticket costs ${FEE}, payment gateway fee included, and students can pay by UPI, card, net banking or wallet.`,
		sections: [
			{
				heading: "Several tickets, one page",
				paragraphs: [
					"Put every way into the fest on the same page: a free registration for workshops, a paid day pass, a separate pro-show ticket. Each ticket type can have its own price and its own number of places, so the pro-show closes when the ground is full while day passes keep selling.",
				],
			},
			{
				heading: "Ask what you need to know",
				points: [
					"Build the registration form yourself: short and long answers, choices, checkboxes, yes/no, phone, date, number and link questions.",
					"Show a question only when an earlier answer calls for it, such as asking for a college name only from students of other colleges.",
					"Every answer lands in the guest list, which you can search, filter and export as CSV.",
				],
			},
			{
				heading: "Payments without screenshots",
				paragraphs: [
					`Paid tickets are taken through Cashfree Payments, an RBI-authorised payment aggregator, so students pay by UPI, card, net banking or wallet and the ticket is confirmed only when Cashfree confirms the payment. Nobody on the team has to match UPI screenshots against a bank statement. The fee is ${FEE} per paid ticket, and free tickets carry no fee, even at a paid event.`,
				],
			},
			{
				heading: "A gate that keeps moving",
				points: [
					"Volunteers open the scanner in their phone’s browser. There is nothing to install.",
					"It scans continuously, with a distinct sound and colour for admit, already in and stop.",
					"Run several gates: give each its own name and see who came in where.",
					"A volunteer sees only what they need: the guest list and the scanner, not payments or settings.",
				],
			},
			{
				heading: "Bring in students you already have",
				paragraphs: [
					"Import a list of guests from a CSV file or a Google Sheet, for example delegates confirmed by each department. You see a preview first, and only the rows that are complete are added, each with their own pass.",
				],
			},
		],
		questions: [
			{
				q: "Do students need an account to register?",
				a: "No. Students register with their name and email on the event page and get their pass by email.",
			},
			{
				q: "How much does it cost to run a free fest?",
				a: "Nothing. Event pages, registration, QR passes and check-in are free for free tickets.",
			},
			{
				q: "Can our whole committee manage the event?",
				a: "Yes. Add team members as admins, organizers or volunteers. Admins and organizers manage the event; volunteers run check-in.",
			},
		],
	},
	{
		slug: "hackathon-registration",
		updated: "2026-12-09",
		label: "Hackathon registration",
		title: "Hackathon registration and check-in",
		description:
			"Take hackathon applications with your own questions, email every participant a QR pass and check them in at the venue from any phone. Free for free events.",
		h1: "Registration for hackathons.",
		lede: "Ask for GitHub links, skills and team names in your own form, then check participants in at the venue with a QR scan.",
		answer:
			"MakeMyEvent gives a hackathon an event page and a registration form the organisers build themselves, with link, choice, checkbox and yes/no questions, and questions that appear only when an earlier answer calls for them. Every participant gets a signed QR pass by email. At the venue, volunteers scan passes from any phone to check people in, and the guest list shows who has arrived. Hackathons with free entry pay nothing.",
		sections: [
			{
				heading: "An application form that fits",
				points: [
					"Ask for a GitHub or portfolio link, a phone number, years of experience, a track and dietary needs.",
					"Use checkboxes for skills and a choice question for the track.",
					"Ask for the team’s name, so you can group participants in the export.",
					"Add a consent question for your code of conduct.",
				],
			},
			{
				heading: "Limit places and manage the list",
				paragraphs: [
					"Set how many places a ticket has, so registration closes when the hall is full. From the guest list you can invite people directly, edit a registration, cancel and restore one, and block an email address from registering again.",
				],
			},
			{
				heading: "Check-in that knows who is already inside",
				paragraphs: [
					"Passes are signed, so a forged or edited code is refused. Scanning the same pass twice shows that the participant is already in, instead of letting a screenshot through again. If a volunteer scans the wrong person, they can undo the last check-in.",
				],
			},
		],
		questions: [
			{
				q: "Can participants register as a team?",
				a: "Each participant registers on their own and gets their own pass. Add a team name question to group them.",
			},
			{
				q: "Can we charge a registration fee?",
				a: `Yes. Paid tickets cost ${FEE} each, payment gateway fee included, and participants can pay by UPI, card, net banking or wallet.`,
			},
		],
	},
	{
		slug: "college-club-events",
		updated: "2026-12-09",
		label: "College club events",
		title: "Event registration for college clubs",
		description:
			"A free way for college clubs to publish events, take registrations, send QR passes and record attendance. Hand the club over to next year’s team without losing anything.",
		h1: "Events for college clubs.",
		lede: "Workshops, talks and meetups, each with its own page, registration and QR passes, run by the club’s team and free for free events.",
		answer:
			"MakeMyEvent gives a college club a free way to run its events: each event gets a shareable page, a registration form and a QR pass for every attendee, and the club checks people in by scanning passes from a phone. The guest list exports as CSV, which gives the club an attendance record. Club members join the event’s team as admins, organizers or volunteers, so the work is shared and nothing depends on one person’s account.",
		sections: [
			{
				heading: "A page you can share anywhere",
				paragraphs: [
					"Every event gets its own page with the poster, date, venue, description and the club’s social links. Share the link on your club’s group chats and social media, and published events also appear in the public events list on MakeMyEvent.",
				],
			},
			{
				heading: "Attendance without a sign-in sheet",
				paragraphs: [
					"Scan passes at the door, and the guest list records who came and when. Export the list as CSV for your faculty coordinator or for certificates you issue yourself.",
				],
			},
			{
				heading: "Built for teams that change every year",
				points: [
					"Add club members to an event’s team by email, as admins, organizers or volunteers.",
					"Volunteers can only check people in, so first-years can help at the door safely.",
					"Organisers sign in with two-step verification once an event has people registered.",
				],
			},
		],
		questions: [
			{
				q: "Is it free for clubs?",
				a: "Yes, for free events. There is no monthly fee; only paid tickets carry a fee.",
			},
			{
				q: "Can attendees find our event on their own?",
				a: "Published events are listed on MakeMyEvent’s public events page, where people can search by city and date.",
			},
		],
	},
];

export const COMPARISONS: readonly Guide[] = [
	{
		slug: "google-forms-upi",
		updated: "2026-12-09",
		label: "vs Google Forms + UPI",
		title: "MakeMyEvent vs Google Forms + UPI for event registration",
		description:
			"Collecting registrations on Google Forms and payments by UPI screenshot? See how MakeMyEvent differs: confirmed payments, a QR pass per guest and phone check-in.",
		h1: "MakeMyEvent vs Google Forms + UPI.",
		lede: "Many events in India start with a Google Form and a UPI ID. Here is what changes when registration, payment and entry are one system.",
		answer:
			"Google Forms is a free, flexible tool for collecting answers, and for a small free event it may be all you need. Google’s own help describes it as a tool for surveys, quizzes and forms; it does not describe taking payments, issuing tickets or checking people in. So organisers who charge usually add a UPI ID, ask for a screenshot or transaction ID, and match payments by hand. MakeMyEvent takes the payment through Cashfree and confirms the ticket only when Cashfree confirms the payment, emails each guest a signed QR pass, and checks guests in by scanning that pass.",
		comparison: {
			them: "Google Forms + UPI",
			rows: [
				{
					label: "Cost for a free event",
					us: "₹0",
					them: "₹0",
				},
				{
					label: "Taking payment",
					us: "UPI, card, net banking and wallets through Cashfree",
					them: "Not described in Google’s Forms help; usually a UPI ID shared with the form",
				},
				{
					label: "Confirming who paid",
					us: "Automatic, from Cashfree’s record of the payment",
					them: "By hand, from screenshots or transaction IDs",
				},
				{
					label: "Ticket for each guest",
					us: "A signed QR pass by email",
					them: "Not described in Google’s Forms help",
				},
				{
					label: "Check-in at the door",
					us: "Scan passes with any phone; repeat scans are flagged",
					them: "A printed list or a spreadsheet",
				},
				{
					label: "Place limits",
					us: "Per ticket type; registration closes when full",
					them: "Closed by hand",
				},
				{
					label: "Fee on paid tickets",
					us: `${FEE} per paid ticket, gateway fee included`,
					them: "No platform fee",
				},
			],
		},
		sections: [
			{
				heading: "When Google Forms is enough",
				paragraphs: [
					"If your event is free, small, and nobody checks names at the door, a Google Form is quick and everyone knows how to use it. MakeMyEvent is also free for free events, so the difference there is the QR pass, the event page and check-in, not the price.",
				],
			},
			{
				heading: "Where the form starts to hurt",
				points: [
					"Matching hundreds of UPI screenshots against a bank statement, and spotting the fake or reused ones.",
					"Students who paid but whose names are missing from the sheet at the gate.",
					"Closing registration by hand when the hall is full, after it has already overflowed.",
					"Someone entering twice on a forwarded confirmation.",
				],
			},
			{
				heading: "Moving an event over",
				paragraphs: [
					"If you already have registrations in a Google Sheet, import them as guests: each one gets a QR pass by email, and you can check everyone in with the scanner on the day.",
				],
			},
		],
		questions: [
			{
				q: "Does MakeMyEvent charge for free events?",
				a: "No. Free tickets carry no fee.",
			},
			{
				q: "Can I keep using my existing Google Sheet?",
				a: "You can import it, as a CSV or straight from a Google Sheet link, and send passes to everyone on it.",
			},
		],
		sources: [
			{
				label: "Google Docs Editors Help: How to use Google Forms",
				url: "https://support.google.com/docs/answer/6281888",
			},
		],
		checked: "2026-12-03",
	},
	{
		slug: "eventbrite",
		updated: "2026-12-09",
		label: "vs Eventbrite",
		title: "MakeMyEvent vs Eventbrite for events in India",
		description: `Comparing MakeMyEvent and Eventbrite for Indian events: fees in rupees (${FEE} per paid ticket, gateway included), UPI payments, QR passes and check-in.`,
		h1: "MakeMyEvent vs Eventbrite.",
		lede: "Eventbrite is one of the largest ticketing platforms in the world. MakeMyEvent is built for events in India, priced in rupees with UPI at checkout.",
		answer: `Eventbrite is a global ticketing marketplace with a large audience of people looking for events. Its pricing page lists a service fee of 3.7% + $1.79 per paid ticket plus a 2.9% payment processing fee per order, in US dollars, and free events at no cost. MakeMyEvent is built for Indian organisers: one fee of ${FEE} per paid ticket in rupees, with the payment gateway fee already included, attendees paying by UPI, card, net banking or wallet through Cashfree, and free events also at no cost.`,
		comparison: {
			them: "Eventbrite",
			rows: [
				{
					label: "Free events",
					us: "No fee",
					them: "No fee",
				},
				{
					label: "Fee on a paid ticket",
					us: `${FEE}, payment gateway fee included`,
					them: "3.7% + $1.79 service fee, plus 2.9% payment processing per order",
				},
				{
					label: "Currency of the published fee",
					us: "Indian rupees",
					them: "US dollars on the pricing page we read",
				},
				{
					label: "Payment methods",
					us: "UPI, cards, net banking and wallets through Cashfree",
					them: "See Eventbrite’s checkout for your country",
				},
				{
					label: "Who pays the fee",
					us: "The organiser chooses: the guest pays it on top, or it comes out of the ticket price",
					them: "Buyers by default; organisers can choose to absorb it",
				},
				{
					label: "Audience",
					us: "Your own audience, plus a public events list",
					them: "A large global marketplace of event-goers",
				},
			],
		},
		sections: [
			{
				heading: "When Eventbrite is the better pick",
				paragraphs: [
					"If your audience is spread across countries, or you want to be found by people browsing a large international marketplace, Eventbrite’s reach is hard to match.",
				],
			},
			{
				heading: "When MakeMyEvent fits better",
				points: [
					"Your attendees are in India and expect to pay by UPI.",
					"You want one fee in rupees that already includes the payment gateway.",
					"You run college or community events where volunteers check people in from their own phones.",
				],
			},
			{
				heading: "A worked example",
				paragraphs: [
					`On a ₹500 ticket, MakeMyEvent’s fee is 3% of ₹500 plus ₹3, which is ₹18, and that already includes the payment gateway. There is nothing else to add.`,
				],
			},
		],
		questions: [
			{
				q: "Does Eventbrite charge for free events?",
				a: "Its pricing page says there are no fees for free events. MakeMyEvent doesn’t charge for them either.",
			},
		],
		sources: [
			{
				label: "Eventbrite: Organizer pricing",
				url: "https://www.eventbrite.com/organizer/pricing/",
			},
		],
		checked: "2026-12-03",
	},
	{
		slug: "luma",
		updated: "2026-12-09",
		label: "vs Luma",
		title: "MakeMyEvent vs Luma for events in India",
		description: `Comparing MakeMyEvent and Luma: Luma’s 5% platform fee on paid events on its free plan versus ${FEE} per paid ticket in rupees, gateway included, with UPI.`,
		h1: "MakeMyEvent vs Luma.",
		lede: "Luma is a polished event tool popular with tech communities. Here is how its pricing and payments compare for events in India.",
		answer: `Luma’s pricing page lists a 5% platform fee on paid events on its free plan, on top of the card fee charged by Stripe, its payment processor (typically 2.9% + 30 cents), and a 0% platform fee on Luma Plus at $59 a month billed annually. MakeMyEvent has no plans or monthly fee: free events cost nothing, and each paid ticket costs ${FEE} in rupees with the payment gateway fee included, paid by UPI, card, net banking or wallet through Cashfree.`,
		comparison: {
			them: "Luma",
			rows: [
				{
					label: "Free events",
					us: "No fee",
					them: "Free plan",
				},
				{
					label: "Platform fee on paid tickets",
					us: `${FEE} per paid ticket, gateway fee included`,
					them: "5% on the free plan; 0% on Luma Plus",
				},
				{
					label: "Payment processing",
					us: "Included in the fee above",
					them: "Stripe’s card fee on top, typically 2.9% + 30 cents",
				},
				{
					label: "Monthly plan",
					us: "None",
					them: "Luma Plus, $59 a month billed annually",
				},
				{
					label: "Payment methods",
					us: "UPI, cards, net banking and wallets through Cashfree",
					them: "Credit cards, Apple Pay and Google Pay, per its pricing page",
				},
				{
					label: "Check-in",
					us: "Scan QR passes with any phone, several doors",
					them: "See Luma’s own documentation",
				},
			],
		},
		sections: [
			{
				heading: "When Luma is the better pick",
				paragraphs: [
					"Luma is well designed and widely used by startup and tech communities, with calendars people can subscribe to. If your community already lives there and your events are free, it is a good choice.",
				],
			},
			{
				heading: "When MakeMyEvent fits better",
				points: [
					"You charge in rupees and your attendees expect UPI.",
					"You want the gateway fee included, with no separate card fee on top.",
					"You don’t want a monthly plan to bring the platform fee down.",
				],
			},
		],
		questions: [
			{
				q: "Is MakeMyEvent free like Luma’s free plan?",
				a: "Yes for free events. For paid events MakeMyEvent charges per paid ticket instead of a monthly plan.",
			},
		],
		sources: [{ label: "Luma: Pricing", url: "https://luma.com/pricing" }],
		checked: "2026-12-03",
	},
];

/**
 * Every product side by side, for the /compare page. Only facts already on
 * the pages above, from the same sources; a cell their pages don't cover
 * says so rather than guessing.
 */
export const COMPARE_ALL = {
	products: ["MakeMyEvent", "Google Forms + UPI", "Eventbrite", "Luma"],
	rows: [
		{
			label: "Free events",
			cells: ["No fee", "No fee", "No fee", "Free plan"],
		},
		{
			label: "Fee on a paid ticket",
			cells: [
				`${FEE}, payment gateway fee included`,
				"No platform fee; the form itself takes no payment",
				"3.7% + $1.79 service fee, plus 2.9% payment processing per order",
				"5% on the free plan plus Stripe’s card fee; 0% on Luma Plus",
			],
		},
		{
			label: "Monthly plan",
			cells: [
				"None",
				"None",
				"Not on the pricing page we read",
				"Luma Plus, $59 a month billed annually",
			],
		},
		{
			label: "Fees shown in",
			cells: ["Indian rupees", "No fee to show", "US dollars", "US dollars"],
		},
		{
			label: "Payment methods",
			cells: [
				"UPI, cards, net banking and wallets through Cashfree",
				"Usually a UPI ID shared with the form",
				"See Eventbrite’s checkout for your country",
				"Credit cards, Apple Pay and Google Pay",
			],
		},
		{
			label: "Confirming who paid",
			cells: [
				"Automatic, from Cashfree’s record of the payment",
				"By hand, from screenshots or transaction IDs",
				"Through Eventbrite’s own payment processing",
				"Through Stripe, Luma’s payment processor",
			],
		},
		{
			label: "Check-in at the door",
			cells: [
				"Scan QR passes with any phone, at one door or several",
				"A printed list or a spreadsheet",
				"Not on the pricing page we read",
				"Not on the pricing page we read",
			],
		},
	],
} as const;

export function findGuide(
	list: readonly Guide[],
	slug: string,
): Guide | undefined {
	return list.find((guide) => guide.slug === slug);
}
