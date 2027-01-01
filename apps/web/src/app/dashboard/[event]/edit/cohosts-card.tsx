"use client";

import { useConfirmAccess } from "@/components/confirm-access";

import {
	useDeferredValue,
	useEffect,
	useId,
	useState,
	useTransition,
} from "react";
import { PlusIcon, TrashIcon } from "@/components/icons";
import { IconButton } from "@/components/ui/icon-button";
import { initialOf } from "@/lib/initials";
import dialog from "../../create-event.module.css";
import { Popup } from "../../popup";
import team from "../overview/team-card.module.css";
import {
	type CohostOrg,
	findCohostOrgs,
	inviteCohost,
	removeCohost,
} from "./cohost-actions";
import styles from "./cohosts-card.module.css";

export type Cohost = {
	id: string;
	handle: string;
	name: string;
	logo: string | null;
	/** Accepted by the organization; false while it is an invitation. */
	accepted: boolean;
};

/**
 * Event Page → Co-hosts: other organizations credited on the event. The
 * owner and admins invite one by name or address; its owner or an admin
 * accepts on the organization's Overview, and only then is it named under
 * Hosted by and the event listed on its page. Everyone else on the team
 * sees the list.
 *
 *   Co-hosts [2]                                [+ Invite organization]
 *   (logo) IEDC Bootcamp CEC   /iedc-cec           Co-host   [🗑]
 *   (µ)    µLearn CHN          /mulearn-chn        Invited   [🗑]
 */
export function CohostsCard({
	eventId,
	slug,
	cohosts,
	canManage,
}: {
	eventId: string;
	slug: string;
	cohosts: Cohost[];
	canManage: boolean;
}) {
	const [notice, setNotice] = useState<string | null>(null);

	return (
		<section className={team.card} aria-labelledby="cohosts-title">
			<header className={team.header}>
				<div className={team.heading}>
					<h3 className={team.title} id="cohosts-title">
						Co-hosts
					</h3>
					{cohosts.length > 0 ? (
						<span className={team.count}>
							<span className={team.srOnly}>, </span>
							{cohosts.length}
						</span>
					) : null}
				</div>
				{canManage ? (
					<div className={team.tools}>
						<InviteButton eventId={eventId} slug={slug} onDone={setNotice} />
					</div>
				) : null}
			</header>

			{notice ? (
				<p className={styles.notice} role="status">
					{notice}
				</p>
			) : null}

			{cohosts.length === 0 ? (
				<p className={team.none}>
					Credit another club or organization on this event. It shows under
					Hosted by once they accept.
				</p>
			) : (
				<ul className={team.list}>
					{cohosts.map((cohost) => (
						<li key={cohost.id} className={team.row}>
							<OrgMark name={cohost.name} logo={cohost.logo} />
							<div className={team.who}>
								<span className={team.name}>
									<span className={team.nameText} title={cohost.name}>
										{cohost.name}
									</span>
								</span>
								<span className={team.email}>/{cohost.handle}</span>
							</div>
							<div className={team.actions}>
								{cohost.accepted ? (
									<span className={team.roleText}>Co-host</span>
								) : (
									<span className={team.invited}>Invited</span>
								)}
								{canManage ? (
									<RemoveButton slug={slug} cohost={cohost} />
								) : null}
							</div>
						</li>
					))}
				</ul>
			)}
		</section>
	);
}

function OrgMark({ name, logo }: { name: string; logo: string | null }) {
	return (
		<span className={`${team.avatar} ${styles.mark}`} aria-hidden="true">
			{logo ? (
				// biome-ignore lint/performance/noImgElement: a stored logo, already sized to 256px by the server
				<img src={logo} alt="" width={32} height={32} />
			) : (
				initialOf(name)
			)}
		</span>
	);
}

