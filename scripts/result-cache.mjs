import { createHash } from 'node:crypto';

export const fingerprint = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

// Share in-flight work, retain only successful results, and bound memory per server.
export function resultCache(capacity = 64) {
  const entries = new Map();
  return (key, compute) => {
    if (entries.has(key)) return entries.get(key);
    const pending = Promise.resolve().then(compute).catch(error => {
      if (entries.get(key) === pending) entries.delete(key);
      throw error;
    });
    entries.set(key, pending);
    if (entries.size > capacity) entries.delete(entries.keys().next().value);
    return pending;
  };
}
