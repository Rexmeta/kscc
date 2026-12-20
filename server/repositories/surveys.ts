import { 
  users, 
  surveySettings, surveySettingsHistory, 
   type SurveySettings, type SurveySettingsInput, 
} from "@shared/schema";
import { randomUUID } from "node:crypto";
import { db } from "../db";
import { eq, desc, asc, and, or, ilike, lte, gt, isNull, isNotNull, count, sql, } from "drizzle-orm";
import { } from "../permissions";
import type { } from "@shared/policies";
import { } from "@shared/memberCodeOfConduct";
import { } from "../memberCodeOfConduct";
import { } from "../privacyPolicy";
import { } from "@shared/privacyPolicy";
import { } from "@shared/eventDateTime";
import type { } from "@shared/adminDashboard";
import { MAX_ADMIN_COLLECTION_PAGE_SIZE, SurveySettingsHistoryEntry, boundedOffset, boundedPageSize, } from "./shared";

export class SurveyRepository {
  async getSurveySettings(): Promise<SurveySettings | undefined> {
    return this.getSurveySettingsById("default");
  }

  async getSurveySettingsById(id: string): Promise<SurveySettings | undefined> {
    const [settings] = await db
      .select()
      .from(surveySettings)
      .where(eq(surveySettings.id, id))
      .limit(1);
    return settings || undefined;
  }

  async getSurveySettingsList(filters: {
    limit?: number;
    offset?: number;
    search?: string;
    status?: "inactive" | "upcoming" | "active" | "ended";
  } = {}): Promise<{ surveys: SurveySettings[]; total: number }> {
    const limit = boundedPageSize(filters.limit, MAX_ADMIN_COLLECTION_PAGE_SIZE);
    const offset = boundedOffset(filters.offset);
    const conditions = [];
    if (filters.search) {
      const searchTerm = `%${filters.search}%`;
      conditions.push(or(
        ilike(surveySettings.title, searchTerm),
        ilike(surveySettings.description, searchTerm),
      )!);
    }
    if (filters.status) {
      const now = new Date();
      if (filters.status === "inactive") {
        conditions.push(eq(surveySettings.isActive, false));
      } else {
        conditions.push(eq(surveySettings.isActive, true));
        if (filters.status === "upcoming") {
          conditions.push(and(isNotNull(surveySettings.startsAt), gt(surveySettings.startsAt, now))!);
        } else if (filters.status === "active") {
          conditions.push(or(isNull(surveySettings.startsAt), lte(surveySettings.startsAt, now))!);
          conditions.push(or(isNull(surveySettings.endsAt), gt(surveySettings.endsAt, now))!);
        } else if (filters.status === "ended") {
          conditions.push(and(isNotNull(surveySettings.endsAt), lte(surveySettings.endsAt, now))!);
        }
      }
    }
    const whereCondition = conditions.length > 0 ? and(...conditions) : undefined;
    const [totalResult, surveys] = await Promise.all([
      whereCondition
        ? db.select({ count: count() }).from(surveySettings).where(whereCondition)
        : db.select({ count: count() }).from(surveySettings),
      db
        .select()
        .from(surveySettings)
        .where(whereCondition)
        .orderBy(asc(surveySettings.displayOrder), asc(surveySettings.createdAt), asc(surveySettings.id))
        .limit(limit)
        .offset(offset),
    ]);
    return {
      surveys,
      total: Number(totalResult[0]?.count ?? 0),
    };
  }

  async getActiveSurveySettings(now = new Date(), limit = MAX_ADMIN_COLLECTION_PAGE_SIZE): Promise<SurveySettings[]> {
    return db
      .select()
      .from(surveySettings)
      .where(and(
        eq(surveySettings.isActive, true),
        isNotNull(surveySettings.externalUrl),
        or(isNull(surveySettings.startsAt), lte(surveySettings.startsAt, now)),
        or(isNull(surveySettings.endsAt), gt(surveySettings.endsAt, now)),
      ))
      .orderBy(asc(surveySettings.displayOrder), asc(surveySettings.createdAt), asc(surveySettings.id))
      .limit(boundedPageSize(limit, MAX_ADMIN_COLLECTION_PAGE_SIZE));
  }

  async createSurveySettings(settings: SurveySettingsInput, updatedBy: string): Promise<SurveySettings> {
    return this.saveSurveySettings(randomUUID(), settings, updatedBy, true) as Promise<SurveySettings>;
  }

  async updateSurveySettings(
    id: string,
    settings: SurveySettingsInput,
    updatedBy: string,
  ): Promise<SurveySettings | undefined> {
    return this.saveSurveySettings(id, settings, updatedBy, false);
  }

  async deactivateSurveySettings(id: string, updatedBy: string): Promise<SurveySettings | undefined> {
    const current = await this.getSurveySettingsById(id);
    if (!current) return undefined;
    return this.updateSurveySettings(id, {
      title: current.title,
      description: current.description,
      externalUrl: current.externalUrl || "",
      displayOrder: current.displayOrder,
      isActive: false,
      startsAt: current.startsAt,
      endsAt: current.endsAt,
    }, updatedBy);
  }

  async upsertSurveySettings(settings: SurveySettingsInput, updatedBy: string): Promise<SurveySettings> {
    return this.saveSurveySettings("default", settings, updatedBy, true) as Promise<SurveySettings>;
  }

