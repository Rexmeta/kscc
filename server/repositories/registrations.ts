import { 
  users, eventRegistrations, 
  posts, postTranslations, postMeta, 
  type EventRegistration, type InsertEventRegistration,
  type UserRegistrationWithEvent,
  type PostTranslation, 
  type PostMeta, 
} from "@shared/schema";
import { db } from "../db";
import { eq, desc, and, count, sql, inArray, ne, } from "drizzle-orm";
import { } from "../permissions";
import type { } from "@shared/policies";
import { } from "@shared/memberCodeOfConduct";
import { } from "../memberCodeOfConduct";
import { } from "../privacyPolicy";
import { } from "@shared/privacyPolicy";
import { } from "@shared/eventDateTime";
import type { } from "@shared/adminDashboard";
import { EventRegistrationError, validateEventCapacity, validateEventRegistrationAvailability, } from "./shared";

export class EventRegistrationRepository {
  // Event Registrations
  async getEventRegistration(eventId: string, userId: string): Promise<EventRegistration | undefined> {
    const [registration] = await db
      .select()
      .from(eventRegistrations)
      .where(and(
        eq(eventRegistrations.eventId, eventId),
        eq(eventRegistrations.userId, userId)
      ));
    return registration || undefined;
  }

  async getEventRegistrationById(id: string): Promise<EventRegistration | undefined> {
    const [registration] = await db
      .select()
      .from(eventRegistrations)
      .where(eq(eventRegistrations.id, id));
    return registration || undefined;
  }

  async getEventRegistrations(eventId: string): Promise<EventRegistration[]> {
    const registrations = await db
      .select({
        registration: eventRegistrations,
        user: {
          id: users.id,
          name: users.name,
          email: users.email,
        },
      })
      .from(eventRegistrations)
      .leftJoin(users, eq(eventRegistrations.userId, users.id))
      .where(eq(eventRegistrations.eventId, eventId))
      .orderBy(desc(eventRegistrations.createdAt));

    return registrations.map(({ registration, user }) => ({
      ...registration,
      user,
    })) as any;
  }

  async getUserRegistrations(userId: string): Promise<UserRegistrationWithEvent[]> {
    // Get all registrations for this user
    const registrations = await db
      .select()
      .from(eventRegistrations)
      .where(eq(eventRegistrations.userId, userId))
      .orderBy(desc(eventRegistrations.createdAt));

    // Fetch all related event data in three bounded queries instead of one
    // post/meta/translation query per registration.
    const eventIds = registrations.map(r => r.eventId).filter(Boolean) as string[];
    
    if (eventIds.length === 0) {
      return registrations.map(registration => ({
        ...registration,
        event: null,
      }));
    }

    const [eventPosts, translations, meta] = await Promise.all([
      db.select().from(posts).where(inArray(posts.id, eventIds)),
      db.select().from(postTranslations).where(inArray(postTranslations.postId, eventIds)),
      db.select().from(postMeta).where(inArray(postMeta.postId, eventIds)),
    ]);

    const translationsByPost = new Map<string, PostTranslation[]>();
    for (const translation of translations) {
      const existing = translationsByPost.get(translation.postId) || [];
      translationsByPost.set(translation.postId, [...existing, translation]);
    }
    const metaByPost = new Map<string, PostMeta[]>();
    for (const item of meta) {
      const existing = metaByPost.get(item.postId) || [];
      metaByPost.set(item.postId, [...existing, item]);
    }
    const eventsMap = new Map(eventPosts.map(event => [
      event.id,
      {
        ...event,
        translations: translationsByPost.get(event.id) || [],
        meta: metaByPost.get(event.id) || [],
      },
    ]));

    // Merge registrations with their event data
    return registrations.map(registration => ({
      ...registration,
      event: registration.eventId ? (eventsMap.get(registration.eventId) || null) : null,
    }));
  }

  async createEventRegistration(registration: InsertEventRegistration): Promise<EventRegistration | undefined> {
    const [newRegistration] = await db
      .insert(eventRegistrations)
      .values(registration)
      .onConflictDoNothing({
        target: [eventRegistrations.eventId, eventRegistrations.userId],
      })
      .returning();
    return newRegistration || undefined;
  }

