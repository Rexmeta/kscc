import { 
  users, members, eventRegistrations, inquiryReplies, 
  posts, postTranslations, postTranslationHistory, postMeta, 
  tiers, roles, userMemberships, surveySettings, surveySettingsHistory, consentEvidence,
  consentEvidenceAccessLog, memberCodeOfConductVersions, privacyPolicyVersions,
  wechatIdentities, authHandoffs,
  type User, type InsertUser, type Member, type InsertMember,
  type ConsentEvidence,
  type ConsentEvidenceAccessLogEntry,
} from "@shared/schema";
import { createHash, randomUUID } from "node:crypto";
import { db } from "../db";
import { eq, desc, asc, and, or, ilike, gt, isNull, count, sql, inArray, ne, } from "drizzle-orm";
import { } from "../permissions";
import {
  hashPassword,
  needsPasswordRehash,
  normalizeEmail,
  verifyPassword,
} from "../auth";
import type { } from "@shared/policies";
import { MEMBER_CODE_OF_CONDUCT_POLICY_LOCK } from "@shared/memberCodeOfConduct";
import { StaleMemberCodeOfConductConsentError } from "../memberCodeOfConduct";
import { StalePrivacyPolicyConsentError } from "../privacyPolicy";
import { PRIVACY_POLICY_LOCK } from "@shared/privacyPolicy";
import {
  CONSENT_EVIDENCE_ACCESS_LOG_CLEANUP_BATCH_SIZE,
} from "../consentEvidenceRetention";
import { } from "@shared/eventDateTime";
import { EVENT_META_KEYS, } from "@shared/postMetaKeys";
import type { } from "@shared/adminDashboard";
import { ACCOUNT_ROLE_TO_ACL_ROLE, ACL_ROLE_TO_ACCOUNT_ROLE, AccountClosureError, AccountRole, AclRoleCode, AuthorizationStateError, ConsentEvidenceInput, MAX_ADMIN_COLLECTION_PAGE_SIZE, PersonalDataExport, UserDeletionError, boundedOffset, boundedPageSize, } from "./shared";

export class UserRepository {
  // Users
  async getUser(id: string): Promise<User | undefined> {
    const [user] = await db.select().from(users).where(eq(users.id, id));
    return user || undefined;
  }

  async getUserByEmail(email: string): Promise<User | undefined> {
    const [user] = await db.select().from(users).where(eq(users.email, normalizeEmail(email)));
    return user || undefined;
  }

  async getConsentEvidence(
    subject: { userId?: string; inquiryId?: string },
  ): Promise<Array<Pick<ConsentEvidence, "id" | "purpose" | "policyVersion" | "consentedAt">>> {
    const subjectCondition = subject.userId
      ? eq(consentEvidence.userId, subject.userId)
      : subject.inquiryId
        ? eq(consentEvidence.inquiryId, subject.inquiryId)
        : undefined;
    if (!subjectCondition) return [];

    return db
      .select({
        id: consentEvidence.id,
        purpose: consentEvidence.purpose,
        policyVersion: consentEvidence.policyVersion,
        consentedAt: consentEvidence.consentedAt,
      })
      .from(consentEvidence)
      .where(subjectCondition)
      .orderBy(asc(consentEvidence.consentedAt), asc(consentEvidence.id));
  }

  async recordConsentEvidenceAccess(
    adminUserId: string,
    subjectType: "account" | "inquiry",
    subjectId: string,
    action: "view" | "export",
  ): Promise<void> {
    await db.insert(consentEvidenceAccessLog).values({
      adminUserId,
      subjectType,
      subjectId,
      action,
    });
  }

  async getConsentEvidenceAccessLog(filters: {
    subjectType?: "account" | "inquiry";
    subjectId?: string;
    action?: "view" | "export";
    limit?: number;
    offset?: number;
  } = {}): Promise<{ entries: ConsentEvidenceAccessLogEntry[]; total: number }> {
    const limit = boundedPageSize(filters.limit, MAX_ADMIN_COLLECTION_PAGE_SIZE);
    const offset = boundedOffset(filters.offset);
    const conditions = [];
    if (filters.subjectType) {
      conditions.push(eq(consentEvidenceAccessLog.subjectType, filters.subjectType));
    }
    if (filters.subjectId) {
      conditions.push(eq(consentEvidenceAccessLog.subjectId, filters.subjectId));
    }
    if (filters.action) {
      conditions.push(eq(consentEvidenceAccessLog.action, filters.action));
    }
    const whereCondition = conditions.length > 0 ? and(...conditions) : undefined;
    const totalQuery = whereCondition
      ? db.select({ count: count() }).from(consentEvidenceAccessLog).where(whereCondition)
      : db.select({ count: count() }).from(consentEvidenceAccessLog);
    const entriesQuery = whereCondition
      ? db.select({
          adminUserId: consentEvidenceAccessLog.adminUserId,
          id: consentEvidenceAccessLog.id,
          subjectType: consentEvidenceAccessLog.subjectType,
          subjectId: consentEvidenceAccessLog.subjectId,
          action: consentEvidenceAccessLog.action,
          accessedAt: consentEvidenceAccessLog.accessedAt,
          retentionHoldUntil: consentEvidenceAccessLog.retentionHoldUntil,
        }).from(consentEvidenceAccessLog).where(whereCondition)
      : db.select({
          id: consentEvidenceAccessLog.id,
          adminUserId: consentEvidenceAccessLog.adminUserId,
          subjectType: consentEvidenceAccessLog.subjectType,
          subjectId: consentEvidenceAccessLog.subjectId,
          action: consentEvidenceAccessLog.action,
          accessedAt: consentEvidenceAccessLog.accessedAt,
          retentionHoldUntil: consentEvidenceAccessLog.retentionHoldUntil,
        }).from(consentEvidenceAccessLog);
    const [[totalResult], entries] = await Promise.all([
      totalQuery,
      entriesQuery
        .orderBy(desc(consentEvidenceAccessLog.accessedAt), desc(consentEvidenceAccessLog.id))
        .limit(limit)
        .offset(offset),
    ]);

    return {
      entries,
      total: Number(totalResult?.count ?? 0),
    };
  }

