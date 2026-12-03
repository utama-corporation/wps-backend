/* Batas Jumlah Tingkat Label ST yang diatur per tarif upah stick.
 * Tarif lama tetap dipakai dengan batas bawaan 999 sampai diubah.
 * Aman dijalankan ulang. */

IF COL_LENGTH(N'dbo.MstTarifUpahStick', N'MaxTingkat') IS NULL
BEGIN
  ALTER TABLE dbo.MstTarifUpahStick
    ADD MaxTingkat INT NOT NULL
      CONSTRAINT DF_MstTarifUpahStick_MaxTingkat DEFAULT (999);
END;
GO

IF NOT EXISTS (
  SELECT 1 FROM sys.check_constraints
  WHERE name = N'CK_MstTarifUpahStick_MaxTingkat'
    AND parent_object_id = OBJECT_ID(N'dbo.MstTarifUpahStick')
)
BEGIN
  ALTER TABLE dbo.MstTarifUpahStick
    ADD CONSTRAINT CK_MstTarifUpahStick_MaxTingkat CHECK (MaxTingkat BETWEEN 1 AND 999);
END;
GO
