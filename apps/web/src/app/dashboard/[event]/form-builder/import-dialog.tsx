"use client";

import {
	csvLine,
	FIELD_KIND_INFO,
	FIELD_KINDS,
	type FieldKind,
	FORM_LIMITS,
	type FormField,
	formProblems,
	hasOptions,
	type ImportedQuestion,
	importedField,
	QUESTION_IMPORT,
	questionPrompt,
	questionTemplate,
	readQuestionList,
} from "@makemyevent/core";
import { useId, useMemo, useState, useTransition } from "react";
import {
	CloseIcon,
	CopyIcon,
	DownloadIcon,
	RightIcon,
	TickIcon,
	UploadIcon,
} from "@/components/icons";
import { IconButton } from "@/components/ui/icon-button";
import { useCopy } from "@/components/ui/use-copy";
import { ownClose, useModalDialog } from "@/components/ui/use-modal-dialog";
import { readQuestionSheet } from "./actions";
import styles from "./form-builder.module.css";
import { Select } from "@/components/ui/select";

type Mode = "paste" | "file" | "sheet";

const MODES: Record<Mode, string> = {
	paste: "Paste",
	file: "CSV file",
	sheet: "Google Sheet",
};

const SKIPPED: Record<NonNullable<ImportedQuestion["skip"]>, string> = {
	core: "Already on every form",
	existing: "Already on this form",
	repeat: "Repeats a question above",
};

type Row = ImportedQuestion & { add: boolean };

/**
 * Import questions: a list from a spreadsheet or an AI tool, read into
 * questions, shown with what each will be, and added to the end of the
 * draft. Nothing is saved here: the host still saves the form, and the
 * server checks it again.
 *
 * The rows are checked by putting them into a copy of the form and asking
 * formProblems, so the preview and Save can never disagree.
 */
