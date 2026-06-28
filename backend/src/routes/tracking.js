'use strict';

const express = require('express');
const { query } = require('../config/db');

const router = express.Router();

// ─── GET /api/track/:reportId ─────────────────────────────
/**
 * Public endpoint: allows victims or witnesses to track report status
 * using their Report ID (e.g. CV-20240615-123456).
 *
 * Privacy guarantees:
 *  - Never returns victim PII (name, email, phone, user_id)
 *  - Never returns submitted IP
 *  - Never reveals whether report is anonymous or not
 *  - Never returns description content to public
 *  - Only returns safe, non-identifying status information
 */
router.get('/:reportId', async (req, res) => {
  const { reportId } = req.params;

  // Validate format to avoid unnecessary DB hits
  if (!reportId || !/^CV-\d{8}-\d{6}$/.test(reportId)) {
    return res.status(400).json({
      success: false,
      error: 'Invalid Report ID format. Expected format: CV-YYYYMMDD-NNNNNN',
    });
  }

  try {
    const reportResult = await query(
      `SELECT
         r.report_id,
         r.incident_type,
         r.status,
         r.severity,
         r.incident_location,
         r.created_at,
         r.updated_at
       FROM reports r
       WHERE r.report_id = $1`,
      [reportId]
    );

    if (reportResult.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Report not found. Please check your Report ID and try again.',
      });
    }

    const report = reportResult.rows[0];

    // Fetch status history
    const historyResult = await query(
      `SELECT
         rsu.status,
         rsu.created_at,
         rsu.created_at AS timestamp,
         rsu.notes
       FROM report_status_updates rsu
       WHERE rsu.report_id = (SELECT id FROM reports WHERE report_id = $1)
       ORDER BY rsu.created_at ASC`,
      [reportId]
    );

    // Friendly status messages for public display
    const statusMessages = {
      Submitted: 'Your report has been received and is in our queue.',
      'Under Review': 'An authority is currently reviewing your report.',
      Investigating: 'Your report is under active investigation.',
      Resolved: 'The matter reported has been addressed.',
      Closed: 'This report has been closed.',
      Rejected: 'This report could not be processed. Please contact us if you believe this is an error.',
    };

    return res.json({
      success: true,
      tracking: {
        report_id: report.report_id,
        incident_type: report.incident_type,
        status: report.status,
        status_message: statusMessages[report.status] || 'Status updated.',
        severity: report.severity,
        location_name: report.incident_location || 'Location not provided',
        submitted_at: report.created_at,
        last_updated: report.updated_at,
        status_history: historyResult.rows,
      },
    });
  } catch (err) {
    console.error('[Tracking] Error:', err.message);
    return res.status(500).json({
      success: false,
      error: 'Unable to retrieve report status. Please try again later.',
    });
  }
});

module.exports = router;
