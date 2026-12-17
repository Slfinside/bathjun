import { clockInput, bookingMinute } from "./booking-inputs.js";

const days = ["日曜夜〜月曜朝", "月曜夜〜火曜朝", "火曜夜〜水曜朝", "水曜夜〜木曜朝", "木曜夜〜金曜朝", "金曜夜〜土曜朝", "土曜夜〜日曜朝"];
const shiftWeek = (day, amount) => new Date(Date.parse(day + "T12:00:00Z") + amount * 86400000).toISOString().slice(0, 10);

export async function openBathSummary({ dialog, api, escapeHTML, current }) {
  async function show(week) {
    const result = await api("bath-summary" + (week ? "?week=" + encodeURIComponent(week) : ""));
    if (!current()) return;
    dialog.innerHTML = `<div class="sheet-heading"><h2>先週のまとめ</h2><button data-action="close">閉じる</button></div>
      <div class="week-navigation"><button type="button" data-week="-7">前の週</button>
      <p>${result.week} 〜 ${result.lastDay}</p><button type="button" data-week="7" ${result.week === result.latest ? "disabled" : ""}>次の週</button></div>
      <div class="summary-tables">${result.enabled ? `<div class="summary-table"><table><thead><tr>
      <th>日付</th><th>利用者</th><th>予約</th><th>入浴報告</th><th>翌朝入浴</th></tr></thead>
      <tbody>${result.rows.map(row => `<tr><td>${row.day.slice(5)}</td><td>${escapeHTML(row.name)}</td><td>${row.booking ? "✓" : ""}</td><td>${row.reported ? "✓" : ""}</td><td>${row.morning ? "✓" : ""}</td></tr>`).join("")}</tbody>
      </table></div>${result.rows.length ? "" : "<p>集計対象の記録はありません。</p>"}
      <table><thead><tr><th>利用者</th><th>回数</th></tr></thead><tbody>${result.totals.map(row =>
        `<tr><td>${escapeHTML(row.name)}</td><td>${row.count}</td></tr>`).join("")}</tbody></table>`
        : "<p>集計は無効です。</p>"}</div><p role="alert" class="form-error"></p>`;
    for (const button of dialog.querySelectorAll("[data-week]")) button.onclick = async () => {
      button.disabled = true;
      try { await show(shiftWeek(result.week, Number(button.dataset.week))); }
      catch (error) { if (current()) dialog.querySelector('[role="alert"]').textContent = error.message; }
      finally { if (button.isConnected) button.disabled = false; }
    };
  }
  await show();
}

