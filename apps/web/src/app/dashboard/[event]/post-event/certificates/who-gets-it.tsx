"use client";

import {
	CERT_PICKED_MAX,
	CERT_RULE_NAMES,
	CERT_RULES_MAX,
	type CertificateRules,
	type CertRule,
	type CertRuleType,
	certificateRules,
} from "@makemyevent/core";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, useTransition } from "react";
import { CloseIcon, TrashIcon } from "@/components/icons";
import { PickMenu } from "@/components/ui/pick-menu";
import { SaveBar, type SaveMessage } from "@/components/ui/save-bar";
import { useDraft } from "@/components/ui/use-draft";
import { useUnsavedChanges } from "../../unsaved-changes";
import {
	findCertificateGuests,
	type PickedGuest,
	previewCertificateAudience,
	saveCertificateRules,
} from "./actions";
import styles from "./certificates.module.css";
import { Select } from "@/components/ui/select";

export type RuleTicket = { id: string; name: string };
export type RuleQuestion = {
	id: string;
	label: string;
	options: { id: string; label: string }[];
};
export type AudienceSample = {
	count: number;
	guests: { id: string; name: string; ticket: string }[];
};

/** How long after the last change the count is asked for again. */
const PREVIEW_DELAY = 350;
const count = new Intl.NumberFormat("en-IN");
const same = (a: CertificateRules, b: CertificateRules) =>
	JSON.stringify(a) === JSON.stringify(b);

/** What is still missing from a rule, or null once it is filled in. */
function unfinished(rule: CertRule): string | null {
	if (rule.type === "ticket" && rule.ticketIds.length === 0)
		return "Choose at least one ticket.";
	if (rule.type === "answer" && rule.values.length === 0)
		return "Choose at least one answer.";
	if (rule.type === "picked" && rule.registrationIds.length === 0)
		return "Pick at least one guest.";
	return null;
}

/**
 * Who a certificate goes to: a sentence ("Confirmed guests who match all of
 * these"), its rules, and beside them how many that is right now, with
 * their names. The count follows each change before it is saved.
 *
 *   Confirmed guests who match [all ▾] of these:     ┌ 42 of 60 get it ┐
 *   ┌ Check-in  [Checked in on any day ▾]       🗑 ┐ │ Asha Rao  General│
 *   │ Ticket    (General) (VIP)                 🗑 │ │ …                │
 *   └──────────────────────────────────────────────┘ └──────────────────┘
 *   [Add a rule ▾]
 */
