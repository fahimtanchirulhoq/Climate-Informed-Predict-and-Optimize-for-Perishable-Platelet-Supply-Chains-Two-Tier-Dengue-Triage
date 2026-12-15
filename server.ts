import 'dotenv/config';
import crypto from 'crypto';
import path from 'path';
import { fileURLToPath } from 'url';
import express from 'express';
import { and, desc, eq, ilike, or, sql } from 'drizzle-orm';
import { db } from './src/db/index.ts';
import {
  clinicalRuleConfig,
  hospitals,
  patients,
  referralTickets,
  routeEstimates,
  triageAssessments,
  users,
} from './src/db/schema.ts';
import { requireAuth, requireRole, type AuthRequest } from './src/middleware/auth.ts';
import { signSessionToken, verifyPassword } from './src/server/auth.ts';
import { GeocodingService } from './src/server/geoServices.ts';
import { DEFAULT_CLINICAL_CONFIG, evaluateTriage } from './src/server/ruleEngine.js';
import {
  assignReferralTicketAndRoutes,
  expireOverdueTickets,
  generateNextPatientCode,
  getActiveRuleConfig,
  rerouteActiveTicketsFromFullHospital,
  TERMINAL_PRIVACY_WIPE_STATUSES,
  wipeTemporaryLocationForAssessment,
} from './src/server/ticketService.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '1mb' }));

// ============================================================================
// AUTH ROUTES
// ============================================================================

app.post('/api/auth/login', async (req, res) => {
  try {
    const phone = String(req.body?.phone || '').trim();
    const password = String(req.body?.password || '');

    if (!phone || !password) {
      res.status(400).json({ error: 'Phone number and password are required.' });
      return;
    }

    const found = await db
      .select({
        id: users.id,
        name: users.name,
        phone: users.phone,
        password_hash: users.password_hash,
        role: users.role,
        hospital_id: users.hospital_id,
      })
      .from(users)
      .where(eq(users.phone, phone))
      .limit(1);

    const user = found[0];
    if (!user || !verifyPassword(password, user.password_hash)) {
      res.status(401).json({ error: 'Invalid staff phone number or password.' });
      return;
    }

    let hospitalName: string | null = null;
    if (user.hospital_id) {
      const hosp = await db
        .select({ name: hospitals.name })
        .from(hospitals)
        .where(eq(hospitals.id, user.hospital_id))
        .limit(1);
      hospitalName = hosp[0]?.name ?? null;
    }

    const token = signSessionToken({
      userId: user.id,
      role: user.role as 'CHW' | 'HOSPITAL_STAFF' | 'ADMIN',
      hospitalId: user.hospital_id,
      name: user.name,
      phone: user.phone,
    });

    res.json({
      token,
      user: {
        id: user.id,
        name: user.name,
        phone: user.phone,
        role: user.role,
        hospital_id: user.hospital_id,
        hospital_name: hospitalName,
      },
    });
  } catch (error) {
    console.error('Login failed:', error);
    res.status(500).json({ error: 'Unable to sign in right now. Please try again.' });
  }
});

app.get('/api/auth/me', requireAuth, async (req: AuthRequest, res) => {
  try {
    const staff = req.staffUser!;
    let hospitalName: string | null = null;
    if (staff.hospital_id) {
      const hosp = await db
        .select({ name: hospitals.name })
        .from(hospitals)
        .where(eq(hospitals.id, staff.hospital_id))
        .limit(1);
      hospitalName = hosp[0]?.name ?? null;
    }
    res.json({
      user: {
        ...staff,
        hospital_name: hospitalName,
      },
    });
  } catch (error) {
    console.error('Profile fetch failed:', error);
    res.status(500).json({ error: 'Unable to load staff profile.' });
  }
});

// ============================================================================
// CHW — PATIENTS & TRIAGE ROUTES
// ============================================================================

app.get('/api/patients', requireAuth, requireRole('CHW', 'ADMIN'), async (req, res) => {
  try {
    await expireOverdueTickets();
    const query = String(req.query['q'] || '').trim();

    const rows = query
      ? await db
          .select()
          .from(patients)
          .where(
            or(
              ilike(patients.patient_code, `%${query}%`),
              ilike(patients.coarse_area, `%${query}%`)
            )
          )
          .orderBy(desc(patients.created_at))
          .limit(50)
      : await db.select().from(patients).orderBy(desc(patients.created_at)).limit(50);

    // Fetch latest assessment summary per patient
    const assessmentRows = await db
      .select({
        id: triageAssessments.id,
        patient_id: triageAssessments.patient_id,
        risk_tier: triageAssessments.risk_tier,
        risk_percentage: triageAssessments.risk_percentage,
        day_of_fever: triageAssessments.day_of_fever,
        platelet_count: triageAssessments.platelet_count,
        created_at: triageAssessments.created_at,
      })
      .from(triageAssessments)
      .orderBy(desc(triageAssessments.created_at));

    const latestByPatient = new Map<number, (typeof assessmentRows)[number]>();
    const visitCounts = new Map<number, number>();
    for (const a of assessmentRows) {
      visitCounts.set(a.patient_id, (visitCounts.get(a.patient_id) ?? 0) + 1);
      if (!latestByPatient.has(a.patient_id)) {
        latestByPatient.set(a.patient_id, a);
      }
    }

    res.json({
      patients: rows.map((p) => ({
        ...p,
        visit_count: visitCounts.get(p.id) ?? 0,
        latest_assessment: latestByPatient.get(p.id) ?? null,
      })),
    });
  } catch (error) {
    console.error('Failed to list patients:', error);
    res.status(500).json({ error: 'Failed to load patient records.' });
  }
});

