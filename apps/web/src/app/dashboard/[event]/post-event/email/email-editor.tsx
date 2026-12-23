"use client";

import {
	MAIL_FIELD_LABELS,
	MAIL_FIELDS,
	type MailField,
	type MailValues,
	type PostEmailContent,
	type PostEmailKind,
	mailUrl,
	POST_EMAIL_BUTTON_LABEL_MAX,
	POST_EMAIL_HEADING_MAX,
	POST_EMAIL_SIGNOFF_MAX,
	POST_EMAIL_SUBJECT_MAX,
	postEmailContent,
	postEmailSubject,
	FEEDBACK_LABELS,
	RATING_NOTE,
	ratingQuestion,
} from "@makemyevent/core";
import { Extension, Node, mergeAttributes } from "@tiptap/core";
import { CharacterCount, Placeholder } from "@tiptap/extensions";
import {
	type Editor,
	EditorContent,
	useEditor,
	useEditorState,
} from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { useRouter } from "next/navigation";
import { useCallback, useId, useRef, useState, useTransition } from "react";
import { LinkIcon, PhoneIcon, PlusIcon, UndoIcon } from "@/components/icons";
import { SaveBar, type SaveMessage } from "@/components/ui/save-bar";
import dialog from "../../../create-event.module.css";
import { Popup } from "../../../popup";
import { useUnsavedChanges } from "../../unsaved-changes";
import { savePostEventEmail } from "./actions";
import { RatingSwitch } from "./rating-switch";
import { type SendingInfo, SendingPanel } from "./sending-panel";
import styles from "./email-editor.module.css";
import {
	type Doc,
	docToLine,
	docToParagraphs,
	lineToDoc,
	paragraphsToDoc,
} from "./rich-text";

export type EmailDraft = { subject: string; content: PostEmailContent };

const isMac =
	typeof navigator !== "undefined" &&
	/Mac|iPhone|iPad/.test(navigator.platform);
const mod = isMac ? "⌘" : "Ctrl";

/**
 * A fill-in, drawn as a chip with its name ("Guest name") and kept as
 * {guest_name}. One piece: the cursor goes round it, Backspace takes it
 * whole. Inline, so it can be bold or inside a link like the words around.
 */
const FillIn = Node.create({
	name: "fillIn",
	group: "inline",
	inline: true,
	atom: true,
	selectable: true,
	addAttributes() {
		return {
			field: {
				default: "guest_name",
				parseHTML: (el) => el.getAttribute("data-fill"),
				renderHTML: (attrs) => ({ "data-fill": attrs.field }),
			},
		};
	},
	parseHTML() {
		return [{ tag: "span[data-fill]" }];
	},
	renderHTML({ node, HTMLAttributes }) {
		const field = node.attrs.field as MailField;
		return [
			"span",
			mergeAttributes(HTMLAttributes, {
				class: styles.chip,
				contenteditable: "false",
			}),
			MAIL_FIELD_LABELS[field] ?? field,
		];
	},
	renderText({ node }) {
		return `{${node.attrs.field as string}}`;
	},
});

/** A document of one paragraph, for the heading and the sign-off. */
const OneLine = Node.create({
	name: "doc",
	topNode: true,
	content: "paragraph",
});

/** Enter does nothing in a one-line field. */
const NoEnter = Extension.create({
	name: "noEnter",
	addKeyboardShortcuts() {
		return {
			Enter: () => true,
			"Shift-Enter": () => true,
			"Mod-Enter": () => true,
		};
	},
});

const NONE = {
	blockquote: false,
	bulletList: false,
	code: false,
	codeBlock: false,
	heading: false,
	horizontalRule: false,
	italic: false,
	listItem: false,
	listKeymap: false,
	orderedList: false,
	strike: false,
	underline: false,
	trailingNode: false,
	dropcursor: false,
	gapcursor: false,
} as const;

