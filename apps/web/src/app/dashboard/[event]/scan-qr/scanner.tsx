"use client";

import {
	type FormField,
	GIVE_WORDS,
	giveKind,
	giveTitle,
	repeatGuard,
	SCAN_WORDS,
	type ScanKind,
	scanKind,
} from "@makemyevent/core";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { CloseIcon, SoundOffIcon, SoundOnIcon } from "@/components/icons";
import { IconButton } from "@/components/ui/icon-button";
import { PickMenu } from "@/components/ui/pick-menu";
import { undoHandout } from "../goodies/actions";
import { undoCheckIn } from "../guests/actions";
import { type FormMode, GuestFormPanel } from "../guests/guest-form-panel";
import { GuestPanel } from "../guests/guest-panel";
import { sendPasses } from "../guests/passes";
import {
	checkInGuest,
	type Direction,
	type DoorCount,
	type DoorGuest,
	doorCount,
	type ScanResult,
	scanCode,
	scanPass,
} from "./actions";
import { type DoorChecks, DoorChecksPanel } from "./door-checks";
import { DoorGuests } from "./door-guests";
import {
	type GiveResult,
	type GiveTo,
	giveAlso,
	giveGoodie,
} from "./goodie-actions";
import { knownDoor, rememberDoor } from "./door-memory";
import {
	DoorPicker,
	type DoorSetup,
	DoorsPanel,
	type DoorState,
} from "./doors";
import { playFor, VIBRATE } from "./door-sound";
import { ago, clock } from "./door-time";
import { makeReader, type Reader } from "./qr-reader";
import styles from "./scanner.module.css";
import { TypeCode } from "./type-code";
import { useOnline } from "@/components/ui/use-online";

/** How long each answer holds the camera before it reads again. */
const HOLD_MS: Record<ScanKind, number> = {
	admit: 1400,
	again: 2400,
	stop: 3200,
	// Waits for Let in or Not now: never moves on by itself.
	hold: 0,
};
/** A code held up again within this is the same guest, not a new scan. */
const REPEAT_MS = 5000;
const FRAME_MS = 120;
const COUNT_MS = 5000;
const KEYS = { sound: "scanner-sound", auto: "scanner-auto" };
/** What this phone hands out at an event, if not check-in: an item's id. */
const giveKey = (eventId: string) => `scanner-give:${eventId}`;
/** What this phone also hands out at each check-in: item ids, as JSON. */
const alsoKey = (eventId: string) => `scanner-also:${eventId}`;

type Gift = Extract<GiveResult, { ok: true }>;
type Answer =
	| {
			kind: ScanKind;
			result: Extract<ScanResult, { ok: true }>;
			/** "Also hand out": what each ticked item came to. */
			gifts?: GiveResult[];
	  }
	| { kind: ScanKind; gift: Gift }
	| { kind: "stop"; message: string }
	| { kind: "note"; message: string };
type Phase =
	| "idle"
	| "starting"
	| "scanning"
	| "denied"
	| "nocamera"
	| "insecure";
type Mode = "scan" | "type";
type WalkIn = {
	fields: FormField[];
	tickets: { id: string; name: string; priceMinor: string }[];
	emailReady: boolean;
};

function stored(key: string): string | null {
	try {
		return localStorage.getItem(key);
	} catch {
		return null;
	}
}
function store(key: string, value: string) {
	try {
		localStorage.setItem(key, value);
	} catch {
		// Not remembered on this phone; still applies now.
	}
}

/**
 * The door. The answer to each scan is a banner over the scanner (and a
 * sound and a buzz); below, the guest list. Scanner and Type code switch
 * with S and T (or /); Esc clears the answer. With check-out scan on (Event
 * Page), In and Out switch with I and O: Out scans
 * guests out as they leave, and scanning them In again lets them back.
 *
 *   [Scanner | Type code]         [Main gate] [Doors]   8 / 12 in
 *   ┌ ● Admitted: Asha Rao, General  10:42, Main gate  Undo  × ┐
 *   ┌ camera, brackets, scan line ─┐  Scanner   Auto-advance ●
 *   │       [Flip] [Torch] [Stop] │  Point at a pass…   Sound on
 *   ┌ Guests 12                                      + Walk-in ┐
 *   │ [search]  All · Checked in · Not yet                      │
 */