  async cleanupConsentEvidenceAccessLog(options: {
    cutoff: Date;
    now: Date;
    limit?: number;
  }): Promise<{ deleted: number; held: number }> {
    const limit = Math.min(
      Math.max(Math.trunc(options.limit ?? CONSENT_EVIDENCE_ACCESS_LOG_CLEANUP_BATCH_SIZE), 1),
      CONSENT_EVIDENCE_ACCESS_LOG_CLEANUP_BATCH_SIZE,
    );

    return db.transaction(async (tx) => {
      const heldRows = await tx.execute(sql`
        SELECT count(*)::int AS count
        FROM ${consentEvidenceAccessLog}
        WHERE ${consentEvidenceAccessLog.accessedAt} < ${options.cutoff}
          AND ${consentEvidenceAccessLog.retentionHoldUntil} > ${options.now}
      `);

      const candidateRows = await tx.execute(sql`
        SELECT ${consentEvidenceAccessLog.id}
        FROM ${consentEvidenceAccessLog}
        WHERE ${consentEvidenceAccessLog.accessedAt} < ${options.cutoff}
          AND (
            ${consentEvidenceAccessLog.retentionHoldUntil} IS NULL
            OR ${consentEvidenceAccessLog.retentionHoldUntil} <= ${options.now}
          )
        ORDER BY ${consentEvidenceAccessLog.accessedAt} ASC,
          ${consentEvidenceAccessLog.id} ASC
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      `);
      const candidateIds = candidateRows.rows.map((row) => String(row.id));
      if (candidateIds.length === 0) {
        return { deleted: 0, held: Number(heldRows.rows[0]?.count ?? 0) };
      }

      const deletedRows = await tx
        .delete(consentEvidenceAccessLog)
        .where(inArray(consentEvidenceAccessLog.id, candidateIds))
        .returning({ id: consentEvidenceAccessLog.id });

      return {
        deleted: deletedRows.length,
        held: Number(heldRows.rows[0]?.count ?? 0),
      };
    });
  }

  async setConsentEvidenceAccessLogRetentionHold(
    id: string,
    holdUntil: Date | null,
  ): Promise<boolean> {
    const updated = await db
      .update(consentEvidenceAccessLog)
      .set({ retentionHoldUntil: holdUntil })
      .where(eq(consentEvidenceAccessLog.id, id))
      .returning({ id: consentEvidenceAccessLog.id });
    return updated.length > 0;
  }

  async createUser(insertUser: InsertUser & { role?: string; userType?: string }): Promise<User> {
    if (typeof insertUser.email !== "string" || typeof insertUser.password !== "string") {
      throw new Error("Email and password are required for password accounts");
    }
    const hashedPassword = await hashPassword(insertUser.password);
    const [user] = await db
      .insert(users)
      .values({
        ...insertUser,
        email: normalizeEmail(insertUser.email),
        password: hashedPassword,
      })
      .returning();
    return user;
  }

  async createUserWithMember(
    userData: InsertUser & { role?: string; userType?: string },
    memberData: Omit<InsertMember, 'userId'>
  ): Promise<{ user: User; member: Member }> {
    return await db.transaction(async (tx) => {
      if (typeof userData.email !== "string" || typeof userData.password !== "string") {
        throw new Error("Email and password are required for password accounts");
      }
      const hashedPassword = await hashPassword(userData.password);
      const [user] = await tx
        .insert(users)
        .values({
          ...userData,
          email: normalizeEmail(userData.email),
          password: hashedPassword,
          userType: 'company', // Force company type
        })
        .returning();

      // Create member profile
      const [member] = await tx
        .insert(members)
        .values({
          ...memberData,
          userId: user.id,
        })
        .returning();

      return { user, member };
    });
  }

