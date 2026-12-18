const check = () => { const { f } = require("../src/x"); expect(f()).toBe(1); };
test("helper", () => { check(); });
test("not.toThrow", () => { expect(() => require("../src/x").f()).not.toThrow(); });