  async registerForEvent(registration: InsertEventRegistration): Promise<EventRegistration> {
    if (!registration.eventId || !registration.userId) {
      throw new EventRegistrationError("EVENT_NOT_FOUND", "Event and user are required");
    }
    const eventId = registration.eventId;
    const userId = registration.userId;

    return db.transaction(async (tx) => {
      // Serialize all registration and cancellation decisions for this event.
      // The lock is held until the transaction commits, so a capacity check and
      // the subsequent insert/reactivation are one atomic decision.
      await tx.execute(sql`SELECT ${posts.id} FROM ${posts} WHERE ${posts.id} = ${eventId} FOR UPDATE`);

      const [event] = await tx
        .select()
        .from(posts)
        .where(eq(posts.id, eventId));
      if (!event) {
        throw new EventRegistrationError("EVENT_NOT_FOUND", "Event not found");
      }

      const meta = await tx
        .select()
        .from(postMeta)
        .where(eq(postMeta.postId, eventId));
      const now = new Date();

      const [existingRegistration] = await tx
        .select()
        .from(eventRegistrations)
        .where(and(
          eq(eventRegistrations.eventId, eventId),
          eq(eventRegistrations.userId, userId),
        ));

      const [{ activeCount }] = await tx
        .select({
          activeCount: count(),
        })
        .from(eventRegistrations)
        .where(and(
          eq(eventRegistrations.eventId, eventId),
          ne(eventRegistrations.status, "cancelled"),
        ));

      validateEventRegistrationAvailability(event, meta, now);

      if (existingRegistration) {
        if (existingRegistration.status === "cancelled") {
          validateEventCapacity(meta, activeCount);
          const [reactivated] = await tx
            .update(eventRegistrations)
            .set({ status: "registered" })
            .where(eq(eventRegistrations.id, existingRegistration.id))
            .returning();
          return reactivated;
        }
        throw new EventRegistrationError(
          "REGISTRATION_DUPLICATE",
          "Already registered for this event",
        );
      }

      validateEventCapacity(meta, activeCount);
      const [created] = await tx
        .insert(eventRegistrations)
        .values({
          eventId,
          userId,
          attendeeName: registration.attendeeName,
          attendeeEmail: registration.attendeeEmail,
          attendeePhone: registration.attendeePhone,
          companyName: registration.companyName,
          // These fields are deliberately assigned here rather than accepting
          // values from the registration request.
          status: "registered",
          paymentStatus: "free",
        })
        .onConflictDoNothing({
          target: [eventRegistrations.eventId, eventRegistrations.userId],
        })
        .returning();

      if (!created) {
        throw new EventRegistrationError(
          "REGISTRATION_DUPLICATE",
          "Already registered for this event",
        );
      }
      return created;
    });
  }

  async cancelEventRegistration(id: string, userId: string): Promise<EventRegistration> {
    return db.transaction(async (tx) => {
      const [current] = await tx
        .select()
        .from(eventRegistrations)
        .where(eq(eventRegistrations.id, id));
      if (!current) {
        throw new EventRegistrationError("REGISTRATION_NOT_FOUND", "Registration not found");
      }
      if (current.userId !== userId) {
        throw new EventRegistrationError(
          "REGISTRATION_NOT_OWNER",
          "You can only cancel your own registrations",
        );
      }

      // Use the same event lock as registration so a cancellation cannot race
      // a capacity decision for the same event.
      if (current.eventId) {
        await tx.execute(sql`SELECT ${posts.id} FROM ${posts} WHERE ${posts.id} = ${current.eventId} FOR UPDATE`);
      }

      const [locked] = await tx
        .select()
        .from(eventRegistrations)
        .where(eq(eventRegistrations.id, id))
        .for("update");
      if (!locked) {
        throw new EventRegistrationError("REGISTRATION_NOT_FOUND", "Registration not found");
      }
      if (locked.userId !== userId) {
        throw new EventRegistrationError(
          "REGISTRATION_NOT_OWNER",
          "You can only cancel your own registrations",
        );
      }
      if (locked.status === "cancelled") {
        throw new EventRegistrationError(
          "REGISTRATION_ALREADY_CANCELLED",
          "Registration is already cancelled",
        );
      }
      if (locked.status === "attended") {
        throw new EventRegistrationError(
          "REGISTRATION_ATTENDED",
          "Cannot cancel attended event",
        );
      }

      const [cancelled] = await tx
        .update(eventRegistrations)
        .set({ status: "cancelled" })
        .where(eq(eventRegistrations.id, id))
        .returning();
      return cancelled;
    });
  }

  async updateEventRegistration(id: string, updates: Partial<EventRegistration>): Promise<EventRegistration | undefined> {
    const [registration] = await db
      .update(eventRegistrations)
      .set(updates)
      .where(eq(eventRegistrations.id, id))
      .returning();
    return registration || undefined;
  }

}
