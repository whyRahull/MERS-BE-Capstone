'use strict';

const { Pool } = require('pg');

const pool = new Pool({
  host: process.env.DB_HOST || 'localhost',
  port: parseInt(process.env.DB_PORT, 10) || 5432,
  database: process.env.DB_NAME || 'carevault',
  user: process.env.DB_USER || 'postgres',
  password: process.env.DB_PASSWORD,
  max: 20,                    // Maximum number of connections in pool
  idleTimeoutMillis: 30000,   // Close idle connections after 30s
  connectionTimeoutMillis: 5000, // Fail fast if no connection available
  statement_timeout: 30000,   // Query timeout: 30s
});

// Log pool errors
pool.on('error', (err, client) => {
  console.error('[DB] Unexpected error on idle client:', err.message);
});

/**
 * Execute a parameterized SQL query.
 * @param {string} text - SQL query string with $1, $2 placeholders
 * @param {Array} [params] - Query parameters
 * @returns {Promise<import('pg').QueryResult>}
 */
async function query(text, params) {
  const start = Date.now();
  try {
    const result = await pool.query(text, params);
    const duration = Date.now() - start;
    if (process.env.NODE_ENV !== 'production' && duration > 1000) {
      console.warn(`[DB] Slow query (${duration}ms): ${text.substring(0, 100)}`);
    }
    return result;
  } catch (err) {
    console.error('[DB] Query error:', err.message);
    console.error('[DB] Query:', text);
    throw err;
  }
}

/**
 * Get a client from the pool for transactions.
 * Caller MUST call client.release() when done.
 * @returns {Promise<import('pg').PoolClient>}
 */
async function getClient() {
  return pool.connect();
}

/**
 * Test database connection on startup.
 */
async function connectDB() {
  try {
    const result = await pool.query('SELECT NOW() AS current_time, version() AS pg_version');
    const { current_time, pg_version } = result.rows[0];
    console.log(`[DB] Connected to PostgreSQL`);
    console.log(`[DB] Server time: ${current_time}`);
    console.log(`[DB] Version: ${pg_version.split(' ').slice(0, 2).join(' ')}`);
  } catch (err) {
    console.error('[DB] Connection failed:', err.message);
    throw err;
  }
}

module.exports = { pool, query, getClient, connectDB };