app.post('/api/patients', requireAuth, requireRole('CHW', 'ADMIN'), async (req: AuthRequest, res) => {
  try {
    const age = Number(req.body?.age);
    const coarseArea = String(req.body?.coarse_area || '').trim();

    if (!Number.isInteger(age) || age < 0 || age > 120) {
      res.status(400).json({ error: 'Age must be a whole number between 0 and 120.' });
      return;
    }
    if (!coarseArea || coarseArea.length < 2 || coarseArea.length > 120) {
      res.status(400).json({ error: 'Coarse area (e.g., Dhanmondi, Dhaka) is required.' });
      return;
    }

    const patientCode = await generateNextPatientCode();
    const inserted = await db
      .insert(patients)
      .values({
        patient_code: patientCode,
        age,
        coarse_area: coarseArea,
        created_by: req.staffUser!.id,
      })
      .returning();

    res.status(201).json({ patient: inserted[0] });
  } catch (error) {
    console.error('Failed to register patient:', error);
    res.status(500).json({ error: 'Failed to register anonymized patient.' });
  }
});

app.get('/api/patients/:id', requireAuth, requireRole('CHW', 'ADMIN'), async (req, res) => {
  try {
    await expireOverdueTickets();
    const patientId = Number(req.params['id']);
    if (!Number.isInteger(patientId) || patientId <= 0) {
      res.status(400).json({ error: 'Invalid patient ID.' });
      return;
    }

    const found = await db.select().from(patients).where(eq(patients.id, patientId)).limit(1);
    if (!found[0]) {
      res.status(404).json({ error: 'Patient record not found.' });
      return;
    }

    const assessments = await db
      .select()
      .from(triageAssessments)
      .where(eq(triageAssessments.patient_id, patientId))
      .orderBy(desc(triageAssessments.created_at));

    const tickets = await db
      .select({
        id: referralTickets.id,
        ticket_code: referralTickets.ticket_code,
        assessment_id: referralTickets.assessment_id,
        hospital_id: referralTickets.hospital_id,
        hospital_name: hospitals.name,
        status: referralTickets.status,
        capacity_warning: referralTickets.capacity_warning,
        issued_at: referralTickets.issued_at,
        expires_at: referralTickets.expires_at,
        closed_at: referralTickets.closed_at,
      })
      .from(referralTickets)
      .innerJoin(hospitals, eq(referralTickets.hospital_id, hospitals.id))
      .innerJoin(triageAssessments, eq(referralTickets.assessment_id, triageAssessments.id))
      .where(eq(triageAssessments.patient_id, patientId))
      .orderBy(desc(referralTickets.issued_at));

    const ticketByAssessment = new Map<number, (typeof tickets)[number]>();
    for (const t of tickets) {
      if (!ticketByAssessment.has(t.assessment_id)) {
        ticketByAssessment.set(t.assessment_id, t);
      }
    }

    res.json({
      patient: found[0],
      assessments: assessments.map((a) => ({
        ...a,
        ticket: ticketByAssessment.get(a.id) ?? null,
      })),
    });
  } catch (error) {
    console.error('Failed to fetch patient history:', error);
    res.status(500).json({ error: 'Failed to load patient history.' });
  }
});

// Explicit button-triggered geocoding (NO autocomplete per requirements)
app.post('/api/geocode', requireAuth, requireRole('CHW', 'ADMIN'), async (req, res) => {
  try {
    const query = String(req.body?.query || '').trim();
    if (!query || query.length < 2) {
      res.status(400).json({ error: 'Enter a location or area name to search.' });
      return;
    }
    const result = await GeocodingService.searchLocation(query);
    if (!result) {
      res.status(404).json({ error: 'Location could not be found.' });
      return;
    }
    res.json({ location: result });
  } catch (error) {
    console.error('Geocode endpoint error:', error);
    res.status(500).json({ error: 'Geocoding service temporarily unavailable.' });
  }
});

