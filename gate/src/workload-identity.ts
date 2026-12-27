// Claude without a stored key: the job's GitHub identity exchanged for a short-lived Anthropic token.
// https://platform.claude.com/docs/en/manage-claude/wif-reference
import { z } from "zod";

type Env = Record<string, string | undefined>;

type Send = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

const AUDIENCE = "https://api.anthropic.com";

const TIMEOUT_MS = 30_000;

const Identity = z.object({ value: z.string().min(1) });

const Exchanged = z.object({ access_token: z.string().min(1), expires_in: z.number().positive() });

/** Set up when the workflow names a federation rule and its organization. An API key wins over it. */
export const hasWorkloadIdentity = (env: Env = process.env) => Boolean(env.ANTHROPIC_FEDERATION_RULE_ID?.trim() && env.ANTHROPIC_ORGANIZATION_ID?.trim());

async function exchange(env: Env, send: Send): Promise<z.infer<typeof Exchanged>> {
  const url = env.ACTIONS_ID_TOKEN_REQUEST_URL;

  if (!url) throw new Error("Anthropic workload identity needs a GitHub Actions job with `id-token: write`: run `shepherd workflows --upgrade --anthropic-oidc`");
  const identity = await send(`${url}&audience=${encodeURIComponent(AUDIENCE)}`, { headers: { authorization: `Bearer ${env.ACTIONS_ID_TOKEN_REQUEST_TOKEN}` }, signal: AbortSignal.timeout(TIMEOUT_MS) });

  if (!identity.ok) throw new Error(`GitHub gave no identity token (${identity.status})`);
  const optional = { service_account_id: env.ANTHROPIC_SERVICE_ACCOUNT_ID?.trim(), workspace_id: env.ANTHROPIC_WORKSPACE_ID?.trim() };

  const granted = await send(`${AUDIENCE}/v1/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    signal: AbortSignal.timeout(TIMEOUT_MS),
    body: JSON.stringify({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: Identity.parse(await identity.json()).value,
      federation_rule_id: env.ANTHROPIC_FEDERATION_RULE_ID?.trim(),
      organization_id: env.ANTHROPIC_ORGANIZATION_ID?.trim(),
      ...Object.fromEntries(Object.entries(optional).filter(([, v]) => v)),
    }),
  });

  // Anthropic names no reason in the answer: the Console's authentication history does.
  if (!granted.ok) throw new Error(`Anthropic refused the workload identity (${granted.status}): see the authentication history at https://platform.claude.com/keys/workload-identity?tab=history`);

  return Exchanged.parse(await granted.json());
}

/** A fetch that signs each request with a workload identity token, exchanged again before it runs out: a review can outlast one. */
export function workloadIdentityFetch(env: Env = process.env, send: Send = fetch, now: () => number = Date.now) {
  let token = { value: "", until: 0 };

  // shortcut: two requests at once may each exchange, which costs a call; share the promise if a review ever sends many together.
  const current = async () => {
    if (now() >= token.until) {
      const started = now();
      const t = await exchange(env, send);

      token = { value: t.access_token, until: started + t.expires_in * 800 };
    }

    return token.value;
  };

  const signed: Send = async (input, init) => {
    const headers = new Headers(init?.headers);

    headers.delete("x-api-key");
    headers.set("authorization", `Bearer ${await current()}`);

    return send(input, { ...init, headers });
  };

  // Bun's fetch type also carries preconnect; the client never calls it.
  return Object.assign(signed, { preconnect: fetch.preconnect });
}