function useLineEditor(
	text: string,
	label: string,
	placeholder: string,
	limit: number,
	onChange: (text: string) => void,
	onFocus: (editor: Editor) => void,
	extraClass = "",
) {
	return useEditor({
		immediatelyRender: false,
		extensions: [
			StarterKit.configure({
				...NONE,
				document: false,
				bold: false,
				hardBreak: false,
				link: false,
			}),
			OneLine,
			NoEnter,
			FillIn,
			Placeholder.configure({ placeholder }),
			CharacterCount.configure({ limit }),
		],
		content: lineToDoc(text),
		editorProps: {
			attributes: {
				class: `${styles.editable} ${styles.line} ${extraClass}`,
				role: "textbox",
				"aria-label": label,
			},
		},
		onUpdate: ({ editor }) => onChange(docToLine(editor.getJSON() as Doc)),
		onFocus: ({ editor }) => onFocus(editor),
	});
}

/**
 * The thank-you or sorry email, edited inside the email itself: the heading,
 * message and sign-off are typed where they appear, fill-ins are chips, and
 * the button is set in a small popup. Fonts, colours and layout are fixed,
 * as in the email that goes out. Desktop and Phone show it at both widths.
 * Saving keeps the words; it never sends or turns the email on.
 *
 *   ┌ [B] [Link]                       [Desktop | Phone] ┐ ┌ Fill-ins ──┐
 *   │ Subject  Thanks for coming to [Event name]          │ │ Guest name │
 *   │ ┌───────────────────────────────────────────────┐   │ │ Event name │
 *   │ │ [logo]                                        │   │ │ …          │
 *   │ │ Thanks for coming, [Guest name]!              │   │ ├────────────┤
 *   │ │ It was great to have you at …                 │   │ │ Reset      │
 *   │ │ [ + Add a button ]                            │   │ └────────────┘
 *   │ │ Team [Hosted by]                              │   │
 *   │ └───────────────────────────────────────────────┘   │
 */