  async saveSurveySettings(
    id: string,
    settings: SurveySettingsInput,
    updatedBy: string,
    createIfMissing: boolean,
  ): Promise<SurveySettings | undefined> {
    return await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`survey-settings:${id}`}))`);
      const [current] = await tx
        .select()
        .from(surveySettings)
        .where(eq(surveySettings.id, id))
        .limit(1);
      const nextValues = {
        title: settings.title,
        description: settings.description,
        externalUrl: settings.externalUrl || null,
        displayOrder: settings.displayOrder,
        isActive: settings.isActive,
        startsAt: settings.startsAt,
        endsAt: settings.endsAt,
      };
      const [actor] = await tx
        .select({ name: users.name })
        .from(users)
        .where(eq(users.id, updatedBy))
        .limit(1);
      if (!actor) {
        throw new Error("Survey settings editor not found");
      }

      if (!current) {
        if (!createIfMissing) return undefined;
        const [created] = await tx
          .insert(surveySettings)
          .values({
            id,
            ...nextValues,
            updatedBy,
          })
          .returning();
        await tx.insert(surveySettingsHistory).values({
          surveySettingsId: created.id,
          version: 1,
          ...nextValues,
          changedBy: updatedBy,
          changedByName: actor.name,
          changedAt: created.updatedAt,
        });
        return created;
      }

      const [existingHistory] = await tx
        .select({ id: surveySettingsHistory.id })
        .from(surveySettingsHistory)
        .where(eq(surveySettingsHistory.surveySettingsId, current.id))
        .limit(1);
      if (!existingHistory) {
        const [baselineActor] = current.updatedBy
          ? await tx
            .select({ name: users.name })
            .from(users)
            .where(eq(users.id, current.updatedBy))
            .limit(1)
          : [];
        await tx.insert(surveySettingsHistory).values({
          surveySettingsId: current.id,
          version: 1,
          title: current.title,
          description: current.description,
          externalUrl: current.externalUrl,
          displayOrder: current.displayOrder,
          isActive: current.isActive,
          startsAt: current.startsAt,
          endsAt: current.endsAt,
          changedBy: current.updatedBy,
          changedByName: baselineActor?.name || "알 수 없음",
          changedAt: current.updatedAt,
        });
      }

      const datesEqual = (left: Date | null, right: Date | null) =>
        (left?.getTime() ?? null) === (right?.getTime() ?? null);
      const hasChanged =
        current.title !== nextValues.title ||
        current.description !== nextValues.description ||
        current.externalUrl !== nextValues.externalUrl ||
        current.displayOrder !== nextValues.displayOrder ||
        current.isActive !== nextValues.isActive ||
        !datesEqual(current.startsAt, nextValues.startsAt) ||
        !datesEqual(current.endsAt, nextValues.endsAt);
      if (!hasChanged) return current;

      const changedAt = new Date();
      const [versionResult] = await tx
        .select({ maxVersion: sql<number>`coalesce(max(${surveySettingsHistory.version}), 0)` })
        .from(surveySettingsHistory)
        .where(eq(surveySettingsHistory.surveySettingsId, current.id));
      const [updated] = await tx
        .update(surveySettings)
        .set({
          ...nextValues,
          updatedBy,
          updatedAt: changedAt,
        })
        .where(eq(surveySettings.id, current.id))
        .returning();
      await tx.insert(surveySettingsHistory).values({
        surveySettingsId: updated.id,
        version: Number(versionResult?.maxVersion ?? 0) + 1,
        ...nextValues,
        changedBy: updatedBy,
        changedByName: actor.name,
        changedAt,
      });
      return updated;
    });
  }

  async getSurveySettingsHistory(filters: {
    surveySettingsId?: string;
    limit?: number;
    offset?: number;
    snapshotVersion?: number;
  } = {}): Promise<{ history: SurveySettingsHistoryEntry[]; total: number; snapshotVersion: number }> {
    const limit = boundedPageSize(filters.limit, 50);
    const offset = boundedOffset(filters.offset);
    const surveySettingsId = filters.surveySettingsId || "default";
    const [latest] = await db
      .select({ version: surveySettingsHistory.version })
      .from(surveySettingsHistory)
      .where(eq(surveySettingsHistory.surveySettingsId, surveySettingsId))
      .orderBy(desc(surveySettingsHistory.version))
      .limit(1);
    const snapshotVersion = Math.min(
      filters.snapshotVersion ?? latest?.version ?? 0,
      latest?.version ?? 0,
    );
    const snapshotCondition = and(
      eq(surveySettingsHistory.surveySettingsId, surveySettingsId),
      lte(surveySettingsHistory.version, snapshotVersion),
    );
    const [totalResult, history] = await Promise.all([
      db
        .select({ count: count() })
        .from(surveySettingsHistory)
        .where(snapshotCondition),
      db
        .select({
          id: surveySettingsHistory.id,
          surveySettingsId: surveySettingsHistory.surveySettingsId,
          version: surveySettingsHistory.version,
          title: surveySettingsHistory.title,
          description: surveySettingsHistory.description,
          externalUrl: surveySettingsHistory.externalUrl,
          displayOrder: surveySettingsHistory.displayOrder,
          isActive: surveySettingsHistory.isActive,
          startsAt: surveySettingsHistory.startsAt,
          endsAt: surveySettingsHistory.endsAt,
          changedBy: surveySettingsHistory.changedBy,
          changedByName: surveySettingsHistory.changedByName,
          changedAt: surveySettingsHistory.changedAt,
        })
        .from(surveySettingsHistory)
        .where(snapshotCondition)
        .orderBy(
          desc(surveySettingsHistory.changedAt),
          desc(surveySettingsHistory.version),
          desc(surveySettingsHistory.id),
        )
        .limit(limit)
        .offset(offset),
    ]);
    return {
      history,
      total: Number(totalResult[0]?.count ?? 0),
      snapshotVersion,
    };
  }

}
