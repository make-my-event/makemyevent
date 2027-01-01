"use client";

import { useActionState, useId } from "react";
import styles from "@/app/dashboard/payouts/payouts.module.css";
import { ErrorIcon } from "@/components/error-icon";
import admin from "../withdrawals/admin.module.css";
import type { MailAdminResult } from "./actions";

type Act = (
	previous: MailAdminResult,
	form: FormData,
) => Promise<MailAdminResult>;

function Outcome({ result }: { result: MailAdminResult }) {
	if (!result) return null;
	return result.ok ? (
		<p className={styles.saved} role="status">
			{result.message}
		</p>
	) : (
		<p className={styles.formError} role="alert">
			<ErrorIcon />
			{result.message}
		</p>
	);
}

/**
 * Verify an organization by its handle: the weekly limit (500, as Luma's
 * verified calendars) and a note on why, both kept in the audit log.
 * Also changes a verified one's limit or note.
 */
export function VerifyForm({
	action,
	handle = "",
	limit = 500,
	note = "",
	submit = "Verify",
}: {
	action: Act;
	handle?: string;
	limit?: number;
	note?: string;
	submit?: string;
}) {
	const id = useId();
	const [result, formAction, pending] = useActionState(action, null);
	return (
		<form
			data-confirm-access
			action={formAction}
			className={admin.decide}
			noValidate
		>
			<div className={admin.inline}>
				<div className={styles.field}>
					<label className={styles.label} htmlFor={`${id}handle`}>
						Handle
					</label>
					<input
						id={`${id}handle`}
						name="handle"
						className={styles.input}
						defaultValue={handle}
						readOnly={handle !== ""}
						required
						autoComplete="off"
						spellCheck={false}
						placeholder="iedc-cet"
					/>
				</div>
				<div className={styles.field}>
					<label className={styles.label} htmlFor={`${id}limit`}>
						Invite emails a week
					</label>
					<input
						id={`${id}limit`}
						name="limit"
						className={styles.input}
						defaultValue={String(limit)}
						inputMode="numeric"
						required
						autoComplete="off"
					/>
				</div>
				<div className={styles.field}>
					<label className={styles.label} htmlFor={`${id}note`}>
						Note <span className={styles.help}>(optional)</span>
					</label>
					<input
						id={`${id}note`}
						name="note"
						className={styles.input}
						defaultValue={note}
						maxLength={200}
						autoComplete="off"
						placeholder="Asked by email, college fest"
					/>
				</div>
				<button type="submit" className={styles.primary} disabled={pending}>
					{pending ? "Saving…" : submit}
				</button>
			</div>
			<Outcome result={result} />
		</form>
	);
}

/** Takes a verification back, to 15 a week. */
export function UnverifyForm({ action, name }: { action: Act; name: string }) {
	const [result, formAction, pending] = useActionState(action, null);
	return (
		<form data-confirm-access action={formAction}>
			<button
				type="submit"
				className={admin.textButton}
				disabled={pending}
				aria-label={`Remove verification for ${name}`}
			>
				{pending ? "Removing…" : "Remove"}
			</button>
			<Outcome result={result} />
		</form>
	);
}

/** Resumes a paused sender's invite emails. */
export function ResumeForm({ action, name }: { action: Act; name: string }) {
	const [result, formAction, pending] = useActionState(action, null);
	return (
		<form data-confirm-access action={formAction}>
			<button
				type="submit"
				className={styles.secondary}
				disabled={pending}
				aria-label={`Resume invite emails for ${name}`}
			>
				{pending ? "Resuming…" : "Resume"}
			</button>
			<Outcome result={result} />
		</form>
	);
}
