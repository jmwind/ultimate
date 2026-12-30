// Optional Kurowire boundary. Only nested calls on the project's main conversation, never a server identity.
export const DISCOVER = "pasevin__kurowire__grid__discover";
export const MANAGE = "pasevin__kurowire__grid__manage";
export const CREATE = "ultimate__automations__schedule__create";
export const FACTORY = "ultimate__agent__standing__factory";

export function available(callable: readonly { name: string }[]) {
	return [DISCOVER, MANAGE, CREATE, FACTORY].every((name) => callable.some((tool) => tool.name === name));
}

type Source = { person: string; fired?: { automation: string; name: string; text: string } };
type Watch = { session: string; person: string; ids: string[]; due: number; claimed: boolean };
type Job = { key: string; grid: string; worker: string; task: string | null; attempt: number; lastBlock?: string; watch?: Watch };
type Worker = { name: string; role?: string; brief?: string };
export type Ledger = {
	jobs: Job[];
	cursors: { grid: string; cursor: string }[];
	crews?: { grid: string; names: string[]; before?: string[] }[];
};
type Order = {
	action: "fit" | "plan" | "bootstrap" | "assign" | "check" | "review";
	grid?: string;
	workers?: readonly Worker[];
	worker?: string;
	sector?: string;
	offset?: number;
	key?: string;
	title?: string;
	details?: string;
	attempt?: number;
};
type Args = { [key: string]: string | number | Args };
export type Port = {
	session: string;
	approved(text: string): Promise<boolean>;
	call(name: string, args: Args): Promise<unknown>;
	commit<T>(change: (ledger: Ledger, source?: Source) => T): Promise<T>;
};

function record(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === "object" && !Array.isArray(value);
}
function id(value: unknown): value is string {
	return typeof value === "string" && value.length > 0 && value.length <= 200;
}

export const followUp =
	"Report finished work, stopped tracking or the follow-up limit. For Pending report only if reportBlock is true. Stay silent on other pending or stale wakes.";
const delays = [2, 5, 10, 20, 40, 60];
const stopped = {
	status: "Tracking stopped. Acceptance or completion unknown; never redispatch. Check access and reconcile.",
};

const unarmed = { status: "Tracking stopped. Reserved but not dispatched; reminder unknown. Reconcile, never redispatch." };
const margin = 15_000;
function message(key: string, attempt: number) {
	return {
		name: `Factory follow-up ${key.slice(0, 90)}`,
		text: `Call ${FACTORY} with ${JSON.stringify({ action: "check", key, attempt })}. ${followUp} Never assign.`,
	};
}

function matches(job: Job, session: string, source?: Source) {
	const { watch, key, attempt } = job;
	const expected = message(key, attempt);
	return watch && watch.session === session && watch.person === source?.person && source?.fired &&
		watch.ids.length === attempt + 1 && watch.ids[attempt] === source.fired.automation &&
		source.fired.name === expected.name && source.fired.text === expected.text && watch.due <= Date.now();
}

async function wake(port: Port, key: string, attempt: number) {
	const due = Date.now() + delays[attempt]! * 60_000;
	const at = new Date(due).toISOString();
	const expected = { ...message(key, attempt), session: port.session };
	const answer = await port.call(CREATE, { ...expected, at });
	const fields = {
		...expected, when: `once at ${at}`, next: at, state: "on", problem: "none",
		tells: "", judge: "", news: "", signIn: "", last: "",
	};
	if (!record(answer) || Object.keys(answer).length !== Object.keys(fields).length + 3 ||
		Object.entries(fields).some(([k, value]) => answer[k] !== value) ||
		typeof answer.madeBy !== "string" || typeof answer.setBy !== "string" ||
		!id(answer.automation) || !/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(answer.automation))
		throw Error("Unverified follow-up");
	const automation = answer.automation;
	await port.commit(({ jobs }, source) => {
		const row = jobs.find((job) => job.key === key)!;
		const watch = row.watch!;
		if (!watch.claimed || watch.ids.length !== attempt || due <= Date.now() + margin ||
			jobs.some((job) => job.watch?.ids.includes(automation)) ||
			(attempt ? !matches(row, port.session, source) : source?.person !== watch.person || source.fired))
			throw Error("Unsafe follow-up");
		watch.ids.push(automation);
		watch.due = due;
		watch.claimed = false;
		row.attempt = attempt;
	});
	if (due <= Date.now() + margin) throw Error("Late follow-up");
}

