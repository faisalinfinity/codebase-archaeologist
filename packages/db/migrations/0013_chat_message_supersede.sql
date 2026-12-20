-- Regenerate and edit-and-resend replace the tail of a chat. Replaced messages are
-- hidden rather than deleted so they still count toward hourly chat limits.
ALTER TABLE chat_messages ADD COLUMN superseded_at timestamptz;
