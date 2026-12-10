import { z } from 'zod';
import { MAX_RECORDS, MAX_OBJECT } from './storage-limits.ts';

export { MAX_RECORDS, MAX_OBJECT };
export const digestSchema = z.string().regex(/^[0-9a-f]{64}$/);
export const recordKeySchema = z.string().max(82).regex(/^(?:settings|[ter]:[0-9a-f-]{36}(?::[0-9a-f-]{36})?)$/);
export const recordRef = z.object({ key: recordKeySchema, digest: digestSchema });
export const recordRefs = z.array(recordRef).max(MAX_RECORDS);
export type RecordRef = z.infer<typeof recordRef>;
