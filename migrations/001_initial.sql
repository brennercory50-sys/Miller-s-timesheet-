-- Checkpoint 1 database foundation; apply only in isolated staging.
CREATE TABLE employees (
  id text PRIMARY KEY CHECK(id ~ '^MS-[0-9]{3,}$'),
  display_name text NOT NULL CHECK(length(display_name) BETWEEN 1 AND 120),
  department text NOT NULL CHECK(department IN ('Ownership','Office/CAD','Sales','Head Installers','Installers','Helpers','Shop','Concrete','Warranty/Service')),
  role text NOT NULL CHECK(role IN ('Employee','Crew Lead','Office','Owner')),
  language text NOT NULL DEFAULT 'en' CHECK(language IN ('en','es')),
  hired_on date NOT NULL,
  inactive_on date CHECK(inactive_on IS NULL OR inactive_on >= hired_on),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE crews (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  label text UNIQUE NOT NULL,
  lead_id text NOT NULL REFERENCES employees(id)
);
CREATE TABLE crew_assignments (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  employee_id text NOT NULL REFERENCES employees(id),
  crew_id bigint NOT NULL REFERENCES crews(id),
  starts_on date NOT NULL,
  ends_before date CHECK(ends_before IS NULL OR ends_before > starts_on),
  UNIQUE(employee_id, starts_on)
);
CREATE INDEX crew_assignment_lookup ON crew_assignments(crew_id,starts_on,ends_before);
-- Serialize assignment writes and reject overlapping date ranges.
CREATE FUNCTION guard_crew_assignment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM employees WHERE id=NEW.employee_id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM crew_assignments a WHERE a.employee_id=NEW.employee_id
    AND a.id IS DISTINCT FROM NEW.id
    AND daterange(a.starts_on,a.ends_before,'[)') && daterange(NEW.starts_on,NEW.ends_before,'[)'))
  THEN RAISE EXCEPTION 'Overlapping crew assignment'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER crew_assignment_no_overlap BEFORE INSERT OR UPDATE ON crew_assignments
FOR EACH ROW EXECUTE FUNCTION guard_crew_assignment();

