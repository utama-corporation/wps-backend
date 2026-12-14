// Upload foto dokumentasi SO Stick Patah ke MinIO (putar + kecilkan + watermark).
const multer = require("multer");
const path = require("path");
const sharp = require("sharp");

const { putImage, removeObject } = require("../../core/utils/minio-client");
const svc = require("./stick-patah-service");
const { MAX_FOTO_PER_DIVISI } = require("./stick-patah-config");

const xmlEsc = (s) =>
  String(s || "").replace(/[<>&'"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" })[c]);

/** dd/MM/yyyy HH:mm dalam WIB, tidak bergantung zona waktu server (Docker = UTC). */
const WIB = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Jakarta",
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
function waktu(d) {
  const p = Object.fromEntries(WIB.formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.day}/${p.month}/${p.year} ${p.hour}:${p.minute}`;
}

/** Watermark kanan bawah: nomor SO, divisi, waktu ambil, pengguna. */
function watermarkSvg(w, h, lines) {
  const fs = Math.max(14, Math.round(w * 0.024));
  const lineH = Math.round(fs * 1.35);
  const padding = Math.round(fs * 0.6);
  const margin = Math.round(w * 0.02);
  const boxW = Math.round(Math.max(...lines.map((l) => l.length)) * fs * 0.56) + padding * 2;
  const boxH = lineH * lines.length + padding * 2 - Math.round(fs * 0.3);
  const bx = w - boxW - margin;
  const by = h - boxH - margin;
  const texts = lines
    .map(
      (l, i) =>
        `<text x="${w - margin - padding}" y="${by + padding + Math.round(fs * 0.9) + i * lineH}" text-anchor="end" font-family="Arial, Helvetica, sans-serif" font-size="${fs}" font-weight="${i < 2 ? "bold" : "normal"}" fill="#ffffff">${xmlEsc(l)}</text>`,
    )
    .join("");
  return Buffer.from(
    `<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg"><rect x="${bx}" y="${by}" width="${boxW}" height="${boxH}" rx="${Math.round(fs * 0.4)}" fill="black" fill-opacity="0.5"/>${texts}</svg>`,
  );
}

const fileFilter = (req, file, cb) => {
  const ext = path.extname(file.originalname || "").toLowerCase();
  if (ext && ![".jpg", ".jpeg", ".png", ".webp"].includes(ext)) {
    return cb(Object.assign(new Error("File harus berupa gambar (.jpg, .jpeg, .png, .webp)"), { status: 400 }));
  }
  cb(null, true);
};

const multerFoto = multer({
  storage: multer.memoryStorage(),
  fileFilter,
  limits: { fileSize: 15 * 1024 * 1024, files: MAX_FOTO_PER_DIVISI },
}).array("foto", MAX_FOTO_PER_DIVISI);

/** Terima file `foto` (multipart), galat multer jadi 400 JSON. */
const receiveFoto = (req, res, next) =>
  multerFoto(req, res, (err) => {
    if (!err) return next();
    const message = err.code === "LIMIT_FILE_COUNT" || err.code === "LIMIT_UNEXPECTED_FILE"
      ? `Foto per divisi maksimal ${MAX_FOTO_PER_DIVISI}.`
      : err.code === "LIMIT_FILE_SIZE"
        ? "Ukuran foto maksimal 15 MB."
        : err.message;
    res.status(err.status || 400).json({ success: false, message });
  });

/** Cek kuota, kompres + watermark, simpan ke MinIO, lalu catat di database. */
async function saveFoto(req, res) {
  const files = req.files || [];
  if (!files.length) return res.status(400).json({ success: false, message: "Tidak ada foto yang dikirim." });
  const { no, divisi: kodeDivisi } = req.params;
  const uploaded = [];
  try {
    const { kode, divisi } = await svc.checkFotoSlot(no, kodeDivisi, files.length);
    const now = new Date();
    for (const f of files) {
      const base = await sharp(f.buffer)
        .rotate()
        .resize({ width: 1280, withoutEnlargement: true })
        .toBuffer()
        .catch(() => {
          throw Object.assign(new Error("File foto rusak atau bukan gambar."), { status: 400 });
        });
      const meta = await sharp(base).metadata();
      const svg = watermarkSvg(meta.width || 1280, meta.height || 720, [
        `SO Stick Patah ${no}`,
        divisi.nama,
        waktu(now),
        `Oleh: ${req.username || "-"}`,
      ]);
      const out = await sharp(base).composite([{ input: svg, top: 0, left: 0 }]).jpeg({ quality: 72 }).toBuffer();
      const name = `stick-patah/${no}_${kode}_${Date.now()}-${Math.round(Math.random() * 1e9)}.jpg`;
      uploaded.push(await putImage(name, out, "image/jpeg"));
    }
    const data = await svc.addFotos(no, kode, uploaded, req.username);
    res.json({ success: true, data, message: "Foto berhasil disimpan" });
  } catch (err) {
    await Promise.all(uploaded.map((k) => removeObject(k)));
    if (!err.status) console.error("Upload foto stick patah:", err);
    res.status(err.status || 500).json({ success: false, message: err.status ? err.message : "Gagal menyimpan foto" });
  }
}

module.exports = { receiveFoto, saveFoto, _test: { waktu } };
