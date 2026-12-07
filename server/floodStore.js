import { pool } from "./db.js";

const PROJECT = "mithi";
const ymd = (v) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);

function dateStr(d) {
  if (!d) return null;
  if (typeof d === "string") return d.slice(0, 10);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** Save the JalNetra response; upsert each datewise row (same date → update, hit_count++). */
export async function storeCatalog(aoiHash, response) {
  const rows = (Array.isArray(response?.datewise) ? response.datewise : []).filter(
    (d) => d?.kml_id && ymd(d.date || d.post_date),
  );
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    for (const d of rows) {
      await client.query(
        `INSERT INTO flood_scenes
           (project_id, aoi_hash, scene_date, pre_date, post_date, flood_area_ha, water_area_ha, kml_id, meta)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
         ON CONFLICT (project_id, aoi_hash, scene_date) DO UPDATE SET
           pre_date = EXCLUDED.pre_date, post_date = EXCLUDED.post_date,
           flood_area_ha = EXCLUDED.flood_area_ha, water_area_ha = EXCLUDED.water_area_ha,
           kml_id = EXCLUDED.kml_id, meta = EXCLUDED.meta,
           hit_count = flood_scenes.hit_count + 1, last_seen_at = NOW()`,
        [PROJECT, aoiHash, ymd(d.date || d.post_date), ymd(d.pre_date), ymd(d.post_date),
         num(d.flood_area_ha), num(d.water_area_ha), d.kml_id, JSON.stringify(d)],
      );
    }
    const latest = rows.map((d) => ymd(d.date || d.post_date)).sort().pop() || null;
    await client.query(
      `INSERT INTO flood_catalog (project_id, aoi_hash, response, scene_count, latest_date, fetched_at)
       VALUES ($1,$2,$3,$4,$5,NOW())
       ON CONFLICT (project_id, aoi_hash) DO UPDATE SET
         response = EXCLUDED.response, scene_count = EXCLUDED.scene_count,
         latest_date = EXCLUDED.latest_date, fetched_at = NOW()`,
      [PROJECT, aoiHash, JSON.stringify(response), rows.length, latest],
    );
    await client.query("COMMIT");
    return { scenes: rows.length, latest };
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

export async function getCatalog(aoiHash) {
  const r = await pool.query(
    "SELECT response, fetched_at FROM flood_catalog WHERE project_id=$1 AND aoi_hash=$2",
    [PROJECT, aoiHash],
  );
  return r.rows[0] ? { response: r.rows[0].response, fetchedAt: r.rows[0].fetched_at } : null;
}

export async function storeOverlay(aoiHash, date, overlayKml) {
  const r = await pool.query(
    `INSERT INTO flood_scenes (project_id, aoi_hash, scene_date, overlay_kml)
     VALUES ($1,$2,$3,$4)
     ON CONFLICT (project_id, aoi_hash, scene_date) DO UPDATE SET
       overlay_kml = EXCLUDED.overlay_kml, last_seen_at = NOW()
     RETURNING id`,
    [PROJECT, aoiHash, date, overlayKml],
  );
  return r.rows[0]?.id;
}

export async function getOverlay(aoiHash, date) {
  const r = await pool.query(
    `UPDATE flood_scenes SET hit_count = hit_count + 1, last_seen_at = NOW()
     WHERE project_id=$1 AND aoi_hash=$2 AND scene_date=$3 AND overlay_kml IS NOT NULL
     RETURNING overlay_kml`,
    [PROJECT, aoiHash, date],
  );
  return r.rows[0]?.overlay_kml || null;
}

export async function listScenes(aoiHash) {
  const r = await pool.query(
    `SELECT scene_date, flood_area_ha, water_area_ha, hit_count, last_seen_at,
            (overlay_kml IS NOT NULL) AS has_overlay
     FROM flood_scenes WHERE project_id=$1 AND aoi_hash=$2 ORDER BY scene_date DESC`,
    [PROJECT, aoiHash],
  );
  return r.rows.map((x) => ({ ...x, scene_date: dateStr(x.scene_date) }));
}
