ALTER TABLE users ADD COLUMN IF NOT EXISTS external_user_id text;
CREATE UNIQUE INDEX IF NOT EXISTS users_external_user_id_uidx ON users (external_user_id);
