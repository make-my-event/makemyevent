"use client";

import {
	type Answer,
	answersProblems,
	type FormField,
	formatRupees,
	groupByCategory,
	type ShowIfOp,
	type TeamDraft,
	type TeamProblemKey,
	teamProblems,
	ticketShown,
	visibleFields,
} from "@makemyevent/core";
import Link from "next/link";
import {
	useActionState,
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
} from "react";
import { CheckedForm } from "@/components/checked-form";
import { ErrorIcon } from "@/components/error-icon";
import { MinusIcon, PlusIcon, TickIcon } from "@/components/icons";
import { PreviewField } from "@/app/dashboard/[event]/form-builder/form-preview";
import { type RegisterState, register } from "./actions";
import { openCheckout } from "./checkout";
import type { EventState, TicketState } from "./registration-state";
import styles from "./registration-card.module.css";
import { TeamFields } from "./team-fields";
import { useOnline } from "@/components/ui/use-online";
import { localToday } from "@/lib/days";

/** Where the sparks of the "registered" burst fly: eight, evenly round. */
const SPARKS = [0, 45, 90, 135, 180, 225, 270, 315];

/**
 * Registration, on the event's page.
 *
 *   one ticket       the form straight away, then Register
 *   several tickets  the questions, Next, then the tickets to choose from;
 *                    or the tickets first, then the questions, when the
 *                    host turned on Show tickets first
 *
 * A team ticket asks for the team's name and members on the last step; a
 * group ticket for how many, beside the tickets.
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
	/** "Free", or "₹500", or "₹500 + ₹18 fee" when the guest pays the fee. */
	price: string;
	state: TicketState;
	/**
	 * A paid ticket: one ticket's price and the booking fee on it, in paise
	 * (null when the organizer pays it). A group pays each per ticket.
	 * Null when free.
	 */
	pay: {
		priceMinor: string;
		feeMinor: string | null;
		/** Before a discount code: the ticket's own price; null for none. */
		listMinor?: string | null;
	} | null;
	/** A discount code takes something off: the price before it, struck
	 * through beside the new one ("₹500"). */
	was?: string | null;
	/** A team ticket: its smallest and largest team, the leader counted. */
	team: { min: number; max: number } | null;
	/** Guests apply and the host accepts or rejects; a paid one is paid for
	 * once accepted, through a link they're emailed. */
	approval?: boolean;
	/** Not available yet: when it will be, on the event's clock
	 * ("Dec 12, 10:00 AM GMT+5:30"). */
	availableText?: string | null;
	/** With a regular price crossed out: how much is off, rounded down. */
	off?: number | null;
	/** Beside the name: a short label and its dot's colour (1–5). */
	label?: { text: string; tone: number | null } | null;
	/** Listed under this heading. */
	category?: string | null;
	/** Shown only for these answers to the event's ticket question. */
	showIf?: { op: ShowIfOp; values: string[] } | null;
};

/** Whether a ticket shows for the answer given so far. */
function shownFor(t: CardTicket, answer: Answer | undefined): boolean {
	if (!t.showIf) return true;
	return ticketShown(
		{
			showAfterTicketId: null,
			showIfOp: t.showIf.op,
			showIfValues: t.showIf.values,
		},
		() => true,
		answer,
	);
}

/** A new team for a ticket: as many empty member rows as its smallest size needs. */
function newTeam(ticket: CardTicket | null | undefined): TeamDraft | null {
	if (!ticket?.team) return null;
	return {
		name: "",
		members: Array.from({ length: Math.max(0, ticket.team.min - 1) }, () => ({
			name: "",
			email: "",
		})),
	};
}

const NO_TEAM_PROBLEMS = new Map<TeamProblemKey, string>();