async function fit(port: Port, grid: string) {
	const data = await port.call(MANAGE, { grid, order: { action: "fit" } });
	if (!record(data) || !Array.isArray(data.routes) || !Array.isArray(data.workers) || !record(data.settings))
		throw Error("Invalid fit");
	const { settings, routes, workers, hourlyRemaining } = data;
	if (hourlyRemaining !== null && (typeof hourlyRemaining !== "number" || !Number.isInteger(hourlyRemaining)))
		throw Error("Invalid capacity");
	// The provider lists only standalone workers. Be stricter than its lock: don't queue behind other work.
	const ready = new Set<string>();
	for (const route of routes) {
		if (record(route) && id(route.id) && route.state === "ready") ready.add(route.id);
	}
	const eligible = [];
	if (settings.frozen === false && (hourlyRemaining === null || hourlyRemaining > 0)) {
		for (const w of workers) {
			if (
				record(w) &&
				id(w.id) &&
				id(w.sector) &&
				ready.has(w.sector) &&
				w.open === 0 &&
				(w.run === "idle" || w.run === "new")
			)
				eligible.push({ worker: w.id, sector: w.sector });
		}
	}
	return { settings, routes, workers, hourlyRemaining, eligible };
}

function terminal(state: unknown) {
	return state === "done" || state === "failed" || state === "cancelled";
}

async function review(port: Port, grid: string) {
	const cursor = await port.commit((book) => book.cursors.find((row) => row.grid === grid)?.cursor);
	const order: Args = { action: "review" };
	if (cursor !== undefined) order.cursor = cursor;
	const page = await port.call(MANAGE, { grid, order });
	if (
		!record(page) ||
		!Array.isArray(page.events) ||
		page.events.length > 100 ||
		typeof page.cursor !== "string" ||
		!/^\d{1,15}$/.test(page.cursor) ||
		typeof page.more !== "boolean" ||
		(page.more && page.cursor === cursor)
	)
		throw Error("Invalid review");
	const next = page.cursor;
	// Metadata only. Do not forward briefs, results or other free text from the event log.
	const events = page.events.map((event: unknown) => {
		if (
			!record(event) ||
			!terminal(event.state) ||
			!id(event.id) ||
			!id(event.to) ||
			!id(event.sector) ||
			!Number.isFinite(event.at) ||
			!Number.isFinite(event.endedAt)
		)
			throw Error("Invalid event");
		const { id: task, to, sector, state, at, endedAt } = event;
		return { id: task, to, sector, state, at, endedAt };
	});
	await port.commit((book) => {
		const row = book.cursors.find((each) => each.grid === grid);
		if (row?.cursor !== cursor) throw Error("Concurrent review");
		if (row) row.cursor = next;
		else book.cursors.push({ grid, cursor: next });
	});
	return { events, more: page.more };
}

async function discover(port: Port) {
	const found = await port.call(DISCOVER, {});
	if (!record(found) || !Array.isArray(found.grids)) throw Error("Invalid discovery");
	const grids = new Map<string, string>();
	for (const item of found.grids) {
		if (!record(item) || !id(item.grid) || !id(item.name) || grids.has(item.grid)) throw Error("Invalid grid");
		grids.set(item.grid, item.name);
	}
	return grids;
}

const normalized = (name: string) => name.normalize("NFKC").trim().toLowerCase();
const refused = { status: "No bootstrap. Check approval, access, CORE, capacity and existing workers." };

