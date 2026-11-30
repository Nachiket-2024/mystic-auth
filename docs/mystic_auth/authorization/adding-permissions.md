# Adding New Permissions
---

*New to a term here? See the [Authorization Glossary](../glossary/authorization.md).*

```mermaid
%%{init: {"themeVariables": {"lineColor": "#334155"}} }%%
flowchart TD
    Start["New capability needed"]
    Owner{"MysticAuth-owned<br/>(user/policy management)<br/>or your own app domain?"}
    Enum["Add to Permission enum<br/>(permissions.py)<br/>subject to the<br/>privilege-escalation guard"]
    Opaque["Your own opaque action string<br/>(e.g. projects:create)<br/>same guard applies, no enum entry needed"]
    Who{"Who needs it?"}
    Existing["Add to an existing policy<br/>(baseline: new migration;<br/>custom: PUT the policy)"]
    New["Create a new policy<br/>POST /authorization/policies"]
    Direct["One-off direct grant<br/>POST /authorization/users/{email}/permissions"]

    Start --> Owner
    Owner -- "MysticAuth-owned" --> Enum --> Who
    Owner -- "your own domain" --> Opaque --> Who
    Who -- "a defined group<br/>of people, same bundle" --> Existing
    Who -- "a defined group,<br/>no existing bundle fits" --> New
    Who -- "exactly one person,<br/>genuinely one-off" --> Direct

    classDef decision fill:#eff6ff,stroke:#3b82f6,color:#1e3a8a
    classDef caution fill:#fef9c3,stroke:#ca8a04,color:#713f12
    class Owner,Who decision
    class Direct caution
    linkStyle default stroke:#334155,stroke-width:2px
```

---

## Where to define a new action

If this is a new MysticAuth capability (auth, users, policies, rate limits,
or another feature maintained by this template), add it to the `Permission`
enum in the upstream-owned `backend/mystic_auth/authorization/permissions.py`:

```python
class Permission(str, enum.Enum):
    ...
    PROJECTS_CREATE = "projects:create"
```

Naming convention: `"<resource>:<action>[_<scope>]"`: e.g. `USERS_UPDATE_OWN` vs `USERS_UPDATE_ANY` are genuinely different actions (a policy can grant one without the other), not one action with a role check bolted on.

**`Permission` is a vocabulary, not a grant.** Adding an enum member here does not give anyone access to anything: it only makes the identifier available for a policy's `actions` list. The only thing that ever grants an action is an assigned, active `Policy` whose `actions` include it.

For a downstream product feature, do not edit that enum or any other
`mystic_auth/` file. Use an app-owned opaque action string such as
`projects:create`, define any catalog in `backend/app/` and
`frontend/src/app/`, and seed its first policy/grant from an app-owned
migration or bootstrap path. The template's built-in catalog is intentionally
only for MysticAuth actions.

---

### A note on scope

Every member of `Permission` is treated as one of this app's own **known-sensitive actions**: see `assert_authorized_to_grant`, which builds its `built_in_actions` set directly from this enum. The check itself lives in `authorization/services/authorization_grant_guard.py::assert_authorized_to_grant`, a module-level function (kept out of `authorization_service.py` to avoid a circular import); `AuthorizationService` re-exposes it as a static method purely so every call site can keep saying `authorization_service.assert_authorized_to_grant(...)`. Adding a permission here means:

- It's subject to the privilege-escalation guard: a caller can never create/update/assign a policy granting this action unless they already hold it themselves.
- It's meant for **this application's own identity/authorization concerns** (user management, policy management). A downstream project's own business-domain actions (e.g. `"documents:view"`, `"projects:create"`) do **not** go in this enum: they remain app-owned opaque strings. They are still covered by the same privilege-escalation guard; the enum/catalog only provides MysticAuth's built-in reference data and does not define the full action universe.

---

## How to update seed policies

Every new database gets eight policies from the [baseline migration](../database/migration-baseline.md). They are written out in `backend/mystic_auth/database/baseline_schema/seed_policies.py`, **not** read from the permission constants when the migration runs:

- `self_service`, `user_management` and `system_superuser` are **protected**. `authorization/policies/default_policies.py` holds only their **name** constants (`SELF_SERVICE_POLICY_NAME`, etc.), used to look them up and assign them, never their action lists.
- `policy_management`, `policy_maintainer`, `rate_limit_management`, `security_audit_access` and `user_lifecycle` each cover one `resource_type`. A policy's actions only apply to its own resource type, so do not add another type's actions to one of them. They are not protected and can be edited or deleted like any policy an operator creates. Nobody gets them by default.

This is deliberate: a migration must keep producing the same rows years from now, even if `permissions.py`'s constants are later renamed or removed. The baseline never runs again on an existing database, so editing it changes new databases only.

**To grant a new permission to a seeded policy**, write a new data-only migration (do not edit the baseline). Append the action instead of restating the whole list: a restated list overwrites actions a downstream project added to the same policy, so a later upstream sync would silently drop them.

