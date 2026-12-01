CREATE TABLE channel_push_subscriptions (
  id TEXT PRIMARY KEY,
  operator_id TEXT NOT NULL REFERENCES operators(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX channel_push_subscriptions_operator ON channel_push_subscriptions(operator_id);

CREATE TABLE channel_push_deliveries (
  subscription_id TEXT NOT NULL REFERENCES channel_push_subscriptions(id) ON DELETE CASCADE,
  notification_id TEXT NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
  due_at INTEGER,
  expires_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  outcome TEXT CHECK(outcome IN ('accepted','suppressed','failed')),
  PRIMARY KEY(subscription_id, notification_id)
);
CREATE INDEX channel_push_deliveries_due ON channel_push_deliveries(due_at) WHERE due_at IS NOT NULL;
CREATE INDEX channel_push_deliveries_expires ON channel_push_deliveries(expires_at);
CREATE INDEX channel_push_deliveries_notification ON channel_push_deliveries(notification_id);

CREATE TRIGGER channel_event_queue_push
AFTER INSERT ON channel_events
BEGIN
  INSERT OR IGNORE INTO channel_push_deliveries(subscription_id, notification_id, due_at, expires_at, updated_at)
  SELECT s.id, n.id, n.created_at, n.created_at + 172800000, n.created_at
    FROM notifications n JOIN channel_push_subscriptions s ON s.operator_id = n.operator_id
    WHERE n.id = NEW.notification_id AND n.operator_id = NEW.operator_id
      AND s.created_at <= n.created_at AND n.unavailable = 0;
END;

CREATE TRIGGER channel_push_remove_inactive_operator
AFTER UPDATE OF active ON operators WHEN NEW.active = 0
BEGIN
  DELETE FROM channel_push_subscriptions WHERE operator_id = NEW.id;
END;
