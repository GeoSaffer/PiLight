#!/usr/bin/env node
// The people under Credits in the About box (src/lib/credits.json).
//
//   npm run credit                        add everyone whose pull request was merged (asks GitHub with `gh`)
//   npm run credit -- somebody            add someone from Discord, or by the name they'd like
//   npm run credit -- someone@mail.com    add only what's before the @; the address itself is never written anywhere
//   npm run credit -- --remove somebody   take someone out
//
// Several names may follow each other; quote one with a space in it.
import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const FILE = fileURLToPath(new URL("../src/lib/credits.json", import.meta.url));
const args = process.argv.slice(2);
const remove = args.includes("--remove");
const unknown = args.find((a) => a.startsWith("--") && a !== "--remove");
if (unknown) { console.error(`Unknown option ${unknown}. Nothing was changed.`); process.exit(1); }
const given = args.filter((a) => a !== "--remove");
if (remove && !given.length) { console.error("Who? npm run credit -- --remove somebody"); process.exit(1); }

/** "@name" and "someone@mail.com" → the name alone */
const nameOf = (s) => s.trim().replace(/^@/, "").split("@")[0].trim();
const same = (a, b) => a.toLowerCase() === b.toLowerCase();

function fromPullRequests() {
  const gh = (...a) => execFileSync("gh", a, { encoding: "utf8", maxBuffer: 1 << 26, stdio: ["ignore", "pipe", "ignore"] });
  const owner = JSON.parse(gh("repo", "view", "--json", "owner")).owner.login;
  const prs = JSON.parse(gh("pr", "list", "--state", "merged", "--limit", "1000", "--json", "author"));
  return prs.filter((p) => !p.author.is_bot && p.author.login !== owner).map((p) => p.author.login);
}

let names = JSON.parse(readFileSync(FILE, "utf8"));
const before = names;
for (const n of (given.length ? given : fromPullRequests()).map(nameOf)) {
  if (!n) continue;
  if (remove) names = names.filter((x) => !same(x, n));
  else if (!names.some((x) => same(x, n))) names = [...names, n];
}
names = [...names].sort((a, b) => a.localeCompare(b, "en", { sensitivity: "base" }));
writeFileSync(FILE, JSON.stringify(names, null, 2) + "\n");
const list = (l) => l.join(", ") || "nobody";
console.log(`Added: ${list(names.filter((n) => !before.includes(n)))}`);
if (remove) console.log(`Removed: ${list(before.filter((n) => !names.includes(n)))}`);
console.log(`${names.length} in Credits: ${list(names)}`);
