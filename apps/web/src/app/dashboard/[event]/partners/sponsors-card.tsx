"use client";

import {
	type Announcements,
	closestCenter,
	DndContext,
	type DragEndEvent,
	KeyboardSensor,
	type Modifier,
	PointerSensor,
	useSensor,
	useSensors,
} from "@dnd-kit/core";
import {
	arrayMove,
	SortableContext,
	sortableKeyboardCoordinates,
	useSortable,
	verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
	SPONSOR_NAME_MAX,
	SPONSOR_TIER_NAME_MAX,
	SPONSOR_TIER_SUGGESTIONS,
	SPONSOR_TIERS_MAX,
	type SponsorSize,
	sponsorLinkLabel,
} from "@makemyevent/core";
import {
	type ReactNode,
	useEffect,
	useId,
	useRef,
	useState,
	useTransition,
} from "react";
import {
	EditIcon,
	GripIcon,
	PlusIcon,
	TrashIcon,
	UploadIcon,
} from "@/components/icons";
import { IconButton } from "@/components/ui/icon-button";
import { ProgressBar } from "@/components/ui/progress-bar";
import { postWithProgress } from "@/lib/upload-progress";
import dialog from "../../create-event.module.css";
import { Popup } from "../../popup";
import team from "../overview/team-card.module.css";
import {
	deleteSponsor,
	deleteSponsorTier,
	reorderSponsors,
	reorderSponsorTiers,
	saveSponsor,
	saveSponsorTier,
} from "./sponsor-actions";
import styles from "./sponsors-card.module.css";

export type SponsorRow = {
	id: string;
	name: string;
	url: string | null;
	logoPath: string | null;
	logoUrl: string | null;
};
export type SponsorTierRow = {
	id: string;
	name: string;
	size: SponsorSize;
	sponsors: SponsorRow[];
};

const SIZE_LABEL: Record<SponsorSize, string> = {
	large: "Large logos",
	medium: "Medium logos",
	small: "Small logos",
};
const ACCEPT = "image/jpeg,image/png,image/webp";
// As the server, whose host refuses bodies over 4.5 MB.
const MAX_BYTES = 4 * 1024 * 1024;

/**
 * Partners & Sponsors: the organizer's own tiers (Gold,
 * Community partner …), each with a logo size, and the sponsors in them,
 * shown on the public page after Location. Every change saves at once.
 *
 *   Partners and sponsors [3]                              [+ Add tier]
 *   ⋮⋮ Gold · Large logos                               [+] [✎] [🗑]
 *      ⋮⋮ [logo] Acme      acme.com                          [✎] [🗑]
 */
