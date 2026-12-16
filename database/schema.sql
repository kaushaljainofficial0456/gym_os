-- ============================================================
-- PHYSIQUE OS — relational schema
-- Portable across PostgreSQL (production) and SQLite (dev):
--   * TEXT primary keys generated in application code (nanoid)
--   * TEXT ISO-8601 UTC timestamps (msec precision)
--   * INTEGER / REAL numerics
-- No PG-only or SQLite-only syntax is used.
-- ============================================================

CREATE TABLE IF NOT EXISTS organizations (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  slug        TEXT UNIQUE NOT NULL,
  type        TEXT NOT NULL DEFAULT 'gym',            -- gym | independent
  currency    TEXT NOT NULL DEFAULT 'INR',
  timezone    TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  created_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  org_id        TEXT REFERENCES organizations(id) ON DELETE CASCADE,
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('SUPER_ADMIN','GYM_OWNER','TRAINER','CLIENT','MANAGER')),
  name          TEXT NOT NULL,
  phone         TEXT,
  avatar        TEXT,
  active        INTEGER NOT NULL DEFAULT 1,
  -- F-10: tracked, not enforced -- see scripts/init-db.js's MIGRATIONS
  -- entry for this same column (existing databases) for the full reasoning.
  email_verified INTEGER NOT NULL DEFAULT 0,
  terms_accepted_at TEXT,
  terms_version     TEXT,
  created_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS trainers (
  user_id         TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  org_id          TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  specialization  TEXT,
  bio             TEXT,
  max_clients     INTEGER NOT NULL DEFAULT 50
);

