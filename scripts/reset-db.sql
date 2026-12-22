-- Reset all investment data in FK-safe order (dependents before investments)
DELETE FROM corporate_events;
DELETE FROM comments;
DELETE FROM orders;
DELETE FROM investments;
