import test from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { SessionControl } from "@earendil-works/pi-roam/v1/sessions";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import { person } from "@earendil-works/pi-roam/v1/testing";
import { replyOf } from "../../plugins/ask/card-state.ts";
import { build } from "../build.mjs";

test("disposable SDK pair: owner remote, real delegated Kurowire orders and Git isolation", async t => {
	const temp = mkdtempSync(join(import.meta.dirname, "../out-"));
	t.after(() => rmSync(temp, { recursive: true, force: true }));
	const source = join(temp, "provider"), core = join(temp, "core"), pilot = join(temp, "pilot");
	cpSync(process.env.KUROWIRE_SOURCE, source, { recursive: true, filter: path => !/\/(node_modules|\.git|site|\.agents)$/.test(path) });
	cpSync(join(source, "test/standing"), core, { recursive: true });
	writeFileSync(join(core, "plugin.json"), JSON.stringify({ name: "ultimate.agent", version: "1.0.0", title: "Standing", description: "Fixture" }));
	writeFileSync(join(core, "worker.ts"), `
		import { defineFacet } from "@earendil-works/pi-roam/v1";
		import { thingHarness } from "@earendil-works/pi-roam/v1/worker/harness";
		import { Standing } from "./contract.ts";
		export default defineFacet((_host, self) => thingHarness(self, Standing, () => ({description: "Fixture"})));`);
	const { world, kurowireServer, run } = await import(join(source, "test/kit.ts"));
	const { stepsIn, STEPS } = await import(join(source, "test/steps.ts"));
	const { Standing } = await import(join(core, "contract.ts"));
	build(pilot);
	const scheduler = join(temp, "scheduler");
	cpSync(join(pilot, "client.ts"), join(scheduler, "client.ts"));
	writeFileSync(join(scheduler, "plugin.json"), JSON.stringify({ name: "ultimate.automations", version: "1.0.0", title: "Fixture", description: "Fixture" }));
	writeFileSync(join(scheduler, "worker.ts"), `
		import { defineFacet, obj } from "@earendil-works/pi-roam/v1";
		import { HarnessPlugins, defineTool } from "@earendil-works/pi-roam/v1/worker/harness";
		export default defineFacet((_host, self) => self.contribute(HarnessPlugins, [{name:"fixture.scheduler", tools:[defineTool({
			name:"ultimate__automations__schedule__create", description:"Fixture", parameters:obj({}), execute:async () => {throw Error("No schedules");}
		})]}]));`);
	const server = await kurowireServer({ more: [core, pilot, scheduler] });
	const w = await world(server.t);
	try {
		const { grid, home: project, owner: { person: owner } } = w;
		const session = await w.makeSession("Standing");
		const other = await w.makeSession("Other");
		const guest = await person(w.t, { name: "Guest" }, ctx);
		const configure = async owner => {
			writeFileSync(join(pilot, "pin.ts"), `export const pin = ${JSON.stringify({ project, session, owner })};`);
			await w.t.apply(ctx);
		};
		writeFileSync(join(scheduler, "server.ts"), `
			import { allow, constant, defineFacet } from "@earendil-works/pi-roam/v1";
			import { AskedBy } from "./client.ts";
			export default defineFacet(host => host.serve(AskedBy, () => ({askers: async () => ({asker:${JSON.stringify(owner)}})}), {admit: () => constant(allow({}))}));`);
		await configure(guest.person);
		const { Authority } = await import(join(pilot, "authority.ts"));
		const live = (person, caller = session) => w.t.host.root(async root =>
			(await root.get(Authority, { session })).current({ person }, root), ctx, { principal: { kind: "worker", session: caller } });
		assert.equal(await live(guest.person), false);
		await configure(owner);
		assert.equal(await live(owner), true);
		assert.equal(await live(guest.person), false);
		await assert.rejects(live(owner, other), /Pinned worker only/);
		await w.asServer(async root => makeThing(await root.get(Things, {}), Standing, {
			workspace: project, name: "Standing", input: { session }, by: { kind: "person", person: owner },
		}, root));
		await w.scripted(session, STEPS);
		let entry, author = owner;
		const { asAgent, runs } = stepsIn(() => ({ ...w, tell: (id, text) => entry ? w.asServer(async root =>
			(await root.get(SessionControl, { session: id })).send({ text, entry, requestId: crypto.randomUUID(),
				author: { kind: "person", person: author, name: "Fixture" } }, root)) : w.tell(id, text) }));
		const manage = order => asAgent(session, (use, root) => use.manage(order, root));
		const delegate = enabled => w.as(({ edit }, root) => edit.delegate({ enabled }, root));
		await assert.rejects(manage({ action: "status" }), /current owner grant/);
		await delegate(true);
		const found = await runs(session, "return grid.discover({})");
		assert.equal(found.grids[0].grid, grid);
		const sectors = ["Graphics & 3D", "Core Engine Performance", "Independent Formal Verification", "Gameplay & Sailing Rules", "Marketing & CMO"]
			.map((name, i) => ({ name, worker: { name: `Worker ${i}`, role: name, brief: "No tasks yet" } }));
		const call = action => runs(session, `return JSON.parse(await tools.project_factory__manage(${JSON.stringify({ action, grid, sectors })}))`);
		const before = await manage({ action: "status" });
		const result = await call("plan");
		const { question } = result;
		assert.ok(question, result.refused || result.status);
		await call("bootstrap");
		assert.deepEqual(await manage({ action: "status" }), before);
		const { AnswerEntry } = await import(join(pilot, "client.ts"));
		const questions = [question];
		const reply = replyOf(questions, { picks: [{ chosen: [0] }], note: "" });
		entry = { kind: AnswerEntry.kind, data: { ask: "fixture", questions, reply } };
		author = guest.person;
		await call("bootstrap");
		author = owner;
		reply.note = "Not yet";
		await call("bootstrap");
		delete reply.note;
		sectors[0].worker.brief = "Changed";
		await call("bootstrap");
		sectors[0].worker.brief = "No tasks yet";
		assert.deepEqual(await manage({ action: "status" }), before);
		assert.equal((await call("bootstrap")).status, "Ready");
		entry = undefined;
		const summary = await runs(session, `return JSON.parse(await tools.project_factory__manage({action:"reconcile", grid:"${grid}"}))`);
		assert.equal(summary.phase, "ready");
		assert.equal(summary.spawned.length, 5);
		const after = await manage({ action: "status" });
		assert.equal(after.agents.length, 5);
		assert.equal(after.sectors.length, 6);
		assert.deepEqual(after.sectors[0], before.sectors[0]);
		assert.equal(after.tasks.length, 0);
		for (const s of after.sectors.slice(1)) {
			const a = after.agents.find(row => row.sector === s.id);
			assert.equal(a.kind, "worker");
			assert.equal((await w.worksIn(a.id)).folder, s.workdir);
			assert.equal(await run(s.workdir, "git", "rev-parse", "--show-toplevel"), s.folder);
			assert.equal(await run(s.folder, "git", "branch", "--show-current"), s.branch);
		}
		assert.equal((await run(w.folder, "git", "worktree", "list", "--porcelain")).match(/^worktree /gm).length, 6);
		assert.deepEqual(await w.settled("links"), []);
		await delegate(false);
		assert.equal((await manage({ action: "probe" })).authorized, false);
	} finally {
		await server.close();
		await w.close();
	}
});
