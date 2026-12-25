import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { SiteHeader } from "@/components/site-header";
import { readCertificate } from "@/lib/certificate-token";
import { issuedDesign, issuedOn, printedOf } from "@/lib/certificates";
import { asUser, asVisitor } from "@/lib/db";
import { env } from "@/lib/env";
import { mediaBase } from "@/lib/pass";
import { masterKey } from "@/lib/pass-token";
import { qrModules } from "@/lib/qr";
import { limited } from "@/lib/rate-limit";
import { getCurrentUser } from "@/lib/supabase/identity";
import styles from "./certificate.module.css";
import { CertificateView } from "./certificate-view";
import type { NameFixState } from "./name-fix";

export const metadata: Metadata = {
	title: "Certificate",
	robots: { index: false, follow: false },
	referrer: "no-referrer",
};

type Props = { params: Promise<{ token: string }> };

type NameFixLatest = NonNullable<
	Extract<NameFixState, { kind: "owner" }>["latest"]
>;

/** What app.certificate_view returns (the certificate_issues migration). */
type Row = {
	code: string;
	name: string;
	design: unknown;
	printed: unknown;
	issued_at: Date;
	revoked_at: Date | null;
	is_test: boolean;
	certificate_name: string;
	event_title: string;
	event_slug: string;
	event_status: string;
	time_zone: string | null;
	issuer: string | null;
};

/**
 * A guest's certificate, from the signed link in their email: the
 * certificate as it was issued, who issued it and its ID, and the ways to
 * keep it (PDF, image, LinkedIn, the link). This page is the proof it is
 * real: anyone with the link sees it, and its QR code opens it again.
 *
 *   ┌ the certificate, large ───────────────┐ ┌ Verified certificate ┐
 *   │                                       │ │ Awarded to, for       │
 *   └───────────────────────────────────────┘ │ Issued by, on, ID     │
 *                                             │ Download · LinkedIn   │
 *                                             └───────────────────────┘
 *
 * Revoked: the certificate stays, greyed, with when and by whom, and
 * nothing to download. Not indexed, and no referrer leaves it.
 */
export default async function CertificatePage({ params }: Props) {
	const { token: raw } = await params;
	const token = decodeURIComponent(raw);
	const master = masterKey();
	const issueId = master ? readCertificate(master, token) : null;
	if (!issueId) notFound();

	const slow = await limited("certificate.view", {});
	if (slow)
		return (
			<>
				<SiteHeader />
				<main className={styles.page}>
					<p className={styles.notice} role="alert">
						{slow.message}
					</p>
				</main>
			</>
		);

	const row = await asVisitor(async (tx) => {
		const rows = await tx.$queryRaw<Row[]>`
			SELECT * FROM app.certificate_view(${issueId}::uuid)`;
		return rows[0] ?? null;
	});
	if (!row) notFound();

	const user = row.is_test || row.revoked_at ? null : await getCurrentUser();
	let nameFix: NameFixState = {
		kind: "signed_out",
		signInHref: `/signin?${new URLSearchParams({ next: `/c/${token}` })}`,
	};
	if (user) {
		const mine = await asUser(
			user,
			(tx) =>
				tx.$queryRaw<
					{
						state: NameFixLatest["state"] | null;
						new_name: string | null;
						note: string | null;
					}[]
				>`SELECT state, new_name, note
				FROM app.my_certificate_name_fix(${issueId}::uuid)`,
		);
		const own = mine[0];
		nameFix = own
			? {
					kind: "owner",
					latest:
						own.state && own.new_name
							? { state: own.state, newName: own.new_name, note: own.note }
							: null,
				}
			: { kind: "someone_else" };
	}

	const url = `${env.appUrl}/c/${token}`;
	const zone = row.time_zone ?? "UTC";
	const issuedAt = row.issued_at;
	const month = Number(
		new Intl.DateTimeFormat("en-US", {
			timeZone: zone,
			month: "numeric",
		}).format(issuedAt),
	);
	const year = Number(
		new Intl.DateTimeFormat("en-US", {
			timeZone: zone,
			year: "numeric",
		}).format(issuedAt),
	);

	return (
		<>
			<SiteHeader />
			<main className={styles.page}>
				<CertificateView
					token={token}
					url={url}
					design={issuedDesign(row.design)}
					values={printedOf(row.printed)}
					mediaBase={mediaBase()}
					code={qrModules(url)}
					name={row.name}
					certificateId={row.code}
					certificateName={row.certificate_name}
					eventTitle={row.event_title}
					eventHref={
						row.event_status === "published"
							? `/event/${encodeURIComponent(row.event_slug)}`
							: null
					}
					issuer={row.issuer ?? ""}
					issuedOn={issuedOn(issuedAt, zone)}
					issued={{ year, month }}
					revokedOn={row.revoked_at ? issuedOn(row.revoked_at, zone) : null}
					test={row.is_test}
					nameFix={nameFix}
				/>
			</main>
		</>
	);
}
