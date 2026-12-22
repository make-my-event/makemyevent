import assert from "node:assert/strict";
import { test } from "node:test";
import { answerProblem, startingForm } from "./form.ts";
import { readSubmission } from "./guests.ts";
import { cleanName, nameProblem, PERSON_NAME_MAX } from "./person-name.ts";
import { teamProblems } from "./team-booking.ts";

test("real names pass, in any script and with initials or hyphens", () => {
	for (const name of [
		"Aarav Sharma",
		"K. Rajesh",
		"Mary-Ann O'Brien",
		"Mohammed bin Abdullah Al Rashid",
		"José Fernández, Jr.",
		"वेंकट सत्य साई",
		"வெங்கட் சுப்ரமணியம்",
		"Henry 8",
		"A".repeat(PERSON_NAME_MAX),
	])
		assert.equal(nameProblem(name), null, name);
});

test("sentences, links, emails and phone numbers are refused", () => {
	const refused: [string, RegExp][] = [
		["", /Enter a name/],
		["   ", /Enter a name/],
		["...", /Enter a name/],
		["A".repeat(PERSON_NAME_MAX + 1), /50 characters/],
		["I am coming with my friends from college to watch the race", /50/],
		["rahul@gmail.com", /links or email/],
		["Rahul www.rahul.in", /links or email/],
		["Rahul https://x.co", /links or email/],
		["Rahul 9876543210", /phone number/],
		["Hi! Can I bring my brother", /symbols/],
		["Rahul: team lead", /symbols/],
		["Rahul #1", /symbols/],
	];
	for (const [name, why] of refused)
		assert.match(nameProblem(name) ?? "", why, name);
});

test("spaces and line breaks are squeezed before checking and storing", () => {
	assert.equal(cleanName("  Aarav \n\t Sharma "), "Aarav Sharma");
	// 50 letters with extra spaces between them still fits.
	assert.equal(nameProblem(`${"A".repeat(25)}     ${"B".repeat(24)}`), null);
});

test("registration refuses a sentence as the name, and stores it cleaned", () => {
	// Only the name and email: the starting form also asks a required choice.
	const fields = startingForm().filter((f) => f.core);
	const name = fields.find((f) => f.core === "name");
	const email = fields.find((f) => f.core === "email");
	assert.ok(name && email);
	const send = (value: string, keep: string | null = null) =>
		readSubmission(
			fields,
			{ answers: { [name.id]: value, [email.id]: "a@example.com" } },
			null,
			"2026-12-22",
			keep,
		);

	const bad = send("Hi! Please let me in, I'm with the Torque Unit team");
	assert.equal(bad.ok, false);
	if (!bad.ok) assert.ok(bad.problems[name.id]);

	const good = send("  Aarav   Sharma ");
	assert.equal(good.ok, true);
	if (good.ok) assert.equal(good.name, "Aarav Sharma");

	// A long name stored before the rules stays when the team edits the guest.
	const old = "Venkata Satya Sai Subrahmanya Lakshminarayana Murthy";
	assert.equal(send(old).ok, false);
	assert.equal(send(old, old).ok, true);
	assert.equal(send(`${old} Jr`, old).ok, false);
});

test("team members' names follow the same rules", () => {
	const problems = teamProblems(
		{
			name: "Torque Unit",
			members: [
				{ name: "Diya Iyer", email: "diya@example.com" },
				{ name: "call me 9876543210", email: "x@example.com" },
			],
		},
		"lead@example.com",
	);
	assert.equal(problems.has("member-0-name"), false);
	assert.match(problems.get("member-1-name") ?? "", /phone number/);
});

test("a very long name gets the name message, not the general text limit", () => {
	const name = startingForm().find((f) => f.core === "name");
	assert.ok(name);
	assert.match(
		answerProblem(name, "x".repeat(400), "2026-12-22") ?? "",
		/50 characters/,
	);
});
