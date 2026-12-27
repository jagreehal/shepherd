// Credentials taken out of everything Shepherd posts, logs or saves.
import { z } from "zod";

// Logs put an escape's letter straight against a value (`\nghp_…`), so a prefix long enough to stand alone takes no word
// boundary. `sk-` and `gsk_` take one: `task-…` and `risk-…` are words.
const CREDENTIALS = [
  // A private key, whole or cut short: its header, then lines of base64 with up to 60 characters of log prefix between them.
  /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----(?:(?!-----)[\s\S]){0,60}?[A-Za-z0-9+/=]{32,}(?:(?:(?!-----)[\s\S]){0,60}?[A-Za-z0-9+/=]{16,})*(?:(?:(?!-----)[\s\S]){0,60}-----END [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----)?/g,
  /ghs_[A-Za-z0-9]{1,40}_eyJ[\w.-]{10,8000}/g, // a GitHub App token that carries a JSON web token
  /eyJ[\w-]{10,4000}\.eyJ[\w-]{10,4000}\.[\w-]{10,4000}/g, // a JSON web token
  /gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{11,}/g,
  /sk-ant-[\w-]{20,}|\bsk-[\w-]{20,}|\bgsk_[A-Za-z0-9]{20,}|\b[sr]k_live_[A-Za-z0-9]{16,}/g,
  /(?<![A-Z0-9])A[KS]IA[A-Z0-9]{16}(?![A-Z0-9])/g, // an AWS access key id
  /xox[a-z]-[A-Za-z0-9-]{10,}/g, // Slack
  /\bAIza[\w-]{35}\b/g, // Google
];

/** Deterministic redaction of anything that could be a credential before it reaches GitHub. */
export function scrub(text: string): string {
  const keys = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "GH_TOKEN", "GITHUB_TOKEN", "CODEX_API_KEY", "OPENAI_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "OPENCODE_API_KEY", "OPENROUTER_API_KEY", "GROQ_API_KEY", "MISTRAL_API_KEY", "AI_GATEWAY_API_KEY", "AWS_BEARER_TOKEN_BEDROCK", "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN", "TYPESAFE_API_KEY", "OTEL_EXPORTER_OTLP_HEADERS", "SHEPHERD_NOTIFY_WEBHOOK", "OPENAI_COMPATIBLE_API_KEY", "DEEPSEEK_API_KEY", "OLLAMA_API_KEY"];

  const values = keys.flatMap((k) => {
    const v = process.env[k];

    return v ? [v] : [];
  }).sort((a, b) => b.length - a.length);

  for (const v of values) text = text.split(v).join("[redacted]");

  return CREDENTIALS.reduce((t, re) => t.replace(re, "[redacted]"), text);
}

type EvidenceValue = string | number | boolean | null | undefined | EvidenceValue[] | { [key: string]: EvidenceValue };

type EvidenceBundle = { [key: string]: EvidenceValue };

/** Redact string values before JSON escaping so evidence preserves its structure. */
export const scrubJson = (value: EvidenceBundle): string => JSON.stringify(value, (_k, v) => {
  const text = z.string().safeParse(v);

  return text.success ? scrub(text.data) : v;
}, 2);
