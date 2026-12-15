#!/usr/bin/env node
import { createPrivateKey } from "node:crypto";
import { readFile } from "node:fs/promises";
import process from "node:process";
import { runPaigeCloudCli } from "../cli.mjs";

process.exitCode = await runPaigeCloudCli(process.argv.slice(2), {
  input: process.stdin,
  stdout: process.stdout,
  stderr: process.stderr,
  async loadRenewableConnection() {
    const { PAIGE_CLOUD_CONNECTION_ID: connectionId, PAIGE_CLOUD_KEY_FILE: keyFile,
      PAIGE_CLOUD_AGENT_CREDENTIAL: legacyCredential } = process.env;
    if (connectionId === undefined && keyFile === undefined) return null;
    if (!connectionId || !keyFile || legacyCredential !== undefined) {
      throw new TypeError("Supply one complete Agent identity.");
    }
    return { connectionId, privateKey: createPrivateKey(await readFile(keyFile)) };
  }
});
