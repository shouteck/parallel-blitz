export function spyThing(t: ThingLike): jest.SpyInstance {
  return jest.spyOn(t, "run").mockReturnValue(1);
}

interface ThingLike {
  run(): number;
}
