import { type AboutMark, type AboutNode, safeLink } from "@makemyevent/core";
import type { ReactNode } from "react";

/**
 * The About text, drawn from its stored document as React elements: never
 * HTML, so nothing in it can run. The server rebuilt the document from an
 * allowlist when it was saved (sanitizeAbout); this draws only the parts
 * that allowlist has, checks each link again, and shows an image only from
 * this site's own storage.
 *
 * Headings step down one level, so the page keeps one H1 (the title) and
 * the card's own label stays above them.
 */

const MAX_DEPTH = 12;

function marked(
	text: string,
	marks: AboutMark[] | undefined,
	key: number,
): ReactNode {
	let out: ReactNode = text;
	for (const mark of marks ?? []) {
		switch (mark.type) {
			case "bold":
				out = <strong>{out}</strong>;
				break;
			case "italic":
				out = <em>{out}</em>;
				break;
			case "underline":
				out = <u>{out}</u>;
				break;
			case "strike":
				out = <s>{out}</s>;
				break;
			case "code":
				out = <code>{out}</code>;
				break;
			case "link": {
				const href = safeLink(mark.attrs.href);
				if (href)
					out = (
						<a
							href={href}
							rel="noopener noreferrer nofollow ugc"
							target="_blank"
						>
							{out}
						</a>
					);
				break;
			}
		}
	}
	return <span key={key}>{out}</span>;
}

function draw(
	nodes: AboutNode[] | undefined,
	imagePrefix: string,
	depth: number,
): ReactNode[] {
	if (!nodes || depth > MAX_DEPTH) return [];
	// The stored document never reorders while shown, so a node's place in
	// it is a stable key.
	const out: ReactNode[] = [];
	for (const [i, node] of nodes.entries())
		out.push(drawOne(node, i, imagePrefix, depth));
	return out;
}

function drawOne(
	node: AboutNode,
	i: number,
	imagePrefix: string,
	depth: number,
): ReactNode {
	{
		const inner = () =>
			"content" in node ? draw(node.content, imagePrefix, depth + 1) : null;
		switch (node.type) {
			case "paragraph":
				return <p key={i}>{inner()}</p>;
			case "heading": {
				const level = node.attrs.level;
				if (level === 1) return <h2 key={i}>{inner()}</h2>;
				if (level === 2) return <h3 key={i}>{inner()}</h3>;
				return <h4 key={i}>{inner()}</h4>;
			}
			case "bulletList":
				return <ul key={i}>{inner()}</ul>;
			case "orderedList":
				return (
					<ol
						key={i}
						start={node.attrs.start > 1 ? node.attrs.start : undefined}
					>
						{inner()}
					</ol>
				);
			case "listItem":
				return <li key={i}>{inner()}</li>;
			case "blockquote":
				return <blockquote key={i}>{inner()}</blockquote>;
			case "codeBlock":
				return (
					<pre key={i}>
						<code>{inner()}</code>
					</pre>
				);
			case "horizontalRule":
				return <hr key={i} />;
			case "hardBreak":
				return <br key={i} />;
			case "image":
				return node.attrs.src.startsWith(imagePrefix) ? (
					// biome-ignore lint/performance/noImgElement: the organizer's own image from storage, re-encoded on upload
					<img
						key={i}
						src={node.attrs.src}
						alt={node.attrs.alt}
						loading="lazy"
						decoding="async"
					/>
				) : null;
			case "text":
				return marked(node.text, node.marks, i);
			default:
				return null;
		}
	}
}

export function AboutView({
	doc,
	imagePrefix,
}: {
	doc: AboutNode;
	/** The start of every address this event's own images have. */
	imagePrefix: string;
}) {
	return <>{draw(doc.type === "doc" ? doc.content : [], imagePrefix, 0)}</>;
}
