// Passes live updates from whoever makes a change to every open tracking stream.
// Redis pub/sub carries them, so it also works with several copies of the server.
export function createHub(redis, prefix) {
  // A Redis connection that subscribes cannot do anything else, so it gets its own.
  const subscriber = redis.duplicate({ maxRetriesPerRequest: null });
  subscriber.on('error', () => {}); // the main connection already reports outages
  const listeners = new Map(); // channel -> Set of functions
  const name = (topic) => `${prefix}:live:${topic}`;

  subscriber.on('message', (channel, message) => {
    for (const fn of listeners.get(channel) ?? []) fn(JSON.parse(message));
  });

  return {
    // Live updates are a bonus on top of saved data, so a failure must not break the request.
    publish: (topic, data) => redis.publish(name(topic), JSON.stringify(data)).catch(() => {}),

    async subscribe(topic, fn) {
      const channel = name(topic);
      const isFirst = !listeners.has(channel);
      if (isFirst) listeners.set(channel, new Set());
      listeners.get(channel).add(fn);
      if (isFirst) await subscriber.subscribe(channel);
      return () => {
        const set = listeners.get(channel);
        if (!set?.delete(fn) || set.size) return;
        listeners.delete(channel);
        subscriber.unsubscribe(channel).catch(() => {});
      };
    },

    stop: () => subscriber.disconnect(),
  };
}
