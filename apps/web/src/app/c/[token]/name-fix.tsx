"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { askCertificateName } from "./actions";
import styles from "./certificate.module.css";

/** What the page knows of the person looking and their latest request. */
export type NameFixState =
	| { kind: "signed_out"; signInHref: string }
	| { kind: "someone_else" }
	| {
			kind: "owner";
			latest: {
				state: "pending" | "auto" | "approved" | "declined" | "changed";
				newName: string;
				note: string | null;
			} | null;
	  };

/**
 * "Name wrong? Ask for a fix": the guest, signed in with the email the
 * certificate went to, writes the name as it should be printed. A small
 * typo is fixed at once; anything else waits for the organizer, who
 * answers by email. The page is shareable, so it says nothing of the
 * request to anyone else.
 */
export function NameFix({
	token,
	name,
	state,
}: {
	token: string;
	name: string;
	state: NameFixState;
}) {
	const router = useRouter();
	const [open, setOpen] = useState(false);
	const [result, setResult] = useState<{ ok: boolean; message: string } | null>(
		null,
	);
	const [pending, start] = useTransition();
	const panel = useId();
	const nameField = useId();
	const reasonField = useId();
	const latest = state.kind === "owner" ? state.latest : null;

	if (latest?.state === "pending")
		return (
			<p className={styles.nameStatus} role="status">
				You asked for the name to read <strong>{latest.newName}</strong>. The
				organizer will answer by email.
			</p>
		);

	function submit(form: FormData) {
		setResult(null);
		const reason = String(form.get("reason") ?? "").trim();
		start(async () => {
			const got = await askCertificateName(
				token,
				String(form.get("name") ?? ""),
				reason === "" ? null : reason,
			);
			setResult(got);
			if (got.ok) {
				setOpen(false);
				router.refresh();
			}
		});
	}

	return (
		<div className={styles.nameFix}>
			{latest?.state === "declined" ? (
				<p className={styles.nameStatus}>
					The organizer kept the name as it is
					{latest.note ? (
						<>
							, with this note: <q>{latest.note}</q>
						</>
					) : (
						"."
					)}
				</p>
			) : null}
			{result?.ok ? (
				<p className={styles.nameDone} role="status">
					{result.message}
				</p>
			) : null}
			<button
				type="button"
				className={styles.textButton}
				aria-expanded={open}
				aria-controls={panel}
				onClick={() => setOpen((was) => !was)}
			>
				Name wrong? Ask for a fix
			</button>
			<div id={panel} hidden={!open} className={styles.namePanel}>
				{state.kind === "signed_out" ? (
					<p className={styles.nameHelp}>
						Only the person this certificate was sent to can ask.{" "}
						<Link href={state.signInHref}>Sign in</Link> with the email it went
						to, and you'll come back here.
					</p>
				) : state.kind === "someone_else" ? (
					<p className={styles.nameHelp}>
						You're signed in with a different email from the one this
						certificate went to. Sign in with that one to ask.
					</p>
				) : (
					<form key={name} action={submit} className={styles.nameForm}>
						<div className={styles.nameRow}>
							<label htmlFor={nameField}>
								Your name as it should be printed
							</label>
							<input
								id={nameField}
								name="name"
								className={styles.input}
								defaultValue={name}
								maxLength={80}
								required
								autoComplete="name"
								spellCheck={false}
							/>
						</div>
						<div className={styles.nameRow}>
							<label htmlFor={reasonField}>
								Anything the organizer should know{" "}
								<span className={styles.optional}>(optional)</span>
							</label>
							<input
								id={reasonField}
								name="reason"
								className={styles.input}
								maxLength={300}
								autoComplete="off"
							/>
						</div>
						<p className={styles.nameHelp}>
							A small typo is fixed straight away. Anything else goes to the
							organizer, who answers by email. Your ID and link stay the same.
						</p>
						<button
							type="submit"
							className={styles.secondary}
							disabled={pending}
							aria-busy={pending || undefined}
						>
							{pending ? "Sending…" : "Ask for this name"}
						</button>
					</form>
				)}
				{result && !result.ok ? (
					<p className={styles.error} role="alert">
						{result.message}
					</p>
				) : null}
			</div>
		</div>
	);
}
