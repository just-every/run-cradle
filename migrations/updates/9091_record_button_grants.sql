-- Give existing writable base roles the same button grant as newly assigned roles.
UPDATE authority_policies AS p
SET rules_json = (
 SELECT json_group_array(json(
  CASE WHEN rule.value ->> '$.effect' = 'allow'
    AND EXISTS (SELECT 1 FROM json_each(rule.value, '$.actions') WHERE value = 'record.patch')
    AND NOT EXISTS (SELECT 1 FROM json_each(rule.value, '$.actions') WHERE value = 'record.button-run')
  THEN json_insert(rule.value, '$.actions[#]', 'record.button-run')
  ELSE rule.value END
 ))
 FROM json_each(p.rules_json) AS rule
), version = version + 1, updated_at = unixepoch('subsec') * 1000
WHERE EXISTS (
 SELECT 1 FROM authority_memberships AS m
 JOIN manual_record_bases AS b ON b.id = m.app_id
 LEFT JOIN manual_base_roles AS r ON r.app_id = m.app_id AND r.principal_id = m.principal_id AND r.policy_id = m.policy_id
 WHERE m.app_id = p.app_id AND m.policy_id = p.id AND m.state = 'active'
   AND (b.owner_id = m.principal_id OR r.role IN ('owner', 'creator', 'editor'))
)
AND EXISTS (
 SELECT 1 FROM json_each(p.rules_json) AS rule
 WHERE rule.value ->> '$.effect' = 'allow'
   AND EXISTS (SELECT 1 FROM json_each(rule.value, '$.actions') WHERE value = 'record.patch')
   AND NOT EXISTS (SELECT 1 FROM json_each(rule.value, '$.actions') WHERE value = 'record.button-run')
);
