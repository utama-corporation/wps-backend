/* ===== [dbo].[tr_Audit_StickPatah_Foto] ON [dbo].[StickPatah_Foto] ===== */
CREATE OR ALTER TRIGGER [dbo].[tr_Audit_StickPatah_Foto]
ON [dbo].[StickPatah_Foto]
AFTER INSERT, UPDATE, DELETE
AS
BEGIN
  SET NOCOUNT ON;

  BEGIN TRY
    DECLARE @actor nvarchar(128) =
      COALESCE(
        CONVERT(nvarchar(128), TRY_CONVERT(int, SESSION_CONTEXT(N'actor_id'))),
        CAST(SESSION_CONTEXT(N'actor') AS nvarchar(128)),
        SUSER_SNAME()
      );

    DECLARE @rid nvarchar(64) =
      CAST(SESSION_CONTEXT(N'request_id') AS nvarchar(64));

    /* PK: IdFoto */
    DECLARE @pkMax int = COALESCE(NULLIF(COL_LENGTH('dbo.AuditTrail','PK') / 2, 0), 800);
    DECLARE @pk nvarchar(max);

    ;WITH x AS (
      SELECT IdFoto FROM inserted
      UNION
      SELECT IdFoto FROM deleted
    )
    SELECT TOP 1 @pk = CONCAT('{', '"IdFoto":"', IdFoto, '"', '}')
    FROM x;

    SET @pk = LEFT(@pk, @pkMax);
    SET @actor = LEFT(@actor, 128);
    SET @rid = LEFT(@rid, 64);

    IF EXISTS (SELECT 1 FROM inserted) AND NOT EXISTS (SELECT 1 FROM deleted)
    BEGIN
      INSERT dbo.AuditTrail(Action, TableName, Actor, RequestId, PK, OldData, NewData)
      SELECT 'INSERT', 'StickPatah_Foto', @actor, @rid, @pk,
        NULL,
        (SELECT i.* FROM inserted i ORDER BY i.IdFoto FOR JSON PATH);
    END

    IF EXISTS (SELECT 1 FROM deleted) AND NOT EXISTS (SELECT 1 FROM inserted)
    BEGIN
      INSERT dbo.AuditTrail(Action, TableName, Actor, RequestId, PK, OldData, NewData)
      SELECT 'DELETE', 'StickPatah_Foto', @actor, @rid, @pk,
        (SELECT d.* FROM deleted d ORDER BY d.IdFoto FOR JSON PATH),
        NULL;
    END

    IF EXISTS (SELECT 1 FROM inserted) AND EXISTS (SELECT 1 FROM deleted)
    BEGIN
      INSERT dbo.AuditTrail(Action, TableName, Actor, RequestId, PK, OldData, NewData)
      SELECT 'UPDATE', 'StickPatah_Foto', @actor, @rid, @pk,
        (SELECT d.* FROM deleted d ORDER BY d.IdFoto FOR JSON PATH),
        (SELECT i.* FROM inserted i ORDER BY i.IdFoto FOR JSON PATH);
    END
  END TRY
  BEGIN CATCH
    PRINT CONCAT('[AUDIT_WARN][tr_Audit_StickPatah_Foto] ', ERROR_MESSAGE());
  END CATCH
END;
GO
