/**
 * Session expiration and role authorization checks.
 */
export function isSessionValid(session, nowMs) {
  if (!session || session.revoked === true) {
    return false;
  }
  if (typeof session.expiresAtMs !== 'number') {
    return false;
  }
  return session.expiresAtMs > nowMs;
}

export function canAccessResource(user, resource) {
  if (!user || !resource) {
    return false;
  }
  if (user.role === 'admin' && user.active === true) {
    return true;
  }
  return user.id === resource.ownerId && user.active === true;
}