/** Search by name or address, pick one, invite. */
function InviteButton({
	eventId,
	slug,
	onDone,
}: {
	eventId: string;
	slug: string;
	onDone: (notice: string | null) => void;
}) {
	const [open, setOpen] = useState(false);
	const [query, setQuery] = useState("");
	const deferred = useDeferredValue(query.trim());
	const [results, setResults] = useState<CohostOrg[]>([]);
	const [searched, setSearched] = useState("");
	const [picked, setPicked] = useState<CohostOrg | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [pending, startTransition] = useTransition();
	const guard = useConfirmAccess();
	const inputId = useId();
	const resultsId = useId();

	useEffect(() => {
		if (deferred.length < 2) {
			setResults([]);
			setSearched("");
			return;
		}
		let live = true;
		const timer = setTimeout(async () => {
			const found = await findCohostOrgs(eventId, slug, deferred);
			if (!live) return;
			setResults(found);
			setSearched(deferred);
		}, 250);
		return () => {
			live = false;
			clearTimeout(timer);
		};
	}, [deferred, eventId, slug]);

	function close() {
		setOpen(false);
		setQuery("");
		setPicked(null);
		setError(null);
	}

	return (
		<>
			<button
				type="button"
				className={team.add}
				aria-haspopup="dialog"
				onClick={() => {
					onDone(null);
					setOpen(true);
				}}
			>
				<PlusIcon />
				Invite organization
			</button>
			<Popup open={open} onClose={close} title="Invite a co-host">
				<form
					className={team.form}
					onSubmit={(e) => {
						e.preventDefault();
						if (!picked) {
							setError("Pick an organization from the list.");
							return;
						}
						setError(null);
						startTransition(async () => {
							const result = await guard(() =>
								inviteCohost(eventId, slug, picked.handle),
							);
							if (!result) return;
							if (!result.ok) {
								setError(result.message);
								return;
							}
							close();
							onDone(result.notice ?? null);
						});
					}}
				>
					<p className={dialog.lead}>
						Their owner and admins get an email to accept. They get credit on
						the event page, not access to its dashboard or money.
					</p>
					<div className={dialog.field}>
						<label className={dialog.label} htmlFor={inputId}>
							Organization
						</label>
						<input
							id={inputId}
							type="search"
							className={dialog.input}
							placeholder="Name or makemyevent.org/…"
							autoComplete="off"
							spellCheck={false}
							value={query}
							aria-controls={resultsId}
							onChange={(e) => {
								setQuery(e.target.value);
								setPicked(null);
							}}
						/>
					</div>
					<div id={resultsId} aria-live="polite">
						{results.length > 0 ? (
							<ul className={styles.results}>
								{results.map((org) => (
									<li key={org.handle}>
										<button
											type="button"
											className={styles.result}
											aria-pressed={picked?.handle === org.handle}
											onClick={() => {
												setPicked(org);
												setError(null);
											}}
										>
											<OrgMark name={org.name} logo={org.logo} />
											<span className={team.who}>
												<span className={team.nameText}>{org.name}</span>
												<span className={team.email}>/{org.handle}</span>
											</span>
										</button>
									</li>
								))}
							</ul>
						) : searched && searched === deferred ? (
							<p className={team.fieldHint}>
								No organization matches “{searched}”. It needs a page on
								MakeMyEvent first.
							</p>
						) : null}
					</div>
					{error ? (
						<p className={team.formError} role="alert">
							{error}
						</p>
					) : null}
					<div className={dialog.actions}>
						<button
							type="button"
							className={dialog.secondary}
							onClick={close}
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
							{pending ? "Inviting…" : "Invite"}
						</button>
					</div>
				</form>
			</Popup>
		</>
	);
}

/** The bin: asks first, since an accepted co-host leaves the page at once. */
function RemoveButton({ slug, cohost }: { slug: string; cohost: Cohost }) {
	const [open, setOpen] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [pending, startTransition] = useTransition();
	const guard = useConfirmAccess();

	return (
		<>
			<IconButton
				danger
				label={`Remove ${cohost.name}`}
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
				title={cohost.accepted ? "Remove co-host?" : "Cancel invitation?"}
			>
				<p className={dialog.lead}>
					{cohost.accepted
						? `${cohost.name} is no longer named on the event page, and the event leaves its page. You can invite it again later.`
						: `${cohost.name} can no longer accept. You can invite it again later.`}
				</p>
				{error ? (
					<p className={team.formError} role="alert">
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
						Keep
					</button>
					<button
						type="button"
						className={`${dialog.secondary} ${dialog.discard}`}
						disabled={pending}
						aria-busy={pending || undefined}
						onClick={() =>
							startTransition(async () => {
								const result = await guard(() =>
									removeCohost(slug, cohost.id, cohost.handle),
								);
								if (!result) return;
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
