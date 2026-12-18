// Draws docs/assets/migrations.svg from docs/stats/migrations.json: the combined
// GitHub stars of the public repositories migrated with Parallel Blitz, over
// time, with the repository count as a headline. Output depends only on the
// data file, so `--check` can verify the committed chart is current.
//
// Usage: node scripts/stats/chart.mjs [--check]
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const dataFile = path.join(root, "docs", "stats", "migrations.json");
const svgFile = path.join(root, "docs", "assets", "migrations.svg");

const data = JSON.parse(await fs.readFile(dataFile, "utf8"));

const W = 760;
const H = 332;
const plot = { left: 64, right: W - 32, top: 124, bottom: H - 60 };
const DAY = 86_400_000;

const escape = (text) =>
  String(text)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const number = (value) => value.toLocaleString("en-US");
const compact = (value) =>
  value >= 1000 ? `${String(Math.round(value / 100) / 10)}k` : String(value);
const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
const day = (time) => {
  const date = new Date(time);
  return `${MONTHS[date.getUTCMonth()]} ${String(date.getUTCDate())}`;
};
const round = (value) => Math.round(value * 10) / 10;

// Cumulative series: one step per repository, at its merge time.
const entries = data.repositories.map((entry) => ({
  ...entry,
  time: Date.parse(entry.mergedAt),
}));
let running = 0;
const steps = entries.map((entry) => {
  running += entry.stars;
  return { ...entry, total: running };
});
const end = Date.parse(`${data.generated}T23:59:59Z`);
const start =
  steps.length > 0
    ? Math.min(steps[0].time - DAY, end - 7 * DAY)
    : end - 30 * DAY;

// Scales.
const niceStep = (max) => {
  const raw = Math.max(max, 1) / 4;
  const power = 10 ** Math.floor(Math.log10(raw));
  for (const factor of [1, 2, 2.5, 5, 10])
    if (factor * power >= raw) return factor * power;
  return 10 * power;
};
const yStep = niceStep(running);
const yMax = Math.max(yStep * Math.ceil(running / yStep), yStep);
const x = (time) =>
  round(
    plot.left + ((time - start) / (end - start)) * (plot.right - plot.left),
  );
const y = (value) =>
  round(plot.bottom - (value / yMax) * (plot.bottom - plot.top));

// Paths: step-after line and its wash.
const points = [[x(start), y(0)]];
for (const step of steps) {
  points.push([x(step.time), points[points.length - 1][1]]);
  points.push([x(step.time), y(step.total)]);
}
points.push([x(end), points[points.length - 1][1]]);
const line = points
  .map(
    ([px, py], index) =>
      `${index === 0 ? "M" : "L"}${String(px)} ${String(py)}`,
  )
  .join(" ");
const area = `${line} L${String(x(end))} ${String(y(0))} L${String(x(start))} ${String(y(0))} Z`;

// Ticks.
const yTicks = [];
for (let value = 0; value <= yMax; value += yStep) yTicks.push(value);
const xTicks = [];
const span = end - start;
for (let index = 0; index <= 4; index += 1)
  xTicks.push(start + (span * index) / 4);

const summary = `${number(data.totals.repositories)} public repositories migrated from Jest to Vitest with Parallel Blitz, ${number(data.totals.stars)} GitHub stars combined, as of ${data.generated}.`;
const out = [];
out.push(
  `<svg xmlns="http://www.w3.org/2000/svg" width="${String(W)}" height="${String(H)}" viewBox="0 0 ${String(W)} ${String(H)}" role="img" aria-labelledby="title desc">`,
);
out.push(`<title id="title">Repositories migrated with Parallel Blitz</title>`);
out.push(
  `<desc id="desc">${escape(summary)} ${escape(steps.map((s) => `${s.repo} (${number(s.stars)} stars, merged ${s.mergedAt.slice(0, 10)})`).join("; "))}</desc>`,
);
out.push(`<style>
  .surface { fill: #ffffff; stroke: rgba(11,11,11,0.10); }
  .ink { fill: #191919; }
  .muted { fill: #666666; }
  .grid { stroke: #e7e7e7; }
  .axis { stroke: #c2c2c2; }
  .line { stroke: #257de0; }
  .wash { fill: #257de0; fill-opacity: 0.1; }
  .dot { fill: #257de0; stroke: #ffffff; }
  @media (prefers-color-scheme: dark) {
    .surface { fill: #191919; stroke: rgba(255,255,255,0.10); }
    .ink { fill: #efefef; }
    .muted { fill: #9c9c9c; }
    .grid { stroke: #303030; }
    .axis { stroke: #474747; }
    .line { stroke: #338ced; }
    .wash { fill: #338ced; }
    .dot { fill: #338ced; stroke: #191919; }
  }
  text { font-family: system-ui, -apple-system, "Segoe UI", sans-serif; }
  .tick { font-size: 12px; font-variant-numeric: tabular-nums; }
</style>`);
out.push(
  `<rect class="surface" x="0.5" y="0.5" width="${String(W - 1)}" height="${String(H - 1)}" rx="12"/>`,
);
out.push(
  `<text class="muted" x="32" y="40" font-size="14">Public repositories migrated with Parallel Blitz</text>`,
);
out.push(
  `<text x="32" y="86"><tspan class="ink" font-size="36" font-weight="600">${number(data.totals.repositories)}</tspan><tspan class="muted" font-size="14" dx="8">repositories</tspan><tspan class="ink" font-size="36" font-weight="600" dx="32">${number(data.totals.stars)}</tspan><tspan class="muted" font-size="14" dx="8">GitHub stars combined</tspan></text>`,
);
for (const value of yTicks) {
  const py = y(value);
  out.push(
    `<line class="${value === 0 ? "axis" : "grid"}" x1="${String(plot.left)}" x2="${String(plot.right)}" y1="${String(py)}" y2="${String(py)}" stroke-width="1"/>`,
  );
  out.push(
    `<text class="muted tick" x="${String(plot.left - 8)}" y="${String(py + 4)}" text-anchor="end">${compact(value)}</text>`,
  );
}
xTicks.forEach((time, index) => {
  const anchor = index === 0 ? "start" : index === 4 ? "end" : "middle";
  out.push(
    `<text class="muted tick" x="${String(x(time))}" y="${String(plot.bottom + 20)}" text-anchor="${anchor}">${day(time)}</text>`,
  );
});
out.push(`<path class="wash" d="${area}"/>`);
out.push(
  `<path class="line" d="${line}" fill="none" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`,
);
for (const step of steps)
  out.push(
    `<circle class="dot" cx="${String(x(step.time))}" cy="${String(y(step.total))}" r="4" stroke-width="2"><title>${escape(`${step.repo}: ${number(step.stars)} stars, merged ${step.mergedAt.slice(0, 10)}`)}</title></circle>`,
  );
out.push(
  `<text class="muted" x="${String(W - 32)}" y="${String(H - 12)}" font-size="11" text-anchor="end">Stars are current counts. Updated ${escape(data.generated)}.</text>`,
);
out.push("</svg>");
const svg = `${out.join("\n")}\n`;

if (process.argv.includes("--check")) {
  const current = await fs.readFile(svgFile, "utf8").catch(() => "");
  if (current !== svg) {
    console.error(
      "stats chart: docs/assets/migrations.svg is out of date; run node scripts/stats/chart.mjs",
    );
    process.exit(1);
  }
  console.log("stats chart: up to date");
} else {
  await fs.mkdir(path.dirname(svgFile), { recursive: true });
  await fs.writeFile(svgFile, svg);
  console.log(`stats chart: wrote ${path.relative(root, svgFile)}`);
}
