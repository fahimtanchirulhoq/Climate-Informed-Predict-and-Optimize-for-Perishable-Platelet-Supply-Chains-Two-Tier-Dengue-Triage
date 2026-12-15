-- Dengue Triage & Hospital Referral Portal — Synthetic Seed Data
-- Student project, not medical advice. All patients and hospitals in this project are made up.
-- Demo credentials (synthetic):
--   CHW:            phone 01711000001 / password chw1234
--   Hospital Staff: phone 01711000002 / password hosp1234 (Dhaka Central Fever & Dengue Institute)
--   Hospital Staff: phone 01711000003 / password hosp1234 (Chattogram Port General Hospital)
--   Hospital Staff: phone 01711000005 / password hosp1234 (Sylhet Surma Valley Medical Center)
--   Admin:          phone 01711000004 / password admin1234

-- 1. Synthetic Hospitals across Dhaka, Chattogram, and Sylhet
INSERT INTO hospitals (id, name, address, upazila_district, latitude, longitude, total_dengue_beds, available_dengue_beds, platelet_status, is_verified, availability_updated_at, updated_at)
VALUES
  (1, 'Dhaka Central Fever & Dengue Institute (Synthetic)', '14 Green Road, Dhanmondi, Dhaka 1205', 'Dhanmondi, Dhaka', 23.7461, 90.3842, 48, 12, 'AVAILABLE', TRUE, NOW() - INTERVAL '45 minutes', NOW()),
  (2, 'Mirpur Community Care Hospital (Synthetic)', 'Plot 22, Rokeya Sarani, Mirpur-10, Dhaka 1216', 'Mirpur, Dhaka', 23.8069, 90.3687, 30, 6, 'LOW', TRUE, NOW() - INTERVAL '2 hours', NOW()),
  (3, 'Uttara North General Facility (Synthetic)', 'Sector 7, Jashimuddin Avenue, Uttara, Dhaka 1230', 'Uttara, Dhaka', 23.8693, 90.4005, 25, 4, 'AVAILABLE', TRUE, NOW() - INTERVAL '18 hours', NOW()),
  (4, 'Old Dhaka Riverfront Clinic (Synthetic)', '88 Mitford Lane, Kotwali, Dhaka 1100', 'Kotwali, Dhaka', 23.7115, 90.4012, 20, 0, 'UNAVAILABLE', TRUE, NOW() - INTERVAL '3 hours', NOW()),
  (5, 'Chattogram Port General Hospital (Synthetic)', '102 Agrabad Access Road, Chattogram 4100', 'Agrabad, Chattogram', 22.3238, 91.8123, 40, 9, 'AVAILABLE', TRUE, NOW() - INTERVAL '1 hour', NOW()),
  (6, 'Chattogram Hillview Fever Wing (Synthetic)', '45 Panchlaish Avenue, Chattogram 4203', 'Panchlaish, Chattogram', 22.3621, 91.8325, 24, 5, 'LOW', TRUE, NOW() - INTERVAL '15 hours', NOW()),
  (7, 'Sylhet Surma Valley Medical Center (Synthetic)', '19 Zindabazar Main Road, Sylhet 3100', 'Sylhet Sadar, Sylhet', 24.8949, 91.8687, 32, 11, 'AVAILABLE', TRUE, NOW() - INTERVAL '30 minutes', NOW()),
  (8, 'Gazipur Sub-District Health Complex (Synthetic)', 'Station Road, Tongi, Gazipur 1710', 'Tongi, Gazipur', 23.8979, 90.4023, 18, 7, 'AVAILABLE', FALSE, NOW() - INTERVAL '4 hours', NOW())
ON CONFLICT (id) DO NOTHING;

SELECT setval(pg_get_serial_sequence('hospitals', 'id'), COALESCE((SELECT MAX(id) FROM hospitals), 1));