export function WhoGetsIt({
	eventId,
	certificateId,
	saved: server,
	confirmed,
	tickets,
	questions,
	picked: knownGuests,
	initial,
	onDirty,
}: {
	eventId: string;
	certificateId: string;
	saved: CertificateRules;
	confirmed: number;
	tickets: RuleTicket[];
	questions: RuleQuestion[];
	picked: PickedGuest[];
	initial: AudienceSample | null;
	onDirty: (dirty: boolean) => void;
}) {
	const router = useRouter();
	const id = useId();
	const { saved, setSaved, draft, setDraft, dirty } = useDraft(server, same);
	const [message, setMessage] = useState<SaveMessage>({
		tone: "plain",
		text: "",
	});
	const [pending, startTransition] = useTransition();
	const [result, setResult] = useState<
		AudienceSample | { error: string } | null
	>(initial);
	const [counting, setCounting] = useState(initial === null);
	// Names of guests picked by hand, as they were found.
	const [names, setNames] = useState<Map<string, PickedGuest>>(
		() => new Map(knownGuests.map((g) => [g.id, g])),
	);

	const missing = draft.rules.map(unfinished);
	const complete = missing.every((m) => m === null);

	useEffect(() => onDirty(dirty), [dirty, onDirty]);

	// The live count: once the rules are whole, a moment after the last change.
	const key = JSON.stringify(draft);
	const first = useRef(initial !== null);
	useEffect(() => {
		if (first.current) {
			first.current = false;
			return;
		}
		const rules = JSON.parse(key) as CertificateRules;
		if (!rules.rules.every((r) => unfinished(r) === null)) return;
		let live = true;
		setCounting(true);
		const timer = window.setTimeout(async () => {
			try {
				const found = await previewCertificateAudience(eventId, rules);
				if (!live) return;
				setResult(found.ok ? found : { error: found.message });
			} catch {
				if (live)
					setResult({ error: "The count couldn’t be loaded. Try again." });
			} finally {
				if (live) setCounting(false);
			}
		}, PREVIEW_DELAY);
		return () => {
			live = false;
			window.clearTimeout(timer);
		};
	}, [key, eventId]);

	function change(next: (r: CertificateRules) => CertificateRules) {
		setDraft((d) => next(d));
		setMessage({ tone: "plain", text: "" });
	}

	function setRule(index: number, rule: CertRule) {
		change((d) => ({
			...d,
			rules: d.rules.map((r, i) => (i === index ? rule : r)),
		}));
	}

	function addRule(type: string) {
		const first = questions[0];
		const rule: CertRule =
			type === "check_in"
				? { type: "check_in", mode: "any_day" }
				: type === "ticket"
					? { type: "ticket", ticketIds: [] }
					: type === "answer" && first
						? { type: "answer", fieldId: first.id, op: "any_of", values: [] }
						: type === "team"
							? { type: "team", mode: "on_team" }
							: { type: "picked", registrationIds: [] };
		change((d) => ({ ...d, rules: [...d.rules, rule] }));
	}

	async function save(): Promise<boolean> {
		const parsed = certificateRules.safeParse(draft);
		if (!parsed.success) {
			setMessage({ tone: "error", text: "Finish each rule, then save." });
			return false;
		}
		const done = await saveCertificateRules(eventId, certificateId, draft);
		if (!done.ok) {
			setMessage({ tone: "error", text: done.message });
			return false;
		}
		setSaved(draft);
		setMessage({ tone: "saved" });
		router.refresh();
		return true;
	}
	useUnsavedChanges(dirty, save);

	const addOptions = (Object.keys(CERT_RULE_NAMES) as CertRuleType[])
		.filter((t) => t !== "answer" || questions.length > 0)
		.map((t) => ({ value: t, label: CERT_RULE_NAMES[t] }));
	const full = draft.rules.length >= CERT_RULES_MAX;

	return (
		<div className={styles.who}>
			<div className={styles.whoRules}>
				<p className={styles.sentence}>
					<label htmlFor={`${id}match`}>Confirmed guests who match</label>{" "}
					<Select
						fit
						id={`${id}match`}
						className={styles.inlineSelect}
						value={draft.match}
						disabled={draft.rules.length < 2}
						onChange={(e) =>
							change((d) => ({
								...d,
								match: e.target.value === "any" ? "any" : "all",
							}))
						}
					>
						<option value="all">all</option>
						<option value="any">any</option>
					</Select>{" "}
					of these:
				</p>
				{draft.rules.length > 0 ? (
					<ul className={styles.rules}>
						{draft.rules.map((rule, i) => (
							<li
								// Rules have no id of their own; their place is who they are.
								// biome-ignore lint/suspicious/noArrayIndexKey: see above
								key={`${i}-${rule.type}`}
								className={styles.rule}
							>
								<span className={styles.ruleName} id={`${id}r${i}`}>
									{CERT_RULE_NAMES[rule.type]}
								</span>
								<div className={styles.ruleParams}>
									<RuleParams
										rule={rule}
										labelId={`${id}r${i}`}
										eventId={eventId}
										tickets={tickets}
										questions={questions}
										names={names}
										onFound={(found) =>
											setNames((m) => {
												const next = new Map(m);
												for (const g of found) next.set(g.id, g);
												return next;
											})
										}
										onChange={(r) => setRule(i, r)}
									/>
									{missing[i] ? (
										<p className={styles.ruleMissing}>{missing[i]}</p>
									) : null}
								</div>
								<button
									type="button"
									className={styles.ruleRemove}
									aria-label={`Remove the ${CERT_RULE_NAMES[rule.type]} rule`}
									title="Remove"
									onClick={() =>
										change((d) => ({
											...d,
											rules: d.rules.filter((_, j) => j !== i),
										}))
									}
								>
									<TrashIcon />
								</button>
							</li>
						))}
					</ul>
				) : (
					<p className={styles.noRules}>
						No rules: every confirmed guest gets it.
					</p>
				)}
				<PickMenu
					className={styles.newButton}
					groups={[{ options: addOptions }]}
					onPick={addRule}
					disabled={full}
					chevron={!full}
				>
					{full ? `${CERT_RULES_MAX} rules at most` : "Add a rule"}
				</PickMenu>
			</div>

			<section
				className={styles.whoCount}
				aria-labelledby={`${id}count`}
				aria-busy={counting || undefined}
			>
				{!complete ? (
					<p className={styles.note} id={`${id}count`}>
						Finish each rule to see who gets it.
					</p>
				) : result && "error" in result ? (
					<p className={styles.countError} id={`${id}count`} role="alert">
						{result.error}
					</p>
				) : result ? (
					<>
						<p
							className={styles.countLine}
							id={`${id}count`}
							aria-live="polite"
						>
							<span className={styles.countBig}>
								{count.format(result.count)}
							</span>{" "}
							of {count.format(confirmed)} get it
						</p>
						<div className={styles.countBar} aria-hidden="true">
							<span
								style={{
									width: `${confirmed ? Math.min(100, (result.count / confirmed) * 100) : 0}%`,
								}}
							/>
						</div>
						{result.count === 0 ? (
							<p className={styles.note}>
								{confirmed === 0
									? "No confirmed guests yet."
									: draft.match === "all" && draft.rules.length > 1
										? "Nobody matches. Loosen a rule or switch to “any”."
										: "Nobody matches. Loosen a rule."}
							</p>
						) : (
							<ul className={styles.whoList}>
								{result.guests.map((g) => (
									<li key={g.id}>
										<span>{g.name}</span>
										<span>{g.ticket}</span>
									</li>
								))}
								{result.count > result.guests.length ? (
									<li className={styles.whoMore}>
										and {count.format(result.count - result.guests.length)} more
									</li>
								) : null}
							</ul>
						)}
					</>
				) : (
					<p className={styles.note} id={`${id}count`}>
						Counting…
					</p>
				)}
			</section>

			{dirty || message.tone !== "plain" ? (
				<SaveBar
					className={styles.whoSave}
					message={message}
					dirty={dirty}
					pending={pending}
					canSave={complete}
					onDiscard={() => {
						setDraft(saved);
						setMessage({ tone: "plain", text: "" });
					}}
					onSave={() => startTransition(async () => void (await save()))}
				/>
			) : null}
		</div>
	);
}

