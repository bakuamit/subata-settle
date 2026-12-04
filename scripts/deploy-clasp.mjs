import { execFileSync } from "node:child_process";
import path from "node:path";
import process from "node:process";

const projects = [
  { name: "Finance Master (Google Drive uploads)", dir: "scripts/clasp/finance-master" },
  { name: "Invoice Books (INV-YYYY-MM{A-001|B-002} numbering)", dir: "scripts/clasp/invoice-books" },
  { name: "Sales Master (Backup register)", dir: "scripts/clasp/sales-master" },
];

const isWin = process.platform === "win32";
const description = process.argv[2] || "Subata Settle Prosper OCR & Drive upload";

function runClasp(args, cwd) {
  const cmd = isWin ? "clasp.cmd" : "clasp";
  return execFileSync(cmd, args, {
    cwd,
    encoding: "utf8",
    stdio: ["inherit", "pipe", "pipe"],
  });
}

// Verify clasp is available before starting
try {
  runClasp(["--version"], process.cwd());
} catch {
  console.error("clasp was not found on PATH. Install it once with: npm install -g @google/clasp && clasp login");
  process.exit(1);
}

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