-- 2. Synthetic Staff Users (scrypt password hashes)
INSERT INTO users (id, name, phone, password_hash, role, hospital_id, created_at)
VALUES
  (1, 'Farhana Akter', '01711000001', 'scrypt$7aa1bafa85bfa2b7ae6650b83932cbcd$070aa0ae4c47d908ee70809e78eac49376ed14bee7277d4604a5a668d3f1da1500e1eb071c41fe80edee5b9575b7c776297825701022555efa7c9c4565b8b72a', 'CHW', NULL, NOW()),
  (2, 'Dr. Mahmudul Hasan', '01711000002', 'scrypt$b3e8daf9e043cb534132ce0d0e145930$71fb079ce497f11d6683488ed6de9b7aa55123cac9a7679aa29c7287acb1ca876d37298d8b44e037498f358abe49c70e03b7aa70121016730dc89eff7f5149eb', 'HOSPITAL_STAFF', 1, NOW()),
  (3, 'Dr. Nusrat Jahan', '01711000003', 'scrypt$5e36ac2400b05c8a9b9685af03ef6c8c$916fd18a646ec5a841995eb76975261efdec196517d3ad66e53a8c22221780dfd9a9829505728b80ddffea0747e1f277ed9e31be6a244a56a24d2fc6103c2dc0', 'HOSPITAL_STAFF', 5, NOW()),
  (4, 'Tariqul Islam', '01711000004', 'scrypt$d37baf88a27aa0dc6108ebd267c53fec$b218f575b2d9e72dc1dc7cfc4c8aa2ac7a67c8468579f17864a9c98f7a9492164d55ca83e169f898116899229a23b4d1b1d07545d511a9a6583c9be0a7733c41', 'ADMIN', NULL, NOW()),
  (5, 'Dr. Rafiqul Alam', '01711000005', 'scrypt$e8d90429e004725d228da03b0e1e7b51$a56119e6579ce3794f0b7b292d8d390eb05dc8bc192b85d37295ce733e3cb316ad68a54b8e1c7a91e6c8228c378e045953ba6ad41f6b794c99cd3e5e943461b1', 'HOSPITAL_STAFF', 7, NOW())
ON CONFLICT (phone) DO NOTHING;

SELECT setval(pg_get_serial_sequence('users', 'id'), COALESCE((SELECT MAX(id) FROM users), 1));

-- 3. Default Active Clinical Rule Config (WHO / DGHS 3-tier baseline)
INSERT INTO clinical_rule_config (id, version_name, is_active, weights, platelet_red_flag_threshold, hematocrit_rise_threshold, low_tier_max_pct, moderate_tier_max_pct, ticket_expiry_hours, updated_by, updated_at)
VALUES (
  1,
  'WHO-DGHS Baseline v1.0',
  TRUE,
  '{"fever_day_1_2": 5, "fever_day_3": 10, "fever_day_4_plus": 15, "age_extreme": 10, "high_risk_condition": 10, "headache_eye_pain": 5, "muscle_joint_pain": 5, "rash": 5, "nausea": 5, "platelet_low": 25, "hematocrit_high": 15}'::jsonb,
  50000,
  20,
  29,
  69,
  6,
  4,
  NOW()
)
ON CONFLICT (id) DO NOTHING;

SELECT setval(pg_get_serial_sequence('clinical_rule_config', 'id'), COALESCE((SELECT MAX(id) FROM clinical_rule_config), 1));

-- 4. Anonymized Synthetic Patients (NO real names)
INSERT INTO patients (id, patient_code, age, coarse_area, created_by, created_at)
VALUES
  (1, 'PT-2026-001', 28, 'Dhanmondi, Dhaka', 1, NOW() - INTERVAL '3 days'),
  (2, 'PT-2026-002', 64, 'Mirpur-10, Dhaka', 1, NOW() - INTERVAL '2 days'),
  (3, 'PT-2026-003', 9, 'Mohammadpur, Dhaka', 1, NOW() - INTERVAL '1 day'),
  (4, 'PT-2026-004', 34, 'Agrabad, Chattogram', 1, NOW() - INTERVAL '6 hours')
ON CONFLICT (patient_code) DO NOTHING;

SELECT setval(pg_get_serial_sequence('patients', 'id'), COALESCE((SELECT MAX(id) FROM patients), 1));

