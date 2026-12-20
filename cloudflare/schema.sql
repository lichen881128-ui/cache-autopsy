CREATE TABLE IF NOT EXISTS ca_runs (
  id INTEGER PRIMARY KEY, session_hash TEXT NOT NULL, audit_id TEXT NOT NULL,
  run_type TEXT NOT NULL, session_bucket TEXT, turn_bucket TEXT, rules_hit_json TEXT,
  exported_action TEXT, created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  UNIQUE(session_hash,audit_id)
);
CREATE INDEX IF NOT EXISTS ca_recent ON ca_runs(created_at);
CREATE TABLE IF NOT EXISTS ca_pricing (
  model_id TEXT PRIMARY KEY, input INTEGER, cache_read INTEGER, cache_write INTEGER, output INTEGER,
  updated_at INTEGER DEFAULT (unixepoch())
);
CREATE TABLE IF NOT EXISTS ca_bug_reports (
  id INTEGER PRIMARY KEY, agent_client TEXT, rule_name TEXT, expected TEXT, actual TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()), UNIQUE(agent_client,rule_name,expected,actual)
);
