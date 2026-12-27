/**
 * Headers our server adds when it calls Supabase Auth for a visitor, so the
 * session Supabase records (auth.sessions: user_agent, ip) names the
 * visitor's browser and network, not our server: the signed-in devices on
 * the Security page come from them. Supabase records both when a session
 * starts and again on each refresh.
 *
 * The address is only Vercel's own `x-real-ip`, which it writes over
 * anything a browser sent; elsewhere none is passed and Supabase keeps what
 * it sees. A label and a count, never a check: nothing decides access by it.
 */
export function forwardedHeaders(
	get: (name: string) => string | null,
	onVercel = process.env.VERCEL === "1",
): Record<string, string> {
	const forwarded: Record<string, string> = {};
	const agent = get("user-agent")?.trim().slice(0, 512);
	if (agent) forwarded["User-Agent"] = agent;
	const ip = onVercel ? get("x-real-ip")?.trim() : undefined;
	if (ip && /^[0-9a-fA-F:.]{2,45}$/.test(ip)) forwarded["X-Forwarded-For"] = ip;
	return forwarded;
}
