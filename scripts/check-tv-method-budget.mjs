#!/usr/bin/env node
// Locks the JVM method instruction budget for the TV module.
// Compose compiles TvApp's body into a single generated method; that method
// is capped at 18590 bytecode instructions (near the 64KB JVM method limit).
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const INSTRUCTION_LIMIT = 18590;
export const INSTRUCTION_WARN_THRESHOLD = 18000;

export function parseJavapOutput(output) {
  const methods = [];
  let current = null;
  for (const line of output.split(/\r?\n/)) {
    const header = line.match(/^  .*?([\w$<>]+)\(.*\).*;$/);
    if (header && !/^\s+\d+:/.test(line)) {
      current = { method: header[1], instructions: 0 };
      methods.push(current);
      continue;
    }
    if (/^\s+\d+:/.test(line) && current) current.instructions += 1;
  }
  return methods;
}

export function evaluateBudget(entries, limit = INSTRUCTION_LIMIT, warn = INSTRUCTION_WARN_THRESHOLD) {
  const errors = [];
  let max = null;
  for (const entry of entries) {
    const value = Number(entry.instructions) || 0;
    if (!max || value > max.instructions) max = entry;
    if (value > limit) {
      errors.push(`${entry.className}.${entry.method} has ${value} instructions, over the ${limit} limit`);
    } else if (value >= warn) {
      errors.push(`${entry.className}.${entry.method} has ${value} instructions, near the ${limit} limit (remaining ${limit - value})`);
    }
  }
  const remaining = max ? limit - max.instructions : null;
  return { ok: errors.length === 0, errors, max, remaining };
}

function findJavap() {
  const exe = process.platform === 'win32' ? 'javap.exe' : 'javap';
  const javaHome = process.env.JAVA_HOME;
  if (javaHome) {
    const candidate = path.join(javaHome, 'bin', exe);
    if (fs.existsSync(candidate)) return candidate;
  }
  return exe;
}

function collectClasses(dir) {
  const result = [];
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    if (fs.statSync(full).isDirectory()) result.push(...collectClasses(full));
    else if (name.endsWith('.class')) result.push(full);
  }
  return result;
}

function main() {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const args = process.argv.slice(2);
  let classesDir = path.join(repoRoot, 'android', 'app', 'build', 'tmp', 'kotlin-classes', 'tvDebug', 'org', 'dpdns', 'zhuiju');
  let jsonPath = null;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--classes-dir') classesDir = path.resolve(args[++i]);
    else if (args[i] === '--json') jsonPath = path.resolve(args[++i]);
    else if (args[i] === '--help' || args[i] === '-h') {
      console.log('usage: node scripts/check-tv-method-budget.mjs [--classes-dir DIR] [--json FILE]');
      return 0;
    }
  }
  if (!fs.existsSync(classesDir)) {
    console.error(`classes directory not found: ${classesDir} (run :app:compileTvDebugKotlin first)`);
    return 2;
  }
  const javap = findJavap();
  const entries = [];
  for (const file of collectClasses(classesDir)) {
    const className = path.basename(file, '.class');
    const output = execFileSync(javap, ['-c', '-p', file], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    for (const entry of parseJavapOutput(output)) {
      entries.push({ className, ...entry });
    }
  }
  entries.sort((a, b) => b.instructions - a.instructions);
  const verdict = evaluateBudget(entries);
  const report = {
    instructionLimit: INSTRUCTION_LIMIT,
    warnThreshold: INSTRUCTION_WARN_THRESHOLD,
    max: verdict.max,
    remaining: verdict.remaining,
    top: entries.slice(0, 15),
    ok: verdict.ok,
    errors: verdict.errors,
  };
  if (jsonPath) fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  if (verdict.max) {
    console.log(`max method: ${verdict.max.className}.${verdict.max.method} = ${verdict.max.instructions} instructions (limit ${INSTRUCTION_LIMIT}, remaining ${verdict.remaining})`);
  }
  for (const entry of entries.slice(0, 5)) {
    console.log(`  ${entry.instructions}\t${entry.className}.${entry.method}`);
  }
  for (const error of verdict.errors) console.error(`ERROR: ${error}`);
  return verdict.ok ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
