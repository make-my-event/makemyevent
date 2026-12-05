"use client";

import {
	handleFromName,
	ORG_CITY_MAX,
	ORG_HANDLE_MAX,
	ORG_KINDS,
	ORG_NAME_MAX,
	ORG_TAGLINE_MAX,
	orgHandle,
	orgKindLabel,
} from "@makemyevent/core";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { ErrorIcon } from "@/components/error-icon";
import { PinIcon, TickIcon, UploadIcon } from "@/components/icons";
import { useOnline } from "@/components/ui/use-online";
import { monogram } from "@/lib/initials";
import styles from "./org.module.css";

type Field =
	| "name"
	| "handle"
	| "kind"
	| "city"
	| "tagline"
	| "parentId"
	| "logo";
type Errors = Partial<Record<Field, string>>;

type Check =
	| { state: "idle" }
	| { state: "checking" }
	| { state: "available" }
	| { state: "taken" | "invalid"; message: string };

const ACCEPT = "image/jpeg,image/png,image/webp";
// As the server: the host refuses bodies over 4.5 MB.
const LOGO_MAX_BYTES = 4 * 1024 * 1024;
const TAGLINE_COUNT_FROM = ORG_TAGLINE_MAX - 40;

/**
 * The Create an Organization form and, beside it, how the public page will
 * look. Only the name is required: the address follows the name until the
 * person edits it, and is checked as they type. The check is a hint; the
 * server decides on Create.
 */