function Chips({
	labelId,
	options,
	chosen,
	onToggle,
}: {
	labelId: string;
	options: { id: string; label: string }[];
	chosen: string[];
	onToggle: (id: string) => void;
}) {
	return (
		<fieldset className={styles.chips} aria-labelledby={labelId}>
			{options.map((o) => (
				<button
					key={o.id}
					type="button"
					className={styles.choice}
					aria-pressed={chosen.includes(o.id)}
					onClick={() => onToggle(o.id)}
				>
					{o.label}
				</button>
			))}
		</fieldset>
	);
}

const toggle = (list: string[], id: string) =>
	list.includes(id) ? list.filter((x) => x !== id) : [...list, id];

function RuleParams({
	rule,
	labelId,
	eventId,
	tickets,
	questions,
	names,
	onFound,
	onChange,
}: {
	rule: CertRule;
	labelId: string;
	eventId: string;
	tickets: RuleTicket[];
	questions: RuleQuestion[];
	names: Map<string, PickedGuest>;
	onFound: (guests: PickedGuest[]) => void;
	onChange: (rule: CertRule) => void;
}) {
	switch (rule.type) {
		case "check_in":
			return (
				<Select
					fit
					boxClassName={styles.ruleFitBox}
					className={styles.ruleSelect}
					aria-labelledby={labelId}
					value={rule.mode}
					onChange={(e) =>
						onChange({
							...rule,
							mode: e.target.value as typeof rule.mode,
						})
					}
				>
					<option value="any_day">Checked in on any day</option>
					<option value="every_day">Checked in on every day</option>
					<option value="never">Never checked in</option>
				</Select>
			);
		case "team":
			return (
				<Select
					fit
					boxClassName={styles.ruleFitBox}
					className={styles.ruleSelect}
					aria-labelledby={labelId}
					value={rule.mode}
					onChange={(e) =>
						onChange({
							...rule,
							mode: e.target.value as typeof rule.mode,
						})
					}
				>
					<option value="on_team">Is on a team</option>
					<option value="no_team">Isn’t on a team</option>
				</Select>
			);
		case "ticket":
			return tickets.length > 0 ? (
				<Chips
					labelId={labelId}
					options={tickets.map((t) => ({ id: t.id, label: t.name }))}
					chosen={rule.ticketIds}
					onToggle={(id) =>
						onChange({ ...rule, ticketIds: toggle(rule.ticketIds, id) })
					}
				/>
			) : (
				<p className={styles.note}>This event has no tickets yet.</p>
			);
		case "answer": {
			const question = questions.find((q) => q.id === rule.fieldId);
			return (
				<>
					<div className={styles.ruleRow}>
						<Select
							boxClassName={styles.ruleBox}
							className={styles.ruleSelect}
							aria-label="Question"
							value={question ? rule.fieldId : ""}
							onChange={(e) =>
								onChange({ ...rule, fieldId: e.target.value, values: [] })
							}
						>
							{question ? null : (
								<option value="" disabled>
									A removed question
								</option>
							)}
							{questions.map((q) => (
								<option key={q.id} value={q.id}>
									{q.label}
								</option>
							))}
						</Select>
						<Select
							boxClassName={styles.ruleOpBox}
							className={`${styles.ruleSelect} ${styles.ruleOp}`}
							aria-label="Condition"
							value={rule.op}
							onChange={(e) =>
								onChange({
									...rule,
									op: e.target.value === "none_of" ? "none_of" : "any_of",
								})
							}
						>
							<option value="any_of">is any of</option>
							<option value="none_of">is none of</option>
						</Select>
					</div>
					{question ? (
						<Chips
							labelId={labelId}
							options={question.options}
							chosen={rule.values}
							onToggle={(id) =>
								onChange({ ...rule, values: toggle(rule.values, id) })
							}
						/>
					) : null}
				</>
			);
		}
		case "picked":
			return (
				<Picker
					eventId={eventId}
					chosen={rule.registrationIds}
					names={names}
					onFound={onFound}
					onChange={(ids) => onChange({ ...rule, registrationIds: ids })}
				/>
			);
	}
}