// Submit Triage Assessment -> Run Deterministic Rule Engine -> If CRITICAL, Route & Issue Single Ticket
app.post('/api/triage', requireAuth, requireRole('CHW', 'ADMIN'), async (req: AuthRequest, res) => {
  try {
    await expireOverdueTickets();
    const body = req.body || {};
    const patientId = Number(body.patient_id);
    const dayOfFever = Number(body.day_of_fever);

    if (!Number.isInteger(patientId) || patientId <= 0) {
      res.status(400).json({ error: 'Valid patient_id is required.' });
      return;
    }
    if (!Number.isInteger(dayOfFever) || dayOfFever < 1 || dayOfFever > 30) {
      res.status(400).json({ error: 'Day of fever must be between 1 and 30.' });
      return;
    }

    const patientRows = await db.select().from(patients).where(eq(patients.id, patientId)).limit(1);
    const patient = patientRows[0];
    if (!patient) {
      res.status(404).json({ error: 'Patient record not found.' });
      return;
    }

    const warningSigns = body.warning_signs;
    const symptoms = body.symptoms;
    if (!warningSigns || typeof warningSigns !== 'object' || !symptoms || typeof symptoms !== 'object') {
      res.status(400).json({ error: 'All warning signs and symptom fields are required.' });
      return;
    }

    const plateletCount =
      body.platelet_count === '' || body.platelet_count === null || body.platelet_count === undefined
        ? null
        : Math.round(Number(body.platelet_count));
    const hematocritPct =
      body.hematocrit_pct === '' || body.hematocrit_pct === null || body.hematocrit_pct === undefined
        ? null
        : Number(body.hematocrit_pct);
    const systolicBp =
      body.systolic_bp === '' || body.systolic_bp === null || body.systolic_bp === undefined
        ? null
        : Math.round(Number(body.systolic_bp));
    const bpStatus = ['NORMAL', 'LOW', 'UNKNOWN'].includes(String(body.blood_pressure_status))
      ? String(body.blood_pressure_status)
      : 'UNKNOWN';
    const hctRisingWithFallingPlt = Boolean(body.hematocrit_rising_with_falling_plt);

    // Load active rule config from PostgreSQL (fail-safe inside evaluateTriage if null/invalid)
    const activeConfig = await getActiveRuleConfig();
    const evaluation = evaluateTriage(
      {
        age: patient.age,
        day_of_fever: dayOfFever,
        warning_signs: warningSigns,
        symptoms,
        platelet_count: plateletCount,
        hematocrit_pct: hematocritPct,
        hematocrit_rising_with_falling_plt: hctRisingWithFallingPlt,
        blood_pressure_status: bpStatus as 'NORMAL' | 'LOW' | 'UNKNOWN',
        systolic_bp: systolicBp,
      },
      activeConfig ?? undefined
    );

    // Only store temporary GPS/address if CRITICAL (needed for active referral routing)
    let tempLat: number | null = null;
    let tempLng: number | null = null;
    let tempAddress: string | null = null;

    if (evaluation.risk_tier === 'CRITICAL') {
      const providedLat = Number(body.temp_latitude);
      const providedLng = Number(body.temp_longitude);
      if (Number.isFinite(providedLat) && Number.isFinite(providedLng) && providedLat !== 0 && providedLng !== 0) {
        tempLat = providedLat;
        tempLng = providedLng;
        tempAddress = String(body.temp_address || patient.coarse_area).slice(0, 200);
      } else {
        const geocoded = await GeocodingService.searchLocation(
          String(body.temp_address || patient.coarse_area)
        );
        if (geocoded) {
          tempLat = geocoded.latitude;
          tempLng = geocoded.longitude;
          tempAddress = geocoded.display_name;
        } else {
          tempLat = 23.7808;
          tempLng = 90.3995;
          tempAddress = `${patient.coarse_area} (Approximate)`;
        }
      }
    }

    const insertedAssessments = await db
      .insert(triageAssessments)
      .values({
        patient_id: patient.id,
        entered_by: req.staffUser!.id,
        day_of_fever: dayOfFever,
        warning_signs: warningSigns,
        symptoms,
        platelet_count: plateletCount,
        hematocrit_pct: hematocritPct,
        hematocrit_rising_with_falling_plt: hctRisingWithFallingPlt,
        blood_pressure_status: bpStatus,
        systolic_bp: systolicBp,
        temp_latitude: tempLat,
        temp_longitude: tempLng,
        temp_address: tempAddress,
        risk_percentage: evaluation.risk_percentage,
        risk_tier: evaluation.risk_tier,
        red_flag_triggered: evaluation.red_flag_triggered,
        red_flag_reason: evaluation.red_flag_reason,
      })
      .returning();

    const assessment = insertedAssessments[0];
    let ticket = null;

    if (evaluation.risk_tier === 'CRITICAL' && tempLat !== null && tempLng !== null) {
      const expiryHours = activeConfig?.ticket_expiry_hours ?? DEFAULT_CLINICAL_CONFIG.ticket_expiry_hours;
      const assigned = await assignReferralTicketAndRoutes({
        assessmentId: assessment.id,
        patientCode: patient.patient_code,
        age: patient.age,
        coarseArea: patient.coarse_area,
        dayOfFever,
        riskPercentage: evaluation.risk_percentage,
        redFlagTriggered: evaluation.red_flag_triggered,
        redFlagReason: evaluation.red_flag_reason,
        plateletCount,
        hematocritPct,
        bloodPressureStatus: bpStatus,
        systolicBp,
        originLat: tempLat,
        originLng: tempLng,
        ticketExpiryHours: expiryHours,
      });
      ticket = assigned.ticket;
    }

    res.status(201).json({
      assessment,
      evaluation,
      ticket,
    });
  } catch (error) {
    console.error('Triage submission failed:', error);
    res.status(500).json({ error: 'Unable to save triage assessment. Please seek urgent care if red flags are present.' });
  }
});

