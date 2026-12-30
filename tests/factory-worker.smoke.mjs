// With the plugins' Pi Roam peer present: exercise the actual tool against a fixture agent, no running Pi.
import assert from "node:assert/strict";
import { receipt } from "./factory-receipt.mjs";
import { AskedBy } from "../plugins/automations/own.ts";
import { Fired } from "../plugins/automations/contract.ts";
import test from "node:test";
import { inputDraft } from "@earendil-works/pi-roam/v1/harness";
import { replyOf } from "../plugins/ask/card-state.ts";
import { AnswerEntry } from "../plugins/ask/contract.ts";
import { checkQuestions, checkReply } from "../plugins/ask/questions.ts";
import { factoryTool, factorySection } from "../plugins/agent/factory-tool.ts";
import { FACTORY, MANAGE, DISCOVER, CREATE } from "../plugins/agent/factory.ts";

function fixtureContext() {
	const context = {
		rights: { asker: "fixture" },
		value: () => ({ root: async (fn) => fn({
			get: (type, params) => {
				assert.equal(type, AskedBy);
				assert.deepEqual(params, { session: "standing" });
				return { askers: (call) => {
					assert.deepEqual(call, { conversation: "1", task: 7 });
					return context.rights;
				} };
			},
		}) }),
	};
	return context;
}

test("standing main only, nested structured calls, session document and prompt gate", async () => {
	const context = fixtureContext();
	const tool = factoryTool((key) => key === "1", "standing");
	const agent = { callable: [FACTORY, MANAGE, DISCOVER, CREATE].map((name) => ({ name })) };
	let book;
	const api = {
		agent: () => agent,
		conversationId: 1, taskId: 7,
		commit: (change) => change({
			doc: ({ definition }) => definition.kind === "pi.live" ? { run: { inputs: [1] } } : (book ??= definition.initial()),
			submission: () => ({ type: "input", status: "placed", entry: 1 }),
			entry: () => inputDraft({ kind: "person", person: "fixture", name: "Fixture" }, "assign", []).entry,
		}),
		executeTool: async (name, args) => {
			const outputs = {
				[DISCOVER]: { grids: [{ grid: "local", name: "Local" }] },
				[CREATE]: receipt(args, 0),
				fit: {
					settings: { frozen: false },
					hourlyRemaining: null,
					routes: [{ id: "a", state: "ready" }],
					workers: [{ id: "w", sector: "a", run: "idle", open: 0 }],
				},
				assign: { id: "test" },
				result: { task: { id: "test", to: "w", state: "done", endedAt: 1, result: "ok", next: null, blocked: [] } },
			};
			return { structured: true, structuredOutput: outputs[name === MANAGE ? args.order.action : name] };
		},
	};
	assert.equal(factorySection.render({ agent: { callable: [] } }), undefined);
	assert.match(factorySection.render({ agent }), /eligible/);
	await assert.rejects(tool.execute({ action: "fit" }, { ...api, conversationId: 2 }, {}), /unavailable/);
	const run = async (input) => JSON.parse((await tool.execute(input, api, context)).structuredOutput);
	const assign = {
		action: "assign",
		grid: "local",
		sector: "a",
		worker: "w",
		title: "Test",
		details: "Fixture",
		key: "one",
	};
	assert.equal((await run(assign)).status, "Assigned");
	assert.equal((await run({ action: "check", key: "one" })).result, "ok");
});

