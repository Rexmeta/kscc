import { 
  partners,
  type Partner, type InsertPartner, 
} from "@shared/schema";
import { db } from "../db";
import { eq, asc, and, or, ilike, count, } from "drizzle-orm";
import { } from "../permissions";
import type { } from "@shared/policies";
import { } from "@shared/memberCodeOfConduct";
import { } from "../memberCodeOfConduct";
import { } from "../privacyPolicy";
import { } from "@shared/privacyPolicy";
import { } from "@shared/eventDateTime";
import type { } from "@shared/adminDashboard";
import { MAX_ADMIN_COLLECTION_PAGE_SIZE, boundedOffset, boundedPageSize, } from "./shared";

export class PartnerRepository {
  // Partners
  async getPartner(id: string): Promise<Partner | undefined> {
    const [partner] = await db.select().from(partners).where(eq(partners.id, id));
    return partner || undefined;
  }

  async getPartners(filters?: {
    active?: boolean;
    search?: string;
    category?: string;
    limit?: number;
    offset?: number;
  }): Promise<{ partners: Partner[]; total: number }> {
    let query = db.select().from(partners);
    let countQuery = db.select({ count: count() }).from(partners);
    const limit = boundedPageSize(filters?.limit, MAX_ADMIN_COLLECTION_PAGE_SIZE);
    const offset = boundedOffset(filters?.offset);

    const conditions = [];
    if (filters?.active !== undefined) {
      conditions.push(eq(partners.isActive, filters.active));
    }
    if (filters?.category) {
      conditions.push(eq(partners.category, filters.category));
    }
    if (filters?.search) {
      const searchTerm = `%${filters.search}%`;
      conditions.push(or(
        ilike(partners.name, searchTerm),
        ilike(partners.description, searchTerm),
      )!);
    }
    if (conditions.length > 0) {
      const whereCondition = and(...conditions);
      // @ts-expect-error - Drizzle ORM type inference issue, works at runtime
      query = query.where(whereCondition);
      // @ts-expect-error - Drizzle ORM type inference issue, works at runtime
      countQuery = countQuery.where(whereCondition);
    }

    const [[totalResult], partnersResult] = await Promise.all([
      countQuery,
      query
        .orderBy(
          asc(partners.order),
          asc(partners.name),
          asc(partners.createdAt),
          asc(partners.id),
        )
        .limit(limit)
        .offset(offset),
    ]);

    return {
      partners: partnersResult,
      total: totalResult?.count || 0,
    };
  }

  async createPartner(partner: InsertPartner): Promise<Partner> {
    const [newPartner] = await db
      .insert(partners)
      .values(partner)
      .returning();
    return newPartner;
  }

  async updatePartner(id: string, updates: Partial<Partner>): Promise<Partner | undefined> {
    const [partner] = await db
      .update(partners)
      .set(updates)
      .where(eq(partners.id, id))
      .returning();
    return partner || undefined;
  }

  async deletePartner(id: string): Promise<void> {
    await db.delete(partners).where(eq(partners.id, id));
  }

}
