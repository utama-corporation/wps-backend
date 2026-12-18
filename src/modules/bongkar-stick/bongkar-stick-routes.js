const express = require("express");
const router = express.Router();
const verifyToken = require("../../core/middleware/verify-token");
const attachPermissions = require("../../core/middleware/attach-permissions");
const requirePermission = require("../../core/middleware/require-permission");
const svc = require("./bongkar-stick-service");
const { sendReportPdf } = require("../../core/utils/report-pdf-proxy");

router.use(express.json());

// Guard dipasang per route: router ini di-mount di "/api" sehingga router.use akan ikut kena modul lain.
const guard = (action) => [verifyToken, attachPermissions, requirePermission(`bongkar_stick:${action}`)];

/** Bungkus service: hasil -> { success, data, message }. */
const handle = (fn, message) => async (req, res) => {
  try {
    const data = await fn(req);
    res.json({ success: true, data, message: data?.message || message });
  } catch (err) {
    console.error("BongkarStick Error:", err.message);
    res.status(err.status || err.statusCode || 500).json({ success: false, message: err.message });
  }
};

const no = (req) => String(req.params.no || "").trim();

router.get("/bongkar-stick/list", guard("read"), handle((req) => svc.getAll(req.query), "OK"));
router.get("/bongkar-stick/label-info", guard("read"), handle((req) => svc.getLabelInfo(req.query.label), "OK"));
router.get("/bongkar-stick/detail/:no", guard("read"), handle((req) => svc.getDetail(no(req)), "OK"));
router.get("/bongkar-stick/scan-ready/:no", guard("read"), handle((req) => svc.scanReady(no(req)), "OK"));
router.get("/bongkar-stick/:no/pdf", guard("read"), (req, res) =>
  sendReportPdf(req, res, { path: "bongkar-stick", params: ["NoBongkarStick", "no_bongkar_stick"], no: no(req) }),
);
router.get("/bongkar-stick/:no/history", guard("read"), handle((req) => svc.getHistory(no(req)), "OK"));
router.post("/bongkar-stick/lookup", guard("read"), async (req, res) => {
  try {
    const data = await svc.lookup(req.body?.noBongkarStick, req.body?.label);
    res.json({ success: data.ok, data, message: data.message || "Label valid" });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, message: err.message });
  }
});
router.post("/bongkar-stick", guard("create"), handle((req) => svc.createHeader(req.body || {}, req.username), "Data berhasil dibuat"));
router.put("/bongkar-stick/:no", guard("update"), handle((req) => svc.updateHeader(no(req), req.body || {}, req.username), "Data berhasil diupdate"));
router.post("/bongkar-stick/:no/save", guard("update"), handle((req) => svc.saveDetail(no(req), req.body, req.username), "Berhasil menyimpan data"));
router.delete("/bongkar-stick/:no", guard("delete"), handle((req) => svc.deleteHeader(no(req), req.username), "Data berhasil dihapus"));
router.delete("/bongkar-stick/:no/label", guard("delete"), handle((req) => svc.deleteLabel(no(req), req.query.label, req.username), "Label dilepas"));
router.delete("/bongkar-stick/:no/output", guard("delete"), handle((req) => svc.deleteOutputLabel(no(req), req.query.label, req.username), "Label output dilepas"));

module.exports = router;
