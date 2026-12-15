const service = require("./dashboard-home-service");
const stokService = require("./dashboard-stok-service");

exports.home = async (req, res) => {
  const range = Number.parseInt(req.query.range ?? "7", 10);
  if (!service.RANGES.includes(range)) {
    return res.status(400).json({
      success: false,
      message: `Parameter range harus salah satu dari ${service.RANGES.join(", ")}.`,
    });
  }
  try {
    const data = await service.getHome({ permissions: req.userPermissions, range });
    res.json({ success: true, data });
  } catch (err) {
    console.error("Error dashboard home:", err);
    res.status(500).json({ success: false, message: "Terjadi kesalahan di server" });
  }
};

/** Stok akhir per proses produksi: angka hari ini, tren harian, rincian per jenis. */
exports.stok = async (req, res) => {
  const range = Number.parseInt(req.query.range ?? "30", 10);
  if (!stokService.RANGES.includes(range)) {
    return res.status(400).json({
      success: false,
      message: `Parameter range harus salah satu dari ${stokService.RANGES.join(", ")}.`,
    });
  }
  try {
    const data = await stokService.getStok({ permissions: req.userPermissions, range });
    res.json({ success: true, data });
  } catch (err) {
    console.error("Error dashboard stok:", err);
    res.status(500).json({ success: false, message: "Terjadi kesalahan di server" });
  }
};

/** Panel ringkasan v2: saldo KB/racip per jenis, ruang KD, SPK aktif, penjualan per buyer. */
exports.panel = async (req, res) => {
  const panelService = require("./dashboard-panel-service");
  const range = Number.parseInt(req.query.range ?? "7", 10);
  if (!panelService.RANGES.includes(range)) {
    return res.status(400).json({
      success: false,
      message: `Parameter range harus salah satu dari ${panelService.RANGES.join(", ")}.`,
    });
  }
  try {
    const data = await panelService.getPanels({ permissions: req.userPermissions, range });
    res.json({ success: true, data });
  } catch (err) {
    console.error("Error dashboard panel:", err);
    res.status(500).json({ success: false, message: "Terjadi kesalahan di server" });
  }
};
