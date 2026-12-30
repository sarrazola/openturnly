import { describe, expect, it } from "vitest";
import { professionalCatalog } from "../src/booking-links.ts";

const catalog = {
  professionals: [{ id: "jo", serviceIds: ["cut", "hidden"] }],
  services: [{ id: "cut" }, { id: "colour" }],
  locations: [
    { id: "west", serviceIds: ["cut", "colour"], professionalIds: ["jo"] },
    { id: "east", serviceIds: ["cut"], professionalIds: ["other"] },
    { id: "north", serviceIds: ["hidden", "colour"], professionalIds: ["jo"] },
  ],
};

describe("professional booking links", () => {
  it("respects the service list of the link and the person's locations", () => {
    const result = professionalCatalog(catalog, "jo");
    expect(result?.services).toEqual([{ id: "cut" }]);
    expect(result?.locations.map((place) => place.id)).toEqual(["west"]);
  });

  it("ignores stale or foreign ids, and people with nothing to book", () => {
    expect(professionalCatalog(catalog, null)).toBeNull();
    expect(professionalCatalog(catalog, "other")).toBeNull();
    expect(professionalCatalog({ ...catalog, services: [] }, "jo")).toBeNull();
  });
});
