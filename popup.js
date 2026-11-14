const $ = id => document.getElementById(id);
async function send(type, extra={}) { return chrome.runtime.sendMessage({ type, ...extra }); }
function render(s) {
  $("status").textContent = (s.status || "idle").replace(/^./, c=>c.toUpperCase());
  $("counter").textContent = `${Math.min(s.index || 0, s.queue?.length || 0).toLocaleString()} / ${(s.queue?.length || 0).toLocaleString()}`;
  $("progress").max = Math.max(1, s.queue?.length || 0); $("progress").value = Math.min(s.index || 0, s.queue?.length || 0);
  const c=s.counts||{}; $("counts").textContent = `${(c.unliked||0).toLocaleString()} unliked · ${(c.repostsUndone||0).toLocaleString()} reposts undone · ${(c.deleted||0).toLocaleString()} deleted · ${(c.skipped||0).toLocaleString()} skipped · ${(c.errors||0).toLocaleString()} errors`;
  $("logs").innerHTML = (s.logs||[]).slice(-100).reverse().map(x=>`<li><time>${escapeHtml(x.at)}</time> — ${escapeHtml(x.message)}</li>`).join("");
  $("notice").textContent = s.status === "halted" ? "Stopped for review. Check the X tab before resuming." : s.status === "error" ? "The run stopped after an extension error. Check the activity log." : s.status === "running" && s.waitingUntil ? `Next post after about ${Math.max(0,Math.ceil((s.waitingUntil-Date.now())/1000))} seconds.` : "";
  if (s.username) $("username").value=s.username; if (s.dryRun !== undefined) $("dryRun").checked=!!s.dryRun;
}
function escapeHtml(s){return String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;","'":"&#39;"}[c]));}
async function importFile(file,kind){if(!file)return; $("importInfo").textContent=`Reading ${file.name}…`;const text=await file.text();const r=await send("IMPORT",{text,kind});$("importInfo").textContent=r.ok?`Imported ${r.count.toLocaleString()} ${kind === "like" ? "likes" : "tweets"}; queue now has ${r.total.toLocaleString()} items.`:r.error;}
$("tweetsFile").addEventListener("change",e=>importFile(e.target.files[0],"tweet"));$("likesFile").addEventListener("change",e=>importFile(e.target.files[0],"like"));
$("start").onclick=async()=>{const min=Math.max(30,Number($("minDelay").value)||30),max=Math.max(min,Number($("maxDelay").value)||min);const r=await send("START",{username:$ ("username").value.trim().replace(/^@/,""),dryRun:$("dryRun").checked,minDelay:min,maxDelay:max,actions:{unlike:$("unlike").checked,undoRepost:$("undo").checked,deleteOwn:$("delete").checked}});if(!r.ok)$("notice").textContent=r.error;};
$("pause").onclick=()=>send("PAUSE");$("resume").onclick=()=>send("RESUME");$("stop").onclick=()=>send("STOP");$("clearLogs").onclick=async()=>{const s=await send("CLEAR_LOGS");};
chrome.runtime.onMessage.addListener(m=>{if(m.type==="STATE")render(m.state);});send("GET_STATE").then(render);
