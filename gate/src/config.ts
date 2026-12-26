// Every setting gate reads, resolved in one place. A non-blank environment variable wins, then the policy on the
// default branch, then the built-in default. Settings live in the policy file so a change to one is reviewed like
// any policy change; only the model (SHEPHERD_MODEL) and the OpenAI-compatible endpoint have variables. Secrets never go in the policy: they are env-only, and
// `shepherd gate config` reports them as set or unset, never their values.
import type { Policy } from "./policy.ts";

/** Credentials gate reads. Env-only, never printed. */
export const SECRETS = ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "OPENCODE_API_KEY", "OPENROUTER_API_KEY", "GROQ_API_KEY", "MISTRAL_API_KEY", "DEEPSEEK_API_KEY", "AI_GATEWAY_API_KEY", "AWS_BEARER_TOKEN_BEDROCK", "CLAUDE_CODE_OAUTH_TOKEN", "CODEX_API_KEY", "TYPESAFE_API_KEY", "OPENAI_COMPATIBLE_API_KEY", "OLLAMA_API_KEY", "OTEL_EXPORTER_OTLP_HEADERS", "SHEPHERD_NOTIFY_WEBHOOK", "GH_TOKEN"];

type Env = Record<string, string | undefined>;

export type Settings = Pick<Policy, "model" | "backends" | "pricing" | "provider" | "guard" | "max_output_tokens" | "effort" | "cli" | "label" | "notify" | "telemetry" | "house_rules_chars" | "advise_on_deny">;

export type GuardSettings = NonNullable<Settings["guard"]>;

/** autotel's guard shorthand, in the order gate has always written it. */
export function guardShorthand(g: GuardSettings): string {
  return [
    g.budget_usd !== undefined && `budget:$${g.budget_usd}`,
    g.tokens !== undefined && `tokens:${g.tokens}`,
    g.loop !== undefined && `loop:${g.loop}`,
    g.max_tools !== undefined && `max-tools:${g.max_tools}`,
    g.timeout !== undefined && `timeout:${g.timeout}`,
  ]
    .filter(Boolean)
    .join(",");
}

export const DEFAULT_GUARD: GuardSettings = { budget_usd: 2, tokens: "3m", loop: "4/12", max_tools: 80, timeout: "15m" };

/** Each setting: its policy key (as `shepherd gate config` shows it), the variables that override it, its value in a policy, and its default. "" is unset. */
const SETTINGS = {
  model: { key: "model", env: ["SHEPHERD_MODEL"], from: (p: Settings) => p.model, fallback: "claude-opus-5" },
  backends: { key: "backends", env: [], from: (p: Settings) => p.backends?.join(","), fallback: "api" },
  pricing: { key: "pricing", env: [], from: (p: Settings) => p.pricing && JSON.stringify(p.pricing), fallback: "" },
  region: { key: "provider.region", env: ["AWS_REGION"], from: (p: Settings) => p.provider?.region, fallback: "" },
  base_url: { key: "provider.base_url", env: ["OPENAI_COMPATIBLE_BASE_URL"], from: (p: Settings) => p.provider?.base_url, fallback: "" },
  anthropic_base_url: { key: "provider.anthropic_base_url", env: ["ANTHROPIC_BASE_URL"], from: (p: Settings) => p.provider?.anthropic_base_url, fallback: "" },
  vertex_project: { key: "provider.vertex_project", env: ["ANTHROPIC_VERTEX_PROJECT_ID"], from: (p: Settings) => p.provider?.vertex_project, fallback: "" },
  vertex_region: { key: "provider.vertex_region", env: ["CLOUD_ML_REGION"], from: (p: Settings) => p.provider?.vertex_region, fallback: "global" },
  // A partial `guard:` keeps the default for every rule it leaves out.
  guard: { key: "guard", env: [], from: (p: Settings) => p.guard && guardShorthand({ ...DEFAULT_GUARD, ...p.guard }), fallback: guardShorthand(DEFAULT_GUARD) },
  max_output_tokens: { key: "max_output_tokens", env: [], from: (p: Settings) => p.max_output_tokens?.toString(), fallback: "" },
  effort: { key: "effort", env: [], from: (p: Settings) => p.effort, fallback: "" },
  claude_model: { key: "cli.claude_model", env: [], from: (p: Settings) => p.cli?.claude_model, fallback: "" },
  codex_model: { key: "cli.codex_model", env: [], from: (p: Settings) => p.cli?.codex_model, fallback: "" },
  label: { key: "label", env: [], from: (p: Settings) => p.label, fallback: "" },
  notify_on: { key: "notify.on", env: [], from: (p: Settings) => p.notify?.on?.join(","), fallback: "REFUSED,ESCALATE,ERROR" },
  telemetry_endpoint: { key: "telemetry.endpoint", env: ["OTEL_EXPORTER_OTLP_ENDPOINT"], from: (p: Settings) => p.telemetry?.endpoint, fallback: "" },
  telemetry_service: { key: "telemetry.service", env: ["OTEL_SERVICE_NAME"], from: (p: Settings) => p.telemetry?.service, fallback: "shepherd" },
  house_rules_chars: { key: "house_rules_chars", env: [], from: (p: Settings) => p.house_rules_chars?.toString(), fallback: "48000" },
  advise_on_deny: { key: "advise_on_deny", env: [], from: (p: Settings) => p.advise_on_deny?.toString(), fallback: "false" },
};

