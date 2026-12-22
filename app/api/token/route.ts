import { routes } from "@/lib/api/routes";
import { serve } from "@/lib/api/server";
import { policy } from "@/lib/deployment/server";

export const TOKEN_COOKIE = "hf_token";

export const GET = serve(routes.token.status, async ({ cookies }) => ({
  hasToken: cookies.has(TOKEN_COOKIE),
}));

/** Verifies the token with Hugging Face, then stores it httpOnly. */
export const POST = serve(routes.token.save, async ({ body, signal, cookies, fail }) => {
  const token = body.token.trim();

  // Catch typos and revoked tokens here, rather than as a confusing reply
  // failure on the user's first message.
  let whoami: Response;
  try {
    whoami = await fetch("https://huggingface.co/api/whoami-v2", {
      headers: { Authorization: `Bearer ${token}` },
      signal,
    });
  } catch {
    return fail("hf-unreachable");
  }
  if (!whoami.ok) return fail("token-rejected");

  const user = (await whoami.json()) as { name?: string };

  cookies.set(TOKEN_COOKIE, token, policy.privateCookie(30));

  return { hasToken: true as const, name: user.name ?? null };
});

export const DELETE = serve(routes.token.clear, async ({ cookies }) => {
  cookies.delete(TOKEN_COOKIE);
  return { hasToken: false as const };
});
