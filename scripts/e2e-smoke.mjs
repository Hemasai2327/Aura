import { PrismaClient } from "../apps/api/node_modules/@prisma/client/index.js";
import { runSmokeWithClient } from "./e2e-smoke-runner.mjs";

async function main() {
  const prisma = new PrismaClient();
  const result = await runSmokeWithClient({
    prisma,
    apiBase: process.env.AURA_API_URL ?? "http://localhost:4000/v1",
    skipSocket: process.env.AURA_E2E_SKIP_SOCKET === "true",
  });
  console.log("E2E smoke test passed:", result);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
