"use client";

import {
	CATEGORY_MAX,
	formatRupees,
	LABEL_MAX,
	LABEL_TONES,
	type LabelTone,
	type PresentationField,
	type PresentationInput,
	percentOff,
	rupeesToMinor,
	type ShowIfOp,
	type TicketField,
} from "@makemyevent/core";
import Link from "next/link";
import { useId } from "react";
import { CopyIcon, TickIcon } from "@/components/icons";
import { useCopy } from "@/components/ui/use-copy";
import { SwitchRow } from "./switch-row";
import styles from "./tickets.module.css";

/**
 * How a ticket is presented, in its editor (scratch/ticket-presentation-
 * plan.md): its label and category beside its name, a regular price under
 * Paid, and who sees it at the foot: after another ticket, for some answers,
 * and the link that shows it alone.
 */

/** A question a ticket can be shown by, with the answers to pick from. */
export type TicketQuestion = {
	id: string;
	label: string;
	answers: { id: string; label: string }[];
};

export type EditorField = TicketField | PresentationField;

export type FieldHelpers = {
	invalid: (field: EditorField) => true | undefined;
	describe: (field: EditorField, hint?: string) => string | undefined;
	fieldError: (field: EditorField) => React.ReactNode;
};

type SetPresentation = (next: Partial<PresentationInput>) => void;

/** The data colours by name, for a label's dot (design-spec.md). */
const TONE_NAMES: Record<LabelTone, string> = {
	1: "Green",
	2: "Blue",
	3: "Pink",
	4: "Violet",
	5: "Cyan",
};

/** A label as guests will see it: words on a tint, the dot before them. */
export function LabelBadge({
	label,
	tone,
}: {
	label: string;
	tone: number | null;
}) {
	return (
		<span className={styles.labelBadge}>
			{tone ? (
				<span className={styles.labelDot} data-tone={tone} aria-hidden="true" />
			) : null}
			{label}
		</span>
	);
}

export function LabelFields({
	id,
	presentation,
	set,
	categories,
	helpers,
}: {
	id: string;
	presentation: PresentationInput;
	set: SetPresentation;
	/** The event's categories so far, offered as the field is typed. */
	categories: readonly string[];
	helpers: FieldHelpers;
}) {
	const { invalid, describe, fieldError } = helpers;
	const toneLabel = useId();
	const label = presentation.label.trim();
	return (
		<>
			<div className={styles.field}>
				<label className={styles.label} htmlFor={`${id}label`}>
					Label
					<span className={styles.optional}> (optional)</span>
				</label>
				<input
					id={`${id}label`}
					className={styles.input}
					value={presentation.label}
					maxLength={LABEL_MAX}
					autoComplete="off"
					placeholder="Early Bird · Ends 26 Dec"
					onChange={(e) => set({ label: e.target.value })}
					aria-invalid={invalid("label")}
					aria-describedby={describe("label", `${id}labelHint`)}
				/>
				<div className={styles.labelTools}>
					<div
						className={styles.tones}
						role="radiogroup"
						aria-labelledby={toneLabel}
					>
						<span className={styles.srOnly} id={toneLabel}>
							Dot colour
						</span>
						<label className={styles.tone} title="No dot">
							<input
								type="radio"
								name={`${id}tone`}
								className={styles.srOnly}
								checked={presentation.labelTone === null}
								onChange={() => set({ labelTone: null })}
							/>
							<span className={styles.toneNone} aria-hidden="true" />
							<span className={styles.srOnly}>No dot</span>
						</label>
						{LABEL_TONES.map((tone) => (
							<label
								key={tone}
								className={styles.tone}
								title={TONE_NAMES[tone]}
							>
								<input
									type="radio"
									name={`${id}tone`}
									className={styles.srOnly}
									checked={presentation.labelTone === tone}
									onChange={() => set({ labelTone: tone })}
								/>
								<span
									className={styles.labelDot}
									data-tone={tone}
									aria-hidden="true"
								/>
								<span className={styles.srOnly}>{TONE_NAMES[tone]}</span>
							</label>
						))}
					</div>
					{label ? (
						<LabelBadge label={label} tone={presentation.labelTone} />
					) : null}
				</div>
				<p className={styles.hint} id={`${id}labelHint`}>
					Shown beside the name on the event page. {presentation.label.length}{" "}
					of {LABEL_MAX}.
				</p>
				{fieldError("label")}
			</div>
			<div className={styles.field}>
				<label className={styles.label} htmlFor={`${id}category`}>
					Category
					<span className={styles.optional}> (optional)</span>
				</label>
				<input
					id={`${id}category`}
					className={styles.input}
					value={presentation.category}
					maxLength={CATEGORY_MAX}
					autoComplete="off"
					list={`${id}categories`}
					placeholder="Day passes"
					onChange={(e) => set({ category: e.target.value })}
					aria-invalid={invalid("category")}
					aria-describedby={describe("category", `${id}categoryHint`)}
				/>
				<datalist id={`${id}categories`}>
					{categories.map((c) => (
						<option key={c} value={c} />
					))}
				</datalist>
				<p className={styles.hint} id={`${id}categoryHint`}>
					Tickets with the same category are listed together under it.
				</p>
				{fieldError("category")}
			</div>
		</>
	);
}