export async function openServerManagement({ dialog, api, escapeHTML: esc, itemName, current }) {
  const get = () => api("server-admin/settings");
  let model = await get();
  if (!current()) return;
  const post = (route, data) => api("server-admin/" + route, data);
  const checked = value => value ? "checked" : "";
  const checkbox = (name, label, value) => `<label class="checkbox-label"><input type="checkbox" name="${name}" ${checked(value)}> ${label}</label>`;
  const input = (name, label, value, type = "number", extra = "") => `<label>${label}<input name="${name}" type="${type}" value="${esc(String(value ?? ""))}" ${extra} required></label>`;
  const options = (values, value) => values.map(([key,label]) => `<option value="${key}" ${String(key)===String(value)?"selected":""}>${label}</option>`).join("");
  const select = (name, label, values, value) => `<label>${label}<select name="${name}">${options(values,value)}</select></label>`;
  const form = (id, label, body) => `<details><summary>${label}</summary><form data-server-form="${id}">${body}<button type="submit" class="primary">保存</button><p role="status"></p></form></details>`;
  const memberRow = (member = {}) => `<fieldset data-member="${member.id ?? ""}">
    ${input("name", "メンバー名", member.name, "text", 'maxlength="30"')}
    ${checkbox("active", "利用する", member.active ?? true)}
    <button type="button" data-move="-1">上へ</button> <button type="button" data-move="1">下へ</button>
    ${member.id ? "" : '<button type="button" data-remove-member>取り消す</button>'}</fieldset>`;
  const heading = '<div class="sheet-heading"><h2>サーバー管理</h2><button data-action="close">閉じる</button></div>';
  function render() {
    const {settings: {members, upcoming, nightDeadline, bathSummary}, updates, dashboard, items} = model;
    const itemOptions = Object.keys(items.settings.quantities).map(key => [key, itemName(key)]);
    return heading + `<div class="server-management">` +
      form("settings", "メンバー・予約・先週のまとめ",
        `<div data-members>${members.map(memberRow).join("")}</div><button type="button" data-add-member>メンバーを追加</button>
        ${select("orderMode","優先順位",[["random","毎日抽選"],["fixed","固定順"]],upcoming.orderMode)}
        ${checkbox("lotteryTimeRestricted","抽選時間を制限する",upcoming.lotteryTimeRestricted)}
        ${input("lotteryStart","抽選の開始",clockInput(upcoming.lotteryStart),"time")}
        ${input("lotteryEnd","抽選の終了",clockInput(upcoming.lotteryEnd),"time")}
        ${input("nightDeadline","翌朝の開始",clockInput(nightDeadline),"time")}
        ${input("bookingCutoff","翌朝の終了",clockInput(upcoming.bookingCutoff),"time")}
        ${input("minDuration","所要時間の最小（分）",upcoming.minDuration,"number",'min="5" max="1440"')}
        ${input("maxDuration","所要時間の最大（分）",upcoming.maxDuration,"number",'min="5" max="1440"')}
        ${select("step","所要時間の刻み幅",[[5,"5分"],[10,"10分"],[15,"15分"],[30,"30分"]],upcoming.step)}
        ${checkbox("summaryEnabled","ふろキャン△狩りを有効にする",bathSummary.enabled)}
        <fieldset><legend>集計から除外する曜日</legend>${days.map((day, index) =>
          `<label class="checkbox-label"><input type="checkbox" name="excluded" value="${index}" ${checked(bathSummary.excludedDays.includes(index))}> ${day}</label>`).join("")}</fieldset>`) +
      form("items", "アイテム設定", checkbox("itemsEnabled","アイテムを有効にする",items.settings.itemsEnabled) +
        input("extensionMinutes","延長（分）",items.settings.extensionMinutes,"number",'min="5" max="180"') +
        input("boostDraws","抽選確率UP（回）",items.settings.boostDraws,"number",'min="1" max="100"') +
        input("skipNoticeMinutes","予約の上書きを禁止する時間（分前）",items.settings.skipNoticeMinutes,"number",'min="0" max="1440"') +
        select("rewardMode","週間達成の報酬",[["roulette","ルーレット"],["fixed","固定"],["both","固定＋ルーレット"]],items.settings.rewardMode) +
        select("fixedKind","固定報酬",itemOptions,items.settings.fixedKind) +
        input("fixedQuantity","固定報酬の数",items.settings.fixedQuantity,"number",'min="1" max="99"') +
        itemOptions.map(([key,label])=>`<fieldset><legend>${label}</legend>${input("quantity-"+key,"枚数",items.settings.quantities[key],"number",'min="1" max="99"')}
        ${input("weight-"+key,"出現比率",items.settings.weights[key],"number",'min="0" max="100"')}</fieldset>`).join("")) +
      form("distribute", "アイテム配布", `<fieldset><legend>配布先</legend>
        ${members.map(member=>`<label class="checkbox-label"><input type="checkbox" name="recipients" value="${member.id}"> ${esc(member.name)}</label>`).join("")}</fieldset>
        ${select("kind","アイテム",itemOptions,"")}${input("quantity","個数",1,"number",'min="1" max="999"')}`) +
      form("dashboard","ダッシュボード", checkbox("fixedDetails","詳細表示に固定する",dashboard.fixedDetails) +
        input("returnMinutes","簡易表示へ戻るまで（分）",dashboard.returnMinutes,"number",'min="1" max="60"')) +
      form("updates","自動更新", checkbox("enabled","自動で更新する",updates.enabled) +
        input("minute","確認時刻（日本時間）",clockInput(updates.minute),"time") +
        checkbox("includePrereleases","ベータ版のアップデートを受け取る",updates.includePrereleases)) +
      form("announcement","お知らせ", `<label>お知らせ<select name="announcement"><option value="">新しいお知らせ</option>
        ${model.announcements.entries.map(entry=>`<option value="${entry.id}">${esc(entry.label)}</option>`).join("")}</select></label>
        <label>管理用の名前<input name="label" required maxlength="100"></label>
        ${select("state","配信方法",[["draft","下書き"],["published","今すぐ配信"],["scheduled","予約配信"]],"draft")}
        <label>配信日時（日本時間）<input type="datetime-local" name="scheduledAt"></label>
        <div data-pages></div><button type="button" data-add-page>ページを追加</button>
        <button type="button" data-archive hidden>配信を終了／取り消す</button>`) + "</div>";
  }
  const pageRow = (page = {}) => `<fieldset data-page="${page.id ?? ""}">
    ${input("title","タイトル",page.title,"text",'maxlength="100"')}
    <label>本文<textarea name="text" maxlength="3000">${esc(page.text ?? "")}</textarea></label>
    <label>画像（PNG・JPEG、2MBまで）<input type="file" name="image" accept="image/png,image/jpeg"></label>
    ${page.hasImage ? checkbox("removeImage","画像を削除",false) : ""}
    <button type="button" data-remove-page>ページを削除</button></fieldset>`;
  dialog.innerHTML = render();
  const announcement = dialog.querySelector('[data-server-form="announcement"]');
  const pages = announcement.querySelector("[data-pages]");
  const editAnnouncement = () => {
    const id = announcement.elements.announcement.value;
    const entry = model.announcements.entries.find(value=>value.id===id);
    announcement.elements.label.value=entry?.label ?? "";
    announcement.elements.state.value=entry?.state === "scheduled" ? "scheduled" : "draft";
    announcement.elements.scheduledAt.value=entry?.scheduled_at ? new Date(entry.scheduled_at+9*3600000).toISOString().slice(0,16) : "";
    pages.innerHTML=(entry?.pages?.length ? entry.pages : [{}]).map(pageRow).join("");
    const readOnly = entry && !["draft","scheduled"].includes(entry.state);
    for(const control of announcement.querySelectorAll("input,textarea,button[type=submit],[data-add-page],[data-remove-page]"))control.disabled=!!readOnly;
    announcement.querySelector('[name="state"]').disabled=!!readOnly;
    announcement.querySelector("[data-archive]").hidden=!entry||entry.state==="archived";
  };
  editAnnouncement();
  announcement.elements.announcement.onchange=editAnnouncement;
  dialog.querySelector("[data-add-member]").onclick=()=>dialog.querySelector("[data-members]").insertAdjacentHTML("beforeend",memberRow());
  announcement.querySelector("[data-add-page]").onclick=()=>{ if(pages.children.length<10)pages.insertAdjacentHTML("beforeend",pageRow()); };
  const onClick = event => {
    const button=event.target.closest("button");
    if(!button)return;
    if(button.hasAttribute("data-remove-member"))button.closest("fieldset").remove();
    if(button.hasAttribute("data-remove-page")&&pages.children.length>1)button.closest("fieldset").remove();
    if(button.dataset.move){
      const row=button.closest("fieldset"), other=button.dataset.move==="-1"?row.previousElementSibling:row.nextElementSibling;
      if(other)button.dataset.move==="-1"?other.before(row):other.after(row);
    }
  };
  dialog.addEventListener("click",onClick);
  dialog.addEventListener("close",()=>dialog.removeEventListener("click",onClick),{once:true});
  announcement.querySelector("[data-archive]").onclick=async()=>{
    const status=announcement.querySelector('[role="status"]');
    try {
      model.announcements=await post("announcement-archive",{id:announcement.elements.announcement.value});
      if(current()){editAnnouncement();status.textContent="配信を終了しました。";}
    } catch(error){if(current())status.textContent=error.message;}
  };
  const request = async (name, node, data) => {
    const number = key => Number(data.get(key)), has = key => data.has(key);
    const clock = key => bookingMinute(data.get(key),0);
    if(name==="settings"){
      const members=[...node.querySelectorAll("[data-member]")].map(row=>({
        ...(row.dataset.member ? {id:Number(row.dataset.member)} : {}),
        name:row.querySelector('[name="name"]').value,active:row.querySelector('[name="active"]').checked,
      }));
      return post(name,{members,nightDeadline:clock("nightDeadline"),schedule:{
        orderMode:data.get("orderMode"),bookingCutoff:clock("bookingCutoff"),
        lotteryTimeRestricted:has("lotteryTimeRestricted"),lotteryStart:clock("lotteryStart"),
        lotteryEnd:clock("lotteryEnd"),minDuration:number("minDuration"),maxDuration:number("maxDuration"),step:number("step"),
      },bathSummary:{enabled:has("summaryEnabled"),excludedDays:data.getAll("excluded").map(Number)}});
    }
    if(name==="items"){
      const old=model.items.settings, keys=Object.keys(old.quantities);
      return post("item-settings",{...old,itemsEnabled:has("itemsEnabled"),extensionMinutes:number("extensionMinutes"),
        boostDraws:number("boostDraws"),skipNoticeMinutes:number("skipNoticeMinutes"),rewardMode:data.get("rewardMode"),
        fixedKind:data.get("fixedKind"),fixedQuantity:number("fixedQuantity"),
        quantities:Object.fromEntries(keys.map(key=>[key,number("quantity-"+key)])),
        weights:Object.fromEntries(keys.map(key=>[key,number("weight-"+key)]))});
    }
    if(name==="updates")return post(name,{enabled:has("enabled"),includePrereleases:has("includePrereleases"),minute:clock("minute")});
    if(name==="dashboard")return post(name,{fixedDetails:has("fixedDetails"),returnMinutes:number("returnMinutes")});
    if(name==="distribute")return post(name,{recipients:data.getAll("recipients").map(Number),
      kinds:[data.get("kind")],quantity:number("quantity"),requestId:globalThis.crypto?.randomUUID?.() ?? Date.now()+"-"+Math.random().toString(36).slice(2)});
    const entries=await Promise.all([...pages.children].map(async page=>{
      const file=page.querySelector('[name="image"]').files[0];
      if(file?.size>2*1024*1024)throw new Error("画像は1枚2MBまでです。");
      const entry={id:page.dataset.page||undefined,title:page.querySelector('[name="title"]').value,
        text:page.querySelector("textarea").value,removeImage:!!page.querySelector('[name="removeImage"]:checked')};
      if(file&&!entry.removeImage)entry.imageBase64=await new Promise((resolve,reject)=>{
        const reader=new FileReader();
        reader.onload=()=>resolve(String(reader.result).split(",")[1]);
        reader.onerror=()=>reject(new Error("画像を読み込めませんでした。"));
        reader.readAsDataURL(file);
      });
      return entry;
    }));
    if(!current())return;
    return post(name,{id:data.get("announcement")||undefined,label:data.get("label"),state:data.get("state"),
      scheduledAt:Date.parse(data.get("scheduledAt")+"+09:00"),pages:entries});
  };
  for(const node of dialog.querySelectorAll("[data-server-form]"))node.onsubmit=async event=>{
    event.preventDefault();
    const button=node.querySelector("button[type=submit]"), status=node.querySelector('[role="status"]');
    button.disabled=true;
    try{
      const operation=node.dataset.serverForm,result=await request(operation,node,new FormData(node));
      if(!current())return;
      if(operation==="settings")node.querySelector("[data-members]").innerHTML=result.members.map(memberRow).join("");
      if(operation==="items")model.items=result;
      if(operation==="announcement"){
        model.announcements=result;
        const picker=announcement.elements.announcement;
        picker.innerHTML='<option value="">新しいお知らせ</option>'+options(result.entries.map(entry=>[entry.id,esc(entry.label)]),picker.value);
        editAnnouncement();
      }
      status.textContent="保存しました。";
    }catch(error){if(current())status.textContent=error.message;}
    finally{if(current())button.disabled=false;}
  };
}