export function Scanner({
	eventId,
	dayLabel,
	checkout,
	goodies,
	guestPanel,
	initialCount,
	doors,
	doorSetup,
	doorChecks,
	walkIn,
}: {
	eventId: string;
	dayLabel: string | null;
	/** Check-out scan is on: the door scans people out and back in. */
	checkout: boolean;
	/** Goodies on the scanner: staff may hand one out instead of checking in. */
	goodies: { id: string; name: string; eachCount: number }[];
	/** The Guests section's panel, opened from a name in the door's list. */
	guestPanel: {
		timeZone: string | null;
		canManage: boolean;
		groups: { id: string; name: string }[] | null;
	};
	initialCount: DoorCount | null;
	/** The event's doors, and this person's if they're held to one. */
	doors: DoorState;
	/** For those who manage the event: who is held to which door. */
	doorSetup: DoorSetup | null;
	/** For those who manage the event: the answers shown on a scan. */
	doorChecks: DoorChecks | null;
	walkIn: WalkIn | null;
}) {
	const id = useId();
	const router = useRouter();
	const videoRef = useRef<HTMLVideoElement>(null);
	const typeRef = useRef<HTMLInputElement>(null);
	const streamRef = useRef<MediaStream | null>(null);
	const readerRef = useRef<Reader | null>(null);
	const audioRef = useRef<AudioContext | null>(null);
	const lockRef = useRef<WakeLockSentinel | null>(null);
	const busyRef = useRef(false);
	const guardRef = useRef(repeatGuard(REPEAT_MS));
	const holdRef = useRef<number | undefined>(undefined);
	/** How the held guest was found, for the check-in Let in writes. */
	const heldHowRef = useRef<"scan" | "manual">("manual");
	const letInRef = useRef<HTMLButtonElement>(null);
	const [lettingIn, setLettingIn] = useState(false);

	const [mode, setMode] = useState<Mode>("scan");
	const [directionPicked, setDirection] = useState<Direction>("in");
	// Only while the event has check-out on: turned off, every scan is In.
	const direction: Direction = checkout ? directionPicked : "in";
	const directionRef = useRef(direction);
	directionRef.current = direction;
	const [phase, setPhase] = useState<Phase>("idle");
	const [facing, setFacing] = useState<"environment" | "user">("environment");
	const [answer, setAnswer] = useState<Answer | null>(null);
	const [count, setCount] = useState<DoorCount | null>(initialCount);
	const [sound, setSound] = useState(true);
	const [auto, setAuto] = useState(true);
	const [doorId, setDoorId] = useState<string | null>(
		doors.assigned?.id ?? null,
	);
	const [picking, setPicking] = useState<"start" | "change" | null>(null);
	const [setting, setSetting] = useState(false);
	const [checking, setChecking] = useState(false);
	const [torch, setTorch] = useState<boolean | null>(null);
	const online = useOnline();
	const [version, setVersion] = useState(0);
	// The walk-in form, or Edit submission from the guest panel.
	const [formMode, setFormMode] = useState<FormMode>(null);
	const [openGuest, setOpenGuest] = useState<string | null>(null);
	const [undoing, setUndoing] = useState(false);
	const [, tick] = useState(0);
	// Check in (null), or hand out this item: remembered on this phone.
	const [givingId, setGiving] = useState<string | null>(null);
	const giving = goodies.find((g) => g.id === givingId) ?? null;
	const givingRef = useRef<string | null>(giving?.id ?? null);
	givingRef.current = giving?.id ?? null;
	// Checking in, and handing these out with each check-in.
	const [alsoIds, setAlso] = useState<string[]>([]);
	const also = goodies.filter((g) => alsoIds.includes(g.id));
	const alsoRef = useRef<string[]>([]);
	alsoRef.current = giving ? [] : also.map((g) => g.id);

	const soundRef = useRef(sound);
	soundRef.current = sound;
	const autoRef = useRef(auto);
	autoRef.current = auto;
	// With doors on: the assigned door, else the one picked on this phone
	// (if it's still open). Off: none.
	const door = !doors.enabled
		? null
		: (doors.assigned ?? doors.list.find((d) => d.id === doorId) ?? null);
	const doorRef = useRef<string | null>(door?.id ?? null);
	doorRef.current = door?.id ?? null;

	// This phone's own choices, remembered on it.
	useEffect(() => {
		if (stored(KEYS.sound) === "off") setSound(false);
		if (stored(KEYS.auto) === "off") setAuto(false);
	}, []);
	useEffect(() => {
		const known = stored(giveKey(eventId));
		setGiving(known && goodies.some((g) => g.id === known) ? known : null);
		try {
			const ticked: unknown = JSON.parse(stored(alsoKey(eventId)) ?? "[]");
			setAlso(
				Array.isArray(ticked)
					? goodies.filter((g) => ticked.includes(g.id)).map((g) => g.id)
					: [],
			);
		} catch {
			setAlso([]);
		}
	}, [eventId, goodies]);

	function tickAlso(id: string, on: boolean) {
		const next = on ? [...alsoIds, id] : alsoIds.filter((x) => x !== id);
		setAlso(next);
		store(alsoKey(eventId), JSON.stringify(next));
	}

	function pickTask(next: string | null) {
		setGiving(next);
		store(giveKey(eventId), next ?? "");
		window.clearTimeout(holdRef.current);
		setAnswer(null);
		busyRef.current = false;
	}

	// The door this phone remembers, and what the Guests page will use.
	useEffect(() => {
		if (!doors.enabled) {
			rememberDoor(eventId, null);
			return;
		}
		if (doors.assigned) {
			rememberDoor(eventId, doors.assigned.id);
			setDoorId(doors.assigned.id);
			return;
		}
		const known = knownDoor(eventId);
		if (known && doors.list.some((d) => d.id === known)) setDoorId(known);
		else rememberDoor(eventId, null);
	}, [eventId, doors]);

	/** With doors on and none known yet, the door comes first. */
	function needsDoor(): boolean {
		if (!doors.enabled || doorRef.current) return false;
		setPicking("change");
		setAnswer({
			kind: "note",
			message: "Pick your door first, then try again.",
		});
		return true;
	}

	const refreshCount = useCallback(async () => {
		if (document.visibilityState !== "visible" || !navigator.onLine) return;
		try {
			const next = await doorCount(eventId);
			if (next) setCount(next);
		} catch {
			// Kept as it was; the next one tries again.
		}
	}, [eventId]);

	useEffect(() => {
		const timer = window.setInterval(() => {
			void refreshCount();
			tick((n) => n + 1); // "11 min ago" stays true
		}, COUNT_MS);
		return () => window.clearInterval(timer);
	}, [refreshCount]);

	const stopCamera = useCallback(() => {
		for (const track of streamRef.current?.getTracks() ?? []) track.stop();
		streamRef.current = null;
		void lockRef.current?.release().catch(() => {});
		lockRef.current = null;
	}, []);

	useEffect(() => stopCamera, [stopCamera]);

	/** Sound is allowed only from a tap: made (or woken) on one. */
	function wakeSound() {
		if (!audioRef.current) {
			try {
				audioRef.current = new AudioContext();
			} catch {
				// No sound on this browser; the banner still says it all.
			}
		}
		void audioRef.current?.resume();
	}

	/** Says the answer: banner, aloud for screen readers, a sound, a buzz. */
	const say = useCallback(
		(result: ScanResult, gifts?: GiveResult[]) => {
			const kind: ScanKind = result.ok ? scanKind(result.outcome) : "stop";
			setAnswer(
				result.ok
					? { kind, result, ...(gifts?.length ? { gifts } : {}) }
					: { kind: "stop", message: result.message },
			);
			const ctx = audioRef.current;
			if (ctx && soundRef.current) playFor(ctx, kind);
			navigator.vibrate?.(VIBRATE[kind]);
			if (
				result.ok &&
				(result.outcome === "admitted" ||
					result.outcome === "back_in" ||
					result.outcome === "checked_out")
			) {
				setVersion((v) => v + 1);
				void refreshCount();
			}
			// The camera waits: a moment with auto-advance, else for a tap.
			// A held guest always waits for staff.
			window.clearTimeout(holdRef.current);
			if (autoRef.current && kind !== "hold")
				holdRef.current = window.setTimeout(() => {
					busyRef.current = false;
				}, HOLD_MS[kind]);
		},
		[refreshCount],
	);

	const check = useCallback(
		async (
			send: () => Promise<ScanResult>,
			how: "scan" | "manual" = "manual",
		) => {
			busyRef.current = true;
			heldHowRef.current = how;
			try {
				const result = await send();
				// Let in (or already in): hand out what this phone ticks too.
				const ticked = alsoRef.current;
				const gifts =
					ticked.length > 0 &&
					result.ok &&
					result.guest &&
					(result.outcome === "admitted" ||
						result.outcome === "back_in" ||
						result.outcome === "already_in")
						? await giveAlso(
								eventId,
								ticked,
								result.guest.id,
								doorRef.current,
							).catch((): GiveResult[] => [
								{
									ok: false,
									message: "The goodies couldn't be handed out. Try again.",
								},
							])
						: undefined;
				say(result, gifts);
			} catch {
				say({
					ok: false,
					message: navigator.onLine
						? "That couldn't be checked. Try again."
						: "No connection: it can't be checked until it's back.",
				});
			}
		},
		[say, eventId],
	);

	/** Says a hand-out's answer, as say() does a check-in's. */
	const sayGift = useCallback((result: GiveResult) => {
		const kind: ScanKind = result.ok ? giveKind(result.outcome) : "stop";
		setAnswer(
			result.ok
				? { kind, gift: result }
				: { kind: "stop", message: result.message },
		);
		const ctx = audioRef.current;
		if (ctx && soundRef.current) playFor(ctx, kind);
		navigator.vibrate?.(VIBRATE[kind]);
		window.clearTimeout(holdRef.current);
		if (autoRef.current && kind !== "hold")
			holdRef.current = window.setTimeout(() => {
				busyRef.current = false;
			}, HOLD_MS[kind]);
	}, []);

	/** Hands the picked item to whoever was found. */
	const give = useCallback(
		async (to: GiveTo, how: "scan" | "manual" = "manual") => {
			const item = givingRef.current;
			if (!item) return;
			busyRef.current = true;
			heldHowRef.current = how;
			try {
				sayGift(await giveGoodie(eventId, item, to, doorRef.current));
			} catch {
				sayGift({
					ok: false,
					message: navigator.onLine
						? "That couldn't be handed out. Try again."
						: "No connection: it can't be handed out until it's back.",
				});
			}
		},
		[eventId, sayGift],
	);

	/** Not checked in yet: staff check them in, then give it, in one tap. */
	async function checkInAndGive(guestId: string) {
		setLettingIn(true);
		try {
			const result = await checkInGuest(
				eventId,
				guestId,
				doorRef.current,
				"in",
				{
					letIn: true,
					method: heldHowRef.current,
				},
			);
			if (
				result.ok &&
				(result.outcome === "admitted" ||
					result.outcome === "back_in" ||
					result.outcome === "already_in")
			) {
				setVersion((v) => v + 1);
				void refreshCount();
				await give({ guest: guestId }, heldHowRef.current);
			} else say(result);
		} catch {
			say({ ok: false, message: "That couldn't be checked. Try again." });
		} finally {
			setLettingIn(false);
		}
		if (mode === "type") requestAnimationFrame(() => typeRef.current?.focus());
	}

	async function takeBack(gift: Gift) {
		if (!gift.handout || !gift.guest) return;
		setUndoing(true);
		const result = await undoHandout(eventId, gift.handout);
		setUndoing(false);
		setAnswer(
			result.ok
				? {
						kind: "note",
						message: `Taken back: ${gift.item.name} from ${gift.guest.name}.`,
					}
				: { kind: "stop", message: result.message },
		);
	}

	function dismiss() {
		window.clearTimeout(holdRef.current);
		setAnswer(null);
		busyRef.current = false;
		if (mode === "type") requestAnimationFrame(() => typeRef.current?.focus());
	}

	/** A held guest, let in by staff: checked in as they were found. */
	async function letIn(guestId: string) {
		setLettingIn(true);
		try {
			await check(
				() =>
					checkInGuest(eventId, guestId, doorRef.current, "in", {
						letIn: true,
						method: heldHowRef.current,
					}),
				heldHowRef.current,
			);
		} finally {
			setLettingIn(false);
		}
		if (mode === "type") requestAnimationFrame(() => typeRef.current?.focus());
	}

	// A held guest: Let in takes the focus, so Enter lets them in and Esc
	// (Not now) clears it, from the keyboard as from a tap.
	const holding = answer?.kind === "hold";
	useEffect(() => {
		if (holding) letInRef.current?.focus();
	}, [holding]);

	// The reading loop: a frame every FRAME_MS while scanning and not busy.
	useEffect(() => {
		if (phase !== "scanning" || mode !== "scan") return;
		let stopped = false;
		let timer: number | undefined;
		const step = async () => {
			if (stopped) return;
			const video = videoRef.current;
			const read = readerRef.current;
			if (
				video &&
				read &&
				!busyRef.current &&
				navigator.onLine &&
				document.visibilityState === "visible" &&
				video.readyState >= 2
			) {
				try {
					const text = await read(video);
					if (text && guardRef.current(text, Date.now())) {
						if (givingRef.current) await give({ pass: text }, "scan");
						else
							await check(
								() =>
									scanPass(
										eventId,
										text,
										doorRef.current,
										directionRef.current,
									),
								"scan",
							);
					}
				} catch {
					// A frame that couldn't be read: the next one will be.
				}
			}
			timer = window.setTimeout(step, FRAME_MS);
		};
		void step();
		return () => {
			stopped = true;
			window.clearTimeout(timer);
		};
	}, [phase, mode, eventId, check, give]);

	async function start(side = facing) {
		if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
			setPhase("insecure");
			return;
		}
		setPhase("starting");
		wakeSound();
		try {
			stopCamera();
			const stream = await navigator.mediaDevices.getUserMedia({
				video: {
					facingMode: { ideal: side },
					width: { ideal: 1280 },
					height: { ideal: 720 },
				},
				audio: false,
			});
			streamRef.current = stream;
			const video = videoRef.current;
			if (video) {
				video.srcObject = stream;
				await video.play();
			}
			const track = stream.getVideoTracks()[0];
			const caps = track?.getCapabilities?.() as
				| (MediaTrackCapabilities & { torch?: boolean })
				| undefined;
			setTorch(caps?.torch ? false : null);
			readerRef.current ??= await makeReader();
			try {
				lockRef.current = await navigator.wakeLock?.request("screen");
			} catch {
				// The screen may dim; scanning still works.
			}
			setPhase("scanning");
		} catch (error) {
			const name = error instanceof DOMException ? error.name : "";
			setPhase(
				name === "NotAllowedError" || name === "SecurityError"
					? "denied"
					: "nocamera",
			);
		}
	}

	function stop() {
		stopCamera();
		setTorch(null);
		setPhase("idle");
	}

	// Hidden: the camera stops, so a phone in a pocket isn't filming.
	useEffect(() => {
		if (phase !== "scanning") return;
		const onHide = () => {
			if (document.visibilityState === "hidden") stop();
		};
		document.addEventListener("visibilitychange", onHide);
		return () => document.removeEventListener("visibilitychange", onHide);
	});

	async function flip() {
		const next = facing === "environment" ? "user" : "environment";
		setFacing(next);
		await start(next);
	}

	async function flipTorch() {
		const track = streamRef.current?.getVideoTracks()[0];
		if (!track || torch === null) return;
		try {
			await track.applyConstraints({
				advanced: [{ torch: !torch } as MediaTrackConstraintSet],
			});
			setTorch(!torch);
		} catch {
			setTorch(null);
		}
	}

	function switchMode(next: Mode) {
		setMode(next);
		if (next === "type") {
			wakeSound();
			requestAnimationFrame(() => typeRef.current?.focus());
		}
	}

	// S: Scanner. T or /: Type code. Esc: clear the answer.
	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				if (answer) dismiss();
				return;
			}
			const target = e.target as HTMLElement | null;
			if (
				e.metaKey ||
				e.ctrlKey ||
				e.altKey ||
				target?.closest("input, textarea, select, [contenteditable], dialog")
			)
				return;
			if (e.key === "s" || e.key === "S") switchMode("scan");
			else if (checkout && (e.key === "i" || e.key === "I")) setDirection("in");
			else if (checkout && (e.key === "o" || e.key === "O"))
				setDirection("out");
			else if (e.key === "t" || e.key === "T" || e.key === "/") {
				e.preventDefault();
				switchMode("type");
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	});

	async function undo(guestId: string, name: string) {
		// What this check-in also handed out goes back with it.
		const handouts =
			answer && "result" in answer && answer.result.guest?.id === guestId
				? (answer.gifts ?? []).flatMap((g) =>
						g.ok && g.outcome === "given" && g.handout ? [g.handout] : [],
					)
				: [];
		setUndoing(true);
		const result = await undoCheckIn(eventId, guestId);
		const back = result.ok
			? await Promise.all(
					handouts.map((h) =>
						undoHandout(eventId, h).then(
							(r) => r.ok,
							() => false,
						),
					),
				)
			: [];
		setUndoing(false);
		if (result.ok) {
			setAnswer({
				kind: "note",
				message:
					back.length === 0
						? `Check-in undone for ${name}.`
						: back.every(Boolean)
							? `Check-in undone for ${name}, and their goodies taken back.`
							: `Check-in undone for ${name}. Some goodies couldn't be taken back: an organizer can, from Goodies.`,
			});
			setVersion((v) => v + 1);
			void refreshCount();
		} else setAnswer({ kind: "stop", message: result.message });
	}

	const gift = answer && "gift" in answer ? answer.gift : null;
	const giftTitle = gift
		? giveTitle(gift.outcome, gift.item.name, gift.item.units)
		: "";
	const shown = answer && "result" in answer ? answer.result : null;
	// "Also hand out", one line an item: given is good news, the rest a note.
	const alsoLines = (
		answer && "result" in answer ? (answer.gifts ?? []) : []
	).map((g, i) =>
		g.ok
			? {
					key: `${g.item.name}${i}`,
					given: g.outcome === "given",
					text:
						giveTitle(g.outcome, g.item.name, g.item.units) +
						(g.outcome === "given" && typeof g.left === "number"
							? ` (${g.left === 0 ? "that was the last" : `${g.left.toLocaleString("en-IN")} left`})`
							: g.outcome === "given" || g.outcome === "already"
								? ""
								: `: ${GIVE_WORDS[g.outcome]}`),
				}
			: { key: `x${i}`, given: false, text: g.message },
	);
	const words = shown ? SCAN_WORDS[shown.outcome] : null;
	const guest = shown?.guest;
	const spoken = answer
		? "message" in answer
			? answer.message
			: gift
				? [
						giftTitle,
						gift.guest?.name,
						answer.kind === "stop" || answer.kind === "hold"
							? GIVE_WORDS[gift.outcome]
							: "",
					]
						.filter(Boolean)
						.join(". ")
				: [
						words?.title,
						guest?.name,
						answer.kind === "stop" ? words?.detail : "",
						answer.kind !== "stop" && guest?.group
							? `Group ${guest.group}`
							: "",
						...alsoLines.map((l) => l.text),
					]
						.filter(Boolean)
						.join(". ")
		: "";

	return (
		<div className={styles.door}>
			<div className={styles.bar}>
				<fieldset className={styles.modes}>
					<legend className={styles.srOnly}>Check in by</legend>
					{(
						[
							["scan", "Scanner", "S"],
							["type", "Type code", "T"],
						] as const
					).map(([value, label, key]) => (
						<label key={value} className={styles.mode}>
							<input
								type="radio"
								name={`${id}m`}
								className={styles.srOnly}
								checked={mode === value}
								onChange={() => switchMode(value)}
							/>
							{label}
							<kbd className={styles.kbd}>{key}</kbd>
						</label>
					))}
				</fieldset>
				{goodies.length > 0 ? (
					<PickMenu
						className={styles.task}
						srLabel="At this scanner:"
						value={giving ? `give:${giving.id}` : "checkin"}
						groups={[
							{ options: [{ value: "checkin", label: "Check in" }] },
							{
								label: "Also hand out at check-in",
								options: goodies.map((g) => ({
									value: `also:${g.id}`,
									label: g.name,
									checked: alsoIds.includes(g.id),
								})),
							},
							{
								label: "Only hand out",
								options: goodies.map((g) => ({
									value: `give:${g.id}`,
									label: g.name,
								})),
							},
						]}
						onPick={(picked) => {
							if (picked === "checkin") pickTask(null);
							else if (picked.startsWith("give:")) pickTask(picked.slice(5));
							else if (picked.startsWith("also:")) {
								const item = picked.slice(5);
								tickAlso(item, !alsoIds.includes(item));
								// Ticking an item means checking in with it.
								if (giving) pickTask(null);
							}
						}}
					>
						<span data-giving={giving ? true : undefined}>
							{giving
								? `Hand out ${giving.name}`
								: also.length === 0
									? "Check in"
									: also.length === 1
										? `Check in + ${also[0]?.name}`
										: `Check in + ${also.length} items`}
						</span>
					</PickMenu>
				) : null}
				{checkout && !giving ? (
					<fieldset className={styles.directions}>
						<legend className={styles.srOnly}>Guests are</legend>
						{(
							[
								["in", "In", "I"],
								["out", "Out", "O"],
							] as const
						).map(([value, label, key]) => (
							<label key={value} className={styles.direction}>
								<input
									type="radio"
									name={`${id}d`}
									className={styles.srOnly}
									checked={direction === value}
									onChange={() => setDirection(value)}
								/>
								{label}
								<kbd className={styles.kbd}>{key}</kbd>
							</label>
						))}
					</fieldset>
				) : null}
				<div className={styles.barEnd}>
					{doors.enabled ? (
						doors.assigned ? (
							<span className={styles.gate} title="Assigned by an organizer">
								{doors.assigned.name}, assigned
							</span>
						) : (
							<button
								type="button"
								className={styles.gate}
								onClick={() => setPicking("change")}
								aria-label={
									door ? `Door: ${door.name}. Change` : "Pick your door"
								}
							>
								{door?.name ?? "Pick your door"}
							</button>
						)
					) : null}
					{doorSetup ? (
						<button
							type="button"
							className={styles.gate}
							onClick={() => setSetting(true)}
						>
							Doors
						</button>
					) : null}
					{doorChecks ? (
						<button
							type="button"
							className={styles.gate}
							onClick={() => setChecking(true)}
						>
							Door checks
						</button>
					) : null}
					{count ? (
						<p className={styles.count}>
							{count.inside !== null ? (
								<>
									<span className={styles.inside}>{count.inside} inside</span>
									<span className={styles.meta}>
										{" "}
										· {count.in} / {count.of} came
									</span>
								</>
							) : (
								<>
									{count.in} / {count.of} in
								</>
							)}
							{dayLabel ? (
								<span className={styles.meta}> {dayLabel}</span>
							) : null}
						</p>
					) : null}
				</div>
			</div>

			{online ? null : (
				<p className={styles.offline} role="alert">
					No connection: scans can't be checked. Scanning carries on when it's
					back.
				</p>
			)}

			{answer ? (
				<div className={styles.banner} data-kind={answer.kind}>
					<span className={styles.bannerDot} aria-hidden="true" />
					<div className={styles.bannerText}>
						{"message" in answer ? (
							<p className={styles.bannerTitle}>{answer.message}</p>
						) : gift ? (
							<>
								<p className={styles.bannerTitle}>
									{giftTitle}
									{gift.guest ? `: ${gift.guest.name}` : ""}
									{gift.guest ? (
										<span className={styles.bannerTicket}>
											{" "}
											{gift.guest.ticket}
										</span>
									) : null}
								</p>
								<p className={styles.bannerMeta}>
									{answer.kind === "stop" || answer.kind === "hold"
										? GIVE_WORDS[gift.outcome]
										: gift.earlier
											? `Got it at ${clock(new Date(gift.earlier.at).getTime())}${gift.earlier.by ? ` from ${gift.earlier.by}` : ""}${gift.earlier.door ? ` at ${gift.earlier.door}` : ""}, ${ago(gift.earlier.at, Date.now())}`
											: [
													gift.left === null || gift.left === undefined
														? null
														: gift.left === 0
															? "That was the last"
															: `${gift.left.toLocaleString("en-IN")} left`,
													gift.guest?.code ?? null,
												]
													.filter(Boolean)
													.join(", ")}
								</p>
							</>
						) : (
							<>
								<p className={styles.bannerTitle}>
									{words?.title}
									{guest ? `: ${guest.name}` : ""}
									{guest ? (
										<span className={styles.bannerTicket}> {guest.ticket}</span>
									) : null}
								</p>
								<p className={styles.bannerMeta}>
									{answer.kind === "stop"
										? words?.detail
										: shown?.earlier
											? `${shown.outcome === "already_out" ? "Out" : "In"} at ${clock(new Date(shown.earlier.at).getTime())}${shown.earlier.by ? ` by ${shown.earlier.by}` : ""}${shown.earlier.door ? ` at ${shown.earlier.door}` : ""}, ${ago(shown.earlier.at, Date.now())}`
											: [
													shown?.at
														? clock(new Date(shown.at).getTime())
														: null,
													shown?.door ?? null,
													guest?.code ?? null,
												]
													.filter(Boolean)
													.join(", ")}
								</p>
								{alsoLines.length > 0 ? (
									<ul className={styles.bannerGifts} aria-label="Goodies">
										{alsoLines.map((l) => (
											<li key={l.key} data-given={l.given || undefined}>
												{l.text}
											</li>
										))}
									</ul>
								) : null}
								{answer.kind !== "stop" && guest?.group ? (
									<p className={styles.bannerGroup}>
										Group <strong>{guest.group}</strong>
									</p>
								) : null}
								{answer.kind !== "stop" && guest?.checks?.length ? (
									<dl className={styles.bannerChecks}>
										{guest.checks.map((c) => (
											<div key={c.label} className={styles.bannerCheck}>
												<dt>{c.label}</dt>
												<dd
													data-empty={c.answer === "Not answered" || undefined}
												>
													{c.answer}
												</dd>
											</div>
										))}
									</dl>
								) : null}
							</>
						)}
					</div>
					{gift?.outcome === "given" && gift.handout ? (
						<button
							type="button"
							className={styles.bannerButton}
							disabled={undoing}
							aria-busy={undoing || undefined}
							onClick={() => void takeBack(gift)}
						>
							{undoing ? "Undoing…" : "Undo"}
						</button>
					) : null}
					{shown?.outcome === "admitted" && guest ? (
						<button
							type="button"
							className={styles.bannerButton}
							disabled={undoing}
							aria-busy={undoing || undefined}
							onClick={() => void undo(guest.id, guest.name)}
						>
							{undoing ? "Undoing…" : "Undo"}
						</button>
					) : null}
					{answer.kind === "hold" && gift?.guest ? (
						<div className={styles.bannerHold}>
							<button
								ref={letInRef}
								type="button"
								className={styles.bannerLetIn}
								disabled={lettingIn}
								aria-busy={lettingIn || undefined}
								onClick={() => gift.guest && void checkInAndGive(gift.guest.id)}
							>
								{lettingIn ? "Checking in…" : "Check in and give"}
							</button>
							<button
								type="button"
								className={styles.bannerButton}
								disabled={lettingIn}
								onClick={dismiss}
							>
								Not now
							</button>
						</div>
					) : answer.kind === "hold" && guest ? (
						<div className={styles.bannerHold}>
							<button
								ref={letInRef}
								type="button"
								className={styles.bannerLetIn}
								disabled={lettingIn}
								aria-busy={lettingIn || undefined}
								onClick={() => void letIn(guest.id)}
							>
								{lettingIn ? "Letting in…" : "Let in"}
							</button>
							<button
								type="button"
								className={styles.bannerButton}
								disabled={lettingIn}
								onClick={dismiss}
							>
								Not now
							</button>
						</div>
					) : auto ? null : (
						<button
							type="button"
							className={styles.bannerButton}
							onClick={dismiss}
						>
							Next
						</button>
					)}
					{/* Held: Not now is the way out, so no second one. */}
					{answer.kind === "hold" ? null : (
						<button
							type="button"
							className={styles.bannerClose}
							onClick={dismiss}
							aria-label="Clear"
						>
							<CloseIcon />
						</button>
					)}
				</div>
			) : null}
			<p className={styles.srOnly} aria-live="assertive">
				{spoken}
			</p>

			{mode === "scan" ? (
				<section className={styles.scanPanel} aria-label="Scanner">
					<div className={styles.viewfinder}>
						<video
							ref={videoRef}
							className={styles.video}
							playsInline
							muted
							tabIndex={-1}
							data-on={phase === "scanning" || undefined}
						/>
						{phase === "scanning" ? (
							<>
								<span className={styles.corners} aria-hidden="true" />
								<span className={styles.scanline} aria-hidden="true" />
								<div className={styles.camTools}>
									<button
										type="button"
										className={styles.camTool}
										onClick={() => void flip()}
									>
										Flip
									</button>
									{torch === null ? null : (
										<button
											type="button"
											className={styles.camTool}
											aria-pressed={torch}
											onClick={() => void flipTorch()}
										>
											Torch
										</button>
									)}
									<button
										type="button"
										className={styles.camStop}
										onClick={stop}
									>
										Stop
									</button>
								</div>
							</>
						) : (
							<div className={styles.idle}>
								<p className={styles.idleTitle}>
									{phase === "denied"
										? "The camera is blocked"
										: phase === "insecure"
											? "The camera needs a secure page"
											: phase === "nocamera"
												? "No camera found"
												: "Camera off"}
								</p>
								<p className={styles.idleText}>
									{phase === "denied"
										? "Allow the camera for this site in your browser's settings, or use Type code."
										: phase === "insecure"
											? "Open this page over https, or use Type code."
											: phase === "nocamera"
												? "Use a phone or laptop with a camera, or Type code."
												: "Start it to scan passes one after another."}
								</p>
								<button
									type="button"
									className={styles.primaryButton}
									onClick={() =>
										doors.enabled ? setPicking("start") : void start()
									}
									disabled={phase === "starting"}
									aria-busy={phase === "starting" || undefined}
								>
									{phase === "starting"
										? "Starting…"
										: phase === "idle"
											? "Start camera"
											: "Try again"}
								</button>
							</div>
						)}
					</div>
					<div className={styles.scanSide}>
						<div className={styles.scanHead}>
							<h3 className={styles.scanTitle}>Scanner</h3>
							<label className={styles.toggle}>
								<span>Auto-advance</span>
								<input
									type="checkbox"
									role="switch"
									aria-checked={auto}
									className={styles.toggleInput}
									checked={auto}
									onChange={(e) => {
										setAuto(e.target.checked);
										store(KEYS.auto, e.target.checked ? "on" : "off");
										// Turned back on while waiting for Next: read again.
										if (e.target.checked) busyRef.current = false;
									}}
								/>
							</label>
						</div>
						<p className={styles.hint}>
							{auto
								? "Point at a pass. The next one reads straight away."
								: "Point at a pass. Tap Next for the next one."}
						</p>
						<IconButton
							label="Sound"
							tip={sound ? "Sound on" : "Sound off"}
							tipAlign="start"
							aria-pressed={sound}
							onClick={() => {
								setSound(!sound);
								store(KEYS.sound, sound ? "off" : "on");
								wakeSound();
							}}
						>
							{sound ? <SoundOnIcon /> : <SoundOffIcon />}
						</IconButton>
					</div>
				</section>
			) : (
				<TypeCode
					ref={typeRef}
					eventId={eventId}
					onCode={async (code) => {
						if (needsDoor()) return;
						if (givingRef.current) return give({ code });
						await check(() =>
							scanCode(eventId, code, doorRef.current, directionRef.current),
						);
					}}
					onPick={async (g) => {
						if (needsDoor()) return;
						if (givingRef.current) return give({ guest: g.id });
						await check(() =>
							checkInGuest(
								eventId,
								g.id,
								doorRef.current,
								directionRef.current,
							),
						);
					}}
				/>
			)}

			<DoorGuests
				eventId={eventId}
				version={version}
				stamp={count ? `${count.in}/${count.of}` : null}
				total={count?.of ?? null}
				onCheckIn={async (g: DoorGuest) => {
					wakeSound();
					if (needsDoor()) return;
					await check(() => checkInGuest(eventId, g.id, doorRef.current));
				}}
				onUndo={(g: DoorGuest) => undo(g.id, g.name)}
				onWalkIn={walkIn ? () => setFormMode({ kind: "invite" }) : null}
				onOpen={(g: DoorGuest) => setOpenGuest(g.id)}
				give={
					giving
						? {
								item: giving.name,
								onGive: async (g: DoorGuest) => {
									wakeSound();
									if (needsDoor()) return;
									await give({ guest: g.id });
								},
							}
						: null
				}
			/>

			{doors.enabled ? (
				<DoorPicker
					open={picking !== null}
					doors={doors}
					current={door?.id ?? null}
					purpose={picking ?? "change"}
					onClose={() => setPicking(null)}
					onPick={(picked) => {
						const starting = picking === "start";
						setDoorId(picked);
						doorRef.current = picked;
						rememberDoor(eventId, picked);
						if (starting) void start();
					}}
				/>
			) : null}

			{doorSetup ? (
				<DoorsPanel
					open={setting}
					eventId={eventId}
					doors={doors}
					setup={doorSetup}
					onClose={() => setSetting(false)}
				/>
			) : null}

			{doorChecks ? (
				<DoorChecksPanel
					open={checking}
					eventId={eventId}
					checks={doorChecks}
					onClose={() => setChecking(false)}
				/>
			) : null}

			<GuestPanel
				eventId={eventId}
				openId={openGuest}
				order={openGuest ? [openGuest] : []}
				timeZone={guestPanel.timeZone}
				canManage={guestPanel.canManage}
				groups={guestPanel.groups}
				onOpen={setOpenGuest}
				onEdit={(guestId) => {
					setOpenGuest(null);
					setFormMode({ kind: "edit", id: guestId });
				}}
				onChanged={() => {
					setVersion((v) => v + 1);
					void refreshCount();
				}}
			/>

			{walkIn ? (
				<GuestFormPanel
					eventId={eventId}
					mode={formMode}
					fields={walkIn.fields}
					tickets={walkIn.tickets}
					emailReady={walkIn.emailReady}
					walkIn
					onClose={() => setFormMode(null)}
					onSaved={(guestId, emailPass) => {
						const editing = formMode?.kind === "edit";
						setFormMode(null);
						// Edit submission from the panel: back to the panel, no check-in.
						if (editing) {
							setVersion((v) => v + 1);
							setOpenGuest(guestId);
							router.refresh();
							return;
						}
						wakeSound();
						// Staff just took their details: nothing more to check.
						void check(() =>
							checkInGuest(eventId, guestId, doorRef.current, "in", {
								letIn: true,
								method: "manual",
							}),
						);
						if (emailPass) void sendPasses(eventId, [guestId]);
						router.refresh();
					}}
					onOpenGuest={(guestId) => {
						setFormMode(null);
						wakeSound();
						void check(() => checkInGuest(eventId, guestId, doorRef.current));
					}}
				/>
			) : null}
		</div>
	);
}