async function bootstrap(port: Port, grid: string, board: string, input: Order) {
	if (!input.workers?.length || input.workers.length > 20 || input.sector !== undefined) return refused;
	const workers = input.workers.map(({ name, role = "", brief = "" }) => ({ name, role, brief }));
	const names = workers.map(({ name }) => normalized(name));
	if (new Set(names).size !== workers.length || names.includes("")) return refused;
	for (const { name, role, brief } of workers) {
		if (name.trim() !== name || name.length > 60 || typeof role !== "string" || role.length > 60 ||
			typeof brief !== "string" || brief.length > 8_000) return refused;
	}

	// Bind the card to the board AND its ID. Keep all provider/agent text inside the code fence.
	const plan = JSON.stringify({ grid, board, workers }, null, 2).replaceAll("`", "\\u0060");
	const text = `May I create the following standalone workers on CORE (${workers.length} total)? The grid and workers receive their details; chat readers can see the plan. Worker runs can cost money. No tasks or timers yet.

\`\`\`json
${plan}
\`\`\``;
	if (text.length > 4_000) return { status: "Shorten the plan to fit one approval card" };
	const execute = input.action === "bootstrap";
	if (execute && !(await port.approved(text))) return refused;

	const created: { name: string; worker: string; sector: string }[] = [];
	const inspect = async () => {
		const { settings, routes, hourlyRemaining, workers: roster, eligible } = await fit(port, grid);
		const core = routes.filter((route) => route?.id === "core");
		const { maxAgents } = settings;
		// The roster omits operators and cell members: a lower bound only. Kurowire enforces the real cap.
		if (
			settings.frozen !== false || settings.operatorsSpawn !== true ||
			typeof maxAgents !== "number" || !Number.isSafeInteger(maxAgents) || maxAgents < 0 ||
			(maxAgents > 0 && roster.length + workers.length - created.length > maxAgents) ||
			(hourlyRemaining !== null && hourlyRemaining <= 0) ||
			core.length !== 1 || core[0].kind !== "core" || core[0].state !== "ready"
		) throw Error("CORE unavailable");
		const ids = new Set<string>();
		const seen = new Set<string>();
		for (const w of roster) {
			if (!record(w) || !id(w.id) || !id(w.name) || ids.has(w.id) || seen.has(normalized(w.name)))
				throw Error("Ambiguous roster");
			ids.add(w.id);
			seen.add(normalized(w.name));
		}
		if (names.slice(created.length).some((name) => seen.has(name))) throw Error("Name taken");
		for (const [index, { name, worker }] of created.entries()) {
			const match = roster.find((w) => w.id === worker);
			if (match?.name !== name || match.role !== workers[index]!.role ||
				!eligible.some((w) => w.worker === worker && w.sector === "core")) throw Error("Not ready");
		}
		return ids;
	};
	let ids = await inspect();
	// Reserve the whole plan in one session transaction. A lost reply fences further changes on this grid.
	const reserved = await port.commit((book) => {
		for (const crew of book.crews ?? []) {
			if (crew.grid === grid && (crew.before || crew.names.some((name) => names.includes(name)))) return false;
		}
		if (execute) {
			// Read back through the durable document; the initializer itself is detached.
			book.crews ??= [];
			book.crews.push({ grid, names, before: [...ids] });
		}
		return true;
	});
	if (!reserved) return { status: "Already reserved. Reconcile via fit; never retry." };
	if (!execute) return { question: { kind: "confirm", text } };
	try {
		for (const worker of workers) {
			const sent = await port.call(MANAGE, { grid, order: { action: "spawn", ...worker } });
			if (!record(sent) || !id(sent.id) || ids.has(sent.id)) throw Error("Unknown worker");
			if ((await discover(port)).get(grid) !== board) throw Error("Access changed");
			created.push({ name: worker.name, worker: sent.id, sector: "core" });
			ids = await inspect();
		}
		await port.commit(({ crews }) => {
			delete crews!.find((crew) => crew.grid === grid && crew.before !== undefined)!.before;
		});
		return { status: "Ready", workers: created };
	} catch {
		return { status: "Bootstrap interrupted. Reconcile the entire plan via fit; never retry or dispatch.", names };
	}
}

