import Link from "next/link";
import { ADDRESS_LINE, BUSINESS } from "@/lib/business";
import { COMPARISONS, USE_CASES } from "@/lib/guides";
import { Brand } from "./brand";
import styles from "./site-footer.module.css";

const COLUMNS = [
	{
		heading: "Product",
		links: [
			{ label: "Features", href: "/#features" },
			{ label: "How it works", href: "/#how-it-works" },
			{ label: "Pricing", href: "/pricing" },
			{ label: "Upcoming events", href: "/events" },
		],
	},
	{
		heading: "Use cases",
		links: [
			...USE_CASES.map((page) => ({
				label: page.label,
				href: `/use-cases/${page.slug}`,
			})),
			{ label: "All use cases", href: "/use-cases" },
		],
	},
	{
		heading: "Compare",
		links: [
			...COMPARISONS.map((page) => ({
				label: page.label,
				href: `/compare/${page.slug}`,
			})),
			{ label: "All alternatives", href: "/compare" },
		],
	},
	{
		heading: "Company",
		links: [
			{ label: "About", href: "/about" },
			{ label: "Contact", href: "/contact" },
			// Open source under the AGPL: the code is a link away from every page.
			{ label: "Source code", href: BUSINESS.sourceCode, external: true },
		],
	},
	{
		heading: "Legal",
		links: [
			{ label: "Privacy Policy", href: "/privacy-policy" },
			{ label: "Terms of Service", href: "/terms-of-service" },
			{ label: "Refund & Cancellation Policy", href: "/refund-policy" },
		],
	},
];

export function SiteFooter() {
	return (
		<footer className={styles.footer}>
			<div className={styles.inner}>
				<div className={styles.grid}>
					<div className={styles.about}>
						<Brand />
						<p className={styles.tagline}>
							Making events easier to organise and better to experience.
						</p>
					</div>

					{COLUMNS.map((column) => (
						<nav key={column.heading} aria-label={column.heading}>
							<h2 className={styles.heading}>{column.heading}</h2>
							<ul className={styles.list}>
								{column.links.map((link) => (
									<li key={link.label}>
										{"external" in link ? (
											<a
												className={styles.link}
												href={link.href}
												rel="noopener"
											>
												{link.label}
											</a>
										) : (
											<Link className={styles.link} href={link.href}>
												{link.label}
											</Link>
										)}
									</li>
								))}
							</ul>
						</nav>
					))}
				</div>

				<div className={styles.base}>
					<p className={styles.legal}>
						© {new Date().getFullYear()} {BUSINESS.name}. Owned and operated by{" "}
						{BUSINESS.owner} ({BUSINESS.structure}). Registered Office:{" "}
						{ADDRESS_LINE}.
					</p>
					<p className={styles.legal}>
						Sample events and names on this page are illustrative.
					</p>
				</div>
			</div>
		</footer>
	);
}