/** Under Paid: the price before the offer, crossed out beside the price. */
export function RegularPriceRow({
	id,
	price,
	presentation,
	set,
	helpers,
}: {
	id: string;
	/** The selling price as typed. */
	price: string;
	presentation: PresentationInput;
	set: SetPresentation;
	helpers: FieldHelpers;
}) {
	const { invalid, describe, fieldError } = helpers;
	const selling = rupeesToMinor(price);
	const regular = rupeesToMinor(presentation.regularPrice);
	const off =
		selling !== null && regular !== null ? percentOff(regular, selling) : null;
	return (
		<SwitchRow
			label="Show a regular price"
			hint="crossed out"
			description={
				presentation.regularOn
					? "On: the event page shows this price crossed out beside the ticket's price, with how much is off."
					: "Off: only the ticket's price is shown."
			}
			checked={presentation.regularOn}
			onChange={(regularOn) => set({ regularOn })}
		>
			{presentation.regularOn ? (
				<>
					<div className={styles.numberRow}>
						<label className={styles.numberLabel} htmlFor={`${id}regular`}>
							Regular price (₹)
						</label>
						<input
							id={`${id}regular`}
							className={`${styles.input} ${styles.number}`}
							inputMode="decimal"
							autoComplete="off"
							placeholder="600"
							value={presentation.regularPrice}
							maxLength={12}
							onChange={(e) =>
								set({ regularPrice: e.target.value.replace(/[^\d.,]/g, "") })
							}
							aria-invalid={invalid("regularPrice")}
							aria-describedby={describe("regularPrice", `${id}regularHint`)}
						/>
						<p className={styles.hint} id={`${id}regularHint`}>
							{off !== null && selling !== null && regular !== null ? (
								<>
									Guests see <s>{formatRupees(regular)}</s>{" "}
									{formatRupees(selling)} · {off}% OFF
								</>
							) : (
								"More than the ticket's price."
							)}
						</p>
					</div>
					{fieldError("regularPrice")}
				</>
			) : null}
		</SwitchRow>
	);
}

const OP_CHOICES: readonly { value: ShowIfOp; label: string }[] = [
	{ value: "any_of", label: "is any of" },
	{ value: "none_of", label: "is none of" },
];