/** What a booking of `quantity` comes to, as shown above Pay. */
function payFor(
	pay: NonNullable<CardTicket["pay"]>,
	quantity: number,
): {
	price: string;
	discount: string | null;
	fee: string | null;
	total: string;
} {
	const times = BigInt(quantity);
	const price = BigInt(pay.priceMinor) * times;
	const list = pay.listMinor ? BigInt(pay.listMinor) * times : null;
	const fee = pay.feeMinor === null ? null : BigInt(pay.feeMinor) * times;
	return {
		price: formatRupees(list ?? price),
		discount: list !== null && list > price ? formatRupees(list - price) : null,
		fee: fee === null ? null : formatRupees(fee),
		total: formatRupees(price + (fee ?? 0n)),
	};
}

/** "1 ticket", "3 tickets". */
const ticketsText = (n: number) => `${n} ${n === 1 ? "ticket" : "tickets"}`;

const IDLE: RegisterState = { status: "idle" };

const WITHOUT_SCRIPT = "Registering needs JavaScript. Turn it on to register.";
const CHECK_FAILED =
	"We couldn’t check that you’re not a bot. A content blocker or your network may be stopping it. Try again.";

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

function ticketNote(
	state: TicketState,
	availableText?: string | null,
	approval = false,
): string | null {
	switch (state.kind) {
		case "available":
			return approval ? "Needs the host’s approval" : null;
		case "full":
			return state.waitlist ? "Sold out · waiting list open" : "Sold out";
		case "closed":
			return "Closed";
		case "upcoming":
			return `Available from ${availableText ?? "soon"}`;
		case "ended":
			return "No longer available";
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
	ticketsFirst = false,
	invite = null,
	inviteAsked = false,
	codeWelcome = false,
	coupon = null,
	couponAsked = false,
	couponsOn = false,
	ticketQuestion = null,
	only = null,
	onlyAsked = false,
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
	/** The ticket is chosen before the questions (Event Page). */
	ticketsFirst?: boolean;
	/** A share link or access code that opened an invite-only ticket: sent
	 * back when registering for it, and an email invitation's address to
	 * start with. */
	invite?: { secret: string; email: string | null; ticketId: string } | null;
	/** A link or code was given, but it opens nothing (off, ended, used up
	 * or mistyped). */
	inviteAsked?: boolean;
	/** The event has invite-only tickets: offer a place to type a code. */
	codeWelcome?: boolean;
	/** A discount code that applies: sent with a ticket it covers. */
	coupon?: { code: string } | null;
	/** A discount code was given, but it can't be used. */
	couponAsked?: boolean;
	/** A discount code is on at this event: offer a place to type one. */
	couponsOn?: boolean;
	/** The question some tickets are shown by: asked above the tickets. */
	ticketQuestion?: string | null;
	/** The page shows one ticket, by its own link: kept by the code forms. */
	only?: string | null;
	/** A ticket's own link was followed, but that ticket isn't open here. */
	onlyAsked?: boolean;
}) {
	const [state, send, sending] = useActionState(
		register.bind(null, eventId),
		IDLE,
	);
	const online = useOnline();
	const open = eventState.kind === "open" || eventState.kind === "draft";
	const preview = eventState.kind === "draft";
	const picks = tickets.filter((t) => choosable(t.state));
	// Tickets shown by an answer: their question sits above the tickets.
	const askField =
		ticketQuestion && tickets.some((t) => t.showIf)
			? (form.find((f) => f.id === ticketQuestion) ?? null)
			: null;
	const askId = askField?.id ?? null;
	// Several tickets to choose from: the questions first, then the tickets
	// (or the other way round, with Show tickets first). One: it is chosen
	// already, and the form registers in one step. A ticket shown by an
	// answer is always chosen, after the answer.
	const choosing =
		picks.length > 1 || (askField !== null && picks.some((t) => t.showIf));
	const pickFirst = choosing && ticketsFirst;

	const [step, setStep] = useState<"details" | "tickets">(
		pickFirst ? "tickets" : "details",
	);
	// The step that registers: the only one, or the second.
	const final = !choosing || step === (pickFirst ? "details" : "tickets");
	// An invitation opens its own ticket, chosen already.
	const invited = invite
		? (picks.find((t) => t.id === invite.ticketId) ?? null)
		: null;
	const [ticketId, setTicketId] = useState<string | null>(
		invited?.id ?? (choosing ? null : (picks[0]?.id ?? null)),
	);
	const [team, setTeam] = useState<TeamDraft | null>(() =>
		newTeam(choosing ? null : picks[0]),
	);
	const [hint, setHint] = useState<string | null>(null);
	// An email invitation is for one address: the form starts with it.
	const [answers, setAnswers] = useState<Record<string, Answer>>(() => {
		const emailQuestion = form.find((f) => f.core === "email");
		return invite?.email && emailQuestion
			? { [emailQuestion.id]: invite.email }
			: {};
	});
	const [other, setOther] = useState<Record<string, string>>({});
	const [tried, setTried] = useState(false);
	const [waitlist, setWaitlist] = useState(false);

	const answerNow = askId ? answers[askId] : undefined;
	const shown = useMemo(
		() => tickets.filter((t) => shownFor(t, answerNow)),
		[tickets, answerNow],
	);
	// An answer can hide the ticket chosen: it is unchosen, and said so.
	const [unchosen, setUnchosen] = useState<string | null>(null);
	useEffect(() => {
		if (ticketId && !shown.some((t) => t.id === ticketId)) {
			const was = tickets.find((t) => t.id === ticketId);
			setTicketId(null);
			setUnchosen(
				was
					? `${was.name} isn’t open for that answer. Choose another ticket.`
					: null,
			);
		}
	}, [shown, ticketId, tickets]);
	const ticket = shown.find((t) => t.id === ticketId) ?? null;
	// Group booking: how many, within what the ticket allows now. The
	// waiting list is one at a time.
	const [quantity, setQuantity] = useState(1);
	const most =
		ticket?.state.kind === "available" && !waitlist ? ticket.state.most : 1;
	// A team is its leader and members; a group, as many as chosen.
	const count = team ? team.members.length + 1 : Math.min(quantity, most);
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
				"The payment page couldn’t open. Check your connection, or turn off a content blocker for this site, and try again.",
			);
		});
	}, [state]);
	const joining =
		waitlist || (ticket?.state.kind === "full" && ticket.state.waitlist);
	// Joining a paid ticket's waiting list is free: paid for when offered.
	// So is applying: paid for once accepted.
	const applying = Boolean(ticket?.approval) && !joining;
	const pay =
		ticket?.pay && !joining && !applying ? payFor(ticket.pay, count) : null;

	// Before a ticket is chosen, questions shown only for some tickets wait;
	// they appear under the tickets once one is picked.
	const general = useMemo(() => {
		const out = visibleFields(
			form,
			answers,
			choosing && !pickFirst ? null : ticketId,
		);
		// Asked above the tickets instead.
		if (askId) out.delete(askId);
		return out;
	}, [form, answers, choosing, pickFirst, ticketId, askId]);
	const withTicket = useMemo(
		() => visibleFields(form, answers, ticketId),
		[form, answers, ticketId],
	);
	const later = useMemo(
		() =>
			choosing && !pickFirst
				? form.filter(
						(f) => withTicket.has(f.id) && !general.has(f.id) && f.id !== askId,
					)
				: [],
		[choosing, pickFirst, form, withTicket, general, askId],
	);
	const problemsNow = useMemo(
		() =>
			answersProblems(
				form,
				answers,
				step === "details" && choosing && !pickFirst ? null : ticketId,
				localToday(),
				other,
			),
		[form, answers, step, choosing, pickFirst, ticketId, other],
	);
	// The leader's email, from the form, so no member repeats it.
	const emailField = form.find((f) => f.core === "email");
	const leaderEmail =
		emailField && typeof answers[emailField.id] === "string"
			? (answers[emailField.id] as string)
			: "";
	const teamNow = useMemo(
		() => (team ? teamProblems(team, leaderEmail) : NO_TEAM_PROBLEMS),
		[team, leaderEmail],
	);
	// The server's word wins over the page's, for the answer it was about.
	const shownProblems = useMemo(() => {
		const out = new Map<string, string>();
		if (tried) for (const [id, text] of problemsNow) out.set(id, text);
		for (const [id, text] of Object.entries(state.problems ?? {}))
			out.set(id, text);
		return out;
	}, [tried, problemsNow, state.problems]);

	// Answers that have been shown a problem, so the fix can be shown too.
	const [flagged, setFlagged] = useState<ReadonlySet<string>>(new Set());
	useEffect(() => {
		setFlagged((before) => {
			const fresh = [...shownProblems.keys()].filter((id) => !before.has(id));
			return fresh.length ? new Set([...before, ...fresh]) : before;
		});
	}, [shownProblems]);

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
			if (first === askId) setStep("tickets");
			else if (!later.some((f) => f.id === first)) setStep("details");
			window.requestAnimationFrame(() => focusField(cardRef.current, first));
		} else if (state.error) errorRef.current?.focus();
	}, [state, later, askId]);

	if (state.status !== "idle" && state.status !== "paying")
		return (
			<section
				className={styles.card}
				ref={cardRef}
				aria-labelledby="register-done"
			>
				<div className={styles.done}>
					<span className={styles.doneMark} aria-hidden="true">
						<TickIcon />
						{/* A small burst, once, for a place just won. Not for the
						    waiting list or an existing registration. */}
						{state.status === "registered"
							? SPARKS.map((turn) => (
									<span
										key={turn}
										className={styles.spark}
										style={{ "--turn": `${turn}deg` } as React.CSSProperties}
									/>
								))
							: null}
					</span>
					<h2
						className={styles.doneTitle}
						id="register-done"
						ref={doneRef}
						tabIndex={-1}
					>
						{state.status === "waitlisted"
							? "You’re on the waiting list"
							: state.status === "applied"
								? "Application sent"
								: state.status === "exists"
									? "Already registered"
									: "Registration complete"}
					</h2>
					<p className={styles.doneText}>
						{state.status === "waitlisted" ? (
							<>
								We&rsquo;ve noted <strong>{state.email}</strong> for{" "}
								{eventTitle}. If a place is offered to you, we&rsquo;ll email a
								link to claim it before it goes to the next person.
							</>
						) : state.status === "applied" ? (
							<>
								The host of {eventTitle} will review your application.
								We&rsquo;ll email <strong>{state.email}</strong> when they
								decide
								{state.payLater
									? ", with a link to pay for your place if they accept."
									: ", with your pass if they accept."}
							</>
						) : state.status === "exists" ? (
							state.noPass ? (
								<>
									<strong>{state.email}</strong> has already registered or
									applied for {eventTitle}. Everything about it goes to that
									inbox.
								</>
							) : state.mailFailed ? (
								<>
									<strong>{state.email}</strong> is already registered for{" "}
									{eventTitle}. Its pass couldn&rsquo;t be emailed just now; try
									again in a minute.
								</>
							) : (
								<>
									<strong>{state.email}</strong> is already registered for{" "}
									{eventTitle}. We&rsquo;ve emailed{" "}
									{state.places ? `its ${state.places} passes` : "the pass"} to
									it.
								</>
							)
						) : state.mailFailed ? (
							<>
								You&rsquo;re registered for {eventTitle}. Your pass
								couldn&rsquo;t be emailed to <strong>{state.email}</strong> just
								now, so keep it from here: open your ticket and save it.
							</>
						) : state.team ? (
							<>
								Your team <strong>{state.team}</strong> is registered for{" "}
								{eventTitle}. Each member&rsquo;s pass is on its way to their
								own email; yours to <strong>{state.email}</strong>.
							</>
						) : (
							<>
								You&rsquo;re registered for {eventTitle}.{" "}
								{state.places
									? `Your ${state.places} passes are also on their way, one email each, to`
									: "Your pass is also on its way to"}{" "}
								<strong>{state.email}</strong>.
							</>
						)}
					</p>
					{state.ticketHref ? (
						<Link className={styles.viewTicket} href={state.ticketHref}>
							{state.status === "applied" ? "View application" : "View ticket"}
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
	/**
	 * The questions that are showing, checked, and on the last step the team
	 * too; the first problem focused.
	 */
	function questionsPass(): boolean {
		const teamShown = final && team !== null;
		// The ticket question is asked with the tickets, and checked there.
		const checking =
			step === "details" && askId
				? new Map([...problemsNow].filter(([id]) => id !== askId))
				: problemsNow;
		if (checking.size === 0 && (!teamShown || teamNow.size === 0)) return true;
		setTried(true);
		const first = form.find((f) => checking.has(f.id));
		if (first)
			window.requestAnimationFrame(() => focusField(cardRef.current, first.id));
		else {
			const key = [...teamNow.keys()][0];
			window.requestAnimationFrame(() =>
				cardRef.current
					?.querySelector<HTMLInputElement>(
						`[data-team="${CSS.escape(key ?? "")}"] input`,
					)
					?.focus(),
			);
		}
		return false;
	}

	function submit(data: FormData) {
		if (preview || !ticketId) return;
		if (!questionsPass()) return;
		send(data);
	}

	/** Next, from the first step to the second. */
	function next() {
		if (step === "details") {
			if (!questionsPass()) return;
			setTried(false);
			setStep("tickets");
			window.requestAnimationFrame(() => ticketsRef.current?.focus());
			return;
		}
		if (askId && problemsNow.has(askId)) {
			setTried(true);
			window.requestAnimationFrame(() => focusField(cardRef.current, askId));
			return;
		}
		if (!ticketId) {
			setHint("Choose a ticket to continue.");
			return;
		}
		setHint(null);
		setStep("details");
		window.requestAnimationFrame(() =>
			cardRef.current
				?.querySelector<HTMLElement>(
					"[data-field] input, [data-field] select, [data-field] textarea",
				)
				?.focus(),
		);
	}

	const field = (f: FormField) => (
		<div key={f.id} data-field={f.id}>
			<PreviewField
				field={f}
				answer={answers[f.id] ?? null}
				otherText={other[f.id] ?? ""}
				problem={shownProblems.get(f.id) ?? null}
				fixed={flagged.has(f.id) && !shownProblems.has(f.id)}
				uploadEvent={eventId}
				onAnswer={(value) =>
					setAnswers((current) => ({ ...current, [f.id]: value }))
				}
				onOther={(text) =>
					setOther((current) => ({ ...current, [f.id]: text }))
				}
			/>
		</div>
	);

	const row = (t: CardTicket, disabled: boolean) => {
		const can = !disabled && choosable(t.state);
		const note = ticketNote(t.state, t.availableText, t.approval);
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
						setQuantity(1);
						setHint(null);
						setUnchosen(null);
						// Another ticket, another team size: start its team
						// afresh, unless it is the same kind of team.
						setTeam((current) =>
							current &&
							t.team &&
							ticket?.team?.max === t.team.max &&
							ticket?.team?.min === t.team.min
								? current
								: newTeam(t),
						);
					}}
				/>
				<span className={styles.ticketText}>
					<span className={styles.ticketHead}>
						<span className={styles.ticketName}>{t.name}</span>
						{t.label ? (
							<span className={styles.labelBadge}>
								{t.label.tone ? (
									<span
										className={styles.labelDot}
										data-tone={t.label.tone}
										aria-hidden="true"
									/>
								) : null}
								{t.label.text}
							</span>
						) : null}
					</span>
					{t.description ? (
						<span className={styles.ticketDescription}>{t.description}</span>
					) : null}
					{note ? <span className={styles.ticketNote}>{note}</span> : null}
				</span>
				<span className={styles.ticketPrice}>
					{t.was ? (
						<>
							<s className={styles.was}>
								<span className={styles.srOnly}>Was </span>
								{t.was}
							</s>{" "}
							<span className={styles.srOnly}>now </span>
						</>
					) : null}
					{t.price}
					{t.off ? <span className={styles.off}>{t.off}% OFF</span> : null}
				</span>
			</label>
		);
	};

	const askLabel = askField?.label || "the question above";
	const answered =
		typeof answerNow === "string"
			? answerNow !== ""
			: Array.isArray(answerNow) && answerNow.length > 0;

	const ticketList = (disabled: boolean) => {
		const list = disabled ? tickets : shown;
		const groups = groupByCategory(
			list.map((t) => ({ ...t, category: t.category || null })),
		);
		const headed = groups.some((g) => g.category !== null);
		// Tickets for some answers, waiting for one.
		const waiting =
			!disabled &&
			askField !== null &&
			!answered &&
			list.length < tickets.length;
		return (
			<>
				{!disabled && askField ? (
					<div className={styles.fields}>{field(askField)}</div>
				) : null}
				<fieldset className={styles.tickets} disabled={disabled}>
					<legend
						className={disabled ? styles.srOnly : styles.ticketsTitle}
						ref={ticketsRef}
						tabIndex={-1}
					>
						Choose a ticket
					</legend>
					{unchosen && !disabled ? (
						<p className={styles.ticketsNote} role="status">
							{unchosen}
						</p>
					) : null}
					{list.length === 0 ? (
						<p className={styles.notice}>
							{answered
								? `No tickets are open for that answer to “${askLabel}”.`
								: `Answer “${askLabel}” to see the tickets.`}
						</p>
					) : (
						groups.map((g) =>
							headed && g.category !== null ? (
								<fieldset key={g.category} className={styles.category}>
									<legend className={styles.categoryTitle}>{g.category}</legend>
									{g.tickets.map((t) => row(t, disabled))}
								</fieldset>
							) : (
								g.tickets.map((t) => row(t, disabled))
							),
						)
					)}
					{waiting && list.length > 0 ? (
						<p className={styles.ticketsNote}>
							More tickets show once you answer “{askLabel}”.
						</p>
					) : null}
				</fieldset>
			</>
		);
	};

	return (
		<section
			className={styles.card}
			ref={cardRef}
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
						{tickets.length === 0 && preview
							? "No tickets yet. Add one in Tickets to open registration."
							: tickets.length === 0 && codeWelcome
								? "This event is by invitation. Use the link you were sent, or enter your access code."
								: // every() is true of none: "sold out" needs a ticket.
									tickets.length > 0 &&
										tickets.every((t) => t.state.kind === "full")
									? "This event is sold out."
									: "No tickets are open for registration right now."}
					</p>
				) : null}
				{onlyAsked ? (
					<p className={styles.notice} role="status">
						The ticket in that link isn&rsquo;t open right now. These are the
						tickets you can choose from.
					</p>
				) : null}
				{inviteAsked ? (
					<p className={styles.notice} role="status">
						That invitation or code isn&rsquo;t valid. It may have been turned
						off, ended or used up. Ask the host for a new one.
					</p>
				) : null}

				{preview ? (
					<p className={styles.previewNote}>
						Preview: guests can register once the event is published.
					</p>
				) : null}

				{closed || blockedEverywhere ? (
					// No tickets at all: the notice says so; an empty list adds nothing.
					tickets.length > 0 ? (
						ticketList(true)
					) : null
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
								{state.error || payError || hint ? (
									<p
										className={styles.error}
										role="alert"
										ref={errorRef}
										tabIndex={-1}
									>
										<ErrorIcon />
										<span>{payError ?? hint ?? state.error}</span>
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
										quantity: joining ? 1 : count,
										team: team && !joining ? team : null,
										invite:
											invite && invite.ticketId === ticketId
												? invite.secret
												: null,
										coupon: coupon && ticket?.was ? coupon.code : null,
									})}
								/>

								{step === "details" ? (
									<>
										{pickFirst && ticket ? (
											<div className={styles.chosen}>
												<span>
													<span className={styles.chosenName}>
														{ticket.name}
													</span>
													{count > 1 && !team ? ` × ${count}` : null}{" "}
													<span className={styles.chosenPrice}>
														{ticket.price}
													</span>
												</span>
												<button
													type="button"
													className={styles.textButton}
													onClick={() => {
														setTried(false);
														setStep("tickets");
														window.requestAnimationFrame(() =>
															ticketsRef.current?.focus(),
														);
													}}
												>
													Change ticket
												</button>
											</div>
										) : null}
										<div className={styles.fields}>
											{form.filter((f) => general.has(f.id)).map(field)}
										</div>
									</>
								) : pickFirst ? (
									ticketList(false)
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

								{most > 1 &&
								!ticket?.team &&
								(step === "tickets" || !choosing) ? (
									<div className={styles.quantity}>
										<span className={styles.quantityText}>
											<span className={styles.quantityLabel} aria-hidden="true">
												Tickets
											</span>
											<span
												className={styles.quantityHint}
												id="register-qty-hint"
											>
												Up to {most}. Each gets its own pass, all sent to you.
											</span>
										</span>
										<fieldset
											className={styles.stepper}
											aria-describedby="register-qty-hint"
										>
											<legend className={styles.srOnly}>
												Number of tickets
											</legend>
											<button
												type="button"
												className={styles.stepperButton}
												aria-label="One ticket fewer"
												disabled={count <= 1}
												onClick={() => setQuantity(Math.max(1, count - 1))}
											>
												<MinusIcon />
											</button>
											<output
												className={styles.stepperCount}
												aria-live="polite"
											>
												{count}
											</output>
											<button
												type="button"
												className={styles.stepperButton}
												aria-label="One ticket more"
												disabled={count >= most}
												onClick={() => setQuantity(Math.min(most, count + 1))}
											>
												<PlusIcon />
											</button>
										</fieldset>
									</div>
								) : null}

								{ticket?.team && team && !joining && final ? (
									<TeamFields
										min={ticket.team.min}
										max={Math.max(
											ticket.team.min,
											Math.min(ticket.team.max, most),
										)}
										leader={nameGiven === "you" ? null : nameGiven}
										value={team}
										onChange={setTeam}
										problems={tried ? teamNow : NO_TEAM_PROBLEMS}
									/>
								) : null}

								{pay && final ? (
									<dl className={styles.total} aria-label="To pay">
										<div className={styles.totalLine}>
											<dt>
												{team
													? `${count} ${count === 1 ? "member" : "members"}`
													: count > 1
														? ticketsText(count)
														: "Ticket"}
											</dt>
											<dd>{pay.price}</dd>
										</div>
										{pay.discount && coupon ? (
											<div className={styles.totalLine}>
												<dt>
													Code{" "}
													<span className={styles.codeName}>{coupon.code}</span>
												</dt>
												<dd>−{pay.discount}</dd>
											</div>
										) : null}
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

								{applying && final ? (
									<p className={styles.applyNote}>
										{ticket?.pay
											? `The host reviews each application. If they accept yours, you’ll be emailed a link to pay ${ticket.price}.`
											: "The host reviews each application. You’ll get an email when they decide, with your pass if they accept."}
									</p>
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
							!final ? (
								<button
									type="button"
									className={styles.submit}
									disabled={!online}
									onClick={next}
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
												: applying
													? "Sending…"
													: "Registering…"
											: pay
												? `Pay ${pay.total}`
												: applying
													? "Send application"
													: joining
														? "Join the waiting list"
														: team
															? "Register team"
															: count > 1
																? `Register ${ticketsText(count)}`
																: "Register"}
								</button>
							)
						}
					</CheckedForm>
				)}
				{codeWelcome && !invite && !closed && !preview ? (
					<AccessCode
						open={tickets.length === 0 || inviteAsked}
						keep={{
							...(coupon ? { code: coupon.code } : {}),
							...(only ? { ticket: only } : {}),
						}}
					/>
				) : null}
				{(couponsOn || coupon || couponAsked) && !closed && !preview ? (
					<DiscountCode
						applied={coupon?.code ?? null}
						asked={couponAsked}
						covers={tickets.filter((t) => t.was).map((t) => t.name)}
						keep={{
							...(invite ? { invite: invite.secret } : {}),
							...(only ? { ticket: only } : {}),
						}}
					/>
				) : null}
			</div>
		</section>
	);
}

/**
 * "Have an access code?": a plain form that reloads the page with the code,
 * which then opens its ticket (the server checks it, counting tries). Works
 * without JavaScript.
 */
function AccessCode({
	open,
	keep,
}: {
	open: boolean;
	/** Other things in the address to keep: a discount code. */
	keep: Record<string, string>;
}) {
	const id = useId();
	return (
		<details className={styles.access} open={open}>
			<summary className={styles.accessSummary}>Have an access code?</summary>
			<form className={styles.accessForm} method="get">
				<Kept values={keep} />
				<label className={styles.srOnly} htmlFor={`${id}code`}>
					Access code
				</label>
				<input
					id={`${id}code`}
					name="invite"
					className={styles.accessInput}
					autoComplete="off"
					autoCapitalize="characters"
					spellCheck={false}
					maxLength={32}
					minLength={6}
					required
					placeholder="Access code"
				/>
				<button type="submit" className={styles.secondary}>
					Apply
				</button>
			</form>
		</details>
	);
}

/** Hidden inputs that carry the rest of the address through a GET form. */
function Kept({ values }: { values: Record<string, string> }) {
	return Object.entries(values).map(([name, value]) => (
		<input key={name} type="hidden" name={name} value={value} />
	));
}

/**
 * "Have a discount code?": a plain form that reloads the page with ?code=,
 * which the server checks (counting tries) and prices each ticket by. A
 * code's link lands here the same way. Works without JavaScript.
 *
 *   Code EARLY20 applied: General Pass.   [Remove]
 */
function DiscountCode({
	applied,
	asked,
	covers,
	keep,
}: {
	applied: string | null;
	asked: boolean;
	/** The tickets the applied code takes something off. */
	covers: string[];
	/** Other things in the address to keep: an invite. */
	keep: Record<string, string>;
}) {
	const id = useId();
	if (applied)
		return (
			<div className={styles.access}>
				<form className={styles.codeApplied} method="get">
					<Kept values={keep} />
					<p className={styles.codeText} role="status">
						Code <span className={styles.codeName}>{applied}</span> applied
						{covers.length > 0 ? `: ${covers.join(", ")}.` : "."}
					</p>
					<button type="submit" className={styles.textButton}>
						Remove
					</button>
				</form>
			</div>
		);
	return (
		<details className={styles.access} open={asked}>
			<summary className={styles.accessSummary}>Have a discount code?</summary>
			{asked ? (
				<p className={styles.codeProblem} role="status" id={`${id}problem`}>
					That discount code can&rsquo;t be used. It may be mistyped, not
					started yet, ended or used up.
				</p>
			) : null}
			<form className={styles.accessForm} method="get">
				<Kept values={keep} />
				<label className={styles.srOnly} htmlFor={`${id}code`}>
					Discount code
				</label>
				<input
					id={`${id}code`}
					name="code"
					className={styles.accessInput}
					autoComplete="off"
					autoCapitalize="characters"
					spellCheck={false}
					maxLength={30}
					minLength={3}
					required
					placeholder="Discount code"
					aria-describedby={asked ? `${id}problem` : undefined}
				/>
				<button type="submit" className={styles.secondary}>
					Apply
				</button>
			</form>
		</details>
	);
}
