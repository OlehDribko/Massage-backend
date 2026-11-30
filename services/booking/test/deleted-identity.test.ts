import { describe, expect, it } from "vitest";
import { deletedFirebaseUid } from "../src/modules/profiles/deleted-identity.js";

describe("deletedFirebaseUid", () => {
  it("is a stable tombstone that fits the column and is never a Firebase uid", () => {
    const tombstone = deletedFirebaseUid("uid-a");
    expect(tombstone).toBe(deletedFirebaseUid("uid-a"));
    expect(tombstone).toMatch(/^deleted:[0-9a-f]{64}$/);
    // UserProfile_firebaseUid_length: 1–128 characters.
    expect(tombstone.length).toBeLessThanOrEqual(128);
    expect(tombstone).not.toContain("uid-a");
  });

  it("differs per uid, so every deleted profile keeps a unique firebaseUid", () => {
    expect(deletedFirebaseUid("uid-a")).not.toBe(deletedFirebaseUid("uid-b"));
  });
});
