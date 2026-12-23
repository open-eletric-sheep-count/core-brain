#!/usr/bin/env node
import { main } from "./cli.mjs";

main().catch((failure) => {
  console.error(`core-brain: ${failure.message}`);
  process.exitCode = 1;
});
