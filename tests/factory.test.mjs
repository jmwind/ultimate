import assert from "node:assert/strict";
import { receipt } from "./factory-receipt.mjs";
import test from "node:test";
import { available, CREATE, DISCOVER, FACTORY, factory, MANAGE } from "../plugins/agent/factory.ts";

const assign = {
	action: "assign",
	grid: "local",
	worker: "writer",
	sector: "editing",
	key: "request-1",
	title: "Draft",
	details: "Proofread",
};
const check = (attempt) => ({ action: "check", key: assign.key, attempt });

test.beforeEach(() => test.mock.timers.enable({ apis: ["Date"], now: 0 }));
test.afterEach(() => test.mock.timers.reset());

function fixture() {
	let ledger = { jobs: [], cursors: [] };
	const calls = [];
	const state = {
		grids: [{ grid: "local", name: "Editorial" }],
		task: { id: "task", to: "writer", state: "open", blocked: [], next: null, at: 1, endedAt: null, result: null },
		fit: {
			settings: { frozen: false },
			hourlyRemaining: null,
			routes: [{ id: "editing", name: "Editing", state: "ready", kind: "worktree", report: null, goals: [] }],
			workers: [
				{ id: "writer", name: "A", role: "editor", brief: "Proofread", sector: "editing", run: "idle", open: 0 },
			],
		},
		page: { events: [], cursor: "0", more: false },
	};
	const source = { person: "fixture" };
	const receipts = [];
	const port = {
		session: "standing",
		approved: async (text) => text === state.approval,
		async commit(change) {
			const copy = structuredClone(ledger);
			const result = change(copy, state.source ?? source);
			ledger = copy;
			return result;
		},
		async call(name, args) {
			calls.push({ ...args, name });
			if (name === DISCOVER) return { grids: state.grids };
			if (name === CREATE) {
				const row = receipt(args, receipts.length);
				receipts.push(row);
				if (state.paused) row.state = "paused";
				return state.reply ? state.reply(row) : row;
			}
			if (name !== MANAGE || state.revoked) throw Error("Unavailable");
			switch (args.order.action) {
				case "fit":
					return state.fit;
				case "spawn":
					return state.spawn(args.order);
				case "assign":
					if (state.lost) throw Error("Reply lost");
					return { id: state.task.id };
				case "result":
					return { task: state.task };
				case "review":
					return state.page;
			}
			throw Error("Unexpected action");
		},
	};
	return {
		state,
		calls,
		receipts,
		book: () => structuredClone(ledger),
		run: (input) => {
			const fired = receipts[input.attempt];
			if (fired) {
				source.fired = fired;
				if (!state.early) test.mock.timers.setTime(Date.parse(fired.next));
			} else delete source.fired;
			return factory(port, input);
		},
		restart: () => {
			ledger = JSON.parse(JSON.stringify(ledger));
		},
		wakes: () => calls.filter((c) => c.name === CREATE),
		sends: () => calls.filter((c) => c.order?.action === "assign"),
	};
}

test("no management prompt without both optional tools, automations and project-only tool", () => {
	const names = [DISCOVER, MANAGE, CREATE, FACTORY].map((name) => ({ name }));
	assert.ok(available(names));
	for (const tool of names) assert.ok(!available(names.filter((x) => x !== tool)));
});

test("empty discovery, out-of-scope grid and unknown worker cannot dispatch", async () => {
	const f = fixture();
	await f.run({ ...assign, grid: "foreign" });
	assert.equal(f.calls.length, 1);
	assert.equal((await f.run({ ...assign, worker: "unknown" })).status, "No current fit");
	f.state.grids = [];
	assert.deepEqual(await f.run({ action: "fit" }), { reports: [] });
	await f.run(assign);
	assert.equal(f.sends().length + f.wakes().length, 0);
});

test("fit, race, restart, bounded wakes and verified recipient result", async () => {
	const f = fixture();
	assert.equal((await f.run({ action: "fit" })).reports[0].data.workers[0].role, "editor");
	await Promise.all([f.run(assign), f.run(assign)]);
	f.restart();
	await f.run(assign);
	assert.equal(f.sends().length, 1);
	assert.equal(f.sends()[0].order.key, assign.key);
	assert.equal(f.sends()[0].order.sector, assign.sector);
	assert.ok(f.calls.indexOf(f.wakes()[0]) < f.calls.indexOf(f.sends()[0]));
	assert.match(f.wakes()[0].text, /"key":"request-1","attempt":0/);
	assert.equal((await f.run(check(0))).status, "Pending");
	assert.equal((await f.run(check(0))).status, "Stale wake");
	f.restart();
	Object.assign(f.state.task, { state: "done", endedAt: 10, result: "Draft ready" });
	assert.deepEqual(await f.run(check(1)), { status: "Finished", state: "done", result: "Draft ready", next: null });
	assert.equal((await f.run(check(1))).status, "Stale wake");
	assert.equal(f.wakes().length, 2);
});

