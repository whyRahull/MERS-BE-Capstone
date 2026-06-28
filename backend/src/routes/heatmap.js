'use strict';

const express = require('express');
const { query } = require('../config/db');
const { verifyToken, requirePolice } = require('../middleware/auth');
const { safeGet, safeSet } = require('../config/redis');

const router = express.Router();

const HEATMAP_CACHE_TTL = 300; // 5 minutes in seconds

// ─── GET /api/heatmap/incidents ───────────────────────────
/**
 * Public endpoint: Returns aggregated incident locations for heatmap rendering.
 * Coordinates are returned as-is (not bucketed) to allow client-side heatmap rendering.
 * Cached in Redis for 5 minutes to reduce DB load.
 * Privacy: Only reports with location data are included. No PII returned.
 */
router.get('/incidents', async (req, res) => {
  const cacheKey = 'heatmap:incidents';

  // Try cache
  try {
    const cached = await safeGet(cacheKey);
    if (cached) {
      return res.json({
        success: true,
        cached: true,
        data: JSON.parse(cached),
      });
    }
  } catch {
    // Cache miss — proceed to DB
  }

  try {
    const result = await query(
      `SELECT
         latitude,
         longitude,
         severity,
         COUNT(*) AS count
       FROM reports
       WHERE
         latitude IS NOT NULL
         AND longitude IS NOT NULL
         AND status != 'Rejected'
       GROUP BY latitude, longitude, severity
       ORDER BY count DESC
       LIMIT 500`
    );

    const data = result.rows.map((row) => ({
      latitude: parseFloat(row.latitude),
      longitude: parseFloat(row.longitude),
      severity: row.severity,
      count: parseInt(row.count, 10),
    }));

    // Cache result
    await safeSet(cacheKey, JSON.stringify(data), { EX: HEATMAP_CACHE_TTL });

    return res.json({
      success: true,
      cached: false,
      data,
    });
  } catch (err) {
    console.error('[Heatmap] Incidents error:', err.message);
    return res.status(500).json({ success: false, error: 'Failed to retrieve incident heatmap data.' });
  }
});

// ─── GET /api/heatmap/alerts ──────────────────────────────
/**
 * Police-only endpoint: Returns SOS alert locations for heatmap.
 * Not cached (alerts update frequently and police need real-time data).
 */
router.get('/alerts', verifyToken, requirePolice, async (req, res) => {
  try {
    const result = await query(
      `SELECT
         latitude,
         longitude,
         COUNT(*) AS count
       FROM sos_alerts
       WHERE
         latitude IS NOT NULL
         AND longitude IS NOT NULL
       GROUP BY latitude, longitude
       ORDER BY count DESC
       LIMIT 500`
    );

    const data = result.rows.map((row) => ({
      latitude: parseFloat(row.latitude),
      longitude: parseFloat(row.longitude),
      count: parseInt(row.count, 10),
    }));

    return res.json({
      success: true,
      data,
    });
  } catch (err) {
    console.error('[Heatmap] Alerts error:', err.message);
    return res.status(500).json({ success: false, error: 'Failed to retrieve alert heatmap data.' });
  }
});

module.exports = router;
