"use client";

import {
	GROUP_NAME_MAX,
	GROUPS_MAX,
	GROUPS_MIN,
	type GroupMode,
	defaultGroupName,
	groupName,
	groupNameProblems,
	resizeGroupNames,
} from "@makemyevent/core";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, useTransition } from "react";
import { RightIcon } from "@/components/icons";
import { HoldButton } from "@/components/ui/hold-button";
import { SaveBar, type SaveMessage } from "@/components/ui/save-bar";
import { evenOutGroups, saveGroups, startGroupsOver } from "./actions";
import styles from "./groups.module.css";

export type GroupMember = {
	id: string;
	name: string;
	team: string | null;
	/** Moved by hand: placing and evening out leave them be. */
	pinned: boolean;
};

export type GroupBoard = {
	enabled: boolean;
	mode: GroupMode;
	groups: {
		id: string;
		position: number;
		name: string | null;
		size: number;
		/** The first names, alphabetically; size counts them all. */
		members: GroupMember[];
	}[];
	/** Confirmed, in no group, not checked in yet (and not taken out). */
	notCheckedIn: number;
	/** Taken out of every group by hand. */
	keptOut: number;
	/** Confirmed, in no group, not taken out. */
	waiting: number;
};

const count = new Intl.NumberFormat("en-US");

const MODES: { value: GroupMode; label: string; hint: string }[] = [
	{
		value: "check_in",
		label: "As they check in",
		hint: "Only people who come are grouped, so no-shows don't leave a group short.",
	},
	{
		value: "register",
		label: "As they register",
		hint: "Guests see their group on their ticket before the day. Good for tables planned ahead.",
	},
];

type Draft = { enabled: boolean; mode: GroupMode; names: string[] };

function draftOf(board: GroupBoard): Draft {
	return {
		enabled: board.enabled,
		mode: board.mode,
		names:
			board.groups.length > 0
				? board.groups.map((g) => g.name ?? "")
				: resizeGroupNames([], 4),
	};
}

function same(a: Draft, b: Draft) {
	return (
		a.enabled === b.enabled &&
		a.mode === b.mode &&
		a.names.length === b.names.length &&
		a.names.every((name, i) => name.trim() === (b.names[i] ?? "").trim())
	);
}

/**
 * Groups: the setup, saved as a whole, and who is in which group. Guests
 * are placed for the team, each in the group with the fewest people.
 */
export function Groups({
	eventId,
	board,
	guestsHref,
}: {
	eventId: string;
	board: GroupBoard;
	guestsHref: string;
}) {
	return (
		<div className={styles.page}>
			<header className={styles.head}>
				<Link className={styles.back} href={guestsHref}>
					<RightIcon className={styles.flip} />
					Guests
				</Link>
				<h3 className={styles.title}>Groups</h3>
				<p className={styles.lead}>
					Split guests into groups, such as tables or teams. Each guest goes
					into the group with the fewest people.
				</p>
			</header>
			<Setup eventId={eventId} board={board} />
			{board.groups.length > 0 ? (
				<Board eventId={eventId} board={board} />
			) : null}
		</div>
	);
}

