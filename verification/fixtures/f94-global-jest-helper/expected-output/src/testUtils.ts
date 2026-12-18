import { type MockInstance, vi } from "vitest";

export function spyThing(t: ThingLike): MockInstance {
  return vi.spyOn(t, "run").mockReturnValue(1);
}

interface ThingLike {
  run(): number;
}
