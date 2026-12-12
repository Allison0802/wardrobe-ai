import { randomUUID } from 'node:crypto';
import { rename, rm, writeFile } from 'node:fs/promises';

// Imports and purchase reviews share the same library even though they are
// handled by separate Vite plugins. Never hold this queue during provider work.
const queues = new Map();
export function withWardrobeWrite(dataDir, task) {
  const next = (queues.get(dataDir) || Promise.resolve()).then(task);
  const tail = next.catch(() => {});
  queues.set(dataDir, tail);
  tail.then(() => { if (queues.get(dataDir) === tail) queues.delete(dataDir); });
  return next;
}

export async function atomicJson(file, value) {
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`);
    await rename(tmp, file);
  } catch (error) {
    await rm(tmp, { force: true });
    throw error;
  }
}
