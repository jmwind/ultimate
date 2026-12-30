import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/pi-roam/v1";
import { workerScripts } from "@earendil-works/pi-roam/v1/testing";
import { build } from "../build.mjs";
import { main } from "../source/access.ts";

const pin = { project: "pilot", session: "standing" };
test("only live direct project standing, known non-ended main; no cached permission", () => {
	const live = () => ({ value: { kind: "live" } });
	const ref = { session: { value: pin.session }, granted: new Set(["read"]), state: live() };
	const slot = { kind: "ultimate.agent.standing", depth: 1, implements: "", ref, granted: new Set(["read"]) };
	const info = { workspace: pin.session, parent: pin.project, present: true };
	const held = { here: { info: { value: info }, state: live() }, agent: { state: live() }, things: new Map([[slot.kind, [slot]]]) };
	const settings = { known: true, main: "1", ended: false };
	const read = () => main(pin, pin.session, held, settings);
	assert.equal(read(), "1");
	for (const session of ["global", "branch", "ordinary", "other-standing", "replacement"])
		assert.equal(main(pin, session, held, settings), undefined);
	for (const value of [null, undefined]) {
		assert.equal(main(pin, pin.session, value, settings), undefined);
		assert.equal(main(pin, pin.session, held, value), undefined);
	}
	for (const [target, key, next] of [
		[ref.session, "value", null], [ref.session, "value", "replacement"], [slot, "depth", 0], [slot, "depth", 2],
		[settings, "known", false], [settings, "ended", true], [info, "parent", "other"], [info, "present", false],
		[ref.state.value, "kind", "loading"], [held.agent.state.value, "kind", "failed"], [held.here.state.value, "kind", "ended"],
		[slot, "granted", new Set()], [ref, "granted", new Set()], [held, "things", new Map()],
	]) {
		const previous = target[key];
		target[key] = next;
		assert.equal(read(), undefined);
		target[key] = previous;
	}
	held.things.get(slot.kind).push({ ...slot, granted: new Set() });
	assert.equal(read(), undefined);
});

// Run the landed tests on the generated modules. Only the imports and fixture guard change.
const tmp = mkdtempSync(join(import.meta.dirname, "../out-"));
const root = join(tmp, "artifact");
mkdirSync(root);
const pkg = join(root, "pilot");
test.after(() => rmSync(tmp, { recursive: true }));
build(pkg, pin);
test("self-contained, deterministic, default-off worker; no native dispatch references", async () => {
	const [script, ...rest] = await workerScripts(root, BACKGROUND_CONTEXT);
	assert.equal(rest.length, 0);
	assert.equal(script.built.kind, "script");
	const manifest = JSON.parse(readFileSync(join(pkg, "plugin.json")));
	assert.equal(manifest.name, "project.factory");
	assert.equal(manifest.default, "off");
	assert.throws(() => build(pkg, pin));
	assert.throws(() => build(join(tmp, "bad"), { ...pin, other: "extra" }));
	const second = join(tmp, "second");
	build(second, pin);
	for (const name of readdirSync(pkg, { recursive: true })) {
		if (name === "docs") continue;
		const text = readFileSync(join(pkg, name), "utf8");
		assert.equal(text, readFileSync(join(second, name), "utf8"));
		assert.doesNotMatch(text, /from "\.\.\//);
		if (name !== "access.ts") assert.doesNotMatch(text, /ultimate__agent__standing__factory/);
	}
	assert.equal((await import(join(pkg, "factory.ts"))).FACTORY, "project_factory__manage");
});

const repo = join(import.meta.dirname, "../..");
const fixtures = join(tmp, "helpers");
mkdirSync(fixtures);
for (const name of ["plugin", "card-state", "questions", "said"]) cpSync(join(repo, `plugins/ask/${name}.ts`), join(fixtures, `${name}.ts`));
cpSync(join(repo, "tests/factory-receipt.mjs"), join(tmp, "factory-receipt.mjs"));
for (const file of ["factory.test.mjs", "factory-worker.smoke.mjs"]) {
	const suite = readFileSync(join(repo, "tests", file), "utf8")
		.replaceAll("../plugins/agent/", "./artifact/pilot/")
		.replaceAll(/\.\.\/plugins\/(?:automations\/(?:own|contract)|ask\/contract)\.ts/g, "./artifact/pilot/client.ts")
		.replaceAll("../plugins/ask/", "./helpers/")
		.replaceAll('factoryTool((key) => key === "1", "standing")', 'factoryTool((key) => key === "1", "standing", async () => {})');
	writeFileSync(join(tmp, file), suite);
	test(`packaged ${file}`, () => {
		// Independent clocks: each upstream suite owns its own mock Date.
		execFileSync(process.execPath, ["--experimental-strip-types", "--test", join(tmp, file)], {
			stdio: "inherit", env: { ...process.env, NODE_TEST_CONTEXT: undefined },
		});
	});
}

test("withdrawal after a valid reminder stops the send and retry never rearms", async () => {
	const { factoryTool } = await import(join(pkg, "factory-tool.ts"));
	const { CREATE, MANAGE, DISCOVER, FACTORY } = await import(join(pkg, "factory.ts"));
	const { inputDraft } = await import("@earendil-works/pi-roam/v1/harness");
	const { receipt } = await import(join(tmp, "factory-receipt.mjs"));
	let active = true, ledger;
	const calls = [];
	const tool = factoryTool(key => key === "1", pin.session, async () => {
		if (!active) throw Error("Revoked");
	});
	const api = {
		conversationId: 1, taskId: 7,
		agent: () => ({ callable: [FACTORY, CREATE, MANAGE, DISCOVER].map(name => ({ name })) }),
		commit: f => f({
			doc: ({ definition }) => {
				if (definition.kind === "pi.live") return { run: { inputs: [1] } };
				assert.equal(definition.kind, "project.factory.factory");
				return ledger ??= definition.initial();
			},
			submission: () => ({ type: "input", status: "placed", entry: 1 }),
			entry: () => inputDraft({ kind: "person", person: "fixture", name: "Fixture" }, "assign", []).entry,
		}),
		executeTool: async (name, args) => {
			const action = name === MANAGE ? args.order.action : name;
			calls.push(action);
			if (name === CREATE) active = false;
			const data = {
				[DISCOVER]: { grids: [{ grid: "local", name: "Local" }] },
				fit: { settings: { frozen: false }, hourlyRemaining: null, routes: [{ id: "core", state: "ready" }],
					workers: [{ id: "w", sector: "core", run: "idle", open: 0 }] },
				[CREATE]: receipt(args, 0),
			};
			return { structured: true, structuredOutput: data[action] };
		},
	};
	const context = { value: () => ({ root: async f => f({ get: () => ({ askers: () => ({ asker: "fixture" }) }) }) }) };
	const assign = () => tool.execute({ action: "assign", grid: "local", sector: "core", worker: "w", key: "one", title: "Test", details: "Test" }, api, context);
	assert.match((await assign()).structuredOutput, /Tracking stopped/);
	assert.equal(ledger.jobs[0].watch.ids.length, 1);
	active = true;
	assert.match((await assign()).structuredOutput, /Already reserved/);
	assert.deepEqual(calls, [DISCOVER, "fit", CREATE, DISCOVER, "fit"]);
});