export async function factory(port: Port, input: Order) {
	const { action, grid, worker, sector, key, title, details, attempt, offset } = input;
	try {
		const grids = await discover(port);
		if (action === "plan" || action === "bootstrap") {
			const board = grid && grids.get(grid);
			return grid && board ? await bootstrap(port, grid, board, input) : refused;
		}
		if (action === "review" || action === "fit") {
			const reports = [];
			for (const [grid, name] of grids) {
				try {
					const data = action === "review" ? await review(port, grid) : await fit(port, grid);
					reports.push({ grid, name, data });
				} catch {
					reports.push({ grid, name, unavailable: true });
				}
			}
			return { reports };
		}
		if (!key || !/^[a-zA-Z0-9_-]{1,128}$/.test(key)) return { status: "Invalid request key" };
		if (action === "assign") {
			if (!grid || !grids.has(grid) || !worker || !sector || !title || !details) return { status: "Not dispatched" };
			const { eligible } = await fit(port, grid);
			if (!eligible.some((w) => w.worker === worker && w.sector === sector)) return { status: "No current fit" };
			// Reserve before either side effect. An interrupted call is never permission to send again.
			const refusal = await port.commit(({ jobs, crews }, source) => {
				if (!id(port.session) || !source || !id(source.person) || source.fired || attempt !== undefined) return "Not dispatched";
				if (jobs.some((job) => job.key === key)) return "Already reserved. Use check, never assign again.";
				if (crews?.some((crew) => crew.grid === grid && crew.before && !crew.before.includes(worker)))
					return "Bootstrap unresolved. Reconcile via fit; do not dispatch.";
				const watch = { session: port.session, person: source.person, ids: [], due: 0, claimed: true };
				jobs.push({ key, grid, worker, task: null, attempt: 0, watch });
				return null;
			});
			if (refusal) return { status: refusal };
			try {
				await wake(port, key, 0);
			} catch {
				return unarmed;
			}
			const sent = await port.call(MANAGE, { grid, order: { action, id: worker, sector, title, details, key } });
			if (!record(sent) || !id(sent.id)) return stopped;
			const task = sent.id;
			await port.commit(({ jobs }) => {
				jobs.find((job) => job.key === key)!.task = task;
			});
			return { status: "Assigned", key, task };
		}
		const job = await port.commit(({ jobs }, source) => {
			const row = jobs.find((each) => each.key === key);
			if (attempt !== undefined && row?.task) {
				if (attempt !== row.attempt || row.watch?.claimed) return null;
				if (offset !== undefined || !matches(row, port.session, source)) throw Error("Unverified wake");
			}
			if (!row) return undefined;
			// Nested document values cannot be used after this commit settles.
			const { grid, worker, task, watch } = row;
			return {
				grid, worker, task, attempt: row.attempt,
				watch: watch && { claimed: watch.claimed, receipts: watch.ids.length },
			};
		});
		if (job === null) return { status: "Stale wake" };
		if (job?.watch?.receipts === 0) return unarmed;
		if (!job?.task || !grids.has(job.grid)) return stopped;
		const order: Args = { action: "result", id: job.task };
		if (offset !== undefined) order.offset = offset;
		const result = await port.call(MANAGE, { grid: job.grid, order });
		if (!record(result) || !record(result.task)) return stopped;
		const task = result.task;
		if (
			task.id !== job.task ||
			task.to !== job.worker ||
			!Array.isArray(task.blocked) ||
			!task.blocked.every((reason) => typeof reason === "string")
		)
			return stopped;
		const ended = terminal(task.state);
		if (ended ? !Number.isFinite(task.endedAt) : task.state !== "open" || task.endedAt !== null) return stopped;
		if (
			task.next !== null &&
			(typeof task.next !== "number" || !Number.isSafeInteger(task.next) || task.next <= (offset ?? 0))
		)
			return stopped;
		// Compare sets without changing the provider's list in the answer.
		const block = ended || !task.blocked.length ? null : JSON.stringify([...new Set(task.blocked)].sort());
		const resultPage = { status: "Finished", state: task.state, result: task.result, next: task.next };
		const pending = { status: "Pending", state: task.state, blocked: task.blocked };
		if (attempt === undefined) {
			if (ended) return resultPage;
			return !job.watch || (job.watch.claimed && job.attempt < delays.length)
				? { ...pending, tracking: "Unverified or interrupted. Reconcile manually; never redispatch." }
				: pending;
		}
		const next = attempt + 1;
		const claim = await port.commit(({ jobs }, source) => {
			const row = jobs.find((each) => each.key === key)!;
			if (row.attempt !== attempt || row.watch?.claimed) return null;
			if (!matches(row, port.session, source)) throw Error("Unverified wake");
			// Consume this generation once. Only a verified receipt advances to the next.
			row.watch!.claimed = true;
			const reportBlock = block !== null && block !== row.lastBlock;
			if (ended || next >= delays.length) row.attempt = delays.length;
			if (block !== null && next < delays.length) row.lastBlock = block;
			else delete row.lastBlock;
			return { reportBlock };
		});
		if (!claim) return { status: "Stale wake" };
		if (ended) return resultPage;
		if (next >= delays.length) return { ...pending, status: "Follow-up limit reached; report pending work" };
		await wake(port, key, next);
		return { ...pending, ...claim };
	} catch {
		if (action === "plan" || action === "bootstrap") return refused;
		return action === "fit" || action === "review" ? { status: "Unavailable" } : stopped;
	}
}
