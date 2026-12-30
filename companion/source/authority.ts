import { bool, method, obj, PersonId, Server, SessionId } from "@earendil-works/pi-roam/v1";
import { factoryPlugin } from "./plugin.ts";

export const Authority = factoryPlugin.remote("authority", {
	version: 1,
	params: { session: SessionId },
	hostAddress: () => Server(),
	admission: obj({}),
	methods: { current: method(obj({ person: PersonId }), bool()) },
});
