-- Private query for the original native Connections table. Execute only inside
-- the protected read after Accounts/Trust derives the native tenant and the
-- exact reference set from the current customer or Agent environment binding.
-- Parameters are the verified native tenant and server-owned binding rows.
SELECT
  binding.reference,
  connection.config_generation::text AS generation,
  connection.enabled,
  connection.status,
  CASE WHEN connection.access_token_expires_at IS NOT NULL
            AND pg_catalog.isfinite(connection.access_token_expires_at)
       THEN pg_catalog.to_char(
         connection.access_token_expires_at AT TIME ZONE 'UTC',
         'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
  END AS "credentialExpiresAt"
FROM pg_catalog.jsonb_to_recordset($2::jsonb) AS binding(
  reference uuid, connection_id uuid, generation bigint, owner_visible boolean
)
JOIN public.mcp_connections AS connection
  ON connection.tenant_id = $1::uuid
 AND connection.connection_id = binding.connection_id
 AND connection.config_generation = binding.generation
WHERE connection.legacy_source IS NULL
  AND (connection.visibility = 'tenant'
       OR (connection.visibility = 'owner_only' AND binding.owner_visible IS TRUE))
ORDER BY binding.reference;
