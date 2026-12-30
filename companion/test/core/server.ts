import { constant, defineFacet } from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import { standing } from "./contract.ts";
export default defineFacet(host => thingServer(host, standing, {
	implement: ({ workspace }) => ({ session: () => constant(workspace) }),
}));
