import { execFileSync } from "node:child_process";
import test from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as cleanup, until, Workspace, withTicks, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import { testHarness, testServer, TEST_MODEL_PROVIDER, owner } from "@earendil-works/pi-roam/v1/testing";
import { defineDoc, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins } from "@earendil-works/pi-roam/v1/worker/harness";
import { standing } from "./core/contract.ts";
import { build } from "../build.mjs";
import { factory, CREATE, DISCOVER } from "../../plugins/agent/factory.ts";
import { receipt } from "../../tests/factory-receipt.mjs";

// testHarness makes a session directly under its disposable Pi. Its parent stands in for the project.
test("SDK registration, code mode, revocation, restart and pin removal", async () => {
	const temp = mkdtempSync(join(import.meta.dirname, "../out-"));
	const pilot = join(temp, "project-factory");
	const core = join(temp, "core");
	const plugins = [core, pilot];
	const ctx = withAbortSignal(AbortSignal.timeout(25000), cleanup);
	let server, h;
	try {
		build(pilot);
		cpSync(join(import.meta.dirname, "core"), core, { recursive: true });
		cpSync(join(core, "manifest.json"), join(core, "plugin.json"));
		server = await testServer({ plugins: [...plugins, TEST_MODEL_PROVIDER] }, ctx);
		h = await testHarness(server, { plugins }, ctx);
		const by = await owner(server, ctx);
		const project = await server.host.root(async tx => (await tx.get(Things, {})).pi({}, tx), ctx);
		const role = (on) => server.host.root(async as => {
			const share = withTicks(await as.get(Workspace, { workspace: project }), "share");
			const party = { kind: "agent", session: h.session };
			if (on) await share.setRole({ party, role: "editor" }, as);
			else await share.unsetRole({ party }, as);
		}, ctx, { principal: by });
		await role(true);
		const { thing } = await server.host.root(async tx => makeThing(await tx.get(Things, {}), standing, {
			workspace: project, name: "Pilot", input: {}, by: { kind: "person", person: by.person },
		}, tx), ctx);
		await h.held(thing, () => true, ctx);
		const ask = async (expected, action = "fit", status = /reports/) => {
			const blocked = action === "native" || action === "missing";
			await until(await h.host.registry(HarnessPlugins, ctx), entries => entries.has("project.factory.management") === expected, ctx);
			const root = await (await h.harness(ctx)).durable.root(ctx);
			while ((await root.agent(ctx)).callable.some(t => t.name === "project_factory__manage") !== expected) {
				ctx.abortSignal.throwIfAborted();
				await new Promise(resolve => setImmediate(resolve));
			}
			const agent = await root.agent(ctx);
			if (expected) {
				for (const name of ["memory", "remember"]) assert.ok(agent.tools.some(t => t.name === name));
				assert.equal(agent.callable.some(t => t.name === "ultimate__agent__standing__factory"), action === "native");
			}
			const code = `return await tools.project_factory__manage({action:"${blocked ? "fit" : action}"})`;
			h.respond([fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" }), fauxAssistantMessage("ok")]);
			assert.equal((await h.ask("Fit", ctx)).status, "done");
			assert.equal(h.sections().has("project_factory_pilot"), expected && !blocked);
			assert.equal(h.results().at(-1).isError, !expected || blocked);
			assert.match(h.results().at(-1).text, expected ? status : /does not exist/);
		};
		const configure = async pin => {
			writeFileSync(join(pilot, "pin.ts"), `export const pin = ${JSON.stringify(pin)};`);
			await server.apply(ctx);
			await h.reload(ctx);
		};
		await ask(false);
		await configure({ project, session: "other" });
		await ask(false);
		await configure({ project: "other", session: h.session });
		await ask(false);
		await configure({ project, session: h.session });
		await ask(true);
		await ask(true, "review", /page-0/);
		const { durable } = await h.harness(ctx);
		assert.ok(h.results().at(-1).text.includes(`caller-${(await durable.root(ctx)).id}`));
		const secondary = await durable.createConversation({ ownership: { kind: "ownerless" } }, ctx);
		const agent = await secondary.agent(ctx);
		const tool = agent.callable.find(t => t.name === "project_factory__manage");
		// Session-wide extension: visible in another top-level conversation but must not execute there.
		assert.ok(tool);
		const section = agent.sections.find(s => s.key === "project_factory_pilot");
		assert.equal(await section.render({ agent, conversationId: secondary.id }, ctx), undefined);
		for (const owner of [undefined, 1]) {
			const api = { conversationId: secondary.id, agent: () => agent, commit: f => f({ conversation: () => ({ owner }) }) };
			await assert.rejects(tool.execute({ action: "fit" }, api, ctx), owner ? /subagent/ : /unavailable/);
		}
		await role(false);
		await ask(false);
		await role(true);
		await ask(true);
		await h.restart(ctx);
		await ask(true, "review", /page-1/);
		if (process.env.FACTORY_ROLLBACK === "1") {
			// Disposable SDK fixture only. Compare complete builds, never overlay files from two versions.
			const base = "6e3038cb9a8b779f1322445a4390a771bf002fe3";
			const archive = execFileSync("git", ["archive", base, "LICENSE", "plugins/agent", "plugins/automations/own.ts", "companion"], {
				cwd: join(import.meta.dirname, "../.."), maxBuffer: 10_000_000,
			});
			execFileSync("tar", ["-xf", "-"], { cwd: temp, input: archive });
			const legacy = await import(join(temp, "companion/build.mjs"));
			const pin = { project, session: h.session };
			for (const [builder, config, page] of [[legacy.build, pin, 2], [build, { ...pin, owner: by.person }, 3], [legacy.build, pin, 4]]) {
				await configure(null);
				await ask(false);
				rmSync(pilot, { recursive: true });
				builder(pilot, config);
				await server.apply(ctx);
				await h.reload(ctx);
				await ask(true, "review", new RegExp(`page-${page}`));
			}
			return;
		}
		const corePath = join(core, "worker.ts");
		const previous = readFileSync(corePath, "utf8");
		writeFileSync(corePath, previous.replace('fixture("ultimate__automations__schedule__create"),', ''));
		await server.apply(ctx);
		await h.reload(ctx);
		await ask(true, "missing", /unavailable/);
		writeFileSync(corePath, previous.replace('tools: [{ ...fixture("memory")', 'tools: [fixture("ultimate__agent__standing__factory"), { ...fixture("memory")'));
		await server.apply(ctx);
		await h.reload(ctx);
		await ask(true, "native", /unavailable/);
		await configure(null);
		await ask(false);
		await configure({ project, session: h.session });
		await ask(true, "native", /unavailable/);
		writeFileSync(corePath, previous);
		await server.apply(ctx);
		await h.reload(ctx);
		await ask(true, "review", /page-2/);
		await configure(null);
		await ask(false);
		const rolledBack = await (await (await h.harness(ctx)).durable.root(ctx)).agent(ctx);
		for (const name of ["memory", "remember"]) assert.ok(rolledBack.tools.some(t => t.name === name));
		assert.equal(h.errors.length, 0);
		assert.equal(server.errors.length, 0);
	} finally {
		await h?.close(cleanup);
		await server?.close(cleanup);
		rmSync(temp, { recursive: true });
	}
});

test("first bootstrap and assigned task checks survive SDK document commits", async () => {
	const ctx = withAbortSignal(AbortSignal.timeout(15000), cleanup);
	const server = await testServer({ plugins: [TEST_MODEL_PROVIDER] }, ctx);
	let h;
	try {
		h = await testHarness(server, { plugins: [] }, ctx);
		const { durable } = await h.harness(ctx);
		const doc = defineDoc({
			kind: "project.factory.factory", version: 1, scope: "session",
			initial: () => ({ jobs: [], cursors: [] }), checkpointWhen: () => true,
		});
		const workers = [];
		const port = {
			session: h.session,
			approved: async text => text === question.text,
			commit: change => durable.commit(async tx => change(await tx.doc(doc), { person: "owner" }), ctx),
			async call(name, args) {
				if (name === DISCOVER) return { grids: [{ grid: "local", name: "Local" }] };
				if (name === CREATE) return receipt(args, 1);
				const { order } = args;
				switch (order.action) {
					case "fit": return {
						settings: { frozen: false, operatorsSpawn: true, maxAgents: 2 }, hourlyRemaining: null,
						routes: [{ id: "core", kind: "core", state: "ready" }], workers,
					};
					case "spawn":
						workers.push({ ...order, id: "writer", sector: "core", run: "idle", open: 0 });
						return { id: "writer" };
					case "assign": return { id: "task" };
					case "result": return { task: {
						id: "task", to: "writer", state: "done", endedAt: 1, blocked: [], result: "Draft", next: null,
					} };
				}
				throw Error("Unexpected order");
			},
		};
		const plan = { grid: "local", workers: [{ name: "Writer" }] };
		const { question } = await factory(port, { action: "plan", ...plan });
		const setup = await factory(port, { action: "bootstrap", ...plan });
		assert.equal(setup.status, "Ready");
		const job = { action: "assign", key: "draft", worker: setup.workers[0].worker, sector: "core", grid: "local", title: "Draft", details: "Write" };
		assert.equal((await factory(port, job)).status, "Assigned");
		assert.deepEqual(await factory(port, { action: "check", key: job.key }), {
			status: "Finished", state: "done", result: "Draft", next: null,
		});
	} finally {
		await h?.close(cleanup);
		await server.close(cleanup);
	}
});
