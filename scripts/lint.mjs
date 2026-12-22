import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");

function walkFiles(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    if (
      entry === "node_modules" ||
      entry === "dist" ||
      entry === ".git" ||
      entry === ".worktrees" ||
      entry === ".expo"
    ) {
      continue;
    }
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      walkFiles(full, out);
    } else {
      out.push(full);
    }
  }
  return out;
}

const files = walkFiles(ROOT);

for (const file of files) {
  const ext = extname(file);
  if (ext === ".json") {
    JSON.parse(readFileSync(file, "utf8"));
  } else if (ext === ".mjs") {
    execFileSync(process.execPath, ["--check", file], { stdio: "pipe" });
    if (file.endsWith(".test.mjs")) {
      const src = readFileSync(file, "utf8");
      assert.equal(
        /\b(?:test|it|describe)\.only\s*\(/.test(src),
        false,
        `Focused test (.only) is not allowed in ${file}`
      );
    }
  }
}

const mainTs = readFileSync(resolve(ROOT, "apps/api/src/main.ts"), "utf8");
assert.match(mainTs, /assertProductionReleaseGate/);

console.log(`Lint passed (${files.length} workspace files checked).`);
