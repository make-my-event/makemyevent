"use client";

import {
	type Answer,
	answersProblems,
	type FormField,
	visibleFields,
} from "@makemyevent/core";
import Link from "next/link";
import {
	useActionState,
	useEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { CheckedForm } from "@/components/checked-form";
import { ErrorIcon } from "@/components/error-icon";
import { TickIcon } from "@/components/icons";
import { PreviewField } from "@/app/dashboard/[event]/form-builder/form-preview";
import { type RegisterState, register } from "./actions";
import { openCheckout } from "./checkout";
import type { EventState, TicketState } from "./registration-state";
import styles from "./registration-card.module.css";

/**
 * Registration, on the event's page.
 *
 *   one ticket       the form straight away, then Register
 *   several tickets  the tickets to choose from, Next, then the form
 *
 * Each ticket says why it can't be chosen when it can't (sold out, closed,
 * by invitation, paid), and the card says why no one can register when no
 * one can (not open yet, closed, paused, over, cancelled). A team member
 * previewing a draft sees the form as guests will, with Register held back.
 *
 * Answers are checked here as they will be on the server (answersProblems),
 * so mistakes show beside their question before anything is sent; the
 * server checks them again, whatever the page did.
 */

export type CardTicket = {
	id: string;
	name: string;
	description: string;
	/** "Free", or "₹500", or "₹500 + ₹20 fee" when the guest pays the fee. */
	price: string;
	state: TicketState;
	/** A paid ticket: what the guest pays, shown above Pay. Null when free. */
	pay: { price: string; fee: string | null; total: string } | null;
};

const IDLE: RegisterState = { status: "idle" };

const WITHOUT_SCRIPT = "Registering needs JavaScript. Turn it on to register.";
const CHECK_FAILED =
	"We couldn't check that you're not a bot. A content blocker or your network may be stopping it. Try again.";

function localToday(): string {
	const now = new Date();
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function subscribeOnline(change: () => void) {
	window.addEventListener("online", change);
	window.addEventListener("offline", change);
	return () => {
		window.removeEventListener("online", change);
		window.removeEventListener("offline", change);
	};
}

/** Online until the browser says otherwise; the server render assumes so. */
function useOnline(): boolean {
	return useSyncExternalStore(
		subscribeOnline,
		() => navigator.onLine,
		() => true,
	);
}

/** The first input of a question, by its field id. */
function focusField(card: HTMLElement | null, fieldId: string) {
	const field = card?.querySelector(`[data-field="${CSS.escape(fieldId)}"]`);
	field?.querySelector<HTMLElement>("input, select, textarea")?.focus();
}

function choosable(state: TicketState): boolean {
	return (
		state.kind === "available" || (state.kind === "full" && state.waitlist)
	);
}

function ticketNote(state: TicketState): string | null {
	switch (state.kind) {
		case "available":
			return null;
		case "full":
			return state.waitlist ? "Sold out · waiting list open" : "Sold out";
		case "closed":
			return "Closed";
		case "invite_only":
			return "By invitation only";
		case "paid":
			return "Payments open soon";
	}
}

/** Why no one can register now, or null when they can. */
function closedText(
	state: EventState,
	opensText: string | null,
): string | null {
	switch (state.kind) {
		case "open":
		case "draft":
			return null;
		case "cancelled":
			return "This event was cancelled. Registration is closed.";
		case "ended":
			return "This event has ended.";
		case "not_open":
			return `Registration opens ${opensText ?? "soon"}.`;
		case "closed":
			return "Registration has closed.";
		case "paused":
			return "The host has paused registration for now. Check back soon.";
	}
}

export function RegistrationCard({
	eventId,
	eventTitle,
	eventState,
	opensText,
	tickets,
	form,
	siteKey,
	price,
}: {
	eventId: string;
	eventTitle: string;
	eventState: EventState;
	/** "Dec 2, 10:00 AM GMT+5:30", for "Registration opens …". */
	opensText: string | null;
	tickets: CardTicket[];
	form: FormField[];
	siteKey: string | null;
	/** Beside "Register": "Free", "₹500", or "From ₹200" across tickets. */
	price: string;
}) {
	const [state, send, sending] = useActionState(
		register.bind(null, eventId),
		IDLE,
	);
	const online = useOnline();
	const open = eventState.kind === "open" || eventState.kind === "draft";
	const preview = eventState.kind === "draft";
	const picks = tickets.filter((t) => choosable(t.state));
	// Several tickets to choose from: the questions first, then the tickets.
	// One: it is chosen already, and the form registers in one step.
	const choosing = picks.length > 1;

	const [step, setStep] = useState<"details" | "tickets">("details");
	const [ticketId, setTicketId] = useState<string | null>(
		choosing ? null : (picks[0]?.id ?? null),
	);
	const [answers, setAnswers] = useState<Record<string, Answer>>({});
	const [other, setOther] = useState<Record<string, string>>({});
	const [tried, setTried] = useState(false);
	const [waitlist, setWaitlist] = useState(false);

	const ticket = tickets.find((t) => t.id === ticketId) ?? null;
	const pay = ticket?.pay ?? null;
	const [leaving, setLeaving] = useState(false);
	const [payError, setPayError] = useState<string | null>(null);

	// A place held: off to Cashfree's page. Whatever happens there, the
	// webhook decides; the page it returns to only shows the outcome.
	useEffect(() => {
		if (state.status !== "paying" || !state.pay) return;
		setLeaving(true);
		setPayError(null);
		openCheckout(state.pay).catch(() => {
			setLeaving(false);
			setPayError(
				"The payment page couldn't open. Check your connection, or turn off a content blocker for this site, and try again.",
			);
		});
	}, [state]);
	const joining =
		waitlist || (ticket?.state.kind === "full" && ticket.state.waitlist);

	// Before a ticket is chosen, questions shown only for some tickets wait;
	// they appear under the tickets once one is picked.
	const general = useMemo(
		() => visibleFields(form, answers, choosing ? null : ticketId),
		[form, answers, choosing, ticketId],
	);
	const withTicket = useMemo(
		() => visibleFields(form, answers, ticketId),
		[form, answers, ticketId],
	);
	const later = useMemo(
		() =>
			choosing
				? form.filter((f) => withTicket.has(f.id) && !general.has(f.id))
				: [],
		[choosing, form, withTicket, general],
	);
	const problemsNow = useMemo(
		() =>
			answersProblems(
				form,
				answers,
				step === "details" && choosing ? null : ticketId,
				localToday(),
				other,
			),
		[form, answers, step, choosing, ticketId, other],
	);
	// The server's word wins over the page's, for the answer it was about.
	const shownProblems = useMemo(() => {
		const out = new Map<string, string>();
		if (tried) for (const [id, text] of problemsNow) out.set(id, text);
		for (const [id, text] of Object.entries(state.problems ?? {}))
			out.set(id, text);
		return out;
	}, [tried, problemsNow, state.problems]);

	const cardRef = useRef<HTMLElement>(null);
	const doneRef = useRef<HTMLHeadingElement>(null);
	const errorRef = useRef<HTMLParagraphElement>(null);
	const ticketsRef = useRef<HTMLLegendElement>(null);

	// After each answer: focus where the person should look next. A problem
	// with an answer takes them back to the questions.
	useEffect(() => {
		if (state.status === "paying") return;
		if (state.status !== "idle") {
			doneRef.current?.focus();
			return;
		}
		if (state.full?.waitlist) setWaitlist(true);
		const first = Object.keys(state.problems ?? {})[0];
		if (first) {
			if (!later.some((f) => f.id === first)) setStep("details");
			window.requestAnimationFrame(() => focusField(cardRef.current, first));
		} else if (state.error) errorRef.current?.focus();
	}, [state, later]);

	if (state.status !== "idle" && state.status !== "paying")
		return (
			<section
				className={styles.card}
				ref={cardRef}
				id="register"
				aria-labelledby="register-done"
			>
				<div className={styles.done}>
					<span className={styles.doneMark} aria-hidden="true">
						<TickIcon />
					</span>
					<h2
						className={styles.doneTitle}
						id="register-done"
						ref={doneRef}
						tabIndex={-1}
					>
						{state.status === "waitlisted"
							? "You're on the waiting list"
							: state.status === "exists"
								? "Already registered"
								: "Registration complete"}
					</h2>
					<p className={styles.doneText}>
						{state.status === "waitlisted" ? (
							<>
								We&rsquo;ve noted <strong>{state.email}</strong> for{" "}
								{eventTitle}. The host will email you if a place opens.
							</>
						) : state.status === "exists" ? (
							state.mailFailed ? (
								<>
									<strong>{state.email}</strong> is already registered for{" "}
									{eventTitle}. Its pass couldn&rsquo;t be emailed just now; try
									again in a minute.
								</>
							) : (
								<>
									<strong>{state.email}</strong> is already registered for{" "}
									{eventTitle}. We&rsquo;ve emailed the pass to it.
								</>
							)
						) : state.mailFailed ? (
							<>
								You&rsquo;re registered for {eventTitle}. Your pass
								couldn&rsquo;t be emailed to <strong>{state.email}</strong> just
								now, so keep it from here: open your ticket and save it.
							</>
						) : (
							<>
								You&rsquo;re registered for {eventTitle}. Your pass is also on
								its way to <strong>{state.email}</strong>.
							</>
						)}
					</p>
					{state.ticketHref ? (
						<Link className={styles.viewTicket} href={state.ticketHref}>
							View ticket
						</Link>
					) : null}
				</div>
			</section>
		);

	const closed = closedText(eventState, opensText);
	const blockedEverywhere = open && picks.length === 0;
	const nameField = form.find((f) => f.core === "name");
	const nameAnswer = nameField ? answers[nameField.id] : null;
	const nameGiven =
		typeof nameAnswer === "string" && nameAnswer.trim()
			? nameAnswer.trim()
			: "you";

	/** The questions that are showing, checked; their first problem focused. */
	function questionsPass(): boolean {
		if (problemsNow.size === 0) return true;
		setTried(true);
		const first = form.find((f) => problemsNow.has(f.id));
		if (first)
			window.requestAnimationFrame(() => focusField(cardRef.current, first.id));
		return false;
	}

	function submit(data: FormData) {
		if (preview || !ticketId) return;
		if (!questionsPass()) return;
		send(data);
	}

	const field = (f: FormField) => (
		<div key={f.id} data-field={f.id}>
			<PreviewField
				field={f}
				answer={answers[f.id] ?? null}
				otherText={other[f.id] ?? ""}
				problem={shownProblems.get(f.id) ?? null}
				onAnswer={(value) =>
					setAnswers((current) => ({ ...current, [f.id]: value }))
				}
				onOther={(text) =>
					setOther((current) => ({ ...current, [f.id]: text }))
				}
			/>
		</div>
	);

	const ticketList = (disabled: boolean) => (
		<fieldset className={styles.tickets} disabled={disabled}>
			<legend
				className={disabled ? styles.srOnly : styles.ticketsTitle}
				ref={ticketsRef}
				tabIndex={-1}
			>
				Choose a ticket
			</legend>
			{tickets.map((t) => {
				const can = !disabled && choosable(t.state);
				const note = ticketNote(t.state);
				return (
					<label
						key={t.id}
						className={styles.ticket}
						data-disabled={can ? undefined : ""}
						data-checked={ticketId === t.id && can ? "" : undefined}
					>
						<input
							type="radio"
							name="ticket"
							className={styles.radio}
							value={t.id}
							checked={ticketId === t.id}
							disabled={!can}
							onChange={() => {
								setTicketId(t.id);
								setWaitlist(false);
							}}
						/>
						<span className={styles.ticketText}>
							<span className={styles.ticketName}>{t.name}</span>
							{t.description ? (
								<span className={styles.ticketDescription}>
									{t.description}
								</span>
							) : null}
							{note ? <span className={styles.ticketNote}>{note}</span> : null}
						</span>
						<span className={styles.ticketPrice}>{t.price}</span>
					</label>
				);
			})}
		</fieldset>
	);

	return (
		<section
			className={styles.card}
			ref={cardRef}
			id="register"
			aria-labelledby="register-title"
			aria-busy={sending}
		>
			<header className={styles.head}>
				<h2 className={styles.title} id="register-title">
					Register
				</h2>
				<span className={styles.price}>{price}</span>
			</header>

			<div className={styles.body}>
				{closed ? (
					<p className={styles.notice}>{closed}</p>
				) : blockedEverywhere ? (
					<p className={styles.notice}>
						{tickets.every((t) => t.state.kind === "full")
							? "This event is sold out."
							: "No tickets are open for registration right now."}
					</p>
				) : null}

				{preview ? (
					<p className={styles.previewNote}>
						Preview: guests can register once the event is published.
					</p>
				) : null}

				{closed || blockedEverywhere ? (
					ticketList(true)
				) : (
					<CheckedForm
						className={styles.form}
						siteKey={preview ? null : siteKey}
						check="register"
						withoutScript={WITHOUT_SCRIPT}
						failed={CHECK_FAILED}
						action={submit}
						spent={state.at}
						before={
							<>
								{state.error || payError ? (
									<p
										className={styles.error}
										role="alert"
										ref={errorRef}
										tabIndex={-1}
									>
										<ErrorIcon />
										<span>{payError ?? state.error}</span>
									</p>
								) : null}

								<input
									type="hidden"
									name="payload"
									value={JSON.stringify({
										ticketId,
										answers,
										other,
										waitlist: joining,
									})}
								/>

								{step === "details" ? (
									<div className={styles.fields}>
										{form.filter((f) => general.has(f.id)).map(field)}
									</div>
								) : (
									<>
										<div className={styles.chosen}>
											<span>
												Registering as{" "}
												<span className={styles.chosenName}>{nameGiven}</span>
											</span>
											<button
												type="button"
												className={styles.textButton}
												onClick={() => {
													setTried(false);
													setStep("details");
												}}
											>
												Edit details
											</button>
										</div>
										{ticketList(false)}
										{later.length > 0 ? (
											<div className={styles.fields}>{later.map(field)}</div>
										) : null}
									</>
								)}

								{pay && (step === "tickets" || !choosing) ? (
									<dl className={styles.total} aria-label="To pay">
										<div className={styles.totalLine}>
											<dt>Ticket</dt>
											<dd>{pay.price}</dd>
										</div>
										{pay.fee ? (
											<div className={styles.totalLine}>
												<dt>Booking fee</dt>
												<dd>{pay.fee}</dd>
											</div>
										) : null}
										<div className={`${styles.totalLine} ${styles.totalSum}`}>
											<dt>Total</dt>
											<dd>{pay.total}</dd>
										</div>
									</dl>
								) : null}

								{!online ? (
									<p className={styles.offline} role="status">
										You&rsquo;re offline. Registering needs a connection; your
										answers stay here until it&rsquo;s back.
									</p>
								) : null}
							</>
						}
					>
						{(waiting) =>
							choosing && step === "details" ? (
								<button
									type="button"
									className={styles.submit}
									disabled={!online}
									onClick={() => {
										if (!questionsPass()) return;
										setTried(false);
										setStep("tickets");
										window.requestAnimationFrame(() =>
											ticketsRef.current?.focus(),
										);
									}}
								>
									Next
								</button>
							) : (
								<button
									type="submit"
									className={styles.submit}
									disabled={
										sending ||
										waiting ||
										leaving ||
										!online ||
										preview ||
										!ticketId
									}
								>
									{leaving
										? "Opening payment…"
										: sending || waiting
											? pay
												? "Holding your place…"
												: "Registering…"
											: pay
												? `Pay ${pay.total}`
												: joining
													? "Join the waiting list"
													: "Register"}
								</button>
							)
						}
					</CheckedForm>
				)}
			</div>
		</section>
	);
}
