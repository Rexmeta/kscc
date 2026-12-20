import { 
  users, inquiries, inquiryReplies, 
  consentEvidence,
  privacyPolicyVersions,
  type Inquiry, type InsertInquiry, type InquiryReply, type InsertInquiryReply,
  type InquiryWithReplies,
  type SafeUser,
} from "@shared/schema";
import { db } from "../db";
import { eq, desc, and, or, ilike, gte, isNull, count, sql, } from "drizzle-orm";
import { } from "../permissions";
import type { } from "@shared/policies";
import { } from "@shared/memberCodeOfConduct";
import { } from "../memberCodeOfConduct";
import { StalePrivacyPolicyConsentError } from "../privacyPolicy";
import { PRIVACY_POLICY_LOCK } from "@shared/privacyPolicy";
import { } from "@shared/eventDateTime";
import type { } from "@shared/adminDashboard";
import { ConsentEvidenceInput, DuplicateInquiryError, MAX_ADMIN_COLLECTION_PAGE_SIZE, boundedOffset, boundedPageSize, } from "./shared";

export class InquiryRepository {
  // Inquiries
  async getInquiry(id: string): Promise<Inquiry | undefined> {
    const [inquiry] = await db.select().from(inquiries).where(eq(inquiries.id, id));
    return inquiry || undefined;
  }

  async getInquiries(filters?: {
    status?: string;
    category?: string;
    search?: string;
    limit?: number;
    offset?: number;
  }): Promise<{ inquiries: Inquiry[]; total: number }> {
    let query = db.select().from(inquiries);
    let countQuery = db.select({ count: count() }).from(inquiries);

    const conditions = [];

    if (filters?.status) {
      conditions.push(eq(inquiries.status, filters.status));
    }
    if (filters?.category) {
      conditions.push(eq(inquiries.category, filters.category));
    }
    if (filters?.search) {
      const searchTerm = `%${filters.search}%`;
      conditions.push(or(
        ilike(inquiries.subject, searchTerm),
        ilike(inquiries.name, searchTerm),
        ilike(inquiries.companyName, searchTerm),
        ilike(inquiries.email, searchTerm),
        ilike(inquiries.message, searchTerm),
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

    const [totalResults, inquiriesResult] = await Promise.all([
      countQuery,
      query
        .orderBy(desc(inquiries.createdAt))
        .limit(boundedPageSize(filters?.limit, MAX_ADMIN_COLLECTION_PAGE_SIZE))
        .offset(boundedOffset(filters?.offset)),
    ]);
    const [totalResult] = totalResults;

    return {
      inquiries: inquiriesResult,
      total: totalResult.count,
    };
  }

  async createInquiry(inquiry: InsertInquiry, consent?: ConsentEvidenceInput): Promise<Inquiry> {
    const duplicateWindowStart = new Date(Date.now() - 15 * 60 * 1000);

    return db.transaction(async (tx) => {
      if (consent?.purpose === "inquiry_privacy") {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${PRIVACY_POLICY_LOCK}))`);
        const [latestPrivacyPolicy] = await tx
          .select({ version: privacyPolicyVersions.version })
          .from(privacyPolicyVersions)
          .orderBy(desc(privacyPolicyVersions.sequence))
          .limit(1);
        if (!latestPrivacyPolicy || latestPrivacyPolicy.version !== consent.policyVersion) {
          throw new StalePrivacyPolicyConsentError();
        }
      }
      // Serialize matching submissions by email so concurrent retries cannot
      // both pass the duplicate check.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`inquiry:${inquiry.email}`}))`);

      const [recentMatch] = await tx
        .select({ id: inquiries.id })
        .from(inquiries)
        .where(and(
          eq(inquiries.category, inquiry.category),
          eq(inquiries.name, inquiry.name),
          eq(inquiries.email, inquiry.email),
          inquiry.phone ? eq(inquiries.phone, inquiry.phone) : isNull(inquiries.phone),
          inquiry.companyName ? eq(inquiries.companyName, inquiry.companyName) : isNull(inquiries.companyName),
          eq(inquiries.subject, inquiry.subject),
          eq(inquiries.message, inquiry.message),
          gte(inquiries.createdAt, duplicateWindowStart),
        ))
        .limit(1);

      if (recentMatch) {
        throw new DuplicateInquiryError();
      }

      const [newInquiry] = await tx
        .insert(inquiries)
        .values(inquiry)
        .returning();
      if (consent) {
        await tx.insert(consentEvidence).values({
          inquiryId: newInquiry.id,
          purpose: consent.purpose,
          policyVersion: consent.policyVersion,
        });
      }
      return newInquiry;
    });
  }

  async updateInquiry(id: string, updates: Partial<Inquiry>): Promise<Inquiry | undefined> {
    const [inquiry] = await db
      .update(inquiries)
      .set(updates)
      .where(eq(inquiries.id, id))
      .returning();
    return inquiry || undefined;
  }

  async deleteInquiry(id: string): Promise<void> {
    await db.delete(inquiries).where(eq(inquiries.id, id));
  }

  async getInquiryWithReplies(id: string): Promise<InquiryWithReplies | undefined> {
    const inquiry = await this.getInquiry(id);
    if (!inquiry) return undefined;

    const replies = await db
      .select({
        reply: inquiryReplies,
        responder: {
          id: users.id,
          name: users.name,
        } satisfies Record<keyof SafeUser, unknown>,
      })
      .from(inquiryReplies)
      .leftJoin(users, eq(inquiryReplies.respondedBy, users.id))
      .where(eq(inquiryReplies.inquiryId, id))
      .orderBy(inquiryReplies.createdAt);

    return {
      ...inquiry,
      replies: replies.map(r => ({
        ...r.reply,
        responder: r.responder || null,
      })),
    };
  }

  async getInquiryReplies(inquiryId: string): Promise<InquiryReply[]> {
    return db
      .select()
      .from(inquiryReplies)
      .where(eq(inquiryReplies.inquiryId, inquiryId))
      .orderBy(inquiryReplies.createdAt);
  }

  async createInquiryReply(reply: InsertInquiryReply): Promise<InquiryReply> {
    const [newReply] = await db
      .insert(inquiryReplies)
      .values(reply)
      .returning();
    return newReply;
  }

  async updateInquiryReplyEmailStatus(id: string, sent: boolean): Promise<void> {
    await db
      .update(inquiryReplies)
      .set({
        emailSent: sent,
        emailSentAt: sent ? new Date() : null,
      })
      .where(eq(inquiryReplies.id, id));
  }

}
