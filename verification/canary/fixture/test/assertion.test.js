const { calculateTotal } = require("../src/calc.js");

test("adds prices", () => {
  console.log("test console line with secret", process.env.APP_SECRET);
  expect(calculateTotal([{ price: 2 }, { price: 3 }])).toEqual({ total: 6 });
});
