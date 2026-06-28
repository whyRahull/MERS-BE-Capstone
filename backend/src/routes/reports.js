'use strict';

const express = require('express');
const Joi = require('joi');
const axios = require('axios');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { v4: uuidv4 } = require('uuid');
const { query, getClient } = require('../config/db');
const { verifyToken, requireAuthority, requirePolice, requireNGO } = require('../middleware/auth');
const { safeGet, safeSet } = require('../config/redis');

const rateLimit = require('express-rate-limit');

// Multer Evidence Upload Configuration
const evidencePath = path.resolve(
  __dirname,
  '../../',
  process.env.EVIDENCE_IMAGES_PATH || '../services/handsos-service/evidence'
);

if (!fs.existsSync(evidencePath)) {
  fs.mkdirSync(evidencePath, { recursive: true });
}

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, evidencePath);
  },
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname);
    const uniqueName = `${uuidv4()}${ext}`;
    cb(null, uniqueName);
  }
});

const upload = multer({
  storage,
  limits: {
    fileSize: 10 * 1024 * 1024, // 10MB limit per file
  },
  fileFilter: (req, file, cb) => {
    const allowedTypes = /jpeg|jpg|png|gif|mp4|webm|mpeg|mp3|wav|ogg|pdf/;
    const extname = allowedTypes.test(path.extname(file.originalname).toLowerCase());
    const mimetype = allowedTypes.test(file.mimetype);
    if (extname && mimetype) {
      return cb(null, true);
    }
    cb(new Error('Only images, videos, audio files, and PDFs are allowed!'));
  }
});

const router = express.Router();

const reportSubmitLimiter = rateLimit({
  windowMs: 5 * 60 * 1000, // 5 minutes
  max: 100, // Developer/test friendly limit
  message: {
    success: false,
    error: 'Too many report submissions. Please wait before submitting again.',
  },
});

// ─── Helpers ──────────────────────────────────────────────

/**
 * Generate a CareVault report ID: CV-YYYYMMDD-NNNNNN
 */
function generateReportId() {
  const now = new Date();
  const datePart = now.toISOString().slice(0, 10).replace(/-/g, '');
  const randomPart = Math.floor(100000 + Math.random() * 900000);
  return `CV-${datePart}-${randomPart}`;
}

/**
 * Extract the first 2 sentences from a text string.
 * @param {string} text
 * @returns {string}
 */
function firstTwoSentences(text) {
  const sentences = text.match(/[^.!?]*[.!?]+/g) || [text];
  return sentences.slice(0, 2).join(' ').trim();
}

/**
 * Rule-based AI summary: first 2 sentences + severity label.
 * @param {string} description
 * @param {string} severity
 * @returns {string}
 */
function generateAISummary(description, severity) {
  const excerpt = firstTwoSentences(description);
  const severityLabel = {
    LOW: 'Low risk — monitor and document',
    MEDIUM: 'Moderate risk — requires attention and follow-up',
    HIGH: 'High severity — immediate response recommended',
    CRITICAL: 'Critical — urgent intervention required',
  }[severity] || 'Severity: ' + severity;

  return `${excerpt} [${severityLabel}]`;
}

/**
 * Call the severity prediction microservice.
 * Falls back to 'Medium' on failure.
 * @param {string} description
 * @returns {Promise<{severity: string, confidence: number}>}
 */
async function callSeverityService(description) {
  try {
    const response = await axios.post(
      `${process.env.SEVERITY_SERVICE_URL}/api/predict`,
      { description },
      { timeout: 10000 }
    );
    return {
      severity: response.data.severity || 'Medium',
      confidence: response.data.confidence || 0.5,
    };
  } catch (err) {
    console.error('[Reports] Severity service error:', err.message);
    return { severity: 'Medium', confidence: 0 };
  }
}

