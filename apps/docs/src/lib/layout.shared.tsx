import type { BaseLayoutProps } from "fumadocs-ui/layouts/shared";
import { Brand } from "@/components/brand";
import { APP_ORIGIN } from "./shared";

export function baseOptions(): BaseLayoutProps {
	return {
		nav: { title: <Brand />, url: "/" },
		links: [
			{ text: "Open MakeMyEvent", url: APP_ORIGIN, external: true },
			{ text: "Contact us", url: `${APP_ORIGIN}/contact`, external: true },
		],
	};
}
