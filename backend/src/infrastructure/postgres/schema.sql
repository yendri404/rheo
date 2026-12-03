-- Idempotent schema, applied on every boot (as a single transaction).
CREATE TABLE IF NOT EXISTS users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  name          text NOT NULL,
  address       text NOT NULL DEFAULT '',
  role          text NOT NULL CHECK (role IN ('driver', 'passenger')),
  push_token    text UNIQUE,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS companies (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS companies_name_key ON companies (lower(name));

-- A company's routes rotate in "position" order.
CREATE TABLE IF NOT EXISTS routes (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies (id) ON DELETE CASCADE,
  name       text NOT NULL,
  kind       text NOT NULL CHECK (kind IN ('pickup', 'dropoff')),
  opens_at   text CHECK (opens_at IS NULL OR opens_at ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  position   integer NOT NULL
);

CREATE INDEX IF NOT EXISTS routes_company ON routes (company_id, position);

-- Which companies a user is registered in.
CREATE TABLE IF NOT EXISTS user_companies (
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES companies (id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, company_id)
);

CREATE INDEX IF NOT EXISTS user_companies_company ON user_companies (company_id);

-- route_name/route_kind are a snapshot taken at start: editing or deleting a route never changes a trip.
CREATE TABLE IF NOT EXISTS trips (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq         bigint GENERATED ALWAYS AS IDENTITY,
  company_id  uuid NOT NULL REFERENCES companies (id) ON DELETE CASCADE,
  route_id    uuid REFERENCES routes (id) ON DELETE SET NULL,
  route_name  text NOT NULL,
  route_kind  text NOT NULL CHECK (route_kind IN ('pickup', 'dropoff')),
  driver_id   uuid REFERENCES users (id) ON DELETE SET NULL,
  status      text NOT NULL CHECK (status IN ('active', 'finished')),
  started_at  timestamptz NOT NULL,
  finished_at timestamptz
);

-- One-time upgrade of a database created before companies existed (trips had a fixed "route"
-- column and no company): everything that existed becomes part of the company "Eureka".
DO $$
DECLARE
  eureka uuid;
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'trips' AND column_name = 'company_id'
  ) THEN
    RETURN;
  END IF;

  INSERT INTO companies (name) VALUES ('Eureka') RETURNING id INTO eureka;
  INSERT INTO routes (company_id, name, kind, opens_at, position)
  VALUES
    (eureka, 'Mañana', 'pickup', '06:00', 0),
    (eureka, 'Norte', 'dropoff', '16:45', 1),
    (eureka, 'Sur', 'dropoff', '17:35', 2);
  INSERT INTO user_companies (user_id, company_id) SELECT id, eureka FROM users;

  ALTER TABLE trips
    ADD COLUMN company_id uuid REFERENCES companies (id) ON DELETE CASCADE,
    ADD COLUMN route_id   uuid REFERENCES routes (id) ON DELETE SET NULL,
    ADD COLUMN route_name text,
    ADD COLUMN route_kind text CHECK (route_kind IN ('pickup', 'dropoff')),
    ADD COLUMN driver_id  uuid REFERENCES users (id) ON DELETE SET NULL;

  UPDATE trips t
  SET company_id = eureka, route_id = r.id, route_name = r.name, route_kind = r.kind
  FROM routes r
  WHERE r.company_id = eureka
    AND r.position = CASE t.route WHEN 'manana' THEN 0 WHEN 'norte' THEN 1 ELSE 2 END;

  ALTER TABLE trips
    ALTER COLUMN company_id SET NOT NULL,
    ALTER COLUMN route_name SET NOT NULL,
    ALTER COLUMN route_kind SET NOT NULL;
  ALTER TABLE trips DROP COLUMN route;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'routes' AND column_name = 'opens_at'
  ) THEN
    ALTER TABLE routes
      ADD COLUMN opens_at text CHECK (opens_at IS NULL OR opens_at ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');
    UPDATE routes SET opens_at = '06:00' WHERE opens_at IS NULL AND lower(name) IN ('mañana', 'manana');
    UPDATE routes SET opens_at = '16:45' WHERE opens_at IS NULL AND lower(name) = 'norte';
    UPDATE routes SET opens_at = '17:35' WHERE opens_at IS NULL AND lower(name) = 'sur';
  END IF;
END $$;

-- At most one active trip per company, enforced by the database even under concurrent starts.
DROP INDEX IF EXISTS trips_one_active;
DROP INDEX IF EXISTS trips_seq;
CREATE UNIQUE INDEX IF NOT EXISTS trips_one_active_per_company ON trips (company_id) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS trips_company_seq ON trips (company_id, seq DESC);

CREATE TABLE IF NOT EXISTS trip_passengers (
  trip_id      uuid NOT NULL REFERENCES trips (id) ON DELETE CASCADE,
  user_id      uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  joined_at    timestamptz NOT NULL,
  confirmed_at timestamptz,
  PRIMARY KEY (trip_id, user_id)
);

CREATE TABLE IF NOT EXISTS route_signups (
  company_id   uuid NOT NULL REFERENCES companies (id) ON DELETE CASCADE,
  route_id     uuid NOT NULL REFERENCES routes (id) ON DELETE CASCADE,
  service_date text NOT NULL CHECK (service_date ~ '^\d{4}-\d{2}-\d{2}$'),
  user_id      uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  joined_at    timestamptz NOT NULL,
  PRIMARY KEY (route_id, service_date, user_id)
);

CREATE INDEX IF NOT EXISTS route_signups_company_date ON route_signups (company_id, service_date);

-- Cached driving polylines (OpenRouteService free tier), keyed by quantized origin->destination.
CREATE TABLE IF NOT EXISTS driving_route_cache (
  cache_key        text PRIMARY KEY,
  distance_meters  integer NOT NULL,
  duration_seconds integer NOT NULL,
  coordinates      jsonb NOT NULL,
  expires_at       timestamptz NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS driving_route_cache_expires ON driving_route_cache (expires_at);

-- Persistent quota counter enforcing free-tier API caps (daily or monthly) across server restarts.
CREATE TABLE IF NOT EXISTS api_quota_usage (
  service       text NOT NULL,
  period        text NOT NULL,
  request_count integer NOT NULL DEFAULT 0,
  PRIMARY KEY (service, period)
);
