import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";

const projects = [
  { name: "Finance Master (Google Drive uploads)", dir: "scripts/clasp/finance-master" },
  { name: "Invoice Books (INV-YYYY-MM{A-001|B-002} numbering)", dir: "scripts/clasp/invoice-books" },
  { name: "Sales Master (Backup register)", dir: "scripts/clasp/sales-master" },
];

const isWin = process.platform === "win32";
const description = process.argv[2] || "Subata Settle Prosper OCR & Drive upload";

function resolveClaspRunner() {
  const direct = isWin ? "clasp.cmd" : "clasp";
  try {
    execFileSync(direct, ["--version"], { stdio: "ignore" });
    return { cmd: direct, prefix: [] };
  } catch {
    const npx = isWin ? "npx.cmd" : "npx";
    return { cmd: npx, prefix: ["--yes", "@google/clasp"] };
  }
}

const runner = resolveClaspRunner();

function runClasp(args, cwd) {
  return execFileSync(runner.cmd, [...runner.prefix, ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["inherit", "pipe", "pipe"],
  });
}

function runClaspInteractive(args, cwd) {
  const res = spawnSync(runner.cmd, [...runner.prefix, ...args], {
    cwd,
    stdio: "inherit",
  });
  if (res.status !== 0) {
    process.exit(res.status ?? 1);
  }
}

const clasprc = path.join(os.homedir(), ".clasprc.json");
if (!fs.existsSync(clasprc)) {
  console.log("\nOpening Chrome so you can sign in to Google for clasp...");
  runClaspInteractive(["login"], process.cwd());
}

try {
  for (const project of projects) {
    const cwd = path.resolve(project.dir);
    console.log(`\n=== ${project.name} ===`);

    console.log("Pushing updated script files...");
    const pushOut = runClasp(["push", "--force"], cwd);
    if (pushOut.trim()) console.log(pushOut.trim());

    console.log("Finding existing live Web App deployment...");
    const depOut = runClasp(["deployments"], cwd);
    const versioned = [];
    for (const line of depOut.split(/\r?\n/)) {
      const match = /^-\s+(AKfycb[A-Za-z0-9_-]+)\s+@(\d+)/.exec(line.trim());
      if (match) versioned.push({ id: match[1], version: Number(match[2]) });
    }

    if (versioned.length === 0) {
      console.log("No existing versioned deployment found — creating initial deployment...");
      const created = runClasp(["deploy", "-d", description], cwd);
      console.log(created.trim());
      continue;
    }

    // Update the latest active versioned deployment in place so existing Vercel Web App URLs never change.
    versioned.sort((a, b) => b.version - a.version);
    const target = versioned[0];
    console.log(`Updating deployment ${target.id} (was @${target.version})...`);
    const deployOut = runClasp(["deploy", "-i", target.id, "-d", description], cwd);
    console.log(deployOut.trim());
  }

  console.log("\nAll 3 Google Apps Scripts pushed and re-deployed successfully!");
} catch (error) {
  const stderr = error && typeof error === "object" && "stderr" in error ? String(error.stderr || "") : "";
  const stdout = error && typeof error === "object" && "stdout" in error ? String(error.stdout || "") : "";
  const details = (stderr + "\n" + stdout).trim() || (error instanceof Error ? error.message : String(error));
  console.error("\nDeployment stopped with an error:\n" + details);
  if (/User has not enabled the Apps Script API/i.test(details)) {
    console.error("\nTurn ON the Google Apps Script API here, wait 10 seconds, then re-run this command:");
    console.error("  https://script.google.com/home/usersettings");
  }
  process.exit(1);
}
