"use client";

import { NOT_CONFIRMED, useConfirmAccess } from "@/components/confirm-access";

import {
	type EventRole,
	MEMBER_ROLES,
	type MemberRole,
	ROLE_LABELS,
} from "@makemyevent/core";
import {
	useActionState,
	useDeferredValue,
	useEffect,
	useId,
	useState,
	useTransition,
} from "react";
import { PlusIcon, SearchIcon, TrashIcon } from "@/components/icons";
import { PickMenu } from "@/components/ui/pick-menu";
import dialog from "../../create-event.module.css";
import { Popup } from "../../popup";
import {
	addMember,
	removeMember,
	setMemberRole,
	type TeamFormState,
	type TeamResult,
} from "./team-actions";
import styles from "./team-card.module.css";
import { initialOf } from "@/lib/initials";
import { IconButton } from "@/components/ui/icon-button";
import { Select } from "@/components/ui/select";

export type TeamMember = {
	/** Null for the owner, who is the event's host rather than a team row. */
	id: string | null;
	/** The name on their account; their email while they haven't joined. */
	name: string;
	email: string;
	role: EventRole;
	/** Signed in and on the team; false while it is still an invitation. */
	joined: boolean;
	you: boolean;
	/**
	 * Their role through the organization hosting the event. With no id,
	 * that is how they are here: read-only, managed in its settings.
	 */
	via?: { name: string; href: string; role: EventRole };
};

const ROLE_HINTS: Record<MemberRole, string> = {
	admin: "Everything, the team included, except deleting the event.",
	organizer: "The event page, tickets and guests. Not the team.",
	volunteer: "The guest list and check-in only.",
};

/**
 * The card's three writes, bound to whatever the team belongs to. An event's
 * by default; an organization's settings pass its own.
 */
export type TeamActions = {
	add: (state: TeamFormState, form: FormData) => Promise<TeamFormState>;
	setRole: (memberId: string, role: string) => Promise<TeamResult>;
	remove: (memberId: string) => Promise<TeamResult>;
};

/** What the card says that depends on whose team it is. */
export type TeamWording = {
	roleHints: Record<MemberRole, string>;
	/** In the remove dialog: what they lose. */
	removeLead: (name: string) => string;
};

const EVENT_WORDING: TeamWording = {
	roleHints: ROLE_HINTS,
	removeLead: (name) =>
		`${name} loses access to this event’s dashboard straight away. You can add them again later.`,
};

function eventActions(eventId: string, slug: string): TeamActions {
	return {
		add: (state, form) => addMember(eventId, slug, state, form),
		setRole: (memberId, role) => setMemberRole(memberId, slug, role),
		remove: (memberId) => removeMember(memberId, slug),
	};
}

/**
 * The Overview's Team card: who runs the event with its owner, and in what
 * role. The owner and admins add, change and remove members; everyone else
 * on the team sees the list.
 *
 *   Team [3]                           [Search team…] [Add member +]
 *   (N) Namo      namo@gmail.com          Owner
 *   (A) Aishwarya aishwarya@gmail.com     [Organizer ⌄] [✎] [🗑]
 *   (A) amal.dev@gmail.com            Invited [Volunteer ⌄] [🗑]
 *
 * Added by email alone: the name is the one on their account, shown once
 * they join, so no one is known by two names.
 */
