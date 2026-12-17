const service = require("./kpi-service");

// kpi:read = izin khusus menu ini; pemegang Dashboard Sawmill (manajemen) ikut boleh.
const IZIN = ["*", "kpi:read", "dashboard_sawmill:read"];

exports.kpi = async (req, res) => {
  if (!IZIN.some((p) => req.userPermissions.has(p))) {
    return res.status(403).json({ success: false, message: "Forbidden: insufficient permission", required: "kpi:read" });
  }
  try {
    res.json({ success: true, data: await service.getKpi({ bulan: String(req.query.bulan || "").trim() }) });
  } catch (err) {
    if (err.statusCode) return res.status(err.statusCode).json({ success: false, message: err.message });
    console.error("Error KPI:", err);
    res.status(500).json({ success: false, message: "Gagal memuat KPI" });
  }
};