export function SponsorsCard({
	eventId,
	slug,
	tiers: saved,
}: {
	eventId: string;
	slug: string;
	tiers: SponsorTierRow[];
}) {
	// Shown at once on a drag; the server's order replaces it on refresh.
	const [tiers, setTiers] = useState(saved);
	useEffect(() => setTiers(saved), [saved]);
	const [error, setError] = useState<string | null>(null);
	const [, startTransition] = useTransition();
	const count = tiers.reduce((n, tier) => n + tier.sponsors.length, 0);

	function moveTiers(ids: string[]) {
		setError(null);
		setTiers((list) =>
			ids.flatMap((id) => list.find((tier) => tier.id === id) ?? []),
		);
		startTransition(async () => {
			const result = await reorderSponsorTiers(eventId, slug, ids);
			if (!result.ok) {
				setTiers(saved);
				setError(result.message);
			}
		});
	}

	function moveSponsors(tierId: string, ids: string[]) {
		setError(null);
		setTiers((list) =>
			list.map((tier) =>
				tier.id === tierId
					? {
							...tier,
							sponsors: ids.flatMap(
								(id) => tier.sponsors.find((s) => s.id === id) ?? [],
							),
						}
					: tier,
			),
		);
		startTransition(async () => {
			const result = await reorderSponsors(eventId, slug, tierId, ids);
			if (!result.ok) {
				setTiers(saved);
				setError(result.message);
			}
		});
	}

	return (
		<section className={team.card} aria-labelledby="sponsors-title">
			<header className={team.header}>
				<div className={team.heading}>
					<h3 className={team.title} id="sponsors-title">
						Partners and sponsors
					</h3>
					{count > 0 ? (
						<span className={team.count}>
							<span className={team.srOnly}>, </span>
							{count}
						</span>
					) : null}
				</div>
				{tiers.length < SPONSOR_TIERS_MAX ? (
					<div className={team.tools}>
						<TierButton eventId={eventId} slug={slug} tier={null} />
					</div>
				) : null}
			</header>

			{error ? (
				<p className={styles.notice} role="alert">
					{error}
				</p>
			) : null}

			{tiers.length === 0 ? (
				<p className={team.none}>
					Show your sponsors’ logos on the event page. Start with a tier, like
					Gold or Community partner.
				</p>
			) : (
				<Sortable
					items={tiers}
					noun="tier"
					onMove={moveTiers}
					className={styles.tiers}
				>
					{tiers.map((tier) => (
						<SortableItem
							key={tier.id}
							id={tier.id}
							name={tier.name}
							noun="tier"
							disabled={tiers.length < 2}
							className={styles.tier}
						>
							<div className={styles.tierBody}>
								<div className={styles.tierHead}>
									<div className={styles.tierName}>
										<h4 className={styles.tierTitle}>{tier.name}</h4>
										<span className={styles.size}>{SIZE_LABEL[tier.size]}</span>
									</div>
									<div className={team.actions}>
										<SponsorButton
											eventId={eventId}
											slug={slug}
											tiers={tiers}
											tierId={tier.id}
											sponsor={null}
										/>
										<TierButton eventId={eventId} slug={slug} tier={tier} />
										<RemoveTierButton
											eventId={eventId}
											slug={slug}
											tier={tier}
										/>
									</div>
								</div>
								{tier.sponsors.length === 0 ? (
									<p className={styles.empty}>No sponsors in this tier yet.</p>
								) : (
									<Sortable
										items={tier.sponsors}
										noun="sponsor"
										onMove={(ids) => moveSponsors(tier.id, ids)}
										className={styles.sponsors}
									>
										{tier.sponsors.map((sponsor) => (
											<SortableItem
												key={sponsor.id}
												id={sponsor.id}
												name={sponsor.name}
												noun="sponsor"
												disabled={tier.sponsors.length < 2}
												className={styles.sponsor}
											>
												<LogoTile sponsor={sponsor} />
												<div className={team.who}>
													<span className={team.name}>
														<span
															className={team.nameText}
															title={sponsor.name}
														>
															{sponsor.name}
														</span>
													</span>
													{sponsor.url ? (
														<span className={team.email}>
															{sponsorLinkLabel(sponsor.url)}
														</span>
													) : null}
												</div>
												<div className={team.actions}>
													<SponsorButton
														eventId={eventId}
														slug={slug}
														tiers={tiers}
														tierId={tier.id}
														sponsor={sponsor}
													/>
													<RemoveSponsorButton
														eventId={eventId}
														slug={slug}
														sponsor={sponsor}
													/>
												</div>
											</SortableItem>
										))}
									</Sortable>
								)}
							</div>
						</SortableItem>
					))}
				</Sortable>
			)}
		</section>
	);
}

/** A logo on its tile, or the name's first letter when there is none. */
function LogoTile({
	sponsor,
}: {
	sponsor: Pick<SponsorRow, "name" | "logoUrl">;
}) {
	return (
		<span className={styles.tile} aria-hidden="true">
			{sponsor.logoUrl ? (
				// biome-ignore lint/performance/noImgElement: a stored logo, already sized by the server
				<img src={sponsor.logoUrl} alt="" />
			) : (
				<span className={styles.initial}>
					{sponsor.name.trim().charAt(0).toUpperCase()}
				</span>
			)}
		</span>
	);
}

