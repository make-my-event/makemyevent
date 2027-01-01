-- The trigger function from 20270124090000_main_registration was left
-- executable by PUBLIC, as every new function is. It runs only as the
-- events trigger; nobody calls it (checks/api-access.sql).
REVOKE ALL ON FUNCTION app.keep_main_registration() FROM PUBLIC;
