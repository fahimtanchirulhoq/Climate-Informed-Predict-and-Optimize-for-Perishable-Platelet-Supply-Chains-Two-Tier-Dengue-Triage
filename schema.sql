-- Dengue Triage & Hospital Referral Portal — PostgreSQL Schema (7 Tables)
-- Student project, not medical advice. All patients and hospitals in this project are made up.

CREATE TABLE IF NOT EXISTS hospitals (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  address TEXT NOT NULL,
  upazila_district TEXT NOT NULL,
  latitude DOUBLE PRECISION NOT NULL,
  longitude DOUBLE PRECISION NOT NULL,
  total_dengue_beds INTEGER NOT NULL DEFAULT 0,
  available_dengue_beds INTEGER NOT NULL DEFAULT 0,
  platelet_status TEXT NOT NULL DEFAULT 'AVAILABLE' CHECK (platelet_status IN ('AVAILABLE', 'LOW', 'UNAVAILABLE')),
  is_verified BOOLEAN NOT NULL DEFAULT FALSE,
  availability_updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  firebase_uid TEXT UNIQUE,
  name TEXT NOT NULL,
  phone TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('CHW', 'HOSPITAL_STAFF', 'ADMIN')),
  hospital_id INTEGER REFERENCES hospitals(id) ON DELETE SET NULL,
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS patients (
  id SERIAL PRIMARY KEY,
  patient_code TEXT NOT NULL UNIQUE,
  age INTEGER NOT NULL CHECK (age >= 0 AND age <= 120),
  coarse_area TEXT NOT NULL,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS clinical_rule_config (
  id SERIAL PRIMARY KEY,
  version_name TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT FALSE,
  weights JSONB NOT NULL,
  platelet_red_flag_threshold INTEGER NOT NULL DEFAULT 50000,
  hematocrit_rise_threshold INTEGER NOT NULL DEFAULT 20,
  low_tier_max_pct INTEGER NOT NULL DEFAULT 29,
  moderate_tier_max_pct INTEGER NOT NULL DEFAULT 69,
  ticket_expiry_hours INTEGER NOT NULL DEFAULT 6,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS triage_assessments (
  id SERIAL PRIMARY KEY,
  patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  entered_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  day_of_fever INTEGER NOT NULL CHECK (day_of_fever >= 1),
  warning_signs JSONB NOT NULL,
  symptoms JSONB NOT NULL,
  platelet_count INTEGER,
  hematocrit_pct DOUBLE PRECISION,
  hematocrit_rising_with_falling_plt BOOLEAN NOT NULL DEFAULT FALSE,
  blood_pressure_status TEXT NOT NULL DEFAULT 'UNKNOWN' CHECK (blood_pressure_status IN ('NORMAL', 'LOW', 'UNKNOWN')),
  systolic_bp INTEGER,
  temp_latitude DOUBLE PRECISION,
  temp_longitude DOUBLE PRECISION,
  temp_address TEXT,
  risk_percentage INTEGER NOT NULL CHECK (risk_percentage >= 0 AND risk_percentage <= 100),
  risk_tier TEXT NOT NULL CHECK (risk_tier IN ('LOW', 'MODERATE', 'CRITICAL')),
  red_flag_triggered BOOLEAN NOT NULL DEFAULT FALSE,
  red_flag_reason TEXT,
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS referral_tickets (
  id SERIAL PRIMARY KEY,
  ticket_code TEXT NOT NULL UNIQUE,
  assessment_id INTEGER NOT NULL REFERENCES triage_assessments(id) ON DELETE CASCADE,
  hospital_id INTEGER NOT NULL REFERENCES hospitals(id) ON DELETE RESTRICT,
  pre_arrival_summary TEXT NOT NULL,
  capacity_warning BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'ISSUED' CHECK (status IN ('ISSUED', 'ADMITTED', 'UNDER_OBSERVATION', 'DISCHARGED', 'EXPIRED', 'CANCELLED')),
  issued_at TIMESTAMP NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMP NOT NULL,
  closed_at TIMESTAMP
);

CREATE TABLE IF NOT EXISTS route_estimates (
  id SERIAL PRIMARY KEY,
  assessment_id INTEGER NOT NULL REFERENCES triage_assessments(id) ON DELETE CASCADE,
  hospital_id INTEGER NOT NULL REFERENCES hospitals(id) ON DELETE CASCADE,
  rank_order INTEGER NOT NULL CHECK (rank_order IN (1, 2, 3)),
  driving_distance_km DOUBLE PRECISION NOT NULL,
  eta_minutes INTEGER NOT NULL,
  is_approximate BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE INDEX IF NOT EXISTS idx_triage_patient ON triage_assessments(patient_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_tickets_hospital_status ON referral_tickets(hospital_id, status);
CREATE INDEX IF NOT EXISTS idx_tickets_assessment ON referral_tickets(assessment_id);
CREATE INDEX IF NOT EXISTS idx_routes_assessment ON route_estimates(assessment_id, rank_order);
