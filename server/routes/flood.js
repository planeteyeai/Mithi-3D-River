import { Router } from "express";
import { storeCatalog, getCatalog, storeOverlay, getOverlay, listScenes } from "../floodStore.js";

export const floodRouter = Router();
const okHash = (h) => typeof h === "string" && /^[\w-]{1,64}$/.test(h);
const okDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ""));
const fail = (res, err) => res.status(500).json({ ok: false, error: err.message });

floodRouter.get("/:aoi/catalog", async (req, res) => {
  try {
    if (!okHash(req.params.aoi)) return res.status(400).json({ ok: false, error: "bad_aoi" });
    const c = await getCatalog(req.params.aoi);
    if (!c) return res.status(404).json({ ok: false, error: "no_catalog" });
    res.json({ ok: true, ...c });
  } catch (e) { fail(res, e); }
});

floodRouter.post("/:aoi/catalog", async (req, res) => {
  try {
    if (!okHash(req.params.aoi)) return res.status(400).json({ ok: false, error: "bad_aoi" });
    if (!Array.isArray(req.body?.response?.datewise)) {
      return res.status(400).json({ ok: false, error: "response_required" });
    }
    res.json({ ok: true, ...(await storeCatalog(req.params.aoi, req.body.response)) });
  } catch (e) { fail(res, e); }
});

floodRouter.get("/:aoi/scenes", async (req, res) => {
  try {
    if (!okHash(req.params.aoi)) return res.status(400).json({ ok: false, error: "bad_aoi" });
    res.json({ ok: true, items: await listScenes(req.params.aoi) });
  } catch (e) { fail(res, e); }
});

floodRouter.get("/:aoi/scene/:date", async (req, res) => {
  try {
    if (!okHash(req.params.aoi) || !okDate(req.params.date)) {
      return res.status(400).json({ ok: false, error: "bad_params" });
    }
    const kml = await getOverlay(req.params.aoi, req.params.date);
    if (!kml) return res.status(404).json({ ok: false, error: "not_stored" });
    res.type("application/vnd.google-earth.kml+xml").send(kml);
  } catch (e) { fail(res, e); }
});

floodRouter.put("/:aoi/scene/:date", async (req, res) => {
  try {
    const kml = req.body?.overlayKml;
    if (!okHash(req.params.aoi) || !okDate(req.params.date) || typeof kml !== "string" || !kml) {
      return res.status(400).json({ ok: false, error: "bad_params" });
    }
    res.json({ ok: true, id: await storeOverlay(req.params.aoi, req.params.date, kml) });
  } catch (e) { fail(res, e); }
});
