const $ = id => document.getElementById(id);
let hydrated = false;
let saveTimer;
async function send(type, extra={}) { return chrome.runtime.sendMessage({ type, ...extra }); }
function range(minId, maxId) {
  const min = Math.max(1, Number($(minId).value) || 30);
  const max = Math.max(min, Number($(maxId).value) || min);
  $(minId).value = String(min); $(maxId).value = String(max);
  return { minDelay: min, maxDelay: max };
}
function archivePrefsFromForm() {
  return { includeArchiveReposts: $("includeArchiveReposts").checked, unlike: $("archiveUnlike").checked, undoRepost: $("archiveUndo").checked, deleteOwn: $("archiveDelete").checked, reuseSameTab: $("reuseTab").checked, ...range("archiveMin", "archiveMax") };
}
function timelinePrefsFromForm() {
  return { unlikePosts: $("unlikePosts").checked, deleteTweets: $("deleteTweets").checked, deleteReposts: $("deleteReposts").checked, protectReposts: $("protectReposts").checked, deleteBefore: $("deleteBefore").value, deleteAfter: $("deleteAfter").value, protectedKeywords: $("protectedKeywords").value, keywordMatchType: $("keywordMatchType").value, replyMode: $("replyMode").value, ...range("timelineMin", "timelineMax") };
}
function hydrate(s) {
  const a=s.archivePrefs||{}, t=s.timelinePrefs||{};
  if (s.username) $("username").value=s.username;
  $("dryRun").checked = s.dryRun !== false;
  $("includeArchiveReposts").checked=a.includeArchiveReposts !== false; $("archiveUnlike").checked=a.unlike !== false; $("archiveUndo").checked=a.undoRepost !== false; $("archiveDelete").checked=a.deleteOwn !== false;
  $("reuseTab").checked=a.reuseSameTab !== false; $("newTab").checked=a.reuseSameTab === false;
  $("archiveMin").value=String(a.minDelay||30); $("archiveMax").value=String(a.maxDelay||90);
  $("unlikePosts").checked=!!t.unlikePosts; $("deleteTweets").checked=t.deleteTweets !== false; $("deleteReposts").checked=t.deleteReposts !== false; $("protectReposts").checked=!!t.protectReposts;
  $("deleteBefore").value=t.deleteBefore||""; $("deleteAfter").value=t.deleteAfter||""; $("protectedKeywords").value=t.protectedKeywords||"";
  $("keywordMatchType").value=t.keywordMatchType||"partial"; $("replyMode").value=t.replyMode||"all";
  $("timelineMin").value=String(t.minDelay||30); $("timelineMax").value=String(t.maxDelay||90);
}
function render(s) {
  if (!hydrated) { hydrate(s); hydrated=true; }
  $("status").textContent = (s.status || "idle").replace(/^./, c=>c.toUpperCase());
  const loaded=s.mode==="loaded", total=loaded?(s.loadedStats?.total||0):(s.queue?.length||0), current=loaded?(s.loadedStats?.processed||0):(s.index||0), c=loaded?(s.loadedStats||{}):(s.counts||{});
  $("counter").textContent=`${Math.min(current,total).toLocaleString()} / ${total.toLocaleString()}`;
  $("progress").max=Math.max(1,total); $("progress").value=Math.min(current,total);
  $("counts").textContent=`${c.unliked||0} unliked · ${c.repostsUndone||0} reposts undone · ${c.deleted||0} deleted · ${c.skipped||0} skipped · ${c.errors||0} errors`;
  $("logs").innerHTML=(s.logs||[]).slice(-100).reverse().map(x=>`<li><time>${escapeHtml(x.at)}</time> — ${escapeHtml(x.message)}</li>`).join("");
  $("notice").textContent=s.status==="halted"?"Stopped for review. Check the X tab before resuming.":s.status==="error"?"The run stopped after an extension error. Check the activity log.":s.status==="running"&&s.waitingUntil?`Next post after about ${Math.max(0,Math.ceil((s.waitingUntil-Date.now())/1000))} seconds.`:"";
}
function escapeHtml(s){return String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;","'":"&#39;"}[c]));}
function switchTab(name) {
  const archive=name==="archive";
  $("archivePanel").classList.toggle("hidden",!archive); $("timelinePanel").classList.toggle("hidden",archive);
  $("archiveTab").classList.toggle("active",archive); $("timelineTab").classList.toggle("active",!archive);
  $("archiveTab").setAttribute("aria-selected",String(archive)); $("timelineTab").setAttribute("aria-selected",String(!archive));
}
$("archiveTab").onclick=()=>switchTab("archive"); $("timelineTab").onclick=()=>switchTab("timeline");
function persistPrefs(){clearTimeout(saveTimer);saveTimer=setTimeout(()=>send("SAVE_PREFS",{archivePrefs:archivePrefsFromForm(),timelinePrefs:timelinePrefsFromForm()}),250);}
for(const id of ["includeArchiveReposts","archiveUnlike","archiveUndo","archiveDelete","reuseTab","newTab","archiveMin","archiveMax","unlikePosts","deleteTweets","deleteReposts","protectReposts","deleteBefore","deleteAfter","protectedKeywords","keywordMatchType","replyMode","timelineMin","timelineMax"]) $(id).addEventListener("change",persistPrefs);
$("protectedKeywords").addEventListener("input",persistPrefs); $("archiveMin").addEventListener("input",persistPrefs); $("archiveMax").addEventListener("input",persistPrefs); $("timelineMin").addEventListener("input",persistPrefs); $("timelineMax").addEventListener("input",persistPrefs);
$("tweetsFile").addEventListener("change",async e=>{const f=e.target.files[0];if(!f)return;$("importInfo").textContent=`Reading ${f.name}…`;const result=await send("IMPORT",{text:await f.text(),kind:"tweet",includeArchiveReposts:$("includeArchiveReposts").checked});$("importInfo").textContent=result.ok?`Imported ${result.count.toLocaleString()} tweets${result.omitted?`; excluded ${result.omitted.toLocaleString()} repost entries`:""}; queue now has ${result.total.toLocaleString()} items.`:result.error;});
$("likesFile").addEventListener("change",async e=>{const f=e.target.files[0];if(!f)return;$("importInfo").textContent=`Reading ${f.name}…`;const result=await send("IMPORT",{text:await f.text(),kind:"like"});$("importInfo").textContent=result.ok?`Imported ${result.count.toLocaleString()} likes; queue now has ${result.total.toLocaleString()} items.`:result.error;});
$("startArchive").onclick=async()=>{const tabs=await chrome.tabs.query({active:true,lastFocusedWindow:true});const archivePrefs=archivePrefsFromForm();const result=await send("START",{username:$("username").value.trim().replace(/^@/,""),dryRun:$("dryRun").checked,reuseTabId:tabs[0]?.id,archivePrefs});if(!result.ok)$("notice").textContent=result.error;};
$("startTimeline").onclick=async()=>{const timelinePrefs=timelinePrefsFromForm();if(timelinePrefs.deleteBefore&&timelinePrefs.deleteAfter&&timelinePrefs.deleteAfter>=timelinePrefs.deleteBefore){$("notice").textContent="The after date must be earlier than the before date.";return;}const tabs=await chrome.tabs.query({active:true,lastFocusedWindow:true});const result=await send("START_LOADED",{username:$("username").value.trim().replace(/^@/,""),dryRun:$("dryRun").checked,tabId:tabs[0]?.id,timelinePrefs});if(!result.ok)$("notice").textContent=result.error;};
$("pause").onclick=()=>send("PAUSE"); $("resume").onclick=()=>send("RESUME"); $("stop").onclick=()=>send("STOP"); $("clearLogs").onclick=()=>send("CLEAR_LOGS");
chrome.runtime.onMessage.addListener(m=>{if(m.type==="STATE")render(m.state);});send("GET_STATE").then(render);
