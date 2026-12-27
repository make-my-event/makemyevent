"use client";

import { useActionState } from "react";
import { useFormStatus } from "react-dom";
import { ErrorLine } from "@/app/signin/error-line";
import styles from "@/app/signin/two-step.module.css";
import { endSession, type SecurityState } from "./actions";

export type DeviceView = {
	id: string;
	name: string;
	address: string | null;
	signedIn: string;
	active: string;
	current: boolean;
};

/** One device's Sign out, showing its own progress. */
function SignOutButton({ name }: { name: string }) {
	const { pending } = useFormStatus();
	return (
		<button
			type="submit"
			className={styles.secondary}
			disabled={pending}
			aria-busy={pending || undefined}
			aria-label={`Sign out ${name}`}
		>
			{pending ? "Signing out…" : "Sign out"}
		</button>
	);
}

/**
 * Every device signed in to the account, this one first, each but this one
 * with its own Sign out. The notice for what happened is the panel's.
 */
export function Devices({
	devices,
	onDone,
}: {
	devices: DeviceView[];
	onDone: (state: SecurityState) => void;
}) {
	const [state, action] = useActionState<SecurityState, FormData>(
		async (previous, form) => {
			const next = await endSession(previous, form);
			onDone(next);
			return next;
		},
		null,
	);
	const error = state && "error" in state ? state : null;

	return (
		<>
			<ErrorLine
				id="device-error"
				message={error?.error}
				attempt={error?.attempt ?? 0}
			/>
			<ul className={styles.devices}>
				{devices.map((device) => (
					<li key={device.id} className={styles.device}>
						<div>
							<p className={styles.deviceName}>
								{device.name}
								{device.current ? (
									<span className={styles.here}>This device</span>
								) : null}
							</p>
							<p className={styles.deviceMeta}>
								Signed in {device.signedIn} · Active {device.active}
								{device.address ? ` · ${device.address}` : ""}
							</p>
						</div>
						{device.current ? null : (
							<form action={action}>
								<input type="hidden" name="session" value={device.id} />
								<SignOutButton name={device.name} />
							</form>
						)}
					</li>
				))}
			</ul>
		</>
	);
}
