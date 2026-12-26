-- Both an authenticated page registration and a new tracker are required.
ALTER TABLE pages ADD COLUMN visit_details boolean NOT NULL DEFAULT false;

ALTER TABLE readings
    ADD COLUMN opened_at timestamptz,
    ADD COLUMN ip inet,
    ADD COLUMN visitor_hash bytea,
    ADD COLUMN user_agent varchar(512),
    ADD COLUMN language varchar(35),
    ADD COLUMN viewport_width integer,
    ADD COLUMN viewport_height integer,
    ADD COLUMN utc_offset_minutes smallint;

CREATE INDEX readings_history ON readings (page_id, view_no DESC) WHERE opened_at IS NOT NULL;
