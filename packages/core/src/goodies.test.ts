import assert from "node:assert/strict";
import { test } from "node:test";
import { goodieAmount, readGoodie } from "./goodies.ts";

const t1 = "0b4f2c9e-6d1a-4c3b-9e8f-1a2b3c4d5e6f";
const base = {
	name: "T-shirt",
	eachCount: "1",
	stock: "",
	eachDay: false,
	allTickets: true,
	ticketIds: [],
};

test("a plain item", () => {
	const read = readGoodie({ ...base, name: "  Lunch   pass " });
	assert.deepEqual(read, {
		ok: true,
		value: {
			name: "Lunch pass",
			eachCount: 1,
			stock: null,
			eachDay: false,
			allTickets: true,
			ticketIds: [],
		},
	});
});

test("names, counts and stock are checked", () => {
	assert.equal(readGoodie({ ...base, name: " " }).ok, false);
	assert.equal(readGoodie({ ...base, name: "x".repeat(41) }).ok, false);
	for (const eachCount of ["0", "21", "1.5", "", "two"])
		assert.deepEqual(
			(readGoodie({ ...base, eachCount }) as { field: string }).field,
			"eachCount",
			eachCount,
		);
	for (const stock of ["0", "100001", "-3", "a"])
		assert.deepEqual(
			(readGoodie({ ...base, stock }) as { field: string }).field,
			"stock",
			stock,
		);
	assert.equal(readGoodie({ ...base, eachCount: "3", stock: "2" }).ok, false);
	const ok = readGoodie({ ...base, eachCount: "2", stock: "300" });
	assert.ok(ok.ok && ok.value.stock === 300 && ok.value.eachCount === 2);
});

test("chosen tickets", () => {
	assert.equal(
		(readGoodie({ ...base, allTickets: false }) as { field: string }).field,
		"ticketIds",
	);
	const read = readGoodie({ ...base, allTickets: false, ticketIds: [t1, t1] });
	assert.ok(read.ok);
	assert.deepEqual(read.value.ticketIds, [t1]);
	const all = readGoodie({ ...base, ticketIds: [t1] });
	assert.ok(all.ok);
	assert.deepEqual(all.value.ticketIds, []);
});

test("amounts", () => {
	assert.equal(goodieAmount("T-shirt", 1), "T-shirt");
	assert.equal(goodieAmount("Meal coupon", 2), "2 × Meal coupon");
});

test("every hand-out answer has words", async () => {
	const { GIVE_OUTCOMES, GIVE_WORDS, giveKind, giveTitle } = await import(
		"./goodies.ts"
	);
	for (const outcome of GIVE_OUTCOMES) {
		assert.ok(giveTitle(outcome, "T-shirt", 2), outcome);
		if (giveKind(outcome) === "stop" || giveKind(outcome) === "hold")
			assert.ok(GIVE_WORDS[outcome], outcome);
	}
	assert.equal(giveTitle("given", "T-shirt", 2), "Give 2 × T-shirt");
	assert.equal(giveKind("given"), "admit");
	assert.equal(giveKind("already"), "again");
	assert.equal(giveKind("not_in"), "hold");
	assert.equal(giveKind("none_left"), "stop");
});
