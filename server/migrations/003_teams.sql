-- One organisation, project teams, email sign-in codes, mentions, sprints and files in comments.
-- What a person may see is decided here, in the database: app.org, app.uid and app.access are set for each request.

ALTER TABLE orgs ADD COLUMN domains text[] NOT NULL DEFAULT '{}', ADD COLUMN self_register boolean NOT NULL DEFAULT false, ADD COLUMN private_mail boolean NOT NULL DEFAULT true;

ALTER TABLE users ADD COLUMN handle text, ADD COLUMN deleted_at timestamptz, ADD COLUMN mail_comments boolean NOT NULL DEFAULT true, ADD COLUMN self_registered boolean NOT NULL DEFAULT false,
  ADD COLUMN pending boolean GENERATED ALWAYS AS (password_hash IS NULL) STORED;
UPDATE users u SET handle = h.base || CASE WHEN h.n > 1 THEN '-' || h.n ELSE '' END
  FROM (SELECT id, base, row_number() OVER (PARTITION BY org_id, base ORDER BY created_at, id) AS n
        FROM (SELECT id, org_id, created_at, left(regexp_replace(lower(split_part(email, '@', 1)), '[^a-z0-9]+', '', 'g') || 'user', greatest(2, least(24, length(regexp_replace(lower(split_part(email, '@', 1)), '[^a-z0-9]+', '', 'g'))))) AS base FROM users) b) h
  WHERE h.id = u.id;
ALTER TABLE users ALTER handle SET NOT NULL;
CREATE UNIQUE INDEX users_handle ON users (org_id, handle);

-- Codes emailed at sign-in. Everyone signs in again after this update, now with a code.
CREATE TABLE login_codes (
  token_hash text PRIMARY KEY,
  user_id uuid REFERENCES users ON DELETE CASCADE,
  email text NOT NULL,
  code_hash text NOT NULL,
  attempts int NOT NULL DEFAULT 0,
  used boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
CREATE INDEX login_codes_email ON login_codes (email, created_at);
DELETE FROM sessions;

ALTER TABLE projects ADD COLUMN sprints boolean NOT NULL DEFAULT false;
CREATE TABLE project_members (
  project_id uuid NOT NULL REFERENCES projects ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  org_id uuid NOT NULL REFERENCES orgs DEFAULT current_setting('app.org')::uuid,
  role text NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'member')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, user_id)
);
CREATE INDEX project_members_user ON project_members (user_id);
-- People who could see a project before this update still can. Owners can remove them.
INSERT INTO project_members (project_id, user_id, org_id, role)
  SELECT p.id, u.id, p.org_id, CASE u.role WHEN 'admin' THEN 'owner' ELSE 'member' END FROM projects p JOIN users u ON u.org_id = p.org_id AND u.role <> 'requester' AND u.active;

CREATE TABLE issue_people (
  issue_id uuid NOT NULL REFERENCES issues ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  org_id uuid NOT NULL REFERENCES orgs DEFAULT current_setting('app.org')::uuid,
  PRIMARY KEY (issue_id, user_id)
);
CREATE INDEX issue_people_user ON issue_people (user_id);