test("no schedule means no send; uncertain acceptance never resends", async () => {
	for (const paused of [true, false]) {
		const f = fixture();
		Object.assign(f.state, { paused, lost: true });
		await f.run(assign);
		f.restart();
		await f.run(assign);
		assert.equal(f.sends().length, paused ? 0 : 1);
		assert.match((await f.run(check(0))).status, /unknown/);
	}
});

test("revocation, deletion or wrong recipient stops follow-up without returning data", async () => {
	for (const change of [{ revoked: true }, { grids: [] }, { task: { id: "task", to: "other", result: "private" } }]) {
		const f = fixture();
		await f.run(assign);
		Object.assign(f.state, change);
		const result = await f.run(check(0));
		assert.match(result.status, /stopped/);
		assert.equal(result.result, undefined);
		if (change.grids) assert.equal(f.calls.at(-1).name, DISCOVER);
		assert.equal(f.wakes().length, 1);
	}
});

test("poll chain ends after six checks; manual checks do not rearm", async () => {
	const f = fixture();
	await f.run(assign);
	for (let i = 0; i < 5; i++) await f.run(check(i));
	assert.match((await f.run(check(5))).status, /limit/);
	await f.run(check());
	assert.deepEqual(
		f.wakes().map((w) => Date.parse(w.at) / 60_000),
		[2, 7, 17, 37, 77, 137],
	);
});

test("review projects metadata only, per grid; invalid pages never advance cursor", async () => {
	const f = fixture();
	const event = { id: "task", sector: "editing", state: "failed", at: 2, endedAt: 4, to: "writer" };
	f.state.page = { events: [{ ...event, result: "private" }], cursor: "101", more: true };
	assert.deepEqual((await f.run({ action: "review" })).reports[0].data, { events: [event], more: true });
	f.restart();
	f.state.page = { events: [null], cursor: "102", more: false };
	assert.ok((await f.run({ action: "review" })).reports[0].unavailable);
	f.state.grids.push({ grid: "second", name: "Other" });
	await f.run({ action: "review" });
	assert.equal(f.calls.at(-2).order.cursor, "101");
	assert.equal(f.calls.at(-1).order.cursor, undefined);
	assert.equal(f.sends().length + f.wakes().length, 0);
});

test("open blockers are not failures; result pages use the supplied offset", async () => {
	const f = fixture();
	await f.run(assign);
	f.state.task.blocked = ["failed", "question"];
	assert.deepEqual(await f.run(check(0)), { status: "Pending", state: "open", blocked: ["failed", "question"], reportBlock: true });
	Object.assign(f.state.task, { state: "failed", blocked: [], endedAt: 123, result: "first", next: 5 });
	const first = await f.run(check(1));
	assert.equal(first.state, "failed");
	assert.equal(first.next, 5);
	Object.assign(f.state.task, { result: "second", next: null });
	assert.equal((await f.run({ ...check(), offset: first.next })).result, "second");
	assert.equal(f.calls.at(-1).order.offset, 5);
});

test("only free standalone workers on ready routes with capacity are eligible", async () => {
	for (const change of [
		(fit) => {
			fit.settings.frozen = true;
		},
		(fit) => {
			fit.hourlyRemaining = 0;
		},
		(fit) => {
			fit.routes[0].state = "preparing";
		},
		(fit) => {
			fit.workers[0].sector = "another";
		},
		(fit) => {
			fit.workers[0].run = "working";
		},
		(fit) => {
			fit.workers[0].open = 1;
		},
	]) {
		const f = fixture();
		change(f.state.fit);
		assert.deepEqual((await f.run({ action: "fit" })).reports[0].data.eligible, []);
		assert.equal((await f.run(assign)).status, "No current fit");
		assert.equal(f.sends().length + f.wakes().length, 0);
	}
	const f = fixture();
	f.state.fit.workers[0].run = "new";
	f.state.fit.hourlyRemaining = 1;
	assert.equal((await f.run(assign)).status, "Assigned");
});

