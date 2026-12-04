/* PO dipilih langsung di Label ST (PenerimaanSTPembelian_d.NoPO), bukan di Penerimaan.
 * Tabel penghubung PenerimaanSTPembelian_PO dihapus.
 *
 * Skrip ini SELF-CONTAINED: bisa dijalankan dari keadaan database mana pun setelah V3-V5, baik
 * V9 (multi PO) sudah dijalankan maupun belum. Aman dijalankan ulang.
 * Setelah ini jalankan ulang R__tr_Audit_PenerimaanSTPembelian_d dan R__tr_Audit_POSupplierST_*. */

/* 0) Prasyarat: tabel dasar harus sudah ada (V3-V5). Bila tidak, skrip dilewati dengan pesan jelas. */
IF OBJECT_ID(N'dbo.POSupplierST_h', N'U') IS NULL OR OBJECT_ID(N'dbo.PenerimaanSTPembelian_d', N'U') IS NULL
BEGIN
  RAISERROR(N'V11 dilewati: tabel POSupplierST_h / PenerimaanSTPembelian_d belum ada. Jalankan V3-V5 dulu.', 16, 1);
  SET NOEXEC ON;
END
GO

/* 1) Kolom NoPO pada label (biasanya sudah ditambah V9; di sini dijamin ada). */
IF COL_LENGTH(N'dbo.PenerimaanSTPembelian_d', N'NoPO') IS NULL
  ALTER TABLE dbo.PenerimaanSTPembelian_d ADD NoPO varchar(13) NULL;
GO

IF NOT EXISTS (
  SELECT 1 FROM sys.indexes
  WHERE name = N'IX_PenerimaanSTPembelian_d_NoPO' AND object_id = OBJECT_ID(N'dbo.PenerimaanSTPembelian_d')
)
  CREATE INDEX IX_PenerimaanSTPembelian_d_NoPO ON dbo.PenerimaanSTPembelian_d (NoPO);
GO

/* 2) Pindahkan hubungan lama ke label, dari sumber mana pun yang masih ada:
 *    a) tabel penghubung (V9 sudah jalan): penerimaan yang hanya memakai SATU PO -> label tanpa PO ikut PO itu;
 *    b) kolom lama PenerimaanSTPembelian_h.NoPO (V9 belum jalan): semua label penerimaan itu memakai PO tersebut. */
IF OBJECT_ID(N'dbo.PenerimaanSTPembelian_PO', N'U') IS NOT NULL
BEGIN
  EXEC(N'
    UPDATE d
    SET NoPO = (SELECT TOP 1 j.NoPO FROM dbo.PenerimaanSTPembelian_PO j WHERE j.NoPenerimaanST = d.NoPenerimaanST)
    FROM dbo.PenerimaanSTPembelian_d d
    WHERE d.NoPO IS NULL
      AND (SELECT COUNT(1) FROM dbo.PenerimaanSTPembelian_PO j WHERE j.NoPenerimaanST = d.NoPenerimaanST) = 1;
  ');
END

IF COL_LENGTH(N'dbo.PenerimaanSTPembelian_h', N'NoPO') IS NOT NULL
BEGIN
  EXEC(N'
    UPDATE d
    SET NoPO = h.NoPO
    FROM dbo.PenerimaanSTPembelian_d d
    INNER JOIN dbo.PenerimaanSTPembelian_h h ON h.NoPenerimaanST = d.NoPenerimaanST
    WHERE d.NoPO IS NULL AND h.NoPO IS NOT NULL;
  ');
END
GO

/* 3) Bersihkan sisa model lama (penghubung dan kolom di header penerimaan). */
IF EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = N'FK_PenerimaanSTPembelian_d_PO')
  ALTER TABLE dbo.PenerimaanSTPembelian_d DROP CONSTRAINT FK_PenerimaanSTPembelian_d_PO;
GO

IF EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = N'FK_PenerimaanSTPembelian_h_PO')
  ALTER TABLE dbo.PenerimaanSTPembelian_h DROP CONSTRAINT FK_PenerimaanSTPembelian_h_PO;
GO

IF EXISTS (
  SELECT 1 FROM sys.indexes
  WHERE name = N'IX_PenerimaanSTPembelian_h_NoPO' AND object_id = OBJECT_ID(N'dbo.PenerimaanSTPembelian_h')
)
  DROP INDEX IX_PenerimaanSTPembelian_h_NoPO ON dbo.PenerimaanSTPembelian_h;
GO

IF COL_LENGTH(N'dbo.PenerimaanSTPembelian_h', N'NoPO') IS NOT NULL
  ALTER TABLE dbo.PenerimaanSTPembelian_h DROP COLUMN NoPO;
GO

/* 4) Label menunjuk PO langsung (kolom NoPO sudah pasti ada di batch sebelumnya). */
IF NOT EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = N'FK_PenerimaanSTPembelian_d_POSupplier')
  ALTER TABLE dbo.PenerimaanSTPembelian_d
    ADD CONSTRAINT FK_PenerimaanSTPembelian_d_POSupplier FOREIGN KEY (NoPO) REFERENCES dbo.POSupplierST_h (NoPO);
GO

/* 5) Hapus penghubung beserta trigger auditnya. */
IF OBJECT_ID(N'dbo.tr_Audit_PenerimaanSTPembelian_PO', N'TR') IS NOT NULL
  DROP TRIGGER dbo.tr_Audit_PenerimaanSTPembelian_PO;
GO

IF OBJECT_ID(N'dbo.PenerimaanSTPembelian_PO', N'U') IS NOT NULL
  DROP TABLE dbo.PenerimaanSTPembelian_PO;
GO

SET NOEXEC OFF;
GO