CREATE TABLE IF NOT EXISTS clients (
  id              TEXT PRIMARY KEY,
  user_id         TEXT UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  org_id          TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  trainer_id      TEXT REFERENCES users(id),
  status          TEXT NOT NULL DEFAULT 'ON_TRACK' CHECK (status IN ('ON_TRACK','NEEDS_ATTENTION','AT_RISK','INACTIVE')),
  goal            TEXT NOT NULL DEFAULT 'FAT_LOSS' CHECK (goal IN ('FAT_LOSS','MUSCLE_GAIN','RECOMP','STRENGTH','GENERAL')),
  start_weight    REAL,
  current_weight  REAL,
  target_weight   REAL,
  goal_date       TEXT,
  height_cm       REAL,
  age             INTEGER,
  sex             TEXT,
  last_checkin_at TEXT,
  onboarding_completed INTEGER NOT NULL DEFAULT 0,
  created_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_clients_org ON clients(org_id);
CREATE INDEX IF NOT EXISTS idx_clients_trainer ON clients(trainer_id);

CREATE TABLE IF NOT EXISTS client_profiles (
  client_id        TEXT PRIMARY KEY REFERENCES clients(id) ON DELETE CASCADE,
  medical_notes    TEXT,
  injuries         TEXT,
  movements_to_avoid TEXT,
  food_exclusions  TEXT,          -- e.g. "paneer, eggs"
  cuisine          TEXT,
  diet_type        TEXT,          -- VEG | NON_VEG | VEGAN | EGGETARIAN
  meals_per_day    INTEGER DEFAULT 5,
  sleep_target_h   REAL DEFAULT 8,
  water_target_l   REAL DEFAULT 3,
  equipment        TEXT,          -- JSON array: ["dumbbells","bench","bands"] (full_gym = everything)
  experience       TEXT,          -- BEGINNER | INTERMEDIATE | ADVANCED
  notes            TEXT,
  -- Display units only. Every weight in this database is stored in KG and
  -- every length in CM, always, regardless of this column -- it decides
  -- what the app renders and how it parses typed input, nothing else.
  -- Storing converted values would make the canonical number depend on a
  -- preference that can change, and a round-trip through lb and back
  -- would quietly drift by rounding.
  unit_system      TEXT NOT NULL DEFAULT 'metric'
                   CHECK (unit_system IN ('metric','imperial')),
  -- The hour a LOGGING day starts, 0-12. A meal at 00:40 belongs to the
  -- night that just happened, not the morning that technically began --
  -- see logDayKey() in utils/time.js. 0 restores plain calendar days.
  day_start_hour   INTEGER NOT NULL DEFAULT 4
                   CHECK (day_start_hour >= 0 AND day_start_hour <= 12),
  -- What the person pays US for, independent of any gym. A gym member
  -- gets the gym's features through their gym; when that ends they fall
  -- back to this. 'free' is a real, usable product -- see planTiers.js
  -- for exactly what it includes -- not a lockout.
  plan_tier        TEXT NOT NULL DEFAULT 'free'
                   CHECK (plan_tier IN ('free','pro'))
);

-- Every stretch of time a client belonged to a gym.
--
-- The client ROW never moves: 45 tables hang off clients(id), so joining
-- a gym changes clients.org_id and nothing else, and all six months of
-- workouts, meals, measurements and records carry straight across. What
-- this table adds is the history that a single org_id column cannot
-- hold -- which gym, from when, until when, and why it ended -- so
-- leaving is a closed period rather than an erased one.
-- A cardio or sport bout.
--
-- These used to exist only in React state: you ran for forty minutes,
-- the app showed you a calorie summary, and then it was gone. Nothing
-- reached history, the day's burn, the streak, or Progress -- and "log a
-- past cardio session" was impossible to build because there was nowhere
-- to put one.
--
-- Its own table rather than a workout row, because a bout is genuinely a
-- different shape: one activity, a duration and an intensity, with no
-- sets, reps or load. Forcing it into workout_exercises would mean a row
-- of nulls and a PR engine asked to find a personal record in a game of
-- badminton.
CREATE TABLE IF NOT EXISTS cardio_sessions (
  id           TEXT PRIMARY KEY,
  client_id    TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  org_id       TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  activity_id  TEXT NOT NULL,          -- see frontend/src/cardioActivities.js
  activity_name TEXT NOT NULL,         -- denormalised: the catalogue can change, history should not
  date         TEXT NOT NULL,          -- the client's logging day (see services/logDay.js)
  started_at   TEXT,
  duration_sec INTEGER NOT NULL,
  effort       TEXT,                   -- light | moderate | hard, where the model is categorical
  params_json  TEXT,                   -- speed/incline/resistance as entered
  kcal         REAL,                   -- ESTIMATED, never measured
  source       TEXT NOT NULL DEFAULT 'live',  -- live | manual_retroactive
  created_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cardio_client_date ON cardio_sessions(client_id, date);

CREATE TABLE IF NOT EXISTS client_gym_periods (
  id          TEXT PRIMARY KEY,
  client_id   TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  org_id      TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  joined_at   TEXT NOT NULL,
  left_at     TEXT,                -- NULL while the membership is current
  end_reason  TEXT,                -- revoked | left | expired
  ended_by    TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_gym_periods_client ON client_gym_periods(client_id, joined_at);
CREATE INDEX IF NOT EXISTS idx_gym_periods_org ON client_gym_periods(org_id, left_at);

CREATE TABLE IF NOT EXISTS goals (
  id           TEXT PRIMARY KEY,
  client_id    TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  goal_type    TEXT NOT NULL,
  start_weight REAL,
  target_weight REAL,
  target_date  TEXT,
  status       TEXT NOT NULL DEFAULT 'ACTIVE',
  created_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS weight_logs (
  id        TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  date      TEXT NOT NULL,
  weight    REAL NOT NULL,
  source    TEXT NOT NULL DEFAULT 'manual',   -- manual | scale | estimate
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_weight_client_date ON weight_logs(client_id, date);

CREATE TABLE IF NOT EXISTS measurements (
  id        TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  taken_at  TEXT NOT NULL,
  weight    REAL,
  waist     REAL,
  chest     REAL,
  arms      REAL,
  thighs    REAL,
  hips      REAL,
  neck      REAL
);
CREATE INDEX IF NOT EXISTS idx_meas_client ON measurements(client_id, taken_at);

CREATE TABLE IF NOT EXISTS progress_photos (
  id         TEXT PRIMARY KEY,
  client_id  TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  view       TEXT NOT NULL CHECK (view IN ('front','side','back')),
  taken_at   TEXT NOT NULL,
  data_url   TEXT,                -- legacy rows only (pre-storage-abstraction); NULL for new uploads
  storage_key TEXT,               -- object-storage key (e.g. photos/<client_id>/<id>.jpg) for new uploads
  storage    TEXT NOT NULL DEFAULT 'data_url',  -- data_url (legacy) | local | s3
  is_before  INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_photos_client ON progress_photos(client_id, view, taken_at);

CREATE TABLE IF NOT EXISTS exercise_library (
  id               TEXT PRIMARY KEY,
  org_id           TEXT REFERENCES organizations(id) ON DELETE CASCADE,  -- NULL => global library
  name             TEXT NOT NULL,
  primary_muscle   TEXT NOT NULL,
  secondary_muscles TEXT,
  equipment        TEXT NOT NULL,
  movement         TEXT NOT NULL DEFAULT 'compound',  -- horizontal_push | vertical_push | horizontal_pull | vertical_pull | squat | hinge | lunge | core | carry | isolation
  ex_type          TEXT NOT NULL DEFAULT 'compound',  -- compound | isolation | machine | free_weight | bodyweight | cable | cardio | mobility
  difficulty       TEXT NOT NULL DEFAULT 'BEGINNER',
  instructions     TEXT,
  cues             TEXT,
  mistakes         TEXT,
  alternatives     TEXT,
  animation_key    TEXT,
  is_global        INTEGER NOT NULL DEFAULT 0,
  -- Expansion metadata (all nullable, additive). ex_type / movement / difficulty
  -- above are unchanged; these refine them without conflicting.
  compound_or_isolation TEXT,   -- 'compound' | 'isolation'
  is_unilateral         INTEGER,-- 0 | 1
  is_bodyweight         INTEGER,-- 0 | 1
  tracking_type         TEXT,   -- weight_reps | bodyweight_reps | weighted_bodyweight | time | distance_time
  default_reps          TEXT    -- '8-12' | '30-45 sec' (read by routes/me.js POST /me/workouts)
);
CREATE INDEX IF NOT EXISTS idx_exlib_org ON exercise_library(org_id);
CREATE INDEX IF NOT EXISTS idx_exlib_name ON exercise_library(name);

-- Curated exercise relationships (substitutions / progressions / regressions).
-- Stored one direction; the reverse is derived at read time. Optional layer on
-- top of the computed alternatives in services/equipment.js.
CREATE TABLE IF NOT EXISTS exercise_relations (
  id          TEXT PRIMARY KEY,
  exercise_id TEXT NOT NULL REFERENCES exercise_library(id) ON DELETE CASCADE,
  related_id  TEXT NOT NULL REFERENCES exercise_library(id) ON DELETE CASCADE,
  relation    TEXT NOT NULL CHECK (relation IN ('alternative','progression','regression')),
  UNIQUE (exercise_id, related_id, relation)
);
CREATE INDEX IF NOT EXISTS idx_exrel_ex ON exercise_relations(exercise_id, relation);

-- Alias lookup for exercise search ("flat bench" → Bench Press).
CREATE TABLE IF NOT EXISTS exercise_aliases (
  id      TEXT PRIMARY KEY,
  org_id  TEXT REFERENCES organizations(id) ON DELETE CASCADE,  -- NULL => global alias
  exercise_id TEXT NOT NULL REFERENCES exercise_library(id) ON DELETE CASCADE,
  alias   TEXT NOT NULL,
  UNIQUE (org_id, alias)
);
CREATE INDEX IF NOT EXISTS idx_exercise_aliases ON exercise_aliases(alias);

CREATE TABLE IF NOT EXISTS workout_templates (
  id         TEXT PRIMARY KEY,
  org_id     TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  trainer_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  type       TEXT,               -- push | pull | legs | full_body | cardio | custom
  notes      TEXT,
  is_global  INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS training_programs (
  id             TEXT PRIMARY KEY,
  org_id         TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  client_id      TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  trainer_id     TEXT REFERENCES users(id),
  name           TEXT NOT NULL,
  split          TEXT NOT NULL DEFAULT 'CUSTOM',  -- PPL | UPPER_LOWER | FULL_BODY | CUSTOM
  goal           TEXT,
  experience     TEXT,
  equipment      TEXT,
  days_per_week  INTEGER NOT NULL DEFAULT 3,
  active         INTEGER NOT NULL DEFAULT 1,
  created_at     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_program_client ON training_programs(client_id, active);

CREATE TABLE IF NOT EXISTS training_days (
  id            TEXT PRIMARY KEY,
  program_id    TEXT NOT NULL REFERENCES training_programs(id) ON DELETE CASCADE,
  day_of_week   INTEGER NOT NULL,        -- 0=Sun..6=Sat
  name          TEXT NOT NULL,           -- "Push Day"
  focus_muscles TEXT,                    -- "CHEST, SHOULDERS, TRICEPS"
  template_id   TEXT REFERENCES workout_templates(id) ON DELETE SET NULL,
  position      INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_tday_program ON training_days(program_id, day_of_week);

CREATE TABLE IF NOT EXISTS workouts (
  id            TEXT PRIMARY KEY,
  org_id        TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  template_id   TEXT REFERENCES workout_templates(id) ON DELETE SET NULL,
  client_id     TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  trainer_id    TEXT REFERENCES users(id),
  name          TEXT NOT NULL,
  day_label     TEXT,            -- "Monday" | "Push A" | ...
  scheduled_date TEXT,
  status        TEXT NOT NULL DEFAULT 'assigned' CHECK (status IN ('assigned','completed','missed','draft')),
  started_at    TEXT,             -- UTC ISO-8601: session start. Backend is the source of truth (set via POST /workouts/:id/start or lazily at completion).
  progress_json TEXT,          -- in-flight per-set ticks, so a refresh mid-session does not lose them
  completed_at  TEXT,
  duration_min  REAL,             -- backend-computed actual duration: completed_at - started_at (minutes). Never computed authoritatively by the frontend.
  -- Calorie estimate — produced ONLY by services/intelligence/calorieModel.js and persisted here.
  estimated_active_kcal REAL,     -- active calories burned this session (range midpoint)
  lower_kcal            REAL,     -- low end of the estimate range
  upper_kcal            REAL,     -- high end of the estimate range
  model_version         TEXT,     -- calorie model version (e.g. 'skos-cal-baseline-v1')
  schema_version        TEXT,     -- calorie input contract version (e.g. '0.1')
  calorie_provider      TEXT,     -- baseline | mock | ml — which provider produced the estimate (never exposed to the frontend)
  calorie_estimated_at  TEXT,     -- UTC ISO-8601 when the estimate was computed
  source        TEXT NOT NULL DEFAULT 'program',  -- program | trainer | gym_template | client_custom | ai
  notes         TEXT,
  created_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_workouts_client ON workouts(client_id, scheduled_date);
CREATE INDEX IF NOT EXISTS idx_workouts_status ON workouts(client_id, status);
-- Community leaderboards filter completed workouts by client over a date
-- range (streaks look back 365 days, completed-workout boards use the
-- selected period). Neither idx_workouts_client (client_id, scheduled_date)
-- nor idx_workouts_status (client_id, status) covers all three columns.
CREATE INDEX IF NOT EXISTS idx_workouts_client_status_date ON workouts(client_id, status, scheduled_date);

CREATE TABLE IF NOT EXISTS workout_exercises (
  id          TEXT PRIMARY KEY,
  workout_id  TEXT REFERENCES workouts(id) ON DELETE CASCADE,      -- assigned workout
  template_id TEXT REFERENCES workout_templates(id) ON DELETE CASCADE, -- or template
  exercise_id TEXT REFERENCES exercise_library(id) ON DELETE SET NULL,
  position    INTEGER NOT NULL DEFAULT 0,
  name        TEXT NOT NULL,                 -- denormalized snapshot
  sets        INTEGER NOT NULL DEFAULT 3,
  reps        TEXT NOT NULL DEFAULT '10',    -- "8" or "8-12" or "45 sec"
  weight      TEXT NOT NULL DEFAULT 'BW',
  rest_sec    INTEGER NOT NULL DEFAULT 90,
  tempo       TEXT,
  notes       TEXT,
  done        INTEGER NOT NULL DEFAULT 0,
  superset_group TEXT                         -- neighbours sharing a value are done as a superset
);
CREATE INDEX IF NOT EXISTS idx_wx_workout ON workout_exercises(workout_id);
CREATE INDEX IF NOT EXISTS idx_wx_template ON workout_exercises(template_id);

CREATE TABLE IF NOT EXISTS workout_logs (
  id           TEXT PRIMARY KEY,
  client_id    TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  workout_id   TEXT REFERENCES workouts(id) ON DELETE SET NULL,
  exercise_id  TEXT REFERENCES exercise_library(id) ON DELETE SET NULL,
  date         TEXT NOT NULL,
  sets_done    INTEGER,
  reps         REAL,
  weight       REAL,
  rir          INTEGER,
  notes        TEXT,
  is_pr        INTEGER NOT NULL DEFAULT 0,
  created_at   TEXT            -- deterministic ordering tiebreak (insertion order on PG)
);
CREATE INDEX IF NOT EXISTS idx_wlogs_client ON workout_logs(client_id, date);
CREATE INDEX IF NOT EXISTS idx_wlogs_ex ON workout_logs(client_id, exercise_id, date);

-- Per-set detail rows. workout_logs keeps the session-level summary for
-- backward compatibility; set rows hold the real performance data.
CREATE TABLE IF NOT EXISTS exercise_set_logs (
  id               TEXT PRIMARY KEY,
  workout_log_id   TEXT NOT NULL REFERENCES workout_logs(id) ON DELETE CASCADE,
  client_id        TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  exercise_id      TEXT REFERENCES exercise_library(id) ON DELETE SET NULL,
  set_number       INTEGER NOT NULL,
  prescribed_reps  REAL,
  actual_reps      REAL,
  prescribed_weight REAL,
  actual_weight    REAL,
  rest_seconds     INTEGER,
  rir              INTEGER,
  completed        INTEGER NOT NULL DEFAULT 1,
  is_synthesized   INTEGER NOT NULL DEFAULT 0   -- 1 => derived from a legacy aggregate log, NOT user-entered per-set data. ML training must filter these.
);
CREATE INDEX IF NOT EXISTS idx_setlogs_log ON exercise_set_logs(workout_log_id);
CREATE INDEX IF NOT EXISTS idx_setlogs_client ON exercise_set_logs(client_id, exercise_id, workout_log_id);

-- Personal records: heaviest weight / best reps at weight / est 1RM / best volume.
CREATE TABLE IF NOT EXISTS personal_records (
  id          TEXT PRIMARY KEY,
  client_id   TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  exercise_id TEXT NOT NULL REFERENCES exercise_library(id) ON DELETE CASCADE,
  type        TEXT NOT NULL,   -- heaviest_weight | best_reps | est_1rm | best_volume
  value       REAL NOT NULL,
  weight      REAL,
  reps        REAL,
  date        TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  -- The record this one replaced, captured by personalRecords.js at the
  -- moment it is beaten. The table keeps only the CURRENT best, so without
  -- this "previous 110 kg, +10 kg" could only be reconstructed by re-running
  -- PR logic somewhere else -- a second opinion on what counts as a record.
  -- NULL for rows written before the column existed and for a first-ever
  -- record with no history to compare against.
  previous_value  REAL,
  previous_weight REAL,
  previous_reps   REAL,
  UNIQUE (client_id, exercise_id, type)
);
CREATE INDEX IF NOT EXISTS idx_pr_client ON personal_records(client_id, exercise_id);

-- Normalized muscle model (strings on exercise_library remain for compat;
-- exercise_muscles is the authoritative relationship for targeting/volume).
CREATE TABLE IF NOT EXISTS muscles (
  id       TEXT PRIMARY KEY,
  name     TEXT NOT NULL UNIQUE,      -- canonical display name, e.g. "CHEST"
  region   TEXT,                      -- chest | back | shoulders | arms | legs | core
  view     TEXT NOT NULL DEFAULT 'front',  -- front | back
  target_sets_min INTEGER,
  target_sets_max INTEGER            -- weekly training-guidance range (sets)
);
CREATE TABLE IF NOT EXISTS exercise_muscles (
  exercise_id TEXT NOT NULL REFERENCES exercise_library(id) ON DELETE CASCADE,
  muscle_id   TEXT NOT NULL REFERENCES muscles(id) ON DELETE CASCADE,
  role        TEXT NOT NULL CHECK (role IN ('PRIMARY','SECONDARY')),
  PRIMARY KEY (exercise_id, muscle_id, role)
);
CREATE INDEX IF NOT EXISTS idx_exmuscle ON exercise_muscles(muscle_id);

CREATE TABLE IF NOT EXISTS nutrition_plans (
  id         TEXT PRIMARY KEY,
  org_id     TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  trainer_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id  TEXT REFERENCES clients(id) ON DELETE CASCADE,  -- NULL => template
  name       TEXT NOT NULL,
  calories   REAL NOT NULL,
  protein    REAL NOT NULL,
  carbs      REAL NOT NULL,
  fat        REAL NOT NULL,
  is_template INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS meals (
  id       TEXT PRIMARY KEY,
  plan_id  TEXT NOT NULL REFERENCES nutrition_plans(id) ON DELETE CASCADE,
  slot     TEXT NOT NULL,         -- breakfast | lunch | pre_workout | post_workout | dinner | before_bed
  name     TEXT NOT NULL,
  time     TEXT,
  calories REAL NOT NULL,
  protein  REAL NOT NULL,
  carbs    REAL NOT NULL,
  fat      REAL NOT NULL,
  foods    TEXT,                  -- human-readable food list
  position INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_meals_plan ON meals(plan_id);

-- FLEXIBLE CALORIE BALANCE — an optional, opt-in redistribution of a day's
-- calorie surplus across future days. nutrition_plans above stays the
-- single BASE TARGET store (untouched by this table); this row layer is
-- purely an additive "adjustment overlay" the client-facing routes read
-- alongside it. One ACTIVE row per client is enforced in application code
-- (backend/src/services/nutrition/flexibleBalance.js) via db.tx() +
-- a check-then-insert inside the same transaction, not a DB constraint --
-- SQLite's partial-unique-index syntax and Postgres's don't fully agree,
-- and the existing codebase has no precedent for a cross-engine partial
-- index (confirmed by grep), so this follows the established
-- "transaction is the source of truth" pattern used elsewhere in this file
-- (see payment_orders / subscriptions handling).
CREATE TABLE IF NOT EXISTS nutrition_balance_adjustments (
  id                       TEXT PRIMARY KEY,
  org_id                   TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  client_id                TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  source_date              TEXT NOT NULL,   -- day the surplus was detected (dayKey, org tz); updated to the
                                             -- latest contributing day when a new surplus merges in (Section 9)
  original_surplus_calories   REAL NOT NULL, -- cumulative total ever added to this plan (merges included)
  remaining_surplus_calories  REAL NOT NULL,
  strategy                 TEXT NOT NULL,   -- EASY | MODERATE | AGGRESSIVE | INTENSE | CUSTOM | NONE (declined)
  planned_days             INTEGER NOT NULL,
  remaining_days           INTEGER NOT NULL,
  daily_adjustment_calories   REAL NOT NULL,
  -- Only set when strategy = 'CUSTOM': the client's own chosen duration
  -- and protein floor, re-supplied to calculateFlexibleCaloriePlan() on
  -- every future recompute (reconcile / recalculate / merge) exactly the
  -- way a preset strategy's own fixed minDays is re-read fresh each time
  -- -- NULL for every other strategy.
  custom_days              INTEGER,
  custom_protein_target    REAL,
  -- BASE target snapshot — what this plan was built from. Compared against
  -- the client's LIVE nutrition_plans row on every read to detect a manual
  -- target change mid-plan (Section 17: prompt to recalculate, never
  -- silently drift).
  base_calorie_target      REAL NOT NULL,
  base_protein_target      REAL NOT NULL,
  base_carbs_target        REAL NOT NULL,
  base_fat_target          REAL NOT NULL,
  -- ADJUSTED target — today's effective target, protein/fat floor-protected
  -- (never proportionally scaled down; see flexibleBalance.js).
  adjusted_calorie_target  REAL NOT NULL,
  adjusted_protein_target  REAL NOT NULL,
  adjusted_carbs_target    REAL NOT NULL,
  adjusted_fat_target      REAL NOT NULL,
  status                   TEXT NOT NULL DEFAULT 'ACTIVE', -- ACTIVE|COMPLETED|DECLINED|CANCELLED|EXPIRED
  -- The last calendar day (dayKey, org tz) this plan's balance has already
  -- accounted for -- reconcileActivePlan() only ever settles the ONE day
  -- immediately after this (see flexibleBalance.js's header comment for
  -- why a full multi-day backfill loop was deliberately not built).
  last_reconciled_date     TEXT NOT NULL,
  created_at               TEXT NOT NULL,
  updated_at               TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_nba_client_status ON nutrition_balance_adjustments(client_id, status);
CREATE INDEX IF NOT EXISTS idx_nba_client_source_date ON nutrition_balance_adjustments(client_id, source_date);

-- One row per day a plan has already settled (written by
-- reconcileActivePlan()). What it's FOR: editing or deleting a food log
-- entry for a date that's already been settled needs to know "was this
-- date already counted, and what did we observe for it at the time" so it
-- can retroactively correct the plan's remaining balance by exactly the
-- delta -- without this, a food-log edit for a past date would silently
-- diverge from the balance the client already saw. See
-- flexibleBalance.js's recalculateForEditedDate().
CREATE TABLE IF NOT EXISTS nutrition_balance_adjustment_days (
  id              TEXT PRIMARY KEY,
  adjustment_id   TEXT NOT NULL REFERENCES nutrition_balance_adjustments(id) ON DELETE CASCADE,
  date            TEXT NOT NULL,
  base_target     REAL NOT NULL,   -- the plan's base_calorie_target at the moment this date was settled
  settled_amount  REAL NOT NULL,   -- how much of remaining_surplus_calories this date paid down
  day_surplus     REAL NOT NULL,   -- how much NEW surplus this date's own total contributed (0 if none)
  actual_calories REAL NOT NULL,   -- meal_logs total observed for this date as of the last (re)settle
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_nbad_adjustment_date ON nutrition_balance_adjustment_days(adjustment_id, date);
CREATE INDEX IF NOT EXISTS idx_nbad_date ON nutrition_balance_adjustment_days(date);

-- Declined-surplus memory: prevents "the SAME surplus event" from
-- re-prompting after a client picks Don't Adjust (spec requirement).
-- Deliberately tiny/separate from the table above -- a decline never
-- becomes a plan, so it doesn't belong in nutrition_balance_adjustments'
-- own status enum (that enum is about a plan's lifecycle, not "did we
-- already ask"). One row per client+day is all this needs to answer.
CREATE TABLE IF NOT EXISTS nutrition_balance_prompts (
  id          TEXT PRIMARY KEY,
  org_id      TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  client_id   TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  source_date TEXT NOT NULL,
  decision    TEXT NOT NULL,   -- SHOWN | DECLINED
  created_at  TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_nbp_client_date ON nutrition_balance_prompts(client_id, source_date);

CREATE TABLE IF NOT EXISTS foods (
  id       TEXT PRIMARY KEY,
  org_id   TEXT REFERENCES organizations(id) ON DELETE CASCADE,
  client_id TEXT REFERENCES clients(id) ON DELETE CASCADE, -- set => "MY FOODS" (client-owned)
  name     TEXT NOT NULL,
  unit     TEXT,
  serving  TEXT,          -- base serving, e.g. "100 g", "200 ml", "1 pc", "1 scoop"
  piece_g  REAL,          -- food-specific grams per piece/scoop/slice (egg ≈ 52, roti ≈ 35, scoop ≈ 33)
  calories REAL, protein REAL, carbs REAL, fat REAL,
  fiber    REAL,          -- per serving (label scans)
  sugar    REAL,          -- per serving (label scans)
  sodium   REAL,          -- per serving (label scans)
  brand    TEXT,          -- packaged food brand (label scans)
  source   TEXT NOT NULL DEFAULT 'USER_ENTERED', -- VERIFIED_DATABASE | USER_ENTERED | PACKAGING_LABEL | OCR_EXTRACTED | ESTIMATED
  category TEXT,
  cuisine  TEXT DEFAULT 'INDIAN',
  is_global INTEGER NOT NULL DEFAULT 0, -- 1 => GLOBAL library; org_id+!global => GYM FOODS
  -- Barcode scan cache (org_id/client_id NULL, is_global=1): one row per
  -- physical product, shared by every client who scans it, populated from
  -- either a live external lookup or a manual "add product" save. See
  -- backend/src/services/barcodeLookup.js.
  barcode  TEXT,
  ingredients_text TEXT,
  image_url TEXT
 );
 CREATE INDEX IF NOT EXISTS idx_foods_scope ON foods(org_id, client_id, is_global);
 CREATE INDEX IF NOT EXISTS idx_foods_name ON foods(name);
 CREATE INDEX IF NOT EXISTS idx_foods_source ON foods(source);

-- Alias lookup for food search ("cottage cheese" → Paneer). Aliases are global unless org-scoped.
CREATE TABLE IF NOT EXISTS food_aliases (
  id      TEXT PRIMARY KEY,
  org_id  TEXT REFERENCES organizations(id) ON DELETE CASCADE,  -- NULL => global alias
  food_id TEXT NOT NULL REFERENCES foods(id) ON DELETE CASCADE,
  alias   TEXT NOT NULL,
  UNIQUE (org_id, alias)
);
CREATE INDEX IF NOT EXISTS idx_food_aliases ON food_aliases(alias);

-- Every intelligent action is traceable (input → resolution → calculation → result).


CREATE TABLE IF NOT EXISTS intelligence_events (
  id        TEXT PRIMARY KEY,
  org_id    TEXT REFERENCES organizations(id) ON DELETE CASCADE,
  client_id TEXT REFERENCES clients(id) ON DELETE CASCADE,
  domain    TEXT NOT NULL,            -- nutrition | workout | exercise | program | label
  input     TEXT,                     -- raw user input
  resolution TEXT,                    -- JSON: resolved entities + provenance + confidence
  result    TEXT,                     -- JSON: structured result
  source    TEXT NOT NULL DEFAULT 'parser', -- parser | search | generator | ocr | manual
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_intel_events ON intelligence_events(client_id, created_at);

-- Gym-level configuration (branding, crowd capacity, default permission policy)
CREATE TABLE IF NOT EXISTS gym_settings (
  org_id       TEXT PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  brand_name   TEXT NOT NULL DEFAULT 'SK OS',
  tagline      TEXT DEFAULT 'Your fitness OS.',
  crowd_capacity INTEGER NOT NULL DEFAULT 150,
  crowd_enabled  INTEGER NOT NULL DEFAULT 1,
  workout_mode_default TEXT NOT NULL DEFAULT 'hybrid' CHECK (workout_mode_default IN ('prescribed','custom','hybrid')),
  allow_substitute  INTEGER NOT NULL DEFAULT 1,
  allow_add_exercise INTEGER NOT NULL DEFAULT 1,
  allow_edit_targets INTEGER NOT NULL DEFAULT 1,
  community_enabled INTEGER NOT NULL DEFAULT 1,
  community_leaderboard_enabled INTEGER NOT NULL DEFAULT 1,
  -- Trainer attendance rules. Configurable because "late" is a policy, not
  -- a constant: a gym that opens at 5am with a 20-minute commute window
  -- and a boutique studio with fixed 1:1 slots do not mean the same thing
  -- by it.
  attendance_mode          TEXT NOT NULL DEFAULT 'simple'
                           CHECK (attendance_mode IN ('simple','scheduled')),
  attendance_grace_min     INTEGER NOT NULL DEFAULT 10,
  -- Whether a trainer must present the gym's rotating code to record
  -- attendance. Defaults ON: a check-in button that works from anywhere
  -- records intent, not attendance, and the whole reason a gym asks for
  -- attendance data is to know who was actually in the building. Gyms
  -- with no display, or a single self-employed trainer, can turn it off
  -- deliberately -- but that is a decision they make, not the default
  -- they get by accident.
  attendance_require_qr    INTEGER NOT NULL DEFAULT 1,
  -- Gym Crowd Live. The percentage bands that decide what "busy" means,
  -- configurable because a 40-person studio and a 400-person warehouse do
  -- not mean the same thing by it. services/crowdStatus.js is the only
  -- place that reads them, and every client/owner/trainer surface renders
  -- the label it returns rather than banding a percentage itself.
  crowd_threshold_quiet    INTEGER NOT NULL DEFAULT 30,
  crowd_threshold_moderate INTEGER NOT NULL DEFAULT 60,
  crowd_threshold_busy     INTEGER NOT NULL DEFAULT 80,
  -- Members see how busy it is; whether they see the head-count itself is
  -- the gym's call. Enforced server-side -- a component that merely
  -- declines to render the number still ships it to the browser.
  crowd_show_exact_count   INTEGER NOT NULL DEFAULT 1,
  -- Whether the member-facing card exists at all. Distinct from
  -- crowd_enabled, which switches the occupancy engine off entirely.
  crowd_client_visible     INTEGER NOT NULL DEFAULT 1,
  -- Trainers see the aggregate crowd unless the owner switches it off.
  crowd_trainer_visible    INTEGER NOT NULL DEFAULT 1,
  -- Opening hours, 24-hour HH:MM in the gym's timezone. Both NULL means
  -- "not configured", and then the gym is never reported closed -- a
  -- guessed schedule would tell members a 24-hour gym is shut.
  crowd_open_time          TEXT,
  crowd_close_time         TEXT,
  -- Access control policy.
  access_auto_close_hours  INTEGER NOT NULL DEFAULT 12,
  access_grace_days        INTEGER NOT NULL DEFAULT 3,
  access_sync_enabled      INTEGER NOT NULL DEFAULT 1,
  -- WHITE-LABEL BRANDING: the gym's own two colours (#RRGGBB) and an
  -- optional logo, so its members, trainers and owner see the app as the
  -- gym's own. NULL colours mean the Barbell look. The logo is a small
  -- data URL served by GET /api/branding/logo/:slug -- never sent inside
  -- /auth/me -- and brand_updated_at versions its URL so it can be cached.
  -- See services/branding.js.
  brand_primary            TEXT,
  brand_secondary          TEXT,
  brand_logo               TEXT,
  brand_updated_at         TEXT,
  updated_at   TEXT
);

-- Client-customizable dashboard preferences (which cards show, in what order)
CREATE TABLE IF NOT EXISTS dashboard_preferences (
  client_id TEXT PRIMARY KEY REFERENCES clients(id) ON DELETE CASCADE,
  order_list TEXT NOT NULL DEFAULT '[]',   -- JSON array of card keys
  hidden     TEXT NOT NULL DEFAULT '[]',   -- JSON array of hidden card keys
  updated_at TEXT
);

-- Client-created personal metrics (waist, steps, bench press, ...)
CREATE TABLE IF NOT EXISTS custom_metrics (
  id        TEXT PRIMARY KEY,
  org_id    TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  name      TEXT NOT NULL,
  unit      TEXT,
  frequency TEXT NOT NULL DEFAULT 'weekly',
  target    REAL,
  type      TEXT NOT NULL DEFAULT 'number',  -- number | count | duration | boolean
  color     TEXT DEFAULT '#FF6A3D',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_custom_metrics_client ON custom_metrics(client_id);

CREATE TABLE IF NOT EXISTS metric_entries (
  id        TEXT PRIMARY KEY,
  org_id    TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  metric_id TEXT NOT NULL REFERENCES custom_metrics(id) ON DELETE CASCADE,
  value     REAL NOT NULL,
  date      TEXT NOT NULL,
  notes     TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_metric_entries ON metric_entries(metric_id, date);

-- Client-owned meal templates (their own structure: any slots/times they want)
CREATE TABLE IF NOT EXISTS client_meal_templates (
  id        TEXT PRIMARY KEY,
  org_id    TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  slot      TEXT NOT NULL DEFAULT 'Meal',
  name      TEXT NOT NULL,
  time      TEXT,
  calories  REAL NOT NULL DEFAULT 0,
  protein   REAL NOT NULL DEFAULT 0,
  carbs     REAL NOT NULL DEFAULT 0,
  fat       REAL NOT NULL DEFAULT 0,
  foods     TEXT,
  position  INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_client_meals ON client_meal_templates(client_id);

-- Client's own reusable workout library + weekly schedule (the personal planner)
CREATE TABLE IF NOT EXISTS client_workouts (
  id         TEXT PRIMARY KEY,
  org_id     TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  client_id  TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  notes      TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_client_workouts ON client_workouts(client_id);

CREATE TABLE IF NOT EXISTS client_workout_exercises (
  id          TEXT PRIMARY KEY,
  workout_id  TEXT NOT NULL REFERENCES client_workouts(id) ON DELETE CASCADE,
  exercise_id TEXT REFERENCES exercise_library(id) ON DELETE SET NULL,
  position    INTEGER NOT NULL DEFAULT 0,
  name        TEXT NOT NULL,
  sets        INTEGER NOT NULL DEFAULT 3,
  reps        TEXT NOT NULL DEFAULT '10',
  weight      TEXT NOT NULL DEFAULT 'BW',
  rest_sec    INTEGER NOT NULL DEFAULT 90,
  tempo       TEXT,
  notes       TEXT,
  superset_group TEXT                         -- see workout_exercises.superset_group
);
CREATE INDEX IF NOT EXISTS idx_cwe_workout ON client_workout_exercises(workout_id);

CREATE TABLE IF NOT EXISTS client_workout_schedule (
  client_id   TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  day_of_week INTEGER NOT NULL,   -- 0=Monday .. 6=Sunday (NOT JS getDay; training_days uses 1=Mon..0=Sun)
  workout_id  TEXT NOT NULL REFERENCES client_workouts(id) ON DELETE CASCADE,
  PRIMARY KEY (client_id, day_of_week)
);

-- Meal composition: a client meal template is built from foods (meal → items → food)
CREATE TABLE IF NOT EXISTS meal_items (
  id               TEXT PRIMARY KEY,
  meal_template_id TEXT NOT NULL REFERENCES client_meal_templates(id) ON DELETE CASCADE,
  food_id          TEXT REFERENCES foods(id) ON DELETE SET NULL,
  name             TEXT NOT NULL,
  quantity         REAL NOT NULL DEFAULT 1,   -- servings (scales per-food macros)
  unit             TEXT,
  calories         REAL NOT NULL DEFAULT 0,
  protein          REAL NOT NULL DEFAULT 0,
  carbs            REAL NOT NULL DEFAULT 0,
  fat              REAL NOT NULL DEFAULT 0,
  position         INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_meal_items ON meal_items(meal_template_id);
CREATE INDEX IF NOT EXISTS idx_meal_items_food ON meal_items(food_id);

-- Attendance events from the gym's access-control system (entry/exit), never biometrics
CREATE TABLE IF NOT EXISTS attendance_events (
  id        TEXT PRIMARY KEY,
  org_id    TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  ts        TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('entry','exit'))
);
CREATE INDEX IF NOT EXISTS idx_att_events_org ON attendance_events(org_id, ts);
CREATE INDEX IF NOT EXISTS idx_att_events_client ON attendance_events(client_id, ts);

CREATE TABLE IF NOT EXISTS meal_logs (
  id        TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  meal_id   TEXT REFERENCES meals(id) ON DELETE SET NULL,
  date      TEXT NOT NULL,
  slot      TEXT,
  name      TEXT NOT NULL,
  calories  REAL NOT NULL,
  protein   REAL NOT NULL,
  carbs     REAL NOT NULL,
  fat       REAL NOT NULL,
  eaten     INTEGER NOT NULL DEFAULT 0,
  source    TEXT NOT NULL DEFAULT 'plan',   -- plan | ai | manual
  estimate  INTEGER NOT NULL DEFAULT 0,     -- 1 => AI-estimated nutrition
  quantity  REAL,                           -- original parsed quantity (for provenance)
  unit      TEXT,                           -- original parsed unit, e.g. 'g' | 'rotis' | 'ml'
  unit_type TEXT,                           -- original parsed unitType, e.g. 'gram' | 'piece' | 'ml'
  meal_template_id TEXT                      -- FK to client_meal_templates (used for delete-cascade of today's log)
);
CREATE INDEX IF NOT EXISTS idx_meal_logs_client ON meal_logs(client_id, date);
-- idx_ml_template intentionally NOT created here: meal_template_id is also a
-- guarded migration column (see init-db.js MIGRATIONS) added via ALTER TABLE
-- on databases that predate it. CREATE TABLE IF NOT EXISTS is a no-op on an
-- existing table, so this index would fail with "column does not exist" on
-- any such database if created here, before the migration runs. It's created
-- instead in applySqliteMigrations/applyPgMigrations, after the column is
-- guaranteed to exist either way.
CREATE INDEX IF NOT EXISTS idx_ml_eaten ON meal_logs(client_id, date, eaten);

CREATE TABLE IF NOT EXISTS water_logs (
  id        TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  date      TEXT NOT NULL,
  litres    REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_water_client ON water_logs(client_id, date);

CREATE TABLE IF NOT EXISTS sleep_logs (
  id         TEXT PRIMARY KEY,
  client_id  TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  date       TEXT NOT NULL,
  bed_time   TEXT,
  wake_time  TEXT,
  duration_h REAL NOT NULL,
  target_h   REAL NOT NULL DEFAULT 8,
  source     TEXT NOT NULL DEFAULT 'manual'   -- manual | wearable
);
CREATE INDEX IF NOT EXISTS idx_sleep_client ON sleep_logs(client_id, date);

CREATE TABLE IF NOT EXISTS supplements (
  id        TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  name      TEXT NOT NULL,
  dose      TEXT,
  schedule_time TEXT,
  active    INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS adherence_records (
  id        TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  date      TEXT NOT NULL,
  score     REAL NOT NULL,
  workout   REAL, nutrition REAL, protein REAL, water REAL, sleep REAL, checkin REAL,
  detail_json TEXT
);
CREATE INDEX IF NOT EXISTS idx_adherence_client ON adherence_records(client_id, date);

CREATE TABLE IF NOT EXISTS alerts (
  id          TEXT PRIMARY KEY,
  org_id      TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  client_id   TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  trainer_id  TEXT REFERENCES users(id) ON DELETE CASCADE,
  type        TEXT NOT NULL,     -- NO_WORKOUT | PLATEAU | LOW_PROTEIN | LOW_NUTRITION | MISSED_CHECKIN | POOR_SLEEP | LOW_ADHERENCE
  severity    TEXT NOT NULL DEFAULT 'medium',   -- low | medium | high
  title       TEXT NOT NULL,
  detail      TEXT,
  data_json   TEXT,
  status      TEXT NOT NULL DEFAULT 'open',     -- open | read | dismissed | followed_up
  created_at  TEXT NOT NULL,
  resolved_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_alerts_org ON alerts(org_id, status);
-- Every alerts query that isn't the org-wide list (trainer.js's client
-- dashboard, dashboard.js's per-trainer view, atRisk.js's evaluateOrg)
-- filters by client_id + status, which idx_alerts_org above doesn't cover
-- at all -- found auditing atRisk.js's N+1 fix, where the batched
-- client_id IN (...) AND status = 'open' query has no index to use.
CREATE INDEX IF NOT EXISTS idx_alerts_client ON alerts(client_id, status);

CREATE TABLE IF NOT EXISTS coach_insights (
  id            TEXT PRIMARY KEY,
  org_id        TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  client_id     TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  trainer_id    TEXT REFERENCES users(id),
  type          TEXT NOT NULL,    -- plateau | nutrition | adherence | sleep | overload | weekly
  summary       TEXT NOT NULL,
  recommendation TEXT NOT NULL,
  data_json     TEXT,             -- measured/calculated/estimated data the insight used
  status        TEXT NOT NULL DEFAULT 'pending',  -- pending | accepted | modified | dismissed
  created_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_insights_client ON coach_insights(client_id, status);

CREATE TABLE IF NOT EXISTS packages (
  id          TEXT PRIMARY KEY,
  org_id      TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  amount      REAL NOT NULL,
  currency    TEXT NOT NULL DEFAULT 'INR',
  period_days INTEGER NOT NULL DEFAULT 30,
  features    TEXT
);

CREATE TABLE IF NOT EXISTS subscriptions (
  id             TEXT PRIMARY KEY,
  org_id         TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  client_id      TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  package_id     TEXT REFERENCES packages(id),
  plan_name      TEXT NOT NULL,
  amount         REAL NOT NULL,
  currency       TEXT NOT NULL DEFAULT 'INR',
  start_date     TEXT NOT NULL,
  end_date       TEXT NOT NULL,
  renewal_date   TEXT,
  status         TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','overdue','expired','cancelled')),
  payment_status TEXT NOT NULL DEFAULT 'paid' CHECK (payment_status IN ('paid','pending','overdue','failed'))
);
CREATE INDEX IF NOT EXISTS idx_subs_org ON subscriptions(org_id, status);

CREATE TABLE IF NOT EXISTS payments (
  id              TEXT PRIMARY KEY,
  org_id          TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  client_id       TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  subscription_id TEXT REFERENCES subscriptions(id) ON DELETE SET NULL,
  amount          REAL NOT NULL,
  currency        TEXT NOT NULL DEFAULT 'INR',
  method          TEXT,
  status          TEXT NOT NULL DEFAULT 'paid',
  paid_at         TEXT,
  external_ref    TEXT
);
CREATE INDEX IF NOT EXISTS idx_payments_org ON payments(org_id, paid_at);

CREATE TABLE IF NOT EXISTS attendance (
  id        TEXT PRIMARY KEY,
  org_id    TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  date      TEXT NOT NULL,
  present   INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_att_org ON attendance(org_id, date);

CREATE TABLE IF NOT EXISTS messages (
  id        TEXT PRIMARY KEY,
  org_id    TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  from_user TEXT NOT NULL REFERENCES users(id),
  to_user   TEXT REFERENCES users(id),
  client_id TEXT REFERENCES clients(id) ON DELETE CASCADE,
  type      TEXT NOT NULL DEFAULT 'message' CHECK (type IN ('message','workout_update','nutrition_update','checkin_reminder')),
  body      TEXT NOT NULL,
  channel   TEXT NOT NULL DEFAULT 'inapp',   -- inapp | whatsapp_pending (WhatsApp Business API = future integration)
  read      INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_org ON messages(org_id, created_at);

CREATE TABLE IF NOT EXISTS notifications (
  id        TEXT PRIMARY KEY,
  org_id    TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id TEXT REFERENCES clients(id) ON DELETE CASCADE,
  type      TEXT NOT NULL,
  title     TEXT NOT NULL,
  body      TEXT,
  data_json TEXT,
  dedup_key TEXT,
  read      INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
-- idx_notif_user intentionally NOT created here: same reason as idx_ml_template
-- above -- the read column is also a guarded migration column (init-db.js
-- MIGRATIONS), so this index is created in applySqliteMigrations/
-- applyPgMigrations instead, after the column is guaranteed to exist on
-- databases that predate it.

-- One row per user -- the notification-center toggles surfaced by
-- Settings.jsx's NotificationSettingsCard (routes/notifications.js's
-- GET/PATCH /preferences). Lazily created with defaults on first read,
-- never required to exist for a user who has never opened Settings.
-- Booleans are INTEGER 0/1 (SQLite has no native boolean; every other
-- flag column in this schema follows the same convention).
--
-- MERGE NOTE: two versions of this table met here. org_id is KEPT -- it
-- is the multi-tenant scoping column the rest of this schema relies on,
-- and dropping it would silently remove org isolation from a table that
-- already has rows carrying it. The browser-permission columns from the
-- notification-permissions work are ADDED, because that feature genuinely
-- needs somewhere to record that a user already answered the prompt.
-- Quiet hours stay NOT NULL with defaults rather than nullable: every
-- reader already assumes a value, and existing rows have one.
CREATE TABLE IF NOT EXISTS notification_preferences (
  user_id             TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  org_id              TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  enabled             INTEGER NOT NULL DEFAULT 1,
  workout_reminders   INTEGER NOT NULL DEFAULT 1,
  water_reminders     INTEGER NOT NULL DEFAULT 1,
  water_interval_h    REAL NOT NULL DEFAULT 2,
  nutrition_reminders INTEGER NOT NULL DEFAULT 1,
  daily_summary       INTEGER NOT NULL DEFAULT 1,
  daily_summary_time  TEXT NOT NULL DEFAULT '23:30',
  tomorrow_workout    INTEGER NOT NULL DEFAULT 1,
  rest_day_reminders  INTEGER NOT NULL DEFAULT 0,
  incomplete_workout  INTEGER NOT NULL DEFAULT 1,
  quiet_hours_start   TEXT NOT NULL DEFAULT '23:45',
  quiet_hours_end     TEXT NOT NULL DEFAULT '07:00',
  -- Browser Notification API permission state: 'granted' | 'denied' | 'default'.
  -- Stored so a user who already answered is never re-prompted.
  browser_permission  TEXT NOT NULL DEFAULT 'default',
  -- When the in-app prompt was last shown, so it is not shown on every login.
  prompted_at         TEXT,
  updated_at          TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS events (
  id        TEXT PRIMARY KEY,
  org_id    TEXT REFERENCES organizations(id) ON DELETE CASCADE,
  user_id   TEXT REFERENCES users(id),
  type      TEXT NOT NULL,
  data_json TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_type ON events(type, created_at);

-- AI coach: structured long-term preferences scoped per org + client.
-- NEVER store raw conversation content — only structured keys.
CREATE TABLE IF NOT EXISTS ai_memory (
  id         TEXT PRIMARY KEY,
  org_id     TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  client_id  TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  key        TEXT NOT NULL,              -- e.g. equipment_pref | disliked_exercises | liked_foods | workout_duration | training_time
  value      TEXT NOT NULL,              -- JSON value
  source     TEXT NOT NULL DEFAULT 'ai', -- ai | manual | feedback
  updated_at TEXT NOT NULL,
  UNIQUE (org_id, client_id, key)
);
CREATE INDEX IF NOT EXISTS idx_ai_memory_client ON ai_memory(client_id);

-- Recommendation feedback ("Helpful" / "Not helpful" / "Don't recommend this")
CREATE TABLE IF NOT EXISTS ai_feedback (
  id          TEXT PRIMARY KEY,
  org_id      TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  client_id   TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  feedback    TEXT NOT NULL,             -- helpful | not_helpful | dont_recommend | not_relevant | already_done
  target_type TEXT,                      -- brief | weekly | chat | recommendation
  target_id   TEXT,
  note        TEXT,
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_feedback_client ON ai_feedback(client_id, created_at);

-- Food-AI Tier 4 GLOBAL cache -- one row per canonical dish CONCEPT
-- ("chicken chettinad biryani"), never per user and never per raw query
-- string. NOT org/client-scoped on purpose: a reusable dish estimate is
-- product knowledge, not any one gym's or client's data (contrast with
-- the "foods" table, which IS scoped, for client-owned/gym-owned entries). Rows for
-- personal-possessive queries ("my mom's curry") are never written here --
-- see isPersonalQuery() in backend/src/services/intelligence/foodAICache.js.
CREATE TABLE IF NOT EXISTS ai_food_estimates (
  id                      TEXT PRIMARY KEY,
  canonical_key           TEXT NOT NULL UNIQUE,  -- sorted, noise-stripped word set; see foodAICache.js
  canonical_name          TEXT NOT NULL,          -- display name, title-cased from the first query that created this row
  cuisine                 TEXT,
  component_template_json TEXT NOT NULL DEFAULT '[]', -- AI-proposed {name, estimated_weight_g, ...}[]
  nutrition_json          TEXT NOT NULL DEFAULT '{}', -- deterministic totals computed from component_template + measured DB
  uncertainty_json        TEXT NOT NULL DEFAULT '{}', -- {calories_low, calories_high, ...} -- always present, see foodAI.js
  assumptions_json        TEXT NOT NULL DEFAULT '[]', -- human-readable assumption strings shown to the user
  source                  TEXT NOT NULL DEFAULT 'ai_estimated', -- ai_estimated | ai_estimated_user_adjusted
  ai_provider             TEXT,                    -- which provider produced this (ollama | groq | openai | gemini)
  ai_model                TEXT,
  confidence              TEXT NOT NULL DEFAULT 'low', -- high | medium | low | unreliable -- backend-derived, never AI-chosen; see foodAI.js
  -- The serving this estimate describes ({description, estimated_weight_g},
  -- e.g. "1 plate" / 400) and whether it's a branded/restaurant item. Both
  -- are part of the FRESH response and were originally lost on the cache
  -- round-trip, so a cached estimate rendered and recomputed differently
  -- from an identical fresh one -- see shapeCachedResult in foodAI.js.
  serving_json            TEXT,
  is_branded_or_restaurant INTEGER NOT NULL DEFAULT 0,
  times_used              INTEGER NOT NULL DEFAULT 0,
  user_confirmation_count INTEGER NOT NULL DEFAULT 0,
  created_at              TEXT NOT NULL,
  updated_at              TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_food_estimates_key ON ai_food_estimates(canonical_key);

-- Share Meals: a point-in-time SNAPSHOT of one or more saved foods/meals
-- packaged into one shareable link. Deliberately NOT a live reference to
-- client_meal_templates/foods -- the sender editing or deleting the
-- original afterward must never change what a recipient previews or
-- saves, and the recipient must see exactly what they'll get before
-- saving (never a stale join at view time). id doubles as the token in
-- the public /share/:id URL -- same high-entropy id() generator every
-- other table's PK uses, no separate token column needed.
-- F-12a hardening: expires_at is NULL-able so pre-existing rows (created
-- before this column existed) keep working exactly as before -- an old
-- link doesn't retroactively die the moment this migration runs. Every
-- NEW share created by routes/me.js's POST /share sets a concrete TTL
-- (see SHARE_LINK_TTL_MS there); NULL is legacy-only, never written by
-- current code.
CREATE TABLE IF NOT EXISTS shared_meals (
  id             TEXT PRIMARY KEY,
  org_id         TEXT REFERENCES organizations(id) ON DELETE CASCADE,
  client_id      TEXT REFERENCES clients(id) ON DELETE SET NULL, -- sender; kept NULL-able so a deleted account doesn't break outstanding links
  shared_by_name TEXT,                     -- denormalized sender display name at share time
  items_json     TEXT NOT NULL,            -- JSON array: [{type:'food'|'meal', name, quantity, unit, calories, protein, carbs, fat, components:[{name,quantity,unit,calories,protein,carbs,fat}]|null}]
  created_at     TEXT NOT NULL,
  expires_at     TEXT
);

-- Community feedback on a shared AI food estimate (ai_food_estimates).
-- ONE row per correction event, never an in-place overwrite of the
-- estimate itself -- a single user's edit must never silently become the
-- new global value (see foodFeedback.js). Values are normalized to
-- per-100g at write time so corrections logged at different quantities
-- (100g vs 300g of the same dish) are actually comparable before they're
-- ever aggregated together.
CREATE TABLE IF NOT EXISTS ai_food_feedback (
  id                  TEXT PRIMARY KEY,
  canonical_key       TEXT NOT NULL REFERENCES ai_food_estimates(canonical_key) ON DELETE CASCADE,
  original_calories   REAL, original_protein REAL, original_carbs REAL, original_fat REAL,   -- per 100g, what the AI said at feedback time
  adjusted_calories   REAL, adjusted_protein REAL, adjusted_carbs REAL, adjusted_fat REAL,    -- per 100g, what the user corrected it to
  quantity_g          REAL,                 -- the actual logged amount this feedback came from (context/audit only)
  ai_provider         TEXT,
  ai_model            TEXT,
  -- Kept for anti-abuse (rate-limiting one account flooding feedback for
  -- one dish) -- NEVER joined/exposed when reading feedback for another
  -- user; aggregation reads only the numeric columns above.
  client_id           TEXT REFERENCES clients(id) ON DELETE SET NULL,
  created_at          TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_food_feedback_key ON ai_food_feedback(canonical_key);

-- Durable, cross-instance backing store for foodAI.js's cost-safety
-- mechanisms (rate-limit cooldown + optional daily call budget per
-- provider). These were originally in-process memory only -- correct for
-- a single persistent Node process, but this app runs on Vercel
-- serverless, where every cold start gets fresh memory and concurrent
-- requests can land on entirely separate instances with nothing shared.
-- Without a real backing store, "back off after a 429" and "stop at N
-- calls/day" were unreliable exactly when they mattered most (sustained
-- load). One row per provider name (groq/gemini/openrouter/...).
CREATE TABLE IF NOT EXISTS ai_provider_cost_state (
  provider          TEXT PRIMARY KEY,
  cooldown_until    TEXT,              -- ISO timestamp; NULL or in the past = not on cooldown
  daily_count       INTEGER NOT NULL DEFAULT 0,
  daily_count_date  TEXT,              -- UTC date key (YYYY-MM-DD) daily_count applies to; a new day resets it
  updated_at        TEXT NOT NULL
);

-- ============================================================
-- GYM COMMUNITY — opt-in participation, leaderboards, workout sharing
-- ============================================================

-- Per-client opt-in to gym community (privacy-first: default OFF)
CREATE TABLE IF NOT EXISTS community_members (
  client_id   TEXT PRIMARY KEY REFERENCES clients(id) ON DELETE CASCADE,
  org_id      TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  enabled     INTEGER NOT NULL DEFAULT 0,
  -- Who may see MY personal records. 'everyone' is the default because it
  -- is what every member who opted in before this column existed had
  -- already agreed to -- defaulting to 'followers' would silently hide
  -- activity people had chosen to share.
  pr_visibility TEXT NOT NULL DEFAULT 'everyone'
                CHECK (pr_visibility IN ('everyone','followers','nobody')),
  -- Whose records I want in MY feed. Separate from the above on purpose:
  -- how much you broadcast and how much you consume are different
  -- decisions, and tying them together forces people who want a quiet
  -- feed to also go quiet themselves.
  feed_scope    TEXT NOT NULL DEFAULT 'all'
                CHECK (feed_scope IN ('all','following')),
  updated_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_community_members_org ON community_members(org_id, enabled);

-- Workout shares visible within a gym's community feed
CREATE TABLE IF NOT EXISTS community_workout_shares (
  id           TEXT PRIMARY KEY,
  org_id       TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  client_id    TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  workout_id   TEXT NOT NULL REFERENCES workouts(id) ON DELETE CASCADE,
  workout_name TEXT NOT NULL,
  payload      TEXT NOT NULL,
  -- Audience chosen AT THE MOMENT OF SHARING, and stored on the share
  -- rather than read from the member's current setting. A share is a
  -- decision about one session: someone who later goes followers-only
  -- should not have last month's public posts retroactively withdrawn,
  -- and someone who opens up should not have old private ones exposed.
  visibility   TEXT NOT NULL DEFAULT 'everyone'
               CHECK (visibility IN ('everyone','followers')),
  created_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cws_org_feed ON community_workout_shares(org_id, created_at);
CREATE INDEX IF NOT EXISTS idx_cws_client ON community_workout_shares(client_id);

-- ============================================================
-- COMMUNITY SOCIAL LAYER — reactions, comments, challenges
--
-- Reactions and comments attach to a (target_type, target_id) PAIR rather
-- than to a share id. A community event is not always a share: a personal
-- record is a first-class thing to celebrate and lives in
-- personal_records, with no share row to hang a foreign key from. The
-- pair keeps one reaction table serving every event kind, and leaves room
-- for future kinds without a migration per kind.
--
-- The cost of that flexibility is that no FK can enforce the target
-- exists, so readers MUST join to the real target table and drop
-- orphans -- a reaction whose workout was deleted must vanish from the
-- feed rather than render against nothing.
-- ============================================================
CREATE TABLE IF NOT EXISTS community_reactions (
  id          TEXT PRIMARY KEY,
  org_id      TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL,          -- share | pr
  target_id   TEXT NOT NULL,
  client_id   TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  emoji       TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  -- One member, one of each reaction, per target. Tapping twice removes
  -- rather than stacking -- without this a held button writes a hundred
  -- rows and the count becomes a measure of impatience.
  UNIQUE (target_type, target_id, client_id, emoji)
);
CREATE INDEX IF NOT EXISTS idx_cr_target ON community_reactions(target_type, target_id);
CREATE INDEX IF NOT EXISTS idx_cr_org ON community_reactions(org_id, created_at);

CREATE TABLE IF NOT EXISTS community_comments (
  id          TEXT PRIMARY KEY,
  org_id      TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL,
  target_id   TEXT NOT NULL,
  client_id   TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  body        TEXT NOT NULL,
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cc_target ON community_comments(target_type, target_id, created_at);

-- A challenge stores only its DEFINITION. Progress is computed at read
-- time from workouts/personal_records, never written here: a stored
-- counter is a second source of truth that silently drifts the first time
-- a workout is edited or deleted, and "do not fake challenge progress"
-- means the number has to be derived from the same rows the leaderboard
-- reads. metric names which existing measure to run, so a challenge can
-- never be created for something the backend cannot actually count.
CREATE TABLE IF NOT EXISTS community_challenges (
  id          TEXT PRIMARY KEY,
  org_id      TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  description TEXT,
  metric      TEXT NOT NULL CHECK (metric IN ('workouts','volume','prs')),
  goal        REAL NOT NULL,
  scope       TEXT NOT NULL DEFAULT 'member' CHECK (scope IN ('member','community')),
  start_date  TEXT NOT NULL,
  end_date    TEXT NOT NULL,
  created_by  TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chal_org ON community_challenges(org_id, start_date, end_date);

-- ============================================================
-- COMMUNITY FOLLOWS — a directed "I want to see this person"
-- edge, not a mutual friendship.
--
-- Directed on purpose. Mutual friendship needs an invitation, an accept,
-- and a rejection path, and it makes the quiet member who never accepts
-- anything invisible. Following is one tap, needs no permission from the
-- other side for a PUBLIC profile, and matches what the feature is
-- actually for: choosing whose activity fills your feed.
--
-- The pair is the primary key, so following twice is a no-op rather than
-- a duplicate row inflating someone's follower count.
-- ============================================================
CREATE TABLE IF NOT EXISTS community_follows (
  follower_id  TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  following_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  org_id       TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  created_at   TEXT NOT NULL,
  PRIMARY KEY (follower_id, following_id)
);
CREATE INDEX IF NOT EXISTS idx_cf_follower ON community_follows(follower_id);
CREATE INDEX IF NOT EXISTS idx_cf_following ON community_follows(following_id);

-- ============================================================
-- FRIEND COMMUNITIES — private, invite-only, cross-gym.
--
-- TWO MEMBERSHIP MODELS, ONE ANALYTICS ENGINE. A gym community is
-- implicit: it IS the organisation, and membership is the per-client
-- opt-in row in community_members above. A friend community is an
-- explicit entity whose members can come from any gym, from several
-- gyms, or from no gym at all. services/communityScope.js is the one
-- place that difference is expressed; every count, streak and board
-- runs the same SQL against either scope.
--
-- WHY NOT REUSE THE GYM TABLES. community_workout_shares, _reactions,
-- _comments and _challenges all carry a NOT NULL org_id and org-keyed
-- RLS. A row in "Beast Squad" has no single tenant -- its members
-- belong to three different gyms -- so it has no honest org_id to
-- write. Forcing one would also make every existing gym query
-- (WHERE org_id = ?) pick up friend-only shares from that gym's
-- members, which is precisely the "shared somewhere I did not choose"
-- failure this feature must never have.
--
-- NO org_id ON ANY OF THESE TABLES, deliberately: they are scoped by
-- community_id, and access is decided by an ACTIVE membership row,
-- checked server-side on every read and write (see
-- services/friendCommunities/). rls.sql lists them as intentionally
-- outside the org-keyed policy set.
-- ============================================================

-- type is explicit rather than implied by which table a row lives in, so
-- a future kind (public, team) extends the CHECK instead of inventing a
-- third membership model. Only 'friend' exists today.
CREATE TABLE IF NOT EXISTS communities (
  id           TEXT PRIMARY KEY,
  type         TEXT NOT NULL DEFAULT 'friend' CHECK (type IN ('friend')),
  name         TEXT NOT NULL,
  description  TEXT,
  -- Visual identity: a palette key (resolved to theme tokens on the
  -- client, so it is legible in both light and dark) and an optional
  -- short mark. No image upload -- initials on the palette are the
  -- default identity and need no storage.
  theme        TEXT NOT NULL DEFAULT 'ember',
  mark         TEXT,
  privacy      TEXT NOT NULL DEFAULT 'private' CHECK (privacy IN ('private')),
  -- Historical only. OWNERSHIP lives in community_memberships.role, so a
  -- deleted creator account can never orphan or silently delete a
  -- community other people train in.
  created_by   TEXT REFERENCES clients(id) ON DELETE SET NULL,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);

-- One row per (community, client), ever. Leaving or being removed flips
-- status rather than deleting the row, which is what lets a removal stick:
-- a removed member cannot walk back in with an invite code, only through a
-- fresh direct invite from an owner or admin.
CREATE TABLE IF NOT EXISTS community_memberships (
  id            TEXT PRIMARY KEY,
  community_id  TEXT NOT NULL REFERENCES communities(id) ON DELETE CASCADE,
  client_id     TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  role          TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner','admin','member')),
  status        TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','left','removed')),
  -- Per-community sharing, disclosed at the moment of joining.
  --   share_stats  workout count, active days, volume, streak and PR COUNT
  --                on this community's boards and totals. Off = still a
  --                member, but contributes to no number and no board.
  --   show_gym     the member's gym name beside their name. Off by
  --                default: a gym relationship is not the group's business
  --                unless the member says so.
  -- Individual workouts and PR details are never covered by either flag;
  -- they reach a community only through an explicit share.
  share_stats   INTEGER NOT NULL DEFAULT 1,
  show_gym      INTEGER NOT NULL DEFAULT 0,
  muted         INTEGER NOT NULL DEFAULT 0,
  joined_at     TEXT NOT NULL,
  left_at       TEXT,
  updated_at    TEXT NOT NULL,
  UNIQUE (community_id, client_id)
);
-- "My communities". Lookups by community (member lists, the scope join on
-- (community_id, client_id)) are served by the UNIQUE index above.
CREATE INDEX IF NOT EXISTS idx_cmship_client ON community_memberships(client_id, status);

-- Two kinds of invitation share one lifecycle:
--   direct  addressed to one existing client; accepted or declined by them
--   code    a shareable code (and the link/QR that carries it), reusable up
--           to max_uses before expires_at, revocable at any time
-- A code is stored only as an HMAC (see friendCommunities/invites.js): the
-- raw code exists in exactly one response, the one that created it, so a
-- database read alone can never produce a working invitation.
CREATE TABLE IF NOT EXISTS community_invites (
  id                 TEXT PRIMARY KEY,
  community_id       TEXT NOT NULL REFERENCES communities(id) ON DELETE CASCADE,
  kind               TEXT NOT NULL CHECK (kind IN ('direct','code')),
  created_by         TEXT REFERENCES clients(id) ON DELETE SET NULL,
  invitee_client_id  TEXT REFERENCES clients(id) ON DELETE CASCADE,
  code_hash          TEXT UNIQUE,
  status             TEXT NOT NULL DEFAULT 'pending'
                     CHECK (status IN ('pending','accepted','declined','revoked','expired')),
  max_uses           INTEGER,
  use_count          INTEGER NOT NULL DEFAULT 0,
  expires_at         TEXT NOT NULL,
  created_at         TEXT NOT NULL,
  responded_at       TEXT
);
CREATE INDEX IF NOT EXISTS idx_cinv_community ON community_invites(community_id, kind, status);
CREATE INDEX IF NOT EXISTS idx_cinv_invitee ON community_invites(invitee_client_id, status);
-- At most one OPEN direct invite per person per community, enforced by the
-- database rather than a read-then-insert that two taps can race past.
CREATE UNIQUE INDEX IF NOT EXISTS idx_cinv_direct_pending
  ON community_invites(community_id, invitee_client_id)
  WHERE kind = 'direct' AND status = 'pending';

-- The normalized event stream a friend community's feed reads. Every row
-- is either an explicit share (type workout | pr) or a fact the member
-- consented to by acting (joined). payload is a SERVER-BUILT snapshot --
-- the client submits a workout id and a choice, never numbers.
--
-- type has no CHECK on purpose: the service owns the allow-list, so a new
-- kind (challenge_completed, streak) needs no table rebuild on SQLite.
-- dedupe_key makes sharing idempotent: the same workout shared twice into
-- the same community is one event, not two.
CREATE TABLE IF NOT EXISTS community_events (
  id            TEXT PRIMARY KEY,
  community_id  TEXT NOT NULL REFERENCES communities(id) ON DELETE CASCADE,
  client_id     TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  type          TEXT NOT NULL,
  -- A deleted workout takes its shares with it, exactly as
  -- community_workout_shares does: the feed must not keep celebrating a
  -- session that no longer exists.
  workout_id    TEXT REFERENCES workouts(id) ON DELETE CASCADE,
  dedupe_key    TEXT NOT NULL,
  payload       TEXT NOT NULL DEFAULT '{}',
  created_at    TEXT NOT NULL,
  UNIQUE (community_id, dedupe_key)
);
-- Keyset pagination: WHERE community_id = ? AND (created_at, id) < cursor
-- ORDER BY created_at DESC, id DESC.
CREATE INDEX IF NOT EXISTS idx_cevents_feed ON community_events(community_id, created_at, id);
-- Serves the ON DELETE CASCADE from workouts, which would otherwise scan
-- every community's events for each deleted workout.
CREATE INDEX IF NOT EXISTS idx_cevents_workout ON community_events(workout_id);

-- Reactions and comments hang off a REAL foreign key here, unlike the gym
-- tables' (target_type, target_id) pair: every friend-community target is
-- a community_events row, so deleting an event removes its reactions and
-- comments with it and no reader has to filter orphans.
CREATE TABLE IF NOT EXISTS community_event_reactions (
  id          TEXT PRIMARY KEY,
  event_id    TEXT NOT NULL REFERENCES community_events(id) ON DELETE CASCADE,
  client_id   TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  emoji       TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  UNIQUE (event_id, client_id, emoji)
);

CREATE TABLE IF NOT EXISTS community_event_comments (
  id          TEXT PRIMARY KEY,
  event_id    TEXT NOT NULL REFERENCES community_events(id) ON DELETE CASCADE,
  client_id   TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  body        TEXT NOT NULL,
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cecomments_event ON community_event_comments(event_id, created_at);

-- Same definition-only rule as community_challenges above: progress is
-- computed at read time from workouts / exercise_set_logs /
-- personal_records through the shared challenge engine, never stored.
-- Named _group_ because community_challenges is the org-scoped gym table.
-- active_days is the consistency measure ("train 4 days this week").
CREATE TABLE IF NOT EXISTS community_group_challenges (
  id            TEXT PRIMARY KEY,
  community_id  TEXT NOT NULL REFERENCES communities(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  description   TEXT,
  metric        TEXT NOT NULL CHECK (metric IN ('workouts','volume','prs','active_days')),
  goal          REAL NOT NULL,
  scope         TEXT NOT NULL DEFAULT 'member' CHECK (scope IN ('member','community')),
  start_date    TEXT NOT NULL,
  end_date      TEXT NOT NULL,
  created_by    TEXT REFERENCES clients(id) ON DELETE SET NULL,
  created_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cgchal_community ON community_group_challenges(community_id, end_date);

-- ============================================================
-- TRAINER ATTENDANCE — a staff work record, NOT a client check-in.
--
-- These are three different things and the product keeps them apart:
--
--   attendance / attendance_events   a CLIENT visited the gym
--   workouts                         somebody trained
--   trainer_attendance (here)        a STAFF MEMBER was at work
--
-- A trainer can be at work with no client sessions booked, and can coach
-- a session without that being their shift. So trainer attendance is
-- never INFERRED from a client session or from a logged workout -- it is
-- always an explicit act (a check-in, a QR scan, or an owner entry), and
-- the 'source' column records which.
--
-- EXPECTED vs ACTUAL is the whole point. scheduled_start/end are copied
-- onto the row AT CHECK-IN rather than joined from trainer_shifts at read
-- time: a shift edited in March must not retroactively make February's
-- attendance late. The row is the historical fact.
-- ============================================================
CREATE TABLE IF NOT EXISTS trainer_attendance (
  id              TEXT PRIMARY KEY,
  org_id          TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  -- trainers are keyed by user_id (see the trainers table), so this is a
  -- user id, not a separate trainer id.
  trainer_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  date            TEXT NOT NULL,                 -- YYYY-MM-DD in the GYM's timezone
  scheduled_start TEXT,                          -- HH:MM, snapshot of the shift
  scheduled_end   TEXT,
  check_in        TEXT,                          -- UTC ISO
  check_out       TEXT,                          -- UTC ISO
  status          TEXT NOT NULL DEFAULT 'PRESENT'
                  CHECK (status IN ('PRESENT','LATE','ABSENT','LEAVE','OFF_DAY','MISSING_CHECKOUT')),
  -- How this record came to exist. An owner reviewing a surprising row
  -- needs to know whether the trainer stood at the gym door or whether
  -- somebody typed it in afterwards.
  source          TEXT NOT NULL DEFAULT 'TRAINER_SELF'
                  CHECK (source IN ('TRAINER_SELF','GYM_QR','OWNER_MANUAL','CORRECTION')),
  late_minutes    INTEGER NOT NULL DEFAULT 0,
  worked_minutes  INTEGER,
  -- A correction is a REQUEST against an existing day, not a second row:
  -- two rows for one trainer-day is how a day ends up counted twice.
  correction_status TEXT CHECK (correction_status IN ('PENDING','APPROVED','REJECTED')),
  correction_reason TEXT,
  correction_check_in  TEXT,                     -- what the trainer is asking for
  correction_check_out TEXT,
  note            TEXT,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  -- One record per trainer per day per gym. A trainer working two gyms
  -- has two independent rows, and neither gym sees the other's.
  UNIQUE (org_id, trainer_id, date)
);
CREATE INDEX IF NOT EXISTS idx_tatt_org_date ON trainer_attendance(org_id, date);
CREATE INDEX IF NOT EXISTS idx_tatt_trainer ON trainer_attendance(trainer_id, date);

-- A trainer's expected working pattern. Optional: a gym that does not run
-- formal shifts simply has no rows here, and attendance still records
-- real hours -- it just never computes "late" or "absent", because
-- without an expectation neither word means anything.
CREATE TABLE IF NOT EXISTS trainer_shifts (
  id          TEXT PRIMARY KEY,
  org_id      TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  trainer_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day_of_week INTEGER NOT NULL CHECK (day_of_week BETWEEN 0 AND 6),  -- 0=Sunday
  start_time  TEXT NOT NULL,                     -- HH:MM, gym-local
  end_time    TEXT NOT NULL,
  active      INTEGER NOT NULL DEFAULT 1,
  created_at  TEXT NOT NULL,
  UNIQUE (org_id, trainer_id, day_of_week)
);
CREATE INDEX IF NOT EXISTS idx_tshift_trainer ON trainer_shifts(trainer_id, active);

-- Every change to an attendance row, kept forever. Attendance is a record
-- of what happened; silently editing it destroys the only evidence of
-- what it said before. admin_audit_logs is the PLATFORM admin's log and
-- is scoped to that console -- this is the gym's own, so an owner can see
-- their own corrections without being a platform admin.
CREATE TABLE IF NOT EXISTS trainer_attendance_audit (
  id            TEXT PRIMARY KEY,
  org_id        TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  attendance_id TEXT NOT NULL,
  actor_id      TEXT REFERENCES users(id) ON DELETE SET NULL,
  action        TEXT NOT NULL,                   -- CHECK_IN | CHECK_OUT | OWNER_EDIT | CORRECTION_REQUESTED | ...
  before_json   TEXT,
  after_json    TEXT,
  reason        TEXT,
  created_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tatt_audit ON trainer_attendance_audit(attendance_id, created_at);

-- ============================================================
-- WORKOUT SHARING — cross-account shareable workout link
-- Analogous to shared_meals: an immutable snapshot of a workout and its
-- exercises, packaged into one shareable link. The sender's original
-- workout is never referenced after snapshot creation — edits or
-- deletions to the source workout never change what a recipient sees.
-- id doubles as the token in the public /workout-share/:id URL.
-- ============================================================
-- F-12a hardening: same expires_at convention as shared_meals above --
-- NULL-able for legacy rows, always set by current code.
CREATE TABLE IF NOT EXISTS shared_workouts (
  id             TEXT PRIMARY KEY,
  org_id         TEXT REFERENCES organizations(id) ON DELETE CASCADE,
  client_id      TEXT REFERENCES clients(id) ON DELETE SET NULL, -- sender; NULL-able so a deleted account doesn't break outstanding links
  shared_by_name TEXT,                     -- denormalized sender display name at share time
  workout_name   TEXT NOT NULL,
  payload_json   TEXT NOT NULL,            -- JSON: { type: 'workout', name, notes, exercises: [{exercise_id, name, sets, reps, weight, rest_sec, tempo, notes, position}] }
  created_at     TEXT NOT NULL,
  expires_at     TEXT
);
CREATE INDEX IF NOT EXISTS idx_shared_workouts_id ON shared_workouts(id);

-- In-app shares: a workout or meal snapshot (shared_workouts /
-- shared_meals, the same snapshots a link uses) sent straight to one
-- person. The recipient gets a popup and a bell notification and either
-- adds it (today / saved / chosen days, or to their meals) or dismisses
-- it. Recipients are limited to people the sender can already see in the
-- app (services/sharing.js shareAudience). Org columns are named for who
-- they belong to: a friend community spans gyms, so sender and recipient
-- can be in different organizations.
CREATE TABLE IF NOT EXISTS app_shares (
  id                  TEXT PRIMARY KEY,
  kind                TEXT NOT NULL CHECK (kind IN ('workout','meal')),
  snapshot_id         TEXT NOT NULL,            -- shared_workouts.id or shared_meals.id
  title               TEXT NOT NULL,
  message             TEXT,
  sender_client_id    TEXT REFERENCES clients(id) ON DELETE SET NULL,
  sender_name         TEXT,
  sender_org_id       TEXT REFERENCES organizations(id) ON DELETE SET NULL,
  recipient_client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  recipient_org_id    TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  status              TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','dismissed')),
  outcome             TEXT,                     -- what the recipient did: today | planner | days | meal
  created_at          TEXT NOT NULL,
  acted_at            TEXT
);
CREATE INDEX IF NOT EXISTS idx_app_shares_recipient ON app_shares(recipient_client_id, status, created_at);
CREATE INDEX IF NOT EXISTS idx_app_shares_sender ON app_shares(sender_client_id, created_at);

-- ============================================================
-- SK OS ENTERPRISE — gym-owner SaaS billing, QR enrollment, payments
-- ============================================================
-- NAMING, so this never collides with the EXISTING client-facing
-- billing system (packages/subscriptions/payments above, which is the
-- GYM billing its OWN members and is reused as-is for that purpose --
-- see membership_plans note below):
--   sk_*      = SK OS's OWN product catalog (what SK OS sells to a gym)
--   org_*     = one organization's purchase/state against that catalog
--   payment_* = the generic, gateway-agnostic payment engine, shared by
--               BOTH gym-package purchases (org billing) and client
--               membership purchases (member billing) via subject_type
--
-- The existing packages table (org_id, name, amount, currency,
-- period_days) is REUSED AS-IS as "membership_plans" -- it already IS a
-- gym's own client-membership-plan catalog; no new table for that.
-- The existing subscriptions table (org_id, client_id, package_id,
-- ...) is REUSED AS-IS as "client_memberships" for the same reason.
-- Neither is touched by anything below.
-- ============================================================

-- SK OS's own package tiers (75/100/200 clients, etc.) -- admin-
-- configurable, versioned. A gym's org_subscription always references
-- the EXACT version it purchased (see org_subscriptions.package_id),
-- so an admin changing "current" pricing never retroactively rewrites
-- what an existing gym already agreed to pay -- new purchases pick up
-- whichever row currently has effective_until IS NULL for that name.
CREATE TABLE IF NOT EXISTS sk_packages (
  id              TEXT PRIMARY KEY,
  name            TEXT NOT NULL,               -- "75 Clients", "100 Clients", "200 Clients"
  client_capacity INTEGER NOT NULL,
  price           REAL NOT NULL,
  currency        TEXT NOT NULL DEFAULT 'INR',
  duration_days   INTEGER NOT NULL DEFAULT 365,
  version         INTEGER NOT NULL DEFAULT 1,
  status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
  effective_from  TEXT NOT NULL,
  effective_until TEXT,                        -- NULL = this is the current version of name
  created_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sk_packages_current ON sk_packages(name, effective_until);

-- Additional-client-above-base-tier pricing, ALSO versioned the same
-- way, and ALSO never retroactive (org_capacity_purchases locks in the
-- rate actually charged at purchase time, same pattern as above).
CREATE TABLE IF NOT EXISTS sk_pricing_rules (
  id                      TEXT PRIMARY KEY,
  base_package_id         TEXT NOT NULL REFERENCES sk_packages(id),
  additional_client_rate  REAL NOT NULL,       -- price per client above base_package's own capacity
  max_capacity            INTEGER NOT NULL,    -- this rule applies for custom capacity up to (and including) this ceiling
  version                 INTEGER NOT NULL DEFAULT 1,
  status                  TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
  effective_from          TEXT NOT NULL,
  effective_until         TEXT,
  created_at              TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sk_pricing_rules_current ON sk_pricing_rules(base_package_id, effective_until);

-- Post-purchase "buy more capacity" add-on packs (+10/+25/+50 clients).
-- Deliberately separate from sk_packages: an add-on extends an EXISTING
-- org_subscription's capacity, it never stands alone as a base tier.
CREATE TABLE IF NOT EXISTS sk_capacity_addons (
  id            TEXT PRIMARY KEY,
  increment     INTEGER NOT NULL,
  price         REAL NOT NULL,
  currency      TEXT NOT NULL DEFAULT 'INR',
  version       INTEGER NOT NULL DEFAULT 1,
  status        TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
  effective_from TEXT NOT NULL,
  effective_until TEXT,
  created_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sk_addons_current ON sk_capacity_addons(increment, effective_until);

-- One row per organization: SK OS's own subscription state for that
-- gym (SETUP -> PAYMENT_PENDING -> ACTIVE -> ...). Kept OFF the
-- organizations table itself (rather than adding a status column
-- there) because this is a 1:1 extension with its own lifecycle
-- timestamps and FKs -- see org_status view below for the single
-- column callers actually want most often.
CREATE TABLE IF NOT EXISTS org_billing_state (
  org_id     TEXT PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  status     TEXT NOT NULL DEFAULT 'SETUP' CHECK (status IN ('SETUP','PAYMENT_PENDING','ACTIVE','SUSPENDED','EXPIRED','CANCELLED')),
  -- Client-capacity slots claimed by an IN-FLIGHT client join (token
  -- consumed, payment_order created, outcome not yet known) -- see
  -- subscriptionLifecycle.js's reserveCapacitySlot/releaseCapacitySlot.
  -- Two joins racing for the same last slot must not both succeed;
  -- reserved_slots is the atomic guard that makes that a single
  -- conditional UPDATE instead of a check-then-act race. Released back
  -- to 0 the moment the order resolves either way (success: the slot
  -- becomes a real clients-table row instead; failure: the slot returns to
  -- the pool for a future join).
  reserved_slots INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

-- The gym's OWN purchased SaaS subscription(s) -- one row per purchase/
-- renewal/upgrade, so history is never overwritten. "Current" = the
-- most recent row for this org_id ordered by created_at desc.
CREATE TABLE IF NOT EXISTS org_subscriptions (
  id              TEXT PRIMARY KEY,
  org_id          TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  package_id      TEXT NOT NULL REFERENCES sk_packages(id),   -- exact version purchased -- see sk_packages comment
  client_capacity INTEGER NOT NULL,     -- TOTAL purchased capacity (base + any custom/addon at purchase time)
  price           REAL NOT NULL,        -- what was actually agreed/paid -- locked, independent of later price changes
  currency        TEXT NOT NULL DEFAULT 'INR',
  status          TEXT NOT NULL DEFAULT 'PENDING_PAYMENT' CHECK (status IN ('PENDING_PAYMENT','ACTIVE','EXPIRED','CANCELLED','SUPERSEDED')),
  start_date      TEXT,
  end_date        TEXT,
  payment_order_id TEXT,                -- FK to payment_orders once payment starts (nullable: set at order-creation time)
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_org_subs_org ON org_subscriptions(org_id, created_at);

-- Capacity add-on purchases against an existing org_subscription.
-- TOTAL PURCHASED CAPACITY for an org at any moment = its current
-- org_subscription.client_capacity + SUM of org_capacity_purchases
-- rows against that subscription (see enrollment.js's capacity view).
CREATE TABLE IF NOT EXISTS org_capacity_purchases (
  id              TEXT PRIMARY KEY,
  org_id          TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  subscription_id TEXT NOT NULL REFERENCES org_subscriptions(id) ON DELETE CASCADE,
  addon_id        TEXT REFERENCES sk_capacity_addons(id),
  increment       INTEGER NOT NULL,
  price           REAL NOT NULL,
  currency        TEXT NOT NULL DEFAULT 'INR',
  payment_order_id TEXT,
  created_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_org_capacity_purchases ON org_capacity_purchases(subscription_id);

-- Structured gym-onboarding-wizard answers (one row per org) -- explicit
-- typed columns, not a JSON blob, so future analytics can query them
-- directly ("how many gyms use RFID access control" etc.)
CREATE TABLE IF NOT EXISTS gym_onboarding (
  org_id                    TEXT PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  gym_type                  TEXT,     -- commercial | studio | crossfit | personal_training | sports_academy | other
  gym_type_other            TEXT,
  client_count_range        TEXT,     -- 0-25 | 26-50 | 51-75 | 76-100 | 101-200 | 201-500 | 500+
  trainer_count             INTEGER,
  branch_count              INTEGER,
  access_fingerprint        INTEGER NOT NULL DEFAULT 0,
  access_face                INTEGER NOT NULL DEFAULT 0,
  access_rfid                 INTEGER NOT NULL DEFAULT 0,
  access_qr                    INTEGER NOT NULL DEFAULT 0,
  access_manual                 INTEGER NOT NULL DEFAULT 0,
  access_none                    INTEGER NOT NULL DEFAULT 0,
  wants_access_integration        INTEGER NOT NULL DEFAULT 0,
  billing_cycle              TEXT,    -- monthly | quarterly | half_yearly | yearly | mixed
  offers_personal_training   INTEGER NOT NULL DEFAULT 0,
  offers_group_classes       INTEGER NOT NULL DEFAULT 0,
  offers_membership_plans    INTEGER NOT NULL DEFAULT 0,
  offers_nutrition_plans     INTEGER NOT NULL DEFAULT 0,
  offers_workout_plans       INTEGER NOT NULL DEFAULT 0,
  offers_other               TEXT,
  uses_other_software        INTEGER NOT NULL DEFAULT 0,
  other_software_name        TEXT,
  improvement_notes          TEXT,
  active_clients_estimate    INTEGER,
  avg_membership_price       REAL,
  expected_sk_os_users       INTEGER,
  preferred_contact_method   TEXT,
  completed_at               TEXT,
  created_at                 TEXT NOT NULL,
  updated_at                 TEXT NOT NULL
);

-- Cryptographically-signed, single-use QR enrollment tokens -- for BOTH
-- client and trainer onboarding. The QR image itself encodes a signed,
-- short-lived token (see services/enrollmentToken.js); NOTHING sensitive
-- (gym id, role, price) is trusted from the QR at scan time -- every one
-- of those is re-resolved server-side from this row via token_hash.
-- The raw token is NEVER stored, only its sha256 hash, so a DB read
-- alone can never reconstruct a valid, still-usable QR.
CREATE TABLE IF NOT EXISTS enrollment_tokens (
  id                  TEXT PRIMARY KEY,
  org_id              TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  created_by          TEXT NOT NULL REFERENCES users(id),
  purpose             TEXT NOT NULL CHECK (purpose IN ('CLIENT','TRAINER')),
  token_hash          TEXT NOT NULL UNIQUE,
  membership_plan_id  TEXT REFERENCES packages(id),   -- CLIENT purpose only; which membership offer this QR enrolls into
  status              TEXT NOT NULL DEFAULT 'AVAILABLE' CHECK (status IN ('AVAILABLE','CONSUMED','EXPIRED','REVOKED')),
  expires_at          TEXT NOT NULL,
  consumed_by         TEXT REFERENCES users(id),
  consumed_at         TEXT,
  revoked_at          TEXT,
  created_at          TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_enrollment_tokens_org ON enrollment_tokens(org_id, purpose, status);

-- F-10: email verification + password reset. Same bearer-secret shape as
-- enrollment_tokens above (opaque random secret, only its SHA-256 hash
-- stored, single-use via an atomic conditional UPDATE, expiring) -- see
-- services/accountTokens.js for the shared issue/verify/consume logic
-- both features run through. user_id-scoped, not org_id-scoped: this is
-- an account-security artifact, not tenant data, so it deliberately sits
-- outside rls.sql's org-isolation policies the same way organizations
-- itself does.
CREATE TABLE IF NOT EXISTS account_tokens (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose     TEXT NOT NULL CHECK (purpose IN ('EMAIL_VERIFY','PASSWORD_RESET')),
  token_hash  TEXT NOT NULL UNIQUE,
  status      TEXT NOT NULL DEFAULT 'AVAILABLE' CHECK (status IN ('AVAILABLE','CONSUMED','EXPIRED')),
  expires_at  TEXT NOT NULL,
  consumed_at TEXT,
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_account_tokens_user ON account_tokens(user_id, purpose, status);

-- Generic payment engine -- shared by gym-package purchases (SK OS
-- billing the org) and client-membership purchases (member billing the
-- gym) via subject_type/subject_id, so the SAME idempotent
-- order->transaction->webhook machinery backs both instead of two
-- parallel implementations. Amount/currency are ALWAYS resolved
-- server-side from the subject at order-creation time -- see
-- services/payments/paymentOrders.js -- never trusted from the client.
CREATE TABLE IF NOT EXISTS payment_orders (
  id             TEXT PRIMARY KEY,
  subject_type   TEXT NOT NULL CHECK (subject_type IN ('ORG_PACKAGE','ORG_CAPACITY_ADDON','CLIENT_MEMBERSHIP')),
  subject_id     TEXT,               -- org_subscriptions.id | org_capacity_purchases.id (pre-row) | enrollment_tokens.id, depending on subject_type
  org_id         TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  client_id      TEXT REFERENCES clients(id) ON DELETE SET NULL,   -- set only for CLIENT_MEMBERSHIP
  amount         REAL NOT NULL,
  currency       TEXT NOT NULL DEFAULT 'INR',
  provider       TEXT NOT NULL DEFAULT 'mock',    -- mock | razorpay
  provider_order_id TEXT,            -- the gateway's own order id, once created there
  status         TEXT NOT NULL DEFAULT 'CREATED' CHECK (status IN ('CREATED','PENDING','PROCESSING','SUCCESS','FAILED','CANCELLED','EXPIRED','REFUNDED','PARTIALLY_REFUNDED','DISPUTED')),
  idempotency_key TEXT UNIQUE,       -- caller-supplied, prevents double order-creation on a client retry
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_payment_orders_org ON payment_orders(org_id, created_at);
CREATE INDEX IF NOT EXISTS idx_payment_orders_subject ON payment_orders(subject_type, subject_id);

-- One verified (or failed/refunded) attempt against a payment_order.
-- An order can have more than one transaction row (a failed attempt
-- followed by a successful retry) -- the order's OWN status reflects
-- the latest authoritative outcome.
CREATE TABLE IF NOT EXISTS payment_transactions (
  id                TEXT PRIMARY KEY,
  order_id          TEXT NOT NULL REFERENCES payment_orders(id) ON DELETE CASCADE,
  provider           TEXT NOT NULL,
  provider_payment_id TEXT,          -- the gateway's own payment/transaction id
  amount            REAL NOT NULL,
  currency          TEXT NOT NULL DEFAULT 'INR',
  status            TEXT NOT NULL CHECK (status IN ('CREATED','PENDING','PROCESSING','SUCCESS','FAILED','CANCELLED','EXPIRED','REFUNDED','PARTIALLY_REFUNDED','DISPUTED')),
  failure_reason    TEXT,
  verified_at       TEXT,            -- set only once server-side signature/amount/currency verification passes
  created_at        TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_payment_txns_order ON payment_transactions(order_id);

-- Raw webhook/callback event log -- idempotency + reconciliation source
-- of truth. provider_event_id is UNIQUE so the exact same webhook
-- delivered twice (every provider's own docs warn this happens) can
-- only ever be processed once; a duplicate delivery is detected here
-- and short-circuited BEFORE it can create a second transaction/
-- membership.
CREATE TABLE IF NOT EXISTS payment_events (
  id                TEXT PRIMARY KEY,
  provider          TEXT NOT NULL,
  provider_event_id TEXT NOT NULL,
  event_type        TEXT NOT NULL,    -- payment.created | payment.pending | payment.success | payment.failed | payment.refunded | payment.disputed
  order_id          TEXT REFERENCES payment_orders(id) ON DELETE SET NULL,
  payload_json      TEXT NOT NULL,    -- the verified webhook body, for reconciliation/audit -- never raw card/UPI data (the provider never sends that)
  processed_at      TEXT,             -- NULL until successfully handled; a crash mid-handling leaves this NULL so a retry is safe
  created_at        TEXT NOT NULL,
  UNIQUE (provider, provider_event_id)
);
CREATE INDEX IF NOT EXISTS idx_payment_events_order ON payment_events(order_id);

-- Invoice/receipt metadata (the PDF itself is generated on demand from
-- these fields, never stored as a blob in the DB).
CREATE TABLE IF NOT EXISTS invoices (
  id             TEXT PRIMARY KEY,
  invoice_number TEXT NOT NULL UNIQUE,
  order_id       TEXT NOT NULL REFERENCES payment_orders(id) ON DELETE CASCADE,
  org_id         TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  subject_type   TEXT NOT NULL,
  amount         REAL NOT NULL,
  currency       TEXT NOT NULL DEFAULT 'INR',
  tax_amount     REAL NOT NULL DEFAULT 0,
  status         TEXT NOT NULL DEFAULT 'ISSUED' CHECK (status IN ('ISSUED','VOID')),
  issued_at      TEXT NOT NULL,
  created_at     TEXT NOT NULL,
  -- Set on a successful "Email Invoice" send (see emailProvider.js);
  -- NULL means never emailed, or every attempt so far failed. Informational
  -- only -- re-sending is always allowed, this just lets the UI show
  -- "Emailed Aug 28" instead of nothing.
  emailed_at     TEXT
);
CREATE INDEX IF NOT EXISTS idx_invoices_org ON invoices(org_id, issued_at);

-- Barbell's own plan for INDEPENDENT clients (no gym): a 14-day trial of
-- everything, then ₹59 a month or ₹590 a year. Paid to Barbell, never to
-- a gym, so it lives apart from payment_orders (which always belong to a
-- gym). One row per purchase attempt; access runs to the latest paid
-- period_end. See services/plans/barbellPlan.js.
CREATE TABLE IF NOT EXISTS barbell_plan_orders (
  id                  TEXT PRIMARY KEY,
  user_id             TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  plan                TEXT NOT NULL CHECK (plan IN ('monthly','yearly')),
  amount              REAL NOT NULL,                 -- what the gateway was asked to charge: the price AFTER any coupon
  original_amount     REAL,                          -- the plan's price before coupons (NULL on orders from before coupons: amount is the whole story)
  discount_amount     REAL NOT NULL DEFAULT 0,       -- coupon discount already taken off amount (see coupon_redemptions below)
  coupons_json        TEXT,                          -- coupons priced into this order, the same shape as billing_quotes.coupons_json
  review_reason       TEXT,                          -- set when a verified payment was NOT turned into time (its coupon had no uses left); the order then never activates on its own -- a founder refunds or honours it
  currency            TEXT NOT NULL DEFAULT 'INR',
  provider            TEXT NOT NULL,
  provider_order_id   TEXT,
  provider_payment_id TEXT,
  status              TEXT NOT NULL DEFAULT 'CREATED' CHECK (status IN ('CREATED','SUCCESS','FAILED','CANCELLED','REFUNDED')),
  period_start        TEXT,
  period_end          TEXT,
  invoice_number      TEXT UNIQUE,
  idempotency_key     TEXT UNIQUE,
  created_at          TEXT NOT NULL,
  updated_at          TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_barbell_plan_orders_user ON barbell_plan_orders(user_id, status, period_end);

-- Gym owner's payout/settlement account state (e.g. Razorpay Route
-- linked account). Deliberately stores ONLY the provider's own account
-- reference + a status enum -- never raw bank/UPI credentials, which
-- stay entirely inside the payment provider's own hosted KYC/onboarding
-- flow per the provider's compliance requirements.
CREATE TABLE IF NOT EXISTS payment_accounts (
  org_id                TEXT PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  provider              TEXT NOT NULL DEFAULT 'razorpay',
  provider_account_id   TEXT,          -- the gateway's own linked/connected account id, once created
  -- LIMITED = payout account active but constrained by the provider.
  -- Deliberately not the synonym this repo's schema.sql portability
  -- test (prodreadiness.test.js) greps for as a banned SQLite-only
  -- keyword substring -- see that test before reusing this word choice
  -- elsewhere in this file.
  status                TEXT NOT NULL DEFAULT 'NOT_CONNECTED' CHECK (status IN ('NOT_CONNECTED','KYC_PENDING','ACTIVE','LIMITED')),
  business_name         TEXT,
  legal_name            TEXT,
  provider_product_id TEXT,   -- Razorpay Route product configuration (acc_prd_...)
  requirements_json TEXT,     -- what Razorpay still needs, as it returned it
  updated_at            TEXT NOT NULL
);

-- Enterprise notifications (client_joined, payment_success,
-- membership_expiring, trainer_revoked, etc.) reuse the EXISTING
-- notifications table (messages.js/reports.js already write to it --
-- see line ~688 above) rather than a competing new one. It gained
-- data_json/channel via a guarded migration (init-db.js) for
-- structured payloads and future delivery channels; client_id/read
-- are its own pre-existing columns, untouched.

-- ============================================================
-- HARDENING PASS 2 -- billing quotes + membership lifecycle history.
-- (org_billing_state.reserved_slots, added the same pass as the
-- capacity-race fix, lives up near org_billing_state's own CREATE
-- TABLE above, not here.)
-- ============================================================

-- A SERVER-SIDE, PRICE-LOCKED quote created before every gym-level
-- payment (initial package purchase, upgrade/downgrade, capacity
-- add-on). The frontend never computes or sends a price -- it asks for
-- a quote, gets back a locked total + a short expiry, and that quote
-- id is the ONLY thing /payment/order accepts. This is what makes a
-- later admin price change never retroactively change a checkout that
-- was already in progress (see quotes.js's comment on why).
CREATE TABLE IF NOT EXISTS billing_quotes (
  id             TEXT PRIMARY KEY,
  org_id         TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  kind           TEXT NOT NULL CHECK (kind IN ('ORG_PACKAGE','ORG_UPGRADE','ORG_CAPACITY_ADDON')),
  package_id     TEXT REFERENCES sk_packages(id),
  addon_id       TEXT REFERENCES sk_capacity_addons(id),
  capacity       INTEGER,           -- resolved target client_capacity (ORG_PACKAGE/ORG_UPGRADE) or increment (ORG_CAPACITY_ADDON)
  base_price     REAL NOT NULL DEFAULT 0,
  credit         REAL NOT NULL DEFAULT 0,   -- prorated credit applied (ORG_UPGRADE only, from the unused remainder of the current period)
  total          REAL NOT NULL,             -- what /payment/order will actually charge -- floored at 0, never negative
  currency       TEXT NOT NULL DEFAULT 'INR',
  breakdown_json TEXT,               -- full calculation detail for the receipt/UI (never re-derived from "today's" pricing later)
  discount_amount REAL NOT NULL DEFAULT 0,  -- coupon discount already taken off total (see coupons below)
  coupons_json   TEXT,               -- coupons applied to this quote: [{couponId, code, discountType, discountValue, discountAmount}]
  status         TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','CONSUMED','EXPIRED','CANCELLED')),
  created_by     TEXT REFERENCES users(id),
  expires_at     TEXT NOT NULL,      -- 10-minute validity by default -- see quotes.js
  created_at     TEXT NOT NULL,
  consumed_at    TEXT
);
CREATE INDEX IF NOT EXISTS idx_billing_quotes_org ON billing_quotes(org_id, status);

-- ============================================================
-- COUPONS -- founder-issued discount codes for what Barbell sells: a
-- gym's OWN Barbell subscription (billing_quotes -> payment_orders) and
-- an Independent client's Barbell plan (barbell_plan_orders). See
-- backend/src/services/coupons/couponEngine.js for the lifecycle.
--
-- PLATFORM-LEVEL, NOT TENANT DATA: a coupon belongs to Barbell, not to
-- any gym, so this table has no org_id and no RLS policy (same as
-- sk_packages/sk_pricing_rules). Only SUPER_ADMIN routes write it
-- (routes/consoleCoupons.js); gym owners only ever reach it read-only,
-- through the quote pricing path, and never see founder_notes,
-- internal_name or the usage counters.
--
-- STATUS IS DERIVED, NOT STORED. Active / Scheduled / Expired /
-- Exhausted are functions of the clock and the counters, so storing
-- them would need a cron this codebase does not have and would drift
-- the moment one was missed. Only the founder's own on/off switch
-- (is_enabled) is stored. See couponStatusSql() in couponEngine.js.
--
-- COUNTERS ARE THE CONCURRENCY GUARD. redemption_count (verified
-- payments) and reserved_count (orders in flight) are bumped by
-- conditional UPDATEs whose WHERE clause enforces max_redemptions, the
-- same guard-in-the-WHERE pattern as reserveCapacitySlot. They live on
-- this RLS-free row deliberately: a COUNT(*) over coupon_redemptions
-- inside an org-scoped db.tx() would only see that one gym's rows.
-- ============================================================
CREATE TABLE IF NOT EXISTS coupons (
  id                           TEXT PRIMARY KEY,
  code                         TEXT NOT NULL UNIQUE,           -- always stored UPPERCASE, so UNIQUE is case-insensitive
  internal_name                TEXT NOT NULL,                  -- founder-only label
  description                  TEXT,                           -- customer-facing line shown at checkout
  discount_type                TEXT NOT NULL CHECK (discount_type IN ('PERCENTAGE','FIXED')),
  discount_value               REAL NOT NULL CHECK (discount_value > 0),
  max_discount_amount          REAL CHECK (max_discount_amount IS NULL OR max_discount_amount > 0),
  minimum_purchase_amount      REAL CHECK (minimum_purchase_amount IS NULL OR minimum_purchase_amount >= 0),
  currency                     TEXT NOT NULL DEFAULT 'INR',
  customer_type                TEXT NOT NULL CHECK (customer_type IN ('ENTERPRISE','INDEPENDENT','BOTH')),
  applicable_kinds_json        TEXT,                           -- JSON array of billing_quotes.kind; NULL = every purchase type
  applicable_tiers_json        TEXT,                           -- JSON array of sk_packages.name; NULL = every capacity tier
  applicable_durations_json    TEXT,                           -- JSON array of sk_packages.duration_days; NULL = every duration
  starts_at                    TEXT NOT NULL,                  -- UTC ISO-8601
  expires_at                   TEXT NOT NULL,                  -- UTC ISO-8601, exclusive
  timezone                     TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  max_redemptions              INTEGER CHECK (max_redemptions IS NULL OR max_redemptions > 0),
  max_redemptions_per_customer INTEGER CHECK (max_redemptions_per_customer IS NULL OR max_redemptions_per_customer > 0),
  redemption_count             INTEGER NOT NULL DEFAULT 0 CHECK (redemption_count >= 0),
  reserved_count               INTEGER NOT NULL DEFAULT 0 CHECK (reserved_count >= 0),
  first_time_only              INTEGER NOT NULL DEFAULT 0,
  allow_stacking               INTEGER NOT NULL DEFAULT 0,
  is_enabled                   INTEGER NOT NULL DEFAULT 1,
  founder_notes                TEXT,
  created_by                   TEXT NOT NULL REFERENCES users(id),
  updated_by                   TEXT REFERENCES users(id),
  disabled_at                  TEXT,
  disabled_by                  TEXT REFERENCES users(id),
  created_at                   TEXT NOT NULL,
  updated_at                   TEXT NOT NULL,
  CHECK (code = UPPER(code)),
  CHECK (discount_type <> 'PERCENTAGE' OR discount_value < 100),
  CHECK (expires_at > starts_at)
);
CREATE INDEX IF NOT EXISTS idx_coupons_created ON coupons(created_at);
CREATE INDEX IF NOT EXISTS idx_coupons_window ON coupons(starts_at, expires_at);

-- One row per (coupon, purchase) -- the coupon's whole life on ONE purchase.
--   RESERVED  a gateway order was created for a purchase priced with
--             this coupon (/enterprise/payment/order, /plan/order);
--             holds one unit of the coupon's limits until the payment
--             resolves or reservation_expires_at passes.
--   REDEEMED  the payment was VERIFIED (signature or signed webhook) --
--             set only inside the transaction that confirms the purchase
--             (_finalizeOrder's SUCCESS, or the plan's activation).
--             The ONLY status analytics ever count.
--   RELEASED  the payment failed / was cancelled / disputed.
--   EXPIRED   the hold timed out with no verified payment (abandoned).
-- Clicking Apply writes NOTHING here: it only prices.
--
-- THE HOLD KEY is exactly one of quote_id (a gym purchase, priced on a
-- locked billing_quotes row) or plan_order_id (an Independent client's
-- Barbell plan, priced on its own barbell_plan_orders row). Both are
-- nullable for that reason; quote_id was NOT NULL before the plan took
-- coupons (scripts/init-db.js relaxes it on existing databases).
--
-- original/discount/final are SNAPSHOTS taken from the locked quote or
-- plan order, so editing a coupon later can never rewrite what a past
-- purchase paid.
--
-- THE PER-CUSTOMER LIMIT is a race-safe slot (1..max_redemptions_per_customer)
-- under a UNIQUE constraint, NULLed when a hold ends to free it (NULLs
-- never collide), so two concurrent checkouts by one customer cannot
-- both take the last slot. Who "the customer" is depends on what was
-- bought:
--   * a gym purchase: the gym -- customer_slot, UNIQUE(coupon_id, org_id, customer_slot).
--   * the Barbell plan: the PERSON -- user_slot, UNIQUE(coupon_id, user_id, user_slot).
--     Every Independent client belongs to the ONE shared 'independent'
--     org, so a slot keyed on org_id would make "once per customer"
--     mean once for all of them.
-- user_id is set only when the customer is a person (the plan); on a gym
-- purchase it is NULL and the customer is org_id. ON DELETE SET NULL on
-- user_id and plan_order_id: deleting an account (which cascades to its
-- plan orders) keeps the redemption snapshot instead of being blocked by it.
CREATE TABLE IF NOT EXISTS coupon_redemptions (
  id                     TEXT PRIMARY KEY,
  coupon_id              TEXT NOT NULL REFERENCES coupons(id),        -- NO ACTION: a coupon with history cannot be deleted
  org_id                 TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  quote_id               TEXT REFERENCES billing_quotes(id),          -- hold key for a gym purchase
  plan_order_id          TEXT REFERENCES barbell_plan_orders(id) ON DELETE SET NULL,  -- hold key for a Barbell plan purchase
  user_id                TEXT REFERENCES users(id) ON DELETE SET NULL, -- the customer, when the customer is a person (Barbell plan)
  payment_order_id       TEXT REFERENCES payment_orders(id),
  subject_type           TEXT CHECK (subject_type IS NULL OR subject_type IN ('ORG_PACKAGE','ORG_CAPACITY_ADDON','BARBELL_PLAN')),
  subject_id             TEXT,                                 -- org_subscriptions.id | org_capacity_purchases.id | barbell_plan_orders.id
  original_amount        REAL NOT NULL CHECK (original_amount >= 0),
  discount_amount        REAL NOT NULL CHECK (discount_amount > 0),
  final_amount           REAL NOT NULL CHECK (final_amount >= 0),
  currency               TEXT NOT NULL DEFAULT 'INR',
  status                 TEXT NOT NULL DEFAULT 'RESERVED' CHECK (status IN ('RESERVED','REDEEMED','RELEASED','EXPIRED')),
  customer_slot          INTEGER,                              -- per-gym limit slot (gym purchases)
  user_slot              INTEGER,                              -- per-person limit slot (Barbell plan)
  late_confirmation      INTEGER NOT NULL DEFAULT 0,           -- 1 = payment verified after the hold had already ended
  reserved_at            TEXT NOT NULL,
  reservation_expires_at TEXT NOT NULL,
  redeemed_at            TEXT,
  released_at            TEXT,
  release_reason         TEXT,
  created_at             TEXT NOT NULL,
  updated_at             TEXT NOT NULL,
  UNIQUE (coupon_id, quote_id),
  UNIQUE (coupon_id, org_id, customer_slot),
  -- Named so PostgreSQL's backing index has the same name init-db.js
  -- uses when it adds these to an existing table (IF NOT EXISTS then
  -- sees them and never builds a duplicate).
  CONSTRAINT coupon_redemptions_plan_order_once UNIQUE (coupon_id, plan_order_id),
  CONSTRAINT coupon_redemptions_user_slot_once UNIQUE (coupon_id, user_id, user_slot),
  CHECK (discount_amount <= original_amount)
);
CREATE INDEX IF NOT EXISTS idx_coupon_redemptions_coupon ON coupon_redemptions(coupon_id, status);
CREATE INDEX IF NOT EXISTS idx_coupon_redemptions_org ON coupon_redemptions(org_id, coupon_id);
CREATE INDEX IF NOT EXISTS idx_coupon_redemptions_order ON coupon_redemptions(payment_order_id);
CREATE INDEX IF NOT EXISTS idx_coupon_redemptions_subject ON coupon_redemptions(subject_type, subject_id);
CREATE INDEX IF NOT EXISTS idx_coupon_redemptions_hold ON coupon_redemptions(status, reservation_expires_at);

-- Immutable audit trail of every client-membership lifecycle
-- transition (see membershipLifecycle.js's transition graph). Additive
-- alongside the pre-existing subscriptions.status column, which stays
-- exactly as every other route already reads it -- see subscriptions'
-- own new lifecycle_status column (added via guarded migration, not
-- here, since subscriptions already has real rows) for how the two
-- relate.
CREATE TABLE IF NOT EXISTS membership_status_history (
  id              TEXT PRIMARY KEY,
  subscription_id TEXT NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
  org_id          TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  previous_status TEXT,
  new_status      TEXT NOT NULL,
  reason          TEXT,
  changed_by      TEXT REFERENCES users(id),
  created_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_membership_history_sub ON membership_status_history(subscription_id, created_at);

-- ============================================================
-- PHASE 1 PRODUCTION HARDENING -- refunds + reconciliation.
-- ============================================================

-- Refund engine. ONE row per refund ATTEMPT against a payment_order --
-- a single order can accumulate several PARTIAL refund rows over time;
-- the refundable remainder is always DERIVED (order.amount minus the
-- SUM of this table's own SUCCESS rows for that order, see refunds.js),
-- never stored as a separate counter that could drift out of sync.
-- payment_orders.amount itself is NEVER mutated by a refund.
CREATE TABLE IF NOT EXISTS refunds (
  id                  TEXT PRIMARY KEY,
  payment_order_id    TEXT NOT NULL REFERENCES payment_orders(id) ON DELETE CASCADE,
  org_id              TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  client_id           TEXT REFERENCES clients(id),
  type                TEXT NOT NULL CHECK (type IN ('FULL','PARTIAL')),
  amount              REAL NOT NULL,
  currency            TEXT NOT NULL DEFAULT 'INR',
  status              TEXT NOT NULL DEFAULT 'REQUESTED' CHECK (status IN ('REQUESTED','PROCESSING','SUCCESS','FAILED','CANCELLED')),
  provider_refund_id  TEXT,
  reason              TEXT,
  failure_reason      TEXT,
  initiated_by        TEXT REFERENCES users(id),
  created_at          TEXT NOT NULL,
  updated_at          TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_refunds_order ON refunds(payment_order_id);
CREATE INDEX IF NOT EXISTS idx_refunds_org ON refunds(org_id, created_at);

-- Payment reconciliation. One row per DETECTED mismatch between SK OS's
-- own records and the payment provider's -- never a mechanism for
-- silently correcting either side (see reconciliation.js's own header
-- comment). A sweep that finds nothing wrong creates no rows at all.
CREATE TABLE IF NOT EXISTS reconciliation_issues (
  id                TEXT PRIMARY KEY,
  payment_order_id  TEXT REFERENCES payment_orders(id) ON DELETE CASCADE,
  org_id            TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  issue_type        TEXT NOT NULL CHECK (issue_type IN ('STATUS_MISMATCH','AMOUNT_MISMATCH','CURRENCY_MISMATCH','MISSING_LOCALLY','STUCK_NON_TERMINAL','RECOVERED')),
  expected_json     TEXT,             -- SK OS's own recorded state at detection time
  actual_json       TEXT,             -- the provider's reported state at detection time
  status            TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','RESOLVED','DISMISSED')),
  note              TEXT,
  created_at        TEXT NOT NULL,
  resolved_at       TEXT,
  resolved_by       TEXT REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS idx_reconciliation_org ON reconciliation_issues(org_id, status);
CREATE INDEX IF NOT EXISTS idx_reconciliation_order ON reconciliation_issues(payment_order_id);

-- ============================================================
-- PHASE 2 PRODUCTION HARDENING -- multi-gym identity + branches.
--
-- users.org_id/trainers/clients are UNCHANGED and remain the PRIMARY
-- (single, default) org relationship every existing route already
-- reads -- see auth.js's own header comment on why rewriting that
-- everywhere at once would be a big-bang rewrite this pass explicitly
-- avoids. gym_memberships is ADDITIVE: a user can hold further
-- memberships at OTHER orgs (a trainer working two gyms, a manager
-- helping run a second location) without ever needing a second user
-- account -- see services/enterprise/gymMemberships.js.
-- ============================================================

-- A gym organization's physical locations. Single-branch orgs are
-- completely unaffected -- nothing existing reads or requires this
-- table; it exists so the architecture can grow into multi-branch
-- without a later redesign, per the hardening spec's own instruction
-- not to force this into the UI before it's needed.
CREATE TABLE IF NOT EXISTS branches (
  id            TEXT PRIMARY KEY,
  org_id        TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  address       TEXT,
  phone         TEXT,
  status        TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','INACTIVE')),
  timezone      TEXT,
  settings_json TEXT,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_branches_org ON branches(org_id, status);

-- One row per (user, org) the user has ANY relationship with -- the
-- user's role AT THAT SPECIFIC GYM, which can differ from their
-- primary users.role (e.g. a TRAINER at their home gym who also holds
-- a MANAGER membership helping run a second location). Deliberately
-- NOT named anything with "membership" alone -- that word already
-- means a client's paid billing plan in this schema (packages/
-- subscriptions) -- "gym_memberships" is unambiguous alongside it.
-- MANAGER/STAFF are introduced HERE rather than widening users.role's
-- existing CHECK constraint: every prior hardening pass in this
-- codebase adds a NEW column/table for a NEW enum rather than
-- rewriting an existing CHECK on a live NOT NULL column (see
-- subscriptions.lifecycle_status for the established precedent) --
-- gym_memberships.role is also the architecturally correct home for a
-- PER-GYM role in a multi-gym system, since users.role alone becomes
-- ambiguous the moment a user belongs to more than one gym.
CREATE TABLE IF NOT EXISTS gym_memberships (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  org_id      TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  branch_id   TEXT REFERENCES branches(id) ON DELETE SET NULL,
  role        TEXT NOT NULL CHECK (role IN ('SUPER_ADMIN','GYM_OWNER','MANAGER','STAFF','TRAINER','CLIENT')),
  status      TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('PENDING','ACTIVE','PAUSED','SUSPENDED','EXPIRED','CANCELLED','TRANSFERRED')),
  joined_at   TEXT NOT NULL,
  left_at     TEXT,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  UNIQUE(user_id, org_id)
);
CREATE INDEX IF NOT EXISTS idx_gym_memberships_user ON gym_memberships(user_id, status);
CREATE INDEX IF NOT EXISTS idx_gym_memberships_org ON gym_memberships(org_id, status);

-- ============================================================
-- PHASE 3 PRODUCTION HARDENING -- Admin Console audit log.
--
-- Every SENSITIVE action taken through the separate Admin Console
-- (suspend/reactivate a gym, resolve a reconciliation issue, etc.)
-- writes one immutable row here -- see routes/console.js's own
-- writeAuditLog() helper, the only thing that ever inserts into this
-- table. Append-only from the Admin Console UI by construction: no
-- route in this codebase updates or deletes a row here.
-- ============================================================
CREATE TABLE IF NOT EXISTS admin_audit_logs (
  id          TEXT PRIMARY KEY,
  admin_id    TEXT NOT NULL REFERENCES users(id),
  action      TEXT NOT NULL,
  entity_type TEXT,
  entity_id   TEXT,
  before_json TEXT,
  after_json  TEXT,
  ip          TEXT,
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_admin_audit_admin ON admin_audit_logs(admin_id, created_at);
CREATE INDEX IF NOT EXISTS idx_admin_audit_entity ON admin_audit_logs(entity_type, entity_id);

-- ============================================================
-- PHASE 3B -- Support tickets. Confirmed complete blank slate before
-- this pass (no placeholder table, no partial route) -- built from
-- scratch, gym-owner-facing (their own org's tickets) and platform-
-- wide (Admin Console) both read/write the SAME two tables.
-- ============================================================
CREATE TABLE IF NOT EXISTS support_tickets (
  id                TEXT PRIMARY KEY,
  org_id            TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  created_by        TEXT NOT NULL REFERENCES users(id),
  category          TEXT NOT NULL CHECK (category IN ('PAYMENT','SUBSCRIPTION','QR','CLIENT','TRAINER','ACCOUNT','TECHNICAL','BILLING','OTHER')),
  priority          TEXT NOT NULL DEFAULT 'MEDIUM' CHECK (priority IN ('LOW','MEDIUM','HIGH','URGENT')),
  status            TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','IN_PROGRESS','WAITING_FOR_GYM','RESOLVED','CLOSED')),
  subject           TEXT NOT NULL,
  assigned_admin_id TEXT REFERENCES users(id),
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_support_tickets_org ON support_tickets(org_id, status);
CREATE INDEX IF NOT EXISTS idx_support_tickets_status ON support_tickets(status, priority);

-- The internal messages (admin-only notes) are the one field this whole
-- subsystem exists to keep safely separate -- see tickets.js's own
-- comment: the gym-owner-facing read path filters these out at the
-- QUERY level, not just in the UI.
CREATE TABLE IF NOT EXISTS support_messages (
  id         TEXT PRIMARY KEY,
  ticket_id  TEXT NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
  author_id  TEXT NOT NULL REFERENCES users(id),
  body       TEXT NOT NULL,
  internal   INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_support_messages_ticket ON support_messages(ticket_id, created_at);

-- ============================================================
-- PHASE 3B -- Fraud/risk monitoring. Confirmed complete blank slate
-- before this pass. Scoped to detectors this codebase can honestly run
-- from data it already collects (see riskEngine.js) -- no IP/device
-- fingerprinting exists anywhere here, so "multiple accounts from the
-- same device/IP" is deliberately NOT one of them; inventing that
-- signal from data that doesn't exist would be exactly the kind of
-- fabrication the hardening spec forbids elsewhere.
-- ============================================================
CREATE TABLE IF NOT EXISTS risk_events (
  id          TEXT PRIMARY KEY,
  org_id      TEXT REFERENCES organizations(id) ON DELETE CASCADE,
  entity_type TEXT NOT NULL,   -- 'user' | 'org'
  entity_id   TEXT NOT NULL,
  reason      TEXT NOT NULL CHECK (reason IN ('RAPID_QR_GENERATION', 'MULTIPLE_FAILED_PAYMENTS', 'UNUSUAL_REFUND_VOLUME')),
  risk_score  INTEGER NOT NULL DEFAULT 0,
  detail_json TEXT,
  status      TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'REVIEWING', 'RESOLVED', 'DISMISSED')),
  note        TEXT,
  created_at  TEXT NOT NULL,
  resolved_at TEXT,
  resolved_by TEXT REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS idx_risk_events_org ON risk_events(org_id, status);
CREATE INDEX IF NOT EXISTS idx_risk_events_entity ON risk_events(entity_type, entity_id);

-- ============================================================
-- PHASE 3C -- feature flags + platform announcements. Both confirmed
-- complete blank slates before this pass.
-- ============================================================
CREATE TABLE IF NOT EXISTS feature_flags (
  id                   TEXT PRIMARY KEY,
  key                  TEXT NOT NULL UNIQUE,
  name                 TEXT NOT NULL,
  description          TEXT,
  enabled              INTEGER NOT NULL DEFAULT 0,
  rollout_percentage   INTEGER NOT NULL DEFAULT 100 CHECK (rollout_percentage BETWEEN 0 AND 100),
  enabled_org_ids_json TEXT,   -- JSON array of org ids always-on regardless of rollout %
  created_by           TEXT REFERENCES users(id),
  created_at           TEXT NOT NULL,
  updated_at           TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS platform_announcements (
  id         TEXT PRIMARY KEY,
  title      TEXT NOT NULL,
  message    TEXT NOT NULL,
  audience   TEXT NOT NULL DEFAULT 'ALL' CHECK (audience IN ('ALL', 'OWNERS', 'TRAINERS', 'CLIENTS')),
  priority   TEXT NOT NULL DEFAULT 'NORMAL' CHECK (priority IN ('LOW', 'NORMAL', 'HIGH', 'URGENT')),
  starts_at  TEXT,
  ends_at    TEXT,
  created_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_announcements_window ON platform_announcements(starts_at, ends_at);

-- ============================================================
-- SK OS HEALTH INTELLIGENCE ENGINE
-- Canonical schema for the wearable/energy reconciliation "brain" --
-- see docs/health-intelligence.md (if present) and
-- backend/src/services/health/ for the engine that reads/writes these.
--
-- Six tables, in dependency order:
--   health_provider_connections -- one row per (user, provider) link
--   health_records               -- every normalized ingested record,
--                                    from ANY source including SK OS's
--                                    own workouts (data_type='workout'
--                                    provider='skos') -- the raw evidence
--   health_canonical_workouts    -- deduplicated "what actually happened"
--                                    workouts, each backed by 1+ records
--   health_energy_intervals      -- the reconciled energy-per-time-slice
--                                    primitives (section 58 of the spec
--                                    this was built against)
--   health_daily_summaries       -- cached SKOSDailyIntelligence per
--                                    (user, date) -- cheap to read,
--                                    recomputed on demand, never
--                                    recalculated from raw history on
--                                    every page load
--   health_reconciliation_log    -- audit trail: why a number changed
--
-- Deliberately NOT storing full raw provider payloads in any of these --
-- only the fields already normalized into real columns. Health data is
-- sensitive; see the engine's own access-control comments.
-- ============================================================

-- One row per (user, provider). status tracks the REAL connection
-- state -- never fabricated. access/refresh tokens are stored
-- server-side only (never sent to the frontend) and should be treated
-- as secrets at rest; this schema stores them as TEXT because this
-- project has no column-level encryption primitive today -- see
-- backend/src/services/health/providers/README (or the providers
-- directory's own header comment) for the explicit follow-up this
-- implies before any real production credentials are stored here.
CREATE TABLE IF NOT EXISTS health_provider_connections (
  id                 TEXT PRIMARY KEY,
  user_id            TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  org_id             TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  provider           TEXT NOT NULL CHECK (provider IN (
                       'apple_health','health_connect','samsung_health',
                       'whoop','oura','garmin','fitbit','polar','coros','ultrahuman'
                     )),
  status             TEXT NOT NULL DEFAULT 'disconnected' CHECK (status IN (
                       'disconnected','pending','connected','error','revoked'
                     )),
  external_account_id TEXT,             -- provider's own user/account id, if returned
  scopes_json        TEXT,              -- JSON array of granted scopes/permissions
  capabilities_json  TEXT,              -- JSON snapshot of this connection's advertised capabilities (section 3)
  access_token       TEXT,              -- server-side only -- never returned to the frontend
  refresh_token      TEXT,
  token_expires_at   TEXT,
  oauth_state        TEXT,              -- transient CSRF state for an in-flight OAuth handshake
  sync_cursor        TEXT,              -- provider-specific incremental-sync checkpoint
  sync_status        TEXT NOT NULL DEFAULT 'idle' CHECK (sync_status IN ('idle','syncing','error')),
  sync_error         TEXT,
  connected_at       TEXT,
  last_synced_at     TEXT,
  disconnected_at    TEXT,
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL,
  UNIQUE (user_id, provider)
);
CREATE INDEX IF NOT EXISTS idx_health_conn_user ON health_provider_connections(user_id);
-- Webhook delivery lookup: a provider pushes its OWN numeric/UUID user
-- id (e.g. WHOOP's user_id), never our users.id, so the automatic-sync
-- webhook handler resolves the connection via (provider, external_account_id)
-- instead. Partial index -- most rows have a NULL external_account_id
-- until a provider that populates it (WHOOP) actually connects.
CREATE INDEX IF NOT EXISTS idx_health_conn_external ON health_provider_connections(provider, external_account_id) WHERE external_account_id IS NOT NULL;

-- One canonical workout can be backed by several health_records (the
-- "source graph" -- section 31): a SK OS-logged session, a wearable's
-- auto-detected session, heart-rate samples, etc. all point back here.
--
-- Defined BEFORE health_records even though health_records is the more
-- "primary" table -- health_records.canonical_workout_id has a foreign
-- key INTO this table, and Postgres (unlike SQLite, which never
-- validates a REFERENCES target at CREATE TABLE time) requires the
-- referenced table to already exist. Caught live 2026-09-09 running
-- 'npm run db:init' against real production Postgres: every test and
-- every local SQLite run passed with the tables in the OTHER order,
-- because SQLite silently allows a forward reference -- Postgres does
-- not, and failed with "relation health_canonical_workouts does not
-- exist" the first time this schema ever ran against a real Postgres
-- database.
CREATE TABLE IF NOT EXISTS health_canonical_workouts (
  id                    TEXT PRIMARY KEY,
  user_id               TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  org_id                TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  skos_workout_id       TEXT REFERENCES workouts(id) ON DELETE SET NULL,
  activity_type         TEXT,
  start_time            TEXT NOT NULL,
  end_time              TEXT NOT NULL,
  duration_seconds      REAL,
  primary_energy_source TEXT,   -- e.g. 'whoop' | 'oura' | 'apple_health' | 'skos_ml' | 'met_fallback'
  active_kcal           REAL,
  coverage_ratio        REAL,   -- 0..1 -- how much of the SK OS-logged duration has wearable evidence
  confidence_score       REAL,  -- 0..1
  confidence_level       TEXT CHECK (confidence_level IN ('high','medium','low','very_low')),
  match_score            REAL,  -- 0..1, from the WorkoutMatchingEngine
  match_reason           TEXT,
  auto_detected          INTEGER NOT NULL DEFAULT 0,
  user_entered            INTEGER NOT NULL DEFAULT 0,
  data_quality             TEXT NOT NULL DEFAULT 'good' CHECK (data_quality IN ('good','flagged','suspicious')),
  matched_at                TEXT,
  created_at                TEXT NOT NULL,
  updated_at                TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_health_canon_user_time ON health_canonical_workouts(user_id, start_time);
CREATE INDEX IF NOT EXISTS idx_health_canon_skos_workout ON health_canonical_workouts(skos_workout_id);

-- Every normalized health/activity record, from any source. A SK OS
-- workout itself is represented here too (provider='skos',
-- provider_record_id = the workouts.id it came from) so the
-- reconciliation engine treats every source uniformly instead of
-- special-casing "our own" data.
CREATE TABLE IF NOT EXISTS health_records (
  id                  TEXT PRIMARY KEY,
  user_id             TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  org_id              TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  provider            TEXT NOT NULL,     -- 'skos' | one of health_provider_connections.provider's values
  provider_record_id  TEXT,              -- provider's own stable id for this record, when it has one
  connection_id       TEXT REFERENCES health_provider_connections(id) ON DELETE SET NULL,
  data_type           TEXT NOT NULL CHECK (data_type IN (
                        'workout','energy_sample','heart_rate','steps','distance',
                        'sleep','recovery','hrv','resting_hr','respiratory_rate','spo2',
                        'body_temperature','body_metrics','vo2max'
                      )),
  activity_type       TEXT,              -- e.g. 'strength_training','running','walking','cycling' -- free-text, normalized where known
  start_time          TEXT NOT NULL,     -- UTC ISO-8601
  end_time            TEXT,
  duration_seconds    REAL,
  active_kcal         REAL,              -- energy ABOVE resting for this record's interval, if reported
  total_kcal          REAL,              -- active + resting for this record's interval, if reported -- NEVER conflated with active_kcal
  resting_kcal        REAL,
  heart_rate_avg      REAL,
  heart_rate_min      REAL,
  heart_rate_max      REAL,
  steps               INTEGER,
  distance_m          REAL,
  hrv_ms              REAL,
  resting_hr          REAL,
  respiratory_rate    REAL,
  spo2_pct            REAL,
  body_temperature_c  REAL,
  vo2max              REAL,
  sleep_duration_seconds REAL,
  sleep_stages_json   TEXT,              -- provider-native stage breakdown, kept as-is (section 40: don't pretend methodologies match)
  source_score        REAL,              -- a provider's OWN proprietary score (e.g. WHOOP recovery/strain) -- see source_metric; NEVER renamed into an SK OS score
  source_metric        TEXT,             -- what source_score actually is, e.g. 'recovery' | 'strain' | 'readiness'
  auto_detected       INTEGER NOT NULL DEFAULT 0,
  user_entered         INTEGER NOT NULL DEFAULT 0,
  source_confidence    REAL,             -- the PROVIDER's own confidence, when it reports one -- distinct from SK OS's own confidence engine output
  data_quality         TEXT NOT NULL DEFAULT 'good' CHECK (data_quality IN ('good','flagged','suspicious')),
  data_quality_reason  TEXT,
  canonical_workout_id TEXT REFERENCES health_canonical_workouts(id) ON DELETE SET NULL,
  skos_workout_id      TEXT REFERENCES workouts(id) ON DELETE SET NULL,
  deleted_at            TEXT,            -- provider reported this record removed/superseded -- soft-deleted, never hard-deleted (section 71 audit trail)
  synced_at             TEXT NOT NULL,
  created_at            TEXT NOT NULL,
  updated_at            TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_health_records_user_time ON health_records(user_id, start_time);
CREATE INDEX IF NOT EXISTS idx_health_records_user_type ON health_records(user_id, data_type, start_time);
CREATE INDEX IF NOT EXISTS idx_health_records_canonical ON health_records(canonical_workout_id);
-- Idempotency (section 70): the SAME provider record must never be
-- imported twice. Partial (WHERE provider_record_id IS NOT NULL) since
-- plenty of data_types (steps samples, HR samples) may have no stable id.
CREATE UNIQUE INDEX IF NOT EXISTS idx_health_records_provider_dedup
  ON health_records(user_id, provider, provider_record_id)
  WHERE provider_record_id IS NOT NULL;

-- The reconciled energy-per-interval primitive (section 58/59/60). A
-- day is partitioned into non-overlapping intervals, each attributed to
-- exactly ONE primary source -- this is what prevents double-counting.
CREATE TABLE IF NOT EXISTS health_energy_intervals (
  id                    TEXT PRIMARY KEY,
  user_id               TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  org_id                TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  date                  TEXT NOT NULL,   -- user's local calendar day (YYYY-MM-DD) -- section 93
  start_time            TEXT NOT NULL,
  end_time              TEXT NOT NULL,
  active_kcal           REAL NOT NULL DEFAULT 0,
  resting_kcal          REAL NOT NULL DEFAULT 0,
  total_kcal            REAL NOT NULL DEFAULT 0,
  source                TEXT NOT NULL,   -- 'whoop' | 'oura' | 'apple_health' | ... | 'skos_ml' | 'met_fallback'
  source_record_id      TEXT REFERENCES health_records(id) ON DELETE SET NULL,
  activity_type         TEXT,
  confidence_score       REAL,
  confidence_level       TEXT CHECK (confidence_level IN ('high','medium','low','very_low')),
  coverage               REAL,           -- 0..1, fraction of this interval with direct evidence (vs. estimated)
  is_primary              INTEGER NOT NULL DEFAULT 1,
  is_estimate              INTEGER NOT NULL DEFAULT 0,
  model_name                TEXT,        -- e.g. 'skos-cal-v1' when is_estimate
  model_version              TEXT,
  canonical_workout_id        TEXT REFERENCES health_canonical_workouts(id) ON DELETE SET NULL,
  created_at                   TEXT NOT NULL,
  updated_at                   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_health_energy_user_date ON health_energy_intervals(user_id, date);

-- Cached daily rollup -- the ONLY thing Home/Nutrition/Progress should
-- ever read (section 80/81: one source of truth, never recalculated
-- per-screen). Recomputed on demand by the DailyIntelligenceEngine, not
-- on every request -- see that module's own caching comment.
CREATE TABLE IF NOT EXISTS health_daily_summaries (
  id                     TEXT PRIMARY KEY,
  user_id                TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  org_id                 TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  date                   TEXT NOT NULL,
  active_energy          REAL,
  resting_energy         REAL,
  total_energy           REAL,
  steps                  INTEGER,
  distance_m             REAL,
  workout_minutes        REAL,
  training_load          REAL,           -- SK OS-native metric, NOT WHOOP's 0-21 strain scale (section 38)
  sleep_duration_seconds REAL,
  sleep_score            REAL,           -- NULL when insufficient evidence -- never fabricated (section 37)
  recovery_score         REAL,
  readiness_score        REAL,
  readiness_label        TEXT CHECK (readiness_label IN ('ready','moderate','recovery_recommended') OR readiness_label IS NULL),
  data_quality            TEXT NOT NULL DEFAULT 'unknown' CHECK (data_quality IN ('complete','mostly_complete','partial','poor','unknown')),
  confidence_score         REAL,
  confidence_level         TEXT CHECK (confidence_level IN ('high','medium','low','very_low')),
  reconciliation_status     TEXT NOT NULL DEFAULT 'ok' CHECK (reconciliation_status IN ('ok','warning')),
  source_summary_json        TEXT,       -- JSON: which providers contributed what, for "how we calculated this"
  insights_json                TEXT,     -- JSON array of generated insight strings (section 42)
  computed_at                   TEXT NOT NULL,
  created_at                     TEXT NOT NULL,
  updated_at                     TEXT NOT NULL,
  UNIQUE (user_id, date)
);
CREATE INDEX IF NOT EXISTS idx_health_daily_user_date ON health_daily_summaries(user_id, date);

-- Audit trail (section 72): why did a number change. Append-only.
CREATE TABLE IF NOT EXISTS health_reconciliation_log (
  id                   TEXT PRIMARY KEY,
  user_id              TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  canonical_workout_id TEXT REFERENCES health_canonical_workouts(id) ON DELETE SET NULL,
  date                 TEXT,
  previous_source       TEXT,
  new_source             TEXT,
  previous_kcal           REAL,
  new_kcal                 REAL,
  reason                    TEXT NOT NULL,
  model_version              TEXT,
  created_at                  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_health_reconlog_user ON health_reconciliation_log(user_id, created_at);

-- ============================================================
-- GYM ACCESS CONTROL — provider-neutral entry/exit ingestion.
--
-- SK OS NEVER STORES BIOMETRIC DATA. Fingerprint, face and iris
-- enrollment, template storage and matching all stay inside the access
-- hardware or the vendor system that drives it. What crosses the boundary
-- into these tables is a NORMALIZED EVENT: a person reference the vendor
-- already gave us, a direction, a timestamp, and which door it happened
-- at. There is no column here that could hold a template, and
-- access_member_mappings.external_user_id is deliberately an opaque
-- vendor identifier, not a biometric attribute.
--
-- WHY A SECOND EVENT TABLE, alongside attendance_events. The older table
-- is (org, client, ts, direction) with no device, no provider, no
-- external id and no dedup key -- so it cannot answer "have I already
-- processed this webhook", which is the single requirement every access
-- integration is built on. attendance_events stays exactly as it is and
-- keeps serving manual check-in; access_events is the provider path.
-- ============================================================

-- One row per connected provider per gym. Credentials are NOT stored
-- here -- credentials_ref names a secret held in access_provider_secrets,
-- which is the only table that ever holds one and is never selected into
-- an API response.
CREATE TABLE IF NOT EXISTS access_providers (
  id             TEXT PRIMARY KEY,
  org_id         TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  branch_id      TEXT REFERENCES branches(id) ON DELETE SET NULL,
  provider_key   TEXT NOT NULL,          -- demo | generic_webhook | generic_rest | vendor key
  display_name   TEXT NOT NULL,
  -- CONFIGURED is a real state and not the same as ACTIVE: a connection
  -- whose credentials were saved but never successfully tested must not
  -- be shown as working, and must not be polled.
  status         TEXT NOT NULL DEFAULT 'CONFIGURED'
                 CHECK (status IN ('CONFIGURED','ACTIVE','DISABLED','ERROR')),
  auth_type      TEXT NOT NULL DEFAULT 'none'
                 CHECK (auth_type IN ('none','api_key','bearer','hmac','basic','oauth2')),
  credentials_ref TEXT,                  -- -> access_provider_secrets.id
  config_json    TEXT,                   -- non-secret settings: base URL, field mapping, polling interval
  capabilities_json TEXT,                -- what this adapter actually implements; drives what the UI offers
  last_tested_at TEXT,
  last_test_ok   INTEGER,                -- 1 | 0 | NULL (never tested)
  last_test_error TEXT,
  last_event_at  TEXT,
  -- Polling providers only: the newest occurred_at already fetched, so a
  -- poll asks for what is new rather than re-reading the whole log.
  poll_cursor    TEXT,
  last_polled_at TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  UNIQUE (org_id, provider_key, display_name)
);
CREATE INDEX IF NOT EXISTS idx_access_providers_org ON access_providers(org_id, status);

-- The ONLY table holding a provider secret. Kept separate from
-- access_providers so that every ordinary SELECT on a connection -- which
-- is what the owner dashboard does constantly -- physically cannot return
-- one. Values are encrypted at rest by services/access/secrets.js.
CREATE TABLE IF NOT EXISTS access_provider_secrets (
  id             TEXT PRIMARY KEY,
  org_id         TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  provider_id    TEXT NOT NULL REFERENCES access_providers(id) ON DELETE CASCADE,
  kind           TEXT NOT NULL CHECK (kind IN ('api_key','bearer','client_secret','hmac_secret','webhook_secret','password')),
  ciphertext     TEXT NOT NULL,
  -- Last four characters, for the masked display. Never the whole value.
  hint           TEXT,
  rotated_at     TEXT,
  created_at     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_access_secrets_provider ON access_provider_secrets(provider_id, kind);

-- A physical door, turnstile or reader.
CREATE TABLE IF NOT EXISTS access_devices (
  id              TEXT PRIMARY KEY,
  org_id          TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  branch_id       TEXT REFERENCES branches(id) ON DELETE SET NULL,
  provider_id     TEXT REFERENCES access_providers(id) ON DELETE SET NULL,
  device_name     TEXT NOT NULL,
  device_identifier TEXT NOT NULL,       -- the id the vendor uses; matched against inbound events
  device_type     TEXT NOT NULL DEFAULT 'other'
                  CHECK (device_type IN ('fingerprint','rfid','qr','face','turnstile','manual','other')),
  -- A single-direction reader tells us what an event MEANS when the
  -- payload does not say. A both-direction device must send a direction.
  direction       TEXT NOT NULL DEFAULT 'both' CHECK (direction IN ('entry','exit','both')),
  status          TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','DISABLED','REMOVED')),
  last_seen_at    TEXT,                  -- last heartbeat OR event, whichever is later
  last_event_at   TEXT,
  firmware        TEXT,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  UNIQUE (org_id, device_identifier)
);
CREATE INDEX IF NOT EXISTS idx_access_devices_org ON access_devices(org_id, status);
CREATE INDEX IF NOT EXISTS idx_access_devices_branch ON access_devices(branch_id, status);

-- Which SK OS person a vendor identifier refers to. This is the whole of
-- the identity bridge: an opaque external id on one side, our user on the
-- other. Nothing biometric.
CREATE TABLE IF NOT EXISTS access_member_mappings (
  id               TEXT PRIMARY KEY,
  org_id           TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id          TEXT REFERENCES users(id) ON DELETE CASCADE,
  client_id        TEXT REFERENCES clients(id) ON DELETE CASCADE,
  provider_id      TEXT REFERENCES access_providers(id) ON DELETE CASCADE,
  external_user_id TEXT NOT NULL,
  access_status    TEXT NOT NULL DEFAULT 'ALLOWED'
                   CHECK (access_status IN ('ALLOWED','DENIED','PENDING_SYNC','SYNC_FAILED','NOT_SUPPORTED','MANUAL_REVIEW')),
  sync_status      TEXT NOT NULL DEFAULT 'NEVER'
                   CHECK (sync_status IN ('NEVER','OK','PENDING','FAILED')),
  sync_error       TEXT,
  last_synced_at   TEXT,
  revoked_at       TEXT,
  -- What SK OS believes this person's access SHOULD be, derived from their
  -- membership (see services/access/membershipSync.js). Kept separate from
  -- access_status, which is what we know the DEVICE has been told -- the
  -- gap between the two is exactly what an owner needs to see.
  desired_access   TEXT CHECK (desired_access IN ('ALLOWED','DENIED') OR desired_access IS NULL),
  -- A human decision that beats the membership rule, with who and why.
  override_access  TEXT CHECK (override_access IN ('ALLOWED','DENIED') OR override_access IS NULL),
  override_reason  TEXT,
  override_by      TEXT REFERENCES users(id) ON DELETE SET NULL,
  override_at      TEXT,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL,
  -- One vendor identity maps to one person per provider. A second mapping
  -- for the same external id is an identity conflict, not an update.
  UNIQUE (org_id, provider_id, external_user_id)
);
CREATE INDEX IF NOT EXISTS idx_access_map_user ON access_member_mappings(org_id, user_id);
CREATE INDEX IF NOT EXISTS idx_access_map_client ON access_member_mappings(org_id, client_id);

-- The normalized inbound event log. Append-only; processing status is the
-- only thing that changes after insert.
CREATE TABLE IF NOT EXISTS access_events (
  id                 TEXT PRIMARY KEY,
  org_id             TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  branch_id          TEXT REFERENCES branches(id) ON DELETE SET NULL,
  provider_id        TEXT REFERENCES access_providers(id) ON DELETE SET NULL,
  device_id          TEXT REFERENCES access_devices(id) ON DELETE SET NULL,
  -- Kept even when the member is known, because reconciling a vendor own
  -- log against ours needs their identifier, not ours.
  external_user_id   TEXT,
  external_event_id  TEXT,
  user_id            TEXT REFERENCES users(id) ON DELETE SET NULL,
  client_id          TEXT REFERENCES clients(id) ON DELETE SET NULL,
  event_type         TEXT NOT NULL CHECK (event_type IN ('ENTRY','EXIT','DENIED','UNKNOWN')),
  -- occurred_at is the DOOR time and is what ordering and occupancy use.
  -- received_at is ours. They differ by hours for a device that was
  -- offline, and using received_at would put a backfilled morning after
  -- this evening.
  occurred_at        TEXT NOT NULL,
  received_at        TEXT NOT NULL,
  verification_status TEXT NOT NULL DEFAULT 'unverified'
                     CHECK (verification_status IN ('verified','unverified','failed')),
  source             TEXT NOT NULL DEFAULT 'webhook'
                     CHECK (source IN ('webhook','poll','manual','import','demo')),
  processing_status  TEXT NOT NULL DEFAULT 'PENDING'
                     CHECK (processing_status IN ('PENDING','PROCESSED','IGNORED_DUPLICATE','UNMATCHED','REJECTED','ERROR')),
  error_reason       TEXT,
  -- Whether this event moved occupancy. A duplicate scan is recorded and
  -- deliberately does not.
  affected_occupancy INTEGER NOT NULL DEFAULT 0,
  payload_json       TEXT,
  created_at         TEXT NOT NULL
);
-- The dedup key the whole integration rests on. Partial so that events
-- without a vendor id (manual, some pollers) are not forced into it.
CREATE UNIQUE INDEX IF NOT EXISTS idx_access_events_dedup
  ON access_events(org_id, provider_id, external_event_id)
  WHERE external_event_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_access_events_org_time ON access_events(org_id, occurred_at);
CREATE INDEX IF NOT EXISTS idx_access_events_branch_time ON access_events(branch_id, occurred_at);
CREATE INDEX IF NOT EXISTS idx_access_events_status ON access_events(org_id, processing_status);
CREATE INDEX IF NOT EXISTS idx_access_events_person ON access_events(org_id, user_id, occurred_at);
CREATE INDEX IF NOT EXISTS idx_access_events_device ON access_events(device_id, occurred_at);

-- Someone is inside. One OPEN row per person per branch; occupancy is a
-- COUNT of these rather than a replay of the day events, so it stays
-- O(1) as the log grows and survives a day boundary mid-session.
CREATE TABLE IF NOT EXISTS gym_presence_sessions (
  id              TEXT PRIMARY KEY,
  org_id          TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  branch_id       TEXT REFERENCES branches(id) ON DELETE SET NULL,
  user_id         TEXT REFERENCES users(id) ON DELETE CASCADE,
  client_id       TEXT REFERENCES clients(id) ON DELETE CASCADE,
  entry_event_id  TEXT REFERENCES access_events(id) ON DELETE SET NULL,
  exit_event_id   TEXT REFERENCES access_events(id) ON DELETE SET NULL,
  entered_at      TEXT NOT NULL,
  exited_at       TEXT,
  status          TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','CLOSED')),
  -- WHY it closed, because auto-closed-at-midnight and they-scanned-out
  -- are not the same fact, and a usage report that treats them alike is
  -- wrong.
  closure_reason  TEXT CHECK (closure_reason IN
                  ('normal_exit','auto_closed','manual_correction','next_entry_reconciliation','provider_correction','unknown')),
  duration_sec    INTEGER,
  -- exact only when a real exit scan closed it. Anything reconciled is
  -- estimated and must be shown as such.
  confidence      TEXT NOT NULL DEFAULT 'exact' CHECK (confidence IN ('exact','estimated')),
  -- A session created by the demo provider. Carried on the SESSION and
  -- not merely inferred from the event, because occupancy is a COUNT of
  -- these rows and the count has to be able to exclude them without a
  -- join. Without it, an owner trying the sandbox would inflate the crowd
  -- figure their members see on the way to the gym.
  is_demo         INTEGER NOT NULL DEFAULT 0,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);
-- At most one open session per person per branch. This is the constraint
-- that makes double-counting structurally impossible rather than a rule
-- the ingestion code has to remember.
CREATE UNIQUE INDEX IF NOT EXISTS idx_presence_one_open
  ON gym_presence_sessions(org_id, branch_id, user_id) WHERE status = 'OPEN';
CREATE INDEX IF NOT EXISTS idx_presence_open ON gym_presence_sessions(org_id, status, entered_at);
CREATE INDEX IF NOT EXISTS idx_presence_user ON gym_presence_sessions(user_id, entered_at);
CREATE INDEX IF NOT EXISTS idx_presence_branch ON gym_presence_sessions(branch_id, status);

-- Periodic occupancy readings, so history does not require replaying the
-- event log and so a chart can show what we believed at the time.
CREATE TABLE IF NOT EXISTS occupancy_snapshots (
  id                  TEXT PRIMARY KEY,
  org_id              TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  branch_id           TEXT REFERENCES branches(id) ON DELETE SET NULL,
  occupancy_count     INTEGER NOT NULL,
  configured_capacity INTEGER,
  occupancy_percentage REAL,
  calculated_at       TEXT NOT NULL,
  calculation_version TEXT NOT NULL DEFAULT 'v1'
);
CREATE INDEX IF NOT EXISTS idx_occ_snap_org ON occupancy_snapshots(org_id, calculated_at);
CREATE INDEX IF NOT EXISTS idx_occ_snap_branch ON occupancy_snapshots(branch_id, calculated_at);

-- Long-running provider work: member sync, historical import, access
-- permission pushes.
CREATE TABLE IF NOT EXISTS access_sync_jobs (
  id            TEXT PRIMARY KEY,
  org_id        TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  provider_id   TEXT REFERENCES access_providers(id) ON DELETE CASCADE,
  device_id     TEXT REFERENCES access_devices(id) ON DELETE SET NULL,
  job_type      TEXT NOT NULL CHECK (job_type IN ('member_sync','event_poll','historical_import','permission_push','health_check')),
  status        TEXT NOT NULL DEFAULT 'PENDING'
                CHECK (status IN ('PENDING','RUNNING','SUCCEEDED','FAILED','CANCELLED')),
  -- Progress is reported honestly: total is null until the provider has
  -- actually told us how many there are, so a bar never shows 100%
  -- because the denominator happened to be zero.
  processed     INTEGER NOT NULL DEFAULT 0,
  total         INTEGER,
  retry_count   INTEGER NOT NULL DEFAULT 0,
  error_message TEXT,
  -- Where to resume. Jobs run in bounded chunks because this deploys to
  -- serverless functions that do not outlive their request; a job with a
  -- cursor and status RUNNING has more to do and is continued by the next
  -- tick or by the owner's screen, never by a background thread.
  cursor_json   TEXT,
  result_json   TEXT,
  started_at    TEXT,
  completed_at  TEXT,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_access_jobs_org ON access_sync_jobs(org_id, status, created_at);

-- Append-only. Every state change a human caused or a machine made on
-- their behalf, including the before/after so a dispute can be settled.
CREATE TABLE IF NOT EXISTS access_audit_logs (
  id            TEXT PRIMARY KEY,
  org_id        TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  actor_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  actor_role    TEXT,
  action        TEXT NOT NULL,
  entity_type   TEXT,
  entity_id     TEXT,
  branch_id     TEXT REFERENCES branches(id) ON DELETE SET NULL,
  reason        TEXT,
  before_json   TEXT,
  after_json    TEXT,
  result        TEXT NOT NULL DEFAULT 'OK' CHECK (result IN ('OK','FAILED')),
  created_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_access_audit_org ON access_audit_logs(org_id, created_at);
CREATE INDEX IF NOT EXISTS idx_access_audit_entity ON access_audit_logs(entity_type, entity_id);

-- Operational alerts for the owner. DERIVED, then persisted: each is
-- raised by services/access/alerts.js from the current state of devices,
-- providers, events and sessions, upserted by alert_key so the same
-- condition is one row rather than one row per evaluation, and resolved
-- automatically when the condition clears. Persisted (rather than
-- recomputed on every read) so an owner can acknowledge one and so the
-- history of what went wrong survives the fix.
CREATE TABLE IF NOT EXISTS access_alerts (
  id              TEXT PRIMARY KEY,
  org_id          TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  alert_key       TEXT NOT NULL,
  kind            TEXT NOT NULL,
  severity        TEXT NOT NULL CHECK (severity IN ('info','warning','critical')),
  title           TEXT NOT NULL,
  detail          TEXT,
  entity_type     TEXT,
  entity_id       TEXT,
  status          TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','ACKNOWLEDGED','RESOLVED')),
  first_seen_at   TEXT NOT NULL,
  last_seen_at    TEXT NOT NULL,
  acknowledged_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  acknowledged_at TEXT,
  resolved_at     TEXT,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);
-- One live row per condition. A resolved alert that recurs opens a new
-- row, so the history shows it happened twice.
CREATE UNIQUE INDEX IF NOT EXISTS idx_access_alerts_live
  ON access_alerts(org_id, alert_key) WHERE status != 'RESOLVED';
CREATE INDEX IF NOT EXISTS idx_access_alerts_org ON access_alerts(org_id, status, last_seen_at);
-- ============================================================
-- FOUNDER-APPROVED INTERACTIVE DEMO SYSTEM
--
-- Three tables, and deliberately no more: a demo is a REAL gym (a normal
-- organizations row flagged is_demo, with normal users/clients/workouts
-- under it) plus a time-boxed way in. Nothing here duplicates product
-- data -- see backend/src/services/demo/ for the whole design.
--
-- These are PLATFORM tables, not tenant tables: a prospect who has filled
-- in the request form is not yet a tenant of anything, and the founder
-- reviewing them is SUPER_ADMIN (org-less). Only demo_sessions carries an
-- org (the demo tenant it grants access to), which is why it -- and only
-- it -- gets a tenant_isolation policy in rls.sql.
-- ============================================================

CREATE TABLE IF NOT EXISTS demo_requests (
  id            TEXT PRIMARY KEY,
  owner_name    TEXT NOT NULL,
  gym_name      TEXT NOT NULL,
  email         TEXT NOT NULL,
  phone         TEXT NOT NULL,
  city          TEXT,
  member_count  INTEGER,
  message       TEXT,
  -- A request is 'pending' until a founder acts on it. Nothing in the
  -- application can move it to 'approved' except an authenticated
  -- SUPER_ADMIN calling the console route -- see routes/console.js.
  status        TEXT NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending','approved','rejected','expired','completed','revoked')),
  requested_at  TEXT NOT NULL,
  reviewed_at   TEXT,
  reviewed_by   TEXT REFERENCES users(id) ON DELETE SET NULL,
  approved_at   TEXT,
  rejected_at   TEXT,
  reject_reason TEXT,
  -- Mirrors the CURRENT session's expiry so the founder list can be
  -- rendered from one query. demo_sessions.expires_at remains the
  -- authoritative value every request-time check reads.
  expires_at    TEXT,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_demo_requests_status ON demo_requests(status, requested_at);

CREATE TABLE IF NOT EXISTS demo_sessions (
  id                TEXT PRIMARY KEY,
  demo_request_id   TEXT NOT NULL REFERENCES demo_requests(id) ON DELETE CASCADE,
  -- The demo tenant this session may see, and the ONLY org it may ever
  -- see. Copied into the minted JWT's org claim, never read from the
  -- client.
  demo_org_id       TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  -- SHA-256 of the access token. The raw token is shown to the founder
  -- exactly once (at approval / re-issue) and is never recoverable from
  -- this table -- same posture as account_tokens and enrollment_tokens.
  access_token_hash TEXT NOT NULL UNIQUE,
  status            TEXT NOT NULL DEFAULT 'approved'
                    CHECK (status IN ('approved','active','expired','completed','revoked')),
  approved_at       TEXT NOT NULL,
  -- NULL until the prospect actually clicks "Start 30-minute demo".
  -- Approving, generating the link and opening the link all leave this
  -- NULL on purpose (spec 6): the clock starts when they enter.
  started_at        TEXT,
  expires_at        TEXT,
  completed_at      TEXT,
  revoked_at        TEXT,
  last_activity_at  TEXT,
  duration_minutes  INTEGER NOT NULL DEFAULT 30,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_demo_sessions_request ON demo_sessions(demo_request_id);
CREATE INDEX IF NOT EXISTS idx_demo_sessions_status ON demo_sessions(status, expires_at);

CREATE TABLE IF NOT EXISTS demo_events (
  id         TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES demo_sessions(id) ON DELETE CASCADE,
  type       TEXT NOT NULL,
  data_json  TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_demo_events_session ON demo_events(session_id, created_at);

-- ============================================================
-- TOURNAMENTS: gym wars, intra- and inter-gym competitions.
--
-- Deliberately keyed on USERS, not clients: a trainer, an owner or an
-- independent member can host or compete, and a walk-in or a name typed by
-- the host has no account at all (tournament_entrants.user_id is NULL).
--
-- CROSS-GYM BY DESIGN, so these tables have no org_id column and no RLS
-- policy: one tournament can hold people from many gyms. Visibility is
-- enforced in services/tournaments/access.js on every read. host_org_id
-- only records whose gym it is, for gym-only reach.
-- ============================================================
CREATE TABLE IF NOT EXISTS tournaments (
  id            TEXT PRIMARY KEY,
  host_org_id   TEXT REFERENCES organizations(id) ON DELETE SET NULL,
  created_by    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  tagline       TEXT,
  venue         TEXT,
  prize         TEXT,
  rules         TEXT,
  theme         TEXT NOT NULL DEFAULT 'ember',
  status        TEXT NOT NULL DEFAULT 'upcoming' CHECK (status IN ('upcoming','live','completed','cancelled')),
  -- public: join directly. private: listed, but the host accepts each request.
  visibility    TEXT NOT NULL DEFAULT 'public' CHECK (visibility IN ('public','private')),
  -- gym: only the host's gym can see it. everyone: anyone on Barbell (inter-gym).
  reach         TEXT NOT NULL DEFAULT 'gym' CHECK (reach IN ('gym','everyone')),
  -- staff: trainers and owners only; never shown to a client.
  audience      TEXT NOT NULL DEFAULT 'everyone' CHECK (audience IN ('everyone','staff')),
  code          TEXT NOT NULL UNIQUE,
  capacity      INTEGER,
  overall_positions      INTEGER NOT NULL DEFAULT 3,
  registration_opens_at  TEXT,
  registration_closes_at TEXT,
  withdraw_closes_at     TEXT,
  starts_at     TEXT,
  started_at    TEXT,
  completed_at  TEXT,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tournaments_status ON tournaments(status, starts_at);
CREATE INDEX IF NOT EXISTS idx_tournaments_org ON tournaments(host_org_id, status);

-- The prime host (role 'prime') plus co-hosts, who only count once they accept.
CREATE TABLE IF NOT EXISTS tournament_hosts (
  tournament_id TEXT NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role          TEXT NOT NULL DEFAULT 'cohost' CHECK (role IN ('prime','cohost')),
  status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','declined')),
  invited_by    TEXT,
  created_at    TEXT NOT NULL,
  responded_at  TEXT,
  PRIMARY KEY (tournament_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_tournament_hosts_user ON tournament_hosts(user_id, status);

-- One competition inside a tournament: squats, plank, tug of war.
CREATE TABLE IF NOT EXISTS tournament_events (
  id            TEXT PRIMARY KEY,
  tournament_id TEXT NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
  code          TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  kind          TEXT NOT NULL DEFAULT 'custom',
  -- reps/time_high/weight/distance/wins: higher wins. time_low: lower wins.
  metric        TEXT NOT NULL CHECK (metric IN ('reps','time_high','time_low','weight','distance','wins')),
  attempts      INTEGER NOT NULL DEFAULT 1,
  time_cap_sec  INTEGER,
  win_positions INTEGER NOT NULL DEFAULT 3,
  capacity      INTEGER,
  is_team       INTEGER NOT NULL DEFAULT 0,
  status        TEXT NOT NULL DEFAULT 'upcoming' CHECK (status IN ('upcoming','live','completed')),
  position      INTEGER NOT NULL DEFAULT 0,
  started_at    TEXT,
  finished_at   TEXT,
  created_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tournament_events_t ON tournament_events(tournament_id, position);

CREATE TABLE IF NOT EXISTS tournament_teams (
  id         TEXT PRIMARY KEY,
  event_id   TEXT NOT NULL REFERENCES tournament_events(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (event_id, name)
);

-- A person in a tournament. user_id NULL: a name the host typed, or a guest
-- who joined from the QR without an account. guest_key_hash lets that guest
-- see their own results, and claim them if they sign up later.
CREATE TABLE IF NOT EXISTS tournament_entrants (
  id            TEXT PRIMARY KEY,
  tournament_id TEXT NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
  user_id       TEXT REFERENCES users(id) ON DELETE SET NULL,
  name          TEXT NOT NULL,
  gym_label     TEXT,
  body_weight   REAL,
  gender        TEXT,
  status        TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','pending','declined','withdrawn')),
  source        TEXT NOT NULL DEFAULT 'manual',
  guest_key_hash TEXT,
  added_by      TEXT,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  UNIQUE (tournament_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_tournament_entrants_user ON tournament_entrants(user_id, status);

-- Which competitions an entrant is in.
CREATE TABLE IF NOT EXISTS tournament_entries (
  id         TEXT PRIMARY KEY,
  event_id   TEXT NOT NULL REFERENCES tournament_events(id) ON DELETE CASCADE,
  entrant_id TEXT NOT NULL REFERENCES tournament_entrants(id) ON DELETE CASCADE,
  team_id    TEXT REFERENCES tournament_teams(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  UNIQUE (event_id, entrant_id)
);
CREATE INDEX IF NOT EXISTS idx_tournament_entries_entrant ON tournament_entries(entrant_id);

-- A recorded attempt. subject_id is an entrant, or a team in a team event.
-- Only hosts can write here; self_recorded marks a host scoring themselves.
CREATE TABLE IF NOT EXISTS tournament_results (
  id            TEXT PRIMARY KEY,
  event_id      TEXT NOT NULL REFERENCES tournament_events(id) ON DELETE CASCADE,
  subject_id    TEXT NOT NULL,
  attempt       INTEGER NOT NULL DEFAULT 1,
  value         REAL NOT NULL,
  valid         INTEGER NOT NULL DEFAULT 1,
  self_recorded INTEGER NOT NULL DEFAULT 0,
  recorded_by   TEXT,
  recorded_at   TEXT NOT NULL,
  UNIQUE (event_id, subject_id, attempt)
);

-- Who changed what. In a contest where the host's word is final, a score that
-- was edited has to leave a trace.
CREATE TABLE IF NOT EXISTS tournament_audit (
  id            TEXT PRIMARY KEY,
  tournament_id TEXT NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
  actor_id      TEXT,
  action        TEXT NOT NULL,
  detail        TEXT,
  created_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tournament_audit_t ON tournament_audit(tournament_id, created_at);

-- ══════════════════════════════════════════════════════════════════════════
-- AI COMMUNICATION (follow-ups): automated calls, AI conversations, SMS and
-- WhatsApp to members. docs/FOLLOWUPS.md has the whole design.
--
-- A separately purchased add-on. Each PRODUCT has its own balance --
-- voice minutes, AI-conversation minutes, SMS segments, WhatsApp messages --
-- plus caller-line subscriptions (followup_line_terms). Every use is a
-- followup_ledger row tied to a job and a provider reference; a call HOLDS
-- capacity when it is placed and SETTLES on the provider's result, so an
-- unanswered call is never charged as a connected one.
-- ══════════════════════════════════════════════════════════════════════════

-- One row per gym. Calling hours are gym-local and clamped to 09:00-21:00
-- by the engine whatever is stored here.
CREATE TABLE IF NOT EXISTS followup_settings (
  org_id          TEXT PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  enabled         INTEGER NOT NULL DEFAULT 0,
  window_start    TEXT NOT NULL DEFAULT '10:00',
  window_end      TEXT NOT NULL DEFAULT '19:30',
  days_mask       TEXT NOT NULL DEFAULT '1111110',   -- Mon..Sun
  max_per_day     INTEGER NOT NULL DEFAULT 2,        -- calls per member per day, all campaigns (1-3)
  max_per_week    INTEGER NOT NULL DEFAULT 6,        -- contacts per member per week, all channels
  language        TEXT NOT NULL DEFAULT 'en',        -- the gym's default language
  languages_json  TEXT,                              -- enabled languages per channel: { voice:[], agent:[], sms:[], whatsapp:[] }
  voices_json     TEXT,                              -- default voice per language: { en: voiceId }
  lines_json      TEXT,                              -- the gym's rewording of the fixed spoken lines, per language
  gym_display_name TEXT,
  whatsapp_from   TEXT,                              -- the gym's WhatsApp sender (separate from its calling numbers)
  sms_header      TEXT,                              -- DLT-registered sender header
  dlt_entity_id   TEXT,                              -- DLT principal entity id
  monthly_cap_inr REAL,                              -- owner's spending cap on usage per month (NULL = none)
  compliance_json TEXT,                              -- owner's confirmations (registration, consent basis), versioned
  last_tick_at    TEXT,
  updated_at      TEXT NOT NULL
);

-- Caller lines: registered business numbers the platform rents and assigns
-- (from the admin console). Several per gym, optionally per branch. A member
-- is called from ONE of them every time (followup_member_prefs.number_id) and
-- moves only when that line is retired or outside paid capacity -- never
-- because they blocked or ignored it.
CREATE TABLE IF NOT EXISTS followup_numbers (
  id              TEXT PRIMARY KEY,
  org_id          TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  branch_id       TEXT REFERENCES branches(id) ON DELETE SET NULL,
  number          TEXT NOT NULL,
  label           TEXT,
  provider        TEXT NOT NULL DEFAULT 'exotel',
  number_type     TEXT,                              -- e.g. 140-series, landline, mobile
  agent_phone_id  TEXT,                              -- the number's id in ElevenLabs (AI conversations)
  is_primary      INTEGER NOT NULL DEFAULT 0,
  health          TEXT NOT NULL DEFAULT 'ok' CHECK (health IN ('ok','flagged')),
  status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','retired')),
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  UNIQUE (org_id, number)
);
CREATE INDEX IF NOT EXISTS idx_followup_numbers_org ON followup_numbers(org_id, status);

-- Paid line capacity: "N numbers for D days". While a gym has capacity its
-- first N active numbers are used; without it, calls use the shared line.
CREATE TABLE IF NOT EXISTS followup_line_terms (
  id              TEXT PRIMARY KEY,
  org_id          TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  lines           INTEGER NOT NULL,
  starts_at       TEXT NOT NULL,
  ends_at         TEXT NOT NULL,
  order_id        TEXT,
  created_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_followup_line_terms_org ON followup_line_terms(org_id, ends_at);

-- Script Studio. A script is one language variant; variants of the same
-- message share group_id. channel_type: voice (read aloud) or text (SMS).
CREATE TABLE IF NOT EXISTS followup_scripts (
  id              TEXT PRIMARY KEY,
  org_id          TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  group_id        TEXT NOT NULL,
  name            TEXT NOT NULL,
  purpose         TEXT NOT NULL DEFAULT 'general',
  channel_type    TEXT NOT NULL DEFAULT 'voice' CHECK (channel_type IN ('voice','text')),
  language        TEXT NOT NULL DEFAULT 'en',
  body            TEXT NOT NULL,
  version         INTEGER NOT NULL DEFAULT 1,
  approved_at     TEXT,                              -- owner approved this variant for use
  approved_by     TEXT,
  created_by      TEXT,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  UNIQUE (group_id, language)
);
CREATE INDEX IF NOT EXISTS idx_followup_scripts_org ON followup_scripts(org_id, group_id);

CREATE TABLE IF NOT EXISTS followup_script_versions (
  id              TEXT PRIMARY KEY,
  org_id          TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  script_id       TEXT NOT NULL REFERENCES followup_scripts(id) ON DELETE CASCADE,
  version         INTEGER NOT NULL,
  body            TEXT NOT NULL,
  created_by      TEXT,
  created_at      TEXT NOT NULL,
  UNIQUE (script_id, version)
);

-- WhatsApp templates (Meta-approved before use). Variants share group_id.
CREATE TABLE IF NOT EXISTS followup_templates (
  id              TEXT PRIMARY KEY,
  org_id          TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  group_id        TEXT NOT NULL,
  name            TEXT NOT NULL,
  purpose         TEXT NOT NULL DEFAULT 'general',
  body            TEXT NOT NULL,
  language        TEXT NOT NULL DEFAULT 'en',
  category        TEXT NOT NULL DEFAULT 'UTILITY' CHECK (category IN ('UTILITY','MARKETING')),
  provider_name   TEXT,
  status          TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','pending','approved','rejected','paused','disabled')),
  rejection_reason TEXT,
  submitted_at    TEXT,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_followup_templates_org ON followup_templates(org_id, group_id);

-- SMS templates. In India every commercial SMS needs a DLT-registered
-- template; the owner registers it on a DLT portal and enters its id here.
CREATE TABLE IF NOT EXISTS followup_sms_templates (
  id              TEXT PRIMARY KEY,
  org_id          TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  group_id        TEXT NOT NULL,
  name            TEXT NOT NULL,
  purpose         TEXT NOT NULL DEFAULT 'general',
  body            TEXT NOT NULL,
  language        TEXT NOT NULL DEFAULT 'en',
  dlt_template_id TEXT,
  sms_type        TEXT NOT NULL DEFAULT 'transactional' CHECK (sms_type IN ('transactional','promotional')),
  status          TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','disabled')),
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_followup_sms_templates_org ON followup_sms_templates(org_id, group_id);

-- Conversational agents (a separate, premium product). Knowledge and FAQs are
-- the ONLY facts the agent may state; every saved change is a new version.
CREATE TABLE IF NOT EXISTS followup_agents (
  id              TEXT PRIMARY KEY,
  org_id          TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name            TEXT NOT NULL,
  language        TEXT NOT NULL DEFAULT 'en',
  voice_id        TEXT,
  greeting        TEXT,
  purpose         TEXT,
  knowledge       TEXT,
  faqs_json       TEXT,
  version         INTEGER NOT NULL DEFAULT 1,
  provider        TEXT,                              -- who runs it (providers/index.js): elevenlabs | http | test
  provider_agent_id TEXT,
  provider_hash   TEXT,
  status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_followup_agents_org ON followup_agents(org_id);

CREATE TABLE IF NOT EXISTS followup_agent_versions (
  id              TEXT PRIMARY KEY,
  org_id          TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  agent_id        TEXT NOT NULL REFERENCES followup_agents(id) ON DELETE CASCADE,
  version         INTEGER NOT NULL,
  snapshot_json   TEXT NOT NULL,
  created_by      TEXT,
  created_at      TEXT NOT NULL,
  UNIQUE (agent_id, version)
);

-- Voices a gym can use: picked from the library, designed from a
-- description, or cloned WITH the speaker's recorded authorization.
CREATE TABLE IF NOT EXISTS followup_voices (
  id              TEXT PRIMARY KEY,
  org_id          TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  provider_voice_id TEXT NOT NULL,                  -- provider-qualified: "elevenlabs:...", "sarvam:priya", "http:..."
  provider        TEXT NOT NULL DEFAULT 'elevenlabs',
  name            TEXT NOT NULL,
  source          TEXT NOT NULL DEFAULT 'library' CHECK (source IN ('library','designed','cloned')),
  description     TEXT,
  authorization_json TEXT,                           -- cloned voices: who authorised, the statement, when, by whom
  deleted_at      TEXT,
  created_at      TEXT NOT NULL,
  UNIQUE (org_id, provider_voice_id)
);

-- Campaigns ("automations"). sequence_json is the ordered channels for each
-- contact step, e.g. [{"channel":"whatsapp"},{"channel":"call","after_hours":4}].
CREATE TABLE IF NOT EXISTS followup_rules (
  id              TEXT PRIMARY KEY,
  org_id          TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  branch_id       TEXT REFERENCES branches(id) ON DELETE SET NULL,
  name            TEXT NOT NULL,
  kind            TEXT NOT NULL CHECK (kind IN ('missed_visits','membership_ending','payment_due','onboarding')),
  status          TEXT NOT NULL DEFAULT 'paused' CHECK (status IN ('active','paused')),
  config_json     TEXT NOT NULL,
  sequence_json   TEXT NOT NULL,
  per_day         INTEGER NOT NULL DEFAULT 1,        -- call attempts on a contact day while unanswered (1-3)
  gap_hours       INTEGER NOT NULL DEFAULT 3,
  language        TEXT NOT NULL DEFAULT 'en',        -- fallback when the member has no enabled preference
  voice_tier      TEXT NOT NULL DEFAULT 'standard',  -- which voice-call tier (price book) this campaign uses
  agent_tier      TEXT NOT NULL DEFAULT 'advanced',  -- which AI-conversation tier
  voice_id        TEXT,
  script_group_id TEXT,                              -- voice message (followup_scripts, voice)
  sms_group_id    TEXT,                              -- followup_sms_templates
  template_group_id TEXT,                            -- followup_templates (WhatsApp)
  agent_id        TEXT REFERENCES followup_agents(id) ON DELETE SET NULL,
  ends_on         TEXT,                              -- gym-day key; no contact after it
  budget_json     TEXT,                              -- caps on units this campaign may spend
  created_by      TEXT,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_followup_rules_org ON followup_rules(org_id);

-- A member's communication preferences and permissions, per channel.
-- No permission (NULL) = not contacted on that channel. An opt-out is set by
-- the member (keypad 9, STOP, the app) and cleared only by the member.
CREATE TABLE IF NOT EXISTS followup_member_prefs (
  client_id       TEXT PRIMARY KEY REFERENCES clients(id) ON DELETE CASCADE,
  org_id          TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  call_consent    TEXT CHECK (call_consent IS NULL OR call_consent IN ('granted','refused')),
  sms_consent     TEXT CHECK (sms_consent IS NULL OR sms_consent IN ('granted','refused')),
  wa_consent      TEXT CHECK (wa_consent IS NULL OR wa_consent IN ('granted','refused')),
  call_opted_out_at TEXT,
  sms_opted_out_at  TEXT,
  wa_opted_out_at   TEXT,
  human_only      INTEGER NOT NULL DEFAULT 0,         -- member wants a person, never an automated call
  language        TEXT,                               -- preferred language (only if the member chose it)
  window_start    TEXT,                               -- preferred contact window, gym-local
  window_end      TEXT,
  paused_until    TEXT,                               -- gym-day key
  max_per_day     INTEGER,
  number_id       TEXT REFERENCES followup_numbers(id) ON DELETE SET NULL,
  updated_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_followup_prefs_org ON followup_member_prefs(org_id);

-- Every consent change, append-only: the evidence trail.
CREATE TABLE IF NOT EXISTS followup_consent_log (
  id              TEXT PRIMARY KEY,
  org_id          TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  client_id       TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  channel         TEXT NOT NULL CHECK (channel IN ('call','sms','whatsapp','all')),
  action          TEXT NOT NULL CHECK (action IN ('granted','refused','opted_out','opted_in','withdrawn')),
  source          TEXT NOT NULL,                      -- member | owner | keypad | sms | whatsapp | agent
  purpose         TEXT,
  evidence        TEXT,                               -- e.g. "Signed membership form", "Pressed 9 on call fj_..."
  policy_version  TEXT,
  actor_id        TEXT,
  created_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_followup_consent_member ON followup_consent_log(client_id, created_at);

-- Every call, AI conversation, SMS and WhatsApp message, planned to outcome.
CREATE TABLE IF NOT EXISTS followup_jobs (
  id              TEXT PRIMARY KEY,
  org_id          TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  branch_id       TEXT,
  rule_id         TEXT REFERENCES followup_rules(id) ON DELETE SET NULL,
  client_id       TEXT REFERENCES clients(id) ON DELETE CASCADE,
  channel         TEXT NOT NULL CHECK (channel IN ('call','agent','sms','whatsapp')),
  is_test         INTEGER NOT NULL DEFAULT 0,
  dedupe_key      TEXT NOT NULL UNIQUE,
  cycle_key       TEXT,
  step_key        TEXT,
  seq_index       INTEGER NOT NULL DEFAULT 0,
  day_key         TEXT NOT NULL,
  attempt         INTEGER NOT NULL DEFAULT 1,
  language        TEXT,
  status          TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','dialing','answered','completed','no_answer','busy','failed','skipped','sent','delivered','read')),
  outcome         TEXT,
  digits          TEXT,
  summary         TEXT,
  message_text    TEXT,
  to_number       TEXT,
  from_number     TEXT,
  provider        TEXT,
  provider_ref    TEXT,
  audio_json      TEXT,
  unit            TEXT,
  units_held      REAL NOT NULL DEFAULT 0,
  units           REAL NOT NULL DEFAULT 0,
  segments        INTEGER,
  duration_secs   INTEGER,
  error           TEXT,
  variables_json  TEXT,
  created_at      TEXT NOT NULL,
  dialed_at       TEXT,
  ended_at        TEXT,
  updated_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_followup_jobs_org ON followup_jobs(org_id, created_at);
CREATE INDEX IF NOT EXISTS idx_followup_jobs_member ON followup_jobs(client_id, day_key);
CREATE INDEX IF NOT EXISTS idx_followup_jobs_status ON followup_jobs(status, created_at);
CREATE INDEX IF NOT EXISTS idx_followup_jobs_ref ON followup_jobs(provider_ref);
-- Load-tested (docs/AI_COMMUNICATION_PRODUCTION_READINESS.md): every tick reads
-- one gym's last 120 days of jobs, and every inbound WhatsApp reply finds the
-- member's latest message by number. Without these both are full-table scans
-- that grow with EVERY gym on the platform.
CREATE INDEX IF NOT EXISTS idx_followup_jobs_org_day ON followup_jobs(org_id, day_key);
CREATE INDEX IF NOT EXISTS idx_followup_jobs_to ON followup_jobs(to_number, channel, created_at);

-- Human follow-ups: a member asked for a person.
CREATE TABLE IF NOT EXISTS followup_callbacks (
  id              TEXT PRIMARY KEY,
  org_id          TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  branch_id       TEXT,
  client_id       TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  phone           TEXT,
  rule_id         TEXT,
  job_id          TEXT,
  channel         TEXT,
  reason          TEXT,
  requested_time  TEXT,
  assigned_to     TEXT REFERENCES users(id) ON DELETE SET NULL,
  priority        TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('normal','high')),
  status          TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','assigned','in_progress','completed','unreachable','cancelled')),
  note            TEXT,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  closed_at       TEXT
);
CREATE INDEX IF NOT EXISTS idx_followup_callbacks_org ON followup_callbacks(org_id, status);

-- Spoken audio, cached by what was said and in which voice.
CREATE TABLE IF NOT EXISTS followup_audio (
  id              TEXT PRIMARY KEY,
  org_id          TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  hash            TEXT NOT NULL,
  voice_id        TEXT NOT NULL,
  model_id        TEXT,
  chars           INTEGER NOT NULL DEFAULT 0,
  data_b64        TEXT NOT NULL,
  bytes           INTEGER NOT NULL DEFAULT 0,
  created_at      TEXT NOT NULL,
  last_used_at    TEXT NOT NULL,
  UNIQUE (org_id, hash)
);

-- Balances: one row per gym and product unit -- "voice:premium",
-- "voice:standard", "agent:advanced", "sms", "whatsapp" (the units come from
-- the price book's tiers, so a new tier needs no migration) -- with the
-- pre-tax INR value paid for what is left: deferred, not-yet-earned revenue.
-- The CHECKs are a backstop under the conditional UPDATEs in wallet.js: no
-- code path, race or operator adjustment can leave a negative balance.
CREATE TABLE IF NOT EXISTS followup_balances (
  org_id          TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  unit            TEXT NOT NULL,
  balance         REAL NOT NULL DEFAULT 0 CHECK (balance >= 0),
  value           REAL NOT NULL DEFAULT 0 CHECK (value >= 0),
  updated_at      TEXT NOT NULL,
  PRIMARY KEY (org_id, unit)
);

-- Append-only usage ledger. hold = capacity reserved for a call in progress;
-- release = a hold given back; usage = settled consumption (charge_inr is the
-- revenue it earned, cost_estimate what it cost the platform).
CREATE TABLE IF NOT EXISTS followup_ledger (
  id              TEXT PRIMARY KEY,
  org_id          TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  unit            TEXT NOT NULL,                     -- a balance unit (see followup_balances)
  delta           REAL NOT NULL,
  reason          TEXT NOT NULL CHECK (reason IN ('purchase','hold','release','usage','refund','trial','adjustment')),
  job_id          TEXT,
  order_id        TEXT,
  rule_id         TEXT,
  provider        TEXT,
  provider_ref    TEXT,
  charge_inr      REAL NOT NULL DEFAULT 0,
  cost_estimate   REAL,
  pricing_version INTEGER,
  note            TEXT,
  created_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_followup_ledger_org ON followup_ledger(org_id, created_at);
CREATE INDEX IF NOT EXISTS idx_followup_ledger_job ON followup_ledger(job_id);
-- DURABLE IDEMPOTENCY. A job has at most one hold, one release, one usage and
-- one refund row. The checks in wallet.js run under a row lock (Postgres), and
-- this index is the guarantee underneath them: a duplicate or concurrent
-- provider callback can never charge, release or refund the same job twice.
-- A plain CREATE UNIQUE INDEX (not part of CREATE TABLE) so it also lands on
-- a database where the table already exists.
CREATE UNIQUE INDEX IF NOT EXISTS ux_followup_ledger_job_reason ON followup_ledger(job_id, reason) WHERE job_id IS NOT NULL;
-- Per-campaign budget totals (engine.loadHistory) without scanning the ledger.
CREATE INDEX IF NOT EXISTS idx_followup_ledger_rule ON followup_ledger(org_id, rule_id, reason);

-- Purchases. Their own order table, like barbell_plan_orders.
CREATE TABLE IF NOT EXISTS followup_orders (
  id              TEXT PRIMARY KEY,
  org_id          TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id         TEXT,
  pack_id         TEXT NOT NULL,
  quantity        INTEGER NOT NULL DEFAULT 1,
  pack_json       TEXT NOT NULL,                      -- what was bought, priced at the time
  pricing_version INTEGER,
  amount          REAL NOT NULL,                      -- charged, including tax
  tax_amount      REAL NOT NULL DEFAULT 0,
  currency        TEXT NOT NULL DEFAULT 'INR',
  provider        TEXT,
  provider_order_id TEXT,
  provider_payment_id TEXT,
  status          TEXT NOT NULL DEFAULT 'CREATED' CHECK (status IN ('CREATED','SUCCESS','FAILED','CANCELLED')),
  invoice_number  TEXT,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_followup_orders_org ON followup_orders(org_id, created_at);
CREATE INDEX IF NOT EXISTS idx_followup_orders_provider ON followup_orders(provider_order_id);

-- The platform's price book, versioned (founder-edited in the admin console).
-- The highest version is current; orders keep the version they were sold at.
-- Platform-level like coupons: no org_id, no tenant policy.
CREATE TABLE IF NOT EXISTS followup_price_versions (
  id              TEXT PRIMARY KEY,
  version         INTEGER NOT NULL UNIQUE,
  config_json     TEXT NOT NULL,
  created_by      TEXT,
  created_at      TEXT NOT NULL
);

-- Platform-wide switches (founder): pause all outbound, pause a provider.
CREATE TABLE IF NOT EXISTS followup_platform (
  id              TEXT PRIMARY KEY,
  paused          INTEGER NOT NULL DEFAULT 0,
  paused_channels TEXT,                               -- JSON array, e.g. ["sms"]
  updated_by      TEXT,
  updated_at      TEXT NOT NULL
);

-- Owner-side changes to AI Communication (settings, the compliance checklist,
-- campaigns, caller-number labels): who changed what, when, before and after.
-- Founder actions are in admin_audit_logs; consent changes are in
-- followup_consent_log. Values pass through a redactor before they are stored.
CREATE TABLE IF NOT EXISTS followup_audit (
  id              TEXT PRIMARY KEY,
  org_id          TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  actor_id        TEXT REFERENCES users(id) ON DELETE SET NULL,
  actor_role      TEXT,
  action          TEXT NOT NULL,
  entity_type     TEXT,
  entity_id       TEXT,
  before_json     TEXT,
  after_json      TEXT,
  created_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_followup_audit_org ON followup_audit(org_id, created_at);

-- ============================================================
-- MANAGER PORTAL -- the gym's front office: members, memberships and the
-- money taken at the desk. Columns added to existing tables (packages,
-- subscriptions, payments, clients, gym_memberships, gym_settings) are in
-- backend/scripts/lib/managerPortalSchema.js; the tables below are new.
-- ============================================================

-- Corrections and refunds against money already recorded. A payments row
-- is never edited or deleted once written: a mistake is corrected by a
-- signed adjustment that points at it, with a reason and the person who
-- made it. What a member has paid = SUM(payments) + SUM(adjustments).
CREATE TABLE IF NOT EXISTS payment_adjustments (
  id              TEXT PRIMARY KEY,
  org_id          TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  client_id       TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  subscription_id TEXT REFERENCES subscriptions(id) ON DELETE SET NULL,
  payment_id      TEXT REFERENCES payments(id) ON DELETE SET NULL,
  kind            TEXT NOT NULL CHECK (kind IN ('REFUND','CORRECTION')),
  amount          REAL NOT NULL,            -- signed: negative takes money off what was paid
  method          TEXT,
  reason          TEXT NOT NULL,
  created_by      TEXT NOT NULL REFERENCES users(id),
  idempotency_key TEXT,
  created_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_payadj_org ON payment_adjustments(org_id, created_at);
CREATE INDEX IF NOT EXISTS idx_payadj_sub ON payment_adjustments(subscription_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_payadj_idem ON payment_adjustments(org_id, idempotency_key) WHERE idempotency_key IS NOT NULL;

-- Everything a gym's staff did to its members, memberships, money and
-- staff accounts. Append-only: no route updates or deletes a row here.
CREATE TABLE IF NOT EXISTS gym_audit_logs (
  id          TEXT PRIMARY KEY,
  org_id      TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  actor_id    TEXT REFERENCES users(id) ON DELETE SET NULL,
  actor_role  TEXT,
  action      TEXT NOT NULL,
  entity_type TEXT,
  entity_id   TEXT,
  before_json TEXT,
  after_json  TEXT,
  ip          TEXT,
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_gym_audit_org ON gym_audit_logs(org_id, created_at);
CREATE INDEX IF NOT EXISTS idx_gym_audit_entity ON gym_audit_logs(entity_type, entity_id);

-- Single-use links that let a person set their own password: a member the
-- front desk registered, or a manager the owner invited. Same design as
-- account_tokens (only sha256 of the secret is stored; consumed by an
-- atomic conditional UPDATE), in its own table because these are issued
-- BY a gym, for its own people, and are audited as such.
CREATE TABLE IF NOT EXISTS account_invites (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  org_id      TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('MEMBER','MANAGER')),
  token_hash  TEXT NOT NULL UNIQUE,
  status      TEXT NOT NULL DEFAULT 'AVAILABLE' CHECK (status IN ('AVAILABLE','CONSUMED','REVOKED')),
  expires_at  TEXT NOT NULL,
  consumed_at TEXT,
  created_by  TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_account_invites_user ON account_invites(user_id, status);

-- Notes the front desk keeps about a member. Visible to the gym's staff,
-- never to the member.
CREATE TABLE IF NOT EXISTS member_notes (
  id          TEXT PRIMARY KEY,
  org_id      TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  client_id   TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  body        TEXT NOT NULL,
  created_by  TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_member_notes_client ON member_notes(client_id, created_at);

-- Enquiries: people who asked about the gym and are not members yet (walk-in,
-- phone, Instagram, a referral). The front desk follows them up until they
-- join (converted_client_id) or are marked lost. No account exists for a
-- lead; registering them goes through the normal member registration.
CREATE TABLE IF NOT EXISTS gym_leads (
  id                  TEXT PRIMARY KEY,
  org_id              TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name                TEXT NOT NULL,
  phone               TEXT NOT NULL,
  email               TEXT,
  source              TEXT NOT NULL DEFAULT 'walk_in',
  interest            TEXT,
  status              TEXT NOT NULL DEFAULT 'NEW' CHECK (status IN ('NEW','CONTACTED','TRIAL','CONVERTED','LOST')),
  next_follow_up      TEXT,
  notes               TEXT,
  lost_reason         TEXT,
  converted_client_id TEXT REFERENCES clients(id) ON DELETE SET NULL,
  assigned_to         TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_by          TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at          TEXT NOT NULL,
  updated_at          TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_gym_leads_org ON gym_leads(org_id, status, next_follow_up);

-- ============================================================
-- GYM DOCUMENTS: waivers, contracts and policies a gym asks its members to
-- accept (docs/GYM_OPERATIONS.md §5.3). Completely separate from the
-- platform's own terms (users.terms_*), which are SK OS's, not the gym's.
--
-- Integrity rules (enforced in services/documents/* AND, for the two that
-- matter most, by triggers in backend/scripts/lib/gymOperationsSchema.js):
--   * a published version's content never changes -- a change is a new
--     version, so every signature points at exactly the text it accepted;
--   * a signature's evidence never changes -- a signature row can only move
--     VALID -> SUPERSEDED (signed again / new version) or VALID -> REVOKED.
-- These records are an electronic acceptance record, not a certified
-- digital signature; the product never claims legal validity.
-- ============================================================

-- One document a gym maintains (its text lives in versions).
--   requirement   ALL_MEMBERS  every member of the gym must accept it
--                 ASSIGNED     only members it is assigned to
--   required_for_booking / required_for_checkin  gates read by class booking
--                 and QR check-in (later features); 0 = informational only
--   renewal_months  a signature lapses this many months after signing
--                 (NULL = never lapses)
--   branch_id     NULL = the whole gym; otherwise one branch's document
--   current_version_id  the published version members sign (no FK: it
--                 points into gym_document_versions, which points back here)
CREATE TABLE IF NOT EXISTS gym_documents (
  id                   TEXT PRIMARY KEY,
  org_id               TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  kind                 TEXT NOT NULL CHECK (kind IN ('WAIVER','CONTRACT','POLICY')),
  title                TEXT NOT NULL,
  description          TEXT,
  status               TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','ARCHIVED')),
  requirement          TEXT NOT NULL DEFAULT 'ASSIGNED' CHECK (requirement IN ('ALL_MEMBERS','ASSIGNED')),
  required_for_booking INTEGER NOT NULL DEFAULT 0,
  required_for_checkin INTEGER NOT NULL DEFAULT 0,
  renewal_months       INTEGER CHECK (renewal_months IS NULL OR (renewal_months >= 1 AND renewal_months <= 120)),
  branch_id            TEXT REFERENCES branches(id) ON DELETE SET NULL,
  current_version_id   TEXT,
  created_by           TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at           TEXT NOT NULL,
  updated_at           TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_gym_documents_org ON gym_documents(org_id, status);

-- Every version of a document. DRAFT is editable and deletable; PUBLISHED is
-- the one members sign (at most one per document); SUPERSEDED is a previous
-- published version, kept forever so old signatures stay readable.
--   format TEXT  body_text holds plain text (rendered as text, never HTML)
--   format PDF   file_key points at private storage (documents/<org>/...)
--   content_sha256  hash of the text or of the PDF bytes, fixed at publish
--   requires_resign  1 = publishing this version asks everyone who signed
--                 an earlier one to sign again; 0 = a minor correction
CREATE TABLE IF NOT EXISTS gym_document_versions (
  id              TEXT PRIMARY KEY,
  org_id          TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  document_id     TEXT NOT NULL REFERENCES gym_documents(id) ON DELETE CASCADE,
  version_number  INTEGER NOT NULL,
  format          TEXT NOT NULL CHECK (format IN ('TEXT','PDF')),
  body_text       TEXT,
  file_key        TEXT,
  file_name       TEXT,
  file_size       INTEGER,
  content_sha256  TEXT,
  status          TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','PUBLISHED','SUPERSEDED')),
  requires_resign INTEGER NOT NULL DEFAULT 1,
  change_note     TEXT,
  created_by      TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  published_by    TEXT REFERENCES users(id) ON DELETE SET NULL,
  published_at    TEXT,
  UNIQUE (document_id, version_number)
);
CREATE INDEX IF NOT EXISTS idx_gym_doc_versions_doc ON gym_document_versions(document_id, status);
-- One open draft and one published version per document, at most.
CREATE UNIQUE INDEX IF NOT EXISTS idx_gym_doc_versions_one_draft ON gym_document_versions(document_id) WHERE status = 'DRAFT';
CREATE UNIQUE INDEX IF NOT EXISTS idx_gym_doc_versions_one_published ON gym_document_versions(document_id) WHERE status = 'PUBLISHED';

-- Which members an ASSIGNED document applies to. Removing an assignment
-- marks it REMOVED (history kept) rather than deleting the row.
CREATE TABLE IF NOT EXISTS gym_document_assignments (
  id           TEXT PRIMARY KEY,
  org_id       TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  document_id  TEXT NOT NULL REFERENCES gym_documents(id) ON DELETE CASCADE,
  client_id    TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  status       TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','REMOVED')),
  due_on       TEXT,
  note         TEXT,
  assigned_by  TEXT REFERENCES users(id) ON DELETE SET NULL,
  assigned_at  TEXT NOT NULL,
  removed_by   TEXT REFERENCES users(id) ON DELETE SET NULL,
  removed_at   TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_gym_doc_assign_active ON gym_document_assignments(document_id, client_id) WHERE status = 'ACTIVE';
CREATE INDEX IF NOT EXISTS idx_gym_doc_assign_client ON gym_document_assignments(client_id, status);

-- One row per acceptance: the evidence of who accepted exactly which
-- version, when, from where, with which words. Append-only; see the
-- integrity rules above. Deleted only with the member or the gym itself.
--   consent_text    the exact sentence the member ticked, as the server
--                   showed it
--   content_sha256  the signed version's hash, copied at signing
--   signature_image optional drawn signature (PNG data URL, size-capped),
--                   kept in the database so records work without S3
--   expires_at      signed_at + renewal_months, fixed at signing (NULL = never)
--   evidence_sha256 SHA-256 over the canonical evidence fields
--   revoked_by / superseded_by_id are plain ids, not foreign keys, so that
--                   deleting a staff account never rewrites a signature row
CREATE TABLE IF NOT EXISTS gym_document_signatures (
  id               TEXT PRIMARY KEY,
  org_id           TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  document_id      TEXT NOT NULL REFERENCES gym_documents(id) ON DELETE CASCADE,
  version_id       TEXT NOT NULL REFERENCES gym_document_versions(id),
  version_number   INTEGER NOT NULL,
  client_id        TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  user_id          TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  signer_name      TEXT NOT NULL,
  signer_email     TEXT,
  consent_text     TEXT NOT NULL,
  content_sha256   TEXT NOT NULL,
  signature_image  TEXT,
  signed_at        TEXT NOT NULL,
  ip               TEXT,
  user_agent       TEXT,
  expires_at       TEXT,
  evidence_sha256  TEXT NOT NULL,
  status           TEXT NOT NULL DEFAULT 'VALID' CHECK (status IN ('VALID','SUPERSEDED','REVOKED')),
  superseded_at    TEXT,
  superseded_by_id TEXT,
  revoked_at       TEXT,
  revoked_by       TEXT,
  revoke_reason    TEXT,
  -- Where the member signed: their own app (MEMBER) or in person on the
  -- gym's device (DESK). A desk signature is still the member's own: they
  -- type their own name; recorded_by is the staff account that opened the
  -- form for them (no foreign key, so removing that account later never
  -- touches the signed evidence). Both are part of the evidence hash.
  source           TEXT NOT NULL DEFAULT 'MEMBER' CHECK (source IN ('MEMBER','DESK')),
  recorded_by      TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_gym_doc_sig_valid ON gym_document_signatures(document_id, client_id) WHERE status = 'VALID';
CREATE INDEX IF NOT EXISTS idx_gym_doc_sig_client ON gym_document_signatures(client_id, signed_at);
CREATE INDEX IF NOT EXISTS idx_gym_doc_sig_doc ON gym_document_signatures(document_id, status);

-- Staff asked members to accept a document again (e.g. annually). A
-- signature older than the latest request that covers the member reads as
-- "re-sign requested". client_id NULL = everyone the document applies to.
CREATE TABLE IF NOT EXISTS gym_document_renewals (
  id            TEXT PRIMARY KEY,
  org_id        TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  document_id   TEXT NOT NULL REFERENCES gym_documents(id) ON DELETE CASCADE,
  client_id     TEXT REFERENCES clients(id) ON DELETE CASCADE,
  note          TEXT,
  requested_by  TEXT REFERENCES users(id) ON DELETE SET NULL,
  requested_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_gym_doc_renewals_doc ON gym_document_renewals(document_id, requested_at);

-- ============================================================
-- CLASS BOOKING (docs/GYM_OPERATIONS.md §5.4) -- group classes and 1:1
-- appointments on one engine.
--
--   class_types      what is taught ("Morning HIIT"); the defaults a new
--                    schedule or session starts from.
--   class_schedules  a weekly slot: weekday + local start time at a branch,
--                    taught by a trainer. Sessions are generated from it
--                    for its booking window (lazily: there is no scheduler),
--                    idempotently thanks to UNIQUE(schedule_id, local_date).
--   class_sessions   one occurrence people book: starts_at/ends_at in UTC,
--                    plus the local date and time it was generated for.
--                    schedule_id NULL = a one-off (an extra class, or a 1:1
--                    appointment: kind 'PT', capacity 1).
--   class_bookings   one member's place in one session.
--
-- Integrity the database enforces, whatever the code path:
--   * booked_count never exceeds capacity, waitlisted_count never exceeds
--     waitlist_capacity (CHECKs) -- the seat counters ARE the capacity
--     control: a booking takes a seat with a conditional UPDATE that only
--     succeeds while one is free, which on PostgreSQL also row-locks the
--     session so concurrent bookers queue instead of overbooking;
--   * one active booking per member per session (partial unique index), so
--     a double tap or two devices can never book the same member twice.
-- booked_count counts seats taken: BOOKED, ATTENDED and NO_SHOW.
-- weekday: 0 = Sunday ... 6 = Saturday (utils/time.js weekDay()).
-- ============================================================
CREATE TABLE IF NOT EXISTS class_types (
  id                   TEXT PRIMARY KEY,
  org_id               TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name                 TEXT NOT NULL,
  description          TEXT,
  category             TEXT,
  color                TEXT,
  default_duration_min INTEGER NOT NULL DEFAULT 60 CHECK (default_duration_min BETWEEN 5 AND 480),
  default_capacity     INTEGER NOT NULL DEFAULT 20 CHECK (default_capacity BETWEEN 1 AND 500),
  status               TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','ARCHIVED')),
  created_by           TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at           TEXT NOT NULL,
  updated_at           TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_class_types_org ON class_types(org_id, status);

CREATE TABLE IF NOT EXISTS class_schedules (
  id                  TEXT PRIMARY KEY,
  org_id              TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  class_type_id       TEXT NOT NULL REFERENCES class_types(id) ON DELETE CASCADE,
  branch_id           TEXT REFERENCES branches(id) ON DELETE SET NULL,
  trainer_id          TEXT REFERENCES users(id) ON DELETE SET NULL,
  weekday             INTEGER NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  start_time          TEXT NOT NULL,
  duration_min        INTEGER NOT NULL CHECK (duration_min BETWEEN 5 AND 480),
  capacity            INTEGER NOT NULL CHECK (capacity BETWEEN 1 AND 500),
  waitlist_capacity   INTEGER NOT NULL DEFAULT 0 CHECK (waitlist_capacity BETWEEN 0 AND 500),
  booking_window_days INTEGER NOT NULL DEFAULT 14 CHECK (booking_window_days BETWEEN 1 AND 60),
  cancel_cutoff_min   INTEGER NOT NULL DEFAULT 120 CHECK (cancel_cutoff_min BETWEEN 0 AND 10080),
  valid_from          TEXT NOT NULL,
  valid_until         TEXT,
  generated_until     TEXT,
  status              TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','ENDED')),
  created_by          TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at          TEXT NOT NULL,
  updated_at          TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_class_schedules_org ON class_schedules(org_id, status);

CREATE TABLE IF NOT EXISTS class_sessions (
  id                  TEXT PRIMARY KEY,
  org_id              TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  class_type_id       TEXT NOT NULL REFERENCES class_types(id) ON DELETE CASCADE,
  schedule_id         TEXT REFERENCES class_schedules(id) ON DELETE SET NULL,
  kind                TEXT NOT NULL DEFAULT 'GROUP' CHECK (kind IN ('GROUP','PT')),
  branch_id           TEXT REFERENCES branches(id) ON DELETE SET NULL,
  trainer_id          TEXT REFERENCES users(id) ON DELETE SET NULL,
  starts_at           TEXT NOT NULL,
  ends_at             TEXT NOT NULL,
  local_date          TEXT NOT NULL,
  local_time          TEXT NOT NULL,
  timezone            TEXT NOT NULL,
  capacity            INTEGER NOT NULL CHECK (capacity BETWEEN 1 AND 500),
  booked_count        INTEGER NOT NULL DEFAULT 0,
  waitlist_capacity   INTEGER NOT NULL DEFAULT 0 CHECK (waitlist_capacity BETWEEN 0 AND 500),
  waitlisted_count    INTEGER NOT NULL DEFAULT 0,
  booking_window_days INTEGER NOT NULL DEFAULT 14,
  cancel_cutoff_min   INTEGER NOT NULL DEFAULT 120,
  notes               TEXT,
  status              TEXT NOT NULL DEFAULT 'SCHEDULED' CHECK (status IN ('SCHEDULED','CANCELLED')),
  cancel_reason       TEXT,
  cancelled_at        TEXT,
  cancelled_by        TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_by          TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at          TEXT NOT NULL,
  updated_at          TEXT NOT NULL,
  CHECK (booked_count >= 0 AND booked_count <= capacity),
  CHECK (waitlisted_count >= 0 AND waitlisted_count <= waitlist_capacity),
  UNIQUE (schedule_id, local_date)
);
CREATE INDEX IF NOT EXISTS idx_class_sessions_org_time ON class_sessions(org_id, starts_at);
CREATE INDEX IF NOT EXISTS idx_class_sessions_trainer ON class_sessions(trainer_id, starts_at);

CREATE TABLE IF NOT EXISTS class_bookings (
  id             TEXT PRIMARY KEY,
  org_id         TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  session_id     TEXT NOT NULL REFERENCES class_sessions(id) ON DELETE CASCADE,
  client_id      TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  user_id        TEXT REFERENCES users(id) ON DELETE SET NULL,
  status         TEXT NOT NULL CHECK (status IN ('BOOKED','WAITLISTED','CANCELLED','LATE_CANCELLED','ATTENDED','NO_SHOW')),
  source         TEXT NOT NULL DEFAULT 'MEMBER' CHECK (source IN ('MEMBER','STAFF')),
  booked_by      TEXT REFERENCES users(id) ON DELETE SET NULL,
  booked_at      TEXT NOT NULL,
  waitlisted_at  TEXT,
  promoted_at    TEXT,
  cancelled_at   TEXT,
  cancelled_by   TEXT REFERENCES users(id) ON DELETE SET NULL,
  cancel_reason  TEXT,
  attended_at    TEXT,
  marked_by      TEXT REFERENCES users(id) ON DELETE SET NULL,
  marked_at      TEXT,
  updated_at     TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_class_bookings_active ON class_bookings(session_id, client_id)
  WHERE status IN ('BOOKED','WAITLISTED','ATTENDED','NO_SHOW');
CREATE INDEX IF NOT EXISTS idx_class_bookings_session ON class_bookings(session_id, status);
CREATE INDEX IF NOT EXISTS idx_class_bookings_client ON class_bookings(client_id, status);

-- ============================================================
-- MULTI-LOCATION MEMBERSHIPS (docs/GYM_OPERATIONS.md §5.5).
--
--   package_branches         the branches a plan with the SELECTED rule
--                            covers. The rule itself is packages.branch_access
--                            (ALL / HOME / SELECTED; NULL = never configured =
--                            all branches), a column added by
--                            backend/scripts/lib/gymOperationsSchema.js.
--   subscription_branches    the same list COPIED onto a membership when it is
--                            sold (subscriptions.branch_access holds the copied
--                            rule). Changing a plan's rule later does not touch
--                            memberships already sold; only the owner's
--                            explicit "apply to current members" does.
--   manager_branch_scopes    the branches one manager looks after. No rows =
--                            every branch (every manager before this feature).
--                            branch_id has no ON DELETE action on purpose: a
--                            branch a manager is scoped to cannot be deleted
--                            out from under the scope, which would silently
--                            widen that manager to every branch.
--   branch_transfer_requests a member asking to change home branch
--                            (clients.home_branch_id); staff approve or
--                            reject. At most one PENDING request per member
--                            (partial unique index), whatever the code path.
-- ============================================================
CREATE TABLE IF NOT EXISTS package_branches (
  org_id      TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  package_id  TEXT NOT NULL REFERENCES packages(id) ON DELETE CASCADE,
  branch_id   TEXT NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  PRIMARY KEY (package_id, branch_id)
);
CREATE INDEX IF NOT EXISTS idx_package_branches_branch ON package_branches(org_id, branch_id);

CREATE TABLE IF NOT EXISTS subscription_branches (
  org_id          TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  subscription_id TEXT NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
  branch_id       TEXT NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  PRIMARY KEY (subscription_id, branch_id)
);
CREATE INDEX IF NOT EXISTS idx_subscription_branches_branch ON subscription_branches(org_id, branch_id);

CREATE TABLE IF NOT EXISTS manager_branch_scopes (
  org_id        TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  membership_id TEXT NOT NULL REFERENCES gym_memberships(id) ON DELETE CASCADE,
  branch_id     TEXT NOT NULL REFERENCES branches(id),
  PRIMARY KEY (membership_id, branch_id)
);
CREATE INDEX IF NOT EXISTS idx_manager_branch_scopes_branch ON manager_branch_scopes(org_id, branch_id);

CREATE TABLE IF NOT EXISTS branch_transfer_requests (
  id             TEXT PRIMARY KEY,
  org_id         TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  client_id      TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  from_branch_id TEXT REFERENCES branches(id) ON DELETE SET NULL,
  to_branch_id   TEXT NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  status         TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REJECTED','CANCELLED')),
  reason         TEXT,
  decision_note  TEXT,
  requested_by   TEXT REFERENCES users(id) ON DELETE SET NULL,
  decided_by     TEXT REFERENCES users(id) ON DELETE SET NULL,
  decided_at     TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  CHECK (from_branch_id IS NULL OR from_branch_id <> to_branch_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_branch_transfer_pending ON branch_transfer_requests(client_id) WHERE status = 'PENDING';
CREATE INDEX IF NOT EXISTS idx_branch_transfer_org ON branch_transfer_requests(org_id, status, created_at);

-- ============================================================
-- QR SELF-SERVICE CHECK-IN (docs/GYM_OPERATIONS.md §5.6).
--
--   qr_token_uses  the replay ledger: one row per USE of a signed check-in
--                  code (services/checkins/qrTokens.js). The primary key is
--                  the use itself -- 'M:<jti>' for a member's personal code
--                  (single use, whoever scans it) and 'G:<jti>:<client>' for
--                  the gym's entrance code (one use per member) -- so two
--                  simultaneous uses of the same code cannot both succeed.
--                  Rows past expires_at are only history: an expired code is
--                  refused before the ledger is read, so old rows are purged.
-- The check-in itself is recorded where every other check-in already is: the
-- daily attendance row and the access engine's access_events /
-- gym_presence_sessions (source 'manual'). No parallel log.
-- The owner's switch for member self check-in is
-- gym_settings.qr_self_checkin_enabled (0 = off, the default), a column added
-- by backend/scripts/lib/gymOperationsSchema.js.
-- ============================================================
CREATE TABLE IF NOT EXISTS qr_token_uses (
  id          TEXT PRIMARY KEY,
  org_id      TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  purpose     TEXT NOT NULL CHECK (purpose IN ('MEMBER_PASS','GYM_CODE')),
  client_id   TEXT REFERENCES clients(id) ON DELETE CASCADE,
  branch_id   TEXT REFERENCES branches(id) ON DELETE SET NULL,
  outcome     TEXT NOT NULL CHECK (outcome IN ('ADMITTED','DUPLICATE','DENIED','OVERRIDDEN')),
  used_by     TEXT REFERENCES users(id) ON DELETE SET NULL,
  used_at     TEXT NOT NULL,
  expires_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_qr_token_uses_expiry ON qr_token_uses(org_id, expires_at);
CREATE INDEX IF NOT EXISTS idx_qr_token_uses_client ON qr_token_uses(org_id, client_id, used_at);

--   checkin_displays  entrance screens (audit fix 3). A screen at the door
--                  shows the gym's entrance code WITHOUT a staff login: staff
--                  create a display key for one branch, open the link on the
--                  screen, and that key can do exactly one thing -- fetch the
--                  current entrance code for its branch (GET
--                  /api/checkins/display/code). It reads no member data and
--                  opens no portal page. Only a SHA-256 hash of the key's
--                  secret is stored; the key is shown once. Revoking it stops
--                  the screen at its next refresh.
CREATE TABLE IF NOT EXISTS checkin_displays (
  id            TEXT PRIMARY KEY,
  org_id        TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  branch_id     TEXT REFERENCES branches(id) ON DELETE CASCADE,
  label         TEXT NOT NULL,
  secret_hash   TEXT NOT NULL,
  created_by    TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at    TEXT NOT NULL,
  last_seen_at  TEXT,
  revoked_at    TEXT,
  revoked_by    TEXT REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_checkin_displays_org ON checkin_displays(org_id, revoked_at);

-- Health declaration, completed by the member (in the app) or at the front
-- desk on the gym's device. Append-only: completing it again adds a row, and
-- the newest row is the one that counts. answers_json holds the yes/no
-- answers keyed by question id (services/manager/healthDeclaration.js).
-- Deleted with the member's other health data when they delete their account.
--
-- The liability waiver is NOT stored here any more: it is a gym document
-- (gym_documents, Person 3), signed through the document system and linked
-- by gym_settings.health_waiver_document_id. A row stores the declaration
-- the member attested to (attestation_version + attestation_text). Rows
-- written before that change (if any) carry waiver_version/waiver_text
-- instead and are kept as they are: historical records, never converted.
CREATE TABLE IF NOT EXISTS health_declarations (
  id             TEXT PRIMARY KEY,
  org_id         TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  client_id      TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  answers_json   TEXT NOT NULL,
  details        TEXT,
  flagged        INTEGER NOT NULL DEFAULT 0,
  waiver_version TEXT,
  waiver_text    TEXT,
  attestation_version TEXT,
  attestation_text    TEXT,
  signed_name    TEXT NOT NULL,
  source         TEXT NOT NULL CHECK (source IN ('MEMBER','DESK')),
  recorded_by    TEXT REFERENCES users(id) ON DELETE SET NULL,
  ip             TEXT,
  created_at     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_health_decl_client ON health_declarations(org_id, client_id, created_at);