export function TeamCard({
	eventId,
	slug,
	members,
	canManage,
	twoStepHref,
	actions: given,
	wording = EVENT_WORDING,
}: {
	/** The event whose team this is; not needed when actions are given. */
	eventId?: string;
	slug?: string;
	members: TeamMember[];
	canManage: boolean;
	/** Set while the owner of a private draft has no second step: adding goes there first. */
	twoStepHref: string | null;
	/** Another team's writes; the event's when left out. */
	actions?: TeamActions;
	wording?: TeamWording;
}) {
	const guard = useConfirmAccess();
	const bound = given ?? eventActions(eventId ?? "", slug ?? "");
	// Each write asks for the code in place first when one is due.
	const actions: TeamActions = {
		add: async (state, form) =>
			(await guard(() => bound.add(state, form))) ?? {
				field: null,
				message: NOT_CONFIRMED,
			},
		setRole: async (memberId, role) =>
			(await guard(() => bound.setRole(memberId, role))) ?? {
				ok: false,
				message: NOT_CONFIRMED,
			},
		remove: async (memberId) =>
			(await guard(() => bound.remove(memberId))) ?? {
				ok: false,
				message: NOT_CONFIRMED,
			},
	};
	const [query, setQuery] = useState("");
	// Said after adding someone, when their invitation email didn't go.
	const [notice, setNotice] = useState<string | null>(null);
	const deferred = useDeferredValue(query.trim().toLowerCase());
	const shown = deferred
		? members.filter(
				(member) =>
					member.name.toLowerCase().includes(deferred) ||
					member.email.includes(deferred),
			)
		: members;
	const searchId = useId();

	return (
		<section className={styles.card} aria-labelledby="team-title">
			<header className={styles.header}>
				<div className={styles.heading}>
					<h3 className={styles.title} id="team-title">
						Team
					</h3>
					<span className={styles.count}>
						<span className={styles.srOnly}>, </span>
						{members.length}
					</span>
				</div>
				<div className={styles.tools}>
					<label className={styles.search} htmlFor={searchId}>
						<span className={styles.srOnly}>Search team</span>
						<input
							id={searchId}
							className={styles.searchInput}
							type="search"
							placeholder="Search team…"
							value={query}
							onChange={(event) => setQuery(event.target.value)}
							autoComplete="off"
						/>
						<SearchIcon className={styles.searchIcon} />
					</label>
					{canManage ? (
						twoStepHref ? (
							<a className={styles.add} href={twoStepHref}>
								<PlusIcon />
								Add member
							</a>
						) : (
							<AddMemberButton
								add={actions.add}
								roleHints={wording.roleHints}
								onAdded={setNotice}
							/>
						)
					) : null}
				</div>
			</header>

			<p className={styles.notice} role="status">
				{notice}
			</p>

			{shown.length === 0 ? (
				<p className={styles.none}>
					No one on the team matches “{query.trim()}”.
				</p>
			) : (
				<ul className={styles.list}>
					{shown.map((member) => (
						<MemberRow
							key={member.id ?? `via:${member.email}`}
							member={member}
							actions={actions}
							wording={wording}
							canManage={canManage}
						/>
					))}
				</ul>
			)}
		</section>
	);
}

function MemberRow({
	member,
	actions,
	wording,
	canManage,
}: {
	member: TeamMember;
	actions: TeamActions;
	wording: TeamWording;
	canManage: boolean;
}) {
	const editable = canManage && member.id !== null;

	return (
		<li className={styles.row}>
			<span className={styles.avatar} aria-hidden="true">
				{initialOf(member.name)}
			</span>
			<div className={styles.who}>
				<span className={styles.name}>
					<span className={styles.nameText} title={member.name}>
						{member.name}
					</span>
					{/* Kept whole however long the name: it says which row is yours. */}
					{member.you ? <span className={styles.you}>&nbsp;(you)</span> : null}
				</span>
				{member.joined ? (
					<span className={styles.email} title={member.email}>
						{member.email}
					</span>
				) : null}
				{member.joined ? null : (
					<span
						className={styles.invited}
						title="Joins when they sign in with this email"
					>
						Invited
					</span>
				)}
				{member.via && member.id !== null ? (
					<span className={styles.via}>
						Also {ROLE_LABELS[member.via.role]} via{" "}
						<a href={member.via.href}>{member.via.name}</a>
					</span>
				) : null}
			</div>
			<div className={styles.actions}>
				{editable && member.id ? (
					<>
						<RoleMenu
							memberId={member.id}
							setRole={actions.setRole}
							name={member.name}
							role={member.role as MemberRole}
						/>
						<RemoveMemberButton
							memberId={member.id}
							remove={actions.remove}
							lead={
								member.via
									? // What came from the organization stays.
										`${member.name} is no longer ${ROLE_LABELS[member.role]} here. They keep ${ROLE_LABELS[member.via.role]} on this event through ${member.via.name}.`
									: wording.removeLead(member.name)
							}
							name={member.name}
						/>
					</>
				) : member.via ? (
					<span className={styles.roleText}>
						{ROLE_LABELS[member.role]}
						<span className={styles.viaRole}>
							via <a href={member.via.href}>{member.via.name}</a>
						</span>
					</span>
				) : (
					<span className={styles.roleText}>{ROLE_LABELS[member.role]}</span>
				)}
			</div>
		</li>
	);
}

