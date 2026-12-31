-- Saahayak (Team_Vortexa) Relational Schema DDL
-- Auto-exported from backend/app/database.py (SQLAlchemy Base.metadata)
-- Compatible with SQLite (default) and PostgreSQL (Neon / Supabase)

-- ================= POSTGRESQL / NEON DIALECT =================
CREATE TABLE departments (
	department_id VARCHAR NOT NULL, 
	department_name VARCHAR NOT NULL, 
	service_scope TEXT, 
	jurisdiction_type VARCHAR, 
	jurisdiction_mapping TEXT, 
	contact_email_demo VARCHAR, 
	contact_channel VARCHAR, 
	mock_webhook_id VARCHAR, 
	is_real_contact BOOLEAN, 
	notes TEXT, 
	active_in_version BOOLEAN, 
	PRIMARY KEY (department_id)
);
CREATE INDEX ix_departments_department_id ON departments (department_id);

CREATE TABLE field_definitions (
	id SERIAL NOT NULL, 
	version_id VARCHAR NOT NULL, 
	field_id VARCHAR NOT NULL, 
	prompt TEXT NOT NULL, 
	field_type VARCHAR NOT NULL, 
	"constraint" TEXT, 
	sort_order INTEGER, 
	PRIMARY KEY (id)
);
CREATE INDEX ix_field_definitions_version_id ON field_definitions (version_id);
CREATE INDEX ix_field_definitions_field_id ON field_definitions (field_id);

CREATE TABLE intake_draft_sessions (
	draft_id VARCHAR NOT NULL, 
	user_email VARCHAR, 
	messages_json TEXT, 
	draft_json TEXT, 
	answers_json TEXT, 
	attachments_meta_json TEXT, 
	status VARCHAR, 
	last_citizen_reply_at TIMESTAMP WITHOUT TIME ZONE, 
	reminder_sent_at TIMESTAMP WITHOUT TIME ZONE, 
	flagged_for_human_at TIMESTAMP WITHOUT TIME ZONE, 
	created_at TIMESTAMP WITHOUT TIME ZONE, 
	updated_at TIMESTAMP WITHOUT TIME ZONE, 
	PRIMARY KEY (draft_id)
);
CREATE INDEX ix_intake_draft_sessions_user_email ON intake_draft_sessions (user_email);
CREATE INDEX ix_intake_draft_sessions_status ON intake_draft_sessions (status);
CREATE INDEX ix_intake_draft_sessions_draft_id ON intake_draft_sessions (draft_id);

CREATE TABLE local_rules (
	id SERIAL NOT NULL, 
	version_id VARCHAR NOT NULL, 
	category_id VARCHAR NOT NULL, 
	taluka VARCHAR NOT NULL, 
	department_id VARCHAR NOT NULL, 
	sla_days INTEGER NOT NULL, 
	require_review BOOLEAN, 
	PRIMARY KEY (id)
);
CREATE INDEX ix_local_rules_version_id ON local_rules (version_id);
CREATE INDEX ix_local_rules_taluka ON local_rules (taluka);
CREATE INDEX ix_local_rules_category_id ON local_rules (category_id);

CREATE TABLE photo_fingerprints (
	id SERIAL NOT NULL, 
	ticket_id VARCHAR, 
	role VARCHAR NOT NULL, 
	sha256 VARCHAR NOT NULL, 
	dhash VARCHAR NOT NULL, 
	crop_hashes_json TEXT, 
	exif_datetime VARCHAR, 
	gps_lat FLOAT, 
	gps_lon FLOAT, 
	camera_model VARCHAR, 
	created_at TIMESTAMP WITHOUT TIME ZONE, 
	PRIMARY KEY (id)
);
CREATE INDEX ix_photo_fingerprints_ticket_id ON photo_fingerprints (ticket_id);
CREATE INDEX ix_photo_fingerprints_sha256 ON photo_fingerprints (sha256);
CREATE INDEX ix_photo_fingerprints_dhash ON photo_fingerprints (dhash);

