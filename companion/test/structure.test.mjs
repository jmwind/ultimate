import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { factory as legacy } from "../../plugins/agent/factory.ts";
import { build } from "../build.mjs";

const tmp = mkdtempSync(join(import.meta.dirname, "../out-"));
test.after(() => rmSync(tmp, { recursive: true }));
const pkg = join(tmp, "candidate");
build(pkg, { project: "pilot", session: "standing", owner: "owner" });
const { factory, DISCOVER, MANAGE } = await import(join(pkg, "factory.ts"));
const grid = "grid";
const plan = ["Art", "Physics"].map(name => ({ name, worker: { name: name + " Worker", role: name, brief: "Check" } }));
function setup() {
	const f = {
		book: { jobs: [{ key: "existing" }], cursors: [{ grid, cursor: "12" }] },
		person: "owner", owner: true, delegated: true, writes: [], agents: [], tasks: [],
		settings: { frozen: false, operatorsSpawn: true, hourly: 0, maxAgents: 2, agentsPush: false, agentsEditGlobals: false, operatorsMerge: false },
		sectors: [{ id: "core", name: "Core", state: "ready", kind: "core", at: 1, folder: "", workdir: "", branch: "", problem: "", goals: [], report: null }],
	};
	const port = {
		session: "standing", approved: text => f.approval === text, owner: person => person === "owner" && f.owner,
		commit: change => change(f.book, { person: f.person }),
		call: async (name, { order }) => {
			if (name === DISCOVER) return { grids: f.delegated ? [{ grid, name: "Pilot" }] : [] };
			assert.equal(name, MANAGE);
			const { settings, sectors, agents, tasks } = f;
			if (order.action === "status") return { settings, sectors, agents, tasks };
			if (order.action === "fit") return { settings, hourlyRemaining: null, routes: sectors, workers: agents };
			f.writes.push(order);
			const id = "id-" + f.writes.length;
			if (order.action === "open") sectors.push({ ...order, id, kind: "worktree", state: "ready", problem: "", goals: [], report: null,
				branch: id, folder: "/tree/" + id, workdir: "/tree/" + id + "/src" });
			else if (order.action === "spawn") agents.push({ ...order, id, kind: "worker", run: "idle", open: 0 });
			else throw Error("Unexpected write");
			f.after?.(order);
			return { id };
		},
	};
	f.port = port;
	f.run = (action, sectors = plan) => factory(port, { action, grid, sectors });
	f.approve = async () => { f.approval = (await f.run("plan")).question.text; };
	return f;
}

test("only empty Core, exact approved guardrails and live owner; visible goals and task history block", async () => {
	for (const drift of [f => f.sectors[0].goals.push({ name: "Art Worker", goal: "Other" }), f => f.tasks.push({ state: "open" }),
		f => f.owner = false, f => f.person = "guest", f => f.delegated = false, f => f.settings.maxAgents = 1,
		f => f.settings.frozen = true, f => f.settings.operatorsSpawn = false, f => f.settings.hourly = 1,
		f => f.settings.agentsPush = true, f => f.agents.push({ kind: "operator" }), f => f.sectors[0].at++]) {
		const f = setup();
		await f.approve();
		drift(f);
		await f.run("bootstrap");
		assert.equal(f.writes.length, 0, String(drift));
	}
});

test("all worktrees must be independently ready before any targeted spawn", async () => {
	for (const drift of [{ branch: "ID-1" }, { folder: "/tree/id-1", workdir: "/tree/id-1/b" }, { workdir: "/tree/id-1/src" },
		{ workdir: "/tree/id-2/../id-1" }, { folder: "" }, { workdir: "" }, { kind: "shared" }, { problem: "lost" },
		{ state: "failed" }, { name: "Physics 2" }, { id: "wrong" }]) {
		const f = setup();
		await f.approve();
		f.after = () => { if (f.sectors.length === 3) Object.assign(f.sectors[2], drift); };
		await f.run("bootstrap");
		assert.deepEqual(f.writes.map(w => w.action), ["open", "open"]);
		assert.deepEqual(f.book.crews[0].before, []);
	}
});

test("persist preparation; same plan, concurrent resume once without another approval, preserve v1 data", async () => {
	const f = setup();
	const old = structuredClone(f.book);
	await f.approve();
	f.after = () => { if (f.writes.length === 1) f.sectors[1].state = "preparing"; };
	assert.equal((await f.run("bootstrap")).status, "Preparing");
	f.book = JSON.parse(JSON.stringify(f.book));
	f.sectors[1].state = "ready";
	delete f.approval;
	await f.run("resume", plan.slice().reverse());
	assert.equal(f.writes.length, 1);
	const results = await Promise.all([f.run("resume"), f.run("resume")]);
	assert.equal(results.filter(r => r.status === "Ready").length, 1);
	assert.deepEqual(f.writes.map(w => w.action), ["open", "open", "spawn", "spawn"]);
	assert.deepEqual(f.agents.map(a => a.sector), ["id-1", "id-2"]);
	assert.equal(f.book.crews[0].before, undefined);
	assert.deepEqual(f.book.jobs, old.jobs);
	assert.deepEqual(f.book.cursors, old.cursors);
});

test("preparation expires and cannot poll forever", async t => {
	t.mock.timers.enable({ apis: ["Date"], now: 1 });
	for (const expire of [true, false]) {
		const f = setup();
		await f.approve();
		f.after = () => f.sectors[1].state = "preparing";
		await f.run("bootstrap");
		if (expire) t.mock.timers.tick(1_800_000);
		else for (let i = 0; i < 6; i++) await f.run("resume");
		f.sectors[1].state = "ready";
		await f.run("resume");
		assert.equal(f.writes.length, 1);
	}
});

test("lost replies, drift, revocation: read-only reconciliation and rollback fence, no redispatch", async () => {
	for (const drift of [() => { throw Error("lost reply"); }, f => f.owner = false, f => f.delegated = false,
		f => f.agents[0].brief = "wrong", f => f.agents[0].kind = "operator", f => f.sectors[1].branch = "changed"]) {
		const f = setup();
		await f.approve();
		f.after = order => { if (order.action === "spawn") drift(f); };
		await f.run("bootstrap");
		f.owner = f.delegated = true;
		await f.run("bootstrap");
		await f.run("resume");
		const result = await factory(f.port, { action: "reconcile", grid });
		assert.equal(result.agents.length, 1);
		assert.equal(result.opened.length, 2);
		const old = structuredClone(f.book);
		const order = { grid, action: "assign", key: "job", sector: "id-1", worker: "id-3", title: "Test", details: "Test" };
		for (const dispatch of [legacy, factory]) assert.match((await dispatch(f.port, order)).status, /Bootstrap unresolved/);
		assert.deepEqual(f.book, old);
		assert.equal(f.writes.length, 3);
	}
});
