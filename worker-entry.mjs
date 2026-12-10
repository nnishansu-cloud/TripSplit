import worker from './.open-next/worker.js';
import { cleanupObjects } from './lib/object-storage.ts';

const entry = {
  ...worker,
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(cleanupObjects(env.DB));
  }
};

export default entry;
