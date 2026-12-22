import { fetchMutation } from "convex/nextjs";
import { z } from "zod";

import { api } from "@/convex/_generated/api";
import { routes } from "@/lib/api/routes";
import { serveAnonymous } from "@/lib/api/server";
import { askHub } from "@/lib/benchmark/hub-model";
import { implausible } from "@/lib/benchmark/plausible";

const storeConfig = z.object({
  NEXT_PUBLIC_CONVEX_URL: z.url(),
  BENCHMARK_WRITE_SECRET: z.string().min(32),
});

/**
 * Stores one run record for the community benchmark. Nothing about who sent it
 * is available here (see serveAnonymous), and the answer says nothing about
 * what is stored.
 */
export const POST = serveAnonymous(routes.runs, async ({ body: record, fail }) => {
  // The whole environment: Next writes a NEXT_PUBLIC_ variable read by name into the build.
  const store = storeConfig.safeParse(process.env);
  if (!store.success) return { result: "not-configured" as const };

  const problem = implausible(record);
  if (problem) return fail("run-refused", problem);

  const model = await askHub(record.modelId, record.task);
  if (!model.ok) {
    // An unchecked id could be a private repo's name, so a Hub outage costs the record.
    if (model.reason === "unreachable") return fail("hf-unreachable");
    return fail("run-refused", model.reason === "not-public" ? "that model isn't public on the Hub" : "the Hub lists that model under another task");
  }

  const { NEXT_PUBLIC_CONVEX_URL: url, BENCHMARK_WRITE_SECRET: secret } = store.data;
  try {
    await fetchMutation(api.runs.add, { secret, record: { ...record, modelId: model.modelId } }, { url });
  } catch {
    // Convex can quote a call's arguments in its error, and they hold the secret and the record.
    console.error("[/api/runs] Convex refused or missed a write. Is BENCHMARK_WRITE_SECRET the same on both sides?");
    return fail("upstream-failed", "The benchmark store didn't take the record.");
  }
  return { result: "stored" as const };
});