// Get Assessment Result + Evaluation Breakdown + Active Ticket + Top-3 Route Estimates
app.get('/api/triage/:assessmentId', requireAuth, async (req, res) => {
  try {
    await expireOverdueTickets();
    const assessmentId = Number(req.params['assessmentId']);
    if (!Number.isInteger(assessmentId) || assessmentId <= 0) {
      res.status(400).json({ error: 'Invalid assessment ID.' });
      return;
    }

    const found = await db
      .select()
      .from(triageAssessments)
      .where(eq(triageAssessments.id, assessmentId))
      .limit(1);

    const assessment = found[0];
    if (!assessment) {
      res.status(404).json({ error: 'Triage assessment not found.' });
      return;
    }

    const patientRows = await db
      .select()
      .from(patients)
      .where(eq(patients.id, assessment.patient_id))
      .limit(1);
    const patient = patientRows[0];

    const activeConfig = await getActiveRuleConfig();
    const evaluation = evaluateTriage(
      {
        age: patient?.age ?? 30,
        day_of_fever: assessment.day_of_fever,
        warning_signs: assessment.warning_signs,
        symptoms: assessment.symptoms,
        platelet_count: assessment.platelet_count,
        hematocrit_pct: assessment.hematocrit_pct,
        hematocrit_rising_with_falling_plt: assessment.hematocrit_rising_with_falling_plt,
        blood_pressure_status: assessment.blood_pressure_status as 'NORMAL' | 'LOW' | 'UNKNOWN',
        systolic_bp: assessment.systolic_bp,
      },
      activeConfig ?? undefined
    );

    const ticketRows = await db
      .select({
        id: referralTickets.id,
        ticket_code: referralTickets.ticket_code,
        assessment_id: referralTickets.assessment_id,
        hospital_id: referralTickets.hospital_id,
        pre_arrival_summary: referralTickets.pre_arrival_summary,
        capacity_warning: referralTickets.capacity_warning,
        status: referralTickets.status,
        issued_at: referralTickets.issued_at,
        expires_at: referralTickets.expires_at,
        closed_at: referralTickets.closed_at,
        hospital_name: hospitals.name,
        hospital_address: hospitals.address,
        hospital_district: hospitals.upazila_district,
        hospital_latitude: hospitals.latitude,
        hospital_longitude: hospitals.longitude,
        available_dengue_beds: hospitals.available_dengue_beds,
        total_dengue_beds: hospitals.total_dengue_beds,
        platelet_status: hospitals.platelet_status,
        availability_updated_at: hospitals.availability_updated_at,
      })
      .from(referralTickets)
      .innerJoin(hospitals, eq(referralTickets.hospital_id, hospitals.id))
      .where(eq(referralTickets.assessment_id, assessmentId))
      .orderBy(desc(referralTickets.issued_at));

    const routes = await db
      .select({
        id: routeEstimates.id,
        rank_order: routeEstimates.rank_order,
        driving_distance_km: routeEstimates.driving_distance_km,
        eta_minutes: routeEstimates.eta_minutes,
        is_approximate: routeEstimates.is_approximate,
        hospital_id: hospitals.id,
        hospital_name: hospitals.name,
        hospital_address: hospitals.address,
        upazila_district: hospitals.upazila_district,
        latitude: hospitals.latitude,
        longitude: hospitals.longitude,
        available_dengue_beds: hospitals.available_dengue_beds,
        total_dengue_beds: hospitals.total_dengue_beds,
        platelet_status: hospitals.platelet_status,
        availability_updated_at: hospitals.availability_updated_at,
      })
      .from(routeEstimates)
      .innerJoin(hospitals, eq(routeEstimates.hospital_id, hospitals.id))
      .where(eq(routeEstimates.assessment_id, assessmentId))
      .orderBy(routeEstimates.rank_order);

    const twelveHoursMs = 12 * 60 * 60 * 1000;
    const nowMs = Date.now();

    const formattedTickets = ticketRows.map((t) => ({
      ...t,
      is_capacity_stale: nowMs - new Date(t.availability_updated_at).getTime() > twelveHoursMs,
    }));

    const formattedRoutes = routes.map((r) => ({
      ...r,
      is_capacity_stale: nowMs - new Date(r.availability_updated_at).getTime() > twelveHoursMs,
    }));

    res.json({
      assessment,
      patient,
      evaluation,
      ticket: formattedTickets[0] ?? null,
      ticket_history: formattedTickets,
      routes: formattedRoutes,
    });
  } catch (error) {
    console.error('Failed to fetch assessment result:', error);
    res.status(500).json({ error: 'Failed to load triage result.' });
  }
});

// CHW cancels an ISSUED ticket (triggers immediate privacy wipe)
app.post('/api/tickets/:id/cancel', requireAuth, requireRole('CHW', 'ADMIN'), async (req, res) => {
  try {
    const ticketId = Number(req.params['id']);
    if (!Number.isInteger(ticketId) || ticketId <= 0) {
      res.status(400).json({ error: 'Invalid ticket ID.' });
      return;
    }

    const found = await db
      .select()
      .from(referralTickets)
      .where(eq(referralTickets.id, ticketId))
      .limit(1);

    const ticket = found[0];
    if (!ticket) {
      res.status(404).json({ error: 'Referral ticket not found.' });
      return;
    }
    if (ticket.status !== 'ISSUED') {
      res.status(400).json({ error: `Cannot cancel ticket with status ${ticket.status}.` });
      return;
    }

    const updated = await db
      .update(referralTickets)
      .set({
        status: 'CANCELLED',
        closed_at: new Date(),
      })
      .where(eq(referralTickets.id, ticketId))
      .returning();

    // CRITICAL PRIVACY RULE: wipe temp GPS/address and route_estimates immediately
    await wipeTemporaryLocationForAssessment(ticket.assessment_id);

    res.json({ ticket: updated[0], privacy_wiped: true });
  } catch (error) {
    console.error('Cancel ticket failed:', error);
    res.status(500).json({ error: 'Failed to cancel referral ticket.' });
  }
});

// CHW re-issues a referral ticket after CANCELLED or EXPIRED (accepts optional fresh location)
app.post('/api/triage/:assessmentId/reissue', requireAuth, requireRole('CHW', 'ADMIN'), async (req, res) => {
  try {
    const assessmentId = Number(req.params['assessmentId']);
    if (!Number.isInteger(assessmentId) || assessmentId <= 0) {
      res.status(400).json({ error: 'Invalid assessment ID.' });
      return;
    }

    const found = await db
      .select()
      .from(triageAssessments)
      .where(eq(triageAssessments.id, assessmentId))
      .limit(1);

    const assessment = found[0];
    if (!assessment) {
      res.status(404).json({ error: 'Triage assessment not found.' });
      return;
    }
    if (assessment.risk_tier !== 'CRITICAL') {
      res.status(400).json({ error: 'Referral tickets are only issued for CRITICAL assessments.' });
      return;
    }

    // Check if an active ticket already exists
    const activeTicket = await db
      .select()
      .from(referralTickets)
      .where(
        and(
          eq(referralTickets.assessment_id, assessmentId),
          eq(referralTickets.status, 'ISSUED')
        )
      )
      .limit(1);

    if (activeTicket[0]) {
      res.status(400).json({ error: 'An active ISSUED ticket already exists. Cancel it before re-issuing.' });
      return;
    }

    const patientRows = await db
      .select()
      .from(patients)
      .where(eq(patients.id, assessment.patient_id))
      .limit(1);
    const patient = patientRows[0];
    if (!patient) {
      res.status(404).json({ error: 'Patient not found.' });
      return;
    }

    const locationQuery = String(req.body?.location_query || patient.coarse_area).trim();
    let lat = Number(req.body?.latitude);
    let lng = Number(req.body?.longitude);
    let address = locationQuery;

    if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat === 0 || lng === 0) {
      const geo = await GeocodingService.searchLocation(locationQuery);
      lat = geo?.latitude ?? 23.7808;
      lng = geo?.longitude ?? 90.3995;
      address = geo?.display_name ?? patient.coarse_area;
    }

    await db
      .update(triageAssessments)
      .set({
        temp_latitude: lat,
        temp_longitude: lng,
        temp_address: address,
      })
      .where(eq(triageAssessments.id, assessmentId));

    const activeConfig = await getActiveRuleConfig();
    const assigned = await assignReferralTicketAndRoutes({
      assessmentId,
      patientCode: patient.patient_code,
      age: patient.age,
      coarseArea: patient.coarse_area,
      dayOfFever: assessment.day_of_fever,
      riskPercentage: assessment.risk_percentage,
      redFlagTriggered: assessment.red_flag_triggered,
      redFlagReason: assessment.red_flag_reason,
      plateletCount: assessment.platelet_count,
      hematocritPct: assessment.hematocrit_pct,
      bloodPressureStatus: assessment.blood_pressure_status,
      systolicBp: assessment.systolic_bp,
      originLat: lat,
      originLng: lng,
      ticketExpiryHours: activeConfig?.ticket_expiry_hours ?? DEFAULT_CLINICAL_CONFIG.ticket_expiry_hours,
    });

    res.status(201).json({ ticket: assigned.ticket });
  } catch (error) {
    console.error('Re-issue ticket failed:', error);
    res.status(500).json({ error: 'Failed to re-issue referral ticket.' });
  }
});

