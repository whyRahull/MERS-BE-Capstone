'use strict';

const express = require('express');
const Joi = require('joi');
const path = require('path');
const { query, getClient } = require('../config/db');
const { verifyToken, requirePolice, requireInternal } = require('../middleware/auth');
const { safePublish } = require('../config/redis');

const router = express.Router();

// ─── Validation Schema ────────────────────────────────────
const sosAlertSchema = Joi.object({
  alert_id: Joi.string().required(),
  camera_id: Joi.string().required(),
  confidence: Joi.number().min(0).max(1).required(),
  evidence_image_path: Joi.string().allow('', null),
  location_name: Joi.string().max(255).allow('', null),
  latitude: Joi.number().min(-90).max(90).allow(null),
  longitude: Joi.number().min(-180).max(180).allow(null),
}).unknown(true);

// ─── POST /api/internal/sos-alert ─────────────────────────
/**
 * Internal endpoint called by the handsos-service when a SOS gesture is detected.
 * Requires the X-Internal-Key header to match INTERNAL_API_KEY.
 */
router.post('/sos-alert', requireInternal, async (req, res) => {
  const { error, value } = sosAlertSchema.validate(req.body, { abortEarly: false });

  if (error) {
    return res.status(400).json({
      success: false,
      error: 'Validation failed',
      details: error.details.map((d) => d.message),
    });
  }

  const {
    alert_id,
    camera_id,
    confidence,
    evidence_image_path,
    location_name,
    latitude,
    longitude,
  } = value;

  const dbClient = await getClient();
  try {
    await dbClient.query('BEGIN');

    // Resolve camera DB id and name
    const cameraResult = await dbClient.query(
      'SELECT id, name, location_name FROM cctv_cameras WHERE camera_id::text = $1 OR id::text = $1',
      [camera_id]
    );

    const cameraDbId = cameraResult.rows.length > 0 ? cameraResult.rows[0].id : null;
    const cameraName = cameraResult.rows.length > 0 ? cameraResult.rows[0].name : 'Unknown Camera';
    const cameraLocation = cameraResult.rows.length > 0 ? cameraResult.rows[0].location_name : (location_name || 'Unknown Location');

    // Insert SOS alert
    const insertResult = await dbClient.query(
      `INSERT INTO sos_alerts
         (alert_id, camera_id, camera_name, confidence, evidence_image_path, location_name, latitude, longitude, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'Pending')
       RETURNING id, alert_id, status, created_at`,
      [
        alert_id,
        cameraDbId,
        cameraName,
        confidence,
        evidence_image_path || null,
        cameraLocation,
        latitude || null,
        longitude || null,
      ]
    );

    await dbClient.query('COMMIT');

    const newAlert = insertResult.rows[0];

    let evidence_image_url = null;
    if (evidence_image_path) {
      const filename = path.basename(evidence_image_path);
      evidence_image_url = `${req.protocol}://${req.get('host')}/evidence/${filename}`;
    }

    // Build the payload for pub/sub and Socket.IO
    const alertPayload = {
      id: newAlert.id,
      alert_id: newAlert.alert_id,
      camera_id,
      camera_name: cameraName,
      confidence,
      evidence_image_path,
      evidence_image_url,
      location_name: cameraLocation,
      latitude,
      longitude,
      status: 'Pending',
      created_at: newAlert.created_at,
    };

    // Publish to Redis channel (other subscribers can pick it up)
    await safePublish('handsos:alerts', JSON.stringify(alertPayload));

    // Emit directly via Socket.IO to police-dashboard room
    const io = req.app.get('io');
    if (io) {
      io.to('police-dashboard').emit('new-sos-alert', alertPayload);
    }

    console.log(`[Internal] SOS alert received: ${alert_id} | confidence: ${confidence}`);

    return res.status(201).json({
      success: true,
      id: newAlert.id,
      alert_id: newAlert.alert_id,
      status: 'Pending',
    });
  } catch (err) {
    await dbClient.query('ROLLBACK');
    console.error('[Internal] SOS alert insert error:', err.message);
    return res.status(500).json({ success: false, error: 'Failed to process SOS alert.' });
  } finally {
    dbClient.release();
  }
});

module.exports = router;
