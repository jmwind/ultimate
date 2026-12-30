import { discover, fit, id, MANAGE, normalized, type Order, type Port, record } from "./factory.ts";

type Sector = { name: string; worker: { name: string; role: string; brief: string } };
type Progress = {
	text: string; person: string; expires: number; resumes: number;
	phase: "checking" | "open" | "spawn" | "preparing" | "ready";
	opened: string[]; isolation: string[]; spawned: string[];
};
const refused = { status: "Structure unavailable or interrupted. Reconcile by grid; never retry or dispatch." };
function check(value: unknown): asserts value {
	if (!value) throw Error("Unverified structure");
}
function unique(values: string[]) {
	check(values.every(id) && new Set(values.map(normalized)).size === values.length);
}
function safe(value: unknown, max: number): asserts value is string {
	check(typeof value === "string" && value.length <= max && !/[\p{Cf}\p{Cc}\p{Zl}\p{Zp}]/u.test(value));
}
function path(value: unknown): asserts value is string {
	safe(value, 4096);
	check(value.startsWith("/") && value.slice(1).split("/").every(part => part && part !== "." && part !== ".." && part === part.trim()));
}
function planOf(input: Order) {
	check(input.sectors && input.sectors.length > 0 && input.sectors.length <= 20);
	const plan = input.sectors.map(({ name, worker }) => {
		const { role = "", brief = "" } = worker;
		for (const label of [name, worker.name]) {
			safe(label, 60);
			check(label && label === label.trim());
		}
		safe(role, 60);
		safe(brief, 8000);
		return { name, worker: { name: worker.name, role, brief } };
	});
	unique(["Core", ...plan.map(s => s.name)]);
	unique(plan.map(s => s.worker.name));
	return plan;
}

async function status(port: Port, grid: string) {
	const data = await port.call(MANAGE, { grid, order: { action: "status" } });
	check(record(data) && Array.isArray(data.sectors) && Array.isArray(data.agents) && record(data.settings));
	return { tasks: data.tasks, sectors: data.sectors, agents: data.agents, settings: data.settings };
}

// Accept only the empty Core baseline plus our own receipted changes. Fit alone omits operators and truncates briefs.
async function inspect(port: Port, grid: string, plan: Sector[], state: Progress) {
	const board = (await discover(port)).get(grid);
	safe(board, 200);
	const { routes, workers, settings, hourlyRemaining, eligible } = await fit(port, grid);
	const { tasks, sectors, agents, settings: current } = await status(port, grid);
	check(Array.isArray(tasks) && tasks.length === 0);
	const { maxAgents, hourly } = settings;
	check(settings.frozen === false && settings.operatorsSpawn === true &&
		typeof maxAgents === "number" && Number.isSafeInteger(maxAgents) && (maxAgents === 0 || maxAgents >= plan.length) &&
		typeof hourly === "number" && Number.isSafeInteger(hourly) && hourly >= 0 &&
		(hourly === 0 ? hourlyRemaining === null : hourlyRemaining !== null && hourlyRemaining > 0 && hourlyRemaining <= hourly));
	const keys = ["frozen", "operatorsSpawn", "maxAgents", "hourly", "operatorsMerge", "agentsPush", "agentsEditGlobals"];
	check(keys.every(k => current[k] === settings[k] && (typeof current[k] === "boolean" || k === "hourly" || k === "maxAgents")));
	const { opened, isolation, spawned } = state;
	check(sectors.length === opened.length + 1 && routes.length === sectors.length && agents.length === spawned.length && workers.length === agents.length);
	for (const rows of [sectors, routes, agents, workers]) unique(rows.map(row => row.id));
	for (const s of sectors) {
		const route = routes.find(r => r.id === s.id);
		check(route && Array.isArray(route.goals) && !route.goals.length && route.report === null && s.report === null);
		check(route.kind === s.kind && route.name === s.name && route.state === s.state && s.problem === "");
	}
	const core = sectors.find(s => s.id === "core");
	check(core?.name === "Core" && core.kind === "core" && core.state === "ready" && core.folder === "" &&
		core.workdir === "" && core.branch === "" && Number.isSafeInteger(core.at));
	const roots: string[] = [], branches: string[] = [];
	let preparing = false;
	for (const [i, sector] of opened.entries()) {
		const s = sectors.find(row => row.id === sector);
		check(s?.kind === "worktree" && s.name === plan[i]!.name);
		if (s.state === "preparing" && i === opened.length - 1 && !isolation[i] && !spawned.length) {
			preparing = true;
			continue;
		}
		check(s.state === "ready" && id(s.branch) && s.branch === s.branch.trim());
		path(s.folder);
		path(s.workdir);
		check(s.workdir === s.folder || s.workdir.startsWith(s.folder + "/"));
		const root = normalized(s.folder);
		check(roots.every(other => other !== root && !other.startsWith(root + "/") && !root.startsWith(other + "/")));
		roots.push(root);
		branches.push(s.branch);
		const evidence = JSON.stringify([s.branch, s.folder, s.workdir]);
		check(!isolation[i] || isolation[i] === evidence);
		isolation[i] = evidence;
	}
	unique(branches);
	for (const [i, worker] of spawned.entries()) {
		const a = agents.find(row => row.id === worker);
		const w = workers.find(row => row.id === worker);
		const { name, role, brief } = plan[i]!.worker;
		check(a?.kind === "worker" && a.sector === opened[i] && a.name === name && a.role === role && a.brief === brief &&
			w?.name === name && w.role === role && w.brief === brief.slice(0, 600) && eligible.some(e => e.worker === worker && e.sector === opened[i]));
	}
	const guardrails = Object.fromEntries(keys.map(k => [k, settings[k]]));
	const details = JSON.stringify({ grid, board, coreCreated: core.at, guardrails, sectors: plan }, null, 2).replaceAll("`", "\\u0060");
	const text = `May I open these new Git worktrees from current HEAD and create one standalone worker in each, leaving Core untouched? No coordinator, tasks or timers. Confirm no existing cells (blank goals are invisible). Ignored files may be copied. Chat readers and the grid can see details; worker runs cost money. Partial changes may remain. Allow up to six resumes within 30 minutes.\n\n\`\`\`json\n${details}\n\`\`\``;
	check(text.length <= 4000 && (!state.text || state.text === text));
	return { text, preparing };
}

