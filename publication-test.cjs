const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const {DB,db}=require('./test-d1.cjs').editorialD1();
db.exec(`CREATE TABLE subscribers(id INTEGER PRIMARY KEY,status TEXT,email TEXT,created_at TEXT,confirm_hash TEXT,confirm_expires_at TEXT,unsubscribe_hash TEXT,consent_source TEXT,confirmed_at TEXT);
 CREATE TABLE email_events(event_type TEXT,subscriber_id INTEGER,timestamp TEXT,detail TEXT);
 CREATE TABLE email_queue(edition_id INTEGER,subscriber_id INTEGER,status TEXT DEFAULT 'queued',attempts INTEGER NOT NULL DEFAULT 0,UNIQUE(edition_id,subscriber_id));
 CREATE TABLE related_news(candidate_id TEXT,published_at TEXT,verified_at TEXT);
 CREATE TABLE company_mappings(applicant_norm TEXT);
 INSERT INTO subscribers(id,status) VALUES(1,'active');`);
const os=require('node:os'),path=require('node:path');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'tickerdocket-publication-'));
const bundle=path.join(dir,'worker.mjs');
require('node:child_process').execFileSync(process.execPath,['build-worker.cjs',bundle]);
const root=fs.readFileSync(bundle,'utf8').replace(/^export \{[^\n]*$/m,'');
const ctx=vm.createContext({console,Response,Request,Headers,URL,Date,Map,Set,Intl,crypto,TextEncoder,TextDecoder,Blob,CompressionStream,DecompressionStream,AbortSignal,AbortController,FormData,setTimeout,clearTimeout,fetch(){throw Error('No network allowed');}});
vm.runInContext(root,ctx);
fs.rmSync(dir,{recursive:true,force:true});
async function run() {
 await ctx.ensurePipeline(DB);
 const names=await ctx.exactSECApplicants(['THE PROCTER AND GAMBLE COMPANY','THE AMBIGUOUS COMPANY'],async()=>Response.json({
   fields:['cik','name','ticker','exchange'],data:[[80424,'PROCTER & GAMBLE Co','PG','NYSE'],[10,'Ambiguous Inc','AMB','NYSE'],[11,'The Ambiguous Ltd','AMG','Nasdaq']]}));
 assert.equal(names.get('THE PROCTER AND GAMBLE COMPANY').ticker,'PG');
 assert.equal(names.has('THE AMBIGUOUS COMPANY'),false);
 const now='2026-11-25T14:00:00.000Z',day='2026-11-25';
 ctx.nowISO=()=>now;
 const keys=vm.runInContext('EXPECTED_SOURCES',ctx);
 for(const source of keys) db.prepare('INSERT INTO sync_runs(source,started_at,ended_at,status) VALUES(?,?,?,?)').run(source,now,now,'ok');
 const add=db.prepare(`INSERT INTO candidates(id,source,source_url,title,agency,event_type,action_date,first_seen_local,first_seen_at,status,
 ticker,issuer,company_evidence_url,impact_evidence_url,impact_note,approved_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
 const row=n=>['test:'+n,'FDA drugs','https://www.fda.gov/'+n,'Sample '+n,'FDA','FDA approval',day,day,now,'verified','EX','Example Inc.','https://www.sec.gov/','https://www.fda.gov/'+n,'Documented and verified issuer and impact for the sample.',now];
 for(let i=0;i<155;i++) add.run(...row(i));
 // Failure inside the transaction must roll back the edition header, all items and mail queue.
 db.exec("CREATE TRIGGER fail_publication BEFORE INSERT ON edition_items WHEN NEW.candidate_id='test:2' BEGIN SELECT RAISE(ABORT,'simulated failure'); END");
 await assert.rejects(ctx.publish({DB},'morning',{day}),/simulated failure/);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM editions').get().n,0);
 db.exec('DROP TRIGGER fail_publication');
 const pub=await ctx.publish({DB},'morning',{day});
 assert.equal(pub.items,155);assert.equal(db.prepare('SELECT COUNT(*) n FROM edition_items').get().n,155);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM email_queue').get().n,1);
 assert((await ctx.publish({DB},'morning',{day})).already_published);
 const later=row('later');later[8]='2026-11-25T15:00:00.000Z';later[15]=later[8];add.run(...later);
 const env={DB,TURNSTILE_SITE_KEY:'public-key',TURNSTILE_SECRET:'test',EMAIL_POSTAL_ADDRESS:'test',BREVO_API_KEY:'test',EMAIL_LINK_SECRET:'test'};
 const api=await (await ctx.feed(new Request('https://tickerdocket.com/api/feed'),env)).json();assert.equal(api.items.length,155);
 const realLocal=ctx.localTime;
 ctx.localTime=()=>({day,hour:8,minute:5,weekday:'Wed'});
 db.prepare("INSERT INTO editions(id,local_date,kind) VALUES(900,'2026-11-20','morning'),(901,'2026-11-25','closing')").run();
 db.prepare("INSERT INTO subscribers(id,status) VALUES(2,'active'),(3,'inactive'),(4,'active')").run();
 db.prepare("INSERT INTO email_queue(edition_id,subscriber_id,status,attempts) VALUES(900,1,'failed',3),(900,2,'queued',0),(901,1,'queued',0),(?,3,'queued',0),(?,2,'failed',2),(?,4,'failed',3)").run(pub.edition_id,pub.edition_id,pub.edition_id);
 const queue=await ctx.status(env);
 assert.equal(queue.pending_emails,2);assert.equal(queue.exhausted_emails,2);
 ctx.localTime=()=>({day,hour:12,minute:0,weekday:'Wed'});
 assert.equal((await ctx.status(env)).pending_emails,0);
 ctx.localTime=realLocal;
 db.exec("DELETE FROM email_queue WHERE edition_id IN (900,901) OR subscriber_id IN (2,3,4); DELETE FROM editions WHERE id IN (900,901)");
 const home=await ctx.renderHome(new Request('https://tickerdocket.com/'),env);assert.equal(home.status,200);
 const html=await home.text();assert(html.includes('id="since-edition"'));assert(html.match(/<aside class="docket-board"[\s\S]*?<\/aside>/)[0].includes('test%3Alater'));assert(html.includes(keys.length+' of '+keys.length+' sources checked'));assert(html.includes('data-sitekey="public-key"'));
 assert.equal((await ctx.article(new Request('https://tickerdocket.com/story/test%3Alater'),env)).status,200);
 assert.equal((await ctx.article(new Request('https://tickerdocket.com/story/never-published'),env)).status,404);
 const index=await (await ctx.sitemap(env)).text();assert(index.includes('test%3Alater'));
 const off=await ctx.renderHome(new Request('https://tickerdocket.com/'),{DB});assert((await off.text()).includes('data-sitekey=""'));
 const request=data=>new Request('https://tickerdocket.com/api/subscribe',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
 assert.equal((await ctx.subscribe(request({email:'broken'}),env)).status,400);
 assert.equal((await ctx.subscribe(request({email:'subscriber@example.com',agree:false}),env)).status,400);
 let deliveries=0;
 ctx.fetch=async(url,options)=>{
   if (url.includes('turnstile')) return Response.json({success:options.body.get('response')==='mock-answer'});
   assert(url.startsWith('https://api.brevo.com/'));deliveries++;return Response.json({messageId:'local-only'});
 };
 const input={email:'subscriber@example.com',agree:true,turnstile:'mock-answer'};
 assert.equal((await ctx.subscribe(request(input),env)).status,200);assert.equal(deliveries,1);
 assert.equal(db.prepare("SELECT status FROM subscribers WHERE email='subscriber@example.com'").get().status,'pending');
 assert.equal(db.prepare("SELECT COUNT(*) n FROM email_events WHERE event_type='confirm_sent'").get().n,1);
 const health=await ctx.coveragePage(env);assert((await health.text()).includes('https://tickerdocket.com/coverage'));
 console.log('Passed atomic publication and retry, 155-item retrieval, queue-once, real-time story, homepage coverage, signup configuration and sitemap integration.');
}
async function weekendWindow() {
 const {DB,db}=require('./test-d1.cjs').editorialD1();
 db.exec('CREATE TABLE subscribers(id,status); CREATE TABLE email_queue(edition_id,subscriber_id)');
 const friday='2026-12-11T14:00:22.125Z',close='2026-12-11T22:30:16.640Z',monday='2026-12-14T14:00:25.234Z';
 const publish=async stamp=>{
   ctx.nowISO=()=>stamp;
   const local=ctx.localTime(new Date(stamp)),kind=ctx.schedulePlan(local).publish;
   assert.equal(kind,stamp===close?'closing':'morning');
   return ctx.publish({DB},kind,local);
 };
 await publish(friday);
 // Same URL on two feeds and a later scan is one candidate, even at the cutoff minute.
 const url='https://www.prnewswire.com/news-releases/example-2.html';
 const rss='<rss><item><title>Example Receives FDA Complete Response Letter</title><link>'+url+'</link><pubDate>Fri, 11 Dec 2026 22:30:00 +0000</pubDate></item></rss>';
 for(const stamp of ['2026-12-11T22:30:10.000Z','2026-12-11T23:00:11.392Z']) {
   ctx.nowISO=()=>stamp;
   await ctx.scanDisclosures({DB},new Date(stamp),'2026-12-11',async()=>new Response(rss),
     {names:['PR Newswire Policy','PR Newswire Health']});
   if(stamp<close) assert.equal((await publish(close)).items,0);
 }
 const id='lead:'+await ctx.digest(url);
 assert.deepEqual(db.prepare('SELECT id FROM candidates').all().map(r=>r.id),[id]);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM discovery_checks').get().n,4);
 const verify=db.prepare(`UPDATE candidates SET status='verified',ticker='EX',issuer='Example',approved_at=?,
   impact_note='Confirmed action for Example',company_evidence_url='https://www.sec.gov/',impact_evidence_url=source_url
   WHERE id=?`);
 verify.run(monday,id);
 // A prior boundary is exclusive, the snapshot instant inclusive, future approvals unavailable.
 for(const stamp of [friday,'2026-12-14T14:00:25.235Z']) {
   db.prepare("INSERT INTO candidates(id,first_seen_at,source_url,status) VALUES(?,?,?,'pending')").run(stamp,friday,url+'-other');
   verify.run(stamp,stamp);
 }
 const edition=await publish(monday);
 assert.equal(edition.cutoff,friday);
 assert.equal(edition.items,1);
 assert.equal(db.prepare('SELECT candidate_id FROM edition_items WHERE edition_id=?').get(edition.edition_id).candidate_id,id);
 assert.equal((await publish(close)).already_published,true);
 assert.equal(db.prepare("SELECT count(*) n FROM edition_items WHERE edition_id IN (SELECT id FROM editions WHERE kind='closing')").get().n,0);
 console.log('Passed fixed Central slots, weekend window, delayed verification, duplicate feed and immutable closing tests.');
}
run().then(weekendWindow).catch(e=>{console.error(e);process.exitCode=1;});
