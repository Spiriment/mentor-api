import { randomUUID } from "crypto";
import jwt, { SignOptions } from "jsonwebtoken";
import {
  UserPayload,
  DecodedToken,
  ADMIN_JWT_TYP,
  ADMIN_REFRESH_JWT_TYP,
  AdminAccessJwtPayload,
  AdminRefreshJwtPayload,
  DecodedAdminAccessToken,
  DecodedAdminRefreshToken,
  CHURCH_PORTAL_JWT_TYP,
  CHURCH_PORTAL_REFRESH_JWT_TYP,
  CHURCH_PORTAL_INVITE_JWT_TYP,
  ChurchPortalAccessJwtPayload,
  ChurchPortalRefreshJwtPayload,
  ChurchPortalInviteJwtPayload,
  DecodedChurchPortalAccessToken,
  DecodedChurchPortalRefreshToken,
  DecodedChurchPortalInviteToken,
} from "../types";
import { UnauthorizedError } from "../errors";

export const ADMIN_RESET_JWT_TYP = "admin_reset";

/** App refresh tokens. Older ones have no typ (they were plain access tokens), and are still accepted at /auth/refresh. */
export const USER_REFRESH_JWT_TYP = "user_refresh";
export type UserRefreshClaims = { typ?: typeof USER_REFRESH_JWT_TYP; stay?: string; authAt?: number };

/** A refresh token must never work as an access token */
const assertNotRefreshToken = (decoded: unknown) => {
  if ((decoded as { typ?: unknown } | null)?.typ === USER_REFRESH_JWT_TYP) {
    throw new UnauthorizedError("Invalid token");
  }
};
export type AdminResetJwtPayload = { typ: typeof ADMIN_RESET_JWT_TYP; adminId: string };
export type DecodedAdminResetToken = AdminResetJwtPayload & { iat: number; exp: number };

export class JwtService {
  private readonly privateKey: string;
  private readonly publicKey: string;
  private readonly expiresIn: string;

  constructor(privateKey: string, publicKey: string, expiresIn: string = "1h") {
    this.privateKey = this.normalizeKey(privateKey);
    this.publicKey = this.normalizeKey(publicKey);
    this.expiresIn = expiresIn;

    this.validateKeys();
  }

