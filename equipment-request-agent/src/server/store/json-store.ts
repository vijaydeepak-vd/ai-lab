import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { DemoStore } from '../../shared/contracts.js';

export class JsonStore {
  private state: DemoStore | null = null;
  private lockTail: Promise<void> = Promise.resolve();

  constructor(
    private readonly filePath: string,
    private readonly seedPath: string,
  ) {}

  async init(): Promise<void> {
    await mkdir(path.dirname(this.filePath), { recursive: true });
    try {
      const raw = await readFile(this.filePath, 'utf8');
      this.state = JSON.parse(raw) as DemoStore;
    } catch (error) {
      if (!isMissingFile(error)) throw error;
      const seed = JSON.parse(await readFile(this.seedPath, 'utf8')) as DemoStore;
      await this.writeAtomically(seed);
      this.state = seed;
    }
  }

  read<T>(selector: (state: Readonly<DemoStore>) => T): T {
    if (!this.state) throw new Error('JSON store has not been initialized.');
    return structuredClone(selector(this.state));
  }

  snapshot(): DemoStore {
    if (!this.state) throw new Error('JSON store has not been initialized.');
    return structuredClone(this.state);
  }

  async mutate<T>(mutator: (draft: DemoStore) => T): Promise<T> {
    return this.withLock(async () => {
      if (!this.state) throw new Error('JSON store has not been initialized.');
      const draft = structuredClone(this.state);
      const result = mutator(draft);
      await this.writeAtomically(draft);
      this.state = draft;
      return structuredClone(result);
    });
  }

  async reset(): Promise<void> {
    await this.withLock(async () => {
      const seed = JSON.parse(await readFile(this.seedPath, 'utf8')) as DemoStore;
      await this.writeAtomically(seed);
      this.state = seed;
    });
  }

  private async writeAtomically(value: DemoStore): Promise<void> {
    const tempPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(tempPath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
    await rename(tempPath, this.filePath);
  }

  private async withLock<T>(operation: () => Promise<T>): Promise<T> {
    let release!: () => void;
    const previous = this.lockTail;
    this.lockTail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await operation();
    } finally {
      release();
    }
  }
}

function isMissingFile(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
}
