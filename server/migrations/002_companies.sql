-- Many companies in one database. Requests made for a company run as the role tadhkira_tenant,
-- and row-level security below limits that role to the company named in the setting app.org.
-- So a query that forgets to filter by company still cannot return another company's rows.

CREATE TABLE orgs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  slug text NOT NULL UNIQUE,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- An installation that already has data becomes the first company.
INSERT INTO orgs (name, slug) SELECT 'Main', 'main' WHERE EXISTS (SELECT 1 FROM users);

ALTER TABLE users ADD COLUMN org_id uuid REFERENCES orgs;
UPDATE users SET org_id = (SELECT id FROM orgs);
ALTER TABLE users DROP CONSTRAINT users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('platform','admin','agent','requester') AND (role = 'platform') = (org_id IS NULL));
CREATE INDEX users_org ON users (org_id, name);

ALTER TABLE sessions ADD COLUMN acting_org uuid REFERENCES orgs ON DELETE CASCADE;

ALTER TABLE projects ADD COLUMN org_id uuid REFERENCES orgs;
UPDATE projects SET org_id = (SELECT id FROM orgs);
ALTER TABLE projects ALTER org_id SET NOT NULL, ALTER org_id SET DEFAULT current_setting('app.org')::uuid;
ALTER TABLE projects DROP CONSTRAINT projects_key_key;
ALTER TABLE projects ADD UNIQUE (org_id, key);

ALTER TABLE issues ADD COLUMN org_id uuid REFERENCES orgs;
UPDATE issues SET org_id = (SELECT id FROM orgs);
ALTER TABLE issues ALTER org_id SET NOT NULL, ALTER org_id SET DEFAULT current_setting('app.org')::uuid;
ALTER TABLE issues DROP CONSTRAINT issues_key_key;
ALTER TABLE issues ADD UNIQUE (org_id, key);
-- The database checks the company on every ticket it reads, so every index starts with it.
DROP INDEX issues_board, issues_recent, issues_recent_all, issues_assignee, issues_reporter, issues_open, issues_created, issues_resolved;
CREATE INDEX issues_board ON issues (org_id, project_id, status, rank);
CREATE INDEX issues_org_board ON issues (org_id, status, rank);
CREATE INDEX issues_recent ON issues (org_id, project_id, updated_at DESC, id DESC);
CREATE INDEX issues_org_recent ON issues (org_id, updated_at DESC, id DESC);
CREATE INDEX issues_assignee ON issues (org_id, assignee_id, updated_at DESC, id DESC);
CREATE INDEX issues_reporter ON issues (org_id, reporter_id, updated_at DESC, id DESC);
CREATE INDEX issues_open ON issues (org_id, project_id, status, assignee_id, priority, due_date) WHERE status <> 'done';
CREATE INDEX issues_created ON issues (org_id, created_at DESC, id DESC, project_id);
CREATE INDEX issues_resolved ON issues (org_id, resolved_at, project_id) WHERE resolved_at IS NOT NULL;

-- The company is also a word in the search index, so a search only visits that company's tickets.
ALTER TABLE issues DROP COLUMN search;
ALTER TABLE issues ADD COLUMN search tsvector GENERATED ALWAYS AS (
  setweight(to_tsvector('simple', key || ' ' || title), 'A') || setweight(to_tsvector('simple', left(description, 20000)), 'B') || array_to_tsvector(ARRAY['org:' || org_id::text])
) STORED;
CREATE INDEX issues_search ON issues USING gin (search);

ALTER TABLE comments ADD COLUMN org_id uuid REFERENCES orgs;
UPDATE comments SET org_id = (SELECT id FROM orgs);
ALTER TABLE comments ALTER org_id SET NOT NULL, ALTER org_id SET DEFAULT current_setting('app.org')::uuid;

ALTER TABLE activity ADD COLUMN org_id uuid REFERENCES orgs;
UPDATE activity SET org_id = (SELECT id FROM orgs);
ALTER TABLE activity ALTER org_id SET NOT NULL, ALTER org_id SET DEFAULT current_setting('app.org')::uuid;

ALTER TABLE attachments ADD COLUMN org_id uuid REFERENCES orgs;
UPDATE attachments SET org_id = (SELECT id FROM orgs);
ALTER TABLE attachments ALTER org_id SET NOT NULL, ALTER org_id SET DEFAULT current_setting('app.org')::uuid;

ALTER TABLE webhooks ADD COLUMN org_id uuid REFERENCES orgs;
UPDATE webhooks SET org_id = (SELECT id FROM orgs);
ALTER TABLE webhooks ALTER org_id SET NOT NULL, ALTER org_id SET DEFAULT current_setting('app.org')::uuid;

ALTER TABLE audit_log ADD COLUMN org_id uuid REFERENCES orgs;
UPDATE audit_log SET org_id = (SELECT id FROM orgs);
CREATE INDEX audit_org ON audit_log (org_id, id DESC);
CREATE INDEX audit_age ON audit_log (created_at);

DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tadhkira_tenant') THEN CREATE ROLE tadhkira_tenant NOLOGIN; END IF; END $$;
GRANT tadhkira_tenant TO CURRENT_USER;
GRANT USAGE ON SCHEMA public TO tadhkira_tenant;
GRANT SELECT, INSERT, UPDATE ON users, projects TO tadhkira_tenant;
GRANT SELECT, INSERT, UPDATE, DELETE ON issues, webhooks TO tadhkira_tenant;
GRANT SELECT, INSERT ON comments, activity, attachments, audit_log TO tadhkira_tenant;
GRANT INSERT ON jobs TO tadhkira_tenant;
GRANT SELECT, INSERT, DELETE ON password_links TO tadhkira_tenant;
GRANT SELECT (user_id), DELETE ON sessions, api_tokens TO tadhkira_tenant;

ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE issues ENABLE ROW LEVEL SECURITY;
ALTER TABLE comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE activity ENABLE ROW LEVEL SECURITY;
ALTER TABLE attachments ENABLE ROW LEVEL SECURITY;
ALTER TABLE webhooks ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant ON users TO tadhkira_tenant USING (org_id = (SELECT current_setting('app.org')::uuid));
CREATE POLICY tenant ON projects TO tadhkira_tenant USING (org_id = (SELECT current_setting('app.org')::uuid));
CREATE POLICY tenant ON issues TO tadhkira_tenant USING (org_id = (SELECT current_setting('app.org')::uuid));
CREATE POLICY tenant ON comments TO tadhkira_tenant USING (org_id = (SELECT current_setting('app.org')::uuid));
CREATE POLICY tenant ON activity TO tadhkira_tenant USING (org_id = (SELECT current_setting('app.org')::uuid));
CREATE POLICY tenant ON attachments TO tadhkira_tenant USING (org_id = (SELECT current_setting('app.org')::uuid));
CREATE POLICY tenant ON webhooks TO tadhkira_tenant USING (org_id = (SELECT current_setting('app.org')::uuid));
CREATE POLICY tenant ON audit_log TO tadhkira_tenant USING (org_id = (SELECT current_setting('app.org')::uuid));

-- Row-level security stops PostgreSQL from using the search index directly, so search goes through this function.
CREATE FUNCTION search_issues(q tsquery) RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$ SELECT id FROM issues WHERE org_id = current_setting('app.org')::uuid AND search @@ (q && ('''org:' || current_setting('app.org') || '''')::tsquery) $$;
REVOKE ALL ON FUNCTION search_issues(tsquery) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION search_issues(tsquery) TO tadhkira_tenant;