CREATE TABLE policy_version_logs (
	id SERIAL NOT NULL, 
	version_id VARCHAR NOT NULL, 
	source_label VARCHAR, 
	action VARCHAR NOT NULL, 
	status VARCHAR NOT NULL, 
	error_row INTEGER, 
	error_cause TEXT, 
	details_json TEXT, 
	timestamp TIMESTAMP WITHOUT TIME ZONE, 
	PRIMARY KEY (id)
);
CREATE INDEX ix_policy_version_logs_version_id ON policy_version_logs (version_id);

CREATE TABLE policy_versions (
	version_id VARCHAR NOT NULL, 
	is_active BOOLEAN, 
	activated_at TIMESTAMP WITHOUT TIME ZONE, 
	source_label VARCHAR, 
	department_count INTEGER, 
	category_count INTEGER, 
	field_count INTEGER, 
	local_rule_count INTEGER, 
	summary_json TEXT, 
	PRIMARY KEY (version_id)
);
CREATE INDEX ix_policy_versions_version_id ON policy_versions (version_id);
CREATE INDEX ix_policy_versions_is_active ON policy_versions (is_active);

CREATE TABLE signup_otp_codes (
	id SERIAL NOT NULL, 
	email VARCHAR NOT NULL, 
	code_hash VARCHAR NOT NULL, 
	attempts INTEGER, 
	used BOOLEAN, 
	expires_at TIMESTAMP WITHOUT TIME ZONE NOT NULL, 
	created_at TIMESTAMP WITHOUT TIME ZONE, 
	PRIMARY KEY (id)
);
CREATE INDEX ix_signup_otp_codes_email ON signup_otp_codes (email);

CREATE TABLE system_state (
	key VARCHAR NOT NULL, 
	value TEXT, 
	updated_at TIMESTAMP WITHOUT TIME ZONE, 
	PRIMARY KEY (key)
);

CREATE TABLE users (
	id SERIAL NOT NULL, 
	name VARCHAR NOT NULL, 
	email VARCHAR NOT NULL, 
	contact VARCHAR, 
	password_hash VARCHAR NOT NULL, 
	role VARCHAR NOT NULL, 
	department_id VARCHAR, 
	taluka VARCHAR, 
	created_at TIMESTAMP WITHOUT TIME ZONE, 
	PRIMARY KEY (id)
);
CREATE INDEX ix_users_department_id ON users (department_id);
CREATE UNIQUE INDEX ix_users_email ON users (email);

CREATE TABLE category_master (
	category_id VARCHAR NOT NULL, 
	category VARCHAR NOT NULL, 
	subcategory VARCHAR NOT NULL, 
	responsible_department_id VARCHAR NOT NULL, 
	responsible_department VARCHAR NOT NULL, 
	default_assignee VARCHAR, 
	sla_days INTEGER NOT NULL, 
	sensitive BOOLEAN, 
	identity_hiding BOOLEAN, 
	default_priority VARCHAR, 
	auto_resolution_allowed BOOLEAN, 
	policy_note TEXT, 
	required_fields TEXT, 
	evidence_mode VARCHAR, 
	escalation_hours VARCHAR, 
	active_in_version BOOLEAN, 
	PRIMARY KEY (category_id), 
	FOREIGN KEY(responsible_department_id) REFERENCES departments (department_id)
);
CREATE INDEX ix_category_master_category_id ON category_master (category_id);
CREATE INDEX ix_category_master_responsible_department_id ON category_master (responsible_department_id);

CREATE TABLE password_reset_codes (
	id SERIAL NOT NULL, 
	user_id INTEGER NOT NULL, 
	email VARCHAR NOT NULL, 
	role VARCHAR NOT NULL, 
	code_hash VARCHAR NOT NULL, 
	attempts INTEGER, 
	used BOOLEAN, 
	expires_at TIMESTAMP WITHOUT TIME ZONE NOT NULL, 
	created_at TIMESTAMP WITHOUT TIME ZONE, 
	PRIMARY KEY (id), 
	FOREIGN KEY(user_id) REFERENCES users (id)
);
CREATE INDEX ix_password_reset_codes_email ON password_reset_codes (email);
CREATE INDEX ix_password_reset_codes_user_id ON password_reset_codes (user_id);