-- 5. Sample Triage Assessments (demonstrating multi-visit progression & active critical referral)
INSERT INTO triage_assessments (
  id, patient_id, entered_by, day_of_fever, warning_signs, symptoms,
  platelet_count, hematocrit_pct, hematocrit_rising_with_falling_plt,
  blood_pressure_status, systolic_bp, temp_latitude, temp_longitude, temp_address,
  risk_percentage, risk_tier, red_flag_triggered, red_flag_reason, created_at
)
VALUES
  (
    1, 1, 1, 2,
    '{"severe_abdominal_pain":"NO","persistent_vomiting":"NO","mucosal_bleeding":"NO","fainting_lethargy_restlessness":"NO","fluid_accumulation":"NO","enlarged_tender_liver":"NO"}'::jsonb,
    '{"high_risk_condition":false,"headache_eye_pain":true,"muscle_joint_pain":true,"rash":false,"nausea":false,"sex":"MALE"}'::jsonb,
    185000, 41.5, FALSE, 'NORMAL', 118, NULL, NULL, NULL,
    16, 'LOW', FALSE, NULL, NOW() - INTERVAL '48 hours'
  ),
  (
    2, 1, 1, 4,
    '{"severe_abdominal_pain":"NO","persistent_vomiting":"NO","mucosal_bleeding":"NO","fainting_lethargy_restlessness":"NO","fluid_accumulation":"NO","enlarged_tender_liver":"NO"}'::jsonb,
    '{"high_risk_condition":false,"headache_eye_pain":true,"muscle_joint_pain":true,"rash":true,"nausea":true,"sex":"MALE"}'::jsonb,
    88000, 44.0, FALSE, 'NORMAL', 112, NULL, NULL, NULL,
    63, 'MODERATE', FALSE, NULL, NOW() - INTERVAL '12 hours'
  ),
  (
    3, 2, 1, 4,
    '{"severe_abdominal_pain":"YES","persistent_vomiting":"NO","mucosal_bleeding":"NO","fainting_lethargy_restlessness":"NO","fluid_accumulation":"NO","enlarged_tender_liver":"NO"}'::jsonb,
    '{"high_risk_condition":true,"headache_eye_pain":true,"muscle_joint_pain":true,"rash":false,"nausea":true,"sex":"FEMALE"}'::jsonb,
    46000, 46.2, FALSE, 'NORMAL', 104, 23.7582, 90.3765, 'Kalabagan Bus Stand, Dhaka (Synthetic)',
    100, 'CRITICAL', TRUE, 'Severe or persistent abdominal pain or tenderness; Platelet count below 50,000/uL (46,000/uL)', NOW() - INTERVAL '40 minutes'
  )
ON CONFLICT (id) DO NOTHING;

SELECT setval(pg_get_serial_sequence('triage_assessments', 'id'), COALESCE((SELECT MAX(id) FROM triage_assessments), 1));

-- 6. Active Referral Ticket for Assessment #3 (Dhaka Central Fever & Dengue Institute)
INSERT INTO referral_tickets (
  id, ticket_code, assessment_id, hospital_id, pre_arrival_summary,
  capacity_warning, status, issued_at, expires_at, closed_at
)
VALUES (
  1,
  'REF-2026-8412',
  3,
  1,
  'Patient PT-2026-002 (Age 64, Mirpur-10, Dhaka) — Day 4 fever. CRITICAL (Red-Flag): Severe abdominal pain, platelet 46,000/uL, HCT 46.2%, BP 104 mmHg.',
  FALSE,
  'ISSUED',
  NOW() - INTERVAL '40 minutes',
  NOW() + INTERVAL '5 hours 20 minutes',
  NULL
)
ON CONFLICT (ticket_code) DO NOTHING;

SELECT setval(pg_get_serial_sequence('referral_tickets', 'id'), COALESCE((SELECT MAX(id) FROM referral_tickets), 1));

-- 7. Top-3 Route Estimates for Assessment #3 (while ticket is active)
INSERT INTO route_estimates (id, assessment_id, hospital_id, rank_order, driving_distance_km, eta_minutes, is_approximate)
VALUES
  (1, 3, 1, 1, 2.4, 11, FALSE),
  (2, 3, 2, 2, 6.8, 24, FALSE),
  (3, 3, 3, 3, 14.2, 42, TRUE)
ON CONFLICT (id) DO NOTHING;

SELECT setval(pg_get_serial_sequence('route_estimates', 'id'), COALESCE((SELECT MAX(id) FROM route_estimates), 1));
