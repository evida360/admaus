# Roles and permissions

There are two layers. **admaus** decides who is in the workspace and at which role. The **MausBot server** decides what
each role can do inside the app, including the bot-sharing levels. admaus never widens what the server allows. Panel
actions on bots run with the administrator's own MausBot session.

## Workspace roles (admaus)

| Action | Owner | Admin | Member |
|---|:-:|:-:|:-:|
| Sign in at `/team` | ✓ | ✓ | ✓ |
| Sign in at `/admin` (emailed code or server code) | ✓ | ✓ | – |
| See people, their roles and whether they have signed in | ✓ | ✓ | – |
| Invite a member | ✓ | ✓ | – |
| Invite an admin or owner | ✓ | – | – |
| Promote or demote anyone | ✓ | – | – |
| Remove a member | ✓ | ✓ | – |
| Remove an admin or owner | ✓ | – | – |
| Create a one-time sign-in link / re-send an invitation for a member | ✓ | ✓ | – |
| … for an admin or owner | ✓ | – | – |
| Edit who can use a shared bot | ✓ | ✓ | – |
| Edit workspace rules | ✓ | read | – |
| Change own role / remove self | – | – | – |

Invariants:

- **The server administrator** is a built-in owner with no email (`server-admin-…@admaus.invalid`). It signs in only with
  a code from the server (`login-code`), cannot be changed or removed from the panel, and guarantees the workspace
  always has an owner. Demoting or removing the last owner is refused anyway.
- **Roles are read on every request**, from the store and not from the session. An admin who is demoted loses the panel
  on their next click.
- **Role changes end old sessions.** admaus pairs the person at the new role, and the server ends their sessions at any
  other role.
- **Removal is immediate.** admaus calls the server's `member-left`: sessions end, the person's private chats, files and
  memory are deleted (they are never handed to an admin), and bots they looked after go back to the team. If the server
  does not confirm, admaus restores the membership so the removal can be retried.
- **Sign-in links** work once, for 7 days, and only while the person is still in the workspace. They sign in at the
  person's *current* role. A member's link opens `/team` only. An owner's or admin's link also opens `/admin`.

## Inside the app (MausBot server, Team mode)

What the server enforces, summarised from its `docs/team-cloud.md`:

| Level on a bot | What it allows |
|---|---|
| No access | The bot does not exist for the person (404 everywhere) |
| Can view | See the bot, its main chat and conversations shared with them, read-only |
| Can chat | Also write, start their own conversations, answer its cards, run its routines |
| Can edit | Also change its instructions, model, apps, routines and sharing |

- A person gets the higher of the bot's "everyone" level and their own level.
- Owners and admins can always edit every bot. Only they set a bot's computer access, approval level, department and
  connected apps.
- **New conversation** chats are private to the person who started them, even from admins.
- A new bot is shared with nobody but its maker and the admins until it is shared.
- Members can create bots of their own, limited to what Can edit allows.
- Each person's own MausBot assistant is theirs alone. The admin panel does not list or share it.
- The server shares a bot only with people it has met. When the panel adds someone who has never signed in, admaus
  introduces them first (one pairing at their role, signed out at once), so invitations and sharing can happen in any order.