/* ---- Reordering --------------------------------------------------------- */

/** Up and down only: the lists are one column. */
const vertical: Modifier = ({ transform }) => ({ ...transform, x: 0 });

/**
 * A list to drag by its grips, or by keyboard: focus a grip, press Space,
 * move with the arrow keys and press Space again (Escape puts it back).
 * Each move is said aloud with the names.
 */
function Sortable({
	items,
	noun,
	onMove,
	className,
	children,
}: {
	items: { id: string; name: string }[];
	noun: string;
	/** The whole new order, top first. */
	onMove: (ids: string[]) => void;
	className: string | undefined;
	children: ReactNode;
}) {
	const id = useId();
	const sensors = useSensors(
		// A small move before a drag starts, so a tap on the grip is a tap.
		useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
		useSensor(KeyboardSensor, {
			coordinateGetter: sortableKeyboardCoordinates,
		}),
	);
	const ids = items.map((item) => item.id);
	const name = (key: unknown) =>
		items.find((item) => item.id === key)?.name ?? noun;
	const place = (key: unknown) => ids.indexOf(String(key)) + 1;
	const announcements: Announcements = {
		onDragStart: ({ active }) =>
			`Picked up ${name(active.id)}, position ${place(active.id)} of ${ids.length}.`,
		onDragOver: ({ active, over }) =>
			over
				? `${name(active.id)} moved to position ${place(over.id)} of ${ids.length}.`
				: `${name(active.id)} is outside the list.`,
		onDragEnd: ({ active, over }) =>
			over
				? `${name(active.id)} dropped at position ${place(over.id)} of ${ids.length}.`
				: `${name(active.id)} put back.`,
		onDragCancel: ({ active }) =>
			`Moving cancelled. ${name(active.id)} put back.`,
	};

	function end({ active, over }: DragEndEvent) {
		if (!over || active.id === over.id) return;
		const from = ids.indexOf(String(active.id));
		const to = ids.indexOf(String(over.id));
		if (from < 0 || to < 0) return;
		onMove(arrayMove(ids, from, to));
	}

	return (
		<DndContext
			id={id}
			sensors={sensors}
			collisionDetection={closestCenter}
			modifiers={[vertical]}
			onDragEnd={end}
			accessibility={{
				announcements,
				screenReaderInstructions: {
					draggable: `To move this ${noun}, press Space, use the up and down arrow keys, then press Space again. Escape cancels.`,
				},
			}}
		>
			<SortableContext items={ids} strategy={verticalListSortingStrategy}>
				<ul className={className}>{children}</ul>
			</SortableContext>
		</DndContext>
	);
}

function SortableItem({
	id,
	name,
	noun,
	disabled,
	className,
	children,
}: {
	id: string;
	name: string;
	noun: string;
	/** Alone, it has nowhere to go. */
	disabled: boolean;
	className: string | undefined;
	children: ReactNode;
}) {
	const {
		attributes,
		listeners,
		setNodeRef,
		setActivatorNodeRef,
		transform,
		transition,
		isDragging,
	} = useSortable({ id, disabled });
	return (
		<li
			ref={setNodeRef}
			className={className}
			data-dragging={isDragging || undefined}
			style={{ transform: CSS.Translate.toString(transform), transition }}
		>
			{disabled ? null : (
				<button
					type="button"
					ref={setActivatorNodeRef}
					className={styles.grip}
					aria-label={`Move ${noun} ${name}`}
					{...attributes}
					{...listeners}
				>
					<GripIcon />
				</button>
			)}
			{children}
		</li>
	);
}

/* ---- Tiers -------------------------------------------------------------- */