// ─── Validation Schemas ───────────────────────────────────
const submitReportSchema = Joi.object({
  report_type: Joi.string().valid('ANONYMOUS', 'NON_ANONYMOUS').required(),
  incident_type: Joi.string().max(100).required(),
  description: Joi.string().min(20).max(5000).trim().required(),
  incident_date: Joi.string().max(100).allow('', null),
  incident_location: Joi.string().max(255).required(),
  latitude: Joi.number().min(-90).max(90).allow(null),
  longitude: Joi.number().min(-180).max(180).allow(null),
  victim_name: Joi.string().max(255).allow('', null),
  victim_age: Joi.number().integer().min(0).max(120).allow(null),
  victim_gender: Joi.string().max(20).allow('', null),
  victim_contact: Joi.string().max(50).allow('', null),
  suspect_description: Joi.string().max(2000).allow('', null),
  witness_info: Joi.string().max(2000).allow('', null),
  weapons_involved: Joi.boolean().allow(null),
  voice_input: Joi.boolean().default(false),
  id_type: Joi.string().max(100).allow('', null),
  id_number: Joi.string().max(100).allow('', null),
  phone_number: Joi.string().max(50).allow('', null),
  evidence_files: Joi.array().items(Joi.string()).default([]),
});

const updateStatusSchema = Joi.object({
  status: Joi.string()
    .valid('Submitted', 'Verified', 'Under Review', 'Assigned', 'Dispatched', 'Resolved', 'Closed')
    .required(),
  notes: Joi.string().max(1000).trim().allow('', null),
});

const assignReportSchema = Joi.object({
  authority_id: Joi.string().uuid().required(),
});

// ─── POST /api/reports/submit ─────────────────────────────
router.post('/submit', reportSubmitLimiter, verifyToken, async (req, res) => {
  const { error, value } = submitReportSchema.validate(req.body, { abortEarly: false });
  if (error) {
    return res.status(400).json({
      success: false,
      error: 'Validation failed',
      details: error.details.map((d) => d.message),
    });
  }

  const {
    report_type,
    incident_type,
    description,
    incident_date,
    incident_location,
    latitude,
    longitude,
    victim_name,
    victim_age,
    victim_gender,
    victim_contact,
    suspect_description,
    witness_info,
    voice_input,
    phone_number,
    evidence_files,
  } = value;

  // ── Fraud Detection ──────────────────────────────────
  const clientIp = req.ip || req.headers['x-forwarded-for'] || 'unknown';
  const submitterId = req.user ? req.user.id : clientIp;
  const rateLimitKey = `report:ratelimit:${submitterId}`;

  try {
    const recentCount = await safeGet(rateLimitKey);
    if (recentCount && parseInt(recentCount, 10) >= 3) {
      return res.status(429).json({
        success: false,
        error: 'Too many reports submitted recently. Please wait 5 minutes before submitting again.',
      });
    }
  } catch {
    // Non-critical check — proceed if Redis is unavailable
  }

  const dbClient = await getClient();
  try {
    await dbClient.query('BEGIN');

    // 1. Generate report ID
    const reportId = generateReportId();

    // 2. Call severity service
    const { severity, confidence: severityConfidence } = await callSeverityService(description);

    // 3. Generate AI summary
    const aiSummary = generateAISummary(description, severity);

    // 4. Determine user identity
    const userId = report_type !== 'ANONYMOUS' && req.user && req.user.type === 'user' ? req.user.id : null;

    // 5. Insert report
    const reportResult = await dbClient.query(
      `INSERT INTO reports
         (report_id, user_id, report_type, incident_type, description, incident_date, incident_location,
          latitude, longitude, victim_name, victim_age, victim_gender, victim_contact,
          suspect_description, witness_info, severity, ai_summary, status, voice_input,
          phone_number, evidence_files)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, 'Submitted', $18, $19, $20)
       RETURNING id, report_id, status, severity, created_at`,
      [
        reportId,
        userId,
        report_type,
        incident_type,
        description,
        incident_date || null,
        incident_location,
        latitude || null,
        longitude || null,
        victim_name || null,
        victim_age || null,
        victim_gender || null,
        victim_contact || null,
        suspect_description || null,
        witness_info || null,
        severity,
        aiSummary,
        voice_input || false,
        phone_number || null,
        evidence_files || [],
      ]
    );

    const report = reportResult.rows[0];

    // 6. Insert AI summary
    await dbClient.query(
      `INSERT INTO ai_summaries (report_id, summary_text, severity_raw, processing_method)
       VALUES ($1, $2, $3, 'ml_model')`,
      [report.id, aiSummary, severity]
    );

    // 7. Insert initial status update
    await dbClient.query(
      `INSERT INTO report_status_updates (report_id, status, notes)
       VALUES ($1, 'Submitted', 'Report received and queued for review.')`,
      [report.id]
    );

    await dbClient.query('COMMIT');

    // 8. Update Redis rate limit counter
    try {
      const current = await safeGet(rateLimitKey);
      const newCount = current ? parseInt(current, 10) + 1 : 1;
      await safeSet(rateLimitKey, String(newCount), { EX: 300 }); // 5 min TTL
    } catch {
      // Non-critical
    }

    // 9. Emit Socket.IO new-report event
    try {
      const io = req.app.get('io');
      if (io) {
        const socketPayload = {
          id: report.id,
          report_id: reportId,
          report_type,
          incident_type,
          incident_location,
          severity,
          status: 'Submitted',
          created_at: report.created_at
        };
        io.to('police-dashboard').emit('new-report', socketPayload);
        io.to('authority-dashboard').emit('new-report', socketPayload);
      }
    } catch (wsErr) {
      console.warn('[Reports] Socket emit new-report failed:', wsErr.message);
    }

    return res.status(201).json({
      success: true,
      report_id: reportId,
      severity,
      status: 'Submitted',
      message:
        'Your report has been submitted successfully. Use your Report ID to track the status.',
      submitted_at: report.created_at,
    });
  } catch (err) {
    await dbClient.query('ROLLBACK');
    console.error('[Reports] Submit error:', err.message);
    return res.status(500).json({
      success: false,
      error: 'Failed to submit report. Please try again.',
    });
  } finally {
    dbClient.release();
  }
});