export function CreateOrgForm({
	parents,
}: {
	parents: readonly { id: string; name: string }[];
}) {
	const id = useId();
	const router = useRouter();
	const online = useOnline();
	const fieldRefs = useRef<Partial<Record<Field, HTMLElement | null>>>({});

	const [name, setName] = useState("");
	const [typedHandle, setTypedHandle] = useState<string | null>(null);
	const [kind, setKind] = useState("");
	const [city, setCity] = useState("");
	const [tagline, setTagline] = useState("");
	const [parentId, setParentId] = useState("");
	const [logo, setLogo] = useState<File | null>(null);
	const [logoUrl, setLogoUrl] = useState<string | null>(null);

	const [errors, setErrors] = useState<Errors>({});
	const [formError, setFormError] = useState<string | null>(null);
	const [pending, setPending] = useState(false);
	// Created: on the way to its page, so nothing more is sent or warned of.
	const [done, setDone] = useState(false);

	const handleTyped = typedHandle !== null;
	const handle = typedHandle ?? handleFromName(name);
	const check = useHandleCheck(handle);
	// A taken address filled in from the name is not wrong: a number is added.
	const handleWrong =
		Boolean(errors.handle) ||
		check.state === "invalid" ||
		(handleTyped && check.state === "taken");

	const dirty =
		!done &&
		Boolean(name || typedHandle || kind || city || tagline || parentId || logo);
	useEffect(() => {
		if (!dirty) return;
		const warn = (event: BeforeUnloadEvent) => event.preventDefault();
		window.addEventListener("beforeunload", warn);
		return () => window.removeEventListener("beforeunload", warn);
	}, [dirty]);

	useEffect(
		() => () => {
			if (logoUrl) URL.revokeObjectURL(logoUrl);
		},
		[logoUrl],
	);

	function clearError(field: Field) {
		setErrors((current) => {
			if (!current[field]) return current;
			const { [field]: _gone, ...rest } = current;
			return rest;
		});
	}

	function show(field: Field | null, message: string) {
		if (field) {
			setErrors({ [field]: message });
			setFormError(null);
			requestAnimationFrame(() => fieldRefs.current[field]?.focus());
		} else {
			setErrors({});
			setFormError(message);
		}
	}

	function chooseLogo(file: File | undefined) {
		clearError("logo");
		if (!file) return;
		if (!ACCEPT.split(",").includes(file.type)) {
			setErrors((current) => ({
				...current,
				logo: "Use a JPG, PNG or WebP image.",
			}));
			return;
		}
		if (file.size > LOGO_MAX_BYTES) {
			setErrors((current) => ({
				...current,
				logo: "Use an image under 4 MB.",
			}));
			return;
		}
		setLogo(file);
		setLogoUrl(URL.createObjectURL(file));
	}

	function removeLogo() {
		setLogo(null);
		setLogoUrl(null);
		clearError("logo");
	}

	async function submit(event: React.FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (pending || done) return;
		if (!name.trim()) return show("name", "Give the organization a name.");
		if (!handle)
			return show(
				"handle",
				"Type a slug in Latin letters or numbers, like kochi-design-guild.",
			);
		const shape = orgHandle.safeParse(handle);
		if (!shape.success)
			return show(
				"handle",
				shape.error.issues[0]?.message ?? "Try another slug.",
			);
		if (handleTyped && check.state === "taken")
			return show("handle", check.message);
		if (!online)
			return show(
				null,
				"You're offline. Connect to the internet, then try again.",
			);

		const body = new FormData();
		body.set("name", name);
		body.set("handle", handle);
		body.set("handleTyped", handleTyped ? "1" : "0");
		body.set("kind", kind);
		body.set("city", city);
		body.set("tagline", tagline);
		body.set("parentId", parentId);
		if (logo) body.set("logo", logo);

		setPending(true);
		setFormError(null);
		try {
			const response = await fetch("/api/organizations", {
				method: "POST",
				body,
			});
			const answer = (await response.json().catch(() => ({}))) as {
				handle?: string;
				error?: string;
				field?: Field | null;
			};
			if (response.ok && answer.handle) {
				setDone(true);
				router.push(`/${answer.handle}`);
				return;
			}
			show(
				answer.field ?? null,
				answer.error ?? "The organization couldn't be created. Try again.",
			);
		} catch {
			show(
				null,
				"Couldn't reach MakeMyEvent. Check your connection, then try again.",
			);
		} finally {
			setPending(false);
		}
	}

	const describe = (field: Field, ...more: (string | false)[]) =>
		[errors[field] && `${id}-${field}-error`, ...more]
			.filter(Boolean)
			.join(" ") || undefined;

	return (
		<div className={styles.layout}>
			<form
				className={`${styles.card} ${styles.form}`}
				onSubmit={submit}
				noValidate
				aria-busy={pending}
			>
				<div className={styles.field}>
					<label className={styles.label} htmlFor={`${id}-name`}>
						Organization name
					</label>
					<input
						ref={(node) => {
							fieldRefs.current.name = node;
						}}
						id={`${id}-name`}
						className={styles.input}
						name="name"
						value={name}
						maxLength={ORG_NAME_MAX}
						autoComplete="organization"
						placeholder="Kochi Design Guild…"
						aria-invalid={Boolean(errors.name)}
						aria-describedby={describe("name")}
						onChange={(event) => {
							setName(event.target.value);
							clearError("name");
							if (!handleTyped) clearError("handle");
						}}
						// The page's one job: start here.
						// biome-ignore lint/a11y/noAutofocus: the first and only required field on a page opened to fill it
						autoFocus
					/>
					<FieldError id={`${id}-name-error`} message={errors.name} />
				</div>

				<div className={styles.field}>
					<label className={styles.label} htmlFor={`${id}-handle`}>
						Public slug
					</label>
					<div className={styles.address} data-invalid={handleWrong}>
						<span className={styles.prefix} aria-hidden="true">
							makemyevent.org/
						</span>
						<input
							ref={(node) => {
								fieldRefs.current.handle = node;
							}}
							id={`${id}-handle`}
							className={styles.addressInput}
							name="handle"
							value={handle}
							maxLength={ORG_HANDLE_MAX}
							autoComplete="off"
							autoCapitalize="none"
							spellCheck={false}
							placeholder="kochi-design-guild"
							aria-invalid={handleWrong}
							aria-describedby={describe("handle", `${id}-handle-status`)}
							onChange={(event) => {
								// Lowercase as typed; spaces become hyphens.
								setTypedHandle(
									event.target.value.toLowerCase().replace(/\s+/g, "-"),
								);
								clearError("handle");
							}}
						/>
					</div>
					<FieldError id={`${id}-handle-error`} message={errors.handle} />
					{errors.handle ? null : (
						<HandleStatus
							id={`${id}-handle-status`}
							check={check}
							handleTyped={handleTyped}
							hasName={Boolean(name.trim())}
							handle={handle}
						/>
					)}
				</div>

				<fieldset className={styles.field}>
					<legend className={styles.label}>
						Type <span className={styles.optional}>(optional)</span>
					</legend>
					<div className={styles.kinds}>
						{ORG_KINDS.map((item) => (
							<label key={item.id} className={styles.kind}>
								<input
									className={styles.kindInput}
									type="radio"
									name="kind"
									value={item.id}
									checked={kind === item.id}
									onChange={() => setKind(item.id)}
								/>
								<span className={styles.kindName}>
									{item.label}
									<TickIcon className={styles.kindTick} />
								</span>
								<span className={styles.kindHint}>{item.hint}</span>
							</label>
						))}
					</div>
					{kind ? (
						<button
							type="button"
							className={styles.clear}
							onClick={() => setKind("")}
						>
							Clear type
						</button>
					) : null}
					<FieldError id={`${id}-kind-error`} message={errors.kind} />
				</fieldset>

				<div className={styles.pair}>
					<div className={styles.field}>
						<label className={styles.label} htmlFor={`${id}-city`}>
							Location <span className={styles.optional}>(optional)</span>
						</label>
						<input
							ref={(node) => {
								fieldRefs.current.city = node;
							}}
							id={`${id}-city`}
							className={styles.input}
							name="location"
							value={city}
							maxLength={ORG_CITY_MAX}
							// The city from a saved address. Its own section, so choosing
							// one fills only this field, not the rest of the form.
							autoComplete="section-location address-level2"
							placeholder="Kochi, or your campus…"
							aria-invalid={Boolean(errors.city)}
							aria-describedby={describe("city")}
							onChange={(event) => {
								setCity(event.target.value);
								clearError("city");
							}}
						/>
						<FieldError id={`${id}-city-error`} message={errors.city} />
					</div>

					{parents.length > 0 ? (
						<div className={styles.field}>
							<label className={styles.label} htmlFor={`${id}-parent`}>
								Part of <span className={styles.optional}>(optional)</span>
							</label>
							<select
								ref={(node) => {
									fieldRefs.current.parentId = node;
								}}
								id={`${id}-parent`}
								className={styles.select}
								name="parentId"
								value={parentId}
								aria-invalid={Boolean(errors.parentId)}
								aria-describedby={describe("parentId", `${id}-parent-help`)}
								onChange={(event) => {
									setParentId(event.target.value);
									clearError("parentId");
								}}
							>
								<option value="">None</option>
								{parents.map((parent) => (
									<option key={parent.id} value={parent.id}>
										{parent.name}
									</option>
								))}
							</select>
							<p className={styles.helper} id={`${id}-parent-help`}>
								Lists the organizations you own.
							</p>
							<FieldError
								id={`${id}-parentId-error`}
								message={errors.parentId}
							/>
						</div>
					) : null}
				</div>

				<div className={styles.field}>
					<label className={styles.label} htmlFor={`${id}-tagline`}>
						Tagline <span className={styles.optional}>(optional)</span>
					</label>
					<textarea
						ref={(node) => {
							fieldRefs.current.tagline = node;
						}}
						id={`${id}-tagline`}
						className={styles.textarea}
						name="tagline"
						value={tagline}
						rows={2}
						maxLength={ORG_TAGLINE_MAX}
						placeholder="What kind of events do you host?"
						aria-invalid={Boolean(errors.tagline)}
						aria-describedby={describe(
							"tagline",
							tagline.length >= TAGLINE_COUNT_FROM && `${id}-tagline-count`,
						)}
						onChange={(event) => {
							setTagline(event.target.value);
							clearError("tagline");
						}}
					/>
					{tagline.length >= TAGLINE_COUNT_FROM ? (
						<p className={styles.helper} id={`${id}-tagline-count`}>
							{ORG_TAGLINE_MAX - tagline.length} characters left
						</p>
					) : null}
					<FieldError id={`${id}-tagline-error`} message={errors.tagline} />
				</div>

				<div className={styles.field}>
					<span className={styles.label} id={`${id}-logo-label`}>
						Logo <span className={styles.optional}>(optional)</span>
					</span>
					<div className={styles.logoRow}>
						{logoUrl ? (
							// biome-ignore lint/performance/noImgElement: a local file before upload; next/image cannot take a blob URL
							<img className={styles.logoThumb} src={logoUrl} alt="" />
						) : null}
						<div className={styles.logoButtons}>
							<label className={styles.secondary}>
								<UploadIcon className={styles.uploadIcon} />
								{logo ? "Change logo" : "Upload logo"}
								<input
									ref={(node) => {
										fieldRefs.current.logo = node;
									}}
									className={styles.srOnly}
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
							{logo ? (
								<button
									type="button"
									className={styles.secondary}
									onClick={removeLogo}
								>
									Remove
								</button>
							) : null}
						</div>
					</div>
					<p className={styles.helper} id={`${id}-logo-help`}>
						JPG, PNG or WebP, under 4 MB. Shown square. Without one, the
						initials are used.
					</p>
					<FieldError id={`${id}-logo-error`} message={errors.logo} />
				</div>

				{formError ? (
					<p className={styles.formError} role="alert">
						<ErrorIcon />
						{formError}
					</p>
				) : null}

				<div className={styles.actions}>
					<Link className={styles.secondary} href="/dashboard">
						Cancel
					</Link>
					<button
						className={styles.primary}
						type="submit"
						disabled={pending || done}
					>
						{pending || done ? "Creating…" : "Create organization"}
					</button>
				</div>
			</form>

			<div className={styles.aside}>
				<p className={styles.previewLabel} id={`${id}-preview`}>
					Preview
				</p>
				<Preview
					labelledBy={`${id}-preview`}
					name={name.trim()}
					handle={handle}
					kind={kind}
					city={city.trim()}
					tagline={tagline.trim()}
					logoUrl={logoUrl}
				/>
			</div>
		</div>
	);
}

