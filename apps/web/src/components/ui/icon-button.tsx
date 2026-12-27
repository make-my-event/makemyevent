import type { ButtonHTMLAttributes, ReactNode } from "react";
import ui from "./ui.module.css";

type Props = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> & {
	/** What it does, for screen readers and the tooltip: "Copy invite link". */
	label: string;
	/** The tooltip, when it should say less than the label. */
	tip?: string;
	/** raised (default): stands up from the card. quiet: toolbars and rows. */
	look?: "raised" | "quiet";
	/** large: beside full-size controls. */
	size?: "compact" | "large";
	danger?: boolean;
	/** Where the tooltip opens from, so it stays inside its card. */
	tipAlign?: "center" | "start" | "end";
	tipSide?: "above" | "below";
	children: ReactNode;
};

/**
 * An action drawn as an icon alone, the one style for every such button:
 * it is named by `label` and shows it as a tooltip on hover and keyboard
 * focus (Vercel Web Interface Guidelines: icon-only buttons are labelled).
 */
export function IconButton({
	label,
	tip = label,
	look = "raised",
	size = "compact",
	danger = false,
	tipAlign = "center",
	tipSide = "above",
	className,
	type = "button",
	children,
	...rest
}: Props) {
	const classes = [
		ui.iconButton,
		look === "quiet" && ui.iconQuiet,
		size === "large" && ui.iconLarge,
		danger && ui.iconDanger,
		tipAlign === "start" && ui.tipStart,
		tipAlign === "end" && ui.tipEnd,
		tipSide === "below" && ui.tipBelow,
		className,
	]
		.filter(Boolean)
		.join(" ");
	return (
		<button {...rest} type={type} className={classes} aria-label={label}>
			{children}
			<span className={ui.tip} aria-hidden="true">
				{tip}
			</span>
		</button>
	);
}
