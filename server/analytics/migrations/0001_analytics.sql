CREATE TABLE vaults (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    token_hash bytea NOT NULL UNIQUE
);

CREATE TABLE pages (
    id text PRIMARY KEY CHECK (id ~ '^[0-9a-f]{64}$'),
    vault_id bigint NOT NULL REFERENCES vaults ON DELETE CASCADE,
    views bigint NOT NULL DEFAULT 0,
    recent timestamptz[] NOT NULL DEFAULT '{}'
);
CREATE INDEX pages_by_vault ON pages (vault_id);

CREATE TABLE daily (
    page_id text NOT NULL REFERENCES pages ON DELETE CASCADE,
    day date NOT NULL,
    views bigint NOT NULL,
    PRIMARY KEY (page_id, day)
);
CREATE INDEX daily_by_day ON daily (day);
