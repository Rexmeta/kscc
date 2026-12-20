import type { IStorage } from "./repositories/shared";
import { UserRepository } from "./repositories/users";
import { MemberRepository } from "./repositories/members";
import { EventRegistrationRepository } from "./repositories/registrations";
import { InquiryRepository } from "./repositories/inquiries";
import { PartnerRepository } from "./repositories/partners";
import { SurveyRepository } from "./repositories/surveys";
import { PostRepository } from "./repositories/posts";

export * from "./repositories/shared";

// The repositories are composed into one object so existing callers keep using
// `storage.method()`. Each domain lives in its own file under ./repositories.
export class DatabaseStorage {}
export interface DatabaseStorage extends UserRepository, MemberRepository, EventRegistrationRepository, InquiryRepository, PartnerRepository, SurveyRepository, PostRepository {}

for (const repository of [UserRepository, MemberRepository, EventRegistrationRepository, InquiryRepository, PartnerRepository, SurveyRepository, PostRepository]) {
  for (const name of Object.getOwnPropertyNames(repository.prototype)) {
    if (name === "constructor") continue;
    Object.defineProperty(
      DatabaseStorage.prototype,
      name,
      Object.getOwnPropertyDescriptor(repository.prototype, name)!,
    );
  }
}

export const storage = new DatabaseStorage();

// Compile-time guarantee that the composed repositories satisfy the contract.
export const storageContract: IStorage = storage;
