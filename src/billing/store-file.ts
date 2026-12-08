import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Db, Persistence } from './store.js';

/** JSON file persistence for the NestJS server. Writes are synchronous and atomic (write, then rename). */
export function filePersistence(file: string): Persistence {
  return {
    load: () => (existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Db) : undefined),
    save: (db) => {
      mkdirSync(dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      writeFileSync(tmp, JSON.stringify(db, null, 2));
      renameSync(tmp, file);
    },
  };
}
