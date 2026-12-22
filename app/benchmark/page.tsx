import { Leaderboard } from "@/components/benchmark/leaderboard";
import { NoStore } from "@/components/benchmark/leaderboard-states";
import { leaderboardUrl } from "@/lib/benchmark/store";

/** Reading `searchParams` renders this per request, so the store's address is the running server's, not the build's. */
export default async function BenchmarkPage({ searchParams }: { searchParams: Promise<{ task?: string | string[] }> }) {
  const { task } = await searchParams;
  const url = leaderboardUrl();

  return (
    // `relative` keeps the table's screen-reader text inside the scrolling area. Without it the whole document grows and scrolls too.
    <div className="relative mx-auto flex w-full max-w-5xl flex-col gap-4 px-4 py-6">
      <div>
        <h1 className="text-lg font-semibold">Benchmark</h1>
        <p className="text-sm text-muted-foreground">
          How fast models run in a browser, measured on real GPUs. Speeds compare only within one task and one GPU group.
        </p>
      </div>
      {url ? <Leaderboard url={url} task={task} /> : <NoStore />}
    </div>
  );
}
