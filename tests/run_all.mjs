// npm test: unit/integrity tests + the offline browser suite (no internet needed once build/lists exists).
// The live suites need internet: node tests/run_testsites.mjs, node tests/run_live.mjs
import { spawnSync } from "node:child_process";
const run = (f, ...a) => spawnSync(process.execPath, [f, ...a], { stdio: "inherit" }).status;
let code = run("tests/unit.mjs");
code ||= run("tests/run_fixtures.mjs");
process.exit(code);