/** Add a tier (tier null) or change one's name and logo size. */
function TierButton({
	eventId,
	slug,
	tier,
}: {
	eventId: string;
	slug: string;
	tier: SponsorTierRow | null;
}) {
	const [open, setOpen] = useState(false);
	const [name, setName] = useState("");
	const [size, setSize] = useState<SponsorSize>("medium");
	const [error, setError] = useState<{
		field: "name" | "size" | null;
		message: string;
	} | null>(null);
	const [pending, startTransition] = useTransition();
	const nameId = useId();
	const listId = useId();
	const sizeId = useId();
	const errorId = useId();

	function show() {
		setName(tier?.name ?? "");
		setSize(tier?.size ?? "medium");
		setError(null);
		setOpen(true);
	}

	return (
		<>
			{tier ? (
				<IconButton
					label={`Edit tier ${tier.name}`}
					tip="Edit tier"
					aria-haspopup="dialog"
					onClick={show}
				>
					<EditIcon />
				</IconButton>
			) : (
				<button
					type="button"
					className={team.add}
					aria-haspopup="dialog"
					onClick={show}
				>
					<PlusIcon />
					Add tier
				</button>
			)}
			<Popup
				open={open}
				onClose={() => setOpen(false)}
				title={tier ? "Edit tier" : "Add a tier"}
			>
				<form
					className={team.form}
					onSubmit={(e) => {
						e.preventDefault();
						setError(null);
						startTransition(async () => {
							const result = await saveSponsorTier(
								eventId,
								slug,
								tier?.id ?? null,
								{ name, size },
							);
							if (result.ok) setOpen(false);
							else setError({ field: result.field, message: result.message });
						});
					}}
				>
					<div className={dialog.field}>
						<label className={dialog.label} htmlFor={nameId}>
							Name
						</label>
						<input
							id={nameId}
							className={dialog.input}
							list={listId}
							value={name}
							maxLength={SPONSOR_TIER_NAME_MAX}
							placeholder="Gold"
							autoComplete="off"
							required
							aria-invalid={error?.field === "name" || undefined}
							aria-describedby={error ? errorId : undefined}
							onChange={(e) => setName(e.target.value)}
						/>
						<datalist id={listId}>
							{SPONSOR_TIER_SUGGESTIONS.map((suggestion) => (
								<option key={suggestion} value={suggestion} />
							))}
						</datalist>
					</div>
					<div className={dialog.field}>
						<label className={dialog.label} htmlFor={sizeId}>
							Logo size
						</label>
						<select
							id={sizeId}
							className={`${dialog.input} ${team.formSelect}`}
							value={size}
							onChange={(e) => setSize(e.target.value as SponsorSize)}
						>
							<option value="large">Large</option>
							<option value="medium">Medium</option>
							<option value="small">Small</option>
						</select>
					</div>
					{error ? (
						<p className={team.formError} id={errorId} role="alert">
							{error.message}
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
							type="submit"
							className={dialog.primary}
							disabled={pending}
							aria-busy={pending || undefined}
						>
							{pending ? "Saving…" : tier ? "Save" : "Add tier"}
						</button>
					</div>
				</form>
			</Popup>
		</>
	);
}

function RemoveTierButton({
	eventId,
	slug,
	tier,
}: {
	eventId: string;
	slug: string;
	tier: SponsorTierRow;
}) {
	const n = tier.sponsors.length;
	return (
		<ConfirmRemove
			label={`Remove tier ${tier.name}`}
			tip="Remove tier"
			title="Remove tier?"
			lead={
				n === 0
					? `${tier.name} leaves the event page.`
					: `${tier.name} and its ${n === 1 ? "sponsor" : `${n} sponsors`} leave the event page.`
			}
			onRemove={() => deleteSponsorTier(eventId, slug, tier.id)}
		/>
	);
}

/* ---- Sponsors ----------------------------------------------------------- */

/** Add a sponsor to a tier (sponsor null) or change one. */
function SponsorButton({
	eventId,
	slug,
	tiers,
	tierId,
	sponsor,
}: {
	eventId: string;
	slug: string;
	tiers: SponsorTierRow[];
	tierId: string;
	sponsor: SponsorRow | null;
}) {
	const [open, setOpen] = useState(false);
	const [name, setName] = useState("");
	const [url, setUrl] = useState("");
	const [tier, setTier] = useState(tierId);
	const [logo, setLogo] = useState<{ path: string; url: string } | null>(null);
	const [uploading, setUploading] = useState(false);
	const [sent, setSent] = useState(0);
	const [error, setError] = useState<{
		field: string | null;
		message: string;
	} | null>(null);
	const [pending, startTransition] = useTransition();
	const fileInput = useRef<HTMLInputElement>(null);
	const nameId = useId();
	const urlId = useId();
	const tierFieldId = useId();
	const logoId = useId();
	const errorId = useId();
	const tierName = tiers.find((t) => t.id === tierId)?.name ?? "";

	function show() {
		setName(sponsor?.name ?? "");
		setUrl(sponsor?.url ?? "");
		setTier(tierId);
		setLogo(
			sponsor?.logoPath && sponsor.logoUrl
				? { path: sponsor.logoPath, url: sponsor.logoUrl }
				: null,
		);
		setError(null);
		setOpen(true);
	}

	async function upload(file: File | undefined) {
		if (!file) return;
		setError(null);
		if (!ACCEPT.split(",").includes(file.type)) {
			setError({ field: "logoPath", message: "Use a JPG, PNG or WebP image." });
			return;
		}
		if (file.size > MAX_BYTES) {
			setError({ field: "logoPath", message: "Use an image under 4 MB." });
			return;
		}
		setUploading(true);
		setSent(0);
		try {
			const body = new FormData();
			body.set("kind", "sponsor");
			body.set("file", file);
			const response = await postWithProgress(
				`/api/events/${eventId}/media`,
				body,
				setSent,
			);
			const { path, url: shown, error: message } = response.json;
			if (
				!response.ok ||
				typeof path !== "string" ||
				typeof shown !== "string"
			) {
				setError({
					field: "logoPath",
					message:
						typeof message === "string"
							? message
							: "That upload did not work. Try again.",
				});
				return;
			}
			setLogo({ path, url: shown });
		} catch {
			setError({
				field: "logoPath",
				message: "You seem to be offline. Try again when you are connected.",
			});
		} finally {
			setUploading(false);
			if (fileInput.current) fileInput.current.value = "";
		}
	}

	return (
		<>
			{sponsor ? (
				<IconButton
					label={`Edit ${sponsor.name}`}
					tip="Edit"
					aria-haspopup="dialog"
					onClick={show}
				>
					<EditIcon />
				</IconButton>
			) : (
				<IconButton
					label={`Add sponsor to ${tierName}`}
					tip="Add sponsor"
					aria-haspopup="dialog"
					onClick={show}
				>
					<PlusIcon />
				</IconButton>
			)}
			<Popup
				open={open}
				onClose={() => setOpen(false)}
				title={sponsor ? "Edit sponsor" : `Add to ${tierName}`}
			>
				<form
					className={team.form}
					onSubmit={(e) => {
						e.preventDefault();
						if (uploading) return;
						setError(null);
						startTransition(async () => {
							const result = await saveSponsor(
								eventId,
								slug,
								sponsor?.id ?? null,
								{ tierId: tier, name, url, logoPath: logo?.path ?? null },
							);
							if (result.ok) setOpen(false);
							else setError({ field: result.field, message: result.message });
						});
					}}
				>
					<div className={dialog.field}>
						<span className={dialog.label} id={logoId}>
							Logo
						</span>
						<div className={styles.logoField}>
							<span className={styles.logoPreview}>
								{logo ? (
									// biome-ignore lint/performance/noImgElement: a stored logo, already sized by the server
									<img src={logo.url} alt="Logo preview" />
								) : (
									<span className={styles.logoNone}>No logo</span>
								)}
							</span>
							<div className={styles.logoTools}>
								<input
									ref={fileInput}
									type="file"
									accept={ACCEPT}
									className={team.srOnly}
									tabIndex={-1}
									aria-hidden="true"
									onChange={(e) => upload(e.target.files?.[0])}
								/>
								<button
									type="button"
									className={dialog.secondary}
									aria-describedby={logoId}
									disabled={uploading}
									onClick={() => fileInput.current?.click()}
								>
									<UploadIcon />
									{logo ? "Replace" : "Upload"}
								</button>
								{logo ? (
									<IconButton
										danger
										label="Remove logo"
										tip="Remove logo"
										disabled={uploading}
										onClick={() => setLogo(null)}
									>
										<TrashIcon />
									</IconButton>
								) : null}
							</div>
						</div>
						{uploading ? <ProgressBar share={sent} /> : null}
						<p className={team.fieldHint}>
							PNG with a clear background works best.
						</p>
					</div>
					<div className={dialog.field}>
						<label className={dialog.label} htmlFor={nameId}>
							Name
						</label>
						<input
							id={nameId}
							className={dialog.input}
							value={name}
							maxLength={SPONSOR_NAME_MAX}
							placeholder="Acme"
							autoComplete="off"
							required
							aria-invalid={error?.field === "name" || undefined}
							aria-describedby={error ? errorId : undefined}
							onChange={(e) => setName(e.target.value)}
						/>
					</div>
					<div className={dialog.field}>
						<label className={dialog.label} htmlFor={urlId}>
							Website <span className={styles.optional}>(optional)</span>
						</label>
						<input
							id={urlId}
							className={dialog.input}
							type="text"
							inputMode="url"
							value={url}
							placeholder="acme.com"
							autoComplete="off"
							autoCapitalize="off"
							spellCheck={false}
							aria-invalid={error?.field === "url" || undefined}
							aria-describedby={error ? errorId : undefined}
							onChange={(e) => setUrl(e.target.value)}
						/>
					</div>
					{tiers.length > 1 ? (
						<div className={dialog.field}>
							<label className={dialog.label} htmlFor={tierFieldId}>
								Tier
							</label>
							<select
								id={tierFieldId}
								className={`${dialog.input} ${team.formSelect}`}
								value={tier}
								onChange={(e) => setTier(e.target.value)}
							>
								{tiers.map((t) => (
									<option key={t.id} value={t.id}>
										{t.name}
									</option>
								))}
							</select>
						</div>
					) : null}
					{error ? (
						<p className={team.formError} id={errorId} role="alert">
							{error.message}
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
							type="submit"
							className={dialog.primary}
							disabled={pending || uploading}
							aria-busy={pending || undefined}
						>
							{pending ? "Saving…" : sponsor ? "Save" : "Add sponsor"}
						</button>
					</div>
				</form>
			</Popup>
		</>
	);
}

function RemoveSponsorButton({
	eventId,
	slug,
	sponsor,
}: {
	eventId: string;
	slug: string;
	sponsor: SponsorRow;
}) {
	return (
		<ConfirmRemove
			label={`Remove ${sponsor.name}`}
			tip="Remove"
			title="Remove sponsor?"
			lead={`${sponsor.name} leaves the event page.`}
			onRemove={() => deleteSponsor(eventId, slug, sponsor.id)}
		/>
	);
}

/** The bin: asks first, since it leaves the public page at once. */
function ConfirmRemove({
	label,
	tip,
	title,
	lead,
	onRemove,
}: {
	label: string;
	tip: string;
	title: string;
	lead: string;
	onRemove: () => Promise<{ ok: true } | { ok: false; message: string }>;
}) {
	const [open, setOpen] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [pending, startTransition] = useTransition();

	return (
		<>
			<IconButton
				danger
				label={label}
				tip={tip}
				tipAlign="end"
				aria-haspopup="dialog"
				onClick={() => {
					setError(null);
					setOpen(true);
				}}
			>
				<TrashIcon />
			</IconButton>
			<Popup open={open} onClose={() => setOpen(false)} title={title}>
				<p className={dialog.lead}>{lead}</p>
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
								const result = await onRemove();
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
