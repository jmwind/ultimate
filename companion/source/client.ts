// Read-only client declarations, never served here. The build appends the exact AskedBy v1 remote.
import { arr, int, type JsonValue, method, obj, opt, PersonId, plugin, Server, SessionId } from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";

export const automationsPlugin = plugin("ultimate.automations");
export const YES = "Yes";
export type AnswerData = {
	questions: { kind: string; text: string }[];
	reply: { note?: string; answers: { question: string; answer: string }[] };
};
export const AnswerEntry = plugin("ultimate.ask").entry<AnswerData>("answer");
export type FiredData = {
	automation: string;
	name: string;
	text: string;
	person: PersonId | null;
	also?: PersonId[];
	bySelf?: true;
	news?: JsonValue;
};
export const Fired = automationsPlugin.entry<FiredData>("fired");
