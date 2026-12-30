import { plugin, editor, str } from "@earendil-works/pi-roam/v1";
const core = plugin("ultimate.agent");
export const standing = core.thing("standing", {
	version: 2, make: { atLeast: editor, for: "people" }, override: true,
	state: { session: str() },
	ticks: { read: { label: core.messages({en:{read:"Read"}}).message("read"), gives: ["session"], atLeast: editor } },
});
