-- Pre-upgrade and storage-blocked visits count towards PV only.
ALTER TABLE daily ADD COLUMN measured bigint NOT NULL DEFAULT 0;

-- All supported windows end today, so only the last UTC day is needed.
CREATE TABLE page_visitors (
    page_id text NOT NULL REFERENCES pages ON DELETE CASCADE,
    visitor_hash bytea NOT NULL,
    last_day date NOT NULL,
    PRIMARY KEY (page_id, visitor_hash)
);
CREATE INDEX visitors_by_day ON page_visitors (last_day);
