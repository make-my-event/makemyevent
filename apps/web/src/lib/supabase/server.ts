import { createServerClient } from "@supabase/ssr";
import { cookies, headers } from "next/headers";
import { env } from "../env";
import { hardenCookie } from "./cookies";
import { forwardedHeaders } from "./forwarded";

export async function createClient() {
	const [cookieStore, incoming] = await Promise.all([cookies(), headers()]);

	return createServerClient(env.supabaseUrl, env.supabasePublishableKey, {
		global: { headers: forwardedHeaders((name) => incoming.get(name)) },
		cookies: {
			getAll() {
				return cookieStore.getAll();
			},
			setAll(cookiesToSet) {
				try {
					for (const { name, value, options } of cookiesToSet) {
						cookieStore.set(name, value, hardenCookie(options));
					}
				} catch {
					// Called from a Server Component, which cannot write cookies.
					// The middleware refreshes the session, so this is safe to ignore.
				}
			},
		},
	});
}