/** The row's role menu: a change is saved at once, so a PickMenu (a select
    would save on a stray arrow key). */
function RoleMenu({
	memberId,
	setRole,
	name,
	role,
}: {
	memberId: string;
	setRole: TeamActions["setRole"];
	name: string;
	role: MemberRole;
}) {
	const [value, setValue] = useState(role);
	const [error, setError] = useState<string | null>(null);
	const [pending, startTransition] = useTransition();

	// A refresh from the server (after the pencil, say) wins.
	useEffect(() => setValue(role), [role]);

	return (
		<>
			<PickMenu
				className={styles.select}
				srLabel={`Role of ${name}:`}
				value={value}
				busy={pending}
				groups={[
					{
						options: MEMBER_ROLES.map((option) => ({
							value: option,
							label: ROLE_LABELS[option],
						})),
					},
				]}
				onPick={(picked) => {
					const next = picked as MemberRole;
					const before = value;
					setValue(next);
					setError(null);
					startTransition(async () => {
						const result = await setRole(memberId, next);
						if (!result.ok) {
							setValue(before);
							setError(result.message);
						}
					});
				}}
			>
				{ROLE_LABELS[value]}
			</PickMenu>
			{error ? (
				<span className={styles.srOnly} role="alert">
					{error}
				</span>
			) : null}
		</>
	);
}

function AddMemberButton({
	add,
	roleHints,
	onAdded,
}: {
	add: TeamActions["add"];
	roleHints: Record<MemberRole, string>;
	onAdded: (notice: string | null) => void;
}) {
	const [open, setOpen] = useState(false);

	return (
		<>
			<button
				type="button"
				className={styles.add}
				aria-haspopup="dialog"
				onClick={() => setOpen(true)}
			>
				<PlusIcon />
				Add member
			</button>
			<Popup
				open={open}
				onClose={() => setOpen(false)}
				title="Add a team member"
			>
				<MemberForm
					action={add}
					roleHints={roleHints}
					submitLabel="Add member"
					pendingLabel="Adding…"
					onDone={(notice) => {
						setOpen(false);
						onAdded(notice);
					}}
					onCancel={() => setOpen(false)}
				/>
			</Popup>
		</>
	);
}

/**
 * Email and role, for Add member. Posts to a server action, which validates
 * again and runs under the database's rules.
 */
