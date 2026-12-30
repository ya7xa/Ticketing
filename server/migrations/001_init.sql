CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  email text NOT NULL,
  password_hash text,
  role text NOT NULL CHECK (role IN ('admin','agent','requester')),
  lang text NOT NULL DEFAULT 'en',
  active boolean NOT NULL DEFAULT true,
  failed_logins int NOT NULL DEFAULT 0,
  locked_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email ON users (lower(email));

CREATE TABLE sessions (
  token_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
CREATE INDEX sessions_user ON sessions (user_id);

CREATE TABLE password_links (
  token_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);

CREATE TABLE api_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  name text NOT NULL,
  token_hash text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz
);

CREATE TABLE projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key text NOT NULL UNIQUE,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  portal boolean NOT NULL DEFAULT false,
  next_number int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE issues (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects,
  key text NOT NULL UNIQUE,
  type text NOT NULL CHECK (type IN ('task','bug','request','incident')),
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'todo' CHECK (status IN ('todo','progress','review','done')),
  priority text NOT NULL DEFAULT 'medium' CHECK (priority IN ('urgent','high','medium','low')),
  assignee_id uuid REFERENCES users,
  reporter_id uuid NOT NULL REFERENCES users,
  labels text[] NOT NULL DEFAULT '{}',
  due_date date,
  rank double precision NOT NULL,
  version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  search tsvector GENERATED ALWAYS AS (
    setweight(to_tsvector('simple', key || ' ' || title), 'A') || setweight(to_tsvector('simple', left(description, 20000)), 'B')
  ) STORED
);
CREATE INDEX issues_board ON issues (project_id, status, rank);
CREATE INDEX issues_recent ON issues (project_id, updated_at DESC, id DESC);
CREATE INDEX issues_recent_all ON issues (updated_at DESC, id DESC);
CREATE INDEX issues_assignee ON issues (assignee_id, updated_at DESC, id DESC);
CREATE INDEX issues_reporter ON issues (reporter_id, updated_at DESC, id DESC);
CREATE INDEX issues_open ON issues (project_id, assignee_id, priority, due_date) WHERE status <> 'done';
CREATE INDEX issues_created ON issues (project_id, created_at);
CREATE INDEX issues_resolved ON issues (project_id, resolved_at) WHERE resolved_at IS NOT NULL;
CREATE INDEX issues_search ON issues USING gin (search);

CREATE TABLE comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  issue_id uuid NOT NULL REFERENCES issues ON DELETE CASCADE,
  author_id uuid NOT NULL REFERENCES users,
  body text NOT NULL,
  internal boolean NOT NULL DEFAULT false,
  source text NOT NULL DEFAULT 'web',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX comments_issue ON comments (issue_id, created_at);

CREATE TABLE activity (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  issue_id uuid NOT NULL REFERENCES issues ON DELETE CASCADE,
  actor_id uuid REFERENCES users,
  field text NOT NULL,
  old_value text,
  new_value text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX activity_issue ON activity (issue_id, id DESC);

CREATE TABLE attachments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  issue_id uuid NOT NULL REFERENCES issues ON DELETE CASCADE,
  uploader_id uuid NOT NULL REFERENCES users,
  name text NOT NULL,
  size bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX attachments_issue ON attachments (issue_id);

CREATE TABLE webhooks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  url text NOT NULL,
  secret text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE jobs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind text NOT NULL,
  payload jsonb NOT NULL,
  attempts int NOT NULL DEFAULT 0,
  run_at timestamptz NOT NULL DEFAULT now(),
  last_error text,
  failed boolean NOT NULL DEFAULT false
);
CREATE INDEX jobs_due ON jobs (run_at) WHERE NOT failed;

CREATE TABLE inbound_seen (
  message_id text PRIMARY KEY,
  seen_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE audit_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id uuid,
  action text NOT NULL,
  target text,
  ip text,
  created_at timestamptz NOT NULL DEFAULT now()
);
