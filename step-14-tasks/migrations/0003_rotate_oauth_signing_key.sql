-- Secret rotation makes the old encrypted private key unusable. Expire it so
-- Better Auth mints a new ES256 key with the current secret. Keep the row and
-- public key available during the JWKS grace period for existing tokens.
UPDATE "oauthResource"
SET "signingAlgorithm" = NULL
WHERE "signingAlgorithm" = 'ES256';

UPDATE "jwks"
SET "expiresAt" = CAST(unixepoch('subsecond') * 1000 AS INTEGER) - 1000
WHERE "alg" = 'ES256';