function Setup({ eventId, board }: { eventId: string; board: GroupBoard }) {
	const id = useId();
	const router = useRouter();
	const saved = draftOf(board);
	const [draft, setDraft] = useState<Draft>(saved);
	const [message, setMessage] = useState<SaveMessage>({
		tone: "plain",
		text: "",
	});
	const [pending, startTransition] = useTransition();
	// A fresh board after saving (or elsewhere) is the new starting point.
	const savedKey = JSON.stringify(saved);
	const lastKey = useRef(savedKey);
	useEffect(() => {
		if (lastKey.current === savedKey) return;
		lastKey.current = savedKey;
		setDraft(JSON.parse(savedKey) as Draft);
	}, [savedKey]);

	const dirty = !same(draft, saved);
	const problems = groupNameProblems(draft.names);
	const hasProblem = problems.some(Boolean);
	const mode = MODES.find((m) => m.value === draft.mode) ?? MODES[0];

	function change(next: Partial<Draft>) {
		setDraft((d) => ({ ...d, ...next }));
		setMessage({ tone: "plain", text: "" });
	}

	function save() {
		if (hasProblem) {
			setMessage({ tone: "error", text: "Fix the group names first." });
			return;
		}
		startTransition(async () => {
			const result = await saveGroups(eventId, draft);
			if (!result.ok) {
				setMessage({ tone: "error", text: result.message });
				return;
			}
			// After an await: a transition again, so "Saved" and the
			// refreshed board arrive together.
			startTransition(() => {
				setMessage({ tone: "saved" });
				router.refresh();
			});
		});
	}

	return (
		<section className={styles.card} aria-labelledby={`${id}title`}>
			<header className={styles.cardHead}>
				<h4 className={styles.cardTitle} id={`${id}title`}>
					Set up
				</h4>
			</header>

			<div className={styles.row}>
				<div className={styles.rowText}>
					<p className={styles.rowLabel} id={`${id}on`}>
						Group guests
					</p>
					<p className={styles.rowHint} id={`${id}onHint`}>
						{draft.enabled
							? "On: guests are placed for you, and see their group on their ticket."
							: "Off: no one is placed. Groups you made stay as they are."}
					</p>
				</div>
				<button
					type="button"
					role="switch"
					aria-checked={draft.enabled}
					aria-labelledby={`${id}on`}
					aria-describedby={`${id}onHint`}
					className={styles.switch}
					onClick={() => change({ enabled: !draft.enabled })}
				>
					<span className={styles.switchThumb} />
				</button>
			</div>

			<div className={styles.row}>
				<div className={styles.rowText}>
					<label className={styles.rowLabel} htmlFor={`${id}count`}>
						Number of groups
					</label>
					<p className={styles.rowHint}>
						{GROUPS_MIN} to {GROUPS_MAX}. Fewer groups: guests of the removed
						ones are placed again.
					</p>
				</div>
				<div className={styles.stepper}>
					<button
						type="button"
						className={styles.step}
						disabled={draft.names.length <= GROUPS_MIN}
						onClick={() =>
							change({
								names: resizeGroupNames(draft.names, draft.names.length - 1),
							})
						}
					>
						<span aria-hidden="true">−</span>
						<span className={styles.srOnly}>One group fewer</span>
					</button>
					<input
						id={`${id}count`}
						className={styles.countInput}
						type="number"
						inputMode="numeric"
						min={GROUPS_MIN}
						max={GROUPS_MAX}
						value={draft.names.length}
						onChange={(event) => {
							const value = Number(event.target.value);
							if (Number.isFinite(value) && value > 0)
								change({ names: resizeGroupNames(draft.names, value) });
						}}
					/>
					<button
						type="button"
						className={styles.step}
						disabled={draft.names.length >= GROUPS_MAX}
						onClick={() =>
							change({
								names: resizeGroupNames(draft.names, draft.names.length + 1),
							})
						}
					>
						<span aria-hidden="true">+</span>
						<span className={styles.srOnly}>One group more</span>
					</button>
				</div>
			</div>

			<fieldset className={styles.row}>
				<div className={styles.rowText}>
					<legend className={styles.rowLabel}>Place guests</legend>
					<p className={styles.rowHint}>{mode?.hint}</p>
				</div>
				<div className={styles.choices}>
					{MODES.map((choice) => (
						<label key={choice.value} className={styles.choice}>
							<input
								type="radio"
								className={styles.srOnly}
								name={`${id}mode`}
								value={choice.value}
								checked={draft.mode === choice.value}
								onChange={() => change({ mode: choice.value })}
							/>
							{choice.label}
						</label>
					))}
				</div>
			</fieldset>

			<fieldset className={styles.names}>
				<legend className={styles.rowLabel}>
					Names <span className={styles.optional}>(optional)</span>
				</legend>
				<ol className={styles.nameList}>
					{draft.names.map((name, index) => {
						const problem = problems[index];
						return (
							// Position is the group's identity here: names can be empty.
							// biome-ignore lint/suspicious/noArrayIndexKey: groups are by position
							<li key={index} className={styles.nameItem}>
								<label className={styles.nameNumber} htmlFor={`${id}n${index}`}>
									<span className={styles.srOnly}>Name of group </span>
									{index + 1}
								</label>
								<input
									id={`${id}n${index}`}
									className={styles.input}
									type="text"
									autoComplete="off"
									maxLength={GROUP_NAME_MAX + 20}
									placeholder={defaultGroupName(index)}
									value={name}
									aria-invalid={problem ? true : undefined}
									aria-describedby={problem ? `${id}e${index}` : undefined}
									onChange={(event) => {
										const names = [...draft.names];
										names[index] = event.target.value;
										change({ names });
									}}
								/>
								{problem ? (
									<p className={styles.fieldError} id={`${id}e${index}`}>
										{problem}
									</p>
								) : null}
							</li>
						);
					})}
				</ol>
			</fieldset>

			{dirty || message.tone !== "plain" || message.text ? (
				<SaveBar
					className={styles.saveBar}
					message={message}
					dirty={dirty}
					pending={pending}
					onDiscard={() => {
						setDraft(saved);
						setMessage({ tone: "plain", text: "" });
					}}
					onSave={save}
				/>
			) : null}
		</section>
	);
}

