import type { PublicSponsorTier } from "@/lib/public-event";
import { imageUrl } from "@/lib/storage";
import styles from "./sponsors.module.css";

/**
 * Partners and sponsors on the public page: each tier under its name, its
 * logos at the tier's size, each opening the sponsor's site when it has one.
 * A sponsor without a logo shows its name in the logo's place.
 */
export function Sponsors({
	tiers,
	className,
}: {
	tiers: PublicSponsorTier[];
	className: string;
}) {
	return (
		<section
			className={className}
			id="sponsors"
			aria-labelledby="sponsors-label"
		>
			<h2 className={styles.label} id="sponsors-label">
				Partners and sponsors
			</h2>
			<div className={styles.tiers}>
				{tiers.map((tier) => (
					<div key={tier.id} className={styles.tier}>
						<h3 className={styles.tierName}>{tier.name}</h3>
						<ul className={styles.logos} data-size={tier.size}>
							{tier.sponsors.map((sponsor) => {
								const face = sponsor.logoPath ? (
									// biome-ignore lint/performance/noImgElement: a stored logo, already sized by the server; next/image would re-encode it
									<img
										className={styles.logo}
										src={imageUrl(sponsor.logoPath)}
										alt={sponsor.name}
										loading="lazy"
										decoding="async"
									/>
								) : (
									<span className={styles.name}>{sponsor.name}</span>
								);
								return (
									<li key={sponsor.id}>
										{sponsor.url ? (
											<a
												className={styles.tile}
												href={sponsor.url}
												target="_blank"
												rel="sponsored noopener noreferrer"
												title={sponsor.name}
											>
												{face}
												<span className={styles.srOnly}>
													{" "}
													(opens in a new tab)
												</span>
											</a>
										) : (
											<span className={styles.tile} title={sponsor.name}>
												{face}
											</span>
										)}
									</li>
								);
							})}
						</ul>
					</div>
				))}
			</div>
		</section>
	);
}
