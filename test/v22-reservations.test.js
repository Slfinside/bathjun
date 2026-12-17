import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app.js";
import { validateSlot } from "../src/domain.js";
import { DEFAULT_SCHEDULE } from "../src/server-settings.js";

const day="2026-12-17";
async function fixture(t,{orderMode="fixed"}={}) {
  const directory=mkdtempSync(join(tmpdir(),"bathjun-v22-"));
  let clock=new Date("2026-12-13T17:00:00+09:00");
  const app=createApp({database:join(directory,"test.sqlite"),now:()=>clock,requireFamily:false,managementDirectory:directory});
  const members=["A","B","C","D"].map((name,index)=>({name,active:true,administrator:index===0}));
  app.saveServerSettings({members,schedule:{...DEFAULT_SCHEDULE,orderMode}});
  const server=createServer(app.handle);
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));app.close();rmSync(directory,{force:true,recursive:true});});
  const base=`http://127.0.0.1:${server.address().port}/api/`;
  const cookies=[];
  async function api(path,value,member=1){
    const response=await fetch(base+path,{method:value===undefined?"GET":"POST",
      headers:{"Content-Type":"application/json",cookie:cookies[member]??""},
      body:value===undefined?undefined:JSON.stringify(value)});
    return {status:response.status,body:await response.json(),cookie:response.headers.get("set-cookie")?.split(";")[0]};
  }
  for(let id=1;id<=members.length;id++){
    const registration=await api("register",{memberId:id,password:"testing-password"});
    assert.equal(registration.status,200,JSON.stringify(registration.body));
    cookies[id]=registration.cookie;
  }
  clock=new Date(day+"T17:25:00+09:00");
  return {app,api,time:value=>{clock=new Date(value+"+09:00");},
    book:(member,start,duration=30,date=day)=>api("book",{day:date,start,duration},member),
    state:async()=> (await api("state?day="+day)).body};
}

test("翌朝の開始をまたげず、終了をまたぐ予約の所属は開始日で決まる",()=>{
  for(const [start,duration,valid] of [
    [1410,60,true],[1650,30,true],[1665,30,false],[1680,30,true],
    [1920,60,true],[2145,30,true],[2160,30,false],[720,30,true],
  ])assert.equal(validateSlot(start,duration),valid,String(start));
});

test("先着順に確定し、上位の予約で上書きされ、空きができると優先順位で再確定する",async t=>{
  const f=await fixture(t);
  assert.equal((await f.book(4,1200)).body.reservationStatus,"confirmed");
  assert.equal((await f.book(2,1215)).body.reservationStatus,"confirmed");
  assert.equal((await f.book(3,1230)).body.reservationStatus,"failed");
  assert.equal((await f.book(1,1200,60)).body.reservationStatus,"confirmed");
  let state=await f.state();
  assert.deepEqual(state.bookings.map(result=>result.memberId),[1]);
  assert.deepEqual(state.wishes.map(result=>result.memberId).sort(),[2,3,4]);
  assert.equal((await f.api("cancel",{day})).status,200);
  state=await f.state();
  assert.deepEqual(state.bookings.map(result=>result.memberId),[2]);
  assert.deepEqual(state.wishes.map(result=>result.memberId).sort(),[3,4]);
});

test("開始の2時間前ちょうどから予約を保護し、後続の空き時間は予約できる",async t=>{
  const f=await fixture(t);
  await f.book(4,1200);
  f.time(day+"T18:00:00");
  assert.equal((await f.book(1,1200)).body.reservationStatus,"failed");
  assert.equal((await f.book(2,1230)).body.reservationStatus,"confirmed");
  assert.deepEqual((await f.state()).bookings.map(result=>result.memberId),[4,2]);
});

test("抽選前の予約を保留し、本人の希望は開始時刻まで確定しない",async t=>{
  const f=await fixture(t,{orderMode:"random"});
  assert.equal((await f.book(1,1200)).body.reservationStatus,"pending");
  assert.equal((await f.api("wish",{day,start:1245,duration:30},2)).body.autoConfirmed,false);
  assert.equal((await f.api("draw",{day})).status,200);
  assert.deepEqual((await f.state()).bookings.map(result=>result.memberId),[1]);
  f.time(day+"T20:45:00");
  await f.app.flushNotifications();
  assert.deepEqual((await f.state()).bookings.map(result=>result.memberId),[1,2]);
});

test("先週のまとめは金・土を初期除外し、加入前の日を含めず、入浴報告の訂正を反映する",async t=>{
  const f=await fixture(t);
  f.time("2026-12-20T04:00:00");
  const previous=f.app.getBathSummary({week:"2026-12-13"});
  assert.deepEqual(previous.excludedDays,[5,6]);
  assert.equal(previous.rows.length,20);
  assert.equal(previous.totals[0].count,5);
  f.app.reportUnreservedBath({day:"2026-12-13",memberId:1,start:1170,duration:30,requestId:"summary-adjustment"});
  assert.equal(f.app.getBathSummary({week:"2026-12-13"}).totals[0].count,4);
});

test("管理者のみ設定を変更でき、ブラウザー経由の権限付与は拒まれる",async t=>{
  const f=await fixture(t);
  assert.equal((await f.api("server-admin/settings",undefined,2)).status,403);
  const initial=await f.api("server-admin/settings");
  assert.equal(initial.status,200);
  assert.equal((await f.api("server-admin/updates",{enabled:false,minute:300,includePrereleases:true})).status,200);
  let settings=initial.body.settings;
  settings.members[1].administrator=true;
  assert.equal((await f.api("server-admin/settings",{...settings,schedule:settings.upcoming})).status,200);
  assert.equal((await f.api("server-admin/settings",undefined,2)).status,403);
  settings=f.app.getServerSettings();
  settings.members[0].administrator=false;
  f.app.saveServerSettings({...settings,schedule:settings.upcoming});
  assert.equal((await f.api("server-admin/settings")).status,403);
});
