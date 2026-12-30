import { contribute, defineFacet, forbidden, untilAborted } from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { defineExtension, type Extension, WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
import { againAll, againWhen, HarnessPlugins, HeldThings, SessionHarness, SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { main, native, target } from "./access.ts";
import { factorySection, factoryTool } from "./factory-tool.ts";
import { available } from "./factory.ts";
import { pin } from "./pin.ts";
import { factoryPlugin } from "./plugin.ts";

export default defineFacet((host) => {
	contribute(host, factoryPlugin.id("pilot"), (self) => {
		const runtime = self.registry(WorkerRuntime);
		if (!pin || runtime.value.session !== pin.session) return;
		const held = self.registry(HeldThings);
		const harness = self.registry(SessionHarness);
		const settings = self.registry(SessionSettings);
		const offered = self.writable<readonly Extension[]>([]);
		self.contribute(HarnessPlugins, offered);
		self.onLive(async (ctx) => {
			const current = () => ctx.abortSignal?.aborted || runtime.value.ending ? undefined :
				main(pin, runtime.value.session, held.value, settings.value);
			const isMain = (key: string) => current() === key;
			const extension = defineExtension({
				name: factoryPlugin.id("management"),
				namespace: { name: "project_factory", description: "Manage the pinned project's factory." },
				tools: [factoryTool(isMain, runtime.value.session, async (api, context) => {
					// api.agent and api.registry are phase snapshots. Also check today's registry before every nested call.
					const open = harness.value;
					const conversation = await open?.durable.conversation(api.conversationId, context);
					const agent = await conversation?.agent(context);
					if (!open || open.closing || harness.value !== open || !agent || !available(agent.callable) ||
						!isMain(conversationKey(api.conversationId)) || native(api.registry.installed()) || native(agent.extensions))
						throw forbidden("Factory management unavailable in this conversation");
				})],
				sections: [{
					key: "project_factory_pilot",
					render: (input, context) => isMain(conversationKey(input.conversationId)) && !native(input.agent.extensions) ? factorySection.render(input, context) : undefined,
				}],
			});
			let stop = () => {};
			const refresh = () => {
				stop();
				if (ctx.abortSignal?.aborted) return;
				const pair = held.value;
				const session = target(pair);
				stop = againAll(
					againWhen([held], v => v), againWhen([settings], v => v),
					...(pair ? [againWhen([pair.here.state, pair.agent.state], v => v.kind), againWhen([pair.here.info], v => v)] : []),
					...(session ? [againWhen([session], v => v)] : []),
				)(refresh);
				offered.set(current() === undefined ? [] : [extension]);
			};
			try {
				refresh();
				await untilAborted(ctx);
			} finally {
				stop();
			}
		});
	});
});
