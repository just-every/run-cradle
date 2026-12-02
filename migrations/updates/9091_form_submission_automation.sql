-- Snapshot matching definitions when the form's admitted record creation commits.
CREATE TRIGGER record_automation_form_submitted AFTER INSERT ON admission_events
WHEN NEW.name='form.submitted' AND NEW.version=1 AND EXISTS (
 SELECT 1 FROM command_admissions
 WHERE command_id=NEW.command_id AND app_id=NEW.app_id AND action='form.submit' AND state='admitted'
)
BEGIN
 INSERT INTO record_automation_events(id,command_id,app_id,entity_id,record_id,event,record_version,
  definitions_json,cause_run_ids_json,created_at)
 SELECT NEW.command_id||':'||json_extract(NEW.subject_json,'$.entityId')||':'||json_extract(NEW.subject_json,'$.recordId')||':form_submitted',
  NEW.command_id,NEW.app_id,json_extract(NEW.subject_json,'$.entityId'),json_extract(NEW.subject_json,'$.recordId'),
  'form_submitted',json_extract(NEW.payload_json,'$.recordVersion'),
  json_group_array(json_object('id',a.id,'version',a.definition_version)),NEW.cause_run_ids_json,unixepoch('subsec')*1000
 FROM record_automation_bindings b JOIN automations a ON a.id=b.automation_id
 WHERE b.app_id=NEW.app_id AND b.entity_id=json_extract(NEW.subject_json,'$.entityId')
  AND a.enabled=1 AND json_extract(a.trigger_config_json,'$.event')='form_submitted'
  AND json_extract(a.trigger_config_json,'$.formId')=json_extract(NEW.payload_json,'$.formId')
 HAVING count(*)>0;
END;
