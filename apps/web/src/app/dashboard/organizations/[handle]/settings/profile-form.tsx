"use client";

import {
	ORG_CITY_MAX,
	ORG_KINDS,
	ORG_NAME_MAX,
	ORG_TAGLINE_MAX,
} from "@makemyevent/core";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, useTransition } from "react";
import {
	type LinkRow,
	SocialLinksCard,
} from "@/app/dashboard/[event]/edit/social-links-card";
import { useUnsavedChanges } from "@/app/dashboard/[event]/unsaved-changes";
import { TickIcon, UploadIcon } from "@/components/icons";
import { SaveBar } from "@/components/ui/save-bar";
import { useDraft } from "@/components/ui/use-draft";
import { useOnline } from "@/components/ui/use-online";
import { FieldError, Preview } from "../../new/create-org-form";
import form from "../../new/org.module.css";
import styles from "./settings.module.css";

type Values = {
	name: string;
	kind: string;
	city: string;
	tagline: string;
	parentId: string;
	links: LinkRow[];
};

type Field =
	| "name"
	| "kind"
	| "city"
	| "tagline"
	| "parentId"
	| "logo"
	| "links";

const ACCEPT = "image/jpeg,image/png,image/webp";
const LOGO_MAX_BYTES = 4 * 1024 * 1024;
const TAGLINE_COUNT_FROM = ORG_TAGLINE_MAX - 40;

const same = (a: Values, b: Values) =>
	a.name.trim() === b.name.trim() &&
	a.kind === b.kind &&
	a.city.trim() === b.city.trim() &&
	a.tagline.trim() === b.tagline.trim() &&
	a.parentId === b.parentId &&
	a.links.length === b.links.length &&
	a.links.every(
		(link, i) =>
			link.kind === b.links[i]?.kind &&
			link.value.trim() === b.links[i]?.value.trim(),
	);

/** A new logo chosen, or the saved one taken away; null while unchanged. */
type LogoChange = { file: File; url: string } | "remove" | null;

/**
 * Profile settings: the organization's public page as it is now, every
 * field editable but the address. Edits are held until Save changes, as on
 * an event's pages; leaving with edits asks first (UnsavedChangesGuard).
 * The preview beside the form shows the page as it will look.
 */
