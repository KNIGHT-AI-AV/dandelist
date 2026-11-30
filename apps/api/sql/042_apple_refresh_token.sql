-- Optional Sign in with Apple revocation. Only encrypted JWE values; existing identities remain unchanged.
alter table user_identities add column if not exists apple_refresh_token_encrypted text;
