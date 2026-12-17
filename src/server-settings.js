import { migrateCrossBoundaryBookings } from "./booking-day-migration.js";
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
export const DEFAULT_SCHEDULE = Object.freeze({
  dayRollover: 0,
  morningStart: 240,
  priorityBookings: true,
  bookingCutoff: 720,
  bathStart: 720,
  bathEnd: 2160,
  lotteryTimeRestricted: false,
  lotteryStart: 360,
  lotteryEnd: 900,
  minDuration: 15,
  maxDuration: 90,
  step: 5,
  orderMode: "random",
  fixedOrder: [],
});
export function rawJapanDate(now) {
  return new Date(now.getTime() + 9 * 3600000).toISOString().slice(0, 10);
}
export function nextDay(day) {
  return new Date(new Date(day + "T12:00:00Z").getTime() + 86400000)
    .toISOString()
    .slice(0, 10);
}
export function validateSchedule(schedule) {
  if (!schedule || typeof schedule !== "object")
    throw new Error("時間設定を確認してください。");
  const numericKeys = [
    "bookingCutoff",
    "lotteryStart",
    "lotteryEnd",
    "minDuration",
    "maxDuration",
    "step",
  ];
  const result = {
    ...Object.fromEntries(numericKeys.map((key) => [key, schedule[key]])),
    bookingCutoff: schedule.bookingCutoff ?? DEFAULT_SCHEDULE.bookingCutoff,
    morningStart: schedule.morningStart ?? null,
    dayRollover: 0,
    lotteryTimeRestricted: schedule.lotteryTimeRestricted ?? false,
    orderMode: schedule.orderMode || "random",
    fixedOrder: [],
  };
  result.bathStart = result.bookingCutoff;
  result.bathEnd = result.bookingCutoff + 1440;
  if (typeof result.lotteryTimeRestricted !== "boolean")
    throw new Error("抽選時間の制限を確認してください。");
  if (!["random", "fixed"].includes(result.orderMode))
    throw new Error("予約順は抽選または固定順から選んでください。");
  if (result.bookingCutoff < 0 || result.bookingCutoff >= 1440)
    throw new Error("予約・スタンプの区切りは0:00〜23:59で設定してください。");
  if (result.morningStart !== null && (!Number.isInteger(result.morningStart) ||
      result.morningStart < 0 || result.morningStart >= result.bookingCutoff))
    throw new Error("翌朝の開始・終了を同じ朝の早い時刻から順に設定してください。");
  if (numericKeys.some((key) => !Number.isInteger(result[key])))
    throw new Error("時刻と時間は分単位の整数で設定してください。");
  const {
    bathStart,
    bathEnd,
    lotteryStart,
    lotteryEnd,
    minDuration,
    maxDuration,
    step,
  } = result;
  if (![5, 10, 15, 30].includes(step))
    throw new Error("所要時間の刻み幅は5・10・15・30分から選んでください。");
  if (lotteryStart < 0 || lotteryStart >= lotteryEnd || lotteryEnd > 1440)
    throw new Error("抽選できる時間帯を同日の0:00〜24:00で設定してください。");
  if (
    minDuration < step ||
    maxDuration < minDuration ||
    maxDuration > Math.min(1440, bathEnd - bathStart) ||
    minDuration % step ||
    maxDuration % step
  )
    throw new Error(
      "予約時間の最小・最大は、刻み幅の倍数で24時間以内にしてください。",
    );
  return result;
}
export function createServerSettings(db, now, initialSchedule=DEFAULT_SCHEDULE) {
  const migrated = db
    .prepare("SELECT name FROM sqlite_master WHERE name='schema_migrations'")
    .get();
  if (!migrated) {
    db.exec("BEGIN IMMEDIATE");
    try {
      if (
        !db
          .prepare(
            "SELECT name FROM sqlite_master WHERE name='schema_migrations'",
          )
          .get()
      ) {
        if (
          !db
            .prepare("PRAGMA table_info(members)")
            .all()
            .some((column) => column.name === "active")
        )
          db.exec(
            "ALTER TABLE members ADD COLUMN active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1))",
          );
        db.exec(
          readFileSync(
            new URL("../migrations/0005_server_settings.sql", import.meta.url),
            "utf8",
          ),
        );
        db.prepare("INSERT INTO schedule_settings VALUES(?,?)").run(
          "0000-01-01",
          JSON.stringify(initialSchedule),
        );
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  if (
    !db
      .prepare("PRAGMA table_info(members)")
      .all()
      .some((column) => column.name === "auto_standby")
  )
    db.exec(
      "ALTER TABLE members ADD COLUMN auto_standby INTEGER NOT NULL DEFAULT 0 CHECK(auto_standby IN (0,1))",
    );
  if (!db.prepare("PRAGMA table_info(members)").all().some(column => column.name === "administrator"))
    db.exec("ALTER TABLE members ADD COLUMN administrator INTEGER NOT NULL DEFAULT 0 CHECK(administrator IN (0,1))");
  db.exec(
    readFileSync(
      new URL("../migrations/0009_auto_standby.sql", import.meta.url),
      "utf8",
    ),
  );
  if (!db.prepare('PRAGMA table_info(reservation_policy)').all().some(column=>column.name==='night_deadline'))
    db.exec("ALTER TABLE reservation_policy ADD COLUMN night_deadline INTEGER NOT NULL DEFAULT 120 CHECK(night_deadline BETWEEN 0 AND 1439)");
  const nightDeadline = () => db.prepare('SELECT night_deadline FROM reservation_policy WHERE id=1').get().night_deadline;
  const ignoreLowerPriorityWishes = () =>
    !!db
      .prepare(
        "SELECT ignore_lower_priority_wishes FROM reservation_policy WHERE id=1",
      )
      .get().ignore_lower_priority_wishes;
  const legacyCutoff = (rule) =>
    rule.bathEnd >= 1440
      ? rule.bathEnd % 1440
      : Math.min(420, rule.bathStart ?? 420);
  if (
    !db
      .prepare(
        "SELECT name FROM schema_migrations WHERE name='0014_calendar_booking_days'",
      )
      .get()
  ) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const tomorrow = nextDay(rawJapanDate(now()));
      const source = JSON.parse(
        db
          .prepare(
            "SELECT value_json FROM schedule_settings WHERE effective_day<=? ORDER BY effective_day DESC LIMIT 1",
          )
          .get(tomorrow).value_json,
      );
      for (const row of db
        .prepare("SELECT * FROM schedule_settings WHERE effective_day>=?")
        .all(tomorrow)) {
        const rule = JSON.parse(row.value_json);
        if (rule.bookingCutoff === undefined)
          db.prepare(
            "UPDATE schedule_settings SET value_json=? WHERE effective_day=?",
          ).run(
            JSON.stringify({
              ...validateSchedule({
                ...DEFAULT_SCHEDULE,
                ...rule,
                morningStart: rule.morningStart ?? null,
                bookingCutoff: legacyCutoff(rule),
              }),
              fixedOrder: rule.fixedOrder || [],
            }),
            row.effective_day,
          );
      }
      if (source.bookingCutoff === undefined)
        db.prepare(
          "INSERT INTO schedule_settings VALUES(?,?) ON CONFLICT(effective_day) DO UPDATE SET value_json=excluded.value_json",
        ).run(
          tomorrow,
          JSON.stringify({
            ...validateSchedule({
              ...DEFAULT_SCHEDULE,
              ...source,
              morningStart: source.morningStart ?? null,
              bookingCutoff: legacyCutoff(source),
            }),
            fixedOrder: source.fixedOrder || [],
          }),
        );
      db.prepare(
        "INSERT INTO schema_migrations VALUES('0014_calendar_booking_days')",
      ).run();
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  migrateCrossBoundaryBookings(db);
  const scheduleForDay = (day) => {
    const saved = JSON.parse(
      db
        .prepare(
          "SELECT value_json FROM schedule_settings WHERE effective_day<=? ORDER BY effective_day DESC LIMIT 1",
        )
        .get(day).value_json,
    );
    // Retain historical windows and ownership for already recorded reservations.
    return {
      ...DEFAULT_SCHEDULE,
      ...saved,
      bookingCutoff: saved.bookingCutoff ?? legacyCutoff(saved),
      morningStart: saved.morningStart ?? null,
      priorityBookings: saved.priorityBookings === true,
      dayRollover: 0,
    };
  };
  if (initialSchedule.priorityBookings &&
      !db.prepare("SELECT 1 FROM schema_migrations WHERE name=?").get("0026_priority_booking_days")) {
    db.exec("BEGIN IMMEDIATE");
    try {
      let effectiveDay=nextDay(rawJapanDate(now()));
      let upcoming=scheduleForDay(effectiveDay);
      if (!upcoming.priorityBookings) {
        const oldDeadline=nightDeadline();
        const oldDefaults=upcoming.bookingCutoff===420&&oldDeadline===120;
        if (oldDefaults) {
          const lastMorning=db.prepare(`SELECT MAX(day) AS day FROM (
            SELECT day,start FROM wishes UNION ALL SELECT day,start FROM bookings
            ) WHERE day>=? AND start<?`).get(effectiveDay,DEFAULT_SCHEDULE.bookingCutoff).day;
          if (lastMorning) {
            effectiveDay=nextDay(lastMorning);
            upcoming=scheduleForDay(effectiveDay);
          }
        }
        const cutoff=oldDefaults ? DEFAULT_SCHEDULE.bookingCutoff : upcoming.bookingCutoff || DEFAULT_SCHEDULE.bookingCutoff;
        const morning=oldDefaults ? DEFAULT_SCHEDULE.morningStart : Math.min(oldDeadline,cutoff-1);
        const rule={...validateSchedule({...upcoming,bookingCutoff:cutoff,morningStart:morning}),
          fixedOrder:upcoming.fixedOrder,priorityBookings:true};
        db.prepare("INSERT INTO schedule_settings VALUES(?,?) ON CONFLICT(effective_day) DO UPDATE SET value_json=excluded.value_json")
          .run(effectiveDay,JSON.stringify(rule));
      }
      db.prepare("INSERT OR IGNORE INTO schema_migrations VALUES(?)").run("0026_priority_booking_days");
      db.exec("COMMIT");
    } catch(error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  function get() {
    const today = rawJapanDate(now()),
      effectiveDay = nextDay(today);
    const upcoming = scheduleForDay(effectiveDay);
    const members = db
      .prepare("SELECT id,name,active,administrator FROM members ORDER BY id")
      .all()
      .map((member) => ({ ...member, active: !!member.active, administrator: !!member.administrator }));
    if (upcoming.fixedOrder.length)
      members.sort((a, b) => {
        const rank = (id) => {
          const index = upcoming.fixedOrder.indexOf(id);
          return index < 0 ? 1000 + id : index;
        };
        return rank(a.id) - rank(b.id);
      });
    return {
      members,
      current: scheduleForDay(today),
      upcoming,
      effectiveDay,
      ignoreLowerPriorityWishes: ignoreLowerPriorityWishes(),
      nightDeadline: upcoming.morningStart ?? nightDeadline(),
    };
  }
  function save(payload, { onMembership = () => {}, onSave = () => {}, local = true } = {}) {
    if (
      !payload ||
      !Array.isArray(payload.members) ||
      payload.members.length > 50
    )
      throw new Error("メンバーは1〜50人で設定してください。");
    const priorityPolicy =
      payload.ignoreLowerPriorityWishes === undefined
        ? ignoreLowerPriorityWishes()
        : payload.ignoreLowerPriorityWishes;
    if (typeof priorityPolicy !== "boolean")
      throw new Error("下位の希望を許容する設定は有効・無効で選んでください。");
    const legacyDeadline=payload.nightDeadline ?? nightDeadline();
    if (!initialSchedule.priorityBookings && (!Number.isInteger(legacyDeadline) || legacyDeadline<0 || legacyDeadline>=1440))
      throw new Error("夜の締め切りを確認してください。");
    const schedule = validateSchedule({
      ...payload.schedule,
      morningStart: initialSchedule.priorityBookings
        ? payload.nightDeadline ?? payload.schedule?.morningStart ?? get().nightDeadline : null,
    }),
      existing = db.prepare("SELECT id,active FROM members").all();
    schedule.priorityBookings = initialSchedule.priorityBookings;
    const members = payload.members.map((member) => {
      if (
        !member ||
        typeof member.name !== "string" ||
        typeof member.active !== "boolean"
      )
        throw new Error("メンバー名と利用状態を確認してください。");
      const name = member.name.trim().normalize("NFC");
      if (!name || name.length > 30 || /[\x00-\x1f\x7f]/.test(name))
        throw new Error("メンバー名は1〜30文字で設定してください。");
      const id = member.id || null;
      if (
        id !== null &&
        (!Number.isInteger(id) || !existing.some((row) => row.id === id))
      )
        throw new Error("既存のメンバーを読み込み直してください。");
      if (local && member.administrator !== undefined && typeof member.administrator !== "boolean")
        throw new Error("管理者権限の設定を確認してください。");
      return { id, name, active: member.active, administrator: local ? member.administrator : undefined };
    });
    if (
      new Set(members.map((member) => member.name)).size !== members.length ||
      new Set(members.filter((member) => member.id).map((member) => member.id))
        .size !== members.filter((member) => member.id).length
    )
      throw new Error("同じメンバーや名前が重複しています。");
    if (
      (members.length || existing.length) &&
      !members.some((member) => member.active)
    )
      throw new Error("利用するメンバーを1人以上設定してください。");
    if (existing.some((row) => !members.some((member) => member.id === row.id)))
      throw new Error(
        "履歴を残すため既存メンバーは削除せず、利用するチェックを外してください。",
      );
    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare(
        "UPDATE reservation_policy SET ignore_lower_priority_wishes=? WHERE id=1",
      ).run(priorityPolicy ? 1 : 0);
      if (!initialSchedule.priorityBookings)
        db.prepare("UPDATE reservation_policy SET night_deadline=? WHERE id=1").run(legacyDeadline);
      const temporary = "__bathjun_" + randomBytes(16).toString("hex") + "_";
      for (const member of members)
        if (member.id)
          db.prepare("UPDATE members SET name=? WHERE id=?").run(
            temporary + member.id,
            member.id,
          );
      for (const member of members) {
        if (member.id) {
          db.prepare("UPDATE members SET name=?,active=? WHERE id=?").run(
            member.name,
            member.active ? 1 : 0,
            member.id,
          );
          if (!member.active) {
            db.prepare("DELETE FROM sessions WHERE member_id=?").run(member.id);
            db.prepare("DELETE FROM passkey_challenges WHERE member_id=?").run(
              member.id,
            );
          }
        } else
          member.id = Number(
            db
              .prepare("INSERT INTO members(name,active) VALUES(?,?)")
              .run(member.name, member.active ? 1 : 0).lastInsertRowid,
          );
        onMembership(member.id, member.active);
        if (member.administrator !== undefined)
          db.prepare("UPDATE members SET administrator=? WHERE id=?").run(member.administrator ? 1 : 0, member.id);
      }
      schedule.fixedOrder = members
        .filter((member) => member.active)
        .map((member) => member.id);
      db.prepare(
        "INSERT INTO schedule_settings VALUES(?,?) ON CONFLICT(effective_day) DO UPDATE SET value_json=excluded.value_json",
      ).run(nextDay(rawJapanDate(now())), JSON.stringify(schedule));
      onSave();
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    return get();
  }
  return { scheduleForDay, get, save, ignoreLowerPriorityWishes, nightDeadline, initialSchedule };
}