// ============================================================================
// HOSPITAL STAFF — DESK POLLING (ETag / If-Modified-Since / 304), CAPACITY, TICKETS
// ============================================================================

app.get('/api/hospital/desk', requireAuth, requireRole('HOSPITAL_STAFF', 'ADMIN'), async (req: AuthRequest, res) => {
  try {
    await expireOverdueTickets();

    const staff = req.staffUser!;
    const requestedHospitalId = req.query['hospitalId'] ? Number(req.query['hospitalId']) : null;
    const hospitalId =
      staff.role === 'ADMIN' && requestedHospitalId
        ? requestedHospitalId
        : staff.hospital_id;

    if (!hospitalId) {
      // For ADMIN with no hospitalId query param, default to first verified hospital
      if (staff.role === 'ADMIN') {
        const firstHosp = await db.select().from(hospitals).orderBy(hospitals.id).limit(1);
        if (!firstHosp[0]) {
          res.status(404).json({ error: 'No hospitals found.' });
          return;
        }
        req.query['hospitalId'] = String(firstHosp[0].id);
      } else {
        res.status(403).json({ error: 'No hospital assigned to this staff account.' });
        return;
      }
    }

    const effectiveHospitalId =
      staff.role === 'ADMIN' && req.query['hospitalId']
        ? Number(req.query['hospitalId'])
        : staff.hospital_id!;

    const hospRows = await db
      .select()
      .from(hospitals)
      .where(eq(hospitals.id, effectiveHospitalId))
      .limit(1);
    const hospital = hospRows[0];
    if (!hospital) {
      res.status(404).json({ error: 'Hospital not found.' });
      return;
    }

    const tickets = await db
      .select({
        id: referralTickets.id,
        ticket_code: referralTickets.ticket_code,
        assessment_id: referralTickets.assessment_id,
        hospital_id: referralTickets.hospital_id,
        pre_arrival_summary: referralTickets.pre_arrival_summary,
        capacity_warning: referralTickets.capacity_warning,
        status: referralTickets.status,
        issued_at: referralTickets.issued_at,
        expires_at: referralTickets.expires_at,
        closed_at: referralTickets.closed_at,
        patient_code: patients.patient_code,
        patient_age: patients.age,
        coarse_area: patients.coarse_area,
        day_of_fever: triageAssessments.day_of_fever,
        risk_percentage: triageAssessments.risk_percentage,
        red_flag_triggered: triageAssessments.red_flag_triggered,
        red_flag_reason: triageAssessments.red_flag_reason,
        platelet_count: triageAssessments.platelet_count,
        hematocrit_pct: triageAssessments.hematocrit_pct,
      })
      .from(referralTickets)
      .innerJoin(triageAssessments, eq(referralTickets.assessment_id, triageAssessments.id))
      .innerJoin(patients, eq(triageAssessments.patient_id, patients.id))
      .where(eq(referralTickets.hospital_id, effectiveHospitalId))
      .orderBy(desc(referralTickets.issued_at))
      .limit(50);

    // Also include hospital list for ADMIN switcher
    const allHospitals =
      staff.role === 'ADMIN'
        ? await db
            .select({ id: hospitals.id, name: hospitals.name, upazila_district: hospitals.upazila_district })
            .from(hospitals)
            .orderBy(hospitals.id)
        : undefined;

    // Compute deterministic ETag and Last-Modified for HTTP 304 polling
    const stateFingerprint = JSON.stringify({
      hUpdated: hospital.updated_at,
      aUpdated: hospital.availability_updated_at,
      beds: hospital.available_dengue_beds,
      total: hospital.total_dengue_beds,
      plt: hospital.platelet_status,
      tickets: tickets.map((t) => `${t.id}:${t.status}:${t.closed_at ?? ''}:${t.capacity_warning}`),
    });
    const etag = `"${crypto.createHash('sha256').update(stateFingerprint).digest('hex').slice(0, 24)}"`;

    let latestTimestamp = Math.max(
      new Date(hospital.updated_at).getTime(),
      new Date(hospital.availability_updated_at).getTime()
    );
    for (const t of tickets) {
      latestTimestamp = Math.max(
        latestTimestamp,
        new Date(t.issued_at).getTime(),
        t.closed_at ? new Date(t.closed_at).getTime() : 0
      );
    }
    const lastModifiedDate = new Date(Math.floor(latestTimestamp / 1000) * 1000);

    res.setHeader('ETag', etag);
    res.setHeader('Last-Modified', lastModifiedDate.toUTCString());
    res.setHeader('Cache-Control', 'no-cache');

    const ifNoneMatch = req.headers['if-none-match'];
    const ifModifiedSince = req.headers['if-modified-since'];

    if (ifNoneMatch && ifNoneMatch === etag) {
      res.status(304).end();
      return;
    }
    if (!ifNoneMatch && ifModifiedSince) {
      const sinceMs = Date.parse(ifModifiedSince);
      if (Number.isFinite(sinceMs) && lastModifiedDate.getTime() <= sinceMs) {
        res.status(304).end();
        return;
      }
    }

    const twelveHoursMs = 12 * 60 * 60 * 1000;
    res.json({
      hospital: {
        ...hospital,
        is_capacity_stale: Date.now() - new Date(hospital.availability_updated_at).getTime() > twelveHoursMs,
      },
      tickets,
      hospitals_list: allHospitals,
      polled_at: new Date().toISOString(),
    });
  } catch (error) {
    console.error('Hospital desk fetch failed:', error);
    res.status(500).json({ error: 'Failed to load hospital desk data.' });
  }
});

