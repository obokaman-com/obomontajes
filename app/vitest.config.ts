import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { include: ["server/**/*.test.ts", "bridge/**/*.test.ts", "web/**/*.test.ts"], setupFiles: ["./vitest.setup.ts"], testTimeout: 30000 },
});
