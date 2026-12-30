import { allow, callerKeyOf, constant, defineFacet, deny, type PersonId, Workspace } from "@earendil-works/pi-roam/v1";
import { OwnerAccess } from "@earendil-works/pi-roam/v1/server";
import { Authority } from "./authority.ts";
import { pin } from "./pin.ts";

// No variable lookup: even the pinned worker can only check the configured owner.
export default defineFacet(host => {
	if (!pin?.owner) return;
	const target = pin;
	const callerKey = callerKeyOf({ kind: "person", person: pin.owner as PersonId });
	host.serve(Authority, ({ session }, _principal, _admitted, self) => {
		const { owner } = self.get(OwnerAccess, { callerKey });
		const { info } = self.get(Workspace, { workspace: session });
		return { current: async ({ person }) => person === target.owner && info.value.present && info.value.parent === target.project && owner.value === true };
	}, {
		admit: ({ session }, principal) => constant(principal.kind === "worker" && principal.session === session && session === target.session
			? allow({}) : deny("Pinned worker only")),
	});
});
