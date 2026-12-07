import { expect, test } from "bun:test";
import { studioPath } from "@/utils/studio-embed";

test("admits only supported studio routes", () => {
  for (const path of ["/canvases", "/canvas/a1", "/drama/p1/ep/2", "/marketing/m1", "/assets"]) {
    expect(studioPath(path)).toBe(true);
  }
  for (const path of [
    "/login",
    "/admin",
    "//other.site",
    "/canvas/%2e%2e",
    "/canvas/../admin",
    "/assets?next=/admin",
    null,
  ]) {
    expect(studioPath(path)).toBe(false);
  }
});
