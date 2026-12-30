INSERT INTO "AppSetting" ("key", "value", "updatedAt")
SELECT mapping.destination, source."value", CURRENT_TIMESTAMP
FROM (VALUES
  ('coordination:letter-template:acts', 'coordination:letter-template:acts:vbr'),
  ('coordination:avr-cc-recipients:acts', 'coordination:avr-cc-recipients:acts:vbr'),
  ('coordination:acts:equipment-return', 'coordination:acts:vbr-word')
) AS mapping(origin, destination)
JOIN "AppSetting" AS source ON source."key" = mapping.origin
ON CONFLICT ("key") DO NOTHING;
