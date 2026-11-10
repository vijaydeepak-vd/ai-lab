import { copyFile, mkdir, rm } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

const target = resolve(process.env.DATA_FILE || './data/runtime-store.json');
const seed = resolve('./data/seed.json');
await mkdir(dirname(target), { recursive: true });
await rm(target, { force: true });
await copyFile(seed, target);
console.log(`Demo state reset: ${target}`);
