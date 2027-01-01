"use client";

import Link from "next/link";
import {
	createContext,
	useActionState,
	useCallback,
	useContext,
	useEffect,
	useId,
	useRef,
	useState,
} from "react";
import dialog from "@/app/dashboard/create-event.module.css";
import team from "@/app/dashboard/[event]/overview/team-card.module.css";
import { Popup } from "@/app/dashboard/popup";
import styles from "./confirm-access.module.css";
import { useAutoSubmit } from "@/app/signin/auto-submit";
import {
	type ConfirmState,
	confirmAccess,
	needsConfirmAccess,
} from "@/app/signin/two-step-actions";

/**
 * Before an action that moves money, changes who has access or deletes,
 * someone with two-step sign-in gives a code once every two hours
 * (sensitiveAction). This asks for it where they are, in a popup, and then
 * carries on with what they did: GitHub's "Confirm access" prompt. Without
 * it the server sent them to the code page and back, and what they had done
 * was lost, to be done again.
 *
 * Two ways in:
 *   - a form marked data-confirm-access: its submit waits for the code,
 *     then goes ahead as sent;
 *   - useConfirmAccess(): guard(() => deleteEvent(id)) runs the call once
 *     the code is given, and gives undefined if they cancel.
 *
 * The server still checks, and still sends anyone it finds without a fresh
 * code to the code page: this only saves them the trip.
 */

/** Said where a cancelled code leaves a change undone. */
export const NOT_CONFIRMED = "Nothing changed. Enter your code to go ahead.";

type Guard = <T>(run: () => Promise<T>) => Promise<T | undefined>;

const GuardContext = createContext<Guard | null>(null);

/** Runs a protected action once the code is given; undefined if cancelled. */
export function useConfirmAccess(): Guard {
	const guard = useContext(GuardContext);
	// Outside the provider (a page without one): straight through, and the
	// server sends them to the code page as before.
	return guard ?? ((run) => run());
}

export function ConfirmAccessProvider({
	children,
}: {
	children: React.ReactNode;
}) {
	const [asking, setAsking] = useState(false);
	const waiting = useRef<((ok: boolean) => void)[]>([]);
	const checking = useRef<Promise<boolean> | null>(null);

	const finish = useCallback((ok: boolean) => {
		const resolvers = waiting.current;
		waiting.current = [];
		setAsking(false);
		for (const resolve of resolvers) resolve(ok);
	}, []);

	/** True once a code stands (asked for only when needed), false if not. */
	const ask = useCallback((): Promise<boolean> => {
		if (checking.current) return checking.current;
		const promise = needsConfirmAccess()
			.catch(() => false)
			.then((needed) => {
				if (!needed) return true;
				return new Promise<boolean>((resolve) => {
					waiting.current.push(resolve);
					setAsking(true);
				});
			})
			.finally(() => {
				checking.current = null;
			});
		checking.current = promise;
		return promise;
	}, []);

	const guard = useCallback<Guard>(
		async (run) => ((await ask()) ? run() : undefined),
		[ask],
	);

	// Forms marked data-confirm-access: held before React sees the submit,
	// and sent again, as they were, once the code is given.
	useEffect(() => {
		function onSubmit(event: SubmitEvent) {
			const form = event.target;
			if (
				!(form instanceof HTMLFormElement) ||
				!form.hasAttribute("data-confirm-access")
			)
				return;
			if (form.dataset.confirmed) {
				delete form.dataset.confirmed;
				return;
			}
			event.preventDefault();
			event.stopImmediatePropagation();
			const submitter =
				event.submitter instanceof HTMLElement &&
				event.submitter.closest("form") === form
					? event.submitter
					: undefined;
			void ask().then((ok) => {
				if (!ok || !form.isConnected) return;
				form.dataset.confirmed = "1";
				form.requestSubmit(submitter);
			});
		}
		document.addEventListener("submit", onSubmit, true);
		return () => document.removeEventListener("submit", onSubmit, true);
	}, [ask]);

	return (
		<GuardContext.Provider value={guard}>
			{children}
			<Popup
				open={asking}
				onClose={() => finish(false)}
				title="Confirm it’s you"
			>
				<CodeStep onDone={() => finish(true)} onCancel={() => finish(false)} />
			</Popup>
		</GuardContext.Provider>
	);
}

function CodeStep({
	onDone,
	onCancel,
}: {
	onDone: () => void;
	onCancel: () => void;
}) {
	const [state, action, pending] = useActionState<ConfirmState, FormData>(
		confirmAccess,
		null,
	);
	const inputRef = useRef<HTMLInputElement>(null);
	const autoSubmit = useAutoSubmit(pending);
	const codeId = useId();
	const hintId = useId();
	const errorId = useId();
	const error = state && "error" in state ? state : null;

	useEffect(() => {
		if (state && "ok" in state) onDone();
	}, [state, onDone]);

	useEffect(() => {
		if (window.matchMedia("(pointer: fine)").matches) inputRef.current?.focus();
	}, []);

	useEffect(() => {
		// After a wrong code, the next one replaces it as it is typed.
		if (error) inputRef.current?.select();
	}, [error]);

	const here =
		typeof window === "undefined"
			? "/dashboard"
			: `${window.location.pathname}${window.location.search}`;

	return (
		<form action={action} noValidate>
			<div className={dialog.field}>
				<label className={dialog.label} htmlFor={codeId}>
					Code from your authenticator app
				</label>
				<input
					ref={inputRef}
					id={codeId}
					name="code"
					className={dialog.input}
					type="text"
					inputMode="numeric"
					autoComplete="one-time-code"
					autoCorrect="off"
					spellCheck={false}
					maxLength={12}
					aria-invalid={error ? true : undefined}
					aria-describedby={error ? `${hintId} ${errorId}` : hintId}
					onChange={autoSubmit}
					required
				/>
				<p className={team.fieldHint} id={hintId}>
					Needed once every two hours for money, access and deleting.{" "}
					<Link
						className={styles.link}
						href={`/signin/recovery?${new URLSearchParams({ next: here })}`}
					>
						I can’t use my app
					</Link>
				</p>
			</div>
			<div id={errorId} role="alert">
				{error ? (
					<p className={team.formError} key={error.attempt}>
						{error.error}
					</p>
				) : null}
			</div>
			<div className={dialog.actions}>
				<button
					type="button"
					className={dialog.secondary}
					onClick={onCancel}
					disabled={pending}
				>
					Cancel
				</button>
				<button
					type="submit"
					className={dialog.primary}
					disabled={pending}
					aria-busy={pending || undefined}
				>
					{pending ? "Checking…" : "Confirm"}
				</button>
			</div>
		</form>
	);
}
