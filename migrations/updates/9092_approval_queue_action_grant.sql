-- Preserve approval access for existing base roles that already allow both
-- constituent commands. Approval execution still checks each of those grants.
UPDATE authority_policies
SET rules_json = (
  SELECT json_group_array(json(
    CASE WHEN json_extract(rule.value, '$.effect') = 'allow'
      AND EXISTS (SELECT 1 FROM json_each(rule.value, '$.actions') WHERE value = 'record.patch')
      AND EXISTS (SELECT 1 FROM json_each(rule.value, '$.actions') WHERE value = 'comment.add')
      AND NOT EXISTS (SELECT 1 FROM json_each(rule.value, '$.actions') WHERE value = 'approval-queue.run')
    THEN json_insert(rule.value, '$.actions[#]', 'approval-queue.run')
    ELSE rule.value END
  ))
  FROM json_each(authority_policies.rules_json) rule
), version = version + 1
WHERE EXISTS (SELECT 1 FROM manual_record_bases WHERE id = authority_policies.app_id)
  AND EXISTS (
    SELECT 1 FROM json_each(authority_policies.rules_json) rule
    WHERE json_extract(rule.value, '$.effect') = 'allow'
      AND EXISTS (SELECT 1 FROM json_each(rule.value, '$.actions') WHERE value = 'record.patch')
      AND EXISTS (SELECT 1 FROM json_each(rule.value, '$.actions') WHERE value = 'comment.add')
      AND NOT EXISTS (SELECT 1 FROM json_each(rule.value, '$.actions') WHERE value = 'approval-queue.run')
  );
