const { REPORT_BASE } = require("../config/report");

/**
 * Teruskan PDF "per nomor dokumen" dari report microservice (token user ikut diteruskan).
 * Nomor dikirim dengan dua nama (NoXxx sesuai parameter SP, dan no_xxx) — yang tidak dipakai diabaikan.
 */
async function sendReportPdf(req, res, { path, params, no }) {
  try {
    const qs = new URLSearchParams(params.map((p) => [p, no])).toString();
    const upstream = await fetch(`${REPORT_BASE}/api/reports/${path}/pdf?${qs}`, {
      headers: { Authorization: req.headers.authorization || "", Accept: "application/pdf" },
    });
    if (!upstream.ok) {
      let message = `Gagal membuat laporan (${upstream.status})`;
      try {
        const body = await upstream.json();
        message = body.message || body.Message || message;
      } catch {
        // body bukan JSON — pakai pesan default
      }
      // Jangan teruskan 401 apa adanya: web menganggapnya sesi habis lalu logout.
      const status = upstream.status === 404 || upstream.status === 422 ? upstream.status : 502;
      return res.status(status).json({ success: false, message });
    }
    const pdf = Buffer.from(await upstream.arrayBuffer());
    const file = `laporan-${path}-${no}.pdf`.replace(/[^\w.-]/g, "_");
    res.set({
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="${file}"`,
      "Content-Length": pdf.length,
    });
    res.end(pdf);
  } catch (err) {
    console.error(`Error laporan ${path}:`, err);
    res.status(500).json({ success: false, message: "Gagal membuat laporan" });
  }
}

module.exports = { sendReportPdf };
