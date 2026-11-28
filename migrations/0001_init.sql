-- Cantavoci Judge Training — initial database schema
-- All times are stored as UTC ISO-8601 text. Dates people pick (due dates) are stored as YYYY-MM-DD.

CREATE TABLE people (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  email       TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name        TEXT NOT NULL DEFAULT '',
  role        TEXT NOT NULL DEFAULT 'judge' CHECK (role IN ('admin','leader','judge')),
  category    TEXT CHECK (category IN ('Singing','Music','Performance')),
  certified   INTEGER NOT NULL DEFAULT 0,          -- 1 = certified Guild judge (sets benchmarks)
  country     TEXT NOT NULL DEFAULT 'AU' CHECK (country IN ('AU','NZ')),
  tz          TEXT NOT NULL DEFAULT 'Australia/Brisbane',
  active      INTEGER NOT NULL DEFAULT 1,
  agreed_conduct_at TEXT,                           -- when they accepted the code of conduct
  apps        TEXT NOT NULL DEFAULT 'judging',      -- Cantavoci apps this person may use (comma-separated); admins use all
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

-- Wording shown in the two comment boxes, editable per category by its leader
CREATE TABLE category_prompts (
  category        TEXT PRIMARY KEY CHECK (category IN ('Singing','Music','Performance')),
  did_well_prompt TEXT NOT NULL,
  work_on_prompt  TEXT NOT NULL
);
INSERT INTO category_prompts VALUES
 ('Singing','What they did well (e.g. unit sound, ring, intonation, vocal skill)','The most important thing to work on to lift their singing'),
 ('Music','What they did well (e.g. arrangement fit, musical delivery, consonance)','The most important musical thing to work on'),
 ('Performance','What they did well (e.g. believability, connection, visual unity)','The most important performance thing to work on');

CREATE TABLE settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
INSERT INTO settings VALUES ('benchmark_min_scores','3'), ('judge_min_clips','10'), ('clip_seconds','20'), ('comment_max_words','25');

CREATE TABLE sets (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT NOT NULL,
  category    TEXT NOT NULL CHECK (category IN ('Singing','Music','Performance')),
  leader_id   INTEGER NOT NULL REFERENCES people(id),
  due_date    TEXT NOT NULL,                        -- YYYY-MM-DD, ends 11:59 pm in each judge's time zone
  status      TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','open','closed')),
  published_at TEXT,
  closed_at   TEXT,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE videos (
  id          TEXT PRIMARY KEY,                     -- 11-character YouTube id
  title       TEXT NOT NULL DEFAULT '',
  duration_s  INTEGER NOT NULL,
  available   INTEGER NOT NULL DEFAULT 1,
  checked_at  TEXT
);

CREATE TABLE clips (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  video_id    TEXT NOT NULL REFERENCES videos(id),
  start_s     INTEGER NOT NULL,
  len_s       INTEGER NOT NULL,
  note        TEXT NOT NULL DEFAULT '',             -- leader's private note, e.g. contest and year
  created_by  INTEGER REFERENCES people(id),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE set_clips (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  set_id    INTEGER NOT NULL REFERENCES sets(id) ON DELETE CASCADE,
  clip_id   INTEGER NOT NULL REFERENCES clips(id),
  position  INTEGER NOT NULL,
  UNIQUE (set_id, clip_id)
);

CREATE TABLE invitations (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  set_id         INTEGER NOT NULL REFERENCES sets(id) ON DELETE CASCADE,
  person_id      INTEGER NOT NULL REFERENCES people(id),
  invited_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  emailed_at     TEXT,
  finished_at    TEXT,
  reminders_off  INTEGER NOT NULL DEFAULT 0,
  reminders_sent TEXT NOT NULL DEFAULT '[]',        -- JSON list: "d7","d2","d0"
  UNIQUE (set_id, person_id)
);

-- A judge pressing play is recorded so the clip is heard only once
CREATE TABLE plays (
  set_clip_id INTEGER NOT NULL REFERENCES set_clips(id) ON DELETE CASCADE,
  person_id   INTEGER NOT NULL REFERENCES people(id),
  played_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  PRIMARY KEY (set_clip_id, person_id)
);

CREATE TABLE scores (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  set_clip_id  INTEGER NOT NULL REFERENCES set_clips(id) ON DELETE CASCADE,
  person_id    INTEGER NOT NULL REFERENCES people(id),
  score        INTEGER,                             -- NULL when skipped
  did_well     TEXT NOT NULL DEFAULT '',
  work_on      TEXT NOT NULL DEFAULT '',
  skipped      INTEGER NOT NULL DEFAULT 0,
  skip_reason  TEXT NOT NULL DEFAULT '',
  submitted_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  UNIQUE (set_clip_id, person_id)
);
CREATE INDEX scores_person ON scores(person_id);

CREATE TABLE login_tokens (
  token_hash  TEXT PRIMARY KEY,
  email       TEXT NOT NULL COLLATE NOCASE,
  expires_at  TEXT NOT NULL,
  used_at     TEXT,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
CREATE INDEX login_tokens_email ON login_tokens(email, created_at);

CREATE TABLE sessions (
  token_hash  TEXT PRIMARY KEY,
  person_id   INTEGER NOT NULL REFERENCES people(id),
  expires_at  TEXT NOT NULL
);

CREATE TABLE feedback (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  person_id   INTEGER NOT NULL REFERENCES people(id),
  set_id      INTEGER REFERENCES sets(id),
  answers     TEXT NOT NULL,                        -- JSON
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);