  private normalizeKey(key: string): string {
    return key.replace(/\\n/g, "\n").replace(/"/g, "").trim();
  }

  private validateKeys(): void {
    try {
      const testPayload = {
        test: true,
        exp: Math.floor(Date.now() / 1000) + 60,
      };
      const testToken = jwt.sign(testPayload, this.privateKey, {
        algorithm: "RS256",
      });
      jwt.verify(testToken, this.publicKey, { algorithms: ["RS256"] });
    } catch (error) {
      console.error("JWT Key validation failed:", error);
      throw new Error(
        "Invalid JWT keys provided. Please check your private and public keys."
      );
    }
  }

  /** Access token. `maxSeconds` shortens it (never lengthens) so it can't outlive the session. */
  sign<T extends UserPayload>(payload: T, maxSeconds?: number): string {
    try {
      const options: SignOptions & { algorithm: "RS256" } = {
        algorithm: "RS256",
        expiresIn: this.expiresIn as jwt.SignOptions["expiresIn"],
      };
      if (maxSeconds !== undefined) {
        const probe = jwt.decode(jwt.sign({}, this.privateKey, options)) as { iat: number; exp: number };
        const normal = probe.exp - probe.iat;
        options.expiresIn = Math.max(60, Math.min(normal, Math.floor(maxSeconds)));
      }
      return jwt.sign(payload, this.privateKey, options);
    } catch (error) {
      console.error("JWT Sign error:", error);
      throw new UnauthorizedError("Failed to sign JWT token");
    }
  }

  /**
   * Like verify, but accepts a token that expired less than `graceSeconds` ago. Signature and
   * algorithm are still checked. Only for routes older app builds call without refreshing.
   */
  verifyAllowingRecentExpiry<T extends UserPayload>(token: string, graceSeconds: number): DecodedToken<T> {
    let decoded: DecodedToken<T>;
    try {
      decoded = jwt.verify(token, this.publicKey, {
        algorithms: ["RS256"],
        ignoreExpiration: true,
      }) as DecodedToken<T>;
    } catch (error) {
      if (error instanceof jwt.JsonWebTokenError) throw new UnauthorizedError("Invalid token");
      throw new UnauthorizedError("Failed to verify token");
    }
    assertNotRefreshToken(decoded);
    const exp = (decoded as { exp?: unknown }).exp;
    if (!isWithinExpiryGrace(exp, Math.floor(Date.now() / 1000), graceSeconds)) {
      throw new UnauthorizedError("Token has expired");
    }
    return decoded;
  }

  /** App refresh token: signed with its own typ, lifetime in seconds */
  signUserRefresh(payload: UserPayload & UserRefreshClaims, lifetimeSeconds: number): string {
    try {
      const { iat: _iat, exp: _exp, ...rest } = payload as UserPayload & UserRefreshClaims & { iat?: number; exp?: number };
      return jwt.sign({ ...rest, typ: USER_REFRESH_JWT_TYP }, this.privateKey, {
        algorithm: "RS256",
        expiresIn: Math.max(60, Math.floor(lifetimeSeconds)),
      });
    } catch (error) {
      console.error("JWT Sign error:", error);
      throw new UnauthorizedError("Failed to sign JWT token");
    }
  }

  /** Accepts new refresh tokens and older untyped ones; rejects every other kind */
  verifyUserRefresh(token: string): DecodedToken<UserPayload & UserRefreshClaims> {
    const decoded = this.verifyAnyUserToken<UserPayload & UserRefreshClaims>(token);
    const typ = (decoded as { typ?: unknown }).typ;
    if (typ !== undefined && typ !== USER_REFRESH_JWT_TYP) {
      throw new UnauthorizedError("Invalid token");
    }
    return decoded;
  }

  verify<T extends UserPayload>(token: string): DecodedToken<T> {
    const decoded = this.verifyAnyUserToken<T>(token);
    assertNotRefreshToken(decoded);
    return decoded;
  }

  private verifyAnyUserToken<T extends UserPayload>(token: string): DecodedToken<T> {
    try {
      return jwt.verify(token, this.publicKey, {
        algorithms: ["RS256"],
      }) as DecodedToken<T>;
    } catch (error) {
      if (error instanceof jwt.TokenExpiredError) {
        throw new UnauthorizedError("Token has expired");
      } else if (error instanceof jwt.JsonWebTokenError) {
        console.log("Invalid token", { error });
        throw new UnauthorizedError("Invalid token");
      } else {
        throw new UnauthorizedError("Failed to verify token");
      }
    }
  }

  signAdminAccessToken(
    payload: Omit<AdminAccessJwtPayload, "typ">,
    expiresIn: string
  ): string {
    const full: AdminAccessJwtPayload = { ...payload, typ: ADMIN_JWT_TYP };
    try {
      const options: SignOptions & { algorithm: "RS256" } = {
        algorithm: "RS256",
        expiresIn: expiresIn as jwt.SignOptions["expiresIn"],
      };
      return jwt.sign(full, this.privateKey, options);
    } catch (error) {
      console.error("JWT Admin sign error:", error);
      throw new UnauthorizedError("Failed to sign admin token");
    }
  }

  signAdminRefreshToken(adminId: string, expiresIn: string): string {
    const full: AdminRefreshJwtPayload = {
      typ: ADMIN_REFRESH_JWT_TYP,
      adminId,
    };
    try {
      const options: SignOptions & { algorithm: "RS256" } = {
        algorithm: "RS256",
        expiresIn: expiresIn as jwt.SignOptions["expiresIn"],
        // Unique per issue: two renewals in the same second must not produce the same token
        jwtid: randomUUID(),
      };
      return jwt.sign(full, this.privateKey, options);
    } catch (error) {
      console.error("JWT Admin refresh sign error:", error);
      throw new UnauthorizedError("Failed to sign admin refresh token");
    }
  }

  verifyAdminAccessToken(token: string): DecodedAdminAccessToken {
    try {
      const decoded = jwt.verify(token, this.publicKey, {
        algorithms: ["RS256"],
      }) as DecodedAdminAccessToken;
      if (decoded.typ !== ADMIN_JWT_TYP) {
        throw new UnauthorizedError("Invalid token");
      }
      return decoded;
    } catch (error) {
      if (error instanceof UnauthorizedError) {
        throw error;
      }
      if (error instanceof jwt.TokenExpiredError) {
        throw new UnauthorizedError("Token has expired");
      }
      if (error instanceof jwt.JsonWebTokenError) {
        throw new UnauthorizedError("Invalid token");
      }
      throw new UnauthorizedError("Failed to verify token");
    }
  }

  verifyAdminRefreshToken(token: string): DecodedAdminRefreshToken {
    try {
      const decoded = jwt.verify(token, this.publicKey, {
        algorithms: ["RS256"],
      }) as DecodedAdminRefreshToken;
      if (decoded.typ !== ADMIN_REFRESH_JWT_TYP) {
        throw new UnauthorizedError("Invalid token");
      }
      return decoded;
    } catch (error) {
      if (error instanceof UnauthorizedError) {
        throw error;
      }
      if (error instanceof jwt.TokenExpiredError) {
        throw new UnauthorizedError("Token has expired");
      }
      if (error instanceof jwt.JsonWebTokenError) {
        throw new UnauthorizedError("Invalid token");
      }
      throw new UnauthorizedError("Failed to verify token");
    }
  }

  signAdminPasswordResetToken(adminId: string, expiresIn: string = "15m"): string {
    const full: AdminResetJwtPayload = { typ: ADMIN_RESET_JWT_TYP, adminId };
    try {
      const options: SignOptions & { algorithm: "RS256" } = {
        algorithm: "RS256",
        expiresIn: expiresIn as jwt.SignOptions["expiresIn"],
      };
      return jwt.sign(full, this.privateKey, options);
    } catch (error) {
      console.error("JWT Admin reset sign error:", error);
      throw new UnauthorizedError("Failed to sign admin reset token");
    }
  }

  verifyAdminPasswordResetToken(token: string): DecodedAdminResetToken {
    try {
      const decoded = jwt.verify(token, this.publicKey, {
        algorithms: ["RS256"],
      }) as DecodedAdminResetToken;
      if (decoded.typ !== ADMIN_RESET_JWT_TYP) {
        throw new UnauthorizedError("Invalid token");
      }
      return decoded;
    } catch (error) {
      if (error instanceof UnauthorizedError) {
        throw error;
      }
      if (error instanceof jwt.TokenExpiredError) {
        throw new UnauthorizedError("Token has expired");
      }
      if (error instanceof jwt.JsonWebTokenError) {
        throw new UnauthorizedError("Invalid token");
      }
      throw new UnauthorizedError("Failed to verify token");
    }
  }

  // ── Church Portal tokens ──────────────────────────────────────────────────

  signChurchPortalAccessToken(
    payload: Omit<ChurchPortalAccessJwtPayload, "typ">,
    expiresIn: string = "15m"
  ): string {
    const full: ChurchPortalAccessJwtPayload = { ...payload, typ: CHURCH_PORTAL_JWT_TYP };
    try {
      return jwt.sign(full, this.privateKey, { algorithm: "RS256", expiresIn: expiresIn as any });
    } catch {
      throw new UnauthorizedError("Failed to sign church portal token");
    }
  }

  signChurchPortalRefreshToken(portalUserId: string, expiresIn: string = "7d"): string {
    const full: ChurchPortalRefreshJwtPayload = { typ: CHURCH_PORTAL_REFRESH_JWT_TYP, portalUserId };
    try {
      return jwt.sign(full, this.privateKey, { algorithm: "RS256", expiresIn: expiresIn as any });
    } catch {
      throw new UnauthorizedError("Failed to sign church portal refresh token");
    }
  }

  signChurchPortalInviteToken(
    payload: Omit<ChurchPortalInviteJwtPayload, "typ">,
    expiresIn: string = "48h"
  ): string {
    const full: ChurchPortalInviteJwtPayload = { ...payload, typ: CHURCH_PORTAL_INVITE_JWT_TYP };
    try {
      return jwt.sign(full, this.privateKey, { algorithm: "RS256", expiresIn: expiresIn as any });
    } catch {
      throw new UnauthorizedError("Failed to sign church portal invite token");
    }
  }

  verifyChurchPortalAccessToken(token: string): DecodedChurchPortalAccessToken {
    try {
      const decoded = jwt.verify(token, this.publicKey, { algorithms: ["RS256"] }) as DecodedChurchPortalAccessToken;
      if (decoded.typ !== CHURCH_PORTAL_JWT_TYP) throw new UnauthorizedError("Invalid token type");
      return decoded;
    } catch (error) {
      if (error instanceof UnauthorizedError) throw error;
      if (error instanceof jwt.TokenExpiredError) throw new UnauthorizedError("Token has expired");
      if (error instanceof jwt.JsonWebTokenError) throw new UnauthorizedError("Invalid token");
      throw new UnauthorizedError("Failed to verify church portal token");
    }
  }

  verifyChurchPortalRefreshToken(token: string): DecodedChurchPortalRefreshToken {
    try {
      const decoded = jwt.verify(token, this.publicKey, { algorithms: ["RS256"] }) as DecodedChurchPortalRefreshToken;
      if (decoded.typ !== CHURCH_PORTAL_REFRESH_JWT_TYP) throw new UnauthorizedError("Invalid token type");
      return decoded;
    } catch (error) {
      if (error instanceof UnauthorizedError) throw error;
      if (error instanceof jwt.TokenExpiredError) throw new UnauthorizedError("Token has expired");
      if (error instanceof jwt.JsonWebTokenError) throw new UnauthorizedError("Invalid token");
      throw new UnauthorizedError("Failed to verify church portal refresh token");
    }
  }

  verifyChurchPortalInviteToken(token: string): DecodedChurchPortalInviteToken {
    try {
      const decoded = jwt.verify(token, this.publicKey, { algorithms: ["RS256"] }) as DecodedChurchPortalInviteToken;
      if (decoded.typ !== CHURCH_PORTAL_INVITE_JWT_TYP) throw new UnauthorizedError("Invalid token type");
      return decoded;
    } catch (error) {
      if (error instanceof UnauthorizedError) throw error;
      if (error instanceof jwt.TokenExpiredError) throw new UnauthorizedError("Invite link has expired");
      if (error instanceof jwt.JsonWebTokenError) throw new UnauthorizedError("Invalid invite link");
      throw new UnauthorizedError("Failed to verify church portal invite token");
    }
  }
}

/** A token is usable if it hasn't expired, or expired less than `graceSeconds` ago. No exp: not usable. */
export function isWithinExpiryGrace(exp: unknown, nowSeconds: number, graceSeconds: number): boolean {
  return typeof exp === "number" && Number.isFinite(exp) && nowSeconds < exp + graceSeconds;
}