/** Whether the address is free, asked a moment after typing stops. */
function useHandleCheck(handle: string): Check {
	const [check, setCheck] = useState<Check>({ state: "idle" });
	useEffect(() => {
		if (!handle) {
			setCheck({ state: "idle" });
			return;
		}
		const shape = orgHandle.safeParse(handle);
		if (!shape.success) {
			setCheck({
				state: "invalid",
				message: shape.error.issues[0]?.message ?? "Try another slug.",
			});
			return;
		}
		setCheck({ state: "checking" });
		const controller = new AbortController();
		const timer = setTimeout(async () => {
			try {
				const response = await fetch(
					`/api/organizations/handle?${new URLSearchParams({ handle })}`,
					{ signal: controller.signal },
				);
				if (!response.ok) return setCheck({ state: "idle" });
				const answer = (await response.json()) as {
					available: boolean;
					reason?: "taken" | "invalid";
					message?: string;
				};
				setCheck(
					answer.available
						? { state: "available" }
						: {
								state: answer.reason ?? "taken",
								message: answer.message ?? "Try another slug.",
							},
				);
			} catch {
				// Aborted by the next keystroke, or offline: say nothing.
				if (!controller.signal.aborted) setCheck({ state: "idle" });
			}
		}, 350);
		return () => {
			controller.abort();
			clearTimeout(timer);
		};
	}, [handle]);
	return check;
}