export function ProfileForm({
	orgId,
	handle,
	parents,
	logoUrl: savedLogoUrl,
	saved: savedProp,
}: {
	orgId: string;
	handle: string;
	parents: readonly { id: string; name: string }[];
	logoUrl: string | null;
	saved: Values;
}) {
	const id = useId();
	const router = useRouter();
	const online = useOnline();
	const {
		saved,
		setSaved,
		draft,
		setDraft,
		dirty: fieldsDirty,
	} = useDraft(savedProp, same);
	const [logo, setLogo] = useState<LogoChange>(null);
	const [error, setError] = useState<{
		field: Field | null;
		message: string;
		linkIndex?: number;
	} | null>(null);
	const [pending, startTransition] = useTransition();
	const [justSaved, setJustSaved] = useState(false);
	const fieldRefs = useRef<Partial<Record<Field, HTMLElement | null>>>({});

	const dirty = fieldsDirty || logo !== null;
	const logoUrl = logo === "remove" ? null : logo ? logo.url : savedLogoUrl;

	// A chosen file's preview address is let go when it is replaced.
	useEffect(
		() => () => {
			if (logo && logo !== "remove") URL.revokeObjectURL(logo.url);
		},
		[logo],
	);

	const set = <K extends keyof Values>(key: K, value: Values[K]) => {
		setDraft((current) => ({ ...current, [key]: value }));
		setError(null);
		setJustSaved(false);
	};

	function chooseLogo(file: File | undefined) {
		setError(null);
		setJustSaved(false);
		if (!file) return;
		if (!ACCEPT.split(",").includes(file.type))
			return setError({
				field: "logo",
				message: "Use a JPG, PNG or WebP image.",
			});
		if (file.size > LOGO_MAX_BYTES)
			return setError({ field: "logo", message: "Use an image under 4 MB." });
		setLogo({ file, url: URL.createObjectURL(file) });
	}

	function fail(field: Field | null, message: string, linkIndex?: number) {
		setError({
			field,
			message,
			...(linkIndex === undefined ? {} : { linkIndex }),
		});
		if (field && field !== "links")
			requestAnimationFrame(() => fieldRefs.current[field]?.focus());
		return false;
	}

	async function save(): Promise<boolean> {
		if (!draft.name.trim())
			return fail("name", "Give the organization a name.");
		if (!online)
			return fail(
				null,
				"You're offline. Connect to the internet, then try again.",
			);

		const body = new FormData();
		body.set("name", draft.name);
		body.set("kind", draft.kind);
		body.set("city", draft.city);
		body.set("tagline", draft.tagline);
		body.set("parentId", draft.parentId);
		body.set(
			"links",
			JSON.stringify(draft.links.map(({ kind, value }) => ({ kind, value }))),
		);
		if (logo === "remove") body.set("removeLogo", "1");
		else if (logo) body.set("logo", logo.file);

		let response: Response;
		try {
			response = await fetch(`/api/organizations/${orgId}`, {
				method: "PATCH",
				body,
			});
		} catch {
			return fail(
				null,
				"Couldn't reach MakeMyEvent. Check your connection, then try again.",
			);
		}
		const answer = (await response.json().catch(() => ({}))) as {
			error?: string;
			field?: Field | null;
			linkIndex?: number;
		};
		if (!response.ok)
			return fail(
				answer.field ?? null,
				answer.error ?? "Your changes couldn't be saved. Try again.",
				answer.linkIndex,
			);

		const next = {
			...draft,
			name: draft.name.trim(),
			city: draft.city.trim(),
			tagline: draft.tagline.trim(),
		};
		setSaved(next);
		setDraft(next);
		setLogo(null);
		setError(null);
		setJustSaved(true);
		// The saved logo's address and the header's name come from the server.
		router.refresh();
		return true;
	}

	useUnsavedChanges(dirty, save);

	const describe = (field: Field, ...more: (string | false)[]) =>
		[error?.field === field && `${id}-${field}-error`, ...more]
			.filter(Boolean)
			.join(" ") || undefined;
	const errorFor = (field: Field) =>
		error?.field === field ? error.message : undefined;

	return (
		<div className={styles.profile}>
			<div className={form.layout}>
				<section
					className={`${form.card} ${form.form}`}
					aria-labelledby={`${id}-title`}
				>
					<h2 className={styles.sectionTitle} id={`${id}-title`}>
						Profile
					</h2>

					<div className={form.field}>
						<label className={form.label} htmlFor={`${id}-name`}>
							Organization name
						</label>
						<input
							ref={(node) => {
								fieldRefs.current.name = node;
							}}
							id={`${id}-name`}
							className={form.input}
							value={draft.name}
							maxLength={ORG_NAME_MAX}
							autoComplete="organization"
							aria-invalid={Boolean(errorFor("name"))}
							aria-describedby={describe("name")}
							onChange={(event) => set("name", event.target.value)}
						/>
						<FieldError id={`${id}-name-error`} message={errorFor("name")} />
					</div>

					<div className={form.field}>
						<label className={form.label} htmlFor={`${id}-slug`}>
							Public slug
						</label>
						<input
							id={`${id}-slug`}
							className={styles.fixedAddress}
							value={`makemyevent.org/${handle}`}
							readOnly
							aria-describedby={`${id}-slug-help`}
						/>
						<p className={form.helper} id={`${id}-slug-help`}>
							Fixed once created, so links to the page keep working.
						</p>
					</div>

					<fieldset className={form.field}>
						<legend className={form.label}>
							Type <span className={form.optional}>(optional)</span>
						</legend>
						<div className={form.kinds}>
							{ORG_KINDS.map((item) => (
								<label key={item.id} className={form.kind}>
									<input
										className={form.kindInput}
										type="radio"
										name={`${id}-kind`}
										value={item.id}
										checked={draft.kind === item.id}
										onChange={() => set("kind", item.id)}
									/>
									<span className={form.kindName}>
										{item.label}
										<TickIcon className={form.kindTick} />
									</span>
									<span className={form.kindHint}>{item.hint}</span>
								</label>
							))}
						</div>
						{draft.kind ? (
							<button
								type="button"
								className={form.clear}
								onClick={() => set("kind", "")}
							>
								Clear type
							</button>
						) : null}
						<FieldError id={`${id}-kind-error`} message={errorFor("kind")} />
					</fieldset>

					<div className={form.pair}>
						<div className={form.field}>
							<label className={form.label} htmlFor={`${id}-city`}>
								Location <span className={form.optional}>(optional)</span>
							</label>
							<input
								ref={(node) => {
									fieldRefs.current.city = node;
								}}
								id={`${id}-city`}
								className={form.input}
								value={draft.city}
								maxLength={ORG_CITY_MAX}
								// The city from a saved address. Its own section, so choosing
								// one fills only this field, not the rest of the form.
								autoComplete="section-location address-level2"
								placeholder="Kochi, or your campus…"
								aria-invalid={Boolean(errorFor("city"))}
								aria-describedby={describe("city")}
								onChange={(event) => set("city", event.target.value)}
							/>
							<FieldError id={`${id}-city-error`} message={errorFor("city")} />
						</div>

						{parents.length > 0 || draft.parentId ? (
							<div className={form.field}>
								<label className={form.label} htmlFor={`${id}-parent`}>
									Part of <span className={form.optional}>(optional)</span>
								</label>
								<select
									ref={(node) => {
										fieldRefs.current.parentId = node;
									}}
									id={`${id}-parent`}
									className={form.select}
									value={draft.parentId}
									aria-invalid={Boolean(errorFor("parentId"))}
									aria-describedby={describe("parentId", `${id}-parent-help`)}
									onChange={(event) => set("parentId", event.target.value)}
								>
									<option value="">None</option>
									{parents.map((parent) => (
										<option key={parent.id} value={parent.id}>
											{parent.name}
										</option>
									))}
								</select>
								<p className={form.helper} id={`${id}-parent-help`}>
									Lists the other organizations you own.
								</p>
								<FieldError
									id={`${id}-parentId-error`}
									message={errorFor("parentId")}
								/>
							</div>
						) : null}
					</div>

					<div className={form.field}>
						<label className={form.label} htmlFor={`${id}-tagline`}>
							Tagline <span className={form.optional}>(optional)</span>
						</label>
						<textarea
							ref={(node) => {
								fieldRefs.current.tagline = node;
							}}
							id={`${id}-tagline`}
							className={form.textarea}
							value={draft.tagline}
							rows={2}
							maxLength={ORG_TAGLINE_MAX}
							placeholder="What kind of events do you host?"
							aria-invalid={Boolean(errorFor("tagline"))}
							aria-describedby={describe(
								"tagline",
								draft.tagline.length >= TAGLINE_COUNT_FROM &&
									`${id}-tagline-count`,
							)}
							onChange={(event) => set("tagline", event.target.value)}
						/>
						{draft.tagline.length >= TAGLINE_COUNT_FROM ? (
							<p className={form.helper} id={`${id}-tagline-count`}>
								{ORG_TAGLINE_MAX - draft.tagline.length} characters left
							</p>
						) : null}
						<FieldError
							id={`${id}-tagline-error`}
							message={errorFor("tagline")}
						/>
					</div>

					<div className={form.field}>
						<span className={form.label} id={`${id}-logo-label`}>
							Logo <span className={form.optional}>(optional)</span>
						</span>
						<div className={form.logoRow}>
							{logoUrl ? (
								// biome-ignore lint/performance/noImgElement: a local file before upload, or the stored one; next/image cannot take a blob URL
								<img className={form.logoThumb} src={logoUrl} alt="" />
							) : null}
							<div className={form.logoButtons}>
								<label className={form.secondary}>
									<UploadIcon className={form.uploadIcon} />
									{logoUrl ? "Change logo" : "Upload logo"}
									<input
										ref={(node) => {
											fieldRefs.current.logo = node;
										}}
										className={form.srOnly}
										type="file"
										accept={ACCEPT}
										aria-labelledby={`${id}-logo-label`}
										aria-describedby={describe("logo", `${id}-logo-help`)}
										onChange={(event) => {
											chooseLogo(event.target.files?.[0]);
											event.target.value = "";
										}}
									/>
								</label>
								{logoUrl ? (
									<button
										type="button"
										className={form.secondary}
										onClick={() => {
											setLogo(savedLogoUrl ? "remove" : null);
											setJustSaved(false);
										}}
									>
										Remove
									</button>
								) : logo === "remove" ? (
									<button
										type="button"
										className={form.secondary}
										onClick={() => setLogo(null)}
									>
										Keep current logo
									</button>
								) : null}
							</div>
						</div>
						<p className={form.helper} id={`${id}-logo-help`}>
							JPG, PNG or WebP, under 4 MB. Shown square. Without one, the
							initials are used.
						</p>
						<FieldError id={`${id}-logo-error`} message={errorFor("logo")} />
					</div>
				</section>

				<div className={form.aside}>
					<p className={form.previewLabel} id={`${id}-preview`}>
						Preview
					</p>
					<Preview
						labelledBy={`${id}-preview`}
						name={draft.name.trim()}
						handle={handle}
						kind={draft.kind}
						city={draft.city.trim()}
						tagline={draft.tagline.trim()}
						logoUrl={logoUrl}
					/>
				</div>
			</div>

			<SocialLinksCard
				value={draft.links}
				onChange={(links) => set("links", links)}
				lead="On your organization's page, in this order"
				emptyText="No links yet. Visitors will see them on your organization's page, in the order you set here."
				error={
					error?.field === "links"
						? { index: error.linkIndex ?? null, message: error.message }
						: null
				}
			/>

			{dirty || justSaved || (error && error.field === null) ? (
				<SaveBar
					message={
						error && error.field === null
							? { tone: "error", text: error.message }
							: dirty
								? { tone: "plain", text: "You have unsaved changes" }
								: { tone: "saved" }
					}
					dirty={dirty}
					pending={pending}
					onDiscard={() => {
						setDraft(saved);
						setLogo(null);
						setError(null);
					}}
					onSave={() => startTransition(async () => void (await save()))}
				/>
			) : null}
		</div>
	);
}
