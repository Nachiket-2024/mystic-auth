-- Read-only. Prints one sorted line per schema object, grant and system policy,
-- so two databases can be compared with a plain diff. Column order, ids and
-- timestamps are left out on purpose: they do not change behaviour.
-- Usage: docs/mystic_auth/database/migration-baseline.md
SELECT line FROM (
    SELECT format('column %s.%s %s notnull=%s default=%s', c.relname, a.attname,
                  format_type(a.atttypid, a.atttypmod), a.attnotnull,
                  coalesce(pg_get_expr(d.adbin, d.adrelid), '-')) AS line
    FROM pg_attribute a
    JOIN pg_class c ON c.oid = a.attrelid AND c.relkind IN ('r', 'p', 'v', 'm')
    LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    WHERE c.relnamespace = 'public'::regnamespace AND a.attnum > 0 AND NOT a.attisdropped
  UNION ALL
    SELECT format('constraint %s %s %s', conrelid::regclass, conname, pg_get_constraintdef(oid))
    FROM pg_constraint WHERE connamespace = 'public'::regnamespace
  UNION ALL
    SELECT 'index ' || indexdef FROM pg_indexes WHERE schemaname = 'public'
  UNION ALL
    SELECT 'trigger ' || pg_get_triggerdef(t.oid) || ' enabled=' || t.tgenabled::text
    FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
    WHERE c.relnamespace = 'public'::regnamespace AND NOT t.tgisinternal
  UNION ALL
    SELECT format('function %s md5=%s acl=%s', oid::regprocedure, md5(pg_get_functiondef(oid)),
                  coalesce(proacl::text, '-'))
    FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND prokind IN ('f', 'p')
  UNION ALL
    SELECT format('enum %s %s', t.typname, string_agg(e.enumlabel, ',' ORDER BY e.enumsortorder))
    FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid
    WHERE t.typnamespace = 'public'::regnamespace GROUP BY t.typname
  UNION ALL
    SELECT format('sequence %s %s owned_by=%s', c.relname, format_type(s.seqtypid, NULL),
                  coalesce((SELECT d.refobjid::regclass::text || '.' || a.attname
                            FROM pg_depend d JOIN pg_attribute a
                              ON a.attrelid = d.refobjid AND a.attnum = d.refobjsubid
                            WHERE d.objid = c.oid AND d.deptype IN ('a', 'i') LIMIT 1), '-'))
    FROM pg_sequence s JOIN pg_class c ON c.oid = s.seqrelid
    WHERE c.relnamespace = 'public'::regnamespace
  UNION ALL
    -- Grants held by the app role and PUBLIC. Owner names differ per install.
    SELECT format('grant %s %s %s', c.relname, coalesce(r.rolname, 'PUBLIC'), x.privilege_type)
    FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) x
    LEFT JOIN pg_roles r ON r.oid = x.grantee
    WHERE c.relnamespace = 'public'::regnamespace AND x.grantee <> c.relowner
  UNION ALL
    SELECT format('default-grant %s %s %s', d.defaclobjtype, r.rolname, x.privilege_type)
    FROM pg_default_acl d CROSS JOIN LATERAL aclexplode(d.defaclacl) x
    JOIN pg_roles r ON r.oid = x.grantee
    WHERE x.grantee <> d.defaclrole
  UNION ALL
    SELECT format('app-role %s superuser=%s createdb=%s createrole=%s login=%s connect=%s schema-usage=%s schema-create=%s',
                  rolname, rolsuper, rolcreatedb, rolcreaterole, rolcanlogin,
                  has_database_privilege(oid, current_database(), 'CONNECT'),
                  has_schema_privilege(oid, 'public', 'USAGE'),
                  has_schema_privilege(oid, 'public', 'CREATE'))
    FROM pg_roles WHERE rolname = 'mystic_auth_app'
  UNION ALL
    SELECT format('system-policy %s resource=%s active=%s conditions=%s actions=%s description=%s',
                  name, resource_type, is_active, coalesce(conditions::text, 'NULL'),
                  (SELECT string_agg(a, ',' ORDER BY a) FROM unnest(actions) a), description)
    FROM policies WHERE created_by = 'system'
) fingerprint
ORDER BY line COLLATE "C";
