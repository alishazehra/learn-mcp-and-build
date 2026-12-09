-- The Worker connects as this role; the Neon owner remains responsible for migrations.
DO $migration$
DECLARE
  existing_role record;
BEGIN
  SELECT rolbypassrls, rolsuper, rolcreatedb, rolcreaterole, rolcanlogin
    INTO existing_role
    FROM pg_roles
    WHERE rolname = 'learn_mcp_connector';

  IF FOUND THEN
    IF existing_role.rolbypassrls OR existing_role.rolsuper OR existing_role.rolcreatedb
       OR existing_role.rolcreaterole OR NOT existing_role.rolcanlogin THEN
      RAISE EXCEPTION 'learn_mcp_connector exists with unsafe role attributes';
    END IF;
  ELSE
    CREATE ROLE learn_mcp_connector
      LOGIN
      NOSUPERUSER
      NOCREATEDB
      NOCREATEROLE
      NOINHERIT
      NOREPLICATION
      NOBYPASSRLS;
  END IF;
END
$migration$;
--> statement-breakpoint
REVOKE ALL ON SCHEMA public FROM learn_mcp_connector;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO learn_mcp_connector;
--> statement-breakpoint
REVOKE ALL ON TABLE customers, products, orders, order_items FROM learn_mcp_connector;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE
  ON TABLE customers, products, orders, order_items
  TO learn_mcp_connector;
--> statement-breakpoint
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO learn_mcp_connector;
