import { expect, test } from "bun:test";
import { keySource } from "./llm.ts";
import { workloadIdentityFetch } from "./workload-identity.ts";

const env = { ANTHROPIC_FEDERATION_RULE_ID: "fdrl_1", ANTHROPIC_ORGANIZATION_ID: "org", ANTHROPIC_WORKSPACE_ID: " ", ACTIONS_ID_TOKEN_REQUEST_URL: "https://actions.example/token?v=1", ACTIONS_ID_TOKEN_REQUEST_TOKEN: "runner" };

test("each request carries an exchanged token, with a fresh GitHub identity once it runs out", async () => {
  const sent: { url: string; headers: Headers; body: string }[] = [];
  let clock = 0;
  let exchanges = 0;

  const send = async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);

    sent.push({ url, headers: new Headers(init?.headers), body: String(init?.body) });

    if (url.startsWith("https://actions.example")) return Response.json({ value: `jwt-${++exchanges}` });

    return url.endsWith("/v1/oauth/token") ? Response.json({ access_token: `token-${exchanges}`, expires_in: 600 }) : new Response("{}");
  };

  const signed = workloadIdentityFetch(env, send, () => clock);
  const ask = () => signed("https://api.anthropic.com/v1/messages", { method: "POST", headers: { "x-api-key": "stale", authorization: "Bearer workload-identity" } });

  await ask();
  await ask();
  clock = 600_000;
  await ask();

  const messages = sent.filter((s) => s.url.endsWith("/v1/messages"));

  expect(messages.map((m) => m.headers.get("authorization"))).toEqual(["Bearer token-1", "Bearer token-1", "Bearer token-2"]);
  expect(messages[0]?.headers.has("x-api-key")).toBe(false);
  expect(sent[0]?.url).toBe("https://actions.example/token?v=1&audience=https%3A%2F%2Fapi.anthropic.com");
  // A blank variable is left out: the API refuses an empty workspace.
  expect(JSON.parse(sent[1]!.body)).toEqual({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: "jwt-1", federation_rule_id: "fdrl_1", organization_id: "org" });
});

test("a refused exchange says where to look, and a job without id-token says what to run", async () => {
  const refused = workloadIdentityFetch(env, async (input) => (String(input).endsWith("/v1/oauth/token") ? new Response("no", { status: 401 }) : Response.json({ value: "jwt" })));

  await expect(refused("https://api.anthropic.com/v1/messages")).rejects.toThrow("refused the workload identity (401)");
  await expect(workloadIdentityFetch({ ...env, ACTIONS_ID_TOKEN_REQUEST_URL: undefined })("https://api.anthropic.com/v1/messages")).rejects.toThrow("--anthropic-oidc");
});

test("an API key wins over the workload identity", () => {
  expect(keySource("anthropic/claude-opus-5", env)).toBe("Anthropic workload identity");
  expect(keySource("anthropic/claude-opus-5", { ...env, ANTHROPIC_API_KEY: "k" })).toBe("key from ANTHROPIC_API_KEY");
});
