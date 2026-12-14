const svc = require("./stick-patah-service");

const handler = (fn, message) => async (req, res) => {
  try {
    const data = await fn(req);
    res.json({ success: true, data, ...(message ? { message } : {}) });
  } catch (err) {
    if (!err.status) console.error("Error stick patah:", err);
    res.status(err.status || 500).json({ success: false, message: err.status ? err.message : "Terjadi kesalahan di server" });
  }
};

exports.config = handler(() => svc.config());
exports.list = handler((req) => svc.list({ tahun: req.query.tahun }));
exports.get = handler((req) => svc.get(req.params.no));
exports.create = handler((req) => svc.create(req.body || {}, req.username), "SO Stick Patah berhasil disimpan");
exports.update = handler((req) => svc.update(req.params.no, req.body || {}, req.username), "SO Stick Patah berhasil diubah");
exports.remove = handler((req) => svc.remove(req.params.no), "SO Stick Patah berhasil dihapus");
exports.removeFoto = handler((req) => svc.removeFoto(req.params.no, req.params.id), "Foto berhasil dihapus");

/** PDF satu SO langsung dari menu (izin stick_patah:read, tanpa izin laporan). */
exports.pdf = async (req, res) => {
  try {
    const pdf = await require("./stick-patah-report").generateSo({ no: req.params.no }, req.username);
    res.set({
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="so-stick-patah-${String(req.params.no).replace(/[^\w.-]/g, "_")}.pdf"`,
      "Content-Length": pdf.length,
    });
    res.end(pdf);
  } catch (err) {
    if (!err.status) console.error("Error PDF stick patah:", err);
    res.status(err.status || 500).json({ success: false, message: err.status ? err.message : "Gagal membuat laporan" });
  }
};
