-- =============================================================================
-- CareVault Women & Child Safety Platform
-- Migration: 001 - Initial Schema
-- =============================================================================
-- Migration ID : 001_initial_schema
-- Created      : 2026-06-18
-- Author       : CareVault Engineering
-- Description  : Bootstraps the complete database schema from scratch.
--                This is the first and foundational migration.
--
-- Run with:
--   psql -U <db_user> -d <db_name> -f 001_initial_schema.sql
--
-- Or via any migration tool (Flyway, Alembic, golang-migrate, etc.) by
-- pointing it at this directory.
-- =============================================================================

-- =============================================================================
-- EXTENSIONS
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";


-- =============================================================================
-- TABLE: users
-- Stores registered (and optionally anonymous-capable) end users.
-- =============================================================================

CREATE TABLE IF NOT EXISTS users (
    id                  UUID            PRIMARY KEY DEFAULT uuid_generate_v4(),
    name                VARCHAR(255),
    email               VARCHAR(255)    UNIQUE,
    phone               VARCHAR(20),
    password_hash       VARCHAR(255),
    is_verified         BOOLEAN         NOT NULL DEFAULT false,
    -- For non-anonymous users: only a hash of the government ID is stored
    id_document_hash    VARCHAR(255),
    created_at          TIMESTAMP       NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMP       NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE  users                    IS 'Platform end-users (victims, witnesses, general public).';
COMMENT ON COLUMN users.id_document_hash  IS 'SHA-256 hash of the submitted government ID document. Raw document is never persisted.';


-- =============================================================================
-- TABLE: authorities
-- Police officers and NGO representatives who review/act on reports.
-- =============================================================================

CREATE TABLE IF NOT EXISTS authorities (
    id              UUID            PRIMARY KEY DEFAULT uuid_generate_v4(),
    name            VARCHAR(255)    NOT NULL,
    email           VARCHAR(255)    UNIQUE NOT NULL,
    password_hash   VARCHAR(255)    NOT NULL,
    -- Enforced set: only POLICE or NGO accounts are permitted
    authority_type  VARCHAR(20)     NOT NULL CHECK (authority_type IN ('POLICE', 'NGO')),
    badge_number    VARCHAR(100),
    jurisdiction    VARCHAR(255),
    is_active       BOOLEAN         NOT NULL DEFAULT true,
    created_at      TIMESTAMP       NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE  authorities                IS 'Law-enforcement and NGO personnel with platform access.';
COMMENT ON COLUMN authorities.badge_number   IS 'Official badge or employee number issued by the authority organisation.';
COMMENT ON COLUMN authorities.jurisdiction   IS 'Geographic or administrative area of responsibility.';


-- =============================================================================
-- TABLE: cctv_cameras
-- CCTV feeds registered in the system for AI-assisted SOS detection.
-- =============================================================================

CREATE TABLE IF NOT EXISTS cctv_cameras (
    id              UUID            PRIMARY KEY DEFAULT uuid_generate_v4(),
    name            VARCHAR(255)    NOT NULL,
    -- RTSP stream URL or integer device index for local cameras
    stream_url      TEXT,
    location_name   VARCHAR(255),
    latitude        DECIMAL(10, 8),
    longitude       DECIMAL(11, 8),
    is_active       BOOLEAN         NOT NULL DEFAULT true,
    -- Authority who registered this camera
    added_by        UUID            REFERENCES authorities(id) ON DELETE SET NULL,
    created_at      TIMESTAMP       NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE  cctv_cameras            IS 'Registered camera feeds used by the HandSOS detection service.';
COMMENT ON COLUMN cctv_cameras.stream_url IS 'RTSP URL (e.g. rtsp://...) or integer string for local device index.';


-- =============================================================================
-- TABLE: reports
-- Core incident report table; covers both anonymous and non-anonymous reports.
-- =============================================================================

CREATE TABLE IF NOT EXISTS reports (
    id                  UUID            PRIMARY KEY DEFAULT uuid_generate_v4(),
    -- Human-readable, unique report reference: CV-YYYYMMDD-XXXXXX
    report_id           VARCHAR(30)     UNIQUE NOT NULL,
    report_type         VARCHAR(20)     NOT NULL CHECK (report_type IN ('ANONYMOUS', 'NON_ANONYMOUS')),

    -- Incident details
    incident_type       VARCHAR(100),
    description         TEXT            NOT NULL,
    incident_date       TIMESTAMP,
    incident_location   VARCHAR(255),
    latitude            DECIMAL(10, 8),
    longitude           DECIMAL(11, 8),

    -- Victim information (nullable for anonymous reports)
    victim_name         VARCHAR(255),
    victim_age          INTEGER,
    victim_gender       VARCHAR(20),
    victim_contact      VARCHAR(50),    -- null for anonymous

    -- Supporting information
    suspect_description TEXT,
    witness_info        TEXT,

    -- AI-derived fields
    severity            VARCHAR(20)     CHECK (severity IN ('High', 'Medium', 'Low')),
    ai_summary          TEXT,

    -- Workflow status
    status              VARCHAR(30)     NOT NULL DEFAULT 'Submitted'
                            CHECK (status IN (
                                'Submitted', 'Verified', 'Under Review',
                                'Assigned', 'Dispatched', 'Resolved', 'Closed'
                            )),

    -- Relationships
    user_id             UUID            REFERENCES users(id) ON DELETE SET NULL,
    assigned_to         UUID            REFERENCES authorities(id) ON DELETE SET NULL,

    -- Fraud & flags
    fraud_score         DECIMAL(5, 4)   NOT NULL DEFAULT 0,
    is_flagged          BOOLEAN         NOT NULL DEFAULT false,

    -- Input metadata
    voice_input         BOOLEAN         NOT NULL DEFAULT false,

    created_at          TIMESTAMP       NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMP       NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE  reports             IS 'Primary incident report records submitted by users.';
COMMENT ON COLUMN reports.report_id   IS 'Human-readable unique ID in format CV-YYYYMMDD-XXXXXX.';
COMMENT ON COLUMN reports.fraud_score IS 'AI-assigned probability (0-1) that the report may be fraudulent.';
COMMENT ON COLUMN reports.voice_input IS 'True when the description was captured via voice-to-text.';


-- =============================================================================
-- TABLE: report_status_updates
-- Audit trail of every status change made to a report.
-- =============================================================================

CREATE TABLE IF NOT EXISTS report_status_updates (
    id          UUID        PRIMARY KEY DEFAULT uuid_generate_v4(),
    report_id   UUID        NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
    status      VARCHAR(30) NOT NULL,
    -- Authority who performed the status change
    updated_by  UUID        REFERENCES authorities(id) ON DELETE SET NULL,
    notes       TEXT,
    created_at  TIMESTAMP   NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE report_status_updates IS 'Immutable audit log of every status transition for a report.';


-- =============================================================================
-- TABLE: sos_alerts
-- SOS distress signals detected by the HandSOS AI service via CCTV.
-- =============================================================================

CREATE TABLE IF NOT EXISTS sos_alerts (
    id                  UUID            PRIMARY KEY DEFAULT uuid_generate_v4(),
    -- System-generated unique alert reference
    alert_id            VARCHAR(50)     UNIQUE NOT NULL,

    -- Source camera details (denormalised for historical record-keeping)
    camera_id           UUID            REFERENCES cctv_cameras(id) ON DELETE SET NULL,
    camera_name         VARCHAR(255),
    location_name       VARCHAR(255),
    latitude            DECIMAL(10, 8),
    longitude           DECIMAL(11, 8),

    -- Evidence captured at detection time
    evidence_image_path VARCHAR(500),
    confidence          DECIMAL(5, 4),  -- Model confidence score (0-1)

    -- Workflow
    status              VARCHAR(20)     NOT NULL DEFAULT 'Pending'
                            CHECK (status IN (
                                'Pending', 'Reviewing', 'Approved',
                                'Dispatched', 'Resolved', 'Dismissed'
                            )),
    reviewed_by         UUID            REFERENCES authorities(id) ON DELETE SET NULL,
    dispatched_at       TIMESTAMP,
    resolved_at         TIMESTAMP,
    notes               TEXT,

    created_at          TIMESTAMP       NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMP       NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE  sos_alerts                     IS 'Distress alerts auto-detected from CCTV feeds by the HandSOS service.';
COMMENT ON COLUMN sos_alerts.evidence_image_path IS 'Relative or absolute path to the captured evidence frame on disk/object storage.';
COMMENT ON COLUMN sos_alerts.confidence          IS 'Model confidence score at detection time (0.0 – 1.0).';


-- =============================================================================
-- TABLE: ai_summaries
-- Stores AI-generated summaries for reports, decoupled for traceability.
-- =============================================================================

CREATE TABLE IF NOT EXISTS ai_summaries (
    id                  UUID        PRIMARY KEY DEFAULT uuid_generate_v4(),
    report_id           UUID        NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
    summary_text        TEXT,
    severity_raw        VARCHAR(50),    -- Raw label as returned by the model
    -- 'rule_based' | 'ml_model' | 'llm' etc.
    processing_method   VARCHAR(50)     NOT NULL DEFAULT 'rule_based',
    created_at          TIMESTAMP       NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE  ai_summaries                   IS 'AI-generated summaries attached to reports; supports multiple processing methods.';
COMMENT ON COLUMN ai_summaries.severity_raw      IS 'Unmodified label returned by the severity model before normalisation.';
COMMENT ON COLUMN ai_summaries.processing_method IS 'Method used to produce the summary: rule_based, ml_model, or llm.';


-- =============================================================================
-- INDEXES
-- =============================================================================

-- reports -------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_reports_report_id    ON reports (report_id);
CREATE INDEX IF NOT EXISTS idx_reports_status       ON reports (status);
CREATE INDEX IF NOT EXISTS idx_reports_severity     ON reports (severity);
CREATE INDEX IF NOT EXISTS idx_reports_user_id      ON reports (user_id);
CREATE INDEX IF NOT EXISTS idx_reports_geo          ON reports (latitude, longitude);
CREATE INDEX IF NOT EXISTS idx_reports_created_at   ON reports (created_at DESC);

-- sos_alerts ----------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_sos_alert_id         ON sos_alerts (alert_id);
CREATE INDEX IF NOT EXISTS idx_sos_status           ON sos_alerts (status);
CREATE INDEX IF NOT EXISTS idx_sos_created_at       ON sos_alerts (created_at DESC);

-- report_status_updates -----------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_rsu_report_id        ON report_status_updates (report_id);

-- authorities ---------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_auth_type            ON authorities (authority_type);


-- =============================================================================
-- SEED DATA
-- =============================================================================
-- NOTE: Passwords below are placeholder bcrypt hashes.
--       Replace with real hashes before deploying to any environment.
--       Placeholder value represents: bcrypt("CareVault@2024!")
-- =============================================================================

-- Authority: Police accounts ------------------------------------------------
INSERT INTO authorities (id, name, email, password_hash, authority_type, badge_number, jurisdiction, is_active)
VALUES
    (
        uuid_generate_v4(),
        'Inspector Priya Sharma',
        'priya.sharma@delhipolice.gov.in',
        '$2b$12$placeholder_hash_police_officer_001',
        'POLICE',
        'DL-CRT-4821',
        'Central Delhi',
        true
    ),
    (
        uuid_generate_v4(),
        'Sub-Inspector Arjun Mehta',
        'arjun.mehta@mumbaipolice.gov.in',
        '$2b$12$placeholder_hash_police_officer_002',
        'POLICE',
        'MH-DGP-7734',
        'South Mumbai',
        true
    )
ON CONFLICT (email) DO NOTHING;

-- Authority: NGO account ----------------------------------------------------
INSERT INTO authorities (id, name, email, password_hash, authority_type, badge_number, jurisdiction, is_active)
VALUES
    (
        uuid_generate_v4(),
        'Dr. Meena Krishnan',
        'meena.krishnan@sheroes-ngo.org',
        '$2b$12$placeholder_hash_ngo_officer_001',
        'NGO',
        NULL,
        'Pan India',
        true
    )
ON CONFLICT (email) DO NOTHING;

-- CCTV Cameras --------------------------------------------------------------
INSERT INTO cctv_cameras (id, name, stream_url, location_name, latitude, longitude, is_active)
VALUES
    (
        uuid_generate_v4(),
        'Central Park Gate - Cam 01',
        'rtsp://192.168.1.101:554/stream1',
        'Central Park Main Entrance, New Delhi',
        28.63290000,
        77.21910000,
        true
    ),
    (
        uuid_generate_v4(),
        'Railway Station East - Cam 07',
        'rtsp://192.168.1.102:554/stream1',
        'New Delhi Railway Station, East Entrance',
        28.64270000,
        77.21940000,
        true
    ),
    (
        uuid_generate_v4(),
        'Women Safety Zone - Local Dev',
        '0',
        'Development / Local Webcam',
        NULL,
        NULL,
        false
    )
ON CONFLICT DO NOTHING;
