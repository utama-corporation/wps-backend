const express = require("express");
const router = express.Router();
const verifyToken = require("../../../core/middleware/verify-token");
const attachPermissions = require("../../../core/middleware/attach-permissions");
const requirePermission = require("../../../core/middleware/require-permission");
const { resetPrintHandler } = require("../../../core/utils/print-limit");
const ctrl = require("./label-st-controller");

router.use(express.json());
router.use(verifyToken, attachPermissions);

// GET /api/label/st/list -> list semua label ST (paginated)
router.get(
  "/label/st/list",
  requirePermission("label_st:read"),
  ctrl.getAllLabels,
);

// GET /api/label/st/generate-no -> auto-generate NoST
router.get(
  "/label/st/generate-no",
  requirePermission("label_st:read"),
  ctrl.generateNoST,
);

// GET /api/label/st/masters -> all combo data + tellyDefault
// GET /api/label/st/po-lock -> ukuran yang diizinkan PO untuk form label
router.get(
  "/label/st/po-lock",
  requirePermission("label_st:read"),
  ctrl.getPOLock,
);

router.get(
  "/label/st/masters",
  requirePermission("label_st:read"),
  ctrl.getMasters,
);

// GET /api/label/st/susun?date= -> list bongkar susun per tanggal
router.get(
  "/label/st/susun",
  requirePermission("label_st:read"),
  ctrl.getSusunList,
);

// GET /api/label/st/bongkar-stick?date= -> list bongkar stick per tanggal
router.get(
  "/label/st/bongkar-stick",
  requirePermission("label_st:read"),
  ctrl.getBongkarStickList,
);

// GET /api/label/st/by-date?date= -> output card per tanggal
router.get(
  "/label/st/by-date",
  requirePermission("label_st:read"),
  ctrl.getOutputByDate,
);

// GET /api/label/st/lookup-nokb/:nokb -> lookup from KayuBulat_h
router.get(
  "/label/st/lookup-nokb/:nokb",
  requirePermission("label_st:read"),
  ctrl.lookupNoKB,
);

// GET /api/label/st/detail/:nost -> detail by no ST
router.get(
  "/label/st/detail/:nost",
  requirePermission("label_st:read"),
  ctrl.getDetailByNo,
);

// GET /api/label/st/:nost/edit -> header data with IDs for editing
router.get(
  "/label/st/:nost/edit",
  requirePermission("label_st:read"),
  ctrl.getHeaderForEdit,
);

// GET /api/label/st/:nost/pdf -> generate PDF label ST
router.get(
  "/label/st/:nost/pdf",
  requirePermission("label_st:read"),
  ctrl.generatePdf,
);

// PUT /api/label/st/:nost/print/reset -> reset status cetak
router.put(
  "/label/st/:nost/print/reset",
  requirePermission("label_st:reset_print"),
  resetPrintHandler({ table: "ST_h", keyCol: "NoST", param: "nost", label: "ST" }),
);

// GET /api/label/st/:nost -> data mentah label
router.get(
  "/label/st/:nost",
  requirePermission("label_st:read"),
  ctrl.getLabelData,
);

// PUT /api/label/st/:nost -> update label
router.put(
  "/label/st/:nost",
  requirePermission("label_st:update"),
  ctrl.updateLabel,
);

// DELETE /api/label/st/:nost -> delete label
router.delete(
  "/label/st/:nost",
  requirePermission("label_st:delete"),
  ctrl.deleteLabel,
);

// POST /api/label/st/preview-upah -> preview upah kru stick saat input/ubah label.
// Hanya menghitung (tidak menulis): cukup salah satu izin buat ATAU ubah label.
router.post(
  "/label/st/preview-upah",
  (req, res, next) => {
    const p = req.userPermissions;
    if (p && (p.has("*") || p.has("label_st:create") || p.has("label_st:update"))) return next();
    return res.status(403).json({
      success: false,
      message: "Forbidden: insufficient permission",
      required: ["label_st:create", "label_st:update"],
    });
  },
  ctrl.previewUpah,
);

// POST /api/label/st -> create new label ST
router.post(
  "/label/st",
  requirePermission("label_st:create"),
  ctrl.createLabel,
);

module.exports = router;