  async createUserForRegistration(
    userData: InsertUser & { userType?: string },
    consents?: readonly ConsentEvidenceInput[],
  ): Promise<User> {
    return await db.transaction(async (tx) => {
      const privacyConsent = consents?.find(({ purpose }) => purpose === "account_privacy");
      if (privacyConsent) {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${PRIVACY_POLICY_LOCK}))`);
        const [latestPrivacyPolicy] = await tx
          .select({ version: privacyPolicyVersions.version })
          .from(privacyPolicyVersions)
          .orderBy(desc(privacyPolicyVersions.sequence))
          .limit(1);
        if (!latestPrivacyPolicy || latestPrivacyPolicy.version !== privacyConsent.policyVersion) {
          throw new StalePrivacyPolicyConsentError();
        }
      }
      const conductContentConsent = consents?.find(
        ({ purpose }) => purpose === "account_code_of_conduct",
      );
      const conductProcedureConsent = consents?.find(
        ({ purpose }) => purpose === "account_code_of_conduct_procedure",
      );
      if (conductContentConsent || conductProcedureConsent) {
        if (
          !conductContentConsent ||
          !conductProcedureConsent ||
          conductContentConsent.policyVersion !== conductProcedureConsent.policyVersion ||
          !/^[1-9]\d*$/.test(conductContentConsent.policyVersion)
        ) throw new StaleMemberCodeOfConductConsentError();
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${MEMBER_CODE_OF_CONDUCT_POLICY_LOCK}))`);
        const [latestConductVersion] = await tx
          .select({ version: memberCodeOfConductVersions.version })
          .from(memberCodeOfConductVersions)
          .orderBy(desc(memberCodeOfConductVersions.version))
          .limit(1);
        if (!latestConductVersion || latestConductVersion.version !== Number(conductContentConsent.policyVersion)) {
          throw new StaleMemberCodeOfConductConsentError();
        }
      }
      if (typeof userData.email !== "string" || typeof userData.password !== "string") {
        throw new Error("Email and password are required for password accounts");
      }
      const hashedPassword = await hashPassword(userData.password);

