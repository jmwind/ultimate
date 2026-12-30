import { defineFacet, obj, unknown } from "@earendil-works/pi-roam/v1";
import { answered, defineTool, HarnessPlugins, thingHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { standing } from "./contract.ts";

const fixture = (name: string) => defineTool({
	name, description: "Fixture", parameters: obj({}), structuredOutputSchema: unknown(),
	execute: async () => answered({ grids: [{ grid: "local", name: "Local" }] }),
});
export default defineFacet((_host, self) => {
	thingHarness(self, standing, things => things.length ? {
		description: "Synthetic standing",
		tools: [{ ...fixture("memory"), direct: true }, { ...fixture("remember"), direct: true }],
	} : {});
	self.contribute(HarnessPlugins, [{ name: "fixture.providers", tools: [
		fixture("pasevin__kurowire__grid__discover"),
		fixture("ultimate__automations__schedule__create"),
		defineTool({
			name: "pasevin__kurowire__grid__manage", description: "Read-only fixture",
			parameters: obj({ grid: unknown(), order: unknown() }), structuredOutputSchema: unknown(),
			execute: async ({ order }, api) => {
				if (order.action === "fit") return answered({
					settings: { frozen: false }, hourlyRemaining: null, routes: [], workers: [],
				});
				if (order.action !== "review") throw Error("No writes in the registration test");
				return answered({
					cursor: String(Number(order.cursor ?? 0) + 1), more: false,
					events: [{ id: `page-${order.cursor ?? 0}`, to: `caller-${api.conversationId}`, sector: "core", state: "done", at: 0, endedAt: 1 }],
				});
			},
		}),
	] }]);
});
