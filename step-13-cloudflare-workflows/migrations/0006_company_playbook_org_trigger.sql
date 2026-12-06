CREATE TRIGGER company_playbooks_default_after_organization_insert
AFTER INSERT ON organization
BEGIN
  INSERT INTO company_playbooks (org_id) VALUES (NEW.id);
END;