// Update Hospital Capacity (bed count + platelet status). If available_dengue_beds === 0 -> auto-reroute active ISSUED tickets.
app.put('/api/hospital/capacity', requireAuth, requireRole('HOSPITAL_STAFF', 'ADMIN'), async (req: AuthRequest, res) => {
  try {
    const staff = req.staffUser!;
    const targetHospitalId =
      staff.role === 'ADMIN' && req.body?.hospital_id
        ? Number(req.body.hospital_id)
        : staff.hospital_id;

    if (!targetHospitalId || !Number.isInteger(targetHospitalId)) {
      res.status(400).json({ error: 'Valid hospital ID is required.' });
      return;
    }

    const totalBeds = Number(req.body?.total_dengue_beds);
    const availableBeds = Number(req.body?.available_dengue_beds);
    const plateletStatus = String(req.body?.platelet_status || '');

    if (!Number.isInteger(totalBeds) || totalBeds < 0 || totalBeds > 2000) {
      res.status(400).json({ error: 'Total dengue beds must be a valid whole number.' });
      return;
    }
    if (!Number.isInteger(availableBeds) || availableBeds < 0 || availableBeds > totalBeds) {
      res.status(400).json({ error: 'Available beds must be between 0 and total dengue beds.' });
      return;
    }
    if (!['AVAILABLE', 'LOW', 'UNAVAILABLE'].includes(plateletStatus)) {
      res.status(400).json({ error: 'Invalid platelet status.' });
      return;
    }

    const now = new Date();
    const updated = await db
      .update(hospitals)
      .set({
        total_dengue_beds: totalBeds,
        available_dengue_beds: availableBeds,
        platelet_status: plateletStatus,
        availability_updated_at: now,
        updated_at: now,
      })
      .where(eq(hospitals.id, targetHospitalId))
      .returning();

    if (!updated[0]) {
      res.status(404).json({ error: 'Hospital not found.' });
      return;
    }

    // If marked full (available_dengue_beds === 0), automatically re-route active ISSUED tickets
    let reroutedCount = 0;
    if (availableBeds === 0) {
      reroutedCount = await rerouteActiveTicketsFromFullHospital(targetHospitalId);
    }

    res.json({
      hospital: updated[0],
      rerouted_tickets_count: reroutedCount,
    });
  } catch (error) {
    console.error('Update capacity failed:', error);
    res.status(500).json({ error: 'Failed to update hospital capacity.' });
  }
});

// Verify ticket by ticket_code (one-click lookup on Hospital Desk)
app.get('/api/tickets/verify/:code', requireAuth, requireRole('HOSPITAL_STAFF', 'ADMIN'), async (req: AuthRequest, res) => {
  try {
    await expireOverdueTickets();
    const code = String(req.params['code'] || '').trim().toUpperCase();
    if (!code) {
      res.status(400).json({ error: 'Ticket code is required.' });
      return;
    }

    const rows = await db
      .select({
        id: referralTickets.id,
        ticket_code: referralTickets.ticket_code,
        assessment_id: referralTickets.assessment_id,
        hospital_id: referralTickets.hospital_id,
        hospital_name: hospitals.name,
        pre_arrival_summary: referralTickets.pre_arrival_summary,
        capacity_warning: referralTickets.capacity_warning,
        status: referralTickets.status,
        issued_at: referralTickets.issued_at,
        expires_at: referralTickets.expires_at,
        closed_at: referralTickets.closed_at,
        patient_code: patients.patient_code,
        patient_age: patients.age,
        coarse_area: patients.coarse_area,
        day_of_fever: triageAssessments.day_of_fever,
        risk_percentage: triageAssessments.risk_percentage,
        red_flag_triggered: triageAssessments.red_flag_triggered,
        red_flag_reason: triageAssessments.red_flag_reason,
        platelet_count: triageAssessments.platelet_count,
        hematocrit_pct: triageAssessments.hematocrit_pct,
      })
      .from(referralTickets)
      .innerJoin(hospitals, eq(referralTickets.hospital_id, hospitals.id))
      .innerJoin(triageAssessments, eq(referralTickets.assessment_id, triageAssessments.id))
      .innerJoin(patients, eq(triageAssessments.patient_id, patients.id))
      .where(eq(referralTickets.ticket_code, code))
      .limit(1);

    const ticket = rows[0];
    if (!ticket) {
      res.status(404).json({ error: `No referral ticket found matching code "${code}".` });
      return;
    }

    const staff = req.staffUser!;
    const assignedToOtherHospital =
      staff.role === 'HOSPITAL_STAFF' && staff.hospital_id !== ticket.hospital_id;

    res.json({
      ticket,
      assigned_to_other_hospital: assignedToOtherHospital,
    });
  } catch (error) {
    console.error('Ticket verification failed:', error);
    res.status(500).json({ error: 'Failed to verify referral ticket.' });
  }
});

