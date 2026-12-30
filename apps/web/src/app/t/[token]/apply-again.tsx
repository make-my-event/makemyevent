"use client";

import {
	type Answer,
	answersProblems,
	type FormField,
	visibleFields,
} from "@makemyevent/core";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { PreviewField } from "@/app/dashboard/[event]/form-builder/form-preview";
import { localToday } from "@/lib/days";
import { rememberFiles } from "@/app/dashboard/[event]/form-builder/file-question";
import { applyAgain } from "./apply-again-actions";
import styles from "./ticket.module.css";

/**
 * "Change your answers and apply again", for a rejected application the
 * host let be sent again: the event's form, filled with what they sent,
 * checked here as the server will check it. The email they applied with
 * can't change. Sent, the page reloads as an application waiting again.
 */
export function ApplyAgain({
	token,
	eventId,
	files,
	fields,
	ticketId,
	email,
	initial,
}: {
	token: string;
	/** For a file question: the event its files upload to. */
	eventId: string;
	/** The files they sent before, so their answers show the names. */
	files: readonly { id: string; name: string; bytes: number }[];
	fields: FormField[];
	ticketId: string;
	email: string;
	initial: { answers: Record<string, Answer>; other: Record<string, string> };
}) {
	rememberFiles(files);
	const router = useRouter();
	const [open, setOpen] = useState(false);
	const [answers, setAnswers] = useState(initial.answers);
	const [other, setOther] = useState(initial.other);
	const [tried, setTried] = useState(false);
	const [serverProblems, setServerProblems] = useState<Record<string, string>>(
		{},
	);
	const [error, setError] = useState<string | null>(null);
	const [pending, start] = useTransition();
	const formRef = useRef<HTMLFormElement>(null);
	const opener = useRef<HTMLButtonElement>(null);

	const shown = useMemo(
		() => visibleFields(fields, answers, ticketId),
		[fields, answers, ticketId],
	);
	const problems = useMemo(() => {
		const found = answersProblems(
			fields,
			answers,
			ticketId,
			localToday(),
			other,
		);
		for (const [id, text] of Object.entries(serverProblems))
			if (!found.has(id)) found.set(id, text);
		return found;
	}, [fields, answers, other, ticketId, serverProblems]);

	useEffect(() => {
		if (open)
			formRef.current
				?.querySelector<HTMLElement>("input, textarea, select, button")
				?.focus();
	}, [open]);

	function focusProblem(id: string) {
		formRef.current
			?.querySelector<HTMLElement>(
				`[data-field="${id}"] input, [data-field="${id}"] textarea, [data-field="${id}"] select, [data-field="${id}"] button`,
			)
			?.focus();
	}

	function send(event: React.FormEvent) {
		event.preventDefault();
		setTried(true);
		setError(null);
		const first = [...problems.keys()].find((id) => shown.has(id));
		if (first) {
			focusProblem(first);
			return;
		}
		start(async () => {
			const result = await applyAgain(token, { answers, other });
			if (!result.ok) {
				setServerProblems(result.problems ?? {});
				setError(result.message);
				const id = Object.keys(result.problems ?? {})[0];
				if (id) window.requestAnimationFrame(() => focusProblem(id));
				return;
			}
			router.refresh();
		});
	}

	if (!open)
		return (
			<div className={styles.block}>
				<button
					type="button"
					ref={opener}
					className={styles.show}
					onClick={() => setOpen(true)}
				>
					Change your answers and apply again
				</button>
			</div>
		);

	return (
		<form
			ref={formRef}
			className={styles.againForm}
			onSubmit={send}
			noValidate
			aria-label="Your application"
		>
			{fields
				.filter((f) => shown.has(f.id) && f.core !== "email")
				.map((f) => (
					<div key={f.id} data-field={f.id}>
						<PreviewField
							field={f}
							answer={answers[f.id] ?? null}
							otherText={other[f.id] ?? ""}
							problem={tried ? (problems.get(f.id) ?? null) : null}
							uploadEvent={eventId}
							onAnswer={(value) => {
								setAnswers((current) => ({ ...current, [f.id]: value }));
								setServerProblems(({ [f.id]: _, ...rest }) => rest);
							}}
							onOther={(text) =>
								setOther((current) => ({ ...current, [f.id]: text }))
							}
						/>
					</div>
				))}
			<p className={styles.hint}>
				Applying as <strong>{email}</strong>. The email can&rsquo;t be changed.
			</p>
			{error ? (
				<p className={styles.offerError} role="alert">
					{error}
				</p>
			) : null}
			<div className={styles.cancelButtons}>
				<button
					type="submit"
					className={styles.transferSend}
					disabled={pending}
					aria-busy={pending || undefined}
				>
					{pending ? "Sending…" : "Send application"}
				</button>
				<button
					type="button"
					className={styles.cancelKeep}
					disabled={pending}
					onClick={() => {
						setOpen(false);
						setTried(false);
						setError(null);
						setAnswers(initial.answers);
						setOther(initial.other);
						window.requestAnimationFrame(() => opener.current?.focus());
					}}
				>
					Not now
				</button>
			</div>
		</form>
	);
}
