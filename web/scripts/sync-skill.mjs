// 把仓库里唯一的 Skill 复制进静态目录，让任何机器都能通过 URL 取到。
// 单一来源：skill/ticket/SKILL.md（本脚本只复制，不修改内容）
import { copyFile, mkdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const src = process.env.SKILL_SRC ? resolve(process.env.SKILL_SRC) : join(root, '..', 'skill', 'ticket', 'SKILL.md');
const dest = join(root, 'public', 'skill', 'ticket', 'SKILL.md');

await mkdir(dirname(dest), { recursive: true });
await copyFile(src, dest);
console.log('skill synced:', src, '->', dest);
