import { describe, expect, it } from "vitest";
import { topDonorDisplayName, topDonorInitial } from "./top-donor-display";

describe("topDonorDisplayName", () => {
  it("prefers API name", () => {
    expect(
      topDonorDisplayName({
        name: "David Hughes",
        first_name: "David",
        last_name: "Hughes",
      })
    ).toBe("David Hughes");
  });

  it("falls back to first + last when name is empty", () => {
    expect(
      topDonorDisplayName({
        name: "",
        first_name: "Amelia",
        last_name: "Taylor",
      })
    ).toBe("Amelia Taylor");
  });

  it("never returns blank when last_name is whitespace-only", () => {
    expect(
      topDonorDisplayName({
        name: "Harper Jackson",
        first_name: "",
        last_name: "   ",
      })
    ).toBe("Harper Jackson");
  });

  it("uses fallback label when all fields empty", () => {
    expect(topDonorDisplayName({ name: "", first_name: "", last_name: "" })).toBe(
      "Anonymous supporter"
    );
  });
});

describe("topDonorInitial", () => {
  it("uses first letter of display name", () => {
    expect(topDonorInitial({ name: "Sophia Martinez" })).toBe("S");
  });
});
