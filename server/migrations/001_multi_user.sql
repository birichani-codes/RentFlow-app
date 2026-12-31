-- RentFlow multi-user foundation. Workspace ledgers preserve the current billing model.
CREATE TABLE IF NOT EXISTS rentflow_workspaces (
  id uuid PRIMARY KEY,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  active boolean NOT NULL DEFAULT true,
  sms_enabled boolean NOT NULL DEFAULT false,
  ledger jsonb NOT NULL DEFAULT '{"properties":[],"tenants":[],"invoices":[],"payments":[],"activities":[],"smsLogs":[],"maintenance":[]}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (jsonb_typeof(ledger) = 'object')
);
CREATE TABLE IF NOT EXISTS rentflow_users (
  id uuid PRIMARY KEY,
  email text NOT NULL UNIQUE CHECK (email = lower(email)),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  role text NOT NULL CHECK (role IN ('admin','landlord','tenant')),
  workspace_id uuid REFERENCES rentflow_workspaces(id) ON DELETE RESTRICT,
  tenant_id text,
  enabled boolean NOT NULL DEFAULT true,
  status text NOT NULL CHECK (status IN ('invited','active')),
  password_hash text,
  invite_hash text UNIQUE,
  invite_expires timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((role='admin' AND workspace_id IS NULL AND tenant_id IS NULL)
      OR (role='landlord' AND workspace_id IS NOT NULL AND tenant_id IS NULL)
      OR (role='tenant' AND workspace_id IS NOT NULL AND tenant_id IS NOT NULL)),
  CHECK ((status='active' AND password_hash IS NOT NULL AND invite_hash IS NULL AND invite_expires IS NULL)
      OR (status='invited' AND password_hash IS NULL AND invite_hash IS NOT NULL AND invite_expires IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS rentflow_one_owner ON rentflow_users(role) WHERE role='admin';
CREATE UNIQUE INDEX IF NOT EXISTS rentflow_one_landlord ON rentflow_users(workspace_id) WHERE role='landlord';
CREATE UNIQUE INDEX IF NOT EXISTS rentflow_one_tenant_login ON rentflow_users(workspace_id,tenant_id) WHERE role='tenant';
CREATE INDEX IF NOT EXISTS rentflow_user_workspace ON rentflow_users(workspace_id);
CREATE TABLE IF NOT EXISTS rentflow_sessions (
  token_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES rentflow_users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS rentflow_sessions_user ON rentflow_sessions(user_id);
CREATE TABLE IF NOT EXISTS rentflow_audit (
  id uuid PRIMARY KEY,
  actor_id uuid REFERENCES rentflow_users(id) ON DELETE SET NULL,
  workspace_id uuid REFERENCES rentflow_workspaces(id) ON DELETE RESTRICT,
  action text NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS rentflow_audit_recent ON rentflow_audit(created_at DESC);