CREATE TABLE historical_grievances (
	grievance_id VARCHAR NOT NULL, 
	complaint_text TEXT NOT NULL, 
	category_id VARCHAR NOT NULL, 
	category VARCHAR, 
	subcategory VARCHAR, 
	department_id VARCHAR NOT NULL, 
	broad_location_taluka VARCHAR, 
	broad_location_locality VARCHAR, 
	submission_date VARCHAR, 
	resolution_date VARCHAR, 
	status VARCHAR, 
	resolution_text TEXT, 
	citizen_feedback VARCHAR, 
	priority VARCHAR, 
	sla_days INTEGER, 
	sensitive BOOLEAN, 
	identity_hiding BOOLEAN, 
	resolution_actor VARCHAR, 
	ai_auto_closed BOOLEAN, 
	data_origin VARCHAR, 
	PRIMARY KEY (grievance_id), 
	FOREIGN KEY(category_id) REFERENCES category_master (category_id), 
	FOREIGN KEY(department_id) REFERENCES departments (department_id)
);
CREATE INDEX ix_historical_grievances_status ON historical_grievances (status);
CREATE INDEX ix_historical_grievances_category_id ON historical_grievances (category_id);
CREATE INDEX ix_historical_grievances_broad_location_taluka ON historical_grievances (broad_location_taluka);
CREATE INDEX ix_historical_grievances_department_id ON historical_grievances (department_id);
CREATE INDEX ix_historical_grievances_grievance_id ON historical_grievances (grievance_id);

CREATE TABLE incident_clusters (
	incident_id VARCHAR NOT NULL, 
	root_summary TEXT, 
	taluka VARCHAR, 
	category_id VARCHAR, 
	ticket_count INTEGER, 
	holistic_priority_score FLOAT, 
	status VARCHAR, 
	PRIMARY KEY (incident_id), 
	FOREIGN KEY(category_id) REFERENCES category_master (category_id)
);
CREATE INDEX ix_incident_clusters_status ON incident_clusters (status);
CREATE INDEX ix_incident_clusters_category_id ON incident_clusters (category_id);
CREATE INDEX ix_incident_clusters_incident_id ON incident_clusters (incident_id);
CREATE INDEX ix_incident_clusters_taluka ON incident_clusters (taluka);

CREATE TABLE grievances (
	ticket_id VARCHAR NOT NULL, 
	incident_id VARCHAR, 
	citizen_name VARCHAR, 
	citizen_contact VARCHAR, 
	raw_input TEXT NOT NULL, 
	language VARCHAR, 
	description TEXT, 
	location VARCHAR, 
	taluka VARCHAR, 
	category_id VARCHAR, 
	department_id VARCHAR, 
	assignee VARCHAR, 
	urgency VARCHAR, 
	sentiment VARCHAR, 
	confidence FLOAT, 
	status VARCHAR, 
	policy_gate_reason TEXT, 
	retrieved_precedents TEXT, 
	evidence_rationale TEXT, 
	fallback_precedents_json TEXT, 
	sla_deadline VARCHAR, 
	sla_days_override INTEGER, 
	predicted_breach_risk FLOAT, 
	escalation_alert_sent BOOLEAN, 
	resolution_text TEXT, 
	attachments_json TEXT, 
	policy_version VARCHAR, 
	answers_json TEXT, 
	missing_fields_json TEXT, 
	evidence_mode VARCHAR, 
	escalation_hours VARCHAR, 
	review_required BOOLEAN, 
	idempotency_key VARCHAR, 
	escalation_level INTEGER, 
	escalation_owner VARCHAR, 
	level_deadline_at VARCHAR, 
	human_intervention_required BOOLEAN, 
	processed_triggers_json TEXT, 
	last_citizen_reply_at TIMESTAMP WITHOUT TIME ZONE, 
	citizen_reminder_sent_at TIMESTAMP WITHOUT TIME ZONE, 
	repair_verification_json TEXT, 
	security_flags_json TEXT, 
	embedding_json TEXT, 
	created_at TIMESTAMP WITHOUT TIME ZONE, 
	PRIMARY KEY (ticket_id), 
	FOREIGN KEY(incident_id) REFERENCES incident_clusters (incident_id), 
	FOREIGN KEY(category_id) REFERENCES category_master (category_id), 
	FOREIGN KEY(department_id) REFERENCES departments (department_id)
);
CREATE INDEX ix_grievances_idempotency_key ON grievances (idempotency_key);
CREATE INDEX ix_grievances_ticket_id ON grievances (ticket_id);
CREATE INDEX ix_grievances_department_id ON grievances (department_id);
CREATE INDEX ix_grievances_incident_id ON grievances (incident_id);
CREATE INDEX ix_grievances_status ON grievances (status);
CREATE INDEX ix_grievances_taluka ON grievances (taluka);
CREATE INDEX ix_grievances_category_id ON grievances (category_id);

