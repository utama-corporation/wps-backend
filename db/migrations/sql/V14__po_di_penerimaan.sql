/* PO dipilih di PENERIMAAN ST (boleh lebih dari satu), bukan di label.
 *   PenerimaanSTPembelian_PO = daftar PO yang dipakai penerimaan (banyak-ke-banyak)
 *   Label (PenerimaanSTPembelian_d) tidak lagi membawa NoPO; kiriman dibagi otomatis ke PO
 *   lewat dbo.SP_AlokasiKirimPOSawnTimber.
 *
 * SELF-CONTAINED: jalan dari keadaan setelah V11 (PO di label) maupun dari keadaan lama
 * (PenerimaanSTPembelian_h.NoPO). Aman dijalankan ulang.
 * Setelah ini jalankan: R__tr_Audit_PenerimaanSTPembelian_PO, R__sp_AlokasiKirimPOSawnTimber,
 * R__sp_LapOutstandingPOSawnTimber. */

/* 0) Prasyarat. */
IF OBJECT_ID(N'dbo.POSupplierST_h', N'U') IS NULL OR OBJECT_ID(N'dbo.PenerimaanSTPembelian_d', N'U') IS NULL
BEGIN
  RAISERROR(N'V14 dilewati: tabel POSupplierST_h / PenerimaanSTPembelian_d belum ada. Jalankan V3-V5 dulu.', 16, 1);
  SET NOEXEC ON;
END
GO

/* 1) Tabel penghubung. */
IF OBJECT_ID(N'dbo.PenerimaanSTPembelian_PO', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.PenerimaanSTPembelian_PO (
    NoPenerimaanST varchar(13) NOT NULL
      CONSTRAINT FK_PenerimaanSTPembelian_PO_h
        REFERENCES dbo.PenerimaanSTPembelian_h (NoPenerimaanST) ON DELETE CASCADE,
    NoPO varchar(13) NOT NULL
      CONSTRAINT FK_PenerimaanSTPembelian_PO_PO REFERENCES dbo.POSupplierST_h (NoPO),
    CONSTRAINT PK_PenerimaanSTPembelian_PO PRIMARY KEY (NoPenerimaanST, NoPO)
  );
END
GO

IF NOT EXISTS (
  SELECT 1 FROM sys.indexes
  WHERE name = N'IX_PenerimaanSTPembelian_PO_NoPO' AND object_id = OBJECT_ID(N'dbo.PenerimaanSTPembelian_PO')
)
  CREATE INDEX IX_PenerimaanSTPembelian_PO_NoPO ON dbo.PenerimaanSTPembelian_PO (NoPO);
GO

/* 2) Isi penghubung dari data yang ada: PO yang dipakai label (model V11) dan/atau
 *    kolom lama di header penerimaan (model sebelum V9). */
IF COL_LENGTH(N'dbo.PenerimaanSTPembelian_d', N'NoPO') IS NOT NULL
BEGIN
  EXEC(N'
    INSERT INTO dbo.PenerimaanSTPembelian_PO (NoPenerimaanST, NoPO)
    SELECT DISTINCT d.NoPenerimaanST, d.NoPO
    FROM dbo.PenerimaanSTPembelian_d d
    INNER JOIN dbo.PenerimaanSTPembelian_h h ON h.NoPenerimaanST = d.NoPenerimaanST
    WHERE d.NoPO IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM dbo.PenerimaanSTPembelian_PO x WHERE x.NoPenerimaanST = d.NoPenerimaanST AND x.NoPO = d.NoPO);
  ');
END

IF COL_LENGTH(N'dbo.PenerimaanSTPembelian_h', N'NoPO') IS NOT NULL
BEGIN
  EXEC(N'
    INSERT INTO dbo.PenerimaanSTPembelian_PO (NoPenerimaanST, NoPO)
    SELECT h.NoPenerimaanST, h.NoPO
    FROM dbo.PenerimaanSTPembelian_h h
    WHERE h.NoPO IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM dbo.PenerimaanSTPembelian_PO x WHERE x.NoPenerimaanST = h.NoPenerimaanST AND x.NoPO = h.NoPO);
  ');
END
GO

/* 3) Trigger label membaca kolom NoPO yang akan dihapus: lepas dulu. */
IF OBJECT_ID(N'dbo.tr_Audit_PenerimaanSTPembelian_d', N'TR') IS NOT NULL
  DROP TRIGGER dbo.tr_Audit_PenerimaanSTPembelian_d;
GO

/* 4) Label tidak lagi membawa PO. */
IF EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = N'FK_PenerimaanSTPembelian_d_POSupplier')
  ALTER TABLE dbo.PenerimaanSTPembelian_d DROP CONSTRAINT FK_PenerimaanSTPembelian_d_POSupplier;
GO

IF EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = N'FK_PenerimaanSTPembelian_d_PO')
  ALTER TABLE dbo.PenerimaanSTPembelian_d DROP CONSTRAINT FK_PenerimaanSTPembelian_d_PO;
GO

IF EXISTS (
  SELECT 1 FROM sys.indexes
  WHERE name = N'IX_PenerimaanSTPembelian_d_NoPO' AND object_id = OBJECT_ID(N'dbo.PenerimaanSTPembelian_d')
)
  DROP INDEX IX_PenerimaanSTPembelian_d_NoPO ON dbo.PenerimaanSTPembelian_d;
GO

IF COL_LENGTH(N'dbo.PenerimaanSTPembelian_d', N'NoPO') IS NOT NULL
  ALTER TABLE dbo.PenerimaanSTPembelian_d DROP COLUMN NoPO;
GO

/* 5) Sisa model lama di header penerimaan. */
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

SET NOEXEC OFF;
GO
