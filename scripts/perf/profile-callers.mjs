#!/usr/bin/env node
// 打印 CPU profile 中指定函数的调用栈归属（只用于分析）。
import { readFileSync } from 'node:fs';

const file = process.argv[2];
const patterns = process.argv.slice(3);
const profile = JSON.parse(readFileSync(file, 'utf8')).profile ?? JSON.parse(readFileSync(file, 'utf8'));
const byId = new Map(profile.nodes.map((node) => [node.id, node]));
const parent = new Map();
for (const node of profile.nodes) for (const child of node.children ?? []) parent.set(child, node.id);
const keyOf = (node) => `${node.callFrame.functionName || '(anon)'} ${node.callFrame.url.split('/').pop()}:${node.callFrame.lineNumber + 1}`;
const self = new Map();
for (let index = 0; index < profile.samples.length; index++) {
  const node = byId.get(profile.samples[index]);
  if (!node) continue;
  self.set(node.id, (self.get(node.id) ?? 0) + (profile.timeDeltas[index] ?? 0));
}
const totals = new Map();
for (const [id, micros] of self) {
  const node = byId.get(id);
  if (!node) continue;
  const key = keyOf(node);
  totals.set(key, (totals.get(key) ?? 0) + micros);
}
for (const pattern of patterns) {
  console.log(`\n=== callers of ${pattern} ===`);
  const rows = [];
  for (const node of profile.nodes) {
    if (!keyOf(node).includes(pattern)) continue;
    const chain = [];
    let cursor = node.id;
    for (let depth = 0; depth < 6 && cursor; depth++) {
      const current = byId.get(cursor);
      if (!current) break;
      chain.push(`${keyOf(current)} [${((self.get(cursor) ?? 0) / 1000).toFixed(1)}ms]`);
      cursor = parent.get(cursor);
    }
    rows.push(chain.join('  <-  '));
  }
  for (const row of [...new Set(rows)].slice(0, 12)) console.log(row);
}
