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
import { ErrorIcon } from "@/components/error-icon";
import { localToday } from "@/lib/days";
import { type AcceptState, acceptTransfer } from "./accept-actions";
import styles from "./transfer.module.css";

/**
 * The event's questions, as on its registration form: the name filled in
 * with what the sender typed, the email shown but fixed (the ticket goes
 * where it was sent). Accepted, the page goes to the new ticket.
 */
export function AcceptForm({
	token,
	eventId,
	form,
	ticketId,
	name,
	email,
}: {
	token: string;
	/** For a file question: the event its files upload to. */
	eventId: string;
	form: FormField[];
	ticketId: string;
	name: string;
	email: string;
}) {
	const router = useRouter();
	const nameField = form.find((f) => f.core === "name");
	const emailField = form.find((f) => f.core === "email");
	const [answers, setAnswers] = useState<Record<string, Answer>>(() => ({
		...(nameField ? { [nameField.id]: name } : {}),
		...(emailField ? { [emailField.id]: email } : {}),
	}));
	const [other, setOther] = useState<Record<string, string>>({});
	const [tried, setTried] = useState(false);
	const [state, setState] = useState<AcceptState>({});
	const [pending, start] = useTransition();
	const errorRef = useRef<HTMLParagraphElement>(null);

	const shown = useMemo(
		() => visibleFields(form, answers, ticketId),
		[form, answers, ticketId],
	);
	const problemsNow = useMemo(
		() => answersProblems(form, answers, ticketId, localToday(), other),
		[form, answers, ticketId, other],
	);
	// The server's word wins over the page's, for the answer it was about.
	const problems = useMemo(() => {
		const out = new Map<string, string>();
		if (tried) for (const [id, text] of problemsNow) out.set(id, text);
		for (const [id, text] of Object.entries(state.problems ?? {}))
			out.set(id, text);
		return out;
	}, [tried, problemsNow, state.problems]);

	useEffect(() => {
		if (state.error) errorRef.current?.focus();
	}, [state]);

	function submit() {
		setTried(true);
		const first = [...problemsNow.keys()][0];
		if (first) {
			document
				.querySelector<HTMLElement>(
					`[data-field="${first}"] input, [data-field="${first}"] select, [data-field="${first}"] textarea`,
				)
				?.focus();
			return;
		}
		start(async () => {
			const result = await acceptTransfer(token, { answers, other });
			setState(result);
			if (result.ticketHref) router.push(result.ticketHref);
			else if (!result.error) router.refresh();
		});
	}

	const asked = form.filter((f) => f.id !== emailField?.id && shown.has(f.id));

	return (
		<form
			className={styles.form}
			noValidate
			onSubmit={(event) => {
				event.preventDefault();
				submit();
			}}
		>
			<dl className={styles.fixed}>
				<dt>Your pass goes to</dt>
				<dd>{email}</dd>
			</dl>
			<div className={styles.fields}>
				{asked.map((f) => (
					<div key={f.id} data-field={f.id}>
						<PreviewField
							field={f}
							answer={answers[f.id] ?? null}
							otherText={other[f.id] ?? ""}
							problem={problems.get(f.id) ?? null}
							uploadEvent={eventId}
							onAnswer={(value) =>
								setAnswers((current) => ({ ...current, [f.id]: value }))
							}
							onOther={(text) =>
								setOther((current) => ({ ...current, [f.id]: text }))
							}
						/>
					</div>
				))}
			</div>
			<p className={styles.hint}>
				Any payment between you and the sender is your own arrangement: the
				organizer and MakeMyEvent aren’t part of it.
			</p>
			{state.error ? (
				<p className={styles.error} role="alert" ref={errorRef} tabIndex={-1}>
					<ErrorIcon />
					{state.error}
				</p>
			) : null}
			<button
				type="submit"
				className={styles.submit}
				disabled={pending || Boolean(state.ticketHref)}
				aria-busy={pending}
			>
				{pending || state.ticketHref ? "Accepting…" : "Accept ticket"}
			</button>
		</form>
	);
}