CREATE TABLE agent_traces (
	id SERIAL NOT NULL, 
	trace_id VARCHAR NOT NULL, 
	ticket_id VARCHAR, 
	langfuse_url VARCHAR, 
	step_name VARCHAR NOT NULL, 
	agent_name VARCHAR NOT NULL, 
	status VARCHAR NOT NULL, 
	duration_ms FLOAT, 
	input_json TEXT, 
	output_json TEXT, 
	timestamp TIMESTAMP WITHOUT TIME ZONE, 
	PRIMARY KEY (id), 
	FOREIGN KEY(ticket_id) REFERENCES grievances (ticket_id)
);
CREATE INDEX ix_agent_traces_ticket_id ON agent_traces (ticket_id);
CREATE INDEX ix_agent_traces_trace_id ON agent_traces (trace_id);

CREATE TABLE audit_logs (
	id SERIAL NOT NULL, 
	ticket_id VARCHAR, 
	actor VARCHAR NOT NULL, 
	model VARCHAR, 
	confidence FLOAT, 
	timestamp TIMESTAMP WITHOUT TIME ZONE, 
	reasoning TEXT, 
	action_type VARCHAR NOT NULL, 
	PRIMARY KEY (id), 
	FOREIGN KEY(ticket_id) REFERENCES grievances (ticket_id)
);
CREATE INDEX ix_audit_logs_ticket_id ON audit_logs (ticket_id);

CREATE TABLE grievance_tasks (
	task_id VARCHAR NOT NULL, 
	ticket_id VARCHAR NOT NULL, 
	title TEXT NOT NULL, 
	owner_department_id VARCHAR NOT NULL, 
	owner_assignee VARCHAR, 
	depends_on_task_id VARCHAR, 
	deadline VARCHAR, 
	status VARCHAR, 
	transfer_count INTEGER, 
	transfer_locked BOOLEAN, 
	escalated_owner VARCHAR, 
	progress_notes TEXT, 
	created_at TIMESTAMP WITHOUT TIME ZONE, 
	completed_at TIMESTAMP WITHOUT TIME ZONE, 
	PRIMARY KEY (task_id), 
	FOREIGN KEY(ticket_id) REFERENCES grievances (ticket_id)
);
CREATE INDEX ix_grievance_tasks_depends_on_task_id ON grievance_tasks (depends_on_task_id);
CREATE INDEX ix_grievance_tasks_status ON grievance_tasks (status);
CREATE INDEX ix_grievance_tasks_task_id ON grievance_tasks (task_id);
CREATE INDEX ix_grievance_tasks_ticket_id ON grievance_tasks (ticket_id);

CREATE TABLE webhook_receipts (
	id SERIAL NOT NULL, 
	ticket_id VARCHAR, 
	webhook_id VARCHAR NOT NULL, 
	channel VARCHAR, 
	payload TEXT, 
	timestamp TIMESTAMP WITHOUT TIME ZONE, 
	PRIMARY KEY (id), 
	FOREIGN KEY(ticket_id) REFERENCES grievances (ticket_id)
);
CREATE INDEX ix_webhook_receipts_ticket_id ON webhook_receipts (ticket_id);