export default function EmailEditor({
	eventId,
	kind,
	saved: savedProp,
	defaults,
	eventTitle,
	logoUrl,
	from,
	sample,
	sending,
	askRating: askRatingProp,
	recapLinks,
}: {
	eventId: string;
	kind: PostEmailKind;
	saved: EmailDraft;
	/** The ready-made words, for Reset. */
	defaults: EmailDraft;
	eventTitle: string;
	logoUrl: string | null;
	/** Who it comes from, as the inbox shows it. */
	from: string;
	/** A guest's values, shown on hover over a fill-in. */
	sample: MailValues;
	/** When it goes and who got it. */
	sending: SendingInfo;
	/** The thank-you's rating switch; null for an email without one. */
	askRating: boolean | null;
	/** Post Event → Photos and recap's links, offered for the button. */
	recapLinks: { label: string; url: string }[];
}) {
	const [askRating, setAskRatingOn] = useState(askRatingProp);
	const router = useRouter();
	const subjectId = useId();
	const [saved, setSaved] = useState(savedProp);
	const [draft, setDraft] = useState(savedProp);
	const [message, setMessage] = useState<SaveMessage>({
		tone: "plain",
		text: "",
	});
	const [pending, startTransition] = useTransition();
	const [width, setWidth] = useState<"desktop" | "phone">("desktop");
	const [linkOpen, setLinkOpen] = useState(false);
	const [buttonOpen, setButtonOpen] = useState(false);
	const dirty = JSON.stringify(draft) !== JSON.stringify(saved);

	// Where a fill-in goes: the field last in focus.
	const target = useRef<Editor | null>(null);
	const focusEditor = useCallback((editor: Editor) => {
		target.current = editor;
	}, []);

	const setContent = useCallback(
		(change: Partial<PostEmailContent>) =>
			setDraft((d) => ({ ...d, content: { ...d.content, ...change } })),
		[],
	);

	const subject = useLineEditor(
		savedProp.subject,
		"Subject",
		"Add a subject",
		POST_EMAIL_SUBJECT_MAX,
		(text) => setDraft((d) => ({ ...d, subject: text })),
		focusEditor,
		styles.subject,
	);
	const heading = useLineEditor(
		savedProp.content.heading,
		"Heading",
		"Add a heading",
		POST_EMAIL_HEADING_MAX,
		(text) => setContent({ heading: text }),
		focusEditor,
	);
	const signoff = useLineEditor(
		savedProp.content.signoff,
		"Sign-off",
		"Add a sign-off",
		POST_EMAIL_SIGNOFF_MAX,
		(text) => setContent({ signoff: text }),
		focusEditor,
	);
	const body = useEditor({
		immediatelyRender: false,
		extensions: [
			StarterKit.configure({
				...NONE,
				link: {
					openOnClick: false,
					autolink: true,
					defaultProtocol: "https",
					// The server's own rule, so a link it would refuse never appears.
					isAllowedUri: (url) => mailUrl.safeParse(url).success,
				},
			}),
			FillIn,
			Placeholder.configure({ placeholder: "Write your message" }),
		],
		content: paragraphsToDoc(savedProp.content.paragraphs),
		editorProps: {
			attributes: {
				class: `${styles.editable} ${styles.message}`,
				role: "textbox",
				"aria-multiline": "true",
				"aria-label": "Message",
			},
		},
		onUpdate: ({ editor }) =>
			setContent({ paragraphs: docToParagraphs(editor.getJSON() as Doc) }),
		onFocus: ({ editor }) => {
			target.current = editor;
		},
	});
	const tools = useEditorState({
		editor: body,
		selector: ({ editor }) =>
			editor
				? {
						focused: editor.isFocused,
						bold: editor.isActive("bold"),
						link: editor.isActive("link"),
						href: (editor.getAttributes("link").href as string) ?? "",
					}
				: null,
	});

	/** Puts every field back to `next`, as after Discard or Reset. */
	function show(next: EmailDraft) {
		setDraft(next);
		subject?.commands.setContent(lineToDoc(next.subject), {
			emitUpdate: false,
		});
		heading?.commands.setContent(lineToDoc(next.content.heading), {
			emitUpdate: false,
		});
		signoff?.commands.setContent(lineToDoc(next.content.signoff), {
			emitUpdate: false,
		});
		body?.commands.setContent(paragraphsToDoc(next.content.paragraphs), {
			emitUpdate: false,
		});
	}

	function insertFillIn(field: MailField) {
		const at = target.current ?? body;
		at?.chain()
			.focus()
			.insertContent({ type: "fillIn", attrs: { field } })
			.run();
	}

	/** The first thing wrong, said plainly, before asking the server. */
	function check(d: EmailDraft): string | null {
		const subject = postEmailSubject.safeParse(d.subject);
		if (!subject.success)
			return `Subject: ${subject.error.issues[0]?.message ?? "check it"}`;
		const content = postEmailContent.safeParse(d.content);
		if (!content.success) {
			const issue = content.error.issues[0];
			const part =
				issue?.path[0] === "heading"
					? "Heading"
					: issue?.path[0] === "signoff"
						? "Sign-off"
						: issue?.path[0] === "button"
							? "Button"
							: "Message";
			return `${part}: ${issue?.message ?? "check it"}`;
		}
		return null;
	}

	async function save(): Promise<boolean> {
		const wrong = check(draft);
		if (wrong) {
			setMessage({ tone: "error", text: wrong });
			return false;
		}
		const result = await savePostEventEmail(eventId, { kind, ...draft });
		if (!result.ok) {
			setMessage({ tone: "error", text: result.message });
			return false;
		}
		setSaved(draft);
		setMessage({ tone: "saved" });
		router.refresh();
		return true;
	}
	useUnsavedChanges(dirty, save);

	const button = draft.content.button;
	const isDefault = JSON.stringify(draft) === JSON.stringify(defaults);

	return (
		<div className={styles.layout}>
			<section className={styles.main} aria-label="The email">
				<div className={styles.toolbar} role="toolbar" aria-label="Message">
					<div className={styles.tools}>
						<button
							type="button"
							className={styles.tool}
							aria-label="Bold"
							aria-pressed={tools?.bold ?? false}
							title={`Bold (${mod}+B)`}
							disabled={!tools?.focused}
							onMouseDown={(e) => e.preventDefault()}
							onClick={() => body?.chain().focus().toggleBold().run()}
						>
							<b>B</b>
						</button>
						<button
							type="button"
							className={styles.tool}
							aria-label={tools?.link ? "Edit link" : "Add a link"}
							aria-haspopup="dialog"
							title={tools?.link ? "Edit link" : "Add a link"}
							disabled={!tools?.focused}
							onMouseDown={(e) => e.preventDefault()}
							onClick={() => setLinkOpen(true)}
						>
							<LinkIcon />
						</button>
						<span className={styles.toolHint}>
							Select words in the message to make them bold or a link.
						</span>
					</div>
					<fieldset className={styles.widths}>
						<legend className={styles.srOnly}>Show the email as on</legend>
						{(["desktop", "phone"] as const).map((w) => (
							<button
								key={w}
								type="button"
								className={styles.width}
								aria-pressed={width === w}
								onClick={() => setWidth(w)}
							>
								{w === "phone" ? <PhoneIcon /> : null}
								{w === "desktop" ? "Desktop" : "Phone"}
							</button>
						))}
					</fieldset>
				</div>

				<div className={styles.inbox}>
					<p className={styles.from}>
						<span className={styles.fromLabel}>From</span> {from}
					</p>
					<div className={styles.subjectRow}>
						<span className={styles.fromLabel} aria-hidden="true">
							Subject
						</span>
						<EditorContent editor={subject} className={styles.subjectField} />
					</div>
				</div>

				<div className={styles.stage} data-width={width}>
					<article className={styles.email}>
						{logoUrl ? (
							// biome-ignore lint/performance/noImgElement: the event's own uploaded logo, as the email shows it
							<img
								className={styles.logo}
								src={logoUrl}
								alt=""
								width={48}
								height={48}
							/>
						) : null}
						<p className={styles.eventName}>{eventTitle}</p>
						<div className={styles.block} data-block="Heading">
							<EditorContent editor={heading} className={styles.heading} />
						</div>
						<div className={styles.block} data-block="Message">
							<EditorContent editor={body} />
						</div>
						<div className={styles.block} data-block="Button">
							{button ? (
								<button
									type="button"
									className={styles.mailButton}
									aria-haspopup="dialog"
									title="Edit the button"
									onClick={() => setButtonOpen(true)}
								>
									{button.label}
								</button>
							) : (
								<button
									type="button"
									className={styles.addButton}
									aria-haspopup="dialog"
									onClick={() => setButtonOpen(true)}
								>
									<PlusIcon />
									Add a button (optional)
								</button>
							)}
						</div>
						<div className={styles.block} data-block="Sign-off">
							<EditorContent editor={signoff} />
						</div>
						{askRating ? <RatingPreview eventTitle={eventTitle} /> : null}
						<footer className={styles.footer}>
							<p>Reply to this email to reach the organizer.</p>
							<p>
								Don&apos;t want emails like this from {eventTitle}?{" "}
								<span className={styles.fakeLink}>Unsubscribe</span>
							</p>
						</footer>
					</article>
				</div>
			</section>

			<aside className={styles.side} aria-label="Sending and fill-ins">
				<section className={styles.panel}>
					<SendingPanel
						eventId={eventId}
						kind={kind}
						draft={draft}
						dirty={dirty}
						info={sending}
					/>
				</section>
				{askRating !== null ? (
					<RatingSwitch
						eventId={eventId}
						on={askRating}
						onChange={setAskRatingOn}
						sent={sending.firstSentAt !== null}
					/>
				) : null}
				<section className={styles.panel} aria-labelledby={`${subjectId}-fill`}>
					<h3 className={styles.panelTitle} id={`${subjectId}-fill`}>
						Fill-ins
					</h3>
					<p className={styles.note}>
						Each guest sees their own. Click one to add it where you are typing.
					</p>
					<ul className={styles.fillIns}>
						{MAIL_FIELDS.map((field) => (
							<li key={field}>
								<button
									type="button"
									className={styles.fillIn}
									// Keeps the cursor where it was in the email.
									onMouseDown={(e) => e.preventDefault()}
									onClick={() => insertFillIn(field)}
								>
									<span className={styles.chip}>
										{MAIL_FIELD_LABELS[field]}
									</span>
									<span className={styles.sample}>{sample[field]}</span>
								</button>
							</li>
						))}
					</ul>
				</section>
				<section className={styles.panel}>
					<p className={styles.note}>
						Keep it about this event: thanks, photos, a recap or a feedback
						form. No promotions or ads.
					</p>
					<button
						type="button"
						className={styles.reset}
						disabled={isDefault}
						onClick={() => {
							show(defaults);
							setMessage({
								tone: "plain",
								text: "The ready-made words are back. Save to keep them.",
							});
						}}
					>
						<UndoIcon />
						Use the ready-made words
					</button>
				</section>
			</aside>

			{dirty || message.tone !== "plain" || message.text !== "" ? (
				<SaveBar
					className={styles.saveBar}
					message={message}
					dirty={dirty}
					pending={pending}
					onDiscard={() => {
						show(saved);
						setMessage({ tone: "plain", text: "" });
					}}
					onSave={() => startTransition(async () => void (await save()))}
				/>
			) : null}

			<LinkPopup
				open={linkOpen}
				initial={tools?.href ?? ""}
				hasLink={tools?.link ?? false}
				onClose={() => setLinkOpen(false)}
				onApply={(href) => {
					body?.chain().focus().extendMarkRange("link").setLink({ href }).run();
					setLinkOpen(false);
				}}
				onRemove={() => {
					body?.chain().focus().extendMarkRange("link").unsetLink().run();
					setLinkOpen(false);
				}}
			/>
			<ButtonPopup
				open={buttonOpen}
				initial={button}
				recapLinks={recapLinks}
				onClose={() => setButtonOpen(false)}
				onApply={(next) => {
					setContent({ button: next });
					setButtonOpen(false);
				}}
			/>
		</div>
	);
}