function HandleStatus({
	id,
	check,
	handleTyped,
	hasName,
	handle,
}: {
	id: string;
	check: Check;
	handleTyped: boolean;
	hasName: boolean;
	handle: string;
}) {
	let content: React.ReactNode = null;
	let tone = "";
	if (!handle && hasName && !handleTyped)
		content =
			"Type a slug in Latin letters or numbers, like kochi-design-guild.";
	else if (check.state === "checking") content = "Checking…";
	else if (check.state === "available") {
		tone = styles.available ?? "";
		content = (
			<>
				<TickIcon />
				Available
			</>
		);
	} else if (check.state === "taken" && !handleTyped)
		content = "Taken, so a number will be added to the end. Or type your own.";
	else if (check.state === "taken" || check.state === "invalid") {
		tone = styles.taken ?? "";
		content = (
			<>
				<ErrorIcon />
				{check.message}
			</>
		);
	}
	return (
		<p className={`${styles.status} ${tone}`} id={id} aria-live="polite">
			{content}
		</p>
	);
}

export function FieldError({
	id,
	message,
}: {
	id: string;
	message?: string | undefined;
}) {
	if (!message) return null;
	return (
		<p className={styles.fieldError} id={id}>
			<ErrorIcon />
			{message}
		</p>
	);
}

/** The public page's top, as it will look: what is filled in, nothing invented. */
export function Preview({
	labelledBy,
	name,
	handle,
	kind,
	city,
	tagline,
	logoUrl,
}: {
	labelledBy: string;
	name: string;
	handle: string;
	kind: string;
	city: string;
	tagline: string;
	logoUrl: string | null;
}) {
	const kindLabel = orgKindLabel(kind);
	return (
		<section
			className={`${styles.card} ${styles.preview}`}
			aria-labelledby={labelledBy}
		>
			<div className={styles.previewTop}>
				<span className={styles.mark} aria-hidden="true">
					{logoUrl ? (
						// biome-ignore lint/performance/noImgElement: a local file before upload; next/image cannot take a blob URL
						<img src={logoUrl} alt="" />
					) : name ? (
						monogram(name)
					) : null}
				</span>
				<div className={styles.previewText}>
					<p className={styles.previewName}>
						{name || (
							<span className={styles.placeholder}>Your organization</span>
						)}
					</p>
					<p className={styles.previewAddress}>
						makemyevent.org/{handle || "your-address"}
					</p>
				</div>
			</div>
			{kindLabel || city ? (
				<p className={styles.meta}>
					{kindLabel ? <span className={styles.badge}>{kindLabel}</span> : null}
					{city ? (
						<span className={styles.place}>
							<PinIcon />
							{city}
						</span>
					) : null}
				</p>
			) : null}
			{tagline ? <p className={styles.previewTagline}>{tagline}</p> : null}
		</section>
	);
}
