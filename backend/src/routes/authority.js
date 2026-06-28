'use strict';

const express = require('express');
const Joi = require('joi');
const { query } = require('../config/db');
const { verifyToken, requireAuthority, requirePolice } = require('../middleware/auth');

const router = express.Router();

// ─── Validation Schemas ───────────────────────────────────
const cameraSchema = Joi.object({
  name: Joi.string().min(2).max(100).trim().required(),
  stream_url: Joi.string().uri().required(),
  location_name: Joi.string().max(255).trim().required(),
  latitude: Joi.number().min(-90).max(90).required(),
  longitude: Joi.number().min(-180).max(180).required(),
  camera_id: Joi.string().max(100).trim().allow('', null),
  is_active: Joi.boolean().default(true),
});

// ─── GET /api/authority/dashboard ────────────────────────
router.get('/dashboard', verifyToken, requireAuthority, async (req, res) => {
  const authorityId = req.user.id;
  const isPolice = req.user.authority_type === 'POLICE';

  try {
    // Build report condition based on role
    const reportCondition = isPolice
      ? ''
      : `AND (assigned_to = '${authorityId}' OR assigned_to IS NULL)`;

    const [
      alertCountRes,
      reportCountRes,
      pendingAlertsRes,
      highSeverityRes,
      recentAlertsRes,
      recentReportsRes,
    ] = await Promise.all([
      // Only police see alert counts
      isPolice
        ? query("SELECT COUNT(*) AS count FROM sos_alerts")
        : Promise.resolve({ rows: [{ count: 0 }] }),

      query(
        `SELECT COUNT(*) AS count FROM reports r WHERE status NOT IN ('Closed', 'Rejected') ${reportCondition}`
      ),

      isPolice
        ? query("SELECT COUNT(*) AS count FROM sos_alerts WHERE status IN ('Pending', 'Reviewing')")
        : Promise.resolve({ rows: [{ count: 0 }] }),

      query(
        `SELECT COUNT(*) AS count FROM reports r
         WHERE LOWER(severity) IN ('high', 'critical') AND status NOT IN ('Closed', 'Rejected') ${reportCondition}`
      ),

      isPolice
        ? query(
            `SELECT
               sa.id, sa.alert_id, sa.status, sa.confidence, sa.location_name, sa.created_at,
               cc.name AS camera_name
             FROM sos_alerts sa
             LEFT JOIN cctv_cameras cc ON sa.camera_id = cc.id
             ORDER BY sa.created_at DESC
             LIMIT 5`
          )
        : Promise.resolve({ rows: [] }),

      query(
        `SELECT
           r.id, r.report_id, r.incident_type, r.status, r.severity, r.location_name, r.created_at
         FROM reports r
         WHERE 1=1 ${reportCondition}
         ORDER BY r.created_at DESC
         LIMIT 5`
      ),
    ]);

    const alert_count = parseInt(alertCountRes.rows[0].count, 10);
    const report_count = parseInt(reportCountRes.rows[0].count, 10);
    const pending_alerts = parseInt(pendingAlertsRes.rows[0].count, 10);
    const high_severity_reports = parseInt(highSeverityRes.rows[0].count, 10);
    const recent_alerts = recentAlertsRes.rows;
    const recent_reports = recentReportsRes.rows;

    return res.json({
      success: true,
      alert_count,
      report_count,
      pending_alerts,
      high_severity_reports,
      recent_alerts,
      recent_reports,
      dashboard: {
        alert_count,
        report_count,
        pending_alerts,
        high_severity_reports,
        recent_alerts,
        recent_reports,
      },
    });
  } catch (err) {
    console.error('[Authority] Dashboard error:', err.message);
    return res.status(500).json({ success: false, error: 'Failed to load dashboard data.' });
  }
});

// ─── GET /api/authority/list ──────────────────────────────
router.get('/list', verifyToken, requirePolice, async (req, res) => {
  try {
    const result = await query(
      `SELECT id, name, email, authority_type, jurisdiction, is_active, created_at
       FROM authorities
       WHERE is_active = true
       ORDER BY authority_type, name`
    );

    return res.json({
      success: true,
      authorities: result.rows,
    });
  } catch (err) {
    console.error('[Authority] List error:', err.message);
    return res.status(500).json({ success: false, error: 'Failed to retrieve authority list.' });
  }
});

// ─── GET /api/authority/cameras ───────────────────────────
router.get('/cameras', verifyToken, requirePolice, async (req, res) => {
  try {
    const result = await query(
      `SELECT id, camera_id, name, stream_url, location_name, latitude, longitude, is_active, created_at
       FROM cctv_cameras
       ORDER BY location_name, name`
    );

    return res.json({
      success: true,
      cameras: result.rows,
      count: result.rows.length,
    });
  } catch (err) {
    console.error('[Authority] Cameras list error:', err.message);
    return res.status(500).json({ success: false, error: 'Failed to retrieve camera list.' });
  }
});

// ─── POST /api/authority/cameras ──────────────────────────
router.post('/cameras', verifyToken, requirePolice, async (req, res) => {
  const { error, value } = cameraSchema.validate(req.body, { abortEarly: false });

  if (error) {
    return res.status(400).json({
      success: false,
      error: 'Validation failed',
      details: error.details.map((d) => d.message),
    });
  }

  const { name, stream_url, location_name, latitude, longitude, camera_id, is_active } = value;

  try {
    // Check for duplicate stream URL
    const dupCheck = await query(
      'SELECT id FROM cctv_cameras WHERE stream_url = $1',
      [stream_url]
    );
    if (dupCheck.rows.length > 0) {
      return res.status(409).json({
        success: false,
        error: 'A camera with this stream URL is already registered.',
      });
    }

    const result = await query(
      `INSERT INTO cctv_cameras
         (camera_id, name, stream_url, location_name, latitude, longitude, is_active, registered_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id, camera_id, name, stream_url, location_name, latitude, longitude, is_active, created_at`,
      [
        camera_id || null,
        name,
        stream_url,
        location_name,
        latitude,
        longitude,
        is_active !== undefined ? is_active : true,
        req.user.id,
      ]
    );

    return res.status(201).json({
      success: true,
      message: `Camera "${name}" registered successfully.`,
      camera: result.rows[0],
    });
  } catch (err) {
    console.error('[Authority] Camera register error:', err.message);
    return res.status(500).json({ success: false, error: 'Failed to register camera.' });
  }
});

module.exports = router;