/** A typed address as https, or null when it can't be one. */
function asHttps(typed: string): string | null {
	const t = typed.trim();
	const candidate = /^[a-z][a-z0-9+.-]*:/i.test(t) ? t : `https://${t}`;
	return mailUrl.safeParse(candidate).success ? candidate : null;
}

function LinkPopup({
	open,
	initial,
	hasLink,
	onClose,
	onApply,
	onRemove,
}: {
	open: boolean;
	initial: string;
	hasLink: boolean;
	onClose: () => void;
	onApply: (href: string) => void;
	onRemove: () => void;
}) {
	const id = useId();
	const [value, setValue] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [seen, setSeen] = useState(false);
	if (open && !seen) {
		setSeen(true);
		setValue(initial);
		setError(null);
	}
	if (!open && seen) setSeen(false);

	return (
		<Popup
			open={open}
			onClose={onClose}
			title={hasLink ? "Edit link" : "Add a link"}
		>
			<form
				className={styles.popupForm}
				noValidate
				onSubmit={(e) => {
					e.preventDefault();
					const href = asHttps(value);
					if (!href) {
						setError("Use a full web address starting with https://");
						return;
					}
					onApply(href);
				}}
			>
				<div className={dialog.field}>
					<label className={dialog.label} htmlFor={id}>
						Web address
					</label>
					<input
						id={id}
						className={dialog.input}
						value={value}
						onChange={(e) => setValue(e.target.value)}
						placeholder="https://example.com"
						inputMode="url"
						autoComplete="off"
						spellCheck={false}
						aria-invalid={error ? true : undefined}
						aria-describedby={error ? `${id}-error` : undefined}
					/>
					{error ? (
						<p className={styles.error} id={`${id}-error`} role="alert">
							{error}
						</p>
					) : null}
				</div>
				<div className={dialog.actions}>
					{hasLink ? (
						<button
							type="button"
							className={`${dialog.secondary} ${dialog.discard}`}
							onClick={onRemove}
						>
							Remove link
						</button>
					) : null}
					<button type="submit" className={dialog.primary}>
						{hasLink ? "Save link" : "Add link"}
					</button>
				</div>
			</form>
		</Popup>
	);
}

