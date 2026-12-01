/**
 * JWT access-token adapter. Access tokens are short-lived (default 15m);
 * refresh sessions live in the DB and rotate on every use.
 */
import jwt from 'jsonwebtoken';
import { config } from '../../../config/config.ts';
import { UnauthorizedError } from '../../../shared/domain/errors.ts';
import type { TokenPort } from '../../../shared/application/ports.ts';

export interface AccessClaims {
  sub: string;
  email: string;
  name: string;
}

export class JwtTokenService implements TokenPort {
  signAccessToken(payload: AccessClaims): string {
    return jwt.sign(payload, config.jwt.secret, {
      expiresIn: config.jwt.accessTtl as jwt.SignOptions['expiresIn'],
      issuer: 'chat-platform',
      audience: 'chat-client',
    });
  }

  verifyAccessToken(token: string): AccessClaims {
    try {
      const decoded = jwt.verify(token, config.jwt.secret, {
        issuer: 'chat-platform',
        audience: 'chat-client',
      }) as jwt.JwtPayload & AccessClaims;
      return { sub: decoded.sub!, email: decoded.email, name: decoded.name };
    } catch {
      throw new UnauthorizedError('Session expired — please sign in again');
    }
  }

  accessTtlSeconds(): number {
    const ttl = config.jwt.accessTtl; // "15m" | "900s" | "1h"
    const match = /^(\d+)([smhd])$/.exec(ttl);
    if (!match) return 900;
    const n = Number(match[1]);
    const unit = { s: 1, m: 60, h: 3600, d: 86400 }[match[2] as 's' | 'm' | 'h' | 'd'];
    return n * unit;
  }
}
