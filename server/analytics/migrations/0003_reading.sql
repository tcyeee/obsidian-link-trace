-- Keep precise timestamps in pages.recent only. The lifetime PV ordinal
-- associates each of those five slots with its optional reading sample.
ALTER TABLE pages ADD COLUMN reading_since date;

CREATE TABLE readings (
    page_id text NOT NULL REFERENCES pages ON DELETE CASCADE,
    visit_hash bytea NOT NULL,
    view_no bigint NOT NULL,
    day date NOT NULL,
    device text NOT NULL,
    region text,
    seq integer NOT NULL DEFAULT 0,
    active_ms integer,
    progress smallint CHECK (progress BETWEEN 0 AND 100),
    one_screen boolean,
    PRIMARY KEY (page_id, visit_hash),
    UNIQUE (page_id, view_no)
);
CREATE INDEX readings_by_day ON readings (day, page_id);