test("wakes report changed blocker sets once, including recurrence after clearing", async () => {
	const f = fixture();
	await f.run(assign);
	assert.match(f.wakes()[0].text, /For Pending report only if reportBlock is true/);
	f.state.task.blocked = ["question", "failed"];
	assert.deepEqual((await f.run(check())).blocked, f.state.task.blocked);
	assert.equal((await f.run(check(0))).reportBlock, true);
	f.restart();
	f.state.task.blocked = ["failed", "question", "question"];
	assert.deepEqual(await f.run(check(1)), {
		status: "Pending", state: "open", blocked: f.state.task.blocked, reportBlock: false,
	});
	f.state.task.blocked = ["question"];
	assert.equal((await f.run(check(2))).reportBlock, true);
	f.state.task.blocked = [];
	assert.equal((await f.run(check(3))).reportBlock, false);
	f.state.task.blocked = ["question"];
	assert.equal((await f.run(check(4))).reportBlock, true);
	assert.match((await f.run(check(5))).status, /limit/);
});

test("manual clearing leaves notices untouched; losing tracking still matters on a repeat", async () => {
	const f = fixture();
	await f.run(assign);
	f.state.task.blocked = ["question"];
	await f.run(check(0));
	f.state.task.blocked = [];
	await f.run(check());
	f.state.task.blocked = ["question"];
	assert.equal((await f.run(check(1))).reportBlock, false);
	f.state.paused = true;
	assert.match((await f.run(check(2))).status, /stopped/);
});

const crew = {
	action: "bootstrap",
	grid: "local",
	workers: [{ name: "Editor", role: "Copy", brief: "Proofread" }, { name: "Writer" }],
};

function core() {
	const f = fixture();
	const { state } = f;
	state.fit.settings = { frozen: false, operatorsSpawn: true, maxAgents: 0 };
	state.fit.routes = [{ id: "core", name: "Core", kind: "core", state: "ready", report: null, goals: [] }];
	state.fit.workers = [];
	state.spawn = ({ name, role, brief }) => {
		const id = name.toLowerCase();
		state.fit.workers.push({ name, role, brief, id, sector: "core", run: "new", open: 0 });
		return { id };
	};
	return {
		...f,
		approve: async () => { state.approval = (await f.run({ ...crew, action: "plan" })).question.text; },
		spawns: () => f.calls.filter((c) => c.order?.action === "spawn"),
	};
}

test("one exact approval reserves the whole crew across races, removal and restart; no startup task", async () => {
	const f = core();
	await f.approve();
	assert.equal(f.spawns().length, 0);
	const results = await Promise.all([f.run(crew), f.run(crew)]);
	assert.deepEqual(results.find((r) => r.status === "Ready").workers, [
		{ name: "Editor", worker: "editor", sector: "core" }, { name: "Writer", worker: "writer", sector: "core" },
	]);
	f.state.fit.workers = [];
	f.restart();
	assert.match((await f.run(crew)).status, /reserved/);
	assert.deepEqual(f.spawns().map((c) => c.order), [
		{ action: "spawn", name: "Editor", role: "Copy", brief: "Proofread" },
		{ action: "spawn", name: "Writer", role: "", brief: "" },
	]);
	assert.equal(f.wakes().length + f.sends().length, 0);
});

test("empty standalone roster (including operator-only) never implies consent; refuse stale or unsafe plans", async () => {
	const f = core();
	await f.run({ action: "fit" });
	await f.run(crew);
	for (const workers of [[], [{ name: "A" }, { name: "a" }], [{ name: "B", role: "a".repeat(61) }],
		[{ name: "B", brief: "b".repeat(4000) }], [{ name: " " }]])
		assert.equal((await f.run({ action: "plan", grid: "local", workers })).question, undefined);
	await f.approve();
	await f.run({ ...crew, workers: crew.workers.slice(0, 1) });
	await f.run({ ...crew, sector: "other" });
	assert.equal(f.spawns().length, 0);
	for (const change of [
		(s) => { s.grids = []; },
		(s) => { s.grids[0].name = "Other"; },
		(s) => { s.revoked = true; },
		(s) => { s.fit.settings.frozen = true; },
		(s) => { s.fit.settings.operatorsSpawn = false; },
		(s) => { s.fit.settings.maxAgents = 1; },
		(s) => { s.fit.hourlyRemaining = 0; },
		(s) => { s.fit.routes[0].state = "blocked"; },
		(s) => { s.spawn(crew.workers[0]); s.fit.workers[0].run = "busy"; },
	]) {
		const g = core();
		await g.approve();
		change(g.state);
		await g.run(crew);
		assert.equal(g.spawns().length, 0);
	}
});

