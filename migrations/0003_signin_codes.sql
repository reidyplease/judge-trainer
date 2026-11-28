-- Sign-in codes: each emailed sign-in link also carries a 6-digit code that can be typed into the app.
-- Needed for the home-screen app on iPhone, which keeps its own sign-in separate from Safari
-- (a link opened from Mail would sign in Safari, not the installed app).
ALTER TABLE login_tokens ADD COLUMN code_hash TEXT;
ALTER TABLE login_tokens ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
