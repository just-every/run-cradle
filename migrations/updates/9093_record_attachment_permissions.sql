-- Upgrade existing built-in record writers. The upload door still checks the
-- selected attachment field and the current record's row and field policy.
WITH writer_policies AS (
  SELECT m.policy_id, m.principal_id, r.role
  FROM authority_memberships m
  JOIN manual_record_bases b ON b.id = m.app_id
  LEFT JOIN manual_base_roles r
    ON r.app_id = m.app_id AND r.principal_id = m.principal_id AND r.policy_id = m.policy_id
  WHERE m.state = 'active'
    AND (r.role IN ('owner', 'creator', 'editor') OR m.principal_id = b.owner_id)
), updates AS MATERIALIZED (
  SELECT p.id, (
    SELECT json_group_array(json(
      CASE
        WHEN NOT EXISTS (
          SELECT 1 FROM json_each(rule.value, '$.principals') actor
          WHERE json_extract(actor.value, '$.id') = writer.principal_id
            AND json_extract(actor.value, '$.kind') = 'human'
        ) OR json_extract(rule.value, '$.effect') <> 'allow' THEN rule.value
        WHEN EXISTS (SELECT 1 FROM json_each(rule.value, '$.actions') WHERE value = 'record.patch')
          OR (writer.role IS NOT NULL
            AND json_extract(rule.value, '$.entityId') = '00000000000000000000000408'
            AND EXISTS (SELECT 1 FROM json_each(rule.value, '$.writableFields') WHERE value = '00000000000000000000000410'))
        THEN json_set(rule.value, '$.actions', json((
          SELECT json_group_array(action) FROM (
            SELECT value AS action FROM json_each(rule.value, '$.actions')
            UNION ALL SELECT 'upload.begin' WHERE NOT EXISTS (
              SELECT 1 FROM json_each(rule.value, '$.actions') WHERE value = 'upload.begin'
            )
            UNION ALL SELECT 'upload.complete' WHERE NOT EXISTS (
              SELECT 1 FROM json_each(rule.value, '$.actions') WHERE value = 'upload.complete'
            )
          )
        )))
        WHEN writer.role IS NOT NULL
          AND json_extract(rule.value, '$.entityId') = '00000000000000000000000408'
          AND json_array_length(rule.value, '$.readableFields') = 0
          AND NOT EXISTS (SELECT 1 FROM json_each(rule.value, '$.actions') WHERE value = 'source.stage')
        THEN json_insert(rule.value, '$.actions[#]', 'source.stage')
        ELSE rule.value
      END
    )) FROM json_each(p.rules_json) rule
  ) AS rules_json
  FROM authority_policies p JOIN writer_policies writer ON writer.policy_id = p.id
)
UPDATE authority_policies
SET rules_json = updates.rules_json, version = version + 1
FROM updates
WHERE authority_policies.id = updates.id AND authority_policies.rules_json <> updates.rules_json;
