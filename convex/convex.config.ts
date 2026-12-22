import { defineApp } from "convex/server";
import { v } from "convex/values";

export default defineApp({
  env: {
    /** The same value as the web server's BENCHMARK_WRITE_SECRET. Required, so a deployment without it refuses the push. */
    BENCHMARK_WRITE_SECRET: v.string(),
  },
});