// Update Ticket Status (ADMITTED decrements bed by 1; DISCHARGED/CANCELLED/EXPIRED triggers privacy wipe)
app.patch('/api/tickets/:id/status', requireAuth, requireRole('HOSPITAL_STAFF', 'ADMIN'), async (req: AuthRequest, res) => {
  try {
    const ticketId = Number(req.params['id']);
    const nextStatus = String(req.body?.status || '').toUpperCase();
    const allowedStatuses = ['ADMITTED', 'UNDER_OBSERVATION', 'DISCHARGED', 'CANCELLED'];

    if (!Number.isInteger(ticketId) || ticketId <= 0) {
      res.status(400).json({ error: 'Invalid ticket ID.' });
      return;
    }
    if (!allowedStatuses.includes(nextStatus)) {
      res.status(400).json({ error: 'Invalid target status.' });
      return;
    }

    const found = await db
      .select()
      .from(referralTickets)
      .where(eq(referralTickets.id, ticketId))
      .limit(1);
    const ticket = found[0];
    if (!ticket) {
      res.status(404).json({ error: 'Referral ticket not found.' });
      return;
    }

    const staff = req.staffUser!;
    if (staff.role === 'HOSPITAL_STAFF' && staff.hospital_id !== ticket.hospital_id) {
      res.status(403).json({ error: 'This referral ticket is assigned to a different hospital.' });
      return;
    }

    if (['DISCHARGED', 'EXPIRED', 'CANCELLED'].includes(ticket.status)) {
      res.status(400).json({ error: `Ticket is already closed (${ticket.status}).` });
      return;
    }

    const now = new Date();
    const isTerminal = TERMINAL_PRIVACY_WIPE_STATUSES.has(nextStatus);

    const updated = await db
      .update(referralTickets)
      .set({
        status: nextStatus,
        closed_at: isTerminal ? now : null,
      })
      .where(eq(referralTickets.id, ticketId))
      .returning();

    // Decrement bed count by 1 ONLY when transitioning into ADMITTED for the first time
    let bedDecremented = false;
    let reroutedCount = 0;
    if (nextStatus === 'ADMITTED' && ticket.status !== 'ADMITTED') {
      const updatedHosp = await db
        .update(hospitals)
        .set({
          available_dengue_beds: sql`GREATEST(0, ${hospitals.available_dengue_beds} - 1)`,
          availability_updated_at: now,
          updated_at: now,
        })
        .where(eq(hospitals.id, ticket.hospital_id))
        .returning();
      bedDecremented = true;

      // If that admission brought available beds to 0, auto-reroute remaining ISSUED tickets
      if (updatedHosp[0] && updatedHosp[0].available_dengue_beds === 0) {
        reroutedCount = await rerouteActiveTicketsFromFullHospital(ticket.hospital_id);
      }
    }

    // CRITICAL PRIVACY RULE: wipe temporary GPS/address and route_estimates on terminal states
    let privacyWiped = false;
    if (isTerminal) {
      await wipeTemporaryLocationForAssessment(ticket.assessment_id);
      privacyWiped = true;
    }

    res.json({
      ticket: updated[0],
      bed_decremented: bedDecremented,
      rerouted_tickets_count: reroutedCount,
      privacy_wiped: privacyWiped,
    });
  } catch (error) {
    console.error('Ticket status update failed:', error);
    res.status(500).json({ error: 'Failed to update ticket status.' });
  }
});

// ============================================================================
// ADMIN ROUTES — FACILITY VERIFICATION & CLINICAL RULE TUNING
// ============================================================================

app.get('/api/admin/overview', requireAuth, requireRole('ADMIN'), async (_req, res) => {
  try {
    await expireOverdueTickets();

    const allHospitals = await db.select().from(hospitals).orderBy(hospitals.id);
    const configs = await db
      .select()
      .from(clinicalRuleConfig)
      .orderBy(desc(clinicalRuleConfig.updated_at))
      .limit(10);

    const [patientCountRow] = await db.select({ count: sql<number>`count(*)::int` }).from(patients);
    const [assessmentCountRow] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(triageAssessments);
    const [activeTicketCountRow] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(referralTickets)
      .where(eq(referralTickets.status, 'ISSUED'));

    const twelveHoursMs = 12 * 60 * 60 * 1000;
    const nowMs = Date.now();

    res.json({
      hospitals: allHospitals.map((h) => ({
        ...h,
        is_capacity_stale: nowMs - new Date(h.availability_updated_at).getTime() > twelveHoursMs,
      })),
      active_config: configs.find((c) => c.is_active) ?? configs[0] ?? null,
      config_history: configs,
      stats: {
        total_hospitals: allHospitals.length,
        verified_hospitals: allHospitals.filter((h) => h.is_verified).length,
        total_patients: patientCountRow?.count ?? 0,
        total_assessments: assessmentCountRow?.count ?? 0,
        active_referrals: activeTicketCountRow?.count ?? 0,
      },
    });
  } catch (error) {
    console.error('Admin overview failed:', error);
    res.status(500).json({ error: 'Failed to load admin dashboard.' });
  }
});

app.patch('/api/admin/hospitals/:id/verify', requireAuth, requireRole('ADMIN'), async (req, res) => {
  try {
    const hospitalId = Number(req.params['id']);
    const isVerified = Boolean(req.body?.is_verified);

    if (!Number.isInteger(hospitalId) || hospitalId <= 0) {
      res.status(400).json({ error: 'Invalid hospital ID.' });
      return;
    }

    const updated = await db
      .update(hospitals)
      .set({
        is_verified: isVerified,
        updated_at: new Date(),
      })
      .where(eq(hospitals.id, hospitalId))
      .returning();

    if (!updated[0]) {
      res.status(404).json({ error: 'Hospital not found.' });
      return;
    }

    res.json({ hospital: updated[0] });
  } catch (error) {
    console.error('Verify hospital failed:', error);
    res.status(500).json({ error: 'Failed to update hospital verification status.' });
  }
});

