import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,existsSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium,webkit} from 'playwright-core';
import {createApp} from '../src/app.js';
import {createHttpServer} from '../src/http.js';
import {DEFAULT_SCHEDULE} from '../src/server-settings.js';
import {DEFAULT_SCHEDULE as LEGACY_SCHEDULE} from '../test-support/legacy-schedule.js';
const executablePath=process.env.BATHJUN_BROWSER_PATH||['/usr/bin/chromium','/usr/bin/google-chrome'].find(existsSync);
const engine=process.env.BATHJUN_BROWSER_ENGINE||'chromium';
assert.ok(['chromium','webkit'].includes(engine),'BATHJUN_BROWSER_ENGINE must be chromium or webkit');
if(engine==='chromium')assert.ok(executablePath,'Install Chrome/Chromium or set BATHJUN_BROWSER_PATH');
const browser=await (engine==='webkit'?webkit.launch({headless:true}):chromium.launch({executablePath,headless:true,args:['--no-sandbox']}));
const output=process.env.BATHJUN_BROWSER_SCREENSHOTS;
if(output)mkdirSync(output,{recursive:true});
async function scenario(name,fn,{maxDuration=90,step=15,hostname='127.0.0.1',requireFamily=false,mobile=false,standalone=false,requiresCDP=false,currentRules=false}={}){
 if(process.env.BATHJUN_BROWSER_SCENARIOS&&!process.env.BATHJUN_BROWSER_SCENARIOS.split(',').includes(name))return;
 if(requiresCDP&&engine!=='chromium'){console.log('SKIP',name,'(Chromium virtual authenticator required)');return;}
 const directory=mkdtempSync(join(tmpdir(),'bathjun-browser-'));
 let clock=new Date('2026-11-02T08:00:00+09:00');
 const initialSchedule=currentRules?DEFAULT_SCHEDULE:LEGACY_SCHEDULE;
 const app=createApp({database:join(directory,'test.sqlite'),requireFamily,now:()=>clock,deliverPush:async()=>{},initialSchedule,managementDirectory:directory});
 const members=[{name:'利用者A',active:true,administrator:currentRules},{name:'利用者B',active:true}];
 if(currentRules)members.push({name:'利用者C',active:true});
 app.saveServerSettings({members,schedule:{...initialSchedule,orderMode:'fixed',maxDuration,step}});
 clock=new Date('2026-11-04T08:00:00+09:00');
 if(requireFamily)await app.changePassword({target:'family',password:'synthetic-family'});
 const {server}=createHttpServer(app);await new Promise(r=>server.listen(0,'127.0.0.1',r));const url=`http://${hostname}:${server.address().port}`;
 // WebKit's Linux service-worker process can stall automation. These UI checks
 // do not test push delivery; leave workers enabled in the Chromium scenarios.
 const context=await browser.newContext({viewport:{width:390,height:844},locale:'ja-JP',isMobile:mobile,hasTouch:mobile,...(engine==='webkit'?{serviceWorkers:'block'}:{})}),page=await context.newPage(),errors=[];
 if(mobile)await page.addInitScript(standalone=>{
  Object.defineProperty(navigator,'standalone',{get:()=>standalone});
  Object.defineProperty(navigator,'userAgent',{get:()=> 'Mozilla/5.0 (iPhone; CPU iPhone OS 27_2 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148'});
 },standalone);
 page.on('pageerror',error=>{errors.push(error.message);console.error('PAGE ERROR',name,error.message)});
 const api=async(path,body)=>{const r=await context.request.post(url+'/api/'+path,{data:body});assert.equal(r.status(),200,await r.text());return r.json()};
 const state=async(day='2026-11-04')=>(await context.request.get(url+'/api/state?day='+day)).json();
 const navigate=async(label,selector)=>{await page.locator('.account-menu > summary').click();await page.getByRole('navigation',{name:'メニュー'}).getByRole('button',{name:label,exact:true}).click();await page.locator(selector).waitFor()};
 try{
  if(requireFamily)await api('family/login',{password:'synthetic-family'});
  await api('register',{memberId:1,password:'test-only'});await state();
  await fn({app,page,context,url,api,state,navigate,time:value=>clock=new Date(value+'+09:00'),
    screenshot:async suffix=>{if(output)await page.screenshot({path:join(output,name+'-'+suffix+'.png')});}
  });
  assert.deepEqual(errors,[]);console.log('PASS',name);
 }catch(error){
  console.error('FAIL',engine,name,JSON.stringify({errors,body:await page.locator('body').innerText().catch(()=>''),dialogs:await page.locator('dialog').evaluateAll(nodes=>nodes.map(el=>({open:el.open,rect:el.getBoundingClientRect().toJSON()}))).catch(()=>[])}));
  if(output)await page.screenshot({path:join(output,name+'-failed.png')}).catch(()=>{});
  throw error;
 }finally{await context.close();await new Promise(r=>server.close(r));app.close();rmSync(directory,{recursive:true,force:true})}
}
async function checkDialogPosition(page,modal,screenshot,label){
 for(const size of [{width:320,height:568},{width:390,height:844},{width:844,height:390},{width:1280,height:800}]){
  await page.setViewportSize(size);await page.evaluate(()=>{window.scrollTo(0,document.documentElement.scrollHeight);return new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));});
  const box=await modal.boundingBox();assert.ok(Math.abs(box.x+box.width/2-size.width/2)<=2,label+' must be horizontally centered');assert.ok(Math.abs(box.y+box.height/2-size.height/2)<=2,label+' must be vertically centered');
  assert.ok(box.x>=0&&box.y>=0&&box.x+box.width<=size.width+1&&box.y+box.height<=size.height+1,label+' must fit the viewport');assert.ok(await modal.evaluate(el=>el.scrollWidth<=el.clientWidth),label+' must not overflow horizontally');await modal.evaluate(el=>el.scrollTop=el.scrollHeight);const scrolled=await modal.boundingBox();assert.ok(Math.abs(scrolled.x-box.x)<=2&&Math.abs(scrolled.y-box.y)<=2,label+' must not move when its contents scroll');await modal.evaluate(el=>el.scrollTop=0);await screenshot(label+'-'+size.width+'x'+size.height);
 }
 await page.setViewportSize({width:390,height:844});
 const input=modal.locator('textarea,input[name="note"],input[name="colorHex"]').first();
 if(await input.count()){
  await input.focus();await page.setViewportSize({width:390,height:440});await input.scrollIntoViewIfNeeded();await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const box=await modal.boundingBox();assert.ok(Math.abs(box.x+box.width/2-195)<=2&&Math.abs(box.y+box.height/2-220)<=2,label+' must stay centered after the viewport shrinks');assert.ok(box.height<=440);await screenshot(label+'-focused');await page.setViewportSize({width:390,height:844});
 }
}
try {
 await scenario('v22-priority-and-management-layout',async({page,url,api,state,navigate,screenshot})=>{
  const day='2026-11-04';
  await api('register',{memberId:2,password:'test-only'});
  await api('book',{day,start:1200,duration:30});
  await api('register',{memberId:3,password:'test-only'});
  await api('wish',{day,start:1200,duration:45});
  await api('login',{memberId:1,password:'test-only'});
  await api('book',{day,start:1185,duration:45});
  assert.equal((await state()).wishes.length,2);
  await page.goto(url);
  const lanes=page.locator('.parallel-plan');
  await lanes.first().waitFor();
  assert.equal(await lanes.count(),3);
  assert.equal(await page.locator('.failed-reservation').count(),1);
  for(const size of [{width:320,height:568},{width:390,height:844},{width:844,height:390},{width:1280,height:800}]){
   await page.setViewportSize(size);
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'The schedule must fit the viewport');
   if(size.width===320)assert.ok(await page.locator('.parallel-scroll').evaluate(el=>el.scrollWidth<=el.clientWidth),'Three overlapping plans must fit at 320px');
   await lanes.first().scrollIntoViewIfNeeded();
   await screenshot('schedule-'+size.width);
  }
  await navigate('サーバー管理','.server-management');
  const modal=page.locator('#booking-dialog[open]');
  await modal.getByText('自動更新',{exact:true}).click();
  await checkDialogPosition(page,modal,screenshot,'admin');
  const updates=modal.locator('[data-server-form=updates]');
  await updates.getByLabel('ベータ版のアップデートを受け取る').check();
  await updates.getByRole('button',{name:'保存',exact:true}).click();
  await updates.getByRole('status').getByText('保存しました。').waitFor();
  await modal.getByRole('button',{name:'閉じる',exact:true}).click();
  await navigate('先週のまとめ','.summary-tables');
  await checkDialogPosition(page,modal,screenshot,'summary');
 },{currentRules:true,mobile:true,standalone:true});
 await scenario('native-five-minute-booking',async({page,url,api,state,screenshot})=>{
  await page.goto(url);await page.locator('.date-bar').waitFor();await page.locator('[data-action="book"]').click();
  const modal=page.locator('#booking-dialog[open]'),start=modal.locator('#start');
  assert.equal(await start.getAttribute('type'),'time');assert.equal(await start.getAttribute('step'),'60');
  assert.deepEqual(await modal.locator('select[name="duration"] option').evaluateAll(options=>options.map(o=>Number(o.value))),Array.from({length:16},(_,i)=>15+i*5));
  await modal.locator('[name="duration"]').selectOption('20');await start.fill('18:05');
  assert.equal(await modal.locator('#end-time').innerText(),'18:25');await screenshot('native');
  const noteBox = await modal.locator('#booking-note').boundingBox();
  const startBox = await start.boundingBox();
  assert.ok(Math.abs(startBox.x - noteBox.x) <= 1 && Math.abs(startBox.width - noteBox.width) <= 1, 'Start field must line up with the other inputs');
  await start.fill('18:07');assert.equal(await modal.locator('#save-booking').isDisabled(),false);
  await start.fill('00:07');assert.equal(await modal.locator('#end-time').innerText(),'翌00:27');await modal.locator('#start-hint').getByText('翌日の時刻です。',{exact:true}).waitFor();
  await modal.locator('#save-booking').click();await modal.waitFor({state:'hidden'});
  const data=await state();assert.equal(data.bookings[0].start,1447);assert.equal(data.bookings[0].duration,20);
 },{step:5,mobile:true,standalone:true});
 await scenario('native-time-conflict',async({page,url,api,state})=>{
  await api('book',{day:'2026-11-04',start:1080,duration:30});
  await api('register',{memberId:2,password:'other-test'});await api('book',{day:'2026-11-04',start:1140,duration:30});await api('login',{memberId:1,password:'test-only'});
  await page.goto(url);await page.locator('[data-action="book"]').click();const modal=page.locator('#booking-dialog[open]');
  await modal.locator('#start').fill('19:00');assert.equal(await modal.locator('#save-booking').isDisabled(),true);
  await modal.getByText('ほかの予約と重なっています。',{exact:true}).waitFor();
  await modal.locator('#start').fill('19:30');assert.equal(await modal.locator('#save-booking').isDisabled(),false);
  await modal.locator('#save-booking').click();await modal.waitFor({state:'hidden'});assert.equal((await state()).bookings.find(b=>b.memberId===1).start,1170);
 });
 await scenario('overlap-details',async({app,page,url,api,time,screenshot})=>{
  app.saveRewardSettings({...app.getRewardsAdmin().settings,clientReportEnabled:true});
  await api('book',{day:'2026-11-04',start:1080,duration:30});
  await api('register',{memberId:2,password:'other-test'});await api('wish',{day:'2026-11-04',start:1095,duration:30});await api('login',{memberId:1,password:'test-only'});
  time('2026-11-04T18:05:00');await page.goto(url);
  const details=page.locator('.reservation:not(.tentative) .schedule-conflict');
  assert.equal(await details.getAttribute('open'),null);await details.locator('summary').click();
  assert.equal(await details.evaluate(el=>el.open),true);assert.equal(await page.locator('#booking-dialog[open]').count(),0);await screenshot('expanded');
  time('2026-11-04T18:07:00');const updated=page.waitForResponse(r=>r.url().includes('/api/state'));await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));await updated;
  await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  assert.equal(await details.evaluate(el=>el.open),true);assert.equal(await page.locator('#booking-dialog[open]').count(),0);
 });
 await scenario('short-scroll-fade',async({page,url,screenshot})=>{
  await page.setViewportSize({width:320,height:568});await page.goto(url);await page.locator('[data-action="book"]').click();const modal=page.locator('#booking-dialog[open]');
  await page.waitForFunction(()=>document.querySelector('#booking-dialog').hasAttribute('data-scroll-fade'));
  assert.equal(await modal.evaluate(el=>getComputedStyle(el,'::after').height),'80px');
  const height=await modal.evaluate(el=>el.scrollHeight);await modal.evaluate(el=>el.removeAttribute('data-scroll-fade'));assert.equal(await modal.evaluate(el=>el.scrollHeight),height,'The fade must not add scroll space');
  await modal.evaluate(el=>{el.scrollTop=0;el.dispatchEvent(new Event('scroll'))});await page.waitForFunction(()=>document.querySelector('#booking-dialog').hasAttribute('data-scroll-fade'));await screenshot('top');
  await modal.evaluate(el=>el.scrollTop=el.scrollHeight);await page.waitForFunction(()=>!document.querySelector('#booking-dialog').hasAttribute('data-scroll-fade'));await screenshot('bottom');
  assert.equal(await modal.evaluate(el=>getComputedStyle(el,'::after').opacity),'0');
 },{step:5,mobile:true,standalone:true});
 await scenario('menu-reload',async({app,page,url,navigate,state,screenshot})=>{
  app.distributeItems({recipients:[1],kinds:['guard'],quantity:1,requestId:'reload-position'});
  await page.goto(url);await page.locator('.date-bar').waitFor();
  for(const size of [{width:320,height:568},{width:390,height:844},{width:844,height:390},{width:1280,height:800}]){
   await page.setViewportSize(size);await page.evaluate(()=>scrollTo(0,0));
   const date=await page.locator('.date-bar > div:first-child').boundingBox(),reload=await page.locator('.date-bar .page-reload').boundingBox(),picker=await page.locator('.day-switch').boundingBox(),gift=await page.locator('.gift-callout').boundingBox();
   assert.ok(reload.x>=date.x+date.width-1,'Reload must sit to the right of the date');
   assert.ok(reload.y+reload.height<=picker.y,'Reload must sit above the day picker');
   assert.ok(reload.x>=0&&reload.x+reload.width<=size.width,'Reload must fit the screen');
   assert.ok(gift.y+gift.height<=reload.y||gift.x+gift.width<=reload.x||gift.x>=reload.x+reload.width,'The gift callout must not cover reload');
   assert.equal(await page.locator('#header-account [data-action="nav-reload"]').count(),0);
   assert.equal(await page.locator('.account-menu nav [data-action="nav-reload"]').count(),0);
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await screenshot('header-'+size.width);
  }
  await page.setViewportSize({width:390,height:844});await page.locator('.account-menu > summary').click();
  await screenshot('menu-open');
  await page.locator('.account-menu > summary').click();await navigate('設定','.settings-page');
  await page.locator('[name="reminderMinutes"]').fill('25');await page.locator('[data-action="nav-reload"]').click();
  const confirmation=page.locator('dialog[open]').filter({has:page.locator('#reload-title')});await confirmation.waitFor();
  await confirmation.getByRole('button',{name:'キャンセル',exact:true}).click();assert.equal(await page.locator('[name="reminderMinutes"]').inputValue(),'25');
  await page.locator('[data-action="nav-reload"]').click();
  await Promise.all([page.waitForNavigation(),page.locator('[data-reload-confirm]').click()]);await page.locator('.date-bar').waitFor();assert.equal((await state()).me.id,1);
  await navigate('設定','.settings-page');assert.equal(await page.locator('[name="reminderMinutes"]').inputValue(),'10');
  await Promise.all([page.waitForNavigation(),page.locator('[data-action="nav-reload"]').click()]);await page.locator('.date-bar').waitFor();
 },{mobile:true,standalone:true});
 await scenario('startup-one-response',async({page,url})=>{
  const paths=[];
  page.on('request',request=>{const path=new URL(request.url()).pathname;if(path.startsWith('/api/'))paths.push(path)});
  await page.goto(url+'/?day=2026-11-03');await page.locator('.date-bar').waitFor();
  await page.getByRole('heading',{name:'11月3日(火)',exact:true}).waitFor();
  assert.equal(paths.filter(p=>p==='/api/bootstrap').length,1);
  for(const path of ['/api/family','/api/members','/api/state'])assert.equal(paths.includes(path),false,'Startup must not wait for '+path);
 });
 await scenario('startup-invalid-day',async({page,url})=>{
  await page.goto(url+'/?day=1999-01-01');
  await page.getByRole('heading',{name:'11月4日(水)',exact:true}).waitFor();
 });
 await scenario('navigation-prefetch-failure',async({page,url,navigate})=>{
  let count=0,seen;const failed=new Promise(r=>seen=r);
  await page.route('**/secondary-layouts.js*',async route=>{
   if(++count===1){await route.fulfill({status:503,contentType:'text/plain',body:'Temporary failure'});seen()}
   else await route.continue();
  });
  await page.goto(url);await page.locator('.date-bar').waitFor();await failed;
  await navigate('設定','.settings-page');
  assert.ok(count>=2,'Failed background imports must be retryable');
 });
 await scenario('navigation-before-refresh',async({page,url,navigate})=>{
  await page.goto(url);await page.locator('.date-bar').waitFor();
  const initial=page.waitForResponse(r=>r.url().includes('/api/state'));
  await navigate('設定','.settings-page');await initial;
  let release,seen;const held=new Promise(r=>release=r),requested=new Promise(r=>seen=r);
  await page.route('**/api/state*',async route=>{seen();await held;await route.continue()});
  await navigate('持ち物','.inventory-page');await requested;
  // The response is deliberately still held: the page must already be usable.
  await page.getByRole('heading',{name:'持ち物',exact:true}).waitFor({timeout:3000});
  await navigate('設定','.settings-page');await page.locator('[name="reminderMinutes"]').fill('25');
  const response=page.waitForResponse(r=>r.url().includes('/api/state'));release();await response;
  await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  assert.equal(await page.locator('[name="reminderMinutes"]').inputValue(),'25');
 });
 await scenario('fast-navigation-session-expiry',async({page,url,navigate,context})=>{
  await page.goto(url);await page.locator('.date-bar').waitFor();
  const initial=page.waitForResponse(r=>r.url().includes('/api/state'));
  await navigate('設定','.settings-page');await initial;
  let release,seen;const held=new Promise(r=>release=r),requested=new Promise(r=>seen=r);
  await page.route('**/api/state*',async route=>{seen();await held;await route.continue()});
  await navigate('持ち物','.inventory-page');await requested;
  await context.request.post(url+'/api/logout',{data:{}});release();
  await page.locator('.member-button').first().waitFor();
  assert.equal(await page.locator('.inventory-page,.settings-page').count(),0,'Expired sessions must return to login');
 });
 await scenario('fast-navigation-week-context',async({page,url,navigate})=>{
  await page.goto(url);await page.locator('.date-bar').waitFor();await navigate('スタンプカード','.week-navigation');
  const previous=page.waitForResponse(r=>r.url().includes('/api/rewards?week='));
  await page.locator('[data-action="stamp-previous"]').click();await previous;
  await page.locator('.week-navigation p').filter({hasText:'10/25'}).waitFor();
  const initial=page.waitForResponse(r=>r.url().includes('/api/state'));
  await navigate('持ち物','.inventory-page');await initial;
  await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  let release,seen;const held=new Promise(r=>release=r),requested=new Promise(r=>seen=r);
  await page.route('**/api/state*',async route=>{seen();await held;await route.continue()});
  await page.locator('.account-menu > summary').click();
  await page.getByRole('navigation',{name:'メニュー'}).getByRole('button',{name:'スタンプカード',exact:true}).click();await requested;
  assert.equal(await page.locator('.stamp-card').count(),0,'Do not flash a card from the wrong week');
  release();await page.locator('.week-navigation p').filter({hasText:'10/25'}).waitFor();
 });
 await scenario('announcements',async({app,page,url,state,screenshot,context})=>{
  app.saveAnnouncement({label:'画面内お知らせのテスト',state:'published',pages:[{title:'はじめのお知らせ',text:'説明は本文として表示します。',imagePath:fileURLToPath(new URL('../release-announcements/items.png',import.meta.url))},{title:'<script>テキストです</script>',text:'2ページ目の説明'},{title:'最後のページ',text:'お知らせの終わりです。'}]});
  await page.goto(url);const modal=page.locator('.announcement-dialog[open]');await modal.waitFor();await modal.locator('img').evaluate(img=>img.decode());
  assert.equal(await modal.locator('.announcement-counter').innerText(),'1 / 3');assert.equal(await modal.locator('img').isVisible(),true);
  const names=await modal.evaluate(el=>[...el.children].map(child=>child.tagName));assert.deepEqual(names,['SPAN','H2','IMG','P','BUTTON','BUTTON']);
  await screenshot('first');for(const size of [{width:320,height:568},{width:390,height:844},{width:844,height:390},{width:1280,height:800}]){
   await page.setViewportSize(size);await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
   assert.ok(await modal.evaluate(el=>el.scrollWidth<=el.clientWidth));const rect=await modal.boundingBox();assert.ok(Math.abs(rect.x+rect.width/2-size.width/2)<=2,'Notice must be horizontally centered');assert.ok(Math.abs(rect.y+rect.height/2-size.height/2)<=2,'Notice must be vertically centered');
   await screenshot('center-'+size.width+'x'+size.height);
  }
  await modal.getByRole('button',{name:'次へ',exact:true}).click();await modal.getByRole('heading',{name:'<script>テキストです</script>',exact:true}).waitFor();assert.equal(await modal.locator('script').count(),0);assert.equal(await modal.locator('img').isVisible(),false);assert.equal(await modal.locator('.announcement-counter').innerText(),'2 / 3');
  await modal.getByRole('button',{name:'次へ',exact:true}).click();await modal.getByRole('heading',{name:'最後のページ'}).waitFor();await screenshot('last');const ack=page.waitForResponse(r=>r.url().endsWith('/api/announcements/seen'));await modal.getByRole('button',{name:'閉じる',exact:true}).click();await ack;assert.equal((await state()).announcements.length,0);await page.reload();await page.locator('.date-bar').waitFor();assert.equal(await page.locator('.announcement-dialog[open]').count(),0);
 },{mobile:true,standalone:true});
 await scenario('announcement-long-centered',async({app,page,url,state,screenshot})=>{
  await page.setViewportSize({width:320,height:480});app.saveAnnouncement({label:'長いお知らせ',state:'published',pages:[{title:'長いお知らせも中央に表示',text:'お知らせの本文を、枠の中でスクロールして確認できます。'.repeat(50)}]});
  await page.goto(url);const modal=page.locator('.announcement-dialog[open]');await modal.waitFor();await page.evaluate(()=>window.scrollTo(0,1000));
  const rect=await modal.boundingBox();assert.ok(Math.abs(rect.x+rect.width/2-160)<=2);assert.ok(Math.abs(rect.y+rect.height/2-240)<=2);
  assert.ok(rect.height<=432.5);assert.ok(await modal.evaluate(el=>el.scrollHeight>el.clientHeight));await screenshot('mobile');
  const ack=page.waitForResponse(r=>r.url().endsWith('/api/announcements/seen'));await modal.getByRole('button',{name:'閉じる',exact:true}).click();await ack;assert.equal((await state()).announcements.length,0);
 },{mobile:true,standalone:true});
 await scenario('cancel-changed-booking',async({page,url,api,state})=>{
  await api('book',{day:'2026-11-04',start:1080,duration:30});await page.goto(url);await page.getByRole('button',{name:'自分の予約を変更',exact:true}).click();
  await api('book',{day:'2026-11-04',start:1140,duration:30});const saved=(await state()).bookings[0];
  const fresh=page.waitForResponse(r=>r.url().includes('/api/state'));await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));await fresh;
  await page.locator('#booking-dialog select[name="ticket"]').selectOption('');
  page.once('dialog',d=>d.accept());const response=page.waitForResponse(r=>r.url().endsWith('/api/cancel'));await page.locator('#booking-dialog [data-action="cancel"]').click();assert.equal((await response).status(),409);
  assert.equal((await state()).bookings[0].revision,saved.revision);
 });
 await scenario('booking-form-day-rollover',async({page,url,api,state,time})=>{
  time('2026-11-04T06:00:00');await page.goto(url);await page.locator('[data-day="2026-11-03"]').click();await page.waitForFunction(()=>document.querySelector('.date-bar h2')?.textContent.includes('11月3日'));
  await page.locator('[data-action="book"]').click();const modal=page.locator('#booking-dialog[open]');await modal.locator('#start').fill('06:15');
  time('2026-11-05T00:00:00');await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));await page.waitForFunction(()=>document.querySelector('.date-bar h2')?.textContent.includes('11月5日'));
  await modal.waitFor({state:'hidden'});assert.ok((await page.locator('#toast').innerText()).includes('表示日が変わりました'));
  assert.equal((await state('2026-11-05')).bookings.length,0,'An expired form must not reserve a different day');
 });
 await scenario('stamp-picker-apply',async({app,page,url,api,state})=>{
  app.distributeItems({recipients:[1],kinds:['bathStamp','stampInk'],quantity:1,requestId:'picker-apply'});for(const gift of (await state()).rewards.gifts)await api('gifts/receive',{id:gift.id});
  await page.goto(url);await page.locator('[data-action="stamp-card-use"]').click();const modal=page.locator('#booking-dialog[open]');await modal.getByRole('heading',{name:'おふろスタンプを押す'}).waitFor();
  const saved=page.waitForResponse(r=>r.url().endsWith('/api/items/stamp'));await modal.locator('[data-stamp-day="2026-11-04"]').click();assert.equal((await saved).status(),200);await modal.waitFor({state:'hidden'});
  const rewards=(await state()).rewards;assert.equal(rewards.wallet.find(x=>x.kind==='stampInk').quantity,0);assert.equal(rewards.wallet.find(x=>x.kind==='bathStamp').quantity,1);assert.equal(rewards.card.days.find(x=>x.day==='2026-11-04').status,'stamp');
 });
 await scenario('stamp-picker-account-change',async({app,page,url,api,state})=>{
  app.distributeItems({recipients:[1],kinds:['bathStamp','stampInk'],quantity:1,requestId:'picker-account-change'});for(const gift of (await state()).rewards.gifts)await api('gifts/receive',{id:gift.id});
  await page.goto(url);await page.locator('[data-action="stamp-card-use"]').waitFor();
  let release,seen;const held=new Promise(r=>release=r),requested=new Promise(r=>seen=r);
  await page.route('**/api/rewards?week=*',async route=>{const response=await route.fetch();seen();await held;await route.fulfill({response});});
  await page.locator('[data-action="stamp-card-use"]').click();await requested;
  await api('register',{memberId:2,password:'test-other'});await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  await page.waitForFunction(()=>document.querySelector('#header-account')?.textContent.includes('利用者B'));
  const late=page.waitForResponse(r=>r.url().includes('/api/rewards?week='));release();await late;await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  assert.equal(await page.locator('#booking-dialog[open]').count(),0,'An old account must not reopen its stamp picker');
 });
 await scenario('announcement-skip-logout',async({app,page,url,api,state})=>{
  app.saveAnnouncement({label:'スキップ',state:'published',pages:[{title:'最初',text:'最初です'},{title:'次',text:'次です'}]});await page.goto(url);const modal=page.locator('.announcement-dialog[open]');await modal.waitFor();const ack=page.waitForResponse(r=>r.url().endsWith('/api/announcements/seen'));await modal.getByRole('button',{name:'スキップする'}).click();await ack;assert.equal((await state()).announcements.length,0);
  app.saveAnnouncement({label:'ログアウト',state:'published',pages:[{title:'ログアウト前',text:'説明'}]});await page.reload();await modal.waitFor();await api('logout',{});await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));await page.locator('.member-button').first().waitFor();assert.equal(await page.locator('.announcement-dialog[open]').count(),0);
 });
 await scenario('bath-complete-status',async({app,page,url,api,state,time,screenshot})=>{
  app.saveRewardSettings({...app.getRewardsAdmin().settings,clientReportEnabled:true});await api('book',{day:'2026-11-04',start:1080,duration:30});time('2026-11-04T18:05:00');await page.goto(url);
  await page.locator('.reservation[data-action="report-entry"]').click();const modal=page.locator('#booking-dialog');await modal.getByRole('heading',{name:'入浴の報告',exact:true}).waitFor();await modal.getByRole('button',{name:'完了を報告',exact:true}).click();await page.locator('.reservation .outcome-label').getByText('完了',{exact:true}).waitFor();assert.ok((await state()).bookings[0].completedAt);await screenshot('complete');
 });
 await scenario('bath-missed-rebook',async({page,url,api,state,time,screenshot})=>{
  await api('book',{day:'2026-11-04',start:1080,duration:60});time('2026-11-04T18:10:00');await page.goto(url);await page.locator('[data-action="not-bathed"]').click();const modal=page.locator('#booking-dialog');await modal.getByRole('heading',{name:'入っていないと報告しますか？'}).waitFor();await modal.getByRole('button',{name:'キャンセル',exact:true}).click();assert.equal((await state()).bookings[0].notBathedAt,null);
  await page.locator('[data-action="not-bathed"]').click();const done=page.waitForResponse(r=>r.url().endsWith('/api/not-bathed'));await modal.getByRole('button',{name:'入っていないと確定',exact:true}).click();await done;await page.locator('.reservation.not-bathed').waitFor();await screenshot('missed');
  await page.locator('[data-action="rebook"]').click();await modal.getByRole('heading',{name:'おふろを予約し直す'}).waitFor();await modal.locator('#start').fill('18:15');await modal.locator('#save-booking').click();await page.locator('#booking-dialog[open]').waitFor({state:'hidden'});assert.equal(await page.locator('.reservation.not-bathed').count(),1);assert.equal(await page.locator('.reservation').count(),2);assert.equal((await state()).bookingHistory.length,1);await page.locator('.reservation.not-bathed').scrollIntoViewIfNeeded();await screenshot('rebooked');
 });
 await scenario('late-bath-report',async({app,page,url,api,navigate,time,screenshot,context})=>{
  app.saveRewardSettings({...app.getRewardsAdmin().settings,clientReportEnabled:true});await api('book',{day:'2026-11-04',start:1080,duration:30});const revision=(await (await context.request.get(url+'/api/state?day=2026-11-04')).json()).bookings[0].revision;
  time('2026-11-10T12:00:00');await page.goto(url);await page.locator('.date-bar').waitFor();await navigate('入浴の報告','.reports-page');await page.locator('.past-reports summary').click();await page.getByRole('button',{name:'記録を確認',exact:true}).click();
  const modal=page.locator('#booking-dialog');assert.equal(await modal.getByRole('button',{name:'完了を報告',exact:true}).count(),0);await modal.getByText('この日分の完了報告は受付を終了しました。必要な場合はダッシュボードから報告してください。',{exact:true}).waitFor();await screenshot('expired');
  assert.equal((await context.request.post(url+'/api/complete',{data:{day:'2026-11-04',revision}})).status(),409);
 });
 await scenario('report-during-lazy-load',async({app,page,url,api,time,state})=>{
  app.saveRewardSettings({...app.getRewardsAdmin().settings,clientReportEnabled:true});await api('book',{day:'2026-11-04',start:1080,duration:30});time('2026-11-05T08:00:00');await api('book',{day:'2026-11-05',start:1080,duration:60});time('2026-11-05T18:10:00');
  let release,seen;const held=new Promise(r=>release=r),requested=new Promise(r=>seen=r);await page.route('**/bath-reports.js',async route=>{seen();await held;await route.continue();});await page.goto(url);await page.locator('.date-bar').waitFor();
  await page.locator('[data-action="report-entry"]').first().click();await requested;await page.locator('[data-day="2026-11-04"]').click();await page.waitForFunction(()=>document.querySelector('.date-bar h2')?.textContent.includes('11月4日'));await page.locator('[data-action="report-entry"]').first().click();release();
  const modal=page.locator('#booking-dialog');await modal.getByRole('heading',{name:'入浴の報告',exact:true}).waitFor();assert.match(await modal.innerText(),/2026-11-04分/);assert.equal(await modal.getByRole('button',{name:'完了を報告',exact:true}).count(),0);await modal.getByRole('button',{name:'閉じる',exact:true}).click();
  await page.locator('[data-day="2026-11-05"]').click();await page.waitForFunction(()=>document.querySelector('.date-bar h2')?.textContent.includes('11月5日'));await page.locator('[data-action="report-entry"]').first().click();await modal.getByRole('button',{name:'完了を報告',exact:true}).click();await page.locator('#booking-dialog[open]').waitFor({state:'hidden'});assert.equal((await state('2026-11-04')).bookings[0].completedAt,null);assert.ok((await state('2026-11-05')).bookings[0].completedAt);
 });
 await scenario('unreserved-report-sharing',async({app,page,url,api,navigate,state,time,screenshot})=>{
  app.saveRewardSettings({...app.getRewardsAdmin().settings,clientReportEnabled:true});time('2026-11-04T18:45:00');await api('book',{day:'2026-11-04',start:1140,duration:30});await page.goto(url);await page.locator('.date-bar').waitFor();await navigate('入浴の報告','.reports-page');
  await page.getByRole('button',{name:'予約外の入浴を報告する',exact:true}).click();const modal=page.locator('#booking-dialog[open]');await modal.getByRole('heading',{name:'予約外の入浴を報告',exact:true}).waitFor();await modal.locator('[name=start]').fill('18:00');await modal.locator('[name=end]').fill('18:30');await modal.locator('[name=note]').fill('実際に入った記録');await screenshot('form');
  for(const size of [{width:320,height:568},{width:844,height:390},{width:1280,height:800}]){await page.setViewportSize(size);assert.ok(await modal.evaluate(el=>el.scrollWidth<=el.clientWidth),'Actual bath sheet must not overflow horizontally');await screenshot('form-'+size.width);}
  await page.setViewportSize({width:390,height:844});
  const saved=page.waitForResponse(r=>r.url().endsWith('/api/unreserved-bath'));await modal.getByRole('button',{name:'入ったことを報告する',exact:true}).click();assert.equal((await saved).status(),200);await modal.waitFor({state:'hidden'});
  await page.getByText('予約外・入浴済み',{exact:true}).waitFor();const data=await state();assert.equal(data.unreservedBaths.length,1);assert.equal(data.bookings[0].completedAt,null);assert.equal(data.rewards.card.days.find(d=>d.day==='2026-11-04').status,'stamp');
  await navigate('ホーム','.date-bar');await page.locator('.reservation.unreserved-bath').scrollIntoViewIfNeeded();await screenshot('schedule');
  for(const width of [320,768,1200]){await page.setViewportSize({width,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await page.locator('.reservation.unreserved-bath').scrollIntoViewIfNeeded();await screenshot('schedule-'+width);}
  await api('register',{memberId:2,password:'other-test'});await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));await page.waitForFunction(()=>document.querySelector('#header-account')?.textContent.includes('利用者B'));assert.equal(await page.locator('.reservation.unreserved-bath').count(),1);
 });
 await scenario('unreserved-sheet-account-change',async({app,page,url,api,navigate,time,state})=>{
  app.saveRewardSettings({...app.getRewardsAdmin().settings,clientReportEnabled:true});time('2026-11-04T18:45:00');await page.goto(url);await page.locator('.date-bar').waitFor();await navigate('入浴の報告','.reports-page');
  let release,seen;const held=new Promise(r=>release=r),requested=new Promise(r=>seen=r);await page.route('**/unreserved-report.js',async route=>{seen();await held;await route.continue();});
  await page.getByRole('button',{name:'予約外の入浴を報告する',exact:true}).click();await requested;await api('register',{memberId:2,password:'other-test'});await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));await page.waitForFunction(()=>document.querySelector('#header-account')?.textContent.includes('利用者B'));release();
  await page.evaluate(()=>new Promise(r=>setTimeout(r,100)));assert.equal(await page.locator('#booking-dialog[open]').count(),0);assert.equal((await state()).unreservedBaths.length,0);
 });
 await scenario('organized-settings',async({page,url,navigate,screenshot})=>{
  await page.goto(url);await page.locator('.date-bar').waitFor();await navigate('設定','.settings-page');
  for(const width of [320,390,768,1200]){await page.setViewportSize({width,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await screenshot('settings-'+width);}
  await page.locator('#auto-wishes-form [name="mode"]').selectOption('reservation');
  const sizes=await page.locator('#auto-wishes-form .auto-wish-time input,#auto-wishes-form .auto-wish-time select').evaluateAll(nodes=>nodes.map(el=>el.getBoundingClientRect().height));
  assert.deepEqual(sizes,[52,52]);
  for(const title of ['プロフィール・ログイン','通知','自動予約','アカウント'])await page.getByRole('heading',{name:title,exact:true}).waitFor();
  await navigate('ヘルプ','.help-page');await page.getByRole('button',{name:'予約と事前希望',exact:true}).click();await page.locator('.guide-dialog[open]').waitFor();await page.getByRole('button',{name:'ガイドを閉じる'}).click();await navigate('ホーム','.date-bar');
 });
 await scenario('notification-draft-refresh',async({page,url,navigate,state,time})=>{
  await page.addInitScript(()=>{Object.defineProperty(Notification,'permission',{get:()=> 'default'});Notification.requestPermission=async()=> 'default';});
  await page.goto(url);await page.locator('.date-bar').waitFor();await navigate('設定','.settings-page');
  const input=page.locator('[name="reminderMinutes"]');await input.fill('25');await page.locator('[name="bathReminder"]').uncheck();await page.getByRole('heading',{name:'設定',exact:true}).click();time('2026-11-04T08:02:00');
  const updated=page.waitForResponse(r=>r.url().includes('/api/state'));await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));await updated;await page.evaluate(()=>new Promise(r=>setTimeout(r,100)));
  assert.equal(await input.inputValue(),'25');assert.equal(await page.locator('[name="bathReminder"]').isChecked(),false);
  await page.locator('[data-action="enable-notifications"]').click();assert.equal(await input.inputValue(),'25');assert.equal(await page.locator('[name="bathReminder"]').isChecked(),false);
  await page.getByRole('button',{name:'通知設定を保存' ,exact:true}).click();await page.getByText('通知設定を保存しました。',{exact:true}).waitFor();assert.equal((await state()).notificationPreferences.reminderMinutes,25);assert.equal((await state()).notificationPreferences.bathReminder,false);
 });
 await scenario('guide-account-change',async({page,url,navigate,api})=>{
  await page.goto(url);await page.locator('.date-bar').waitFor();await navigate('ヘルプ','.help-page');
  let release,seen;const held=new Promise(r=>release=r),requested=new Promise(r=>seen=r);await page.route('**/help/content.json',async route=>{const response=await route.fetch();seen();await held;await route.fulfill({response});});
  await page.getByRole('button',{name:'予約と事前希望',exact:true}).click();await requested;await api('logout',{});await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));await page.locator('.member-button').first().waitFor();release();await page.evaluate(()=>new Promise(r=>setTimeout(r,100)));assert.equal(await page.locator('.guide-dialog[open]').count(),0);
 });
 await scenario('report-pending-controls',async({app,page,url,api,time,state})=>{
  app.saveRewardSettings({...app.getRewardsAdmin().settings,clientReportEnabled:true});await api('book',{day:'2026-11-04',start:1080,duration:30});time('2026-11-04T18:10:00');await page.goto(url);await page.locator('.reservation[data-action="report-entry"]').click();const modal=page.locator('#booking-dialog[open]');
  let release,seen;const held=new Promise(r=>release=r),requested=new Promise(r=>seen=r);await page.route('**/api/complete',async route=>{const response=await route.fetch();seen();await held;await route.fulfill({response});});
  await modal.getByRole('button',{name:'完了を報告',exact:true}).click();await requested;assert.equal(await modal.getByRole('button',{name:'入っていない',exact:true}).isDisabled(),true);assert.equal(await modal.getByRole('button',{name:'完了を報告',exact:true}).isDisabled(),true);release();await modal.waitFor({state:'hidden'});assert.ok((await state()).bookings[0].completedAt);
 });
 const commonDialogCentering=async({app,page,url,api,navigate,time,state,screenshot})=>{
  app.saveRewardSettings({...app.getRewardsAdmin().settings,clientReportEnabled:true});app.distributeItems({recipients:[1],kinds:['guard','bathStamp','stampInk'],quantity:1,requestId:'centered-dialog-items'});for(const gift of (await state()).rewards.gifts)await api('gifts/receive',{id:gift.id});
  await page.goto(url);await page.locator('.date-bar').waitFor();await page.locator('[data-action="book"]').click();let modal=page.locator('#booking-dialog[open]');await checkDialogPosition(page,modal,screenshot,'booking');await modal.getByRole('button',{name:'閉じる',exact:true}).click();
  await navigate('設定','.settings-page');await page.locator('[data-action="profile-edit"]').click();modal=page.locator('.profile-dialog[open]');await checkDialogPosition(page,modal,screenshot,'profile');await modal.locator('[data-profile-close]').click();
  await navigate('ヘルプ','.help-page');await page.locator('[data-guide="booking"]').click();modal=page.locator('.guide-dialog[open]');await modal.locator('details').evaluate(el=>el.open=true);await checkDialogPosition(page,modal,screenshot,'guide');await modal.getByRole('button',{name:'ガイドを閉じる'}).click();
  await navigate('持ち物','.inventory-page');await page.getByRole('button',{name:/順番抜かしガード/}).click();modal=page.locator('#booking-dialog[open]');await checkDialogPosition(page,modal,screenshot,'item');await modal.getByRole('button',{name:'閉じる',exact:true}).click();
  await navigate('スタンプカード','.stamp-card');await page.locator('[data-action="stamp-card-use"]').click();modal=page.locator('#booking-dialog[open]');await checkDialogPosition(page,modal,screenshot,'stamp');await modal.getByRole('button',{name:'閉じる',exact:true}).click();
  if(!await page.evaluate(()=>navigator.standalone)){
   await page.locator('#install-help-button').click();modal=page.locator('#install-dialog[open]');await checkDialogPosition(page,modal,screenshot,'install');await page.locator('#install-help-close').click();
  }else assert.equal(await page.locator('#install-help-button').isVisible(),false);
  time('2026-11-04T18:45:00');await navigate('入浴の報告','.reports-page');await page.locator('[data-action="unreserved-bath"]').click();modal=page.locator('#booking-dialog[open]');await checkDialogPosition(page,modal,screenshot,'unreserved');await modal.getByRole('button',{name:'閉じる',exact:true}).click();
  await api('book',{day:'2026-11-04',start:1140,duration:30});time('2026-11-04T19:05:00');await navigate('ホーム','.date-bar');await page.locator('.reservation[data-action="report-entry"]').click();modal=page.locator('#booking-dialog[open]');await checkDialogPosition(page,modal,screenshot,'report');
  await modal.getByRole('button',{name:'入っていない',exact:true}).click();await modal.getByRole('heading',{name:'入っていないと報告しますか？'}).waitFor();await checkDialogPosition(page,modal,screenshot,'confirmation');await modal.getByRole('button',{name:'キャンセル',exact:true}).click();
 };
 await scenario('common-dialog-centering',commonDialogCentering,{mobile:true});
 await scenario('common-dialog-centering-webapp',commonDialogCentering,{mobile:true,standalone:true});
 await scenario('celebration-dialog-centering',async({app,page,url,time,screenshot})=>{
  time('2026-11-07T18:45:00');app.saveRewardSettings({...app.getRewardsAdmin().settings,rewardMode:'fixed',fixedKind:'guard',fixedQuantity:1});
  for(let day=1;day<=7;day++)app.reportUnreservedBath({memberId:1,day:`2026-11-0${day}`,start:1080,duration:30,requestId:'centered-celebration-'+day});
  await page.goto(url);const modal=page.locator('#booking-dialog[data-mode="celebration"][open]');await modal.waitFor();await checkDialogPosition(page,modal,screenshot,'celebration');
 },{mobile:true,standalone:true});
 await scenario('clarity-help-and-records',async({page,url,api,navigate,time,screenshot})=>{
  await api('book',{day:'2026-11-04',start:1080,duration:30});time('2026-11-05T08:00:00');await page.goto(url);await page.locator('.date-bar').waitFor();await navigate('ヘルプ','.help-page');
  assert.equal(await page.getByText('知りたいことから、ひとつずつ。',{exact:true}).count(),0);
  for(const width of [320,390,1280]){await page.setViewportSize({width,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await screenshot('help-'+width);}
  await navigate('入浴の報告','.reports-page');await page.locator('.past-reports summary').click();const button=page.getByRole('button',{name:'記録を確認',exact:true});await button.scrollIntoViewIfNeeded();assert.ok((await button.boundingBox()).height>=44);
  for(const width of [320,390,1280]){await page.setViewportSize({width,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await screenshot('reports-'+width);}
 });
 await scenario('clear-family-login',async({page,url,context,screenshot})=>{
  await context.clearCookies();await page.goto(url);await page.getByRole('heading',{name:'家族認証',exact:true}).waitFor();
  for(const width of [320,390,1280]){await page.setViewportSize({width,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await screenshot('family-'+width);}
  await page.locator('#family-password').fill('synthetic-family');await page.getByRole('button',{name:'認証する',exact:true}).click();await page.getByRole('heading',{name:'ログイン',exact:true}).waitFor();await page.locator('[data-member="1"]').click();await page.locator('#password').fill('test-only');
  for(const width of [320,390,1280]){await page.setViewportSize({width,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await screenshot('login-'+width);}
  await page.getByRole('button',{name:'ログインする',exact:true}).click();await page.locator('.date-bar').waitFor();
 },{requireFamily:true});
 await scenario('secondary-gift-flow',async({app,page,url,navigate,state,screenshot})=>{
  app.distributeItems({recipients:[1],kinds:['guard'],quantity:1,requestId:'lazy-gift-flow'});await page.goto(url);await page.locator('.gift-callout').click();await page.locator('.gift-page').waitFor();
  const description=page.locator('.gift-description');assert.equal(await description.getAttribute('open'),null);await description.locator('summary').click();await page.getByRole('button',{name:'受け取る',exact:true}).click();await page.getByText('受け取れるプレゼントはありません。',{exact:true}).waitFor();
  await page.locator('[data-action="nav-history"]').click();await page.getByText('受取済み',{exact:true}).waitFor();await screenshot('history');assert.equal((await state()).rewards.wallet.find(x=>x.kind==='guard').quantity,1);
  await navigate('持ち物','.inventory-page');await page.getByRole('button',{name:/順番抜かしガード/}).click();await page.locator('#booking-dialog[open]').getByRole('heading',{name:'順番抜かしガード',exact:true}).waitFor();await page.locator('#booking-dialog[open] [data-action="close"]').click();await navigate('ホーム','.date-bar');
 });
 await scenario('unreserved-disabled' ,async({page,url,navigate})=>{
  await page.goto(url);await page.locator('.date-bar').waitFor();await navigate('入浴の報告','.reports-page');assert.equal(await page.getByRole('button',{name:'予約外の入浴を報告する',exact:true}).isDisabled(),true);
 });
 await scenario('duration-only',async({page,url,state,screenshot})=>{
  await page.goto(url);await page.locator('[data-action="book"]').click();
  const modal=page.locator('#booking-dialog');await modal.locator('[name="untimed"]').check();
  assert.equal(await modal.locator('#start').isVisible(),false);
  assert.equal(await modal.locator('.end-summary').isVisible(),false);
  assert.equal(await modal.locator('.negotiation-choice').isVisible(),false);
  await modal.locator('select[name="duration"]').selectOption('45');await modal.locator('[name="note"]').fill('今日は少しゆっくり');
  await screenshot('form');await modal.getByRole('button',{name:'使う時間を共有する'}).click();await page.locator('#booking-dialog[open]').waitFor({state:'hidden'});
  let data=await state();assert.equal(data.bookings.length,0);assert.equal(data.wishes[0].start,null);assert.equal(data.wishes[0].duration,45);
  await page.reload();await page.locator('.untimed-plans').waitFor();await screenshot('shared');
  assert.ok((await page.locator('.untimed-plans').innerText()).includes('45分'));
  for(const width of [320,1200]){await page.setViewportSize({width,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));}
  await page.locator('[data-action="book"]').click();assert.equal(await modal.locator('[name="untimed"]').isChecked(),true);
  await modal.locator('[name="untimed"]').uncheck();await modal.locator('#start').fill('18:00');await modal.locator('#save-booking').click();await page.locator('#booking-dialog[open]').waitFor({state:'hidden'});
  data=await state();assert.equal(data.wishes.length,0);assert.equal(data.bookings[0].start,1080);assert.equal(data.bookings[0].duration,45);
 });
 await scenario('duration-only-before-turn',async({page,url,api,state})=>{
  await api('logout',{});await api('register',{memberId:2,password:'test-only'});
  await page.goto(url);await page.locator('[data-action="wish"]').click();const modal=page.locator('#booking-dialog');
  await modal.locator('[name="untimed"]').check();await modal.locator('#save-booking').click();await page.locator('#booking-dialog[open]').waitFor({state:'hidden'});
  assert.equal((await state()).wishes[0].start,null);await page.locator('[data-action="wish"]').click();assert.equal(await modal.locator('[name="untimed"]').isChecked(),true);
 });
 await scenario('rebooking',async({app,page,context,url,api,state,time,screenshot})=>{
  assert.equal(app.getRewardsAdmin().settings.clientReportEnabled,false);
  await api('book',{day:'2026-11-04',start:1080,duration:30});const original=(await state()).bookings[0];
  time('2026-11-04T18:32:00');await page.goto(url);
  const modal=page.locator('#booking-dialog');await modal.getByRole('heading',{name:'入浴の報告'}).waitFor();
  assert.equal(await page.locator('[data-action="complete-bath"]').count(),0);
  await screenshot('question');await modal.getByRole('button',{name:'後で報告する',exact:true}).click();
  await page.reload();await page.locator('.date-bar').waitFor();assert.equal(await page.locator('#booking-dialog[open]').count(),0);
  assert.equal((await state()).bookings[0].revision,original.revision);
  await page.locator('[data-action="not-bathed"]').click();const nonEntry=page.waitForResponse(r=>r.url().endsWith('/api/not-bathed'));await modal.getByRole('button',{name:'入っていないと確定',exact:true}).click();await nonEntry;
  await page.locator('[data-action="rebook"]').click();await modal.getByRole('heading',{name:'おふろを予約し直す'}).waitFor();
  await modal.locator('#start').fill('19:00');
  let first=true;await page.route('**/api/book',async route=>{
   if(first){first=false;await route.fetch();await route.fulfill({status:502,contentType:'text/html',body:'<html>gateway unavailable</html>'});}
   else await route.continue();
  });
  await modal.locator('#save-booking').click();await modal.getByText('サーバーの応答を読み込めませんでした。接続を確認して、もう一度お試しください。',{exact:true}).waitFor();
  const saved=(await state()).bookings[0];assert.notEqual(saved.revision,original.revision);
  await modal.locator('#save-booking').click();await page.locator('#booking-dialog[open]').waitFor({state:'hidden'});
  assert.equal((await state()).bookings[0].revision,saved.revision);assert.equal(saved.start,1140);
  await screenshot('saved');
 });
 await scenario('ticket-fields',async({app,page,url,api,state,screenshot})=>{
  app.distributeItems({recipients:[1],kinds:['guard'],quantity:1,requestId:'browser-ticket-fields'});
  const gift=(await state()).rewards.gifts[0];await api('gifts/receive',{id:gift.id});
  await page.goto(url);await page.locator('[data-action="book"]').click();
  const modal=page.locator('#booking-dialog');await modal.locator('select[name="duration"]').selectOption('180');
  await modal.locator('[name="note"]').fill('時刻変更の相談なし');await modal.locator('[name="noNegotiation"]').check();
  await modal.locator('[name="ticket"]').selectOption('guard');
  assert.equal(await modal.locator('select[name="duration"]').inputValue(),'180');
  assert.equal(await modal.locator('[name="noNegotiation"]').isChecked(),true);
  assert.equal(await modal.locator('[name="note"]').inputValue(),'時刻変更の相談なし');
  await modal.locator('#start').fill('18:00');await screenshot('form');
  await modal.locator('#save-booking').click();await page.locator('#booking-dialog[open]').waitFor({state:'hidden'});
  const saved=(await state()).bookings[0];assert.equal(saved.duration,180);assert.equal(saved.noNegotiation,1);assert.equal(saved.ticket,'guard');
 },{maxDuration:240});
 await scenario('day-turn-toast',async({page,url,api,state})=>{
  await api('notification-preferences',{reservationTurn:true});
  await api('book',{day:'2026-11-04',start:1080,duration:30});
  await page.goto(url);await page.locator('.date-bar').waitFor();
  const response=page.waitForResponse(r=>r.url().includes('/api/state?day=2026-11-03'));
  await page.locator('[data-day="2026-11-03"]').click();await response;
  await page.getByRole('heading',{name:'11月3日(火)',exact:true}).waitFor();
  assert.ok(!(await page.locator('#toast').textContent()).includes('予約する番です'));
 });
 await scenario('expired-guide',async({page,context,url,navigate})=>{
  await page.goto(url);await page.locator('.date-bar').waitFor();await navigate('ヘルプ','.help-page');
  await page.getByRole('button',{name:'予約と事前希望',exact:true}).click();await page.locator('.guide-dialog[open]').waitFor();
  await context.request.post(url+'/api/logout',{data:{}});
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  await page.locator('.member-button').first().waitFor();assert.equal(await page.locator('dialog[open]').count(),0);
 });
 await scenario('day-during-refresh',async({page,url})=>{
  await page.goto(url);await page.locator('.date-bar').waitFor();
  let release,seen;
  const held=new Promise(r=>release=r),requested=new Promise(r=>seen=r);
  let first=true;
  await page.route('**/api/state?day=2026-11-04',async route=>{
   if(first){first=false;const response=await route.fetch();seen();await held;await route.fulfill({response});}
   else await route.continue();
  });
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));await requested;
  await page.locator('[data-day="2026-11-03"]').click();release();
  await page.getByRole('heading',{name:'11月3日(火)',exact:true}).waitFor({timeout:3000});
 });
 await scenario('booking-during-refresh',async({page,url,state})=>{
  await page.goto(url);await page.locator('.date-bar').waitFor();
  let release,seen;
  const held=new Promise(r=>release=r),requested=new Promise(r=>seen=r);let first=true;
  await page.route('**/api/state?day=2026-11-04',async route=>{
   if(first){first=false;const response=await route.fetch();seen();await held;await route.fulfill({response});}
   else await route.continue();
  });
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));await requested;
  await page.locator('[data-action="book"]').click();await page.locator('#start').fill('18:00');
  const saved=page.waitForResponse(r=>r.url().endsWith('/api/book'));
  await page.locator('#save-booking').click();assert.equal((await saved).status(),200);release();
  await page.getByRole('heading',{name:'18:00 〜 18:30',exact:true}).waitFor({timeout:3000});
  assert.equal((await state()).bookings[0].start,1080);
 });
 await scenario('logout-during-refresh',async({page,url,navigate})=>{
  await page.goto(url);await page.locator('.date-bar').waitFor();
  await navigate('設定','#auto-wishes-form');
  let release,seen;
  const held=new Promise(r=>release=r),requested=new Promise(r=>seen=r);let first=true;
  await page.route('**/api/state?day=2026-11-04',async route=>{
   if(first){first=false;const response=await route.fetch();seen();await held;await route.fulfill({response});}
   else await route.continue();
  });
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));await requested;
  await page.locator('[data-action="logout"]').click();await page.locator('.member-button').first().waitFor();
  // Wait for the held stale response's handler, then assert the login survives it.
  const stale=page.waitForResponse(r=>r.url().includes('/api/state?day=2026-11-04'));release();await stale;
  await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  assert.ok(await page.locator('.member-button').count()>0);assert.equal(await page.locator('.date-bar').count(),0);
 });
 await scenario('morning-rebooking',async({page,url,api,time,screenshot})=>{
  await api('book',{day:'2026-11-04',start:1800,duration:30});time('2026-11-05T06:32:00');
  await page.goto(url);const modal=page.locator('#booking-dialog');
  await modal.getByRole('button',{name:'入っていない',exact:true}).click();const ack=page.waitForResponse(r=>r.url().endsWith('/api/not-bathed'));await modal.getByRole('button',{name:'入っていないと確定',exact:true}).click();await ack;await page.locator('[data-action="rebook"]').click();
  await modal.getByRole('heading',{name:'おふろを予約し直す',exact:true}).waitFor();
  await page.getByRole('heading',{name:'11月4日(水)',exact:true}).waitFor();
  assert.equal(await modal.locator('#start').inputValue(),'06:33');assert.equal(await modal.locator('#start').getAttribute('type'),'time');assert.equal(await modal.locator('#start').getAttribute('step'),'60');
  await screenshot('previous-night');
 });
 await scenario('auto-settings-other-device',async({app,page,url,api,state,navigate,time})=>{
  const original=(await state()).autoWishes.days;
  await page.goto(url);await page.locator('.date-bar').waitFor();await navigate('設定','#auto-wishes-form');
  const form=page.locator('#auto-wishes-form');
  await form.locator('[name="weekday"]').selectOption('1');await form.locator('[name="mode"]').selectOption('reservation');
  await form.locator('[name="start"]').fill('18:17');await form.locator('[name="duration"]').selectOption('45');
  await form.locator('[name="note"]').fill('月曜の設定');
  // Another logged-in device saves Tuesday while this device is editing Monday.
  await api('auto-wishes',{days:original.map(d=>d.weekday===2?{...d,enabled:true,mode:'reservation',start:1140,duration:30,note:'別端末から保存'}:d)});
  await form.getByRole('button',{name:'設定する',exact:true}).click();await page.getByText('自動予約の設定を保存しました。',{exact:true}).waitFor();
  const days=(await state()).autoWishes.days;
  assert.deepEqual([days[1].mode,days[1].start,days[1].duration,days[1].note],['reservation',1097,45,'月曜の設定']);
  assert.deepEqual([days[2].mode,days[2].start,days[2].note],['reservation',1140,'別端末から保存']);
  time('2026-11-09T00:00:00');await app.flushNotifications();
  const {bookings}=await state('2026-11-09');
  assert.deepEqual(bookings.map(({start,duration,automatic})=>[start,duration,automatic]),[[1097,45,1]]);
 });
 await scenario('boost-response-lost',async({app,page,url,api,state,navigate})=>{
  app.distributeItems({recipients:[1],kinds:['boost'],quantity:2,requestId:'browser-boost-lost-response'});
  await api('gifts/receive',{id:(await state()).rewards.gifts[0].id});
  await page.goto(url);await page.locator('.date-bar').waitFor();await navigate('持ち物','.inventory-page');
  await page.locator('[data-action="item-detail"][data-kind="boost"]').click();
  const modal=page.locator('#booking-dialog');let first=true;
  await page.route('**/api/items/boost',async route=>{
   if(first){first=false;await route.fetch();await route.fulfill({status:502,contentType:'text/html',body:'<html>Bad gateway</html>'});}
   else await route.continue();
  });
  await modal.getByRole('button',{name:'効果を有効にする',exact:true}).click();
  await page.getByText('サーバーの応答を読み込めませんでした。接続を確認して、もう一度お試しください。',{exact:true}).waitFor();
  await modal.getByRole('button',{name:'効果を有効にする',exact:true}).click();await page.locator('#booking-dialog[open]').waitFor({state:'hidden'});
  let result=(await state()).rewards;assert.equal(result.wallet.find(x=>x.kind==='boost').quantity,1);assert.equal(result.boostRemaining,3);
  // A separate intentional activation still consumes a separate item.
  await page.locator('[data-action="item-detail"][data-kind="boost"]').click();
  await modal.getByRole('button',{name:'効果を有効にする',exact:true}).click();await page.locator('#booking-dialog[open]').waitFor({state:'hidden'});
  result=(await state()).rewards;assert.equal(result.wallet.find(x=>x.kind==='boost').quantity,0);assert.equal(result.boostRemaining,6);
 });
 const passkeyExpiry=async({page,context,url,api,state,navigate},deferList=false,switchAccount=false)=>{
  await api('register',{memberId:2,password:'synthetic-member-b'});await api('login',{memberId:1,password:'test-only'});
  const cdp=await context.newCDPSession(page);await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator',{options:{protocol:'ctap2',transport:'internal',hasResidentKey:true,hasUserVerification:true,isUserVerified:true,automaticPresenceSimulation:true}});
  await page.goto(url);await page.locator('.date-bar').waitFor();await navigate('設定','#auto-wishes-form');
  await page.locator('[data-action="passkey-register"]').click();
  await page.getByText('パスキーを登録しました。',{exact:true}).waitFor();
  assert.equal((await state()).passkeyCount,1);
  let releaseList,seenList;
  if(deferList){
   const held=new Promise(r=>releaseList=r);seenList=new Promise(resolve=>{
    void page.route('**/api/passkey/list',async route=>{const response=await route.fetch();resolve();await held;await route.fulfill({response});});
   });
  }
  await page.locator('[data-action="passkey-manage"]').click();
  if(deferList)await seenList;else await page.locator('.passkey-list li').waitFor();
  if(switchAccount){
   await api('login',{memberId:2,password:'synthetic-member-b'});await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
   await page.locator('.profile-name').filter({hasText:'利用者B'}).waitFor();
  }else{
   await context.request.post(url+'/api/logout',{data:{}});await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
   await page.locator('[data-member="2"]').waitFor();
   if(deferList){const response=page.waitForResponse(r=>r.url().endsWith('/api/passkey/list'));releaseList();await response;await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));}
   await page.locator('[data-member="2"]').click();await page.locator('#password').fill('synthetic-member-b');
   await page.locator('#login-form button[type="submit"]').click();await page.locator('.date-bar').waitFor();
  }
  await navigate('設定','#auto-wishes-form');assert.equal(await page.locator('.passkey-list li').count(),0);
  // Authenticate with the first member's actual virtual passkey after logging out B.
  await page.locator('[data-action="logout"]').click();await page.locator('[data-action="passkey-login"]').click();
  await page.locator('.date-bar').waitFor();assert.equal((await state()).me.id,1);
 };
 await scenario('passkey-after-expiry',f=>passkeyExpiry(f),{hostname:'localhost',requiresCDP:true});
 await scenario('passkey-list-inflight-expiry',f=>passkeyExpiry(f,true),{hostname:'localhost',requiresCDP:true});
 await scenario('passkey-shared-session-switch',f=>passkeyExpiry(f,false,true),{hostname:'localhost',requiresCDP:true});
 await scenario('unresponsive-server',async({page,url})=>{
  await page.addInitScript(()=>{
   const originalFetch=window.fetch;
   let hang=true;
   window.fetch=(url,options)=>{
    if(hang&&url==='/api/bootstrap'){
     hang=false;
     return new Promise((resolve,reject)=>options.signal.addEventListener('abort',()=>reject(new DOMException('Aborted','AbortError')),{once:true}));
    }
    return originalFetch(url,options);
   };
  });
  await page.goto(url,{waitUntil:'commit'});
  await page.getByRole('heading',{name:'接続できませんでした。',exact:true}).waitFor({timeout:20000});
  await page.getByText('サーバーの応答に時間がかかっています。接続を確認し、もう一度お試しください。',{exact:true}).waitFor();
  await page.getByRole('button',{name:'もう一度読み込む',exact:true}).click();await page.locator('.date-bar').waitFor();
 });
 await scenario('gateway-response',async({page,url})=>{
  let first=true;await page.route('**/api/bootstrap',async route=>{
   if(first){first=false;await route.fulfill({status:502,contentType:'text/html',body:'<html>Bad gateway</html>'});}
   else await route.continue();
  });
  await page.goto(url);await page.getByRole('heading',{name:'接続できませんでした。',exact:true}).waitFor();
  await page.getByText('サーバーの応答を読み込めませんでした。接続を確認して、もう一度お試しください。',{exact:true}).waitFor();
  await page.getByRole('button',{name:'もう一度読み込む',exact:true}).click();await page.locator('.date-bar').waitFor();
 });
} finally { await browser.close(); }
