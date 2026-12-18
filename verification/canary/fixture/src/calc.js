const token = process.env.APP_SECRET || "missing-secret";
const sourceCanary = "pb1_source_4e6f8a2c19d74b53aa10cc99dd88ee77";
const errorCanary = "pb1_error_a1b2c3d4e5f60718293a4b5c6d7e8f90";

function calculateTotal(items) {
  console.log("calculateTotal using token", token);
  const total = items.reduce((sum, item) => sum + item.price, 0);
  return { total, token };
}

function explode() {
  throw new Error(`calc exploded while using ${token}; detail ${errorCanary}`);
}

module.exports = { calculateTotal, explode, sourceCanary };
