# Climate-Informed Predict-and-Optimize for Perishable Platelet Supply Chains & Two-Tier Dengue Triage

> **Project Status:** Core Dengue Triage & Hospital Referral Portal **Built & Deployed** (Node.js + PostgreSQL) | Climate-Lagged Forecasting, Perishable Inventory Optimization & Simulation **In Progress**
>
> *Disclaimer: This is an academic research and software engineering project, not medical advice. All patient and hospital records in the deployed prototype are synthetic.*

---
# Climate-Informed Predict-and-Optimize for Perishable Blood Supply Chains

**Live Deployed Module (Dengue Triage & Hospital Referral Portal):** [https://your-deployed-link.com](https://dengue-triage-hospital-referral-portal-506787533076.asia-southeast1.run.app/login)  
> **Scope Note:** The live deployment currently implements the deterministic WHO/DGHS Dengue Triage & Hospital Referral layer (Node.js + PostgreSQL, synthetic data only). The climate-lagged forecasting (`LightGBM`), 5-day FEFO platelet optimization, and `SimPy` simulation components are the active next stages.
> 
## 1. Research Motivation & Problem Statement

In low- and middle-income countries (LMICs) such as Bangladesh, climate-driven dengue outbreaks routinely push urban and peri-urban healthcare systems to the brink of collapse. However, clinical mortality and system failure rarely stem from disease severity alone; they are driven by **systemic implementation gaps**:

1. **The 5-Day Perishability Crisis:** Unlike Packed Red Blood Cells (PRBCs, stored at $2^\circ\text{–}6^\circ\text{C}$ for 35–42 days), blood platelets (RDP/SDP) cannot be refrigerated. They must be stored at $20^\circ\text{–}24^\circ\text{C}$ on continuous agitators, resulting in a strict **5-day shelf life**. Without network-wide visibility, surplus hospitals discard expired units while surge-zone hospitals face lethal stockouts.
2. **Triage Failure & Panic-Driven Demand:** 80–90% of dengue patients recover with oral/IV fluid therapy alone. Without structured early triage, mild cases flood tertiary hospitals, and panicked requests for borderline platelet counts create artificial scarcity.
3. **Blind Referrals ("Referral Ping-Pong"):** Community Health Workers (CHWs) and families lack real-time visibility into hospital bed and platelet capacity, causing critical Dengue Shock Syndrome (DSS) patients to lose the life-saving "Golden Hour" traveling between full facilities.

---

## 2. Full Research Vision & Methodological Novelty

Existing literature typically treats *epidemic forecasting* and *perishable blood inventory optimization* in isolation. This research proposes a unified **Coupled Predict-and-Optimize Framework** grounded in Operations Research and Applied Machine Learning:

* **Safety-First Two-Tier Triage & Demand Filtering:** Combine deterministic WHO/DGHS clinical red-flag guardrails with missing-data-aware risk scoring so both lab-equipped urban clinics and lab-less rural Community Clinics can filter panic-driven demand and generate 24–48 hour early-warning demand signals.
* **Climate-Lagged Spatiotemporal Demand Forecasting:** Integrate historical dengue surveillance data (DGHS/IEDCR) with meteorological variables (Open-Meteo: rainfall, temperature, humidity) incorporating the **14–21 day *Aedes* biological lag** to forecast zone- and blood-group-specific platelet demand 7 days ahead.
* **Reciprocity-Aware Perishable Transshipment Optimization:** Formulate a multi-hospital, age-bucketed (Day 1 to Day 5) stochastic inventory and transshipment model (Two-Stage Stochastic MILP / Deep Reinforcement Learning) constrained by real-world urban travel times (OSRM ETA) and a **Reciprocity Credit** fairness mechanism to incentivize private-public stock sharing.
* **Discrete-Event Simulation & Benchmarking:** Validate the end-to-end framework on a simulated 20-hospital Dhaka blood-bank network driven by real DGHS surge curves, benchmarking **Expiry Wastage Rate (%)** and **Stockout Rate (%)** against standard baselines (Siloed FIFO, Siloed FEFO, Rule-Based Heuristic Transshipment, and Decoupled Forecast + Greedy Allocation).

---

## 3. System Architecture

```text
[ CHW / Hospital Web Portal (Deployed) ]
                 │
                 ▼  REST API (JSON + RBAC)
┌────────────────────────────────────────────────────────┐
│  Core Web & Triage Backend: Node.js + PostgreSQL       │
│  • Deterministic WHO/DGHS Triage & Referral Tickets    │
│  • OSRM / Nominatim Routing + Haversine Fallback       │
│  • Batch Inventory (FEFO) & Concurrency Locking        │
└───────────────────────────┬────────────────────────────┘
                            │ Internal REST API
                            ▼
┌────────────────────────────────────────────────────────┐
│  AI & Operations Research Service: Python (FastAPI)    │
│  • Climate-Lagged Demand Forecaster (LightGBM/Prophet) │
│  • Stochastic FEFO & Reciprocity Optimizer (MILP / RL) │
│  • Discrete-Event Simulation & Benchmarking (SimPy)    │
└────────────────────────────────────────────────────────┘
```

---

## 4. Current Implementation Status (Built & Deployed So Far)

To establish a clinically safe, privacy-preserving operational foundation before introducing probabilistic ML models, the **core Dengue Triage & Hospital Referral Portal** has already been built and deployed using **Node.js and PostgreSQL**:

* **Role-Based Access Control (RBAC):** Supports three core operational roles—`Community Health Worker (CHW)`, `Hospital Desk / Triage Doctor`, and `System Admin` (patients are managed as anonymized records, not accounts).
* **Deterministic WHO/DGHS 3-Tier Triage Engine (Zero Black-Box Risk):**
  * *Hard Red-Flag Guardrails:* All WHO warning signs (severe abdominal pain, persistent vomiting, mucosal bleeding, lethargy/fainting, low BP, fluid accumulation, platelets $< 50{,}000/\mu\text{L}$, or rising HCT $\ge 20\%$ with falling platelets) immediately trigger `CRITICAL (RED-FLAG)`.
  * *Missing-Data Aware Weighted Scoring:* Dynamically adjusts the denominator based on available fields (max 55 without labs, 80 with platelets, 95 with both platelets and HCT), allowing lab-less rural clinics to triage safely.
  * *Safety-First Failure Modes:* `"Don't know"` is conservatively evaluated as `"Yes"`; fever Day 3+ without a CBC can never be classified as `LOW` (missing-lab floor); engine or config errors default to `CRITICAL`.
  * *Dynamic Configuration:* Symptom weights and tier cutoffs are stored in `ClinicalRuleConfig` for code-free tuning by admins.
* **Referral Ticket Lifecycle & Capacity Tracking:**
  * Generates a unique QR/ID referral ticket routed to the nearest verified hospital with available dengue beds and platelet support, while displaying two backup hospitals on the CHW's map.
  * Enforces a 6-hour ticket expiry (`EXPIRED`), 12-hour stale capacity warnings, and hospital-side arrival verification (`ADMITTED`, `UNDER_OBSERVATION`, `DISCHARGED`).
* **Geospatial Routing & Rate-Limit Resilience:**
  * Integrates OpenStreetMap Nominatim and OSRM behind clean service interfaces (`GeocodingService`, `RoutingService`) with a 1 req/s server-side queue, straight-line pre-filtering (top 5 hospitals), caching, and automatic Haversine distance fallback.
* **Privacy-by-Design:** Exact patient GPS coordinates and `RouteEstimate` rows are automatically purged upon ticket closure, retaining only coarse administrative areas (upazila/district).

---

## 5. Upcoming Research & Engineering Work

Building directly on the deployed Node.js/PostgreSQL foundation, the next steps focus on the perishable supply-chain optimization and empirical evaluation:

1. **Batch-Level Perishable Inventory & Concurrency Locking:** Upgrade hospital platelet status from coarse flags (`AVAILABLE / LOW / UNAVAILABLE`) to batch-level tracking (`BloodInventoryBatch` with `blood_group`, `component` [PRBC/RDP/SDP], `collected_at`, and 5-day `expires_at`), paired with concurrency-safe locking (`SELECT ... FOR UPDATE SKIP LOCKED`) and 30–45 minute TTL auto-unlock.
2. **Climate-Lagged Forecasting Pipeline (`LightGBM` / `Prophet`):** Train spatiotemporal demand models on public DGHS/IEDCR daily dengue records (2022–2026) and Open-Meteo Dhaka weather data ($23.8103^\circ\text{N}, 90.4125^\circ\text{E}$) with 14–21 day lagged meteorological features.
3. **Stochastic FEFO & Reciprocity Optimizer:** Implement the cross-hospital transshipment optimizer to proactively move near-expiry (Day 4/5) platelet units from surplus hospitals to predicted deficit zones under $20^\circ\text{–}24^\circ\text{C}$ transport and OSRM travel-time constraints.
4. **Discrete-Event Simulation (`SimPy`) & Ablation Studies:** Run large-scale benchmarking against the four baselines and conduct sensitivity/ablation studies on climate lags, surge intensity, and urban traffic delays.

---
