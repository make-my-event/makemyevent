import team from "../overview/team-card.module.css";

/** The section's shape while it loads: the card with a day of three rows. */
export default function SubEventsLoading() {
	return (
		<main aria-busy="true">
			<span className={team.srOnly}>Loading sub-events</span>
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