test("stop at the first ambiguous result; never fill a partial crew by retrying", async () => {
	for (const interrupt of [
		() => { throw Error("denied: hidden operator at cap"); },
		(s, spawn, w) => { spawn(w); throw Error("reply lost"); },
		() => ({}),
		() => ({ id: "missing" }),
		(s, spawn, w) => { s.grids = []; return spawn(w); },
		(s, spawn, w) => spawn({ ...w, name: "Wrong" }),
		(s, spawn, w) => { const result = spawn(w); s.fit.workers[0].open = 1; return result; },
	]) {
		const f = core();
		await f.approve();
		const spawn = f.state.spawn;
		f.state.spawn = (w) => interrupt(f.state, spawn, w);
		assert.match((await f.run(crew)).status, /interrupted/);
		f.restart();
		f.state.grids = [{ grid: "local", name: "Editorial" }];
		f.state.fit.workers = [];
		await f.run(crew);
		assert.equal(f.spawns().length, 1);
	}
	const f = core();
	await f.approve();
	const spawn = f.state.spawn;
	f.state.spawn = (w) => w.name === "Writer" ? null : spawn(w);
	assert.match((await f.run(crew)).status, /interrupted/);
	f.restart();
	await f.run(crew);
	assert.equal(f.spawns().length, 2);
	assert.equal(f.state.fit.workers.length, 1);
	assert.match((await f.run({ ...assign, worker: "editor", sector: "core" })).status, /unresolved/);
	assert.equal(f.wakes().length + f.sends().length, 0);
});

test("full one-shot receipt required before dispatch, including future margin and no script", async () => {
	for (const change of [
		{ session: "other" }, { name: "other" }, { text: "other" }, { when: "every 2m" }, { next: "" },
		{ state: "done" }, { problem: "right" }, { tells: "rule" }, { judge: "judge" }, { news: "agent" },
		{ signIn: "sign in" }, { last: "looked" }, { automation: "invalid" }, { setBy: null }, { extra: true },
		(row) => { test.mock.timers.tick(106_000); return row; },
		() => { throw Error("timeout"); },
	]) {
		const f = fixture();
		f.state.reply = typeof change === "function" ? change : (row) => ({ ...row, ...change });
		assert.match((await f.run(assign)).status, /not dispatched/);
		f.restart();
		await f.run(assign);
		assert.equal(f.sends().length, 0);
		assert.equal(f.wakes().length, 1);
		assert.equal(f.book().jobs[0].watch.ids.length, 0);
	}
});

test("aliased create task or recycled automation ID cannot cover a second key or generation", async () => {
	for (const alias of [true, false]) {
		const f = fixture();
		const prefix = "x".repeat(90);
		await f.run({ ...assign, key: prefix + "A" });
		const [first] = f.receipts;
		f.state.reply = (row) => alias ? first : { ...row, automation: first.automation };
		await f.run({ ...assign, key: prefix + "B" });
		assert.equal(f.receipts[1].name, first.name);
		assert.equal(f.sends().length, 1);
		const input = { ...check(0), key: prefix + "A" };
		assert.match((await f.run(input)).status, /stopped/);
		f.restart();
		assert.equal(f.book().jobs[0].attempt, 0);
		assert.equal((await f.run(input)).status, "Stale wake");
		assert.match((await f.run({ ...input, attempt: undefined })).tracking, /interrupted/);
		assert.equal(f.wakes().length, 3);
	}
});

test("early, ordinary and wrong-person calls cannot consume a generation; manual results stay read-only", async () => {
	const f = fixture();
	await f.run(assign);
	const before = f.book();
	f.state.early = true;
	await f.run(check(0));
	f.state.early = false;
	for (const source of [{}, { person: "fixture" }, { person: "other", fired: f.receipts[0] }]) {
		f.state.source = source;
		await f.run(check(0));
	}
	assert.equal(f.calls.filter((c) => c.order?.action === "result").length, 0);
	Object.assign(f.state.task, { state: "done", endedAt: 10, result: "ok" });
	assert.equal((await f.run(check())).result, "ok");
	assert.deepEqual(f.book(), before);
	delete f.state.source;
	const results = await Promise.all([f.run(check(0)), f.run(check(0))]);
	assert.deepEqual(results.map((r) => r.status).sort(), ["Finished", "Stale wake"]);
});