test("only a person's exact current card Yes starts CORE workers before keyed dispatch", async (t) => {
	t.mock.timers.enable({ apis: ["Date"], now: 0 });
	const context = fixtureContext();
	const tool = factoryTool((key) => key === "1", "standing");
	const agent = { callable: [FACTORY, MANAGE, DISCOVER, CREATE].map((name) => ({ name })) };
	let book, entry;
	const run = { inputs: [1] };
	const workers = [];
	const calls = [];
	const reminders = [];
	const task = { id: "test", to: "w", state: "open", endedAt: null, next: null, blocked: ["question"] };
	const api = {
		agent: () => agent,
		conversationId: 1, taskId: 7,
		commit: (change) => change({
			doc: ({ definition }) => definition.kind === "pi.live" ? { run } : (book ??= definition.initial()),
			submission: () => ({ type: "input", status: "placed", entry: 1 }),
			entry: () => entry,
		}),
		executeTool: async (name, args) => {
			const action = name === MANAGE ? args.order.action : name;
			calls.push(action);
			if (name === CREATE) reminders.push(args);
			if (action === "spawn") {
				assert.deepEqual(args.order, { action, name: "Writer", role: "Editor", brief: "Proofread" });
				workers.push({ ...args.order, id: "w", sector: "core", run: "new", open: 0 });
			}
			const outputs = {
				[DISCOVER]: { grids: [{ grid: "local", name: "Local" }] },
				[CREATE]: receipt(args, reminders.length - 1),
				fit: {
					settings: { frozen: false, operatorsSpawn: true, maxAgents: 5 }, hourlyRemaining: null,
					routes: [{ id: "core", kind: "core", state: "ready" }], workers,
				},
				spawn: { id: "w" },
				assign: { id: "test" },
				result: { task },
			};
			return { structured: true, structuredOutput: outputs[action] };
		},
	};
	const call = async (input) => JSON.parse((await tool.execute(input, api, context)).structuredOutput);
	const plan = { grid: "local", workers: [{ name: "Writer", role: "Editor", brief: "Proofread" }] };
	const { question } = await call({ action: "plan", ...plan });
	assert.equal(question.kind, "confirm");
	assert.match(question.text, /Proofread/);
	const start = { action: "bootstrap", ...plan };
	await call({ ...start, approved: true });
	const questions = checkQuestions([question]);
	const answer = (chosen) => {
		const reply = replyOf(questions, { picks: [{ chosen: [chosen] }], note: "" });
		checkReply(reply, questions);
		entry = inputDraft({ kind: "person", person: "fixture", name: "Fixture" }, "answered", [], {
			kind: AnswerEntry.kind, data: { ask: "fixture", questions, reply },
		}).entry;
		return reply;
	};
	answer(1);
	await call(start);
	const reply = answer(0);
	reply.note = "Only after review";
	await call(start);
	delete reply.note;
	entry.data.author.kind = "plugin";
	await call(start);
	entry.data.author.kind = "person";
	run.inputs.push(2);
	await call(start);
	run.inputs.pop();
	await call({ ...start, workers: [{ name: "Writer", role: "Editor", brief: "Publish" }] });
	assert.equal(workers.length, 0);
	assert.equal((await call(start)).status, "Ready");
	assert.deepEqual(calls.slice(-3), ["spawn", DISCOVER, "fit"]);
	const job = { action: "assign", grid: "local", worker: "w", sector: "core", key: "one", title: "Draft", details: "Check" };
	const results = await Promise.all([call(job), call(job)]);
	assert.equal(results.filter((r) => r.status === "Assigned").length, 1);
	assert.equal(results.filter((r) => r.status.startsWith("Already reserved")).length, 1);
	assert.deepEqual(calls.filter((a) => ![DISCOVER, "fit"].includes(a)), ["spawn", CREATE, "assign"]);
	const replay = async (index) => {
		const input = JSON.parse(reminders[index].text.match(/with (\{.*\})\./)[1]);
		const { automation, name, text } = receipt(reminders[index], index);
		const data = { automation, name, text, person: "fixture" };
		const plugin = { kind: "plugin", plugin: "ultimate.automations", name: "Automations" };
		const fire = (change = {}, author = plugin) => {
			entry = inputDraft(author, text, [], { kind: Fired.kind, data: { ...data, ...change } }).entry;
		};
		t.mock.timers.setTime(Date.parse(reminders[index].at));
		if (!index) {
			const before = structuredClone(book);
			await call(input); // Current card answer, not a Fired entry.
			for (const change of [{ person: null }, { person: "other" }, { also: ["other"] }, { news: {} },
				{ bySelf: true }, { text: "wrong" }, { automation: "other" }, { name: "wrong" }]) {
				fire(change);
				await call(input);
			}
			fire({}, { ...plugin, plugin: "other" });
			await call(input);
			fire();
			for (const rights of [{}, { asker: "other" }, { asker: "fixture", also: ["other"] }]) {
				context.rights = rights;
				await call(input);
			}
			context.rights = { asker: "fixture" };
			run.inputs.push(2);
			await call(input);
			run.inputs.pop();
			await call({ ...job, key: "other" });
			assert.deepEqual(book, before);
			assert.equal(reminders.length, 1);
			assert.ok(!calls.includes("result"));
		}
		fire();
		const result = await call(input);
		assert.equal((await call(input)).status, "Stale wake");
		return result;
	};
	assert.equal((await replay(0)).reportBlock, true);
	assert.equal((await replay(1)).reportBlock, false);
	Object.assign(task, { state: "done", endedAt: 1, result: "ok", blocked: [] });
	assert.equal((await replay(2)).result, "ok");
	assert.deepEqual(reminders.map((r) => Date.parse(r.at) / 60_000), [2, 7, 17]);
});
