import { z } from "zod";

import { runRecordSchema } from "@/lib/browser-models/run-record";
import { defaultModels } from "@/lib/models";
import type { HfTask } from "@/lib/tasks";

const hubModel = z.object({
  id: runRecordSchema.shape.modelId,
  private: z.boolean(),
  pipeline_tag: z.string().optional(),
});

const A_DAY = 60 * 60 * 24;
const PATIENCE_MS = 5000;

export type HubAnswer = { ok: true; modelId: string } | { ok: false; reason: "not-public" | "other-task" | "unreachable" };

/**
 * Asks the Hub, as nobody in particular, whether a model is public and does
 * `task`. The Hub is told the id and nothing else, at most once a day per
 * model. A private repo and one that doesn't exist answer alike. A renamed or
 * differently cased id redirects, so the answer carries the repo's own id and
 * one model is never counted as two.
 *
 * Deliberately not tied to the visitor's request: they may leave right after
 * sending a record.
 */
export async function askHub(modelId: string, task: HfTask): Promise<HubAnswer> {
  let answer: Response;
  try {
    answer = await fetch(`https://huggingface.co/api/models/${modelId}?expand[]=pipeline_tag&expand[]=private`, {
      signal: AbortSignal.timeout(PATIENCE_MS),
      next: { revalidate: A_DAY },
    });
    if ([401, 403, 404].includes(answer.status)) return { ok: false, reason: "not-public" };
    if (!answer.ok) return { ok: false, reason: "unreachable" };
    const model = hubModel.parse(await answer.json());
    if (model.private) return { ok: false, reason: "not-public" };
    // Forge runs a few curated models for a task the Hub files under another (MODNet).
    const curated = defaultModels.some(({ id, task: runs }) => id === model.id && runs === task);
    return model.pipeline_tag === task || curated ? { ok: true, modelId: model.id } : { ok: false, reason: "other-task" };
  } catch {
    return { ok: false, reason: "unreachable" };
  }
}
