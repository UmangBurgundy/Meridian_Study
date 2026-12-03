-- Migration for existing databases created with the initial schema.
-- Run against D1 with: wrangler d1 execute meridian-db --file=drizzle/0001_production_fields.sql

CREATE TABLE IF NOT EXISTS courses (
  id TEXT PRIMARY KEY,
  tag TEXT NOT NULL,
  name TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL,
  schedule TEXT NOT NULL,
  fee TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS rate_limits (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL DEFAULT 0,
  window_start INTEGER NOT NULL
);

INSERT OR IGNORE INTO courses (id, tag, name, description, schedule, fee, sort_order) VALUES
  ('school-foundations', 'CLASSES 9–10', 'School Foundations', 'Build confidence in maths and science alongside your school syllabus.', 'Mon, Wed, Fri · 4:30–6 pm', '₹2,500 / month', 1),
  ('cbse-board-prep', 'CLASSES 11–12', 'CBSE Board Prep', 'Work through concepts, past papers and timed practice for your board exams.', 'Tue, Thu, Sat · 5–7 pm', '₹3,500 / month', 2),
  ('jee-neet-prep', 'CLASSES 11–12', 'JEE & NEET Prep', 'Choose the track for your entrance exam and practise with weekly topic tests.', 'Sat, Sun · 9 am–12 pm', '₹5,000 / month', 3);
