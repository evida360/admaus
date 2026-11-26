import { h, signIn } from "./common.js";

// Already signed in to the workspace in this browser (and not here with a fresh link)? Go straight in.
const hasTicket = new URLSearchParams(location.hash.slice(1)).has("ticket");
const session = hasTicket ? null : await fetch("/api/auth/session", { credentials: "same-origin" }).then((r) => (r.ok ? r.json() : null), () => null);
if (session?.kind === "session" && session.team) location.replace("/");
else signIn(document.getElementById("root"), {
  base: "/team",
  title: "Sign in to your workspace",
  subtitle: "Enter the email your admin invited. We'll send you a one-time code.",
  foot: ["Manage the workspace? ", h("a", { href: "/admin/" }, "Open the admin panel")],
  onSignedIn: (result) => { location.replace(result.redirect || "/"); },
});
