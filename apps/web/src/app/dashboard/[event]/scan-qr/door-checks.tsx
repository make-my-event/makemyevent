"use client";

import { DOOR_CHECKS_MAX } from "@makemyevent/core";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState, useTransition } from "react";
import { CloseIcon } from "@/components/icons";
import { ownClose, useModalDialog } from "@/components/ui/use-modal-dialog";
import { saveDoorChecks } from "./door-checks-actions";
import styles from "./scanner.module.css";
import { Select } from "@/components/ui/select";

export type DoorChecks = {
	/** Questions that may show at the door, in form order. */
	questions: { id: string; label: string }[];
	/** Those picked, in the order staff see them. */
	picked: string[];
	/** "Ask before letting in". */
	confirm: boolean;
	/** The event's Form Builder, to add a question that can show. */
	formHref: string;
};

const PLACES = ["First answer", "Second answer", "Third answer"];

/**
 * Door checks, for those who manage the event: up to three answers staff
 * see when they scan a guest, and whether every scan waits for them to let
 * the guest in. Saved together.
 */
export function DoorChecksPanel({
	open,
	eventId,
	checks,
	onClose,
}: {
	open: boolean;
	eventId: string;
	checks: DoorChecks;
	onClose: () => void;
}) {
	const ref = useModalDialog(open);
	const id = useId();
	const router = useRouter();
	const [pending, startTransition] = useTransition();
	const [picked, setPicked] = useState(checks.picked);
	const [confirm, setConfirm] = useState(checks.confirm);
	const [message, setMessage] = useState<string | null>(null);

	useEffect(() => {
		if (!open) return;
		setPicked(checks.picked);
		setConfirm(checks.confirm);
		setMessage(null);
	}, [open, checks]);

	const changed =
		confirm !== checks.confirm ||
		picked.length !== checks.picked.length ||
		picked.some((p, i) => p !== checks.picked[i]);
	// One more place than picked, up to three: the next to fill.
	const places = Math.min(picked.length + 1, DOOR_CHECKS_MAX);
	const labelOf = (fieldId: string) =>
		checks.questions.find((q) => q.id === fieldId)?.label ?? "";

	function choose(place: number, fieldId: string) {
		const next = [...picked];
		if (fieldId) next[place] = fieldId;
		else next.splice(place, 1);
		setPicked(next.filter(Boolean));
	}

	return (
		<dialog
			ref={ref}
			className={`${styles.dialog} ${styles.doorsDialog}`}
			aria-labelledby={`${id}t`}
			aria-describedby={`${id}d`}
			onClose={ownClose(onClose)}
		>
			<form
				className={styles.dialogBody}
				onSubmit={(e) => {
					e.preventDefault();
					if (!changed || pending) return;
					setMessage(null);
					startTransition(async () => {
						const result = await saveDoorChecks(eventId, {
							fields: picked,
							confirm,
						});
						startTransition(() => {
							if (!result.ok) {
								setMessage(result.message);
								return;
							}
							ref.current?.close();
							router.refresh();
						});
					});
				}}
			>
				<div className={styles.doorsHead}>
					<h3 className={styles.dialogTitle} id={`${id}t`}>
						Door checks
					</h3>
					<button
						type="button"
						className={styles.bannerClose}
						onClick={() => ref.current?.close()}
						aria-label="Close"
					>
						<CloseIcon />
					</button>
				</div>
				<p className={styles.hint} id={`${id}d`}>
					Answers from the registration form that staff see when they scan a
					guest. Email and phone never show: the queue can see the screen.
				</p>

				{checks.questions.length === 0 ? (
					<p className={styles.hint}>
						The form has no questions that can show here. Add a text, choice,
						yes/no, number or date question in{" "}
						<Link href={checks.formHref} className={styles.textLink}>
							Form Builder
						</Link>
						.
					</p>
				) : (
					<div className={styles.checkPlaces}>
						{PLACES.slice(0, places).map((name, place) => {
							const current = picked[place] ?? "";
							const taken = new Set(picked.filter((_, i) => i !== place));
							return (
								<label key={name} className={styles.checkPlace}>
									<span className={styles.checkPlaceName}>{name}</span>
									<Select
										className={styles.checkSelect}
										value={current}
										disabled={pending}
										onChange={(e) => choose(place, e.target.value)}
									>
										<option value="">None</option>
										{checks.questions
											.filter((q) => !taken.has(q.id))
											.map((q) => (
												<option key={q.id} value={q.id}>
													{q.label}
												</option>
											))}
									</Select>
								</label>
							);
						})}
						{picked.length === DOOR_CHECKS_MAX ? (
							<p className={styles.hint}>
								Up to {DOOR_CHECKS_MAX}, so the result reads at a glance.
							</p>
						) : null}
					</div>
				)}

				<label className={styles.toggle}>
					<input
						type="checkbox"
						role="switch"
						aria-checked={confirm}
						aria-describedby={`${id}c`}
						className={styles.toggleInput}
						checked={confirm}
						disabled={pending}
						onChange={(e) => setConfirm(e.target.checked)}
					/>
					<span className={styles.toggleLabel}>Ask before letting in</span>
				</label>
				<p className={styles.hint} id={`${id}c`}>
					{confirm
						? `Every scan waits, showing ${
								picked.length
									? picked.map(labelOf).join(", ")
									: "the name and ticket"
							}, until staff tap Let in.`
						: "Valid passes go straight in."}
				</p>

				<p className={styles.message} role="status">
					{message}
				</p>

				<div className={styles.dialogActions}>
					<button
						type="button"
						className={styles.secondaryButton}
						onClick={() => ref.current?.close()}
					>
						Cancel
					</button>
					<button
						type="submit"
						className={styles.primaryButton}
						disabled={!changed || pending}
						aria-busy={pending}
					>
						{pending ? "Saving…" : "Save"}
					</button>
				</div>
			</form>
		</dialog>
	);
}