function ButtonPopup({
	open,
	initial,
	recapLinks,
	onClose,
	onApply,
}: {
	open: boolean;
	initial: { label: string; url: string } | null;
	/** Photos and recap's links: one click fills both boxes. */
	recapLinks: { label: string; url: string }[];
	onClose: () => void;
	onApply: (button: { label: string; url: string } | null) => void;
}) {
	const id = useId();
	const [label, setLabel] = useState("");
	const [url, setUrl] = useState("");
	const [error, setError] = useState<{
		field: "label" | "url";
		text: string;
	} | null>(null);
	const [seen, setSeen] = useState(false);
	if (open && !seen) {
		setSeen(true);
		setLabel(initial?.label ?? "");
		setUrl(initial?.url ?? "");
		setError(null);
	}
	if (!open && seen) setSeen(false);

	return (
		<Popup
			open={open}
			onClose={onClose}
			title={initial ? "Edit the button" : "Add a button"}
		>
			<form
				className={styles.popupForm}
				noValidate
				onSubmit={(e) => {
					e.preventDefault();
					const text = label.trim();
					if (!text) {
						setError({ field: "label", text: "Give the button a label." });
						return;
					}
					const href = asHttps(url);
					if (!href) {
						setError({
							field: "url",
							text: "Use a full web address starting with https://",
						});
						return;
					}
					onApply({ label: text, url: href });
				}}
			>
				<p className={styles.note}>
					One button under the message, for example to the photos or a feedback
					form.
				</p>
				{recapLinks.length > 0 ? (
					<div className={styles.quickLinks}>
						<span className={styles.note}>From Photos and recap:</span>
						{recapLinks.map((link) => (
							<button
								key={link.url}
								type="button"
								className={styles.quickLink}
								aria-pressed={url === link.url}
								onClick={() => {
									setLabel(link.label);
									setUrl(link.url);
									setError(null);
								}}
							>
								{link.label}
							</button>
						))}
					</div>
				) : null}
				<div className={dialog.field}>
					<label className={dialog.label} htmlFor={`${id}-label`}>
						Label
					</label>
					<input
						id={`${id}-label`}
						className={dialog.input}
						value={label}
						maxLength={POST_EMAIL_BUTTON_LABEL_MAX}
						onChange={(e) => setLabel(e.target.value)}
						placeholder="See the photos"
						autoComplete="off"
						aria-invalid={error?.field === "label" ? true : undefined}
						aria-describedby={
							error?.field === "label" ? `${id}-error` : undefined
						}
					/>
				</div>
				<div className={dialog.field}>
					<label className={dialog.label} htmlFor={`${id}-url`}>
						Web address
					</label>
					<input
						id={`${id}-url`}
						className={dialog.input}
						value={url}
						onChange={(e) => setUrl(e.target.value)}
						placeholder="https://"
						inputMode="url"
						autoComplete="off"
						spellCheck={false}
						aria-invalid={error?.field === "url" ? true : undefined}
						aria-describedby={
							error?.field === "url" ? `${id}-error` : undefined
						}
					/>
				</div>
				{error ? (
					<p className={styles.error} id={`${id}-error`} role="alert">
						{error.text}
					</p>
				) : null}
				<div className={dialog.actions}>
					{initial ? (
						<button
							type="button"
							className={`${dialog.secondary} ${dialog.discard}`}
							onClick={() => onApply(null)}
						>
							Remove button
						</button>
					) : null}
					<button type="submit" className={dialog.primary}>
						{initial ? "Save button" : "Add button"}
					</button>
				</div>
			</form>
		</Popup>
	);
}

/**
 * The rating question as guests see it under the message: fixed words, so
 * it is shown, not edited. Its numbers are links only in the real email.
 */
function RatingPreview({ eventTitle }: { eventTitle: string }) {
	return (
		<div className={styles.rating}>
			<p className={styles.ratingHead}>
				{ratingQuestion(eventTitle)}
				<span className={styles.fixedTag}>Fixed words</span>
			</p>
			<div className={styles.ratingScale} aria-hidden="true">
				{FEEDBACK_LABELS.map((label, i) => (
					<span key={label} className={styles.ratingBox}>
						<span className={styles.ratingNumber}>{i + 1}</span>
						{label}
					</span>
				))}
			</div>
			<p className={styles.ratingNote}>{RATING_NOTE}</p>
		</div>
	);
}
