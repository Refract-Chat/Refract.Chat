# Permission caching

`PermissionService` caches server and channel masks in Redis through `backend/src/redis/permissionCache.ts` (`storage.permissionCache`). The store knows nothing of the database; the service decides what to cache and when to invalidate.

- A missing or stale entry is calculated from the database again.
- If Redis is down, permission lookups fail rather than grant access from an uncertain value.
- Direct messages and groups aren't cached.

## Keys

```
permission_revision:server:{serverId}
permission_revision:member:{serverId}:{userId}
permission_revision:channel:{serverId}:{channelId}
server_perm:{serverId}:{userId}:{serverRevision}:{memberRevision}
channel_perm:{serverId}:{channelId}:{userId}:{serverRevision}:{memberRevision}:{channelRevision}
```

An entry's value is its mask, and its key names the **revision tokens** it was calculated at. Invalidating replaces a token, so every entry under the old one is out of reach at once and expires by itself: nothing is deleted or scanned for. Entries last a day, and tokens two.

Reading takes the tokens, then the entry under them. Writing stores the entry under the tokens captured before the calculation, then reads them again: if an invalidation overtook it, the write reports `false` and the service calculates again, so an interrupted request never answers with an old mask.

## Invalidation

| What changed                                                        | Call                           | Replaces the token of |
| ------------------------------------------------------------------- | ------------------------------ | --------------------- |
| A member's roles, or a member leaving                               | `invalidateServerMember`       | That member           |
| A role's masks, or a role deleted                                   | `invalidateRolePermissions`    | The whole server      |
| A channel's overrides, privacy or access list, or a channel deleted | `invalidateChannelPermissions` | That channel          |

All of them work across every process sharing Redis. The tests are `permissions-integration.test.ts` and `permission-cache-races.test.ts` in `backend/tests/lib/`.
