import { Router } from "express";
import { KINDS, listMonths, getKml, overlayFromKml, refreshAllSilt, siltStatus } from "../siltStore.js";

export const siltRouter = Router();
const okKind = (k) => Object.hasOwn(KINDS, k);
const okPeriod = (p) => /^\d{4}-\d{2}$/.test(String(p || ""));
const fail = (res, e) => res.status(500).json({ ok: false, error: e.message });

siltRouter.get("/status", (_req, res) => res.json({ ok: true, ...siltStatus() }));

siltRouter.post("/refresh", async (req, res) => {
  res.json({ ok: true, ...(await refreshAllSilt({ force: req.query.force === "1" })) });
});

siltRouter.get("/:kind/months", async (req, res) => {
  try {
    if (!okKind(req.params.kind)) return res.status(400).json({ ok: false, error: "bad_kind" });
    res.json({ ok: true, items: await listMonths(req.params.kind) });
  } catch (e) { fail(res, e); }
});

/** Raster for one month: PNG bytes; bounds travel in headers + the .json twin. */
siltRouter.get("/:kind/:period/overlay.png", async (req, res) => {
  try {
    if (!okKind(req.params.kind) || !okPeriod(req.params.period)) return res.status(400).json({ ok: false, error: "bad_params" });
    const ov = overlayFromKml(await getKml(req.params.kind, req.params.period));
    if (!ov) return res.status(404).json({ ok: false, error: "no_raster" });
    res.set("Content-Type", "image/png").set("Cache-Control", "public, max-age=3600").send(ov.png);
  } catch (e) { fail(res, e); }
});

siltRouter.get("/:kind/:period/bounds", async (req, res) => {
  try {
    if (!okKind(req.params.kind) || !okPeriod(req.params.period)) return res.status(400).json({ ok: false, error: "bad_params" });
    const ov = overlayFromKml(await getKml(req.params.kind, req.params.period));
    if (!ov) return res.status(404).json({ ok: false, error: "no_raster" });
    res.json({ ok: true, bounds: ov.bounds });
  } catch (e) { fail(res, e); }
});
