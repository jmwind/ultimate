import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const here = import.meta.dirname;
const read = name => readFileSync(join(here, name), "utf8");
const native = "ultimate__agent__standing__factory";
const adapt = file => read(`../plugins/agent/${file}`).replaceAll(native, "project_factory__manage");

// Fail the build if the adapter's insertion points change under it.
function once(source, pattern, replacement) {
	const match = source.match(pattern);
	if (!match || source.split(match[0]).length !== 2) throw Error(`Review factory adapter: ${pattern}`);
	return source.replace(pattern, replacement);
}

function adapter() {
	let tool = adapt("factory-tool.ts").replaceAll("agentPlugin", "factoryPlugin");
	tool = once(tool, /import \{ Fired,[\s\S]*?from "\.\.\/ask\/contract.ts";/,
		'import { AnswerEntry, type AnswerData, AskedBy, automationsPlugin, Fired, type FiredData, YES } from "./client.ts";');
	tool = once(tool, /export function factoryTool\(isMain: .*session: SessionId\)/,
		'export function factoryTool(isMain: (conversation: string) => boolean, session: SessionId, guard: (api: ToolExecutionApi, context: Context) => Promise<void>)');
	tool = once(tool, /const guarded =/, `await guard(api, context);
			const inputSectors = input.sectors;
			const guarded = inputSectors !== undefined ||`);
	tool = once(tool, /"plan", "bootstrap",/, '"plan", "bootstrap", "resume", "reconcile",');
	tool = once(tool, /workers: opt/, 'sectors: opt(arr(obj({ name: str({ min: 1, max: 60 }), worker: Worker }), { min: 1, max: 20 })),\n\t\t\tworkers: opt');
	tool = once(tool, /call: async/, `owner: async person => !!pin?.owner && person === pin.owner &&
						chord(async ctx => (await ctx.get(Authority, { session })).current({ person: person as import("@earendil-works/pi-roam/v1").PersonId }, ctx), context),
					call: async`);
	tool = once(tool, /if \(answer\?\.author.kind !== "person"\)/, 'if (answer?.author.kind !== "person" || (inputSectors && answer.author.person !== rights?.asker))');
	tool = once(tool, /plan: grid/, 'For empty Core-only grid use plan then bootstrap with sectors [{name,worker:{name,role?,brief?}}] instead of workers; resume only Preparing with identical sectors; reconcile by grid reads only. CORE plan: grid');
	tool = once(tool, /- Only in a single/, `- For explicitly requested new isolated worktrees on an otherwise empty Core grid use sectors instead of workers. Ask the pinned Pi owner alone the exact plan question. Only their sole unqualified card Yes allows bootstrap. Preparing: resume the identical plan in that owner context only, at most as directed; never repeat bootstrap or ask again. On uncertainty use reconcile by grid, report receipts and gaps; no retries or dispatch.
- Only in a single`);
	tool = 'import { Authority } from "./authority.ts";\nimport { pin } from "./pin.ts";\n' + tool;
	return once(tool, /call: async \(name, args\) => \{/, '$&\n\t\t\t\t\t\tawait guard(api, context);');
}

function dispatcher() {
	let code = adapt("factory.ts");
	code = once(code, /crews\?: \{/, 'crews?: { structure?: string;');
	code = once(code, /"bootstrap" \|/, '"bootstrap" | "resume" | "reconcile" |');
	code = once(code, /workers\?: readonly Worker/, 'sectors?: readonly { name: string; worker: Worker }[];\n\tworkers?: readonly Worker');
	code = once(code, /approved\(text:/, 'owner(person: string): Promise<boolean>;\n\tapproved(text:');
	code = once(code, /const grids = await discover\(port\);/, `if (input.sectors !== undefined || action === "resume" || action === "reconcile")
			return await structure(port, input);
		const grids = await discover(port);`);
	return 'import { structure } from "./structure.ts";\n' + code + '\nexport type { Order };\nexport { discover, fit, normalized, record, id };\n';
}

export function build(dir, pin = null) {
	if (pin !== null && (!Object.hasOwn(pin, "project") || !Object.hasOwn(pin, "session") || pin.project === pin.session ||
		!Object.entries(pin).every(([key, id]) => ["project", "session", "owner"].includes(key) &&
			typeof id === "string" && /^[a-z0-9-]{1,80}$/.test(id))))
		throw Error("Expected one project and one standing session, optionally one owner");
	const remote = read("../plugins/automations/own.ts").match(/export const AskedBy = [\s\S]*?\n\}\);/)?.[0];
	if (!remote?.includes("version: 1,")) throw Error("Review AskedBy contract");
	const files = {
		"LICENSE": read("../LICENSE"),
		"plugin.json": read("source/manifest.json"),
		"pin.ts": `import type { Pin } from "./access.ts";\nexport const pin: Pin | null = ${JSON.stringify(pin)};\n`,
		"client.ts": `${read("source/client.ts")}\n${remote}\n`,
		"factory.ts": dispatcher(),
		"factory-tool.ts": adapter(),
		"docs/factories.md": adapt("docs/factories.md").replace("Never add an operator, links, a sector", "On this CORE path never add an operator, links, a sector").split("From the repository root:")[0] + read("source/recovery.md"),
	};
	for (const name of ["package.json", "tsconfig.json", "plugin.ts", "README.md", "access.ts", "worker.ts", "server.ts", "authority.ts", "structure.ts"]) files[name] = read(`source/${name}`);
	mkdirSync(dir); // Never mix with a previous package or overwrite a watched installation.
	mkdirSync(join(dir, "docs"));
	for (const [name, data] of Object.entries(files)) writeFileSync(join(dir, name), data);
}
if (import.meta.main) {
	mkdirSync(join(here, "out"), { recursive: true });
	build(join(here, "out/project-factory"), process.argv[2] ? JSON.parse(readFileSync(process.argv[2], "utf8")) : null);
}
