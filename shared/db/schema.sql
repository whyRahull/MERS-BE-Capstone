-- =============================================================================
-- CareVault Women & Child Safety Platform
-- Database Schema - PostgreSQL
-- =============================================================================
-- File   : shared/db/schema.sql
-- Purpose: Full DDL for the CareVault platform including all tables,
--          indexes, constraints, and seed data.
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

    phone_number        VARCHAR(50),
    evidence_files      TEXT[]          NOT NULL DEFAULT '{}',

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

COMMENT ON TABLE  sos_alerts                    IS 'Distress alerts auto-detected from CCTV feeds by the HandSOS service.';
COMMENT ON COLUMN sos_alerts.evidence_image_path IS 'Relative or absolute path to the captured evidence frame on disk/object storage.';
COMMENT ON COLUMN sos_alerts.confidence         IS 'Model confidence score at detection time (0.0 – 1.0).';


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

COMMENT ON TABLE  ai_summaries                  IS 'AI-generated summaries attached to reports; supports multiple processing methods.';
COMMENT ON COLUMN ai_summaries.severity_raw     IS 'Unmodified label returned by the severity model before normalisation.';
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
        '$2a$10$.dqmEAVwbtYCWu65p9dn2.V3ae8aT16k9FGq/b7xCpdW8.0QKxJya', -- CareVault@2024!
        'POLICE',
        'DL-CRT-4821',
        'Central Delhi',
        true
    ),
    (
        uuid_generate_v4(),
        'Sub-Inspector Arjun Mehta',
        'arjun.mehta@mumbaipolice.gov.in',
        '$2a$10$.dqmEAVwbtYCWu65p9dn2.V3ae8aT16k9FGq/b7xCpdW8.0QKxJya', -- CareVault@2024!
        'POLICE',
        'MH-DGP-7734',
        'South Mumbai',
        true
    ),
    (
        uuid_generate_v4(),
        'System Police Control',
        'police@carevault.gov.in',
        '$2a$10$ZHKBCUju5ZWEXljpBHEFiOlWHrjnCQ3CIzRJZA2RJC2eqB.b9Dt5G', -- Police@123
        'POLICE',
        'SYS-POL-001',
        'All',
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
        '$2a$10$.dqmEAVwbtYCWu65p9dn2.V3ae8aT16k9FGq/b7xCpdW8.0QKxJya', -- CareVault@2024!
        'NGO',
        NULL,
        'Pan India',
        true
    ),
    (
        uuid_generate_v4(),
        'Sheroes Support Officer',
        'ngo@carevault.org.in',
        '$2a$10$8uV2yMd0xX7t1fwJey815eCjPCYpmj.CcwrR.SWHN2tH/nWCg.M6m', -- NGO@123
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

-- CCTV Cameras - Local dev active state update
UPDATE cctv_cameras SET is_active = true WHERE stream_url = '0';

-- =============================================================================
-- DATABASE COMPATIBILITY LAYER FOR BACKEND QUERIES
-- =============================================================================

ALTER TABLE reports ADD COLUMN IF NOT EXISTS location_name VARCHAR(255);
UPDATE reports SET location_name = incident_location WHERE location_name IS NULL;

ALTER TABLE cctv_cameras ADD COLUMN IF NOT EXISTS camera_id UUID;
UPDATE cctv_cameras SET camera_id = id WHERE camera_id IS NULL;

ALTER TABLE reports ADD COLUMN IF NOT EXISTS victim_age_range VARCHAR(50);

-- Trigger to sync location fields on reports
CREATE OR REPLACE FUNCTION sync_report_locations()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW.location_name IS NULL AND NEW.incident_location IS NOT NULL THEN
        NEW.location_name := NEW.incident_location;
    ELSIF NEW.incident_location IS NULL AND NEW.location_name IS NOT NULL THEN
        NEW.incident_location := NEW.location_name;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trigger_sync_report_locations ON reports;
CREATE TRIGGER trigger_sync_report_locations
BEFORE INSERT OR UPDATE ON reports
FOR EACH ROW
EXECUTE FUNCTION sync_report_locations();

-- Trigger to sync camera id
CREATE OR REPLACE FUNCTION sync_camera_id()
RETURNS TRIGGER AS $$
BEGIN
    NEW.camera_id := NEW.id;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trigger_sync_camera_id ON cctv_cameras;
CREATE TRIGGER trigger_sync_camera_id
BEFORE INSERT OR UPDATE ON cctv_cameras
FOR EACH ROW
EXECUTE FUNCTION sync_camera_id();
