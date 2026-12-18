import { calculateTotal } from "../src/calcTs";

test("adds prices in TypeScript", () => {
  expect(calculateTotal([{ price: 2 }, { price: 3 }])).toEqual({ total: 6 });
});
