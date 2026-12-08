-- Mithi component history — deduped by project + component + date + kml type.
-- Fast latest lookups via composite indexes.

CREATE TABLE IF NOT EXISTS component_history (
  id              BIGSERIAL PRIMARY KEY,
  project_id      TEXT NOT NULL DEFAULT 'mithi',
  component_type  TEXT NOT NULL,
  data_date       DATE NOT NULL,
  kml_type        TEXT NOT NULL DEFAULT 'default',
  fingerprint     TEXT NOT NULL,
  payload         JSONB NOT NULL,
  kml_refs        JSONB,
  source          TEXT NOT NULL DEFAULT 'jalnetra-live',
  fetched_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Same day + same component + same KML type → no duplicate row.
-- Named constraint so ON CONFLICT (project_id, component_type, data_date, kml_type) works.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'uq_component_history_day_type'
  ) THEN
    ALTER TABLE component_history
      ADD CONSTRAINT uq_component_history_day_type
      UNIQUE (project_id, component_type, data_date, kml_type);
  END IF;
END $$;

-- Latest retrieval: ORDER BY data_date DESC, fetched_at DESC
CREATE INDEX IF NOT EXISTS idx_component_history_latest
  ON component_history (project_id, component_type, data_date DESC, fetched_at DESC);

CREATE INDEX IF NOT EXISTS idx_component_history_fingerprint
  ON component_history (project_id, component_type, fingerprint);

COMMENT ON TABLE component_history IS
  'Cached JalNetra payloads (geology, bank-erosion, LULC, WQ suite, etc). Deduped per calendar day + kml_type.';

COMMENT ON COLUMN component_history.component_type IS
  'JalNetra id: lithology | bank-erosion | lulc | salinity | water-quality | water-depth | eutrophication | nitrogen | coliform | main-bod-cod | streams-bod-cod | vegetation-* | …';

-- ── Flood store ─────────────────────────────────────────────────────────────
-- JalNetra kml_ids expire and every POST reprocesses the whole window, so we keep
-- every scene (and its overlay KML) per AOI + date. A repeated date is an upsert
-- (hit_count++), never a duplicate, and loads from here instantly.
CREATE TABLE IF NOT EXISTS flood_scenes (
  id             BIGSERIAL PRIMARY KEY,
  project_id     TEXT NOT NULL DEFAULT 'mithi',
  aoi_hash       TEXT NOT NULL,
  scene_date     DATE NOT NULL,
  pre_date       DATE,
  post_date      DATE,
  flood_area_ha  DOUBLE PRECISION,
  water_area_ha  DOUBLE PRECISION,
  kml_id         TEXT,
  meta           JSONB,
  overlay_kml    TEXT,
  hit_count      INTEGER NOT NULL DEFAULT 1,
  first_seen_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_flood_scene UNIQUE (project_id, aoi_hash, scene_date)
);
CREATE INDEX IF NOT EXISTS idx_flood_scenes_lookup
  ON flood_scenes (project_id, aoi_hash, scene_date DESC);

CREATE TABLE IF NOT EXISTS flood_catalog (
  project_id   TEXT NOT NULL DEFAULT 'mithi',
  aoi_hash     TEXT NOT NULL,
  response     JSONB NOT NULL,
  scene_count  INTEGER NOT NULL DEFAULT 0,
  latest_date  DATE,
  fetched_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (project_id, aoi_hash)
);

-- Monthly JalNetra silt products (classification + volume). One row per kind+month;
-- the KML (with its embedded PNG GroundOverlay) is stored because JalNetra kml_ids expire.
CREATE TABLE IF NOT EXISTS silt_months (
  project_id  TEXT NOT NULL DEFAULT 'mithi',
  kind        TEXT NOT NULL,            -- 'classification' | 'volume'
  period      TEXT NOT NULL,            -- 'YYYY-MM'
  summary     JSONB,                    -- JalNetra per-month stats (categories / volume / water area)
  kml_text    TEXT,
  fetched_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (project_id, kind, period)
);
