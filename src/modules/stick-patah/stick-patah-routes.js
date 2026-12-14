const express = require("express");
const verifyToken = require("../../core/middleware/verify-token");
const attachPermissions = require("../../core/middleware/attach-permissions");
const requirePermission = require("../../core/middleware/require-permission");
const ctrl = require("./stick-patah-controller");
const { receiveFoto, saveFoto } = require("./stick-patah-upload");

/* SO Stick Patah. Izin: stick_patah:create | read | update | delete (migrasi V15). */
const router = express.Router();
router.use(express.json());
router.use(verifyToken, attachPermissions);

router.get("/config", requirePermission("stick_patah:read"), ctrl.config);
router.get("/", requirePermission("stick_patah:read"), ctrl.list);
router.get("/:no/pdf", requirePermission("stick_patah:read"), ctrl.pdf);
router.get("/:no", requirePermission("stick_patah:read"), ctrl.get);
router.post("/", requirePermission("stick_patah:create"), ctrl.create);
router.put("/:no", requirePermission("stick_patah:update"), ctrl.update);
router.delete("/:no", requirePermission("stick_patah:delete"), ctrl.remove);
router.post("/:no/foto/:divisi", requirePermission("stick_patah:update"), receiveFoto, saveFoto);
router.delete("/:no/foto/:id", requirePermission("stick_patah:update"), ctrl.removeFoto);

module.exports = router;