```python
"""add projects:create to user_management"""
import sqlalchemy as sa

from alembic import op


def upgrade() -> None:
    op.execute(
        sa.text(
            "UPDATE policies SET actions = array_append(actions, :action) "
            "WHERE name = 'user_management' AND NOT (:action = ANY(actions))"
        ).bindparams(action="projects:create")
    )


def downgrade() -> None:
    op.execute(
        sa.text(
            "UPDATE policies SET actions = array_remove(actions, :action) WHERE name = 'user_management'"
        ).bindparams(action="projects:create")
    )
```

**To add a brand-new (non-baseline) policy**, just use the management API (`POST /authorization/policies`, requires `policies:create`: see [Policy JSON Examples](policy-examples.md)): no migration needed.

---

## Migration considerations

- Never edit an already-applied migration's seed data in place: write a new migration.
- A migration that changes a seeded policy's `actions` should also update `downgrade()` symmetrically (remove only what it added) so the migration is safely reversible.
- If you rename or remove a `Permission` enum member that's referenced by a seeded policy, the seeded row's `actions` array (a plain string array in the database, not a foreign key to the enum) is completely unaffected: but update it via a new migration if the old action string should no longer be granted.
- Test new fine-grained actions the same way the existing `policies:read/create/update/delete/assign/revoke` split was tested: real-API integration tests proving a caller holding *only* the new action can do the one thing it should, and nothing else (see `tests/backend/mystic_auth/integration/authorization/test_policy_action_separation_integration.py`'s `_attempt_policy_routes` pattern).

---

## Direct grants vs. policies

Most access should go through a `Policy`. But occasionally even the narrowest existing policy still grants more than one specific user should have, and defining a new one-off named policy just for that single case would just recreate role-based access control-by-another-name: a pile of single-purpose "policies" that are really just a role for one person. For that case there's `UserPermission` (`authorization/models/user_permission_model.py`): an unnamed, ad hoc `(user, action, resource_type, conditions)` grant, bypassing `Policy` entirely.

Use a direct grant instead of a policy when the access is genuinely one-off for one user (e.g. a single support engineer needs `users:read_own` on one extra resource type temporarily), not when it's a bundle of actions or something you'd want to hand out to more than one person: that's still a policy's job.

Direct grants reuse the exact same `conditions` shape/semantics as `Policy.conditions` (see [Condition Schema Reference](condition-schema-reference.md)), and go through the identical privilege-escalation guard (`assert_authorized_to_grant`) as policy assignment: a caller can never grant an action they don't already hold themselves.

At evaluation time, `PolicyEvaluationEngine` never sees a `UserPermission` row directly. `AuthorizationService.get_effective_policies` fetches a user's assigned policies and active direct grants together, and normalizes each grant into a transient, unpersisted `Policy` object (named `"direct:{action}"`, never `db.add()`-ed) before handing the combined list to the evaluator. So a direct grant flows through the exact same action/resource_type/condition matching as a real policy, and shows up as `direct:{action}` in `matched_policies`/`rejected_policies` on the resulting `AuthorizationDecision`, distinguishable from a real named policy with no schema change.

Managed via `POST`/`DELETE /authorization/users/{email}/permissions` (see `api/pbac_routes/permissions/permission_assignment_routes.py`), or in bulk via `POST /authorization/bulk/permissions/assign` and `/remove` (`api/pbac_routes/bulk/bulk_permission_routes.py`) for granting/revoking the same action to many users at once. In the UI: the Permissions tab of `users/dialogs/UserAccessDialog.tsx` for a single user, the bulk action toolbar's "Grant Permission" dialog for multiple.

For MysticAuth-owned actions, the built-in access UI picks from `GET /authorization/permissions/catalog` (`authorization/permissions_catalog.py`), a static list of `Permission` enum members paired with their resource type and description. The catalog is deliberately read-only and is not a global allow-list. A downstream application should define and expose its own custom-action catalog and picker under its `app/` tree. Adding a new MysticAuth-owned `Permission` (see above) automatically makes it available after its catalog maps are updated. `UserAccessDialog.tsx`'s Permissions tab further excludes catalog entries the target user already effectively has; custom-action management belongs to the downstream app.

The same catalog backs the standalone Permissions page (`permissions/PermissionsPage.tsx`, route `/permissions`), a read-only, browsable reference for MysticAuth's built-in action vocabulary. It is separate from the Policies page so "which built-in permissions exist" and "who has which policy" stay two distinct questions. A downstream application should provide a separate app-owned page for its custom actions.

---

## Roles vs. policies

Roles (`users.role`) are **display/grouping metadata only**: nullable, never read by the authorization service, evaluator, or condition handlers. New users (signup and OAuth2) receive access purely through an explicit `self_service` policy assignment (`authorization_repository.assign_policy_to_user`), never through a default role. If you're tempted to add a role-based shortcut anywhere in the authorization path, don't: see `authorization/services/authorization_service.py`'s own docstring for why.

---
