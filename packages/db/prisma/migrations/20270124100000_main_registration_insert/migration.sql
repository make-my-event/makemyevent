-- Sub-events, part 4b: inserts into events are granted column by column,
-- and Prisma writes main_registration's default with every new event, so
-- creating or duplicating an event needs it. Changing it afterwards stays
-- with app.set_main_registration (20270124090000): no UPDATE grant.

GRANT INSERT (main_registration) ON "events" TO app_user;
