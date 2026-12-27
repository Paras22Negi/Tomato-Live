import { createRedis } from './redis.js';
import { createDispatcher } from './modules/dispatch/dispatcher.js';
import { createLocationStore } from './modules/locations/store.js';
import { createAi } from './modules/support/ai.js';
import { createHub } from './modules/tracking/hub.js';

// Creates everything the routes need, in one place. Used by the server and the tests.
export function createServices({ config, db, log }) {
  const redis = createRedis(config.redisUrl);
  const locations = createLocationStore(redis, `${config.prefix}:riders`);
  const hub = createHub(redis, config.prefix);
  const dispatcher = createDispatcher({ db, redis, locations, config, log });
  const ai = createAi({ ...config, log });
  return {
    db, redis, locations, hub, dispatcher, ai,
    async stop() {
      await dispatcher.stop();
      hub.stop();
      redis.disconnect();
    },
  };
}