CREATE TABLE task_transfer_logs (
	id SERIAL NOT NULL, 
	task_id VARCHAR NOT NULL, 
	ticket_id VARCHAR NOT NULL, 
	from_department_id VARCHAR NOT NULL, 
	to_department_id VARCHAR NOT NULL, 
	reason TEXT, 
	progress_made BOOLEAN, 
	actor VARCHAR, 
	blocked_loop BOOLEAN, 
	timestamp TIMESTAMP WITHOUT TIME ZONE, 
	PRIMARY KEY (id), 
	FOREIGN KEY(task_id) REFERENCES grievance_tasks (task_id)
);
CREATE INDEX ix_task_transfer_logs_task_id ON task_transfer_logs (task_id);
CREATE INDEX ix_task_transfer_logs_ticket_id ON task_transfer_logs (ticket_id);

-- ================= SQLITE DIALECT REFERENCE ==================
-- departments: department_id, department_name, service_scope, jurisdiction_type, jurisdiction_mapping, contact_email_demo, contact_channel, mock_webhook_id, is_real_contact, notes, active_in_version
-- field_definitions: id, version_id, field_id, prompt, field_type, constraint, sort_order
-- intake_draft_sessions: draft_id, user_email, messages_json, draft_json, answers_json, attachments_meta_json, status, last_citizen_reply_at, reminder_sent_at, flagged_for_human_at, created_at, updated_at
-- local_rules: id, version_id, category_id, taluka, department_id, sla_days, require_review
-- photo_fingerprints: id, ticket_id, role, sha256, dhash, crop_hashes_json, exif_datetime, gps_lat, gps_lon, camera_model, created_at
-- policy_version_logs: id, version_id, source_label, action, status, error_row, error_cause, details_json, timestamp
-- policy_versions: version_id, is_active, activated_at, source_label, department_count, category_count, field_count, local_rule_count, summary_json
-- signup_otp_codes: id, email, code_hash, attempts, used, expires_at, created_at
-- system_state: key, value, updated_at
-- users: id, name, email, contact, password_hash, role, department_id, taluka, created_at
-- category_master: category_id, category, subcategory, responsible_department_id, responsible_department, default_assignee, sla_days, sensitive, identity_hiding, default_priority, auto_resolution_allowed, policy_note, required_fields, evidence_mode, escalation_hours, active_in_version
-- password_reset_codes: id, user_id, email, role, code_hash, attempts, used, expires_at, created_at
-- historical_grievances: grievance_id, complaint_text, category_id, category, subcategory, department_id, broad_location_taluka, broad_location_locality, submission_date, resolution_date, status, resolution_text, citizen_feedback, priority, sla_days, sensitive, identity_hiding, resolution_actor, ai_auto_closed, data_origin
-- incident_clusters: incident_id, root_summary, taluka, category_id, ticket_count, holistic_priority_score, status
-- grievances: ticket_id, incident_id, citizen_name, citizen_contact, raw_input, language, description, location, taluka, category_id, department_id, assignee, urgency, sentiment, confidence, status, policy_gate_reason, retrieved_precedents, evidence_rationale, fallback_precedents_json, sla_deadline, sla_days_override, predicted_breach_risk, escalation_alert_sent, resolution_text, attachments_json, policy_version, answers_json, missing_fields_json, evidence_mode, escalation_hours, review_required, idempotency_key, escalation_level, escalation_owner, level_deadline_at, human_intervention_required, processed_triggers_json, last_citizen_reply_at, citizen_reminder_sent_at, repair_verification_json, security_flags_json, embedding_json, created_at
-- agent_traces: id, trace_id, ticket_id, langfuse_url, step_name, agent_name, status, duration_ms, input_json, output_json, timestamp
-- audit_logs: id, ticket_id, actor, model, confidence, timestamp, reasoning, action_type
-- grievance_tasks: task_id, ticket_id, title, owner_department_id, owner_assignee, depends_on_task_id, deadline, status, transfer_count, transfer_locked, escalated_owner, progress_notes, created_at, completed_at
-- webhook_receipts: id, ticket_id, webhook_id, channel, payload, timestamp
-- task_transfer_logs: id, task_id, ticket_id, from_department_id, to_department_id, reason, progress_made, actor, blocked_loop, timestamp