CREATE TABLE auth_credentials (
  employee_id text PRIMARY KEY REFERENCES employees(id),
  pin_hash text NOT NULL,
  failed_attempts integer NOT NULL DEFAULT 0 CHECK(failed_attempts>=0),
  blocked_until timestamptz,
  changed_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE sessions (
  token_hash text PRIMARY KEY,
  employee_id text NOT NULL REFERENCES employees(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  restricted_week date
);
CREATE INDEX session_employee ON sessions(employee_id);
CREATE TABLE login_tokens (
  token_hash text PRIMARY KEY,
  employee_id text NOT NULL REFERENCES employees(id),
  purpose text NOT NULL CHECK(purpose IN ('login','weekly-confirm')),
  week_start date,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK((purpose='weekly-confirm')=(week_start IS NOT NULL))
);
CREATE TABLE company_settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  track_hours boolean NOT NULL DEFAULT false,
  due_tuesday time NOT NULL DEFAULT '23:59',
  final_wednesday time NOT NULL DEFAULT '18:00',
  timezone text NOT NULL DEFAULT 'America/New_York' CHECK(timezone='America/New_York')
);
INSERT INTO company_settings(singleton) VALUES(true);
CREATE TABLE payroll_weeks (
  week_start date PRIMARY KEY CHECK(extract(isodow from week_start)=1),
  due_at timestamptz NOT NULL,
  final_at timestamptz NOT NULL CHECK(final_at>=due_at),
  status text NOT NULL DEFAULT 'Open' CHECK(status IN ('Open','Locked','Reopened')),
  revision integer NOT NULL DEFAULT 1 CHECK(revision>0)
);
CREATE TABLE timesheets (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  employee_id text NOT NULL REFERENCES employees(id),
  week_start date NOT NULL REFERENCES payroll_weeks(week_start),
  state text NOT NULL DEFAULT 'Draft' CHECK(state IN ('Draft','Submitted','Confirmed','Disputed','Ready','Needs Review','Approved','Locked','Reopened')),
  revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
  submitted_by text REFERENCES employees(id),
  submitted_at timestamptz,
  dispute_note text CHECK(length(dispute_note)<=1000),
  UNIQUE(employee_id,week_start),
  UNIQUE(id,week_start),
  UNIQUE(id,employee_id)
);
CREATE TABLE timesheet_days (
  sheet_id bigint NOT NULL,
  week_start date NOT NULL,
  work_date date NOT NULL CHECK(work_date>=week_start AND work_date<=week_start+6),
  work_units smallint NOT NULL CHECK(work_units IN (0,1,2)),
  minutes integer CHECK(minutes BETWEEN 0 AND 1440),
  CHECK(work_units<>0 OR minutes IS NULL OR minutes=0),
  PRIMARY KEY(sheet_id,work_date),
  FOREIGN KEY(sheet_id,week_start) REFERENCES timesheets(id,week_start)
);
CREATE TABLE confirmations (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  sheet_id bigint NOT NULL,
  employee_id text NOT NULL,
  sheet_revision integer NOT NULL CHECK(sheet_revision>0),
  signature_data bytea NOT NULL CHECK(octet_length(signature_data) BETWEEN 1 AND 262144),
  attestation text NOT NULL,
  confirmed_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(sheet_id,sheet_revision),
  FOREIGN KEY(sheet_id,employee_id) REFERENCES timesheets(id,employee_id)
);
CREATE TABLE pto_accounts (
  employee_id text PRIMARY KEY REFERENCES employees(id),
  allowance_units integer CHECK(allowance_units>=0),
  balance_units integer NOT NULL DEFAULT 0 CHECK(balance_units>=0)
);
CREATE TABLE pto_requests (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  sheet_id bigint NOT NULL,
  employee_id text NOT NULL REFERENCES pto_accounts(employee_id),
  work_date date NOT NULL,
  units smallint NOT NULL CHECK(units IN (1,2)),
  state text NOT NULL DEFAULT 'Pending' CHECK(state IN ('Pending','Approved','Denied','Withdrawn','Reversed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_by text REFERENCES employees(id),
  decided_at timestamptz,
  decision_reason text,
  FOREIGN KEY(sheet_id,employee_id) REFERENCES timesheets(id,employee_id),
  FOREIGN KEY(sheet_id,work_date) REFERENCES timesheet_days(sheet_id,work_date)
);
CREATE UNIQUE INDEX pto_one_active_per_day ON pto_requests(sheet_id,work_date) WHERE state IN ('Pending','Approved');
CREATE TABLE pto_ledger (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  employee_id text NOT NULL REFERENCES pto_accounts(employee_id),
  request_id bigint REFERENCES pto_requests(id),
  action text NOT NULL CHECK(action IN ('Credit','Adjustment','Deduction','Reversal')),
  delta_units integer NOT NULL CHECK(delta_units<>0),
  actor_id text NOT NULL REFERENCES employees(id),
  reason text NOT NULL CHECK(length(trim(reason))>0),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK((action IN ('Deduction','Reversal'))=(request_id IS NOT NULL)),
  CHECK(action<>'Deduction' OR delta_units<0),
  CHECK(action NOT IN ('Credit','Reversal') OR delta_units>0)
);
CREATE UNIQUE INDEX pto_one_deduction ON pto_ledger(request_id) WHERE action='Deduction';
CREATE UNIQUE INDEX pto_one_reversal ON pto_ledger(request_id) WHERE action='Reversal';
-- Stage-one reservations: serialize requests against the employee account.
CREATE FUNCTION guard_pto_request() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE b integer; reserved integer; worked smallint;
BEGIN
  SELECT balance_units INTO b FROM pto_accounts WHERE employee_id=NEW.employee_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'No PTO account'; END IF;
  SELECT work_units INTO worked FROM timesheet_days WHERE sheet_id=NEW.sheet_id AND work_date=NEW.work_date FOR UPDATE;
  IF NOT FOUND OR NEW.units+worked>2 THEN RAISE EXCEPTION 'PTO exceeds missed workday'; END IF;
  IF NEW.state='Pending' THEN
    SELECT coalesce(sum(units),0) INTO reserved FROM pto_requests WHERE employee_id=NEW.employee_id AND state='Pending' AND id IS DISTINCT FROM NEW.id;
    IF reserved+NEW.units>b THEN RAISE EXCEPTION 'Insufficient unreserved PTO'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pto_reservation_guard BEFORE INSERT OR UPDATE ON pto_requests
FOR EACH ROW EXECUTE FUNCTION guard_pto_request();
CREATE TABLE audit_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id text NOT NULL REFERENCES employees(id),
  subject_id text REFERENCES employees(id),
  sheet_id bigint REFERENCES timesheets(id),
  action text NOT NULL,
  before_data jsonb,
  after_data jsonb,
  reason text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE FUNCTION reject_history_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Append-only record'; END $$;
CREATE TRIGGER immutable_audit BEFORE UPDATE OR DELETE ON audit_events FOR EACH ROW EXECUTE FUNCTION reject_history_mutation();
CREATE TRIGGER immutable_audit_truncate BEFORE TRUNCATE ON audit_events FOR EACH STATEMENT EXECUTE FUNCTION reject_history_mutation();
CREATE TRIGGER immutable_pto_ledger BEFORE UPDATE OR DELETE ON pto_ledger FOR EACH ROW EXECUTE FUNCTION reject_history_mutation();
CREATE TRIGGER immutable_pto_truncate BEFORE TRUNCATE ON pto_ledger FOR EACH STATEMENT EXECUTE FUNCTION reject_history_mutation();
CREATE TABLE notifications (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  employee_id text NOT NULL REFERENCES employees(id),
  week_start date REFERENCES payroll_weeks(week_start),
  kind text NOT NULL,
  scheduled_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'Pending' CHECK(status IN ('Pending','Stubbed','Delivered','Failed')),
  dedupe_key text UNIQUE NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
