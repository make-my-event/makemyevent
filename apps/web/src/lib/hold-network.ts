import { createHmac } from "node:crypto";

/**
 * The network an unpaid checkout came from, as the database stores it on the
 * order (orders.hold_network): a keyed hash, never the address, so the cap
 * on places one network may hold (20270109110000_hold_network_cap) can count
 * holds without keeping anyone's IP. Null when the address is unknown: then
 * everyone would share one count, so nothing is capped.
 */
export function holdNetwork(master: Buffer, network: string): string | null {
	if (!network || network === "unknown") return null;
	const key = createHmac("sha256", master).update("hold-network").digest();
	return createHmac("sha256", key).update(network).digest("hex").slice(0, 32);
}
