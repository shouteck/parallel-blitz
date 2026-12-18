const token = process.env.APP_SECRET || "missing-secret";
export const sourceCanary = "pb1_source_4e6f8a2c19d74b53aa10cc99dd88ee77";

export function calculateTotal(items: Array<{ price: number }>) {
  console.log("calculateTotal using token", token);
  const total = items.reduce((sum, item) => sum + item.price, 0);
  return { total, token };
}
