import { Redis } from 'ioredis';

export function createRedis(url) {
  // Fail a command after one reconnect attempt, so requests don't hang if Redis is down.
  const redis = new Redis(url, { maxRetriesPerRequest: 1 });
  redis.on('error', (err) => console.error('redis error:', err.message));
  return redis;
}