function Board({ eventId, board }: { eventId: string; board: GroupBoard }) {
	const id = useId();
	const router = useRouter();
	const [pending, startTransition] = useTransition();
	const [note, setNote] = useState<{ tone: "ok" | "error"; text: string }>({
		tone: "ok",
		text: "",
	});
	const [asking, setAsking] = useState(false);
	const question = useRef<HTMLParagraphElement>(null);
	const opener = useRef<HTMLButtonElement>(null);
	useEffect(() => {
		if (asking) question.current?.focus();
	}, [asking]);

	const placed = board.groups.reduce((sum, g) => sum + g.size, 0);
	const sizes = board.groups.map((g) => g.size);
	const even = Math.max(...sizes) - Math.min(...sizes) <= 1;

	function evenOut() {
		startTransition(async () => {
			const result = await evenOutGroups(eventId);
			if (!result.ok) {
				setNote({ tone: "error", text: result.message });
				return;
			}
			// The note and the refreshed cards arrive together.
			startTransition(() => {
				setNote({
					tone: "ok",
					text:
						result.count === 0
							? "Nothing to move: the groups are as even as they can be."
							: `Moved ${count.format(result.count ?? 0)} ${result.count === 1 ? "guest" : "guests"}.`,
				});
				router.refresh();
			});
		});
	}

	function startOver() {
		startTransition(async () => {
			const result = await startGroupsOver(eventId);
			setAsking(false);
			if (!result.ok) {
				setNote({ tone: "error", text: result.message });
				return;
			}
			opener.current?.focus();
			startTransition(() => {
				setNote({
					tone: "ok",
					text: `Started over: ${count.format(result.count ?? 0)} ${result.count === 1 ? "guest" : "guests"} placed again.`,
				});
				router.refresh();
			});
		});
	}

	const lines: string[] = [];
	if (board.enabled && board.mode === "check_in" && board.notCheckedIn > 0)
		lines.push(
			`${count.format(board.notCheckedIn)} more ${board.notCheckedIn === 1 ? "guest is" : "guests are"} placed when they check in.`,
		);
	if (!board.enabled && board.waiting > 0)
		lines.push(
			`${count.format(board.waiting)} ${board.waiting === 1 ? "guest isn't" : "guests aren't"} in a group yet.`,
		);
	if (board.keptOut > 0)
		lines.push(`${count.format(board.keptOut)} taken out of groups by hand.`);

	return (
		<section className={styles.board} aria-labelledby={`${id}title`}>
			<header className={styles.boardHead}>
				<div className={styles.boardText}>
					<h4 className={styles.boardTitle} id={`${id}title`}>
						Who's where
					</h4>
					<p className={styles.rowHint}>
						{count.format(placed)} {placed === 1 ? "guest" : "guests"} in{" "}
						{board.groups.length} groups. {lines.join(" ")}
					</p>
				</div>
				{board.enabled ? (
					<div className={styles.boardActions}>
						<button
							type="button"
							className={styles.secondary}
							disabled={pending || even}
							aria-busy={pending || undefined}
							onClick={evenOut}
						>
							Even out
						</button>
						<button
							type="button"
							ref={opener}
							className={styles.secondary}
							disabled={pending}
							aria-expanded={asking}
							onClick={() => setAsking((a) => !a)}
						>
							Start over
						</button>
					</div>
				) : null}
			</header>

			{!board.enabled ? (
				<p className={styles.offNote}>
					Groups are off: no one new is placed, and guests don't see their
					group. Turn them on above to carry on.
				</p>
			) : null}

			{asking ? (
				<div className={styles.expand}>
					<div className={`${styles.expandInner} ${styles.ask}`}>
						<p className={styles.askText} ref={question} tabIndex={-1}>
							Start over? Every group is emptied, hand moves are forgotten, and
							everyone is split again at random.
						</p>
						<div className={styles.askButtons}>
							<HoldButton
								className={styles.askConfirm}
								onConfirm={startOver}
								disabled={pending}
								busy={pending}
							>
								{pending ? "Starting over…" : "Hold to start over"}
							</HoldButton>
							<button
								type="button"
								className={styles.secondary}
								onClick={() => {
									setAsking(false);
									opener.current?.focus();
								}}
							>
								Keep them
							</button>
						</div>
					</div>
				</div>
			) : null}

			<p
				className={styles.note}
				data-tone={note.tone}
				role="status"
				aria-live="polite"
			>
				{note.text}
			</p>

			<ul className={styles.groups}>
				{board.groups.map((group) => {
					const name = groupName(group);
					const more = group.size - group.members.length;
					return (
						<li key={group.id} className={styles.group}>
							<header className={styles.groupHead}>
								<h5 className={styles.groupName}>{name}</h5>
								<span className={styles.groupCount}>
									{count.format(group.size)}
									<span className={styles.srOnly}>
										{group.size === 1 ? " guest" : " guests"}
									</span>
								</span>
							</header>
							{group.size === 0 ? (
								<p className={styles.groupEmpty}>No one yet</p>
							) : (
								<ul className={styles.members}>
									{group.members.map((member) => (
										<li key={member.id} className={styles.member}>
											<span className={styles.memberName}>{member.name}</span>
											{member.team ? (
												<span className={styles.memberTeam}>{member.team}</span>
											) : null}
											{member.pinned ? (
												<span className={styles.pinned}>Moved</span>
											) : null}
										</li>
									))}
									{more > 0 ? (
										<li className={styles.more}>
											and {count.format(more)} more
										</li>
									) : null}
								</ul>
							)}
						</li>
					);
				})}
			</ul>
		</section>
	);
}
