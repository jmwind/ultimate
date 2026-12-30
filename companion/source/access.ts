import type { KindName, NativeWatchable } from "@earendil-works/pi-roam/v1";
import type { Holding, SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";

export type Pin = { project: string; session: string; owner?: string };
const standing = "ultimate.agent.standing" as KindName;

// The private core contract isn't a dependency. Read only the granted session member of its nearest slot.
export function target(held: Holding | null | undefined) {
	const at = held?.things.get(standing)?.at(-1);
	if (!at || at.kind !== standing || at.implements !== "" || at.depth !== 1) return;
	const ref = at.ref as unknown as {
		state: NativeWatchable<{ kind: string }>;
		granted: ReadonlySet<string>;
		session?: NativeWatchable<string | null>;
	};
	if (ref.state.value.kind !== "live" || !at.granted.has("read") || !ref.granted.has("read")) return;
	return ref.session;
}

export function main(pin: Pin | null, session: string, held: Holding | null | undefined, settings: SessionSettings | null | undefined) {
	if (!pin || session !== pin.session || !settings?.known || settings.ended || !held) return;
	if (held.here.state.value.kind !== "live" || held.agent.state.value.kind !== "live") return;
	// HeldThing.workspace is the holder (the session), NOT the project. Depth one is its immediate parent.
	const info = held.here.info.value;
	if (!info.present || String(info.workspace) !== session || info.parent !== pin.project) return;
	if (target(held)?.value === session) return settings.main;
}

// Check all selected tools, including disabled ones, not just those offered in the current request.
export function native(extensions: readonly { tools?: readonly { name: string }[] }[]) {
	return extensions.some(extension => extension.tools?.some(tool => tool.name === "ultimate__agent__standing__factory"));
}
