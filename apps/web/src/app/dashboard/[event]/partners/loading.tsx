import team from "../overview/team-card.module.css";

/** The section's shape while it loads: the card with a tier and two rows. */
export default function PartnersLoading() {
	return (
		<main aria-busy="true">
			<span className={team.srOnly}>Loading partners and sponsors</span>
			<div className={team.card} aria-hidden="true">
				<div className={team.header}>
					<span className={`${team.bone} ${team.boneTitle}`} />
					<span className={`${team.bone} ${team.boneTool}`} />
				</div>
				{[0, 1, 2].map((row) => (
					<div key={row} className={team.row}>
						<span className={`${team.bone} ${team.boneAvatar}`} />
						<span className={`${team.bone} ${team.boneLine}`} />
					</div>
				))}
			</div>
		</main>
	);
}
