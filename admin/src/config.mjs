// Runtime configuration, read once from the environment. Every value is validated so a typo fails at start-up,
// not at the first sign-in.
import { readFileSync } from "node:fs";

const fail = (message) => { throw new Error(`admaus configuration: ${message}`); };

function origin(raw, name) {
  let url;
  try { url = new URL(raw ?? ""); } catch { fail(`${name} must be an https origin, like https://team.example.com:8444`); }
  if (url.protocol !== "https:" || url.pathname !== "/" || url.search || url.hash || url.username) fail(`${name} must be an exact https origin with no path`);
  return url.origin;
}

function secret(env) {
  const value = env.ADMAUS_SECRET_FILE ? readFileSync(env.ADMAUS_SECRET_FILE, "utf8").trim() : (env.ADMAUS_SECRET ?? "");
  if (!/^[A-Za-z0-9_-]{43,128}$/.test(value)) fail("ADMAUS_SECRET (or ADMAUS_SECRET_FILE) must be at least 256 bits of base64url; it is the same value as the server's OMB_CLOUD_BOOTSTRAP_SECRET");
  return value;
}

export function loadConfig(env = process.env) {
  const publicUrl = origin(env.ADMAUS_PUBLIC_URL, "ADMAUS_PUBLIC_URL");
  const teamId = env.ADMAUS_TEAM_ID ?? "";
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(teamId)) fail("ADMAUS_TEAM_ID must be letters, digits, dashes (same as OMB_CLOUD_TEAM_ID)");
  const teamName = (env.ADMAUS_TEAM_NAME ?? "").trim();
  // oxlint-disable-next-line no-control-regex
  if (!/^[^\x00-\x1f\x7f]{1,80}$/.test(teamName)) fail("ADMAUS_TEAM_NAME must be 1 to 80 characters (same as OMB_CLOUD_TEAM_NAME)");
  const machineId = env.ADMAUS_MACHINE_ID ?? "";
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{2,127}$/.test(machineId)) fail("ADMAUS_MACHINE_ID must be letters, digits, dashes (same as OMB_CLOUD_MACHINE_ID)");
  const [host, port] = (env.ADMAUS_LISTEN ?? "0.0.0.0:9080").split(/:(?=\d+$)/);
  const smtpUrl = env.ADMAUS_SMTP_URL?.trim() || null;
  const smtpFrom = env.ADMAUS_SMTP_FROM?.trim() || null;
  if (Boolean(smtpUrl) !== Boolean(smtpFrom)) fail("set both ADMAUS_SMTP_URL and ADMAUS_SMTP_FROM, or neither");
  return {
    publicUrl,
    // How this service reaches the MausBot server. Defaults to the public origin (through the same edge proxy).
    coreUrl: env.ADMAUS_CORE_URL ? origin(env.ADMAUS_CORE_URL, "ADMAUS_CORE_URL") : publicUrl,
    teamId, teamName, machineId,
    secret: secret(env),
    dataDir: env.ADMAUS_DATA_DIR ?? "/data",
    listen: { host, port: Number(port) },
    smtp: smtpUrl ? { url: smtpUrl, from: smtpFrom } : null,
  };
}
