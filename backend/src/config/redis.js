'use strict';

const { createClient } = require('redis');

let client = null;
let publisherClient = null;
let subscriberClient = null;

function buildClient() {
  const c = createClient({
    url: process.env.REDIS_URL || 'redis://localhost:6379',
    socket: {
      reconnectStrategy: (retries) => {
        if (retries > 10) {
          console.error('[Redis] Max reconnection attempts reached. Giving up.');
          return new Error('Max Redis reconnection attempts reached');
        }
        const delay = Math.min(retries * 100, 3000);
        console.log(`[Redis] Reconnecting in ${delay}ms (attempt ${retries})...`);
        return delay;
      },
    },
  });

  c.on('error', (err) => {
    console.error('[Redis] Client error:', err.message);
  });

  c.on('connect', () => {
    console.log('[Redis] Client connecting...');
  });

  c.on('ready', () => {
    console.log('[Redis] Client ready');
  });

  c.on('reconnecting', () => {
    console.log('[Redis] Client reconnecting...');
  });

  return c;
}

/**
 * Initialize all Redis clients (main, publisher, subscriber).
 * Called once at application startup.
 */
async function createRedisClients() {
  try {
    // Main client for general cache operations
    client = buildClient();
    await client.connect();

    // Dedicated publisher client (cannot be used for other ops while subscribed)
    publisherClient = buildClient();
    await publisherClient.connect();

    // Dedicated subscriber client
    subscriberClient = buildClient();
    await subscriberClient.connect();

    console.log('[Redis] All clients connected successfully');
  } catch (err) {
    console.error('[Redis] Failed to connect:', err.message);
    // Redis is non-critical — log and continue
    console.warn('[Redis] Continuing without Redis. Caching and pub/sub will be unavailable.');
  }
}

/**
 * Get the main Redis client.
 */
function getClient() {
  if (!client || !client.isOpen) {
    throw new Error('Redis client is not connected');
  }
  return client;
}

/**
 * Get the dedicated publisher Redis client.
 */
function getPublisherClient() {
  if (!publisherClient || !publisherClient.isOpen) {
    throw new Error('Redis publisher client is not connected');
  }
  return publisherClient;
}

/**
 * Get the dedicated subscriber Redis client.
 */
function getSubscriberClient() {
  if (!subscriberClient || !subscriberClient.isOpen) {
    throw new Error('Redis subscriber client is not connected');
  }
  return subscriberClient;
}

/**
 * Safely get from cache. Returns null on error instead of throwing.
 * @param {string} key
 * @returns {Promise<string|null>}
 */
async function safeGet(key) {
  try {
    return await getClient().get(key);
  } catch {
    return null;
  }
}

/**
 * Safely set in cache. Silently fails on error.
 * @param {string} key
 * @param {string} value
 * @param {object} [options] - e.g. { EX: 300 } for TTL
 */
async function safeSet(key, value, options = {}) {
  try {
    await getClient().set(key, value, options);
  } catch {
    // Non-critical: cache miss is acceptable
  }
}

/**
 * Safely publish a message. Silently fails on error.
 * @param {string} channel
 * @param {string} message
 */
async function safePublish(channel, message) {
  try {
    await getPublisherClient().publish(channel, message);
  } catch (err) {
    console.error(`[Redis] Failed to publish to ${channel}:`, err.message);
  }
}

module.exports = {
  createRedisClients,
  getClient,
  getPublisherClient,
  getSubscriberClient,
  safeGet,
  safeSet,
  safePublish,
};