CREATE TABLE sprints (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects ON DELETE CASCADE,
  org_id uuid NOT NULL REFERENCES orgs DEFAULT current_setting('app.org')::uuid,
  name text NOT NULL,
  goal text NOT NULL DEFAULT '',
  starts_on date,
  ends_on date,
  state text NOT NULL DEFAULT 'planned' CHECK (state IN ('planned', 'active', 'done')),
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sprints_project ON sprints (project_id, state);
CREATE UNIQUE INDEX sprints_one_active ON sprints (project_id) WHERE state = 'active';

ALTER TABLE issues ADD COLUMN sprint_id uuid REFERENCES sprints ON DELETE SET NULL, ADD COLUMN points smallint CHECK (points BETWEEN 0 AND 100), ADD COLUMN checklist jsonb NOT NULL DEFAULT '[]';
-- The access rules below read id and reporter_id of every ticket they consider. Keeping those in the index lets counts skip the table.
DROP INDEX issues_board, issues_open, issues_created, issues_resolved;
CREATE INDEX issues_board ON issues (org_id, project_id, status, rank) INCLUDE (id, reporter_id, assignee_id, priority, due_date);
CREATE INDEX issues_created ON issues (org_id, created_at DESC, id DESC, project_id) INCLUDE (reporter_id);
CREATE INDEX issues_resolved ON issues (org_id, resolved_at, project_id) INCLUDE (id, reporter_id) WHERE resolved_at IS NOT NULL;
CREATE INDEX issues_urgent ON issues (org_id, project_id, due_date) INCLUDE (id, reporter_id, priority) WHERE status <> 'done';
CREATE INDEX issues_sprint ON issues (sprint_id, status, rank) WHERE sprint_id IS NOT NULL;

ALTER TABLE comments ADD COLUMN mentions uuid[] NOT NULL DEFAULT '{}';
ALTER TABLE attachments ADD COLUMN comment_id uuid REFERENCES comments ON DELETE CASCADE, ADD COLUMN image text, ADD COLUMN store text NOT NULL DEFAULT 'disk', ADD COLUMN pending boolean NOT NULL DEFAULT false;
UPDATE attachments SET store = 'plain';
CREATE INDEX attachments_pending ON attachments (created_at) WHERE pending;

CREATE TABLE notifications (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id uuid NOT NULL REFERENCES orgs DEFAULT current_setting('app.org')::uuid,
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  actor_id uuid REFERENCES users,
  kind text NOT NULL,
  issue_id uuid REFERENCES issues ON DELETE CASCADE,
  project_id uuid REFERENCES projects ON DELETE CASCADE,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX notifications_user ON notifications (user_id, id DESC);
CREATE INDEX notifications_unread ON notifications (user_id) WHERE read_at IS NULL;

-- Rights of the limited role. Password hashes, codes, sessions and webhook secrets are out of its reach.
REVOKE SELECT ON users FROM tadhkira_tenant;
GRANT SELECT (id, org_id, name, email, handle, role, lang, active, pending, deleted_at, mail_comments, created_at) ON users TO tadhkira_tenant;
REVOKE SELECT ON webhooks FROM tadhkira_tenant;
GRANT SELECT (id, org_id, url, active, last_error, created_at) ON webhooks TO tadhkira_tenant;
REVOKE SELECT ON password_links FROM tadhkira_tenant;
GRANT SELECT (user_id) ON password_links TO tadhkira_tenant;
GRANT SELECT (id, name, private_mail) ON orgs TO tadhkira_tenant;
GRANT SELECT, INSERT, UPDATE, DELETE ON project_members, sprints TO tadhkira_tenant;
GRANT SELECT, INSERT, DELETE ON issue_people TO tadhkira_tenant;
GRANT UPDATE, DELETE ON attachments TO tadhkira_tenant;
GRANT SELECT, INSERT ON notifications TO tadhkira_tenant;
GRANT UPDATE (read_at) ON notifications TO tadhkira_tenant;

-- These answer one narrow question each and look past row-level security to do it.
CREATE FUNCTION my_id() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('app.uid', true), '')::uuid $$;
CREATE FUNCTION my_projects() RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$ SELECT project_id FROM project_members WHERE user_id = my_id() $$;
CREATE FUNCTION my_tickets() RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$ SELECT issue_id FROM issue_people WHERE user_id = my_id() $$;
-- Everyone who can open a project: its team and the admins.
CREATE FUNCTION project_people(p uuid) RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$ SELECT u.id FROM users u WHERE u.org_id = current_setting('app.org')::uuid AND u.active AND (u.role = 'admin' OR EXISTS (SELECT 1 FROM project_members m WHERE m.project_id = p AND m.user_id = u.id)) $$;
-- People whose names this person may see: admins, themselves, teammates, and people added to tickets in their projects.
CREATE FUNCTION visible_people() RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$ SELECT id FROM users WHERE org_id = current_setting('app.org')::uuid AND (id = my_id() OR role = 'admin')
    UNION SELECT user_id FROM project_members WHERE project_id IN (SELECT my_projects())
    UNION SELECT s.user_id FROM issue_people s JOIN issues i ON i.id = s.issue_id WHERE i.project_id IN (SELECT my_projects()) $$;
CREATE FUNCTION active_webhooks() RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$ SELECT id FROM webhooks WHERE org_id = current_setting('app.org')::uuid AND active $$;
REVOKE ALL ON FUNCTION my_projects(), my_tickets(), project_people(uuid), visible_people(), active_webhooks() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION my_projects(), my_tickets(), project_people(uuid), visible_people(), active_webhooks() TO tadhkira_tenant;

ALTER TABLE orgs ENABLE ROW LEVEL SECURITY;
ALTER TABLE project_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE issue_people ENABLE ROW LEVEL SECURITY;
ALTER TABLE sprints ENABLE ROW LEVEL SECURITY;
ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant ON orgs FOR SELECT TO tadhkira_tenant USING (id = (SELECT current_setting('app.org')::uuid));

DROP POLICY tenant ON projects;
CREATE POLICY tenant ON projects TO tadhkira_tenant USING (org_id = (SELECT current_setting('app.org')::uuid)
  AND ((SELECT current_setting('app.access')) = 'admin' OR portal OR id IN (SELECT my_projects())));
DROP POLICY tenant ON issues;
CREATE POLICY tenant ON issues TO tadhkira_tenant USING (org_id = (SELECT current_setting('app.org')::uuid)
  AND ((SELECT current_setting('app.access')) = 'admin' OR reporter_id = (SELECT my_id()) OR project_id IN (SELECT my_projects()) OR id IN (SELECT my_tickets())));
-- Everything that belongs to a ticket follows the ticket. Internal notes are also hidden from requesters.
DROP POLICY tenant ON comments;
CREATE POLICY tenant ON comments TO tadhkira_tenant USING (org_id = (SELECT current_setting('app.org')::uuid)
  AND (NOT internal OR (SELECT current_setting('app.access')) <> 'requester') AND EXISTS (SELECT 1 FROM issues i WHERE i.id = issue_id));
DROP POLICY tenant ON activity;
CREATE POLICY tenant ON activity TO tadhkira_tenant USING (org_id = (SELECT current_setting('app.org')::uuid) AND EXISTS (SELECT 1 FROM issues i WHERE i.id = issue_id));
DROP POLICY tenant ON attachments;
CREATE POLICY tenant ON attachments TO tadhkira_tenant USING (org_id = (SELECT current_setting('app.org')::uuid)
  AND (NOT pending OR uploader_id = (SELECT my_id())) AND EXISTS (SELECT 1 FROM issues i WHERE i.id = issue_id)
  AND (comment_id IS NULL OR EXISTS (SELECT 1 FROM comments c WHERE c.id = comment_id)));
CREATE POLICY tenant ON issue_people TO tadhkira_tenant USING (org_id = (SELECT current_setting('app.org')::uuid) AND EXISTS (SELECT 1 FROM issues i WHERE i.id = issue_id));
CREATE POLICY tenant ON project_members TO tadhkira_tenant USING (org_id = (SELECT current_setting('app.org')::uuid)
  AND ((SELECT current_setting('app.access')) = 'admin' OR project_id IN (SELECT my_projects())));
CREATE POLICY tenant ON sprints TO tadhkira_tenant USING (org_id = (SELECT current_setting('app.org')::uuid)
  AND ((SELECT current_setting('app.access')) = 'admin' OR project_id IN (SELECT my_projects())));
CREATE POLICY own ON notifications TO tadhkira_tenant USING (user_id = (SELECT my_id())) WITH CHECK (org_id = (SELECT current_setting('app.org')::uuid));
DROP POLICY tenant ON webhooks;
CREATE POLICY tenant ON webhooks TO tadhkira_tenant USING (org_id = (SELECT current_setting('app.org')::uuid) AND (SELECT current_setting('app.access')) = 'admin');
DROP POLICY tenant ON audit_log;
CREATE POLICY see ON audit_log FOR SELECT TO tadhkira_tenant USING (org_id = (SELECT current_setting('app.org')::uuid) AND (SELECT current_setting('app.access')) = 'admin');
CREATE POLICY add ON audit_log FOR INSERT TO tadhkira_tenant WITH CHECK (org_id = (SELECT current_setting('app.org')::uuid));
