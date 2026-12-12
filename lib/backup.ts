import { z } from 'zod';
import { tripSchema, validateTrip } from './model.ts';
import type { Workspace } from './storage';

const uuid = z.string().uuid();
const packing = z.object({ id: uuid, title: z.string().trim().min(1).max(90), done: z.boolean() });
export const workspaceSchema = z.object({
  trips: z.array(tripSchema).max(100),
  selected: z.union([uuid, z.literal('')]),
  personal: z.record(uuid, z.array(packing).max(250)),
  shared: z.record(uuid, z.object({
    key: z.string().regex(/^[a-f0-9]{64}$/), revision: z.number().int().nonnegative(),
    role: z.enum(['owner', 'member']), dirty: z.boolean(), deleted: z.boolean().optional(),
    pending: z.array(z.object({
      id: uuid, before: z.string().regex(/^[a-f0-9]{64}$/).nullable(), change: uuid
    })).max(500).optional()
  })),
  dark: z.boolean()
});
export const BACKUP_LIMIT = 1_200_000;

export function validateBackup(input: unknown): Workspace {
  const backup = workspaceSchema.parse(input);
  if (Object.keys(backup.personal).length > 150 || Object.keys(backup.shared).length > 150 ||
    new Set(backup.trips.map(trip => trip.id)).size !== backup.trips.length) throw new Error('Too many records or duplicate trips.');
  backup.trips.forEach(validateTrip);
  return backup;
}

// Preserve local records when the user imports a backup. Same-ID local edits always win.
export function mergeBackup(local: Workspace, remote: Workspace): Workspace {
  const seen = new Set([...local.trips.map(trip => trip.id), ...Object.keys(local.shared)]);
  const restored = remote.trips.filter(trip => !seen.has(trip.id));
  if (!restored.length) return local;
  const restoredIds = new Set(restored.map(trip => trip.id));
  return {
    ...local,
    trips: [...local.trips, ...restored],
    selected: local.selected || restored[0]?.id || '',
    personal: { ...Object.fromEntries(Object.entries(remote.personal).filter(([id]) => restoredIds.has(id))), ...local.personal },
    shared: { ...Object.fromEntries(Object.entries(remote.shared).filter(([id]) => restoredIds.has(id))), ...local.shared }
  };
}
