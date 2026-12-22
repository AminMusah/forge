import { Leaderboard } from "@/components/benchmark/leaderboard";
import { NoStore } from "@/components/benchmark/leaderboard-states";
import { Page } from "@/components/layout";
import { policy } from "@/lib/deployment/server";

/** Reading `searchParams` renders this per request, so the store's address is the running server's, not the build's. */
export default async function BenchmarkPage({ searchParams }: { searchParams: Promise<{ task?: string | string[] }> }) {
  const { task } = await searchParams;
  const url = policy.leaderboardUrl;

  return (
    <Page
      size="table"
      title="Benchmark"
      description="How fast models run in a browser, measured on real GPUs. Speeds compare only within one task and one GPU group."
    >
      {url ? <Leaderboard url={url} task={task} /> : <NoStore />}
    </Page>
  );
}
