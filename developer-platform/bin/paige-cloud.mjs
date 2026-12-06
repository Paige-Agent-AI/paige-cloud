#!/usr/bin/env node
import process from "node:process";
import { runPaigeCloudCli } from "../cli.mjs";

process.exitCode = await runPaigeCloudCli(process.argv.slice(2), {
  input: process.stdin,
  stdout: process.stdout,
  stderr: process.stderr
});
