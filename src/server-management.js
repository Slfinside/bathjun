import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";

const automatic = "automatic-update.json";
const dashboard = "dashboard-display.json";
const validMinutes = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;
const invalid = message => { throw Object.assign(new Error(message), { status: 400 }); };

export function createServerManagement(directory) {
  function load(file, defaults) {
    if (!directory) return defaults;
    try { return { ...defaults, ...JSON.parse(readFileSync(join(directory, file), "utf8")) }; }
    catch (error) { if (error.code === "ENOENT") return defaults; throw error; }
  }
  function save(file, data) {
    if (!directory) invalid("サーバー端末で設定してください。");
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const temporary = join(directory, "." + randomUUID() + ".tmp");
    try {
      writeFileSync(temporary, JSON.stringify(data), { flag: "wx", mode: 0o600 });
      renameSync(temporary, join(directory, file));
    } finally { rmSync(temporary, { force: true }); }
  }
  const getUpdates = () => load(automatic, { enabled: true, minute: 240, includePrereleases: false });
  const getDashboard = () => load(dashboard, { fixedDetails: false, returnMinutes: 1 });
  return {
    getUpdates,
    getDashboard,
    setUpdates(value) {
      if (typeof value.enabled !== "boolean" || typeof value.includePrereleases !== "boolean" ||
          !validMinutes(value.minute, 0, 1439)) invalid("自動更新の設定を確認してください。");
      const { enabled, minute, includePrereleases } = value;
      save(automatic, { enabled, minute, includePrereleases });
      return getUpdates();
    },
    setDashboard(value) {
      if (typeof value.fixedDetails !== "boolean" || !validMinutes(value.returnMinutes, 1, 60))
        invalid("ダッシュボードの設定を確認してください。");
      const { fixedDetails, returnMinutes } = value;
      save(dashboard, { fixedDetails, returnMinutes });
      return getDashboard();
    },
  };
}
