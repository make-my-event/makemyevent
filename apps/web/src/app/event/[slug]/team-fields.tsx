"use client";

import {
	TEAM_NAME_MAX,
	type TeamDraft,
	type TeamProblemKey,
} from "@makemyevent/core";
import { useId } from "react";
import { CloseIcon, PlusIcon } from "@/components/icons";
import styles from "./registration-card.module.css";

/**
 * A team ticket: the team's name, then its members in order. The leader is
 * the person filling in the form, so they are the first place and are not
 * typed again; each other member gives a name and an email, and their pass
 * goes to that email. Between the ticket's smallest and largest team, the
 * leader counted.
 *
 *   Your team                         3 people · 2 to 4
 *   [ Team name                   ]
 *   1  Ananya (you)
 *   2  [ Name       ] [ Email      ]  ×
 *   3  [ Name       ] [ Email      ]  ×
 *   + Add a member
 */
export function TeamFields({
	min,
	max,
	leader,
	value,
	onChange,
	problems,
}: {
	min: number;
	max: number;
	/** The leader's name as typed in the form, or null before it is. */
	leader: string | null;
	value: TeamDraft;
	onChange: (next: TeamDraft) => void;
	problems: Map<TeamProblemKey, string>;
}) {
	const id = useId();
	const size = value.members.length + 1;
	const sizeText = min === max ? `teams of ${max}` : `${min} to ${max} people`;

	const setMember = (i: number, next: Partial<TeamDraft["members"][number]>) =>
		onChange({
			...value,
			members: value.members.map((m, j) => (j === i ? { ...m, ...next } : m)),
		});

	const problem = (key: TeamProblemKey) => {
		const text = problems.get(key);
		return text ? (
			<p className={styles.teamError} id={`${id}${key}`}>
				{text}
			</p>
		) : null;
	};
	const describe = (key: TeamProblemKey) =>
		problems.has(key) ? `${id}${key}` : undefined;

	return (
		<fieldset className={styles.team} data-team-fields>
			<legend className={styles.teamLegend}>
				<span className={styles.teamTitle}>Your team</span>
				<span className={styles.teamSize}>
					{size} {size === 1 ? "person" : "people"} · {sizeText}
				</span>
			</legend>

			<div className={styles.teamField} data-team="team-name">
				<label className={styles.teamLabel} htmlFor={`${id}name`}>
					Team name
				</label>
				<input
					id={`${id}name`}
					className={styles.teamInput}
					value={value.name}
					maxLength={TEAM_NAME_MAX}
					autoComplete="off"
					onChange={(event) => onChange({ ...value, name: event.target.value })}
					aria-invalid={problems.has("team-name") ? true : undefined}
					aria-describedby={describe("team-name")}
				/>
				{problem("team-name")}
			</div>

			<ol className={styles.roster}>
				<li className={styles.rosterRow}>
					<span className={styles.rosterNumber} aria-hidden="true">
						1
					</span>
					<span className={styles.rosterLeader}>
						{leader ? (
							<>
								<span className={styles.rosterName}>{leader}</span> (you,
								leader)
							</>
						) : (
							"You, the leader"
						)}
					</span>
				</li>
				{value.members.map((member, i) => {
					const n = i + 2;
					const nameKey = `member-${i}-name` as const;
					const emailKey = `member-${i}-email` as const;
					return (
						// Rows are only ever added at the end and removed by place;
						// the position is the member.
						// biome-ignore lint/suspicious/noArrayIndexKey: see above
						<li key={i} className={styles.rosterRow}>
							<span className={styles.rosterNumber} aria-hidden="true">
								{n}
							</span>
							<div className={styles.rosterFields}>
								<div className={styles.teamField} data-team={nameKey}>
									<label
										className={styles.teamLabel}
										htmlFor={`${id}${nameKey}`}
									>
										Member {n} name
									</label>
									<input
										id={`${id}${nameKey}`}
										className={styles.teamInput}
										value={member.name}
										maxLength={120}
										autoComplete="off"
										onChange={(event) =>
											setMember(i, { name: event.target.value })
										}
										aria-invalid={problems.has(nameKey) ? true : undefined}
										aria-describedby={describe(nameKey)}
									/>
									{problem(nameKey)}
								</div>
								<div className={styles.teamField} data-team={emailKey}>
									<label
										className={styles.teamLabel}
										htmlFor={`${id}${emailKey}`}
									>
										Member {n} email
									</label>
									<input
										id={`${id}${emailKey}`}
										className={styles.teamInput}
										type="email"
										inputMode="email"
										value={member.email}
										maxLength={254}
										autoComplete="off"
										autoCapitalize="none"
										spellCheck={false}
										onChange={(event) =>
											setMember(i, { email: event.target.value })
										}
										aria-invalid={problems.has(emailKey) ? true : undefined}
										aria-describedby={describe(emailKey)}
									/>
									{problem(emailKey)}
								</div>
							</div>
							{size > min ? (
								<button
									type="button"
									className={styles.rosterRemove}
									onClick={() =>
										onChange({
											...value,
											members: value.members.filter((_, j) => j !== i),
										})
									}
								>
									<CloseIcon />
									<span className={styles.srOnly}>Remove member {n}</span>
								</button>
							) : null}
						</li>
					);
				})}
			</ol>

			<div className={styles.teamFoot}>
				{size < max ? (
					<button
						type="button"
						className={styles.addMember}
						onClick={() =>
							onChange({
								...value,
								members: [...value.members, { name: "", email: "" }],
							})
						}
					>
						<PlusIcon />
						Add a member
					</button>
				) : null}
				<p className={styles.teamHint}>
					Each member gets their own pass at their email.
				</p>
			</div>
		</fieldset>
	);
}