export type Setting = keyof typeof SETTINGS;

export type Resolved = { value: string; source: "env" | "policy" | "default"; key: string; env: string };

/** One setting: the first non-blank variable, else the policy's value, else the default. */
export function resolve(name: Setting, policy: Settings = {}, env: Env = process.env): Resolved {
  const s = SETTINGS[name];
  const fromEnv = s.env.find((k) => env[k]?.trim());

  if (fromEnv) return { value: env[fromEnv]!.trim(), source: "env", key: s.key, env: fromEnv }; // SAFETY: find() matched a non-blank env[fromEnv]

  const fromPolicy = s.from(policy);

  return fromPolicy !== undefined && fromPolicy !== "" ? { value: fromPolicy, source: "policy", key: s.key, env: s.env[0] ?? "" } : { value: s.fallback, source: "default", key: s.key, env: s.env[0] ?? "" };
}

let active: Settings = {};

/** Make the trusted policy's settings the ones every later read sees. Until then, reads see the environment and the defaults. */
export function useSettings(policy: Settings): void {
  active = policy;
}

/** A setting's effective value, read when it is used, so a variable set later still wins. "" is unset. */
export const setting = (name: Setting): string => resolve(name, active).value;

/** Every setting, with where it came from, and every secret as set or unset. What `shepherd gate config` prints. */
export function effectiveConfig(policy: Settings = active, env: Env = process.env) {
  // A URL's user:password is a credential: shown redacted, like the secrets below. Up to the authority's last `@`,
  // so a password holding a raw `@` is redacted whole.
  const shown = (name: Setting) => {
    const r = resolve(name, policy, env);

    return { ...r, value: r.value.replace(/\/\/[^/\s]*@/, "//[redacted]@") };
  };

  // SAFETY: Object.keys of the SETTINGS literal is exactly Setting.
  const names = Object.keys(SETTINGS) as Setting[];

  return {
    settings: Object.fromEntries(names.map((k) => [k, shown(k)])),
    secrets: Object.fromEntries(SECRETS.map((k) => [k, env[k]?.trim() ? "set" : "unset"])),
  };
}

/** One line naming every setting that did not come from its default, for the start of a review log. */
export function configSummary(policy: Settings = active, env: Env = process.env): string {
  const changed = Object.values(effectiveConfig(policy, env).settings).filter((r) => r.source !== "default");

  return `config: ${changed.length ? changed.map((r) => `${r.key} from ${r.source === "env" ? r.env : "policy"}`).join(", ") : "all defaults"} (shepherd gate config shows every value)`;
}
