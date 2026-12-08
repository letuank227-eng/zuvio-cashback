import { Redis } from 'ioredis';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';

let sharedRedis: Redis | null = null;
const trackedClients = new Set<Redis>();

export function createRedisClient(name = 'bullmq'): Redis {
  const client = new Redis(env.REDIS_URL, {
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
    connectionName: name,
  });

  client.on('error', (err) => {
    logger.error({ err, name }, 'Redis connection error');
  });

  trackedClients.add(client);
  return client;
}

export function getSharedRedis(): Redis {
  if (!sharedRedis) {
    sharedRedis = createRedisClient('shared');
  }
  return sharedRedis;
}

export async function closeAllRedisConnections(): Promise<void> {
  const clients = Array.from(trackedClients);
  trackedClients.clear();
  sharedRedis = null;
  await Promise.allSettled(clients.map((client) => client.quit()));
}

export async function pingRedis(redis: Redis = getSharedRedis()): Promise<boolean> {
  const pong = await redis.ping();
  return pong === 'PONG';
}
