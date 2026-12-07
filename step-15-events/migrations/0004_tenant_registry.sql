CREATE TABLE tenants (
  org_id TEXT PRIMARY KEY REFERENCES organization(id) ON DELETE CASCADE,
  tier TEXT NOT NULL CHECK (tier IN ('shared', 'dedicated')),
  database_binding_name TEXT NOT NULL CHECK (database_binding_name IN ('SHARED_DB', 'ENTERPRISE_DB')),
  CHECK (
    (tier = 'shared' AND database_binding_name = 'SHARED_DB') OR
    (tier = 'dedicated' AND database_binding_name = 'ENTERPRISE_DB')
  )
);

-- Existing companies remain on the shared RLS database until explicitly upgraded.
INSERT INTO tenants (org_id, tier, database_binding_name)
SELECT id, 'shared', 'SHARED_DB' FROM organization;

-- New organizations start on the shared database and can be upgraded by an admin process.
CREATE TRIGGER tenants_default_shared_after_organization_insert
AFTER INSERT ON organization
BEGIN
  INSERT INTO tenants (org_id, tier, database_binding_name)
  VALUES (NEW.id, 'shared', 'SHARED_DB');
END;