function MemberForm({
	action,
	roleHints,
	submitLabel,
	pendingLabel,
	onDone,
	onCancel,
}: {
	action: (state: TeamFormState, form: FormData) => Promise<TeamFormState>;
	roleHints: Record<MemberRole, string>;
	submitLabel: string;
	pendingLabel: string;
	onDone: (notice: string | null) => void;
	onCancel: () => void;
}) {
	const [submitted, setSubmitted] = useState(false);
	const [state, formAction, pending] = useActionState(
		async (previous: TeamFormState, form: FormData) => {
			const result = await action(previous, form);
			if (result === null || result.added) {
				onDone(result?.message ?? null);
				return null;
			}
			return result;
		},
		null,
	);
	const [role, setRole] = useState<MemberRole>("volunteer");
	const emailId = useId();
	const roleId = useId();
	const errorId = useId();
	const hintId = useId();
	const invalid = (field: "email" | "role") =>
		state?.field === field || undefined;

	return (
		<form
			className={styles.form}
			action={formAction}
			noValidate
			onSubmit={() => setSubmitted(true)}
		>
			<div className={dialog.field}>
				<label className={dialog.label} htmlFor={emailId}>
					Email
				</label>
				<input
					id={emailId}
					name="email"
					type="email"
					inputMode="email"
					className={dialog.input}
					autoComplete="off"
					spellCheck={false}
					required
					aria-invalid={invalid("email")}
					aria-describedby={invalid("email") ? errorId : undefined}
				/>
				<p className={styles.fieldHint}>
					They join when they sign in with this email.
				</p>
			</div>

			<div className={dialog.field}>
				<label className={dialog.label} htmlFor={roleId}>
					Role
				</label>
				<Select
					id={roleId}
					name="role"
					className={`${dialog.input} ${styles.formSelect}`}
					value={role}
					onChange={(event) => setRole(event.target.value as MemberRole)}
					aria-describedby={hintId}
					aria-invalid={invalid("role")}
				>
					{MEMBER_ROLES.map((option) => (
						<option key={option} value={option}>
							{ROLE_LABELS[option]}
						</option>
					))}
				</Select>
				<p className={styles.fieldHint} id={hintId}>
					{roleHints[role]}
				</p>
			</div>

			{state && submitted ? (
				<p className={styles.formError} id={errorId} role="alert">
					{state.message}
				</p>
			) : null}

			<div className={dialog.actions}>
				<button
					type="button"
					className={dialog.secondary}
					onClick={onCancel}
					disabled={pending}
				>
					Cancel
				</button>
				<button
					type="submit"
					className={dialog.primary}
					disabled={pending}
					aria-busy={pending || undefined}
				>
					{pending ? pendingLabel : submitLabel}
				</button>
			</div>
		</form>
	);
}

/** The bin: asks first, since removing someone takes their access away at once. */
function RemoveMemberButton({
	memberId,
	remove,
	lead,
	name,
}: {
	memberId: string;
	remove: TeamActions["remove"];
	lead: string;
	name: string;
}) {
	const [open, setOpen] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [pending, startTransition] = useTransition();

	return (
		<>
			<IconButton
				danger
				label={`Remove ${name}`}
				tip="Remove"
				tipAlign="end"
				aria-haspopup="dialog"
				onClick={() => {
					setError(null);
					setOpen(true);
				}}
			>
				<TrashIcon />
			</IconButton>
			<Popup
				open={open}
				onClose={() => setOpen(false)}
				title="Remove from team?"
			>
				<p className={dialog.lead}>{lead}</p>
				{error ? (
					<p className={styles.formError} role="alert">
						{error}
					</p>
				) : null}
				<div className={dialog.actions}>
					<button
						type="button"
						className={dialog.secondary}
						onClick={() => setOpen(false)}
						disabled={pending}
					>
						Cancel
					</button>
					<button
						type="button"
						className={`${dialog.secondary} ${dialog.discard}`}
						disabled={pending}
						aria-busy={pending || undefined}
						onClick={() =>
							startTransition(async () => {
								const result = await remove(memberId);
								if (result.ok) setOpen(false);
								else setError(result.message);
							})
						}
					>
						{pending ? "Removing…" : "Remove"}
					</button>
				</div>
			</Popup>
		</>
	);
}

/** The card while it loads: header, and rows for the owner and two more. */
export function TeamCardSkeleton() {
	return (
		<div className={styles.card} aria-hidden="true">
			<div className={styles.header}>
				<span className={`${styles.bone} ${styles.boneTitle}`} />
				<span className={`${styles.bone} ${styles.boneTool}`} />
			</div>
			<div className={styles.list}>
				{[0, 1, 2].map((n) => (
					<div key={n} className={styles.row}>
						<span className={`${styles.bone} ${styles.boneAvatar}`} />
						<span className={`${styles.bone} ${styles.boneLine}`} />
					</div>
				))}
			</div>
		</div>
	);
}
