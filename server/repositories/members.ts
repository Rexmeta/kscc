import { 
  members, 
  organizationMembers,
  type Member, type InsertMember,
  type OrganizationMember, type InsertOrganizationMember,
} from "@shared/schema";
import { db } from "../db";
import { eq, desc, and, or, ilike, count, sql, inArray, } from "drizzle-orm";
import { } from "../permissions";
import type { } from "@shared/policies";
import { } from "@shared/memberCodeOfConduct";
import { } from "../memberCodeOfConduct";
import { } from "../privacyPolicy";
import { } from "@shared/privacyPolicy";
import { } from "@shared/eventDateTime";
import type { } from "@shared/adminDashboard";
import { MAX_ADMIN_COLLECTION_PAGE_SIZE, MAX_MEMBER_PAGE_SIZE, boundedOffset, boundedPageSize, } from "./shared";

export class MemberRepository {
  // Members
  async getMember(id: string): Promise<Member | undefined> {
    const [member] = await db.select().from(members).where(eq(members.id, id));
    return member || undefined;
  }

  async getMemberByUserId(userId: string): Promise<Member | undefined> {
    const [member] = await db.select().from(members).where(eq(members.userId, userId));
    return member || undefined;
  }

  async getMembers(filters?: {
    country?: string;
    industry?: string;
    membershipLevel?: string;
    membershipStatus?: string;
    search?: string;
    admin?: boolean;
    limit?: number;
    offset?: number;
  }): Promise<{ members: Member[]; total: number }> {
    let query = db.select().from(members);
    let countQuery = db.select({ count: count() }).from(members);
    const limit = boundedPageSize(filters?.limit, MAX_MEMBER_PAGE_SIZE);
    const offset = boundedOffset(filters?.offset);

    // Public reads must never rely on the caller filtering lifecycle state.
    // The admin flag is only exposed by authenticated admin routes.
    const conditions = filters?.admin
      ? []
      : [eq(members.isPublic, true), eq(members.membershipStatus, "active")];

    if (filters?.country) {
      conditions.push(eq(members.country, filters.country));
    }
    if (filters?.industry) {
      conditions.push(eq(members.industry, filters.industry));
    }
    if (filters?.membershipLevel) {
      conditions.push(eq(members.membershipLevel, filters.membershipLevel));
    }
    if (filters?.membershipStatus) {
      conditions.push(eq(members.membershipStatus, filters.membershipStatus));
    }
    if (filters?.search) {
      const searchCondition = or(
        ilike(members.companyName, `%${filters.search}%`),
        ilike(members.description, `%${filters.search}%`),
        ilike(members.representativeServices, `%${filters.search}%`),
        ilike(members.featuredProducts, `%${filters.search}%`)
      );
      if (searchCondition) {
        conditions.push(searchCondition);
      }
    }

    if (conditions.length > 0) {
      const whereCondition = and(...conditions);
      if (whereCondition) {
        // @ts-expect-error - Drizzle ORM type inference issue, works at runtime
        query = query.where(whereCondition);
        // @ts-expect-error - Drizzle ORM type inference issue, works at runtime
        countQuery = countQuery.where(whereCondition);
      }
    }

    const [[totalResult], membersResult] = await Promise.all([
      countQuery,
      query
        .orderBy(desc(members.createdAt))
        .limit(limit)
        .offset(offset),
    ]);

    return {
      members: membersResult,
      total: totalResult?.count || 0,
    };
  }

  async createMember(member: InsertMember): Promise<Member> {
    const [newMember] = await db
      .insert(members)
      .values(member)
      .returning();
    return newMember;
  }

  async updateMember(id: string, updates: Partial<Member>): Promise<Member | undefined> {
    const [member] = await db
      .update(members)
      .set({ ...updates, updatedAt: new Date() })
      .where(eq(members.id, id))
      .returning();
    return member || undefined;
  }

  async deleteMember(id: string): Promise<void> {
    await db.delete(members).where(eq(members.id, id));
  }

