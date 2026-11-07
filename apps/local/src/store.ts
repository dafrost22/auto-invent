import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import { HOME } from './config';

/**
 * Small JSON store under ~/.auto-invent. Writes are atomic (unique temp file + rename),
 * serialized per file, and readable only by the user (0600): tokens identify one attendee
 * and must not be readable by other code.
 */
export class Store {
  private queues = new Map<string, Promise<unknown>>();

  constructor(private readonly root = HOME) {}

  path(...parts: string[]): string {
    return join(this.root, ...parts);
  }

  async read<T>(name: string): Promise<T | null> {
    await this.queues.get(name)?.catch(() => undefined);
    try {
      return JSON.parse(await readFile(this.path(name), 'utf8')) as T;
    } catch {
      return null;
    }
  }

  write(name: string, value: unknown): Promise<void> {
    return this.serial(name, async () => {
      const file = this.path(name);
      await mkdir(dirname(file), { recursive: true, mode: 0o700 });
      const tmp = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
      await writeFile(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
      await chmod(tmp, 0o600);
      await rename(tmp, file);
    });
  }

  /** Read-modify-write without lost updates. */
  update<T>(name: string, fn: (prev: T | null) => T): Promise<T> {
    return this.serial(name, async () => {
      let prev: T | null = null;
      try {
        prev = JSON.parse(await readFile(this.path(name), 'utf8')) as T;
      } catch {
        prev = null;
      }
      const next = fn(prev);
      const file = this.path(name);
      await mkdir(dirname(file), { recursive: true, mode: 0o700 });
      const tmp = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
      await writeFile(tmp, JSON.stringify(next, null, 2), { mode: 0o600 });
      await chmod(tmp, 0o600);
      await rename(tmp, file);
      return next;
    });
  }

  async remove(name: string): Promise<void> {
    await this.serial(name, () => rm(this.path(name), { force: true }));
  }

  private serial<T>(name: string, job: () => Promise<T>): Promise<T> {
    const prev = this.queues.get(name) ?? Promise.resolve();
    const run = prev.catch(() => undefined).then(job);
    this.queues.set(
      name,
      run.catch(() => undefined),
    );
    return run;
  }
}