/** Who sees the ticket: a release, an answer rule and its own link. */
export function WhoSeesIt({
	id,
	ticket,
	presentation,
	set,
	others,
	questions,
	questionInUse,
	formHref,
	helpers,
}: {
	id: string;
	ticket: { inviteOnly: boolean; link: string };
	presentation: PresentationInput;
	set: SetPresentation;
	/** The event's other tickets, in order. */
	others: readonly { id: string; name: string }[];
	questions: readonly TicketQuestion[];
	/** The question other tickets are shown by; every ticket uses that one. */
	questionInUse: string | null;
	formHref: string;
	helpers: FieldHelpers;
}) {
	const { invalid, describe, fieldError } = helpers;
	const opLabel = useId();
	const titleId = useId();
	const { copied, copy } = useCopy();
	const after = presentation.showAfterTicketId;
	const afterName = others.find((t) => t.id === after)?.name;
	const showIf = presentation.showIf;
	const usable = questionInUse
		? questions.filter((q) => q.id === questionInUse)
		: questions;
	const question = showIf
		? questions.find((q) => q.id === showIf.fieldId)
		: undefined;

	return (
		<>
			<h4 className={styles.groupTitle} id={titleId}>
				Who sees it
			</h4>
			<fieldset className={styles.rules} aria-labelledby={titleId}>
				<SwitchRow
					label="After another ticket"
					hint="sold out or closed"
					description={
						after
							? `On: hidden until ${afterName ?? "that ticket"} is sold out or its sales are closed.`
							: "Off: shown from the start."
					}
					checked={after !== null}
					disabled={after === null && others.length === 0}
					onChange={(on) =>
						set({ showAfterTicketId: on ? (others[0]?.id ?? null) : null })
					}
				>
					{after !== null ? (
						<div className={styles.subRows}>
							<label className={styles.numberLabel} htmlFor={`${id}after`}>
								Show once this ticket is sold out or closed
							</label>
							<select
								id={`${id}after`}
								className={styles.select}
								value={after}
								onChange={(e) => set({ showAfterTicketId: e.target.value })}
								aria-invalid={invalid("showAfter")}
								aria-describedby={describe("showAfter")}
							>
								{others.map((t) => (
									<option key={t.id} value={t.id}>
										{t.name || "Untitled"}
									</option>
								))}
							</select>
							{fieldError("showAfter")}
						</div>
					) : null}
				</SwitchRow>
				<SwitchRow
					label="Only for some answers"
					hint="asked before the tickets"
					description={
						showIf
							? "On: the question is asked above the ticket list, and this ticket is shown only for the answers chosen."
							: "Off: shown whatever guests answer."
					}
					checked={showIf !== null}
					disabled={showIf === null && usable.length === 0}
					onChange={(on) => {
						const first = usable[0];
						set({
							showIf:
								on && first
									? { fieldId: first.id, op: "any_of", values: [] }
									: null,
						});
					}}
				>
					{showIf ? (
						<div className={styles.subRows}>
							<label className={styles.numberLabel} htmlFor={`${id}question`}>
								Question
							</label>
							<select
								id={`${id}question`}
								className={styles.select}
								value={showIf.fieldId}
								disabled={usable.length < 2}
								onChange={(e) =>
									set({
										showIf: {
											fieldId: e.target.value,
											op: showIf.op,
											values: [],
										},
									})
								}
								aria-describedby={
									questionInUse ? `${id}questionHint` : undefined
								}
							>
								{question ? null : (
									<option value={showIf.fieldId} disabled>
										Choose a question
									</option>
								)}
								{usable.map((q) => (
									<option key={q.id} value={q.id}>
										{q.label || "Untitled question"}
									</option>
								))}
							</select>
							{questionInUse ? (
								<p className={styles.hint} id={`${id}questionHint`}>
									Other tickets are shown by this question. Every ticket on an
									event uses the same one.
								</p>
							) : null}
							<div
								className={styles.choices}
								role="radiogroup"
								aria-labelledby={opLabel}
							>
								<span className={styles.srOnly} id={opLabel}>
									The answer
								</span>
								{OP_CHOICES.map((choice) => (
									<label key={choice.value} className={styles.choice}>
										<input
											type="radio"
											name={`${id}op`}
											className={styles.srOnly}
											checked={showIf.op === choice.value}
											onChange={() =>
												set({ showIf: { ...showIf, op: choice.value } })
											}
										/>
										{choice.label}
									</label>
								))}
							</div>
							<fieldset
								className={styles.days}
								aria-invalid={invalid("showIf")}
								aria-describedby={describe("showIf")}
							>
								<legend className={styles.srOnly}>Answers</legend>
								<div className={styles.dayChips}>
									{(question?.answers ?? []).map((a) => (
										<label key={a.id} className={styles.dayChip}>
											<input
												type="checkbox"
												checked={showIf.values.includes(a.id)}
												onChange={(e) =>
													set({
														showIf: {
															...showIf,
															values: e.target.checked
																? [...showIf.values, a.id]
																: showIf.values.filter((v) => v !== a.id),
														},
													})
												}
											/>
											{a.label || "Untitled answer"}
										</label>
									))}
								</div>
							</fieldset>
							{fieldError("showIf")}
						</div>
					) : usable.length === 0 ? (
						<p className={styles.hint}>
							Needs a choice or yes/no question that every guest is asked.{" "}
							<Link href={formHref}>Add one in Form builder</Link>.
						</p>
					) : null}
				</SwitchRow>
				<div className={styles.row}>
					<label className={styles.rowLabel} htmlFor={`${id}link`}>
						Link to this ticket only
					</label>
					<div className={styles.linkRow}>
						<input
							id={`${id}link`}
							className={`${styles.input} ${styles.linkInput}`}
							value={ticket.link}
							readOnly
							onFocus={(e) => e.currentTarget.select()}
							aria-describedby={`${id}linkHint`}
						/>
						<button
							type="button"
							className={styles.secondary}
							aria-label="Copy link"
							onClick={() => copy(ticket.link)}
						>
							{copied ? <TickIcon /> : <CopyIcon />}
							<span aria-hidden="true">{copied ? "Copied" : "Copy"}</span>
						</button>
						<span className={styles.srOnly} aria-live="polite">
							{copied ? "Link copied" : ""}
						</span>
					</div>
					<p className={styles.hint} id={`${id}linkHint`}>
						{ticket.inviteOnly
							? "Opens the event page with only this ticket. It's invite only, so guests still need an invite or its code."
							: "Opens the event page with only this ticket. Its rules above still apply."}
					</p>
				</div>
			</fieldset>
		</>
	);
}
