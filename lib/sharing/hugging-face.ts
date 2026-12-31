import { z } from "zod";

/**
 * Signing in with Hugging Face, to publish a model to the user's own account.
 * It all happens in the browser: Forge's server never sees the access token, and
 * the tab forgets it when it closes. The token can create repos and change only
 * the ones Forge created. It is not the token in Providers, which pays for chat.
 */

const HUB = "https://huggingface.co";
/** Forge's own app on Hugging Face. Public: it has no secret. */
const CLIENT_ID = "d1fddb78-9b1f-4d9d-a72d-003847cfdbae";
const SCOPE = "openid profile contribute-repos";
/** Registered with Hugging Face for modelplayground.dev, and for localhost on any port. */
const RETURN_PATH = "/oauth/huggingface";

const SESSION = "forge-hugging-face";
const PENDING = "forge-hugging-face-sign-in";

/** One version of a playground's page, as the user sees it. */
export interface PageRef {
  chatId: string;
  versionId: string;
}

const sessionSchema = z.object({ accessToken: z.string(), username: z.string(), expiresAt: z.number() });
export type HubSession = z.infer<typeof sessionSchema>;

/** Where the user was when they went to sign in. */
const resumeSchema = z.object({
  returnTo: z.string().startsWith("/"),
  modelId: z.string(),
  page: z.object({ chatId: z.string(), versionId: z.string() }).optional(),
});
export type Resume = z.infer<typeof resumeSchema>;
const pendingSchema = z.object({ verifier: z.string(), state: z.string(), resume: resumeSchema });

function stored<T>(key: string, schema: z.ZodType<T>): T | null {
  try {
    return schema.parse(JSON.parse(sessionStorage.getItem(key) ?? "null"));
  } catch {
    return null;
  }
}

export function hubSession(): HubSession | null {
  const session = stored(SESSION, sessionSchema);
  return session && session.expiresAt > Date.now() ? session : null;
}

export function forgetHubSession(): void {
  sessionStorage.removeItem(SESSION);
}

const base64Url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
const random = (bytes: number) => base64Url(crypto.getRandomValues(new Uint8Array(bytes)));
const returnAddress = () => window.location.origin + RETURN_PATH;

/** Leaves Forge for Hugging Face, which sends the user back to RETURN_PATH. */
export async function startSignIn(resume: Resume): Promise<void> {
  const verifier = random(48);
  const state = random(16);
  const challenge = base64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
  sessionStorage.setItem(PENDING, JSON.stringify({ verifier, state, resume }));
  const query = new URLSearchParams({
    client_id: CLIENT_ID,
    redirect_uri: returnAddress(),
    scope: SCOPE,
    response_type: "code",
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  });
  window.location.assign(`${HUB}/oauth/authorize?${query}`);
}

export type SignInAnswer = { ok: true; resume: Resume } | { ok: false; why: string; resume: Resume | null };

const tokenAnswer = z.object({ access_token: z.string(), expires_in: z.number() });
const userAnswer = z.object({ preferred_username: z.string() });

/** Reads what Hugging Face sent the user back with, and keeps the session for this tab. */
export async function finishSignIn(answer: URLSearchParams, signal: AbortSignal): Promise<SignInAnswer> {
  const pending = stored(PENDING, pendingSchema);
  const resume = pending?.resume ?? null;
  const failed = (why: string): SignInAnswer => ({ ok: false, why, resume });
  if (answer.get("error") === "access_denied") return failed("You didn't give Forge access, so nothing was published.");
  const code = answer.get("code");
  // Another site could send a visitor here with its own code, and sign them in to its account.
  if (!pending || !code || answer.get("state") !== pending.state) return failed("This sign-in has expired. Start it again from Share.");

  try {
    const granted = await fetch(`${HUB}/oauth/token`, {
      method: "POST",
      body: new URLSearchParams({ grant_type: "authorization_code", client_id: CLIENT_ID, code, redirect_uri: returnAddress(), code_verifier: pending.verifier }),
      signal,
    });
    if (!granted.ok) return failed("Hugging Face didn't accept this sign-in. Try again.");
    const token = tokenAnswer.parse(await granted.json());
    const user = await fetch(`${HUB}/oauth/userinfo`, { headers: { Authorization: `Bearer ${token.access_token}` }, signal });
    if (!user.ok) return failed("Hugging Face didn't say which account this is. Try again.");
    const session: HubSession = {
      accessToken: token.access_token,
      username: userAnswer.parse(await user.json()).preferred_username,
      expiresAt: Date.now() + token.expires_in * 1000,
    };
    sessionStorage.setItem(SESSION, JSON.stringify(session));
    sessionStorage.removeItem(PENDING);
    return { ok: true, resume: pending.resume };
  } catch {
    signal.throwIfAborted();
    return failed("Couldn't reach Hugging Face. Check your connection and try again.");
  }
}
