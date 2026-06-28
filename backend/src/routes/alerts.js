'use strict';

const express = require('express');
const Joi = require('joi');
const path = require('path');
const { query, getClient } = require('../config/db');
const { verifyToken, requirePolice, requireInternal } = require('../middleware/auth');
const { safePublish } = require('../config/redis');

const router = express.Router();

// ─── Validation Schemas ───────────────────────────────────
const alertStatusSchema = Joi.object({
  status: Joi.string()
    .valid('Reviewing', 'Approved', 'Dispatched', 'Resolved', 'Dismissed')
    .required(),
  notes: Joi.string().max(1000).trim().allow('', null),
});

// ─── GET /api/alerts ──────────────────────────────────────
router.get('/', verifyToken, requirePolice, async (req, res) => {
  const { status, page = 1, limit = 20 } = req.query;

  const pageNum = Math.max(1, parseInt(page, 10) || 1);
  const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 20));
  const offset = (pageNum - 1) * limitNum;

  try {
    const conditions = [];
    const params = [];
    let pIdx = 1;

    if (status) {
      conditions.push(`sa.status = $${pIdx}`);
      params.push(status);
      pIdx++;
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const countResult = await query(
      `SELECT COUNT(*) AS total FROM sos_alerts sa ${whereClause}`,
      params
    );
    const total = parseInt(countResult.rows[0].total, 10);

    const alertsResult = await query(
      `SELECT
         sa.id, sa.alert_id, sa.status, sa.confidence, sa.evidence_image_path,
         sa.location_name, sa.latitude, sa.longitude, sa.created_at,
         cc.name AS camera_name, cc.stream_url AS camera_stream_url
       FROM sos_alerts sa
       LEFT JOIN cctv_cameras cc ON sa.camera_id = cc.id
       ${whereClause}
       ORDER BY sa.created_at DESC
       LIMIT $${pIdx} OFFSET $${pIdx + 1}`,
      [...params, limitNum, offset]
    );

    const alerts = alertsResult.rows.map((alert) => {
      let evidence_image_url = null;
      if (alert.evidence_image_path) {
        const filename = path.basename(alert.evidence_image_path);
        evidence_image_url = `${req.protocol}://${req.get('host')}/evidence/${filename}`;
      }
      return {
        ...alert,
        evidence_image_url,
      };
    });

    return res.json({
      success: true,
      alerts,
      pagination: {
        page: pageNum,
        limit: limitNum,
        total,
        total_pages: Math.ceil(total / limitNum),
      },
    });
  } catch (err) {
    console.error('[Alerts] List error:', err.message);
    return res.status(500).json({ success: false, error: 'Failed to retrieve alerts.' });
  }
});

// ─── GET /api/alerts/:id ──────────────────────────────────
router.get('/:id', verifyToken, requirePolice, async (req, res) => {
  const { id } = req.params;

  try {
    const result = await query(
      `SELECT
         sa.id, sa.alert_id, sa.status, sa.confidence,
         sa.evidence_image_path, sa.location_name, sa.latitude, sa.longitude,
         sa.created_at, sa.updated_at, sa.notes,
         cc.name AS camera_name, cc.stream_url AS camera_stream_url,
         cc.location_name AS camera_location
       FROM sos_alerts sa
       LEFT JOIN cctv_cameras cc ON sa.camera_id = cc.id
       WHERE sa.alert_id = $1 OR sa.id::text = $1`,
      [id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Alert not found.' });
    }

    const alert = result.rows[0];

    // Build evidence image URL if path exists
    let evidence_image_url = null;
    if (alert.evidence_image_path) {
      const filename = path.basename(alert.evidence_image_path);
      evidence_image_url = `${req.protocol}://${req.get('host')}/evidence/${filename}`;
    }

    return res.json({
      success: true,
      alert: {
        ...alert,
        evidence_image_url,
      },
    });
  } catch (err) {
    console.error('[Alerts] Get detail error:', err.message);
    return res.status(500).json({ success: false, error: 'Failed to retrieve alert.' });
  }
});

// ─── PATCH /api/alerts/:id/status ─────────────────────────
router.patch('/:id/status', verifyToken, requirePolice, async (req, res) => {
  const { id } = req.params;
  const { error, value } = alertStatusSchema.validate(req.body, { abortEarly: false });

  if (error) {
    return res.status(400).json({
      success: false,
      error: 'Validation failed',
      details: error.details.map((d) => d.message),
    });
  }

  const { status, notes } = value;

  try {
    const result = await query(
      `UPDATE sos_alerts
       SET status = $1, notes = $2, updated_at = NOW()
       WHERE alert_id = $3 OR id::text = $3
       RETURNING id, alert_id, status, updated_at`,
      [status, notes || null, id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Alert not found.' });
    }

    // Emit real-time update
    const io = req.app.get('io');
    if (io) {
      io.to('police-dashboard').emit('alert-status-updated', {
        alert_id: result.rows[0].alert_id,
        new_status: status,
        updated_at: result.rows[0].updated_at,
      });
    }

    return res.json({
      success: true,
      message: `Alert status updated to "${status}".`,
      alert_id: result.rows[0].alert_id,
      status,
      updated_at: result.rows[0].updated_at,
    });
  } catch (err) {
    console.error('[Alerts] Status update error:', err.message);
    return res.status(500).json({ success: false, error: 'Failed to update alert status.' });
  }
});

module.exports = router;
