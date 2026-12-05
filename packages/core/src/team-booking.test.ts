import assert from "node:assert/strict";
import { test } from "node:test";
import { teamProblems } from "./team-booking.ts";

test("a whole team has no problems", () => {
	const team = {
		name: "Bits",
		members: [
			{ name: "Ravi", email: "ravi@test.local" },
			{ name: "Meera", email: "meera@test.local" },
		],
	};
	assert.equal(teamProblems(team, "lead@test.local").size, 0);
});

test("each problem is said beside its own box", () => {
	const problems = teamProblems(
		{
			name: " ",
			members: [
				{ name: "", email: "LEAD@test.local" },
				{ name: "Meera", email: "meera" },
				{ name: "Ravi", email: "ravi@test.local" },
				{ name: "Ravi again", email: "Ravi@test.local " },
			],
		},
		"lead@test.local",
	);
	assert.deepEqual(
		[...problems.keys()],
		[
			"team-name",
			"member-0-name",
			"member-0-email",
			"member-1-email",
			"member-3-email",
		],
	);
	assert.match(problems.get("member-0-email") ?? "", /your email/);
});