app.post('/api/admin/hospitals', requireAuth, requireRole('ADMIN'), async (req, res) => {
  try {
    const name = String(req.body?.name || '').trim();
    const address = String(req.body?.address || '').trim();
    const upazilaDistrict = String(req.body?.upazila_district || '').trim();
    const latitude = Number(req.body?.latitude);
    const longitude = Number(req.body?.longitude);
    const totalBeds = Number(req.body?.total_dengue_beds ?? 20);
    const availableBeds = Number(req.body?.available_dengue_beds ?? totalBeds);
    const plateletStatus = ['AVAILABLE', 'LOW', 'UNAVAILABLE'].includes(String(req.body?.platelet_status))
      ? String(req.body?.platelet_status)
      : 'AVAILABLE';
    const isVerified = Boolean(req.body?.is_verified);

    if (!name || !address || !upazilaDistrict) {
      res.status(400).json({ error: 'Facility name, address, and upazila/district are required.' });
      return;
    }
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
      res.status(400).json({ error: 'Valid latitude and longitude coordinates are required.' });
      return;
    }

    const inserted = await db
      .insert(hospitals)
      .values({
        name,
        address,
        upazila_district: upazilaDistrict,
        latitude,
        longitude,
        total_dengue_beds: Math.max(0, Math.round(totalBeds)),
        available_dengue_beds: Math.max(0, Math.min(Math.round(totalBeds), Math.round(availableBeds))),
        platelet_status: plateletStatus,
        is_verified: isVerified,
        availability_updated_at: new Date(),
        updated_at: new Date(),
      })
      .returning();

    res.status(201).json({ hospital: inserted[0] });
  } catch (error) {
    console.error('Create hospital failed:', error);
    res.status(500).json({ error: 'Failed to add synthetic hospital facility.' });
  }
});

app.put('/api/admin/rules', requireAuth, requireRole('ADMIN'), async (req: AuthRequest, res) => {
  try {
    const body = req.body || {};
    const versionName = String(body.version_name || '').trim();
    const weights = body.weights;
    const plateletRedFlag = Number(body.platelet_red_flag_threshold);
    const hematocritRise = Number(body.hematocrit_rise_threshold);
    const lowTierMax = Number(body.low_tier_max_pct);
    const moderateTierMax = Number(body.moderate_tier_max_pct);
    const ticketExpiryHours = Number(body.ticket_expiry_hours);

    if (!versionName) {
      res.status(400).json({ error: 'Rule version name is required.' });
      return;
    }
    if (!weights || typeof weights !== 'object') {
      res.status(400).json({ error: 'Weights JSON object is required.' });
      return;
    }
    if (
      !Number.isInteger(plateletRedFlag) ||
      plateletRedFlag < 10000 ||
      plateletRedFlag > 150000
    ) {
      res.status(400).json({ error: 'Platelet red-flag threshold must be between 10,000 and 150,000.' });
      return;
    }
    if (!Number.isInteger(lowTierMax) || !Number.isInteger(moderateTierMax) || lowTierMax < 5 || moderateTierMax <= lowTierMax || moderateTierMax >= 99) {
      res.status(400).json({ error: 'Tier thresholds must satisfy 5 <= low_tier_max < moderate_tier_max < 99.' });
      return;
    }
    if (!Number.isInteger(ticketExpiryHours) || ticketExpiryHours < 1 || ticketExpiryHours > 48) {
      res.status(400).json({ error: 'Ticket expiry hours must be between 1 and 48.' });
      return;
    }

    const sanitizedWeights = {
      fever_day_1_2: Math.max(0, Number(weights.fever_day_1_2 ?? 5)),
      fever_day_3: Math.max(0, Number(weights.fever_day_3 ?? 10)),
      fever_day_4_plus: Math.max(0, Number(weights.fever_day_4_plus ?? 15)),
      age_extreme: Math.max(0, Number(weights.age_extreme ?? 10)),
      high_risk_condition: Math.max(0, Number(weights.high_risk_condition ?? 10)),
      headache_eye_pain: Math.max(0, Number(weights.headache_eye_pain ?? 5)),
      muscle_joint_pain: Math.max(0, Number(weights.muscle_joint_pain ?? 5)),
      rash: Math.max(0, Number(weights.rash ?? 5)),
      nausea: Math.max(0, Number(weights.nausea ?? 5)),
      platelet_low: Math.max(0, Number(weights.platelet_low ?? 25)),
      hematocrit_high: Math.max(0, Number(weights.hematocrit_high ?? 15)),
    };

    // Deactivate previous active configs and insert new active version
    await db
      .update(clinicalRuleConfig)
      .set({ is_active: false })
      .where(eq(clinicalRuleConfig.is_active, true));

    const inserted = await db
      .insert(clinicalRuleConfig)
      .values({
        version_name: versionName,
        is_active: true,
        weights: sanitizedWeights,
        platelet_red_flag_threshold: plateletRedFlag,
        hematocrit_rise_threshold: Number.isInteger(hematocritRise) ? hematocritRise : 20,
        low_tier_max_pct: lowTierMax,
        moderate_tier_max_pct: moderateTierMax,
        ticket_expiry_hours: ticketExpiryHours,
        updated_by: req.staffUser!.id,
        updated_at: new Date(),
      })
      .returning();

    res.json({ config: inserted[0] });
  } catch (error) {
    console.error('Update clinical rules failed:', error);
    res.status(500).json({ error: 'Failed to save clinical rule configuration.' });
  }
});

// ============================================================================
// BACKGROUND TICKET EXPIRY SCHEDULER (Runs every 60s; no eager startup probe)
// ============================================================================
const expiryInterval = setInterval(() => {
  void expireOverdueTickets();
}, 60 * 1000);
expiryInterval.unref();

// ============================================================================
// VITE / STATIC FRONTEND SERVING
// ============================================================================
async function startServer() {
  const PORT = 3000;

  if (process.env['NODE_ENV'] !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/')) {
        next();
        return;
      }
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Dengue Triage & Hospital Referral Portal listening on http://0.0.0.0:${PORT}`);
  });
}

void startServer();
