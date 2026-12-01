# Give a teammate access to a base

First admit the person to the installation, then grant the role they need in
the base. Workspace sign-in and a manual Records base role are separate.

1. As installation owner, open **Settings → People and authority → Invite a
   person**. Review the permitted actions under **Application access** and
   choose the smallest suitable policy. The invitation includes that
   application's access, so review it even if the person mainly needs Records.
   The teammate accepts the invitation and signs in with their own account.
   Configure hosted mail or your installation's identity provider for real
   teammates. See [managed admission](managed-admission.md) for managed access.
2. As a base owner, open the base and choose **Base ▾ → People**. In **Base
   collaborators**, find the active operator and choose a role. Use **Add to
   this base** or **Save base role**. Saving replaces their previous access in
   that base with the stock role defaults. These defaults cover every table
   and field in the base. If some data must be private, keep it in a different
   base or use an explicitly scoped policy. Read-only roles can have table export
   access. The whole-installation archive requires the installation owner.
3. Open a separate browser session as the teammate. Verify they can open and
   search the intended base, and cannot discover another base or perform an
   owner-only action. Test an actual refused request as well as the available
   controls. Repeat after changing roles.

| Base role | Typical use |
| --- | --- |
| Read-only | Read records and save personal views. |
| Commenter | Read records, comment and save personal views. |
| Editor | Maintain records and collaborative views. |
| Creator | Also adopt additive schema changes and author forms. Destructive changes require the base-owner review or explicit delegation. |
| Owner | Manage collaborators and review and adopt schema changes. |

For local rehearsal, sign in from the dev persona selector as
`member@dev.localhost` once so the operator exists, then return to the owner
session to assign its base role. Use a separate browser context for each local
identity. A dev persona proves base authority locally and uses no mail delivery.

After an archive restore, sign in as the returning installation owner first.
Other people's restored memberships stay inactive. Readmit people through the
installation's normal process, review and reapply the intended base roles, and
repeat the session checks before reopening access. See
[Installation archives](installation-archives.md#after-a-restore).