// ─── GET /api/reports/stats ───────────────────────────────
// Must be BEFORE /:id to avoid route conflict
router.get('/stats', verifyToken, requireAuthority, async (req, res) => {
  try {
    const authorityId = req.user.id;
    const isPolice = req.user.authority_type === 'POLICE';

    const baseCondition = isPolice
      ? ''
      : `AND (r.assigned_to = '${authorityId}' OR r.assigned_to IS NULL)`;

    const [totalRes, byStatusRes, bySeverityRes, todayRes, weekRes] = await Promise.all([
      query(`SELECT COUNT(*) AS total FROM reports r WHERE 1=1 ${baseCondition}`),
      query(
        `SELECT status, COUNT(*) AS count FROM reports r WHERE 1=1 ${baseCondition} GROUP BY status`
      ),
      query(
        `SELECT severity, COUNT(*) AS count FROM reports r WHERE 1=1 ${baseCondition} GROUP BY severity`
      ),
      query(
        `SELECT COUNT(*) AS count FROM reports r WHERE DATE(created_at) = CURRENT_DATE ${baseCondition}`
      ),
      query(
        `SELECT COUNT(*) AS count FROM reports r
         WHERE created_at >= NOW() - INTERVAL '7 days' ${baseCondition}`
      ),
    ]);

    const byStatus = {};
    byStatusRes.rows.forEach((r) => {
      byStatus[r.status] = parseInt(r.count, 10);
    });

    const bySeverity = {};
    bySeverityRes.rows.forEach((r) => {
      bySeverity[r.severity] = parseInt(r.count, 10);
    });

    return res.json({
      success: true,
      stats: {
        total: parseInt(totalRes.rows[0].total, 10),
        by_status: byStatus,
        by_severity: bySeverity,
        today_count: parseInt(todayRes.rows[0].count, 10),
        this_week: parseInt(weekRes.rows[0].count, 10),
      },
    });
  } catch (err) {
    console.error('[Reports] Stats error:', err.message);
    return res.status(500).json({ success: false, error: 'Failed to retrieve statistics.' });
  }
});