  // Organization Members
  async getOrganizationMember(id: string): Promise<OrganizationMember | undefined> {
    const [member] = await db.select().from(organizationMembers).where(eq(organizationMembers.id, id));
    return member || undefined;
  }

  async getOrganizationMembers(filters?: {
    category?: string;
    categories?: readonly string[];
    search?: string;
    isActive?: boolean;
    limit?: number;
    offset?: number;
  }): Promise<{ members: OrganizationMember[]; total: number }> {
    let query = db.select().from(organizationMembers);
    let countQuery = db.select({ count: count() }).from(organizationMembers);
    const conditions = [];
    const limit = boundedPageSize(filters?.limit, MAX_ADMIN_COLLECTION_PAGE_SIZE);
    const offset = boundedOffset(filters?.offset);

    if (filters?.category) {
      conditions.push(eq(organizationMembers.category, filters.category));
    }
    if (filters?.categories && filters.categories.length > 0) {
      conditions.push(inArray(organizationMembers.category, filters.categories));
    }
    if (filters?.isActive !== undefined) {
      conditions.push(eq(organizationMembers.isActive, filters.isActive));
    }
    if (filters?.search) {
      const searchTerm = `%${filters.search}%`;
      conditions.push(or(
        ilike(organizationMembers.name, searchTerm),
        ilike(organizationMembers.position, searchTerm),
        ilike(organizationMembers.description, searchTerm),
      )!);
    }

    if (conditions.length > 0) {
      const whereCondition = and(...conditions);
      if (whereCondition) {
        // @ts-expect-error - Drizzle ORM type inference issue, works at runtime
        query = query.where(whereCondition);
        // @ts-expect-error - Drizzle ORM type inference issue, works at runtime
        countQuery = countQuery.where(whereCondition);
      }
    }

    const [[totalResult], membersResult] = await Promise.all([
      countQuery,
      query
        .orderBy(
          organizationMembers.category,
          organizationMembers.sortOrder,
          organizationMembers.name,
          organizationMembers.id,
        )
        .limit(limit)
        .offset(offset),
    ]);

    return {
      members: membersResult,
      total: totalResult?.count || 0,
    };
  }

  async createOrganizationMember(member: InsertOrganizationMember): Promise<OrganizationMember> {
    const [newMember] = await db
      .insert(organizationMembers)
      .values(member)
      .returning();
    return newMember;
  }

  async updateOrganizationMember(id: string, updates: Partial<OrganizationMember>): Promise<OrganizationMember | undefined> {
    const [member] = await db
      .update(organizationMembers)
      .set({ ...updates, updatedAt: new Date() })
      .where(eq(organizationMembers.id, id))
      .returning();
    return member || undefined;
  }

  async reorderOrganizationMembers(category: string, memberIds: string[]): Promise<OrganizationMember[]> {
    const uniqueMemberIds = new Set(memberIds);
    if (uniqueMemberIds.size !== memberIds.length) {
      throw new Error("Duplicate organization member ids are not allowed");
    }

    return db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtext(${`organization-order:${category}`}))`,
      );
      const existingMembers = await tx
        .select({ id: organizationMembers.id })
        .from(organizationMembers)
        .where(eq(organizationMembers.category, category));

      const existingIds = new Set(existingMembers.map((member) => member.id));
      if (
        existingMembers.length !== memberIds.length
        || memberIds.some((memberId) => !existingIds.has(memberId))
      ) {
        throw new Error("The complete category member list is required to reorder");
      }

      for (let index = 0; index < memberIds.length; index += 1) {
        const memberId = memberIds[index];
        await tx
          .update(organizationMembers)
          .set({ sortOrder: index * 10, updatedAt: new Date() })
          .where(eq(organizationMembers.id, memberId));
      }

      return tx
        .select()
        .from(organizationMembers)
        .where(eq(organizationMembers.category, category))
        .orderBy(
          organizationMembers.sortOrder,
          organizationMembers.name,
          organizationMembers.id,
        );
    });
  }

  async deleteOrganizationMember(id: string): Promise<void> {
    await db.delete(organizationMembers).where(eq(organizationMembers.id, id));
  }

}