/**
 * Picking guests by hand: type a name or email to find one, or paste a list
 * of emails to add them all; the emails no confirmed guest has are listed.
 */
function Picker({
	eventId,
	chosen,
	names,
	onFound,
	onChange,
}: {
	eventId: string;
	chosen: string[];
	names: Map<string, PickedGuest>;
	onFound: (guests: PickedGuest[]) => void;
	onChange: (ids: string[]) => void;
}) {
	const id = useId();
	const [text, setText] = useState("");
	const [found, setFound] = useState<PickedGuest[]>([]);
	const [note, setNote] = useState<string | null>(null);
	const [searching, setSearching] = useState(false);
	const room = CERT_PICKED_MAX - chosen.length;

	// Typing searches as it goes; a pasted list waits for Add.
	const many = (text.match(/@/g) ?? []).length > 1;
	useEffect(() => {
		const query = text.trim();
		if (many || query.length < 2) {
			setFound([]);
			return;
		}
		let live = true;
		const timer = window.setTimeout(async () => {
			setSearching(true);
			const result = await findCertificateGuests(eventId, query).catch(
				() => null,
			);
			if (!live) return;
			setSearching(false);
			setFound(result?.ok ? result.guests : []);
		}, 250);
		return () => {
			live = false;
			window.clearTimeout(timer);
		};
	}, [text, many, eventId]);

	async function addList() {
		setSearching(true);
		const result = await findCertificateGuests(eventId, text).catch(() => null);
		setSearching(false);
		if (!result?.ok) {
			setNote(result?.message ?? "That list couldn’t be read. Try again.");
			return;
		}
		const fresh = result.guests.filter((g) => !chosen.includes(g.id));
		const added = fresh.slice(0, room);
		onFound(added);
		onChange([...chosen, ...added.map((g) => g.id)]);
		setText("");
		const parts = [`Added ${added.length}.`];
		if (fresh.length > added.length)
			parts.push(`${CERT_PICKED_MAX} is the most one rule holds.`);
		if (result.missing.length > 0)
			parts.push(
				`No confirmed guest has ${result.missing.length === 1 ? "this email" : "these emails"}: ${result.missing.slice(0, 10).join(", ")}${result.missing.length > 10 ? `, and ${result.missing.length - 10} more` : ""}.`,
			);
		setNote(parts.join(" "));
	}

	function add(guest: PickedGuest) {
		if (chosen.includes(guest.id) || room <= 0) return;
		onFound([guest]);
		onChange([...chosen, guest.id]);
		setText("");
		setFound([]);
		setNote(null);
	}

	return (
		<div className={styles.picker}>
			{chosen.length > 0 ? (
				<ul className={styles.pickedList} aria-label="Picked guests">
					{chosen.map((gid) => {
						const guest = names.get(gid);
						const label = guest?.name ?? "A guest no longer confirmed";
						return (
							<li key={gid} className={styles.picked}>
								<span title={guest?.email}>{label}</span>
								<button
									type="button"
									aria-label={`Remove ${label}`}
									onClick={() => onChange(chosen.filter((x) => x !== gid))}
								>
									<CloseIcon />
								</button>
							</li>
						);
					})}
				</ul>
			) : null}
			<div className={styles.ruleRow}>
				<label className={styles.srOnly} htmlFor={`${id}q`}>
					Find a guest, or paste emails
				</label>
				<textarea
					id={`${id}q`}
					className={styles.pickInput}
					rows={many ? 3 : 1}
					value={text}
					placeholder="Name or email, or paste emails"
					autoComplete="off"
					spellCheck={false}
					disabled={room <= 0}
					aria-describedby={`${id}n`}
					onChange={(e) => {
						setText(e.target.value);
						setNote(null);
					}}
					onKeyDown={(e) => {
						if (e.key === "Enter" && !e.shiftKey) {
							e.preventDefault();
							if (many) void addList();
							else if (found[0]) add(found[0]);
						}
					}}
				/>
				{many ? (
					<button
						type="button"
						className={styles.secondary}
						disabled={searching}
						onClick={() => void addList()}
					>
						{searching ? "Adding…" : "Add them"}
					</button>
				) : null}
			</div>
			{!many && found.length > 0 ? (
				<ul className={styles.found} aria-label="Guests found">
					{found.map((g) => (
						<li key={g.id}>
							<button
								type="button"
								disabled={chosen.includes(g.id)}
								onClick={() => add(g)}
							>
								<span>{g.name}</span>
								<span>{chosen.includes(g.id) ? "Picked" : g.email}</span>
							</button>
						</li>
					))}
				</ul>
			) : null}
			<p className={styles.note} id={`${id}n`} role="status">
				{note ??
					(!many && text.trim().length >= 2 && !searching && found.length === 0
						? "No confirmed guest matches."
						: room <= 0
							? `${CERT_PICKED_MAX} guests is the most one rule holds.`
							: "")}
			</p>
		</div>
	);
}