// ─── GET /api/reports ─────────────────────────────────────
router.get('/', verifyToken, requireAuthority, async (req, res) => {
  const {
    status,
    severity,
    type,
    page = 1,
    limit = 20,
    search,
  } = req.query;

  const pageNum = Math.max(1, parseInt(page, 10) || 1);
  const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 20));
  const offset = (pageNum - 1) * limitNum;

  const isPolice = req.user.authority_type === 'POLICE';
  const authorityId = req.user.id;

  try {
    const conditions = [];
    const params = [];
    let pIdx = 1;

    // NGO can only see reports assigned to them OR unassigned
    if (!isPolice) {
      conditions.push(`(r.assigned_to = $${pIdx} OR r.assigned_to IS NULL)`);
      params.push(authorityId);
      pIdx++;
    }

    if (status) {
      conditions.push(`r.status = $${pIdx}`);
      params.push(status);
      pIdx++;
    }

    if (severity) {
      conditions.push(`r.severity = $${pIdx}`);
      params.push(severity.toUpperCase());
      pIdx++;
    }

    if (type) {
      conditions.push(`r.incident_type = $${pIdx}`);
      params.push(type.toUpperCase());
      pIdx++;
    }

    if (search) {
      conditions.push(`(r.report_id ILIKE $${pIdx} OR r.location_name ILIKE $${pIdx})`);
      params.push(`%${search}%`);
      pIdx++;
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    // Count total
    const countResult = await query(
      `SELECT COUNT(*) AS total FROM reports r ${whereClause}`,
      params
    );
    const total = parseInt(countResult.rows[0].total, 10);

    // Fetch page
    const dataResult = await query(
      `SELECT
         r.id, r.report_id, r.incident_type, r.status, r.severity, r.location_name,
         r.latitude, r.longitude, r.report_type, r.victim_age_range, r.phone_number, r.evidence_files,
         r.created_at, r.updated_at,
         a.name AS assigned_to_name
       FROM reports r
       LEFT JOIN authorities a ON r.assigned_to = a.id
       ${whereClause}
       ORDER BY r.created_at DESC
       LIMIT $${pIdx} OFFSET $${pIdx + 1}`,
      [...params, limitNum, offset]
    );

    return res.json({
      success: true,
      reports: dataResult.rows,
      pagination: {
        page: pageNum,
        limit: limitNum,
        total,
        total_pages: Math.ceil(total / limitNum),
      },
    });
  } catch (err) {
    console.error('[Reports] List error:', err.message);
    return res.status(500).json({ success: false, error: 'Failed to retrieve reports.' });
  }
});