      const [user] = await tx
        .insert(users)
        .values({
          ...userData,
          email: normalizeEmail(userData.email),
          // Public registration never grants an administrative account. Admin
          // provisioning is an explicit, deployment-controlled operation.
          role: "user",
          password: hashedPassword,
        })
        .returning();
      if (consents?.length) {
        await tx.insert(consentEvidence).values(
          consents.map((consent) => ({
            userId: user.id,
            purpose: consent.purpose,
            policyVersion: consent.policyVersion,
          })),
        );
      }
      return user;
    });
  }

  async createUserWithMemberForRegistration(
    userData: InsertUser & { userType?: string },
    memberData: Omit<InsertMember, 'userId'>,
    consents?: readonly ConsentEvidenceInput[],
  ): Promise<{ user: User; member: Member }> {
    return await db.transaction(async (tx) => {
      const privacyConsent = consents?.find(({ purpose }) => purpose === "account_privacy");
      if (privacyConsent) {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${PRIVACY_POLICY_LOCK}))`);
        const [latestPrivacyPolicy] = await tx
          .select({ version: privacyPolicyVersions.version })
          .from(privacyPolicyVersions)
          .orderBy(desc(privacyPolicyVersions.sequence))
          .limit(1);
        if (!latestPrivacyPolicy || latestPrivacyPolicy.version !== privacyConsent.policyVersion) {
          throw new StalePrivacyPolicyConsentError();
        }
      }
      const conductContentConsent = consents?.find(
        ({ purpose }) => purpose === "account_code_of_conduct",
      );
      const conductProcedureConsent = consents?.find(
        ({ purpose }) => purpose === "account_code_of_conduct_procedure",
      );
      if (conductContentConsent || conductProcedureConsent) {
        if (
          !conductContentConsent ||
          !conductProcedureConsent ||
          conductContentConsent.policyVersion !== conductProcedureConsent.policyVersion ||
          !/^[1-9]\d*$/.test(conductContentConsent.policyVersion)
        ) throw new StaleMemberCodeOfConductConsentError();
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${MEMBER_CODE_OF_CONDUCT_POLICY_LOCK}))`);
        const [latestConductVersion] = await tx
          .select({ version: memberCodeOfConductVersions.version })
          .from(memberCodeOfConductVersions)
          .orderBy(desc(memberCodeOfConductVersions.version))
          .limit(1);
        if (!latestConductVersion || latestConductVersion.version !== Number(conductContentConsent.policyVersion)) {
          throw new StaleMemberCodeOfConductConsentError();
        }
      }
      if (typeof userData.email !== "string" || typeof userData.password !== "string") {
        throw new Error("Email and password are required for password accounts");
      }
      const hashedPassword = await hashPassword(userData.password);

      const [user] = await tx
        .insert(users)
        .values({
          ...userData,
          email: normalizeEmail(userData.email),
          // Company registration is also a normal, non-privileged signup.
          role: "user",
          password: hashedPassword,
          userType: 'company',
        })
        .returning();

      const [member] = await tx
        .insert(members)
        .values({
          ...memberData,
          userId: user.id,
        })
        .returning();

      if (consents?.length) {
        await tx.insert(consentEvidence).values(
          consents.map((consent) => ({
            userId: user.id,
            purpose: consent.purpose,
            policyVersion: consent.policyVersion,
          })),
        );
      }

      return { user, member };
    });
  }

  /**
   * Update account fields and, when authorization state changes, synchronize
   * the account role with exactly one effective ACL membership atomically.
   */
  async updateUserAuthorization(
    id: string,
    updates: Partial<User>,
    accountRole?: AccountRole,
  ): Promise<User | undefined> {
    return await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`user-authorization:${id}`}))`);
      const [currentUser] = await tx.select().from(users).where(eq(users.id, id));
      if (!currentUser) return undefined;

      const finalRole = accountRole
        || (currentUser.role === "member" ? "user" : currentUser.role as AccountRole);
      // Authorization synchronization may be requested even when the
      // effective role/state is unchanged. Only an actual security change
      // revokes existing credentials.
      const authorizationChanged = accountRole !== undefined || updates.isActive !== undefined;
      const roleChanged = accountRole !== undefined && finalRole !== currentUser.role;
      const activeStateChanged = updates.isActive !== undefined
        && updates.isActive !== currentUser.isActive;
      const emailChanged = updates.email !== undefined
        && (updates.email === null
          ? currentUser.email !== null
          : normalizeEmail(updates.email) !== normalizeEmail(currentUser.email || ""));
      const securityChanged = roleChanged
        || activeStateChanged
        || emailChanged
        || updates.password !== undefined;
      if (authorizationChanged && !ACCOUNT_ROLE_TO_ACL_ROLE[finalRole]) {
        throw new AuthorizationStateError(`Unsupported account role: ${finalRole}`);
      }

      let targetRoleId: string | undefined;
      let targetTierId: string | undefined;
      if (authorizationChanged) {
        const aclRoleCode = ACCOUNT_ROLE_TO_ACL_ROLE[finalRole];
        const [targetRole] = await tx
          .select({ id: roles.id })
          .from(roles)
          .where(and(eq(roles.code, aclRoleCode), eq(roles.isActive, true)))
          .limit(1);

        // Preserve the most recent active tier when possible. An inactive or
        // expired assignment is only used as a tier preference here; it never
        // grants permissions by itself.
        const [currentMembership] = await tx
          .select({ tierId: userMemberships.tierId })
          .from(userMemberships)
          .innerJoin(roles, eq(userMemberships.roleId, roles.id))
          .innerJoin(tiers, eq(userMemberships.tierId, tiers.id))
          .where(and(
            eq(userMemberships.userId, id),
            eq(roles.isActive, true),
            eq(tiers.isActive, true),
          ))
          .orderBy(
            desc(userMemberships.isActive),
            desc(userMemberships.createdAt),
          )
          .limit(1);

        let fallbackTierId = currentMembership?.tierId || undefined;
        if (!fallbackTierId) {
          const fallbackTierCode = finalRole === "user" ? "MEMBER" : "ADMIN";
          const [fallbackTier] = await tx
            .select({ id: tiers.id })
            .from(tiers)
            .where(and(eq(tiers.code, fallbackTierCode), eq(tiers.isActive, true)))
            .limit(1);
          fallbackTierId = fallbackTier?.id;
        }

        if (!targetRole || !fallbackTierId) {
          throw new AuthorizationStateError(
            `ACL role or tier is not configured for ${finalRole}`,
          );
        }
        targetRoleId = targetRole.id;
        targetTierId = fallbackTierId;
      }

      const safeUpdates = {
        ...updates,
        ...(updates.email !== undefined
          ? { email: updates.email === null ? null : normalizeEmail(updates.email) }
          : {}),
      };
      const [updatedUser] = await tx
        .update(users)
        .set({
          ...safeUpdates,
          ...(authorizationChanged ? { role: finalRole } : {}),
          ...(securityChanged ? { sessionVersion: sql`${users.sessionVersion} + 1` } : {}),
          updatedAt: new Date(),
        })
        .where(eq(users.id, id))
        .returning();

      if (!authorizationChanged) return updatedUser;

      await tx
        .update(userMemberships)
        .set({
          isActive: false,
          updatedAt: new Date(),
        })
        .where(and(
          eq(userMemberships.userId, id),
          eq(userMemberships.isActive, true),
        ));

      // A deactivated account must not retain an effective membership. It is
      // re-established on reactivation using its synchronized role.
      if (updatedUser.isActive) {
        await tx.insert(userMemberships).values({
          userId: id,
          tierId: targetTierId!,
          roleId: targetRoleId!,
          isActive: true,
          startedAt: new Date(),
          notes: "Synchronized from account authorization",
        });
      }

      return updatedUser;
    });
  }

  /**
   * Change a membership and derive the account role from its ACL role in the
   * same transaction. Referenced records are validated before old access is
   * deactivated.
   */
  async updateUserMembership(id: string, tierId: string, roleId: string): Promise<User | undefined> {
    return await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`user-authorization:${id}`}))`);
      const [user] = await tx.select().from(users).where(eq(users.id, id));
      if (!user) return undefined;

      const [targetRole] = await tx
        .select({ id: roles.id, code: roles.code })
        .from(roles)
        .where(and(eq(roles.id, roleId), eq(roles.isActive, true)))
        .limit(1);
      const [targetTier] = await tx
        .select({ id: tiers.id })
        .from(tiers)
        .where(and(eq(tiers.id, tierId), eq(tiers.isActive, true)))
        .limit(1);

      if (!targetRole || !targetTier || !(targetRole.code in ACL_ROLE_TO_ACCOUNT_ROLE)) {
        throw new AuthorizationStateError("Referenced ACL role or tier is not active");
      }

      const accountRole = ACL_ROLE_TO_ACCOUNT_ROLE[targetRole.code as AclRoleCode];
      await tx
        .update(userMemberships)
        .set({ isActive: false, updatedAt: new Date() })
        .where(and(
          eq(userMemberships.userId, id),
          eq(userMemberships.isActive, true),
        ));

      await tx.insert(userMemberships).values({
        userId: id,
        tierId: targetTier.id,
        roleId: targetRole.id,
        isActive: user.isActive,
        startedAt: new Date(),
        notes: "Synchronized from membership authorization",
      });

      const [updatedUser] = await tx
        .update(users)
        .set({
          role: accountRole,
          sessionVersion: sql`${users.sessionVersion} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(users.id, id))
        .returning();

      return updatedUser;
    });
  }

  /**
   * Explicit administrator provisioning for deployment/operations use only.
   * This is deliberately not exposed as an HTTP endpoint.
   */
  async bootstrapAdmin(email: string, password?: string): Promise<User> {
    return await db.transaction(async (tx) => {
      const normalizedEmail = email.trim().toLowerCase();
      if (!normalizedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
        throw new AuthorizationStateError("A valid administrator email is required");
      }
      const [adminRole] = await tx
        .select({ id: roles.id })
        .from(roles)
        .where(and(eq(roles.code, "admin"), eq(roles.isActive, true)))
        .limit(1);
      const [adminTier] = await tx
        .select({ id: tiers.id })
        .from(tiers)
        .where(and(eq(tiers.code, "ADMIN"), eq(tiers.isActive, true)))
        .limit(1);

      if (!adminRole || !adminTier) {
        throw new AuthorizationStateError(
          "ACL seed data is missing; seed roles and tiers before bootstrapping an administrator",
        );
      }

      const [existingUser] = await tx
        .select()
        .from(users)
        .where(eq(users.email, normalizedEmail))
        .limit(1);

      if (existingUser) {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`user-authorization:${existingUser.id}`}))`);
      }

      let user: User;
      if (existingUser) {
        [user] = await tx
          .update(users)
          .set({
            role: "admin",
            isActive: true,
            sessionVersion: sql`${users.sessionVersion} + 1`,
            updatedAt: new Date(),
          })
          .where(eq(users.id, existingUser.id))
          .returning();
      } else {
        if (!password) {
          throw new AuthorizationStateError(
            "A password is required when bootstrapping a new administrator",
          );
        }
        [user] = await tx
          .insert(users)
          .values({
            email: normalizedEmail,
            password: await hashPassword(password),
            name: "Administrator",
            role: "admin",
            userType: "staff",
            isActive: true,
          })
          .returning();
      }

      await tx
        .update(userMemberships)
        .set({ isActive: false, updatedAt: new Date() })
        .where(and(
          eq(userMemberships.userId, user.id),
          eq(userMemberships.isActive, true),
        ));
      await tx.insert(userMemberships).values({
        userId: user.id,
        tierId: adminTier.id,
        roleId: adminRole.id,
        isActive: true,
        startedAt: new Date(),
        notes: "Explicit administrator bootstrap",
      });

      return user;
    });
  }

  async updateUser(id: string, updates: Partial<User>): Promise<User | undefined> {
    if (updates.role !== undefined || updates.isActive !== undefined) {
      const { role, ...otherUpdates } = updates;
      const normalizedRole = role === "member" ? "user" : role;
      if (
        normalizedRole !== undefined
        && normalizedRole !== "admin"
        && normalizedRole !== "operator"
        && normalizedRole !== "user"
      ) {
        throw new AuthorizationStateError(`Unsupported account role: ${role}`);
      }
      return this.updateUserAuthorization(
        id,
        otherUpdates,
        normalizedRole as AccountRole | undefined,
      );
    }

    const securityChanged = updates.email !== undefined || updates.password !== undefined;
    const safeUpdates = {
      ...updates,
      ...(updates.email !== undefined
        ? { email: updates.email === null ? null : normalizeEmail(updates.email) }
        : {}),
      ...(securityChanged ? { sessionVersion: sql`${users.sessionVersion} + 1` } : {}),
    };
    const [user] = await db
      .update(users)
      .set({ ...safeUpdates, updatedAt: new Date() })
      .where(eq(users.id, id))
      .returning();
    return user || undefined;
  }

  async resetUserPassword(id: string, password: string): Promise<User | undefined> {
    const hashedPassword = await hashPassword(password);
    const [user] = await db
      .update(users)
      .set({
        password: hashedPassword,
        sessionVersion: sql`${users.sessionVersion} + 1`,
        updatedAt: new Date(),
      })
      .where(eq(users.id, id))
      .returning();
    return user || undefined;
  }

  async validateUser(email: string, password: string): Promise<User | undefined> {
    const user = await this.getUserByEmail(normalizeEmail(email));
    if (!user || !user.isActive || !user.password) return undefined;
    
    const isValid = await verifyPassword(password, user.password);
    if (!isValid) return undefined;

    if (!needsPasswordRehash(user.password)) return user;

    // Upgrade only the hash that was just verified. The conditional update is
    // atomic, so a concurrent password change cannot be overwritten.
    const upgradedHash = await hashPassword(password);
    const [upgradedUser] = await db
      .update(users)
      .set({
        password: upgradedHash,
        updatedAt: new Date(),
      })
      .where(and(
        eq(users.id, user.id),
        eq(users.password, user.password),
      ))
      .returning();
    return upgradedUser || user;
  }

  async revokeUserSessions(id: string): Promise<boolean> {
    const result = await db
      .update(users)
      .set({
        sessionVersion: sql`${users.sessionVersion} + 1`,
        updatedAt: new Date(),
      })
      .where(eq(users.id, id))
      .returning({ id: users.id });
    return result.length > 0;
  }

  async getPersonalDataExport(id: string): Promise<PersonalDataExport | undefined> {
    const [user] = await db
      .select({
        name: users.name,
        email: users.email,
        weixin: users.weixin,
        userType: users.userType,
        membershipTier: users.membershipTier,
        createdAt: users.createdAt,
      })
      .from(users)
      .where(eq(users.id, id));
    if (!user) return undefined;

    const [member, registrations] = await Promise.all([
      db
        .select({
          companyName: members.companyName,
          companyNameEn: members.companyNameEn,
          companyNameZh: members.companyNameZh,
          industry: members.industry,
          country: members.country,
          city: members.city,
          address: members.address,
          contactPerson: members.contactPerson,
          contactEmail: members.contactEmail,
          contactPhone: members.contactPhone,
          membershipLevel: members.membershipLevel,
          membershipStatus: members.membershipStatus,
          createdAt: members.createdAt,
          updatedAt: members.updatedAt,
        })
        .from(members)
        .where(eq(members.userId, id))
        .limit(1)
        .then(([profile]) => profile || null),
      db
        .select({
          registrationId: eventRegistrations.id,
          status: eventRegistrations.status,
          paymentStatus: eventRegistrations.paymentStatus,
          createdAt: eventRegistrations.createdAt,
          eventId: eventRegistrations.eventId,
        })
        .from(eventRegistrations)
        .where(eq(eventRegistrations.userId, id))
        .orderBy(desc(eventRegistrations.createdAt)),
    ]);

    const eventIds = registrations
      .map(({ eventId }) => eventId)
      .filter((eventId): eventId is string => Boolean(eventId));
    const [eventPosts, translations, eventMeta] = eventIds.length > 0
      ? await Promise.all([
          db
            .select({ id: posts.id, slug: posts.slug })
            .from(posts)
            .where(inArray(posts.id, eventIds)),
          db
            .select({
              postId: postTranslations.postId,
              locale: postTranslations.locale,
              title: postTranslations.title,
            })
            .from(postTranslations)
            .where(inArray(postTranslations.postId, eventIds)),
          db
            .select({
              postId: postMeta.postId,
              key: postMeta.key,
              valueText: postMeta.valueText,
              valueTimestamp: postMeta.valueTimestamp,
            })
            .from(postMeta)
            .where(and(
              inArray(postMeta.postId, eventIds),
              or(
                eq(postMeta.key, EVENT_META_KEYS.eventDate),
                eq(postMeta.key, "event.date"),
                eq(postMeta.key, EVENT_META_KEYS.location),
              ),
            )),
        ])
      : [[], [], []];

    const postById = new Map(eventPosts.map((post) => [post.id, post]));
    const titlesByPost = new Map<string, Array<{ locale: string; title: string }>>();
    for (const translation of translations) {
      const current = titlesByPost.get(translation.postId) || [];
      current.push({ locale: translation.locale, title: translation.title });
      titlesByPost.set(translation.postId, current);
    }
    const dateByPost = new Map(
      eventMeta
        .filter((meta) => meta.key === EVENT_META_KEYS.eventDate || meta.key === "event.date")
        .map((meta) => [meta.postId, meta.valueTimestamp]),
    );
    const locationByPost = new Map(
      eventMeta
        .filter((meta) => meta.key === EVENT_META_KEYS.location)
        .map((meta) => [meta.postId, meta.valueText]),
    );

    return {
      exportVersion: 1,
      exportedAt: new Date().toISOString(),
      account: {
        ...user,
        weixin: user.weixin ?? null,
        createdAt: user.createdAt.toISOString(),
      },
      member: member
        ? {
            ...member,
            createdAt: member.createdAt.toISOString(),
            updatedAt: member.updatedAt.toISOString(),
          }
        : null,
      registrations: registrations.map((registration) => {
        const eventId = registration.eventId;
        const event = eventId ? postById.get(eventId) : undefined;
        const titles = eventId ? titlesByPost.get(eventId) || [] : [];
        const title = titles.find(({ locale }) => locale === "ko")?.title
          || titles.find(({ locale }) => locale === "en")?.title
          || titles[0]?.title
          || null;
        const eventDate = eventId ? dateByPost.get(eventId) : null;
        return {
          registrationId: registration.registrationId,
          status: registration.status,
          paymentStatus: registration.paymentStatus,
          createdAt: registration.createdAt.toISOString(),
          event: event
            ? {
                slug: event.slug,
                title,
                eventDate: eventDate ? eventDate.toISOString() : null,
                location: eventId ? locationByPost.get(eventId) ?? null : null,
              }
            : null,
        };
      }),
    };
  }

  async closeUserAccount(id: string, currentPassword: string): Promise<boolean> {
    return db.transaction(async (tx) => {
      // Serialize account closure with admin authorization changes. This keeps
      // the last-admin check and the anonymization decision atomic.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('user-account-deletion'))`);
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`user-authorization:${id}`}))`);

      const [user] = await tx.select().from(users).where(eq(users.id, id));
      if (!user) return false;

      if (!user.password || !(await verifyPassword(currentPassword, user.password))) {
        throw new AccountClosureError("INVALID_REAUTH", "Current password is incorrect");
      }

      if (user.role === "admin" && user.isActive) {
        const [otherActiveAdmin] = await tx
          .select({ id: users.id })
          .from(users)
          .where(and(
            eq(users.role, "admin"),
            eq(users.isActive, true),
            ne(users.id, id),
          ))
          .limit(1);
        if (!otherActiveAdmin) {
          throw new AccountClosureError(
            "LAST_ACTIVE_ADMIN",
            "The last active administrator cannot close their account",
          );
        }
      }

      const anonymizedPassword = await hashPassword(randomUUID());
      const anonymizedEmail = `closed-${randomUUID()}@invalid.local`;
      const now = new Date();

      // Content and configuration remain available for business continuity,
      // but no longer point at the closed account or preserve its display name.
      await tx
        .update(posts)
        .set({ authorId: null })
        .where(eq(posts.authorId, id));
      await tx
        .update(postTranslationHistory)
        .set({ changedBy: null, changedByName: "탈퇴한 사용자" })
        .where(eq(postTranslationHistory.changedBy, id));
      await tx
        .update(surveySettingsHistory)
        .set({ changedBy: null, changedByName: "탈퇴한 사용자" })
        .where(eq(surveySettingsHistory.changedBy, id));
      await tx
        .update(surveySettings)
        .set({ updatedBy: null })
        .where(eq(surveySettings.updatedBy, id));

      // Registrations retain only operational facts needed for attendance and
      // settlement reporting. The linked member profile is not an operational
      // record, so it can be removed completely.
      await tx
        .update(eventRegistrations)
        .set({
          userId: null,
          attendeeName: "탈퇴한 회원",
          attendeeEmail: "withdrawn@invalid.local",
          attendeePhone: null,
          companyName: null,
        })
        .where(eq(eventRegistrations.userId, id));
      await tx.delete(members).where(eq(members.userId, id));
      await tx.delete(userMemberships).where(eq(userMemberships.userId, id));

      // Inquiry replies retain their foreign key so the preserved reply audit
      // remains queryable, while the referenced user is now anonymous.
      await tx
        .update(users)
        .set({
          email: anonymizedEmail,
          password: anonymizedPassword,
          name: "탈퇴한 회원",
          weixin: null,
          isActive: false,
          sessionVersion: sql`${users.sessionVersion} + 1`,
          updatedAt: now,
        })
        .where(eq(users.id, id));
      return true;
    });
  }

  async deleteUserAccount(id: string): Promise<boolean> {
    return db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('user-account-deletion'))`);
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`user-authorization:${id}`}))`);

      const [user] = await tx.select().from(users).where(eq(users.id, id));
      if (!user) return false;

      if (user.role === "admin" && user.isActive) {
        const [otherActiveAdmin] = await tx
          .select({ id: users.id })
          .from(users)
          .where(and(
            eq(users.role, "admin"),
            eq(users.isActive, true),
            ne(users.id, id),
          ))
          .limit(1);
        if (!otherActiveAdmin) {
          throw new UserDeletionError(
            "LAST_ACTIVE_ADMIN",
            "The last active administrator cannot be deleted",
          );
        }
      }

      const [inquiryHistory] = await tx
        .select({ count: count() })
        .from(inquiryReplies)
        .where(eq(inquiryReplies.respondedBy, id));
      if ((inquiryHistory?.count || 0) > 0) {
        throw new UserDeletionError(
          "HAS_INQUIRY_HISTORY",
          "Accounts with inquiry reply history must be deactivated instead",
        );
      }

      // Permanent account deletion also removes personal registrations and a
      // linked member profile. Authorship is preserved with a null author via
      // the posts foreign key, while memberships cascade from the user row.
      await tx.delete(eventRegistrations).where(eq(eventRegistrations.userId, id));
      await tx.delete(members).where(eq(members.userId, id));
      await tx.delete(users).where(eq(users.id, id));
      return true;
    });
  }

  async getUserCount(): Promise<number> {
    const [result] = await db.select({ count: count() }).from(users);
    return result?.count || 0;
  }

  async getUsers(filters?: {
    limit?: number;
    offset?: number;
    search?: string;
    role?: AccountRole;
    isActive?: boolean;
  }): Promise<{ users: User[]; total: number }> {
    const limit = boundedPageSize(filters?.limit, MAX_ADMIN_COLLECTION_PAGE_SIZE);
    const offset = boundedOffset(filters?.offset);
    const conditions = [];
    if (filters?.search) {
      const searchTerm = `%${filters.search}%`;
      conditions.push(or(
        ilike(users.name, searchTerm),
        ilike(users.email, searchTerm),
      )!);
    }
    if (filters?.role) {
      conditions.push(eq(users.role, filters.role));
    }
    if (filters?.isActive !== undefined) {
      conditions.push(eq(users.isActive, filters.isActive));
    }
    const whereCondition = conditions.length > 0 ? and(...conditions) : undefined;
    const totalQuery = whereCondition
      ? db.select({ count: count() }).from(users).where(whereCondition)
      : db.select({ count: count() }).from(users);
    const usersQuery = whereCondition
      ? db.select().from(users).where(whereCondition)
      : db.select().from(users);
    const [[totalResult], usersResult] = await Promise.all([
      totalQuery,
      usersQuery
        .orderBy(desc(users.createdAt), desc(users.id))
        .limit(limit)
        .offset(offset),
    ]);

    return {
      users: usersResult,
      total: totalResult?.count || 0,
    };
  }

  async resolveWechatUser(identity: {
    appId: string;
    openId: string;
    unionId?: string;
  }): Promise<User> {
    return await db.transaction(async (tx) => {
      // Lock on the app-scoped identity first so callbacks that differ only in
      // whether WeChat returned unionid still serialize to one account.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`wechat:${identity.appId}:${identity.openId}`}))`);
      if (identity.unionId) {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`wechat-union:${identity.unionId}`}))`);
      }

      let match: { user: User; identity: typeof wechatIdentities.$inferSelect } | undefined;
      if (identity.unionId) {
        const [unionMatch] = await tx
          .select({ user: users, identity: wechatIdentities })
          .from(wechatIdentities)
          .innerJoin(users, eq(wechatIdentities.userId, users.id))
          .where(and(
            eq(wechatIdentities.provider, "wechat"),
            eq(wechatIdentities.unionId, identity.unionId),
          ))
          .limit(1);
        match = unionMatch;
      }

      if (!match) {
        const [openIdMatch] = await tx
          .select({ user: users, identity: wechatIdentities })
          .from(wechatIdentities)
          .innerJoin(users, eq(wechatIdentities.userId, users.id))
          .where(and(
            eq(wechatIdentities.provider, "wechat"),
            eq(wechatIdentities.appId, identity.appId),
            eq(wechatIdentities.openId, identity.openId),
          ))
          .limit(1);
        match = openIdMatch;
      }

      if (match) {
        // Backfill a newly available provider-stable identifier, but never
        // infer ownership from email, display name, or the manual WeChat ID.
        if (identity.unionId && !match.identity.unionId) {
          await tx
            .update(wechatIdentities)
            .set({ unionId: identity.unionId, updatedAt: new Date() })
            .where(eq(wechatIdentities.id, match.identity.id));
        }
        return match.user;
      }

      const [user] = await tx
        .insert(users)
        .values({
          email: null,
          password: null,
          name: "WeChat user",
          role: "user",
          userType: "user",
        })
        .returning();
      await tx.insert(wechatIdentities).values({
        userId: user.id,
        provider: "wechat",
        appId: identity.appId,
        openId: identity.openId,
        unionId: identity.unionId ?? null,
      });
      return user;
    });
  }

  async createAuthHandoffCode(userId: string, code: string, expiresAt: Date): Promise<void> {
    const codeHash = createHash("sha256").update(code).digest("hex");
    await db.insert(authHandoffs).values({ userId, codeHash, expiresAt });
  }

  async consumeAuthHandoffCode(code: string): Promise<User | undefined> {
    const codeHash = createHash("sha256").update(code).digest("hex");
    return await db.transaction(async (tx) => {
      const now = new Date();
      const [handoff] = await tx
        .update(authHandoffs)
        .set({ consumedAt: now })
        .where(and(
          eq(authHandoffs.codeHash, codeHash),
          isNull(authHandoffs.consumedAt),
          gt(authHandoffs.expiresAt, now),
        ))
        .returning({ userId: authHandoffs.userId });
      if (!handoff) return undefined;
      const [user] = await tx.select().from(users).where(eq(users.id, handoff.userId)).limit(1);
      return user || undefined;
    });
  }
}
