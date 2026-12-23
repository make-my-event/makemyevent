import "server-only";
import type { Tx } from "@makemyevent/db";
import { signCertificate } from "@/lib/certificate-token";
import { env } from "@/lib/env";
import { masterKey } from "@/lib/pass-token";

/**
 * The signed-in guest's certificates, by the place they were issued for:
 * read through app.my_certificates(), which answers only for the person
 * the transaction runs as. Each with its signed link, the one their email
 * holds.
 */
export type MyCertificate = { name: string; href: string };

export async function myCertificates(
	tx: Tx,
): Promise<Map<string, MyCertificate[]>> {
	const master = masterKey();
	const out = new Map<string, MyCertificate[]>();
	if (!master) return out;
	const rows = await tx.$queryRaw<
		{ id: string; registration_id: string; certificate_name: string }[]
	>`SELECT id, registration_id, certificate_name FROM app.my_certificates()`;
	for (const row of rows) {
		const list = out.get(row.registration_id) ?? [];
		list.push({
			name: row.certificate_name,
			href: `${env.appUrl}/c/${signCertificate(master, row.id)}`,
		});
		out.set(row.registration_id, list);
	}
	return out;
}
