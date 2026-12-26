// Latest rider positions, kept only in Redis (memory). A ping overwrites the last
// one, so 100 riders pinging all day still use just 100 entries.
//   <prefix>:geo   rider -> position, searchable by distance
//   <prefix>:seen  rider -> time of the last ping
const OFFLINE_AFTER_MS = 60_000;

// Runs inside Redis as one step, so a ping cannot slip in halfway through.
const REMOVE_STALE = `
  local ids = redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', ARGV[1])
  for _, id in ipairs(ids) do
    redis.call('ZREM', KEYS[1], id)
    redis.call('ZREM', KEYS[2], id)
  end
  return #ids`;

export function createLocationStore(redis, prefix = 'riders') {
  const geo = `${prefix}:geo`;
  const seen = `${prefix}:seen`;

  return {
    async save(riderId, { lat, lng }, now = Date.now()) {
      // multi = both writes happen together, in one round trip.
      const results = await redis.multi()
        .geoadd(geo, lng, lat, riderId)
        .zadd(seen, now, riderId)
        .exec();
      for (const [err] of results) if (err) throw err;
    },

    async get(riderId, now = Date.now()) {
      const [[lastSeen], [position]] = await Promise.all([
        redis.zmscore(seen, riderId), redis.geopos(geo, riderId),
      ]);
      if (!lastSeen || !position) return { online: false, last_seen: null, location: null };
      return {
        online: now - Number(lastSeen) < OFFLINE_AFTER_MS,
        last_seen: new Date(Number(lastSeen)),
        location: { lat: Number(position[1]), lng: Number(position[0]) },
      };
    },

    // Online rider ids inside the radius, nearest first.
    async nearest({ lat, lng }, radiusKm, now = Date.now()) {
      const ids = await redis.geosearch(
        geo, 'FROMLONLAT', lng, lat, 'BYRADIUS', radiusKm, 'km', 'ASC', 'COUNT', 200);
      if (!ids.length) return [];
      const lastSeen = await redis.zmscore(seen, ...ids);
      return ids.filter((_, i) => now - Number(lastSeen[i] ?? 0) < OFFLINE_AFTER_MS);
    },

    // Housekeeping only: nearest() already ignores silent riders.
    removeStale: (now = Date.now()) => redis.eval(REMOVE_STALE, 2, seen, geo, now - OFFLINE_AFTER_MS),
  };
}