export async function structure(port: Port, input: Order) {
	try {
		const { action, grid } = input;
		check(id(grid) && /^[a-zA-Z0-9_-]{1,100}$/.test(grid));
		const saved = await port.commit(book => book.crews?.find(c => c.grid === grid && c.structure)?.structure);
		if (action === "reconcile") {
			check(saved && (await discover(port)).has(grid));
			const { opened, spawned, phase } = JSON.parse(saved) as Progress;
			const { sectors, agents } = await status(port, grid);
			return { status: "Read only. Compare receipts and observations with the card. Never infer acceptance from names.",
				phase, opened, spawned, sectors: sectors.map(({ id, name, kind, state, problem }) => ({ id, name, kind, state, problem: !!problem })),
				agents: agents.map(({ id, name, kind, sector }) => ({ id, name, kind, sector })) };
		}
		check(Object.keys(input).every(k => ["grid", "action", "sectors"].includes(k)));
		const plan = planOf(input);
		const names = plan.map(s => normalized(s.worker.name));
		const person = await port.commit((_, source) => source && !source.fired ? source.person : undefined);
		check(id(person) && await port.owner(person));
		let previous = saved;
		const state: Progress = saved ? JSON.parse(saved) : {
			text: "", person, expires: Date.now() + 1_800_000, resumes: 0, opened: [], isolation: [], spawned: [], phase: "checking",
		};
		// Compare-and-swap the serialized receipt. An in-flight mutation is never resumable, even after a crash.
		const save = async (phase: Progress["phase"]) => {
			state.phase = phase;
			const next = JSON.stringify(state);
			await port.commit((book, source) => {
				check(source?.person === person && !source.fired && Date.now() < state.expires);
				const row = book.crews?.find(c => c.grid === grid);
				if (!previous) {
					check(!row);
					book.crews ??= [];
					book.crews.push({ grid, names, before: [], structure: next });
				} else {
					check(row?.structure === previous && row.before);
					row.structure = next;
					if (phase === "ready") delete row.before;
				}
			});
			previous = next;
		};
		if (action === "resume") {
			check(saved && state.person === person && state.phase === "preparing" && ++state.resumes <= 6 && Date.now() < state.expires);
			await inspect(port, grid, plan, state);
		} else {
			check(!saved && (action === "plan" || action === "bootstrap"));
			check(!await port.commit(book => book.crews?.some(c => c.grid === grid)));
			state.text = (await inspect(port, grid, plan, state)).text;
			if (action === "plan") return { question: { kind: "confirm", text: state.text } };
			check(await port.approved(state.text));
		}
		await save("checking");
		const { opened, spawned } = state;
		while (true) {
			const { preparing } = await inspect(port, grid, plan, state);
			check(await port.owner(person));
			if (preparing) {
				await save("preparing");
				return state.resumes < 6 ? { status: "Preparing", remaining: 6 - state.resumes } : refused;
			}
			if (spawned.length === plan.length) {
				await save("ready");
				return { status: "Ready", workers: spawned.map((worker, i) => ({ name: plan[i]!.worker.name, worker, sector: opened[i] })) };
			}
			const opening = opened.length < plan.length;
			const order = opening ? { action: "open", name: plan[opened.length]!.name } as const :
				{ action: "spawn", sector: opened[spawned.length]!, ...plan[spawned.length]!.worker } as const;
			await save(order.action);
			check(await port.owner(person) && Date.now() < state.expires);
			const sent = await port.call(MANAGE, { grid, order });
			check(record(sent) && id(sent.id) && sent.id !== "core" && !opened.includes(sent.id) && !spawned.includes(sent.id));
			(opening ? opened : spawned).push(sent.id);
			await save("checking");
		}
	} catch {
		return refused;
	}
}