export function ImportDialog({
	eventId,
	open,
	draft,
	registered,
	eventTitle,
	onClose,
	onAdd,
}: {
	eventId: string;
	open: boolean;
	draft: readonly FormField[];
	registered: number;
	eventTitle: string;
	onClose: () => void;
	onAdd: (fields: FormField[]) => void;
}) {
	const id = useId();
	const ref = useModalDialog(open);
	const { copiedKey, copy } = useCopy();
	const [mode, setMode] = useState<Mode>("paste");
	const [text, setText] = useState("");
	const [fileName, setFileName] = useState("");
	const [sheetUrl, setSheetUrl] = useState("");
	const [message, setMessage] = useState<string | null>(null);
	const [rows, setRows] = useState<Row[] | null>(null);
	const [header, setHeader] = useState(true);
	const [pending, startTransition] = useTransition();

	function read(input: string) {
		const list = readQuestionList(input, draft);
		if (!list.ok) {
			setRows(null);
			setMessage(list.message);
			return;
		}
		setMessage(null);
		setHeader(list.header);
		setRows(list.questions.map((q) => ({ ...q, add: q.skip === null })));
	}

	async function readFile(file: File | undefined) {
		setMessage(null);
		if (!file) return;
		if (!/\.(csv|tsv|txt)$/i.test(file.name) && file.type !== "text/csv") {
			setMessage(
				"Choose a .csv file. From Excel or Google Sheets: File → Download / Save as → CSV.",
			);
			return;
		}
		if (file.size > QUESTION_IMPORT.text) {
			setMessage("That file is too large: up to about 100 KB.");
			return;
		}
		setFileName(file.name);
		read(await file.text());
	}

	function readSheet() {
		setMessage(null);
		startTransition(async () => {
			const result = await readQuestionSheet(eventId, sheetUrl.trim()).catch(
				() => ({
					ok: false as const,
					message:
						"That didn’t go through. Check your connection and try again.",
				}),
			);
			if (!result.ok) setMessage(result.message);
			else read(result.text);
		});
	}

	function downloadTemplate() {
		const blob = new Blob([`﻿${questionTemplate().map(csvLine).join("")}`], {
			type: "text/csv;charset=utf-8",
		});
		const url = URL.createObjectURL(blob);
		const link = document.createElement("a");
		link.href = url;
		link.download = "form-questions-template.csv";
		link.click();
		URL.revokeObjectURL(url);
	}

	// The ticked rows as fields, and what the form's own rules say about them.
	const check = useMemo(() => {
		if (!rows) return null;
		const fields = new Map<number, FormField>();
		for (const row of rows)
			if (row.add && row.kind)
				fields.set(row.line, importedField({ ...row, kind: row.kind }));
		const added = [...fields.values()];
		const byField = new Map<string, string[]>();
		for (const problem of formProblems([...draft, ...added], { tickets: [] }))
			if (problem.fieldId)
				byField.set(problem.fieldId, [
					...(byField.get(problem.fieldId) ?? []),
					problem.message,
				]);
		const problems = new Map<number, string[]>();
		for (const [line, field] of fields) {
			const found = byField.get(field.id);
			if (found) problems.set(line, [...new Set(found)]);
		}
		const ticked = rows.filter((row) => row.add);
		return {
			fields: added,
			problems,
			ticked: ticked.length,
			untyped: ticked.filter((row) => !row.kind).length,
			room: FORM_LIMITS.fields - draft.length,
			required: ticked.some((row) => row.required),
		};
	}, [rows, draft]);

	const over = check ? check.ticked - check.room : 0;
	const blocked = !check || check.ticked === 0 || check.untyped > 0 || over > 0;

	function change(line: number, next: Partial<Row>) {
		setRows((current) =>
			current
				? current.map((row) => (row.line === line ? { ...row, ...next } : row))
				: current,
		);
	}

	function add() {
		if (!check || blocked) return;
		onAdd(check.fields);
		setRows(null);
		setText("");
		setFileName("");
		setSheetUrl("");
		ref.current?.close();
	}

	return (
		<dialog
			ref={ref}
			className={`${styles.dialog} ${styles.importDialog}`}
			aria-labelledby={`${id}title`}
			onClose={ownClose(onClose)}
		>
			<div className={styles.dialogPanel}>
				<div className={styles.dialogHead}>
					<div className={styles.importHeadStart}>
						{rows ? (
							<IconButton
								look="quiet"
								label="Back to the list"
								tip="Back"
								tipAlign="start"
								tipSide="below"
								onClick={() => setRows(null)}
							>
								<RightIcon className={styles.flip} />
							</IconButton>
						) : null}
						<h3 className={styles.dialogTitle} id={`${id}title`}>
							{rows ? "Check the questions" : "Import questions"}
						</h3>
					</div>
					<IconButton
						look="quiet"
						label="Close"
						tipAlign="end"
						tipSide="below"
						onClick={onClose}
					>
						<CloseIcon />
					</IconButton>
				</div>

				{rows && check ? (
					<>
						<div className={styles.dialogBody}>
							<p className={styles.importSummary} role="status">
								{check.ticked} of {rows.length}{" "}
								{rows.length === 1 ? "question" : "questions"} ticked. Room for{" "}
								{check.room} more on this form.
							</p>
							{!header ? (
								<p className={styles.note}>
									No header row, so each line is one Short text question. Change
									the type of any below.
								</p>
							) : null}
							<ol
								className={styles.importList}
								aria-label="Questions to import"
							>
								{rows.map((row) => {
									const problems = check.problems.get(row.line) ?? [];
									const kindId = `${id}k${row.line}`;
									return (
										<li
											key={row.line}
											className={styles.importRow}
											data-off={row.add ? undefined : true}
										>
											<label className={styles.importTick}>
												<input
													type="checkbox"
													checked={row.add}
													onChange={(event) =>
														change(row.line, { add: event.target.checked })
													}
												/>
												<span className={styles.importLabel}>{row.label}</span>
											</label>
											<div className={styles.importMeta}>
												<label className={styles.srOnly} htmlFor={kindId}>
													Type for {row.label}
												</label>
												<Select
													fit
													id={kindId}
													className={styles.select}
													value={row.kind ?? ""}
													aria-invalid={row.add && !row.kind ? true : undefined}
													disabled={!row.add}
													onChange={(event) =>
														change(row.line, {
															kind: (event.target.value ||
																null) as FieldKind | null,
														})
													}
												>
													{row.kind ? null : (
														<option value="">Choose a type</option>
													)}
													{FIELD_KINDS.map((kind) => (
														<option key={kind} value={kind}>
															{FIELD_KIND_INFO[kind].label}
														</option>
													))}
												</Select>
												{row.required && row.kind !== "heading" ? (
													<span className={styles.tag}>Required</span>
												) : null}
												{row.kind &&
												hasOptions(row.kind) &&
												row.options.length > 0 ? (
													<span className={styles.tag}>
														{row.options.length}{" "}
														{row.options.length === 1 ? "option" : "options"}
													</span>
												) : null}
											</div>
											{row.skip && !row.add ? (
												<p className={styles.hint}>{SKIPPED[row.skip]}</p>
											) : null}
											{row.add && !row.kind ? (
												<p className={styles.fieldError}>
													{row.typeWritten
														? `“${row.typeWritten}” isn’t a type here. Choose the closest one.`
														: "Choose a type."}
												</p>
											) : null}
											{row.add &&
											row.kind &&
											hasOptions(row.kind) &&
											row.options.length === 0 ? (
												<p className={styles.hint}>
													No options in the list: it starts with the type’s own.
													Edit them after adding.
												</p>
											) : null}
											{problems.map((problem) => (
												<p key={problem} className={styles.fieldError}>
													{problem}
												</p>
											))}
										</li>
									);
								})}
							</ol>
							<p className={styles.hint}>
								Not imported: show-if rules, answer limits, email domains, file
								types and consent links. Set them in the form after adding.
							</p>
						</div>
						<div className={styles.importFoot}>
							{check.problems.size > 0 && over <= 0 ? (
								<p className={styles.hint}>
									{check.problems.size}{" "}
									{check.problems.size === 1
										? "question has"
										: "questions have"}{" "}
									a problem marked above. You can add{" "}
									{check.problems.size === 1 ? "it" : "them"} and fix{" "}
									{check.problems.size === 1 ? "it" : "them"} in the form; it
									won’t save until then.
								</p>
							) : null}
							{over > 0 ? (
								<p className={styles.fieldError} role="alert">
									Only {check.room} more fit (a form holds {FORM_LIMITS.fields}{" "}
									fields). Untick {over}.
								</p>
							) : registered > 0 && check.required ? (
								<p className={styles.hint}>
									{registered} {registered === 1 ? "person has" : "people have"}{" "}
									registered. Required questions apply to people who register
									from now on.
								</p>
							) : null}
							<div className={styles.dialogActions}>
								<button
									type="button"
									className={styles.secondary}
									onClick={() => setRows(null)}
								>
									Back
								</button>
								<button
									type="button"
									className={styles.primary}
									disabled={blocked}
									onClick={add}
								>
									Add {check.ticked}{" "}
									{check.ticked === 1 ? "question" : "questions"}
								</button>
							</div>
						</div>
					</>
				) : (
					<>
						<div className={styles.dialogBody}>
							<fieldset className={styles.importModes}>
								<legend className={styles.srOnly}>
									Where the questions are
								</legend>
								<div className={styles.segment}>
									{(Object.keys(MODES) as Mode[]).map((value) => (
										<label key={value} className={styles.segmentOption}>
											<input
												type="radio"
												name={`${id}mode`}
												checked={mode === value}
												onChange={() => {
													setMode(value);
													setMessage(null);
												}}
											/>
											{MODES[value]}
										</label>
									))}
								</div>
							</fieldset>

							{mode === "paste" ? (
								<div className={styles.field}>
									<label className={styles.label} htmlFor={`${id}text`}>
										Questions
									</label>
									<textarea
										id={`${id}text`}
										className={`${styles.input} ${styles.textarea} ${styles.importText}`}
										value={text}
										spellCheck={false}
										placeholder={
											"Question,Type,Required,Options\nT-shirt size,Dropdown,yes,S | M | L"
										}
										onChange={(event) => {
											setText(event.target.value);
											setMessage(null);
										}}
									/>
									<p className={styles.hint}>
										Paste cells copied from a sheet, CSV from an AI tool, or one
										question per line.
									</p>
								</div>
							) : mode === "file" ? (
								<label className={styles.importDrop}>
									<UploadIcon />
									<span className={styles.importDropTitle}>
										{fileName || "Choose a CSV file"}
									</span>
									<span className={styles.hint}>
										First row: the column names, as in the template.
									</span>
									<input
										className={styles.srOnly}
										type="file"
										accept=".csv,text/csv"
										onChange={(event) => {
											void readFile(event.target.files?.[0]);
											event.target.value = "";
										}}
									/>
								</label>
							) : (
								<div className={styles.field}>
									<label className={styles.label} htmlFor={`${id}sheet`}>
										Sheet link
									</label>
									<input
										id={`${id}sheet`}
										className={styles.input}
										type="url"
										inputMode="url"
										autoComplete="off"
										placeholder="https://docs.google.com/spreadsheets/d/…"
										value={sheetUrl}
										onChange={(event) => {
											setSheetUrl(event.target.value);
											setMessage(null);
										}}
									/>
									<p className={styles.hint}>
										Share it as “Anyone with the link can view”. The tab in the
										link is the one read.
									</p>
								</div>
							)}

							<div className={styles.importTools}>
								<button
									type="button"
									className={styles.textButton}
									onClick={downloadTemplate}
								>
									<DownloadIcon /> Download the template
								</button>
								<button
									type="button"
									className={styles.textButton}
									onClick={() =>
										void copy(questionPrompt(eventTitle), "prompt")
									}
								>
									{copiedKey === "prompt" ? <TickIcon /> : <CopyIcon />}
									{copiedKey === "prompt"
										? "Prompt copied"
										: "Copy a prompt for ChatGPT"}
								</button>
							</div>
							<p className={styles.hint}>
								Paste the prompt into ChatGPT or any AI tool, then paste its
								answer here.
							</p>
						</div>
						<div className={styles.importFoot}>
							{message ? (
								<p className={styles.fieldError} role="alert">
									{message}
								</p>
							) : null}
							{mode === "file" ? null : (
								<div className={styles.dialogActions}>
									<button
										type="button"
										className={styles.primary}
										disabled={
											pending ||
											(mode === "paste" ? !text.trim() : !sheetUrl.trim())
										}
										onClick={() =>
											mode === "paste" ? read(text) : readSheet()
										}
									>
										{pending ? "Reading…" : "Check questions"}
									</button>
								</div>
							)}
						</div>
					</>
				)}
			</div>
		</dialog>
	);
}
