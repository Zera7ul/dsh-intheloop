#!/usr/bin/env node
/**
 * 顺序运行 test/*.test.mjs。
 *
 * 每个测试文件在独立的 node 进程中执行（与 `node --test test/*.test.mjs` 等价），
 * 这样在部分受限环境里也能运行（`node --test` 的测试运行器需要额外权限时，本脚本仍可用）。
 * 任一行用例失败则以非零退出码结束。
 */
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const files = readdirSync(here)
  .filter((name) => name.endsWith('.test.mjs'))
  .sort();

if (!files.length) {
  console.error('没有找到 test/*.test.mjs');
  process.exit(1);
}

const failed = [];
for (const file of files) {
  process.stdout.write(`\n=== ${file} ===\n`);
  const result = spawnSync(process.execPath, [join(here, file)], {
    stdio: 'inherit',
    env: { ...process.env, FORCE_COLOR: '0' },
  });
  if (result.error) {
    console.error(`无法运行 ${file}: ${result.error.message}`);
    failed.push(file);
  } else if (result.status !== 0) {
    failed.push(file);
  }
}

process.stdout.write(`\n=== 汇总：${files.length} 个测试文件，${failed.length} 个失败 ===\n`);
if (failed.length) {
  console.error(`失败的测试文件：${failed.join(', ')}`);
  process.exit(1);
}
process.stdout.write('全部通过。\n');
