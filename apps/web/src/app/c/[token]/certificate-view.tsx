"use client";

import type {
	CertificateDesign,
	CertValues,
	PassCode,
} from "@makemyevent/core";
import Link from "next/link";
import { useEffect, useState } from "react";
import { IconSwap } from "@/components/icon-swap";
import { CopyIcon, DownloadIcon, LinkIcon, TickIcon } from "@/components/icons";
import { useCopy } from "@/components/ui/use-copy";
import { jpegPdf } from "@/lib/jpeg-pdf";
import {
	canvasBlob,
	drawCertificate,
} from "../../dashboard/[event]/post-event/certificates/certificate-draw";
import {
	CertificateSheet,
	useCertFonts,
} from "../../dashboard/[event]/post-event/certificates/certificate-sheet";
import { noteCertificateView } from "./actions";
import styles from "./certificate.module.css";
import { NameFix, type NameFixState } from "./name-fix";
import { IconButton } from "@/components/ui/icon-button";

/** "Asha Rao - Participation certificate", safe as a file name anywhere. */
function fileName(name: string, certificate: string): string {
	return `${name} - ${certificate} certificate`
		.replace(/[\\/:*?"<>|]+/g, " ")
		.replace(/\p{Cc}+/gu, " ")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, 120);
}

function save(blob: Blob, name: string) {
	const href = URL.createObjectURL(blob);
	const link = document.createElement("a");
	link.href = href;
	link.download = name;
	document.body.append(link);
	link.click();
	link.remove();
	setTimeout(() => URL.revokeObjectURL(href), 10_000);
}

/** LinkedIn's own "Add to profile" form, filled in (linkedin.com/profile/add). */
function linkedInHref(input: {
	name: string;
	issuer: string;
	year: number;
	month: number;
	url: string;
	id: string;
}): string {
	const query = new URLSearchParams({
		startTask: "CERTIFICATION_NAME",
		name: input.name,
		organizationName: input.issuer,
		issueYear: String(input.year),
		issueMonth: String(input.month),
		certUrl: input.url,
		certId: input.id,
	});
	return `https://www.linkedin.com/profile/add?${query.toString()}`;
}

export function CertificateView({
	token,
	url,
	design,
	values,
	mediaBase,
	code,
	name,
	certificateId,
	certificateName,
	eventTitle,
	eventHref,
	issuer,
	issuedOn,
	issued,
	revokedOn,
	test,
	nameFix,
}: {
	token: string;
	url: string;
	design: CertificateDesign;
	values: CertValues;
	mediaBase: string;
	code: PassCode;
	name: string;
	certificateId: string;
	certificateName: string;
	eventTitle: string;
	eventHref: string | null;
	issuer: string;
	issuedOn: string;
	issued: { year: number; month: number };
	revokedOn: string | null;
	test: boolean;
	nameFix: NameFixState;
}) {
	const fontsReady = useCertFonts();
	const [making, setMaking] = useState<"pdf" | "png" | null>(null);
	const [error, setError] = useState<string | null>(null);
	const link = useCopy();
	const id = useCopy();
	const revoked = revokedOn !== null;

	useEffect(() => {
		if (!revoked && !test) void noteCertificateView(token);
	}, [token, revoked, test]);

	async function download(kind: "pdf" | "png") {
		setError(null);
		setMaking(kind);
		try {
			await document.fonts.ready;
			const canvas = await drawCertificate(design, values, mediaBase, code);
			const file = fileName(name, certificateName);
			if (kind === "png") {
				save(await canvasBlob(canvas, "image/png"), `${file}.png`);
			} else {
				const jpeg = new Uint8Array(
					await (await canvasBlob(canvas, "image/jpeg", 0.92)).arrayBuffer(),
				);
				const pdf = jpegPdf(
					jpeg,
					canvas.width,
					canvas.height,
					`${name}, ${certificateName} certificate`,
				);
				save(
					new Blob([pdf as BlobPart], { type: "application/pdf" }),
					`${file}.pdf`,
				);
			}
		} catch {
			setError(
				"The download couldn’t be made. Check your connection and try again.",
			);
		} finally {
			setMaking(null);
		}
	}

	return (
		<div className={styles.layout}>
			{test ? (
				<p className={styles.testNote} role="note">
					This is a test certificate. Only the organizer received it.
				</p>
			) : null}
			<div className={styles.stage}>
				<div
					className={styles.sheet}
					data-revoked={revoked || undefined}
					data-loading={!fontsReady || undefined}
				>
					<CertificateSheet
						design={design}
						values={values}
						mediaBase={mediaBase}
						code={code}
						label={`${certificateName} certificate for ${name}, ${eventTitle}`}
					/>
				</div>
			</div>

			<section className={styles.side} aria-labelledby="certificate-title">
				<p className={styles.kicker} data-revoked={revoked || undefined}>
					{revoked ? (
						"Revoked certificate"
					) : (
						<>
							<TickIcon />
							Verified certificate
						</>
					)}
				</p>
				<h1 className={styles.title} id="certificate-title">
					{certificateName} certificate
				</h1>
				<p className={styles.lead}>
					Awarded to <strong>{name}</strong> for{" "}
					{eventHref ? <Link href={eventHref}>{eventTitle}</Link> : eventTitle}.
				</p>

				{revoked ? (
					<p className={styles.notice} role="status">
						This certificate was revoked by {issuer} on {revokedOn}. It is no
						longer valid.
					</p>
				) : null}

				<dl className={styles.facts}>
					<div>
						<dt>Issued by</dt>
						<dd>{issuer}</dd>
					</div>
					<div>
						<dt>Issued on</dt>
						<dd>{issuedOn}</dd>
					</div>
					<div>
						<dt>Certificate ID</dt>
						<dd className={styles.idRow}>
							<output className={styles.id}>{certificateId}</output>
							<IconButton
								look="quiet"
								label="Copy certificate ID"
								tip={id.copied ? "Copied" : "Copy ID"}
								tipAlign="end"
								onClick={() => id.copy(certificateId)}
							>
								<IconSwap
									swapped={id.copied}
									from={<CopyIcon />}
									to={<TickIcon />}
								/>
							</IconButton>
						</dd>
					</div>
				</dl>

				{revoked ? null : (
					<div className={styles.actions}>
						<button
							type="button"
							className={styles.primary}
							disabled={making !== null}
							aria-busy={making === "pdf" || undefined}
							onClick={() => void download("pdf")}
						>
							<DownloadIcon />
							{making === "pdf" ? "Making the PDF…" : "Download PDF"}
						</button>
						<button
							type="button"
							className={styles.secondary}
							disabled={making !== null}
							aria-busy={making === "png" || undefined}
							onClick={() => void download("png")}
						>
							<DownloadIcon />
							{making === "png" ? "Making the image…" : "Download image"}
						</button>
						{test ? null : (
							<a
								className={styles.secondary}
								href={linkedInHref({
									name: `${certificateName} certificate, ${eventTitle}`,
									issuer,
									year: issued.year,
									month: issued.month,
									url,
									id: certificateId,
								})}
								target="_blank"
								rel="noopener noreferrer"
							>
								Add to LinkedIn
							</a>
						)}
						<button
							type="button"
							className={styles.secondary}
							onClick={() => link.copy(url)}
						>
							<IconSwap
								swapped={link.copied}
								from={<LinkIcon />}
								to={<TickIcon />}
							/>
							{link.copied ? "Link copied" : "Copy link"}
						</button>
					</div>
				)}
				{error ? (
					<p className={styles.error} role="alert">
						{error}
					</p>
				) : null}
				<span className={styles.srOnly} aria-live="polite">
					{link.copied
						? "Link copied"
						: id.copied
							? "Certificate ID copied"
							: ""}
				</span>
				{revoked || test ? null : (
					<NameFix token={token} name={name} state={nameFix} />
				)}
				{revoked ? null : (
					<p className={styles.foot}>
						Anyone with this link can see this certificate, and its QR code
						opens this page, so whoever checks it can see it is genuine.
					</p>
				)}
			</section>
		</div>
	);
}
