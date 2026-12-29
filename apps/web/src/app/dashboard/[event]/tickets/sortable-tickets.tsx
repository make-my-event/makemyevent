"use client";

import {
	type Announcements,
	closestCenter,
	DndContext,
	type DragEndEvent,
	KeyboardSensor,
	type Modifier,
	PointerSensor,
	useSensor,
	useSensors,
} from "@dnd-kit/core";
import {
	arrayMove,
	SortableContext,
	sortableKeyboardCoordinates,
	useSortable,
	verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { type ReactNode, useId } from "react";
import { GripIcon } from "@/components/icons";
import styles from "./tickets.module.css";

/** Up and down only: the list is one column. */
const vertical: Modifier = ({ transform }) => ({ ...transform, x: 0 });

/**
 * The ticket list, reorderable: drag a ticket by its grip, or focus the grip,
 * press Space, move with the arrow keys and press Space again (Escape puts
 * it back). Each move is said aloud with the tickets' names.
 */
export function SortableTickets({
	items,
	onMove,
	children,
}: {
	items: { id: string; name: string }[];
	/** The whole new order, top first. */
	onMove: (ids: string[]) => void;
	children: ReactNode;
}) {
	// The same on the server and in the browser, so the screen-reader
	// instructions' id doesn't differ between the two.
	const id = useId();
	const sensors = useSensors(
		// A small move before a drag starts, so a tap on the grip is a tap.
		useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
		useSensor(KeyboardSensor, {
			coordinateGetter: sortableKeyboardCoordinates,
		}),
	);
	const ids = items.map((t) => t.id);
	const name = (id: unknown) =>
		items.find((t) => t.id === id)?.name ?? "Ticket";
	const place = (id: unknown) => ids.indexOf(String(id)) + 1;
	const announcements: Announcements = {
		onDragStart: ({ active }) =>
			`Picked up ${name(active.id)}, position ${place(active.id)} of ${ids.length}.`,
		onDragOver: ({ active, over }) =>
			over
				? `${name(active.id)} moved to position ${place(over.id)} of ${ids.length}.`
				: `${name(active.id)} is outside the list.`,
		onDragEnd: ({ active, over }) =>
			over
				? `${name(active.id)} dropped at position ${place(over.id)} of ${ids.length}.`
				: `${name(active.id)} put back.`,
		onDragCancel: ({ active }) =>
			`Moving cancelled. ${name(active.id)} put back.`,
	};

	function end({ active, over }: DragEndEvent) {
		if (!over || active.id === over.id) return;
		const from = ids.indexOf(String(active.id));
		const to = ids.indexOf(String(over.id));
		if (from < 0 || to < 0) return;
		onMove(arrayMove(ids, from, to));
	}

	return (
		<DndContext
			id={id}
			sensors={sensors}
			collisionDetection={closestCenter}
			modifiers={[vertical]}
			onDragEnd={end}
			accessibility={{
				announcements,
				screenReaderInstructions: {
					draggable:
						"To move this ticket, press Space, use the up and down arrow keys, then press Space again. Escape cancels.",
				},
			}}
		>
			<SortableContext items={ids} strategy={verticalListSortingStrategy}>
				{children}
			</SortableContext>
		</DndContext>
	);
}

/** One ticket in the list: its grip beside the card that opens it. */
export function SortableTicket({
	id,
	name,
	disabled,
	children,
}: {
	id: string;
	name: string;
	/** One ticket alone has nowhere to go. */
	disabled: boolean;
	children: ReactNode;
}) {
	const {
		attributes,
		listeners,
		setNodeRef,
		setActivatorNodeRef,
		transform,
		transition,
		isDragging,
	} = useSortable({ id, disabled });
	return (
		<li
			ref={setNodeRef}
			className={styles.sortable}
			data-dragging={isDragging || undefined}
			style={{ transform: CSS.Translate.toString(transform), transition }}
		>
			{disabled ? null : (
				<button
					type="button"
					ref={setActivatorNodeRef}
					className={styles.grip}
					aria-label={`Move ${name}`}
					{...attributes}
					{...listeners}
				>
					<GripIcon />
				</button>
			)}
			{children}
		</li>
	);
}
