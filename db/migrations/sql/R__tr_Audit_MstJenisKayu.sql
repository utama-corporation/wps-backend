/* ===== [dbo].[tr_Audit_MstJenisKayu] ON [dbo].[MstJenisKayu] ===== */
/* Riwayat buat baru / ubah / hapus master jenis kayu ke dbo.AuditTrail, satu baris audit per jenis kayu. */
CREATE OR ALTER TRIGGER [dbo].[tr_Audit_MstJenisKayu]
ON [dbo].[MstJenisKayu]
AFTER INSERT, UPDATE, DELETE
AS
BEGIN
  SET NOCOUNT ON;

  BEGIN TRY
    DECLARE @actor nvarchar(128) = LEFT(COALESCE(
      CONVERT(nvarchar(128), TRY_CONVERT(int, SESSION_CONTEXT(N'actor_id'))),
      CAST(SESSION_CONTEXT(N'actor') AS nvarchar(128)),
      SUSER_SNAME()), 128);
    DECLARE @rid nvarchar(64) = LEFT(CAST(SESSION_CONTEXT(N'request_id') AS nvarchar(64)), 64);

    ;WITH Baris AS (
      SELECT IdJenisKayu FROM inserted
      UNION
      SELECT IdJenisKayu FROM deleted
    ), Data AS (
      SELECT b.IdJenisKayu,
             (SELECT d.* FROM deleted d WHERE d.IdJenisKayu = b.IdJenisKayu FOR JSON PATH, INCLUDE_NULL_VALUES) AS OldData,
             (SELECT i.* FROM inserted i WHERE i.IdJenisKayu = b.IdJenisKayu FOR JSON PATH, INCLUDE_NULL_VALUES) AS NewData
      FROM Baris b
    )
    INSERT dbo.AuditTrail(Action, TableName, Actor, RequestId, PK, OldData, NewData)
    SELECT CASE WHEN OldData IS NULL THEN 'INSERT' WHEN NewData IS NULL THEN 'DELETE' ELSE 'UPDATE' END,
           'MstJenisKayu', @actor, @rid,
           CONCAT('{"IdJenisKayu":', IdJenisKayu, '}'),
           OldData, NewData
    FROM Data
    -- Simpan tanpa perubahan apa pun tidak dicatat.
    WHERE OldData IS NULL OR NewData IS NULL OR OldData COLLATE Latin1_General_BIN2 <> NewData COLLATE Latin1_General_BIN2;
  END TRY
  BEGIN CATCH
    PRINT CONCAT('[AUDIT_WARN][tr_Audit_MstJenisKayu] ', ERROR_MESSAGE());
  END CATCH
END;