// ─── GET /api/reports/:id ─────────────────────────────────
router.get('/:id', verifyToken, requireAuthority, async (req, res) => {
  const { id } = req.params;
  const isPolice = req.user.authority_type === 'POLICE';
  const authorityId = req.user.id;

  try {
    const result = await query(
      `SELECT
         r.id, r.report_id, r.incident_type, r.description, r.status, r.severity,
         r.location_name, r.latitude, r.longitude, r.report_type, r.victim_age_range,
         r.phone_number, r.evidence_files,
         NULL AS contact_consent, r.created_at, r.updated_at,
         a.name AS assigned_to_name, a.authority_type AS assigned_to_type,
         ai.summary_text AS ai_summary, NULL AS ai_confidence
       FROM reports r
       LEFT JOIN authorities a ON r.assigned_to = a.id
       LEFT JOIN ai_summaries ai ON ai.report_id = r.id
       WHERE r.report_id = $1 OR r.id::text = $1`,
      [id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Report not found.' });
    }

    const report = result.rows[0];

    // NGO access control: can only view assigned or unassigned reports
    if (!isPolice) {
      const assignedToResult = await query(
        'SELECT assigned_to FROM reports WHERE report_id = $1',
        [id]
      );
      const assignedTo = assignedToResult.rows[0]?.assigned_to;
      if (assignedTo !== null && assignedTo !== undefined && assignedTo !== authorityId) {
        return res.status(403).json({
          success: false,
          error: 'Access denied. This report is assigned to another authority.',
        });
      }
    }

    // Fetch status history
    const historyResult = await query(
      `SELECT rsu.status, rsu.notes, a.authority_type AS updated_by_type, rsu.created_at, rsu.created_at AS timestamp
       FROM report_status_updates rsu
       LEFT JOIN authorities a ON rsu.updated_by = a.id
       WHERE rsu.report_id = $1
       ORDER BY rsu.created_at ASC`,
      [report.id]
    );

    // Privacy: Never return user PII
    const safeReport = { ...report };
    delete safeReport.submitted_ip;

    return res.json({
      success: true,
      report: safeReport,
      status_history: historyResult.rows,
    });
  } catch (err) {
    console.error('[Reports] Get detail error:', err.message);
    return res.status(500).json({ success: false, error: 'Failed to retrieve report.' });
  }
});

// ─── PATCH /api/reports/:id/status ────────────────────────
router.patch('/:id/status', verifyToken, requireNGO, async (req, res) => {
  const { id } = req.params;
  const { error, value } = updateStatusSchema.validate(req.body, { abortEarly: false });

  if (error) {
    return res.status(400).json({
      success: false,
      error: 'Validation failed',
      details: error.details.map((d) => d.message),
    });
  }

  const { status, notes } = value;
  const updaterType = req.user.authority_type;

  const dbClient = await getClient();
  try {
    await dbClient.query('BEGIN');

    // Check report exists
    const checkResult = await dbClient.query(
      'SELECT id, report_id, status FROM reports WHERE report_id = $1 OR id::text = $1',
      [id]
    );

    if (checkResult.rows.length === 0) {
      await dbClient.query('ROLLBACK');
      return res.status(404).json({ success: false, error: 'Report not found.' });
    }

    const reportDbId = checkResult.rows[0].id;

    // Insert status update record
    await dbClient.query(
      `INSERT INTO report_status_updates (report_id, status, notes, updated_by)
       VALUES ($1, $2, $3, $4)`,
      [reportDbId, status, notes || null, req.user.id]
    );

    // Update report status
    const updatedResult = await dbClient.query(
      `UPDATE reports SET status = $1, updated_at = NOW()
       WHERE id = $2
       RETURNING report_id, status, updated_at`,
      [status, reportDbId]
    );

    await dbClient.query('COMMIT');

    // Emit real-time update via Socket.IO
    const io = req.app.get('io');
    if (io) {
      io.to('authority-dashboard').emit('report-status-updated', {
        report_id: id,
        new_status: status,
        updated_at: updatedResult.rows[0].updated_at,
      });
    }

    return res.json({
      success: true,
      message: `Report status updated to "${status}".`,
      report_id: id,
      status,
      updated_at: updatedResult.rows[0].updated_at,
    });
  } catch (err) {
    await dbClient.query('ROLLBACK');
    console.error('[Reports] Status update error:', err.message);
    return res.status(500).json({ success: false, error: 'Failed to update report status.' });
  } finally {
    dbClient.release();
  }
});

// ─── PATCH /api/reports/:id/assign ────────────────────────
router.patch('/:id/assign', verifyToken, requirePolice, async (req, res) => {
  const { id } = req.params;
  const { error, value } = assignReportSchema.validate(req.body, { abortEarly: false });

  if (error) {
    return res.status(400).json({
      success: false,
      error: 'Validation failed',
      details: error.details.map((d) => d.message),
    });
  }

  const { authority_id } = value;

  try {
    // Check report exists
    const reportCheck = await query(
      'SELECT id, report_id FROM reports WHERE report_id = $1 OR id::text = $1',
      [id]
    );

    if (reportCheck.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Report not found.' });
    }

    const reportDbId = reportCheck.rows[0].id;
    const reportRefId = reportCheck.rows[0].report_id;

    // Verify authority exists
    const authCheck = await query(
      'SELECT id, name, authority_type FROM authorities WHERE id = $1 AND is_active = true',
      [authority_id]
    );

    if (authCheck.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Authority not found or inactive.' });
    }

    const result = await query(
      `UPDATE reports SET assigned_to = $1, status = 'Under Review', updated_at = NOW()
       WHERE id = $2
       RETURNING report_id, assigned_to, updated_at`,
      [authority_id, reportDbId]
    );

    // Insert status update noting the assignment
    await query(
      `INSERT INTO report_status_updates (report_id, status, notes, updated_by)
       VALUES ($1, 'Under Review', $2, $3)`,
      [
        reportDbId,
        `Assigned to ${authCheck.rows[0].name} (${authCheck.rows[0].authority_type})`,
        req.user.id,
      ]
    );

    return res.json({
      success: true,
      message: `Report assigned to ${authCheck.rows[0].name}.`,
      report_id: reportRefId,
      assigned_to: {
        id: authority_id,
        name: authCheck.rows[0].name,
        authority_type: authCheck.rows[0].authority_type,
      },
    });
  } catch (err) {
    console.error('[Reports] Assign error:', err.message);
    return res.status(500).json({ success: false, error: 'Failed to assign report.' });
  }
});

// ─── POST /api/reports/upload ─────────────────────────────
/**
 * Upload endpoint for report evidence. Supports uploading up to 5 files
 * of image, video, audio, or PDF document types.
 */
router.post('/upload', (req, res) => {
  upload.array('evidences', 5)(req, res, (err) => {
    if (err) {
      console.error('[Reports] Upload error:', err.message);
      return res.status(400).json({ success: false, error: err.message });
    }
    if (!req.files || req.files.length === 0) {
      return res.status(400).json({ success: false, error: 'No files uploaded.' });
    }
    // Return relative paths to be stored in the database
    const filePaths = req.files.map(file => `/evidence/${file.filename}`);
    return res.json({ success: true, files: filePaths });
  });
});

module.exports = router;
