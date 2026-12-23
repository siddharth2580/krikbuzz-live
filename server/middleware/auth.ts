import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { config } from '../config.ts';
import type { PublicUser, UserRole } from '../types.ts';

/** Shape stored inside the signed JWT payload. */
export interface AuthTokenPayload {
  sub: string;
  email: string;
  name: string;
  role: UserRole;
}

// Augment Express Request so route handlers can read `req.user` with full type safety.
declare global {
  namespace Express {
    interface Request {
      user?: PublicUser;
    }
  }
}

/**
 * Issues a signed JWT valid for 7 days (`config.jwtExpiresIn`).
 * Only non-sensitive public fields are placed in the token payload.
 */
export function signAuthToken(user: PublicUser): string {
  const payload: AuthTokenPayload = {
    sub: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
  };
  return jwt.sign(payload, config.jwtSecret, {
    expiresIn: config.jwtExpiresIn,
  });
}

/**
 * Express middleware that requires a valid `Authorization: Bearer <token>` header.
 * Returns 401 when missing, malformed, expired, or signed with the wrong secret.
 */
export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }

  try {
    const decoded = jwt.verify(token, config.jwtSecret) as Partial<AuthTokenPayload>;
    if (
      !decoded ||
      typeof decoded.sub !== 'string' ||
      typeof decoded.email !== 'string' ||
      typeof decoded.name !== 'string' ||
      (decoded.role !== 'fan' && decoded.role !== 'admin')
    ) {
      res.status(401).json({ error: 'Invalid or expired token.' });
      return;
    }

    req.user = {
      id: decoded.sub,
      email: decoded.email,
      name: decoded.name,
      role: decoded.role,
    };
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired token.' });
  }
}

/**
 * Role-based access control middleware factory.
 * Must be placed after `requireAuth`. Returns 403 when the user lacks the required role.
 */
export function requireRole(role: UserRole) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    if (req.user.role !== role) {
      res.status(403).json({ error: 'Forbidden: insufficient permissions.' });
      return;
    }
    next();
  };
}
