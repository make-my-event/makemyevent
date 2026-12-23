"use client";

import { useId, useState, useTransition } from "react";
import { saveRecapLinks } from "./actions";
import styles from "./photos.module.css";

type Links = { video: string; album: string };

/**
 * The recap video and photo album links. Saved with the button; either may
 * be left empty. Says where they show and when.
 */
export function RecapForm({
	eventId,
	saved: savedProp,
	eventUrl,
	over,
}: {
	eventId: string;
	saved: Links;
	/** The public event page. */
	eventUrl: string;
	/** Published and ended, so the event page shows them now. */
	over: boolean;
}) {
	const id = useId();
	const [saved, setSaved] = useState(savedProp);
	const [links, setLinks] = useState(savedProp);
	const [said, setSaid] = useState<{
		tone: "ok" | "error";
		text: string;
		field?: "video" | "album";
	} | null>(null);
	const [pending, start] = useTransition();
	const dirty = links.video !== saved.video || links.album !== saved.album;

	const field = (
		key: "video" | "album",
		label: string,
		hint: string,
		placeholder: string,
	) => {
		const bad = said?.tone === "error" && said.field === key;
		return (
			<div className={styles.field}>
				<label className={styles.label} htmlFor={`${id}-${key}`}>
					{label} <span className={styles.optional}>(optional)</span>
				</label>
				<input
					id={`${id}-${key}`}
					className={styles.input}
					type="url"
					inputMode="url"
					autoComplete="off"
					spellCheck={false}
					placeholder={placeholder}
					maxLength={1000}
					value={links[key]}
					aria-invalid={bad ? true : undefined}
					aria-describedby={
						bad ? `${id}-said ${id}-${key}-hint` : `${id}-${key}-hint`
					}
					onChange={(e) => {
						setLinks({ ...links, [key]: e.target.value });
						setSaid(null);
					}}
				/>
				<p className={styles.hint} id={`${id}-${key}-hint`}>
					{hint}
				</p>
			</div>
		);
	};

	return (
		<form
			className={styles.card}
			noValidate
			onSubmit={(e) => {
				e.preventDefault();
				start(async () => {
					const result = await saveRecapLinks(eventId, links);
					if (result.ok) {
						setSaved(links);
						setSaid({
							tone: "ok",
							text: over
								? "Saved. Guests see them on the event page."
								: "Saved. They show on the event page once it has ended.",
						});
					} else
						setSaid({
							tone: "error",
							text: result.message,
							...(result.field ? { field: result.field } : {}),
						});
				});
			}}
		>
			<p className={styles.intro}>
				Share where guests can watch the recap and see every photo. The links
				show on the{" "}
				<a href={eventUrl} target="_blank" rel="noreferrer">
					event page
					<span className={styles.srOnly}> (opens in a new tab)</span>
				</a>{" "}
				{over ? "now that it has ended" : "once it has ended"}, and you can use
				the album link as the thank-you email's button.
			</p>
			{field(
				"video",
				"Recap video",
				"YouTube, Vimeo, or any https link.",
				"https://youtube.com/watch?v=…",
			)}
			{field(
				"album",
				"Photo album",
				"Google Photos, Drive, Flickr, or any https link. Check it opens for anyone with the link.",
				"https://photos.app.goo.gl/…",
			)}
			<div className={styles.actions}>
				<button
					type="submit"
					className={styles.primary}
					disabled={pending || !dirty}
				>
					{pending ? "Saving…" : "Save"}
				</button>
				{dirty ? (
					<button
						type="button"
						className={styles.secondary}
						disabled={pending}
						onClick={() => {
							setLinks(saved);
							setSaid(null);
						}}
					>
						Discard
					</button>
				) : null}
			</div>
			{said ? (
				<p
					id={`${id}-said`}
					className={said.tone === "error" ? styles.error : styles.saved}
					role={said.tone === "error" ? "alert" : "status"}
				>
					{said.text}
				</p>
			) : null}
		</form>
	);
}
