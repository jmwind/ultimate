export function receipt({ session, name, text, at }, n) {
	return {
		automation: `00000000-0000-7000-8000-${String(n).padStart(12, "0")}`,
		session, name, text, when: `once at ${at}`, next: at, state: "on", problem: "none",
		tells: "", judge: "", news: "", signIn: "", last: "", madeBy: "fixture", setBy: "fixture",
	};
}
