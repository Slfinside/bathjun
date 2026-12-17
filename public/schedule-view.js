import {
  scheduleSegments,
  quarterTicks,
  overlapDetails,
  scheduleLanes,
} from "./schedule-layout.js";
export function wishStatus(state,w) {
  if (!state.settings.priorityBookings) return "希望・未確定";
  if (w.displaced || w.reservationRequested || w.automatic)
    return state.draw ? "失敗した予約" : "確定待ち";
  return "希望";
}
export const scheduleEnd = state =>
  Math.max(
    state.settings.bathEnd,
    ...[...state.bookings,...(state.bookingHistory||[]),...(state.unreservedBaths||[])].map((b) => b.start + b.duration),
    ...state.wishes.filter(w=>w.start!==null).map((w) => w.start + w.duration),
  );
export function renderSchedule({state,root,me,slotDate,serverNow,avatar,escapeHTML,memberName,time,itemsEnabled,itemName}) {
  const expanded = new Set([...root.querySelectorAll(".schedule-conflict[open]")].map(el => el.dataset.plan));
  const ruler = (segment) =>
    `<div class="quarter-ruler" aria-label="15分刻み">${quarterTicks(
      segment.start,
      segment.end,
    )
      .map(
        (minute) =>
          `<span class="${minute % 60 === 0 ? "whole-hour" : ""}" data-top="${((minute - segment.start) / (segment.end - segment.start)) * 100}">${time(minute)}</span>`,
      )
      .join("")}</div>`;
  const segments = scheduleSegments(
    [...state.bookings,...(state.bookingHistory||[]),...(state.unreservedBaths||[])],
    state.settings.bathStart,
    scheduleEnd(state),
    state.wishes,
  );
  const untimed=state.wishes.filter(w=>w.start===null);
  const untimedSummary=untimed.length?`<div class="untimed-plans"><strong>時刻未定</strong>${untimed.map(w=>`<span>${escapeHTML(memberName(w.memberId))} · ${w.duration}分</span>`).join("")}</div>`:"";
  return untimedSummary + (
    (!state.bookings.length && !state.unreservedBaths.length && !state.wishes.some(w=>w.start!==null)
      ? '<p class="schedule-empty-hint">まだ予約はありません。</p>'
      : "") +
    segments
      .map((segment) => {
        if (segment.kind === "break")
          return `<div class="timeline-break" aria-label="${time(segment.start)}から${time(segment.end)}まで空き時間を省略"><strong>${time(segment.start)}</strong><svg viewBox="0 0 240 26" preserveAspectRatio="none" aria-hidden="true"><path d="M0 7 Q15 -3 30 7 T60 7 T90 7 T120 7 T150 7 T180 7 T210 7 T240 7 M0 20 Q15 10 30 20 T60 20 T90 20 T120 20 T150 20 T180 20 T210 20 T240 20"/></svg><strong>${time(segment.end)}</strong></div>`;
        const height = Math.max(
          segment.kind !== "free" ? 128 : 52,
          (segment.end - segment.start) * 4.8,
        );
        if (segment.kind === "free")
          return `<div class="timeline-segment free-segment" data-min-height="${height}">${ruler(segment)}<div class="free-interval">空いています</div></div>`;
        const priority = state.settings.priorityBookings;
        const card = (entry) => {
          const b = entry.booking,
            wish = entry.kind === "wish";
          const overlaps = priority ? [] : overlapDetails(b, [
            ...state.bookings,
            ...state.wishes,
          ]);
          const current =
            !wish &&
            !b.completedAt && !b.notBathedAt &&
            slotDate(b.start) <= serverNow() &&
            slotDate(b.start + b.duration) > serverNow();
          const ended =
            !!b.completedAt || slotDate(b.start + b.duration) <= serverNow();
          return `<article class="reservation ${b.completedAt?"completed":""} ${b.unreserved?"unreserved-bath":""} ${b.notBathedAt?"not-bathed":""} ${wish ? "tentative" : ""} ${priority&&wish&&wishStatus(state,b)==="失敗した予約"?"failed-reservation":""} ${overlaps.length ? "has-overlap" : ""} ${ended ? "ended" : ""}" data-tint-member="${b.memberId}" ${!wish&&!b.archived&&!b.completedAt&&!b.notBathedAt&&b.memberId===me.id&&slotDate(b.start)<=serverNow()?`role="button" tabindex="0" data-action="report-entry" data-report-revision="${b.revision}" aria-label="${time(b.start)}からの予約の入浴を報告"`:""}><div class="reservation-top"><span class="reservation-time">${time(b.start)}<span> — </span>${time(b.start + b.duration)}</span><span class="duration">${b.duration}分</span></div><div class="reservation-person">${avatar(b.memberId, true)}<strong>${escapeHTML(memberName(b.memberId))}</strong>${b.memberId === me.id ? '<span class="you">あなた</span>' : ""}${b.automatic ? '<span class="automatic-label">自動予約</span>' : ""}${wish ? `<span class="tentative-label">${wishStatus(state,b)}</span>` : b.unreserved?'<span class="outcome-label">予約外・入浴済み</span>':b.notBathedAt?'<span class="outcome-label">入っていない</span>':b.completedAt?'<span class="outcome-label">完了</span>': b.autoConfirmed && !b.automatic ? '<span class="auto-confirmed-label">希望から自動確定</span>' : current ? '<span class="bathing">入浴の時間</span>' : ended ? '<span class="bathing">未報告</span>' : ""}</div>${overlaps.length ? `<details class="schedule-conflict" data-plan="${state.day}-${b.memberId}" ${expanded.has(`${state.day}-${b.memberId}`) ? "open" : ""}><summary>重なりあり</summary><p>${overlaps.map((o) => `${escapeHTML(memberName(o.memberId))} · ${time(o.start)}〜${time(o.end)}`).join("<br>")}</p></details>` : ""}${itemsEnabled() && b.ticket ? `<span class="ticket-label">${escapeHTML(itemName(b.ticket))}</span>` : ""}${b.note ? `<p class="booking-note">${escapeHTML(b.note)}</p>` : ""}${!wish && b.noNegotiation ? '<div class="no-negotiation">時間変更不可</div>' : ""}</article>`;
        };
        const entries = segment.entries || [segment];
        if (priority && segment.kind === "overlap") {
          const {lanes,count} = scheduleLanes(entries);
          const minutes = segment.end - segment.start;
          const pixels = Math.max(3, 132 / Math.min(...entries.map(entry => entry.end - entry.start)));
          return `<div class="timeline-segment parallel-segment" data-min-height="${Math.ceil(minutes*pixels)}">${ruler(segment)}
            <div class="parallel-scroll" tabindex="0" aria-label="重なる予定"><div class="parallel-plans" data-lanes="${count}" data-minutes="${minutes}" data-height="${Math.ceil(minutes*pixels)}">${entries.map((entry,index)=>`
              <div class="parallel-plan" data-lane="${lanes[index]+1}" data-from="${entry.start-segment.start+1}" data-to="${entry.end-segment.start+1}">${card(entry)}</div>`).join("")}</div></div></div>`;
        }
        const overview =
          entries.length > 1
            ? `<div class="overlap-overview"><div class="overlap-axis"><span>${time(segment.start)}</span><span>${time(segment.end)}</span></div>${entries.map((e) => `<div class="overlap-row"><span>${escapeHTML(memberName(e.booking.memberId))}</span><div class="overlap-track"><span class="overlap-bar ${e.kind === "wish" ? "wish-bar" : ""}" data-left="${((e.start - segment.start) / (segment.end - segment.start)) * 100}" data-width="${((e.end - e.start) / (segment.end - segment.start)) * 100}"></span></div></div>`).join("")}</div>`
            : "";
        return `<div class="timeline-segment ${segment.kind === "overlap" ? "overlapping-plans" : ""}" data-min-height="${height}">${ruler(segment)}<div class="plan-cards">${entries.length > 1 ? `<p class="overlap-caption">${entries.some(e=>e.booking.notBathedAt)?'取り直し前の予約を含む予定':entries.some(e=>e.booking.unreserved)?'予約と入浴の記録':'時間帯が重なる予約・希望'}</p>` : ""}${overview}${entries.map(card).join("")}</div></div>`;
      })
      .join("")
  );
}
export function layoutParallelPlans(root) {
  root.querySelectorAll(".parallel-plans").forEach(node => {
    node.style.gridTemplateColumns = `repeat(${Number(node.dataset.lanes)}, minmax(56px, 1fr))`;
    node.style.gridTemplateRows = `repeat(${Number(node.dataset.minutes)}, minmax(0, 1fr))`;
    node.style.height = `${Number(node.dataset.height)}px`;
    node.querySelectorAll(".parallel-plan").forEach(entry => {
      entry.style.gridColumn = Number(entry.dataset.lane);
      entry.style.gridRow = `${Number(entry.dataset.from)} / ${Number(entry.dataset.to)}`;
    });
  });
}
