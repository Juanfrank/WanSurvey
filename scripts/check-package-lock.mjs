#!/usr/bin/env node
// Every package in a staged deployment must be a version the lockfile holds: what ships is what
// was reviewed, audited and pinned by hash (a deploy that resolves again from the registry would
// ship whatever was published since). Usage: node scripts/check-package-lock.mjs <stage-dir>
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const stage = resolve(process.argv[2] ?? '');
const lock = readFileSync(resolve(import.meta.dirname, '..', 'pnpm-lock.yaml'), 'utf8');
const section = lock.slice(lock.indexOf('\npackages:\n'), lock.indexOf('\nsnapshots:\n'));
const locked = new Map();
for (const m of section.matchAll(/^ {2}'?((?:@[^/\s']+\/)?[^@\s']+)@([^('\s:]+)/gm)) {
  if (!locked.has(m[1])) locked.set(m[1], new Set());
  locked.get(m[1]).add(m[2]);
}

const wrong = [];
let checked = 0;
function walk(dir) {
  if (!existsSync(dir)) return;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (!e.isDirectory() || e.name.startsWith('.')) continue;
    const at = join(dir, e.name);
    if (e.name.startsWith('@')) {
      walk(at);
      continue;
    }
    const pkg = join(at, 'package.json');
    if (existsSync(pkg)) {
      const { name, version } = JSON.parse(readFileSync(pkg, 'utf8'));
      // The workspace's own packages are built here, not taken from the registry.
      if (name && !name.startsWith('@wansurvey/')) {
        checked++;
        if (!locked.get(name)?.has(version)) wrong.push(`${name}@${version}`);
      }
    }
    walk(join(at, 'node_modules'));
  }
}
walk(join(stage, 'node_modules'));
if (!checked) {
  console.error(`No packages found under ${stage}/node_modules`);
  process.exit(1);
}
if (wrong.length) {
  console.error(`Not in pnpm-lock.yaml (${wrong.length} of ${checked}):\n  ${wrong.join('\n  ')}`);
  process.exit(1);
}
console.log(`All ${checked} packages are the lockfile's versions`);
