create table if not exists shopping_thumbnails (
  digest text primary key check (digest ~ '^[0-9a-f]{64}$'),
  image bytea not null check (octet_length(image) between 1 and 49152),
  expires_at timestamptz not null
);

create index if not exists shopping_thumbnails_expiry on shopping_thumbnails (expires_at);
