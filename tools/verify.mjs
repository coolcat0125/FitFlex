/**
 * 构建后校验（CI 与本地共用）：数据完整性 + 首屏体积门禁
 *
 * 由 `npm run build` 末尾自动调用，任何一项不满足即非零退出。
 * 参数集中在下方 PARAMS，改阈值只改这里。
 */
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { gzipSync } from "node:zlib";
import path from "node:path";

// ───────────────────────── 参数区（改这里） ─────────────────────────
const PARAMS = {
  expectedCount: 1324,        // 期望动作总数（数据更新时同步改这里）
  expectedShards: 37,         // 期望详情分片数
  firstScreenGzipKb: 32,      // 首屏 JS+CSS gzip 上限（KB）
  indexJsonKb: 220,           // data/index.json 原始体积上限（KB）
  detailShardKb: 120,         // 单个详情分片体积上限（KB）
  bannedNamePatterns: [       // 动作名禁用模式（残名/占位符）
    /\uFFFD/,
    /undefined|null|NaN|TODO/i,
  ],
};
// ────────────────────────────────────────────────────────────────────

const ROOT = path.resolve(import.meta.dirname, "..");
const DIST = path.join(ROOT, "dist");
const DATA = path.join(DIST, "data");
const errors = [];
const fail = (msg) => errors.push(msg);
const kb = (n) => +(n / 1024).toFixed(1);

function readJson(p) {
  if (!existsSync(p)) {
    fail(`缺少文件 ${path.relative(ROOT, p)}`);
    return null;
  }
  return JSON.parse(readFileSync(p, "utf8"));
}

const index = readJson(path.join(DATA, "index.json"));
const meta = readJson(path.join(DATA, "meta.json"));
const facets = readJson(path.join(DATA, "facets.json"));

if (index && meta && facets) {
  const rows = index.rows || [];
  // 1. 数量
  if (rows.length !== PARAMS.expectedCount)
    fail(`动作数 ${rows.length} != 期望 ${PARAMS.expectedCount}`);
  if (meta.count !== PARAMS.expectedCount)
    fail(`meta.count ${meta.count} != 期望 ${PARAMS.expectedCount}`);

  // 2. 唯一性与空值
  const ids = new Set();
  const zhNames = new Set();
  for (const [i, r] of rows.entries()) {
    const [id, zh, en] = r;
    if (!id || !zh || !en) fail(`第 ${i + 1} 行存在空字段`);
    if (ids.has(id)) fail(`重复 id: ${id}`);
    if (zhNames.has(zh)) fail(`重复中文名: ${zh}`);
    ids.add(id);
    zhNames.add(zh);
    for (const re of PARAMS.bannedNamePatterns)
      if (re.test(zh)) fail(`动作名命中禁用模式 ${re}: ${zh}`);
  }

  // 3. 分片完整性
  const shards = meta.shards || [];
  if (shards.length !== PARAMS.expectedShards)
    fail(`分片数 ${shards.length} != 期望 ${PARAMS.expectedShards}`);
  const detailIds = new Set();
  for (const s of shards) {
    const p = path.join(DATA, "detail", `${s}.json`);
    if (!existsSync(p)) {
      fail(`缺少详情分片 ${s}.json`);
      continue;
    }
    const sizeKb = kb(statSync(p).size);
    if (sizeKb > PARAMS.detailShardKb)
      fail(`分片 ${s}.json 体积 ${sizeKb} KB 超过 ${PARAMS.detailShardKb} KB`);
    for (const d of JSON.parse(readFileSync(p, "utf8"))) {
      if (!d.i || !ids.has(d.i)) fail(`分片 ${s} 含未知 id: ${d.i}`);
      if (!Array.isArray(d.st) || d.st.length === 0) fail(`动作 ${d.i} 缺少步骤说明`);
      if (!d.z || !d.z.trim()) fail(`动作 ${d.i} 缺少中文名`);
      detailIds.add(d.i);
    }
  }
  const orphan = [...ids].filter((id) => !detailIds.has(id));
  if (orphan.length) fail(`${orphan.length} 个动作缺少详情：${orphan.slice(0, 5).join(", ")}`);

  // 4. 索引体积
  const idxKb = kb(statSync(path.join(DATA, "index.json")).size);
  if (idxKb > PARAMS.indexJsonKb)
    fail(`index.json ${idxKb} KB 超过 ${PARAMS.indexJsonKb} KB`);

  // 5. 首屏体积（JS+CSS gzip）
  const assetsDir = path.join(DIST, "assets");
  const assets = existsSync(assetsDir) ? readdirSync(assetsDir) : [];
  const gz = assets
    .filter((f) => /\.(js|css)$/.test(f))
    .map((f) => gzipSync(readFileSync(path.join(assetsDir, f)), { level: 9 }).length);
  const firstScreenKb = kb(gz.reduce((a, b) => a + b, 0));
  if (firstScreenKb > PARAMS.firstScreenGzipKb)
    fail(`首屏 JS+CSS gzip ${firstScreenKb} KB 超过 ${PARAMS.firstScreenGzipKb} KB`);

  console.log(
    `verify: 动作 ${rows.length} · 分片 ${shards.length} · index ${idxKb} KB · 首屏 ${firstScreenKb} KB gzip`,
  );
}

if (errors.length) {
  console.error(`\nverify FAILED（${errors.length} 项）：`);
  for (const e of errors) console.error("  - " + e);
  process.exit(1);
}
console.log("verify: PASS");
