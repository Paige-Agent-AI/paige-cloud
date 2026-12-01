const app = document.querySelector("#app");
const modal = document.querySelector("#modal");
document.body.prepend(document.querySelector("#assets").content.cloneNode(true));
const mediaSmall = matchMedia("(max-width:680px)");
const mediaDock = matchMedia("(min-width:1171px) and (min-height:850px)");
const companies = [
  {id:"ask-paige", name:"Ask PAIGE", icon:"paige", sector:"Conversation"},
  {id:"agent-ai", name:"PAIGE Agent AI", icon:"cpu", sector:"Agents"},
  {id:"folio", name:"PAIGE Folio", icon:"file", sector:"Documents"},
  {id:"intelligence", name:"PAIGE Intelligence", icon:"pulse", sector:"Intelligence"},
  {id:"maps", name:"PAIGE Maps", icon:"atlas", sector:"Geospatial"},
  {id:"secure", name:"PAIGE Secure", icon:"shield", sector:"Security"}
];
const navGroups = [
  ["Workspace", [["overview","Mission Control","atlas"],["organizations","Organizations & members","org"],["projects","Projects & applications","grid"],["environments","Environments","box"],["leases","Workspaces","dock",true]]],
  ["Build & Ship", [["repositories","Repository connections","branch"],["deployments","Deployments","rocket"],["compute","Infrastructure / compute","cpu"],["domains","Domains & Edge","graph",true]]],
  ["Backend services", [["databases","Databases","box",true],["storage","Object storage","box",true],["functions","APIs & functions","cpu",true],["events","Events, queues & jobs","pulse",true],["configuration","Configuration","grid"],["secrets","Secrets & credentials","lock",true]]],
  ["Operate", [["execution","Agent execution","paige",true],["observability","Observability","pulse"],["recovery","Incidents & recovery","shield",true],["backups","Backups & restore","clock",true],["usage","Usage & costs","pulse",true]]],
  ["Manage", [["developer","Developer Platform","branch"],["security","Security & access","shield",true]]]
];
const destinations = navGroups.flatMap(([group, links]) => links.map(([id, name, glyph, unavailable]) => ({id,name,glyph,unavailable,group})));
const destination = id => destinations.find(item => item.id === id);
const stateLabels = {ready:"Snapshot reference","no-org":"No organization", loading:"Loading", stale:"Stale", error:"Load failed", denied:"Restricted", expired:"Session expired", unavailable:"Unavailable", offline:"Offline"};
const fixtures = {
  "no-org":["org","No organization yet","This account has no authorized organization in this example. Use a verified invitation or review organization setup to continue.","Return to sample organization"],
  loading:["clock","Loading registry","Waiting for the selected company or organization registry. Counts and dependencies will appear after the read succeeds.","Cancel"],
  stale:["clock","Registry snapshot is stale","Keep the retained snapshot visible with its timestamp. Revalidate before relying on the current scope or starting an action.","Refresh sample"],
  error:["info","Registry read failed","The selected registry could not be read. Retry inside the same scope or return to the organization.","Retry sample"],
  denied:["lock","This workspace is restricted","Return to an authorized workspace. Resource names, discussions and cached evidence from the restricted scope are hidden.","Return to organization"],
  expired:["lock","Your session expired","The workspace and PAIGE context are cleared. Sign in again and revalidate the destination before restoring it.","Reset session sample"],
  unavailable:["info","Registry is unavailable","You can still use manually available navigation. This experience cannot confirm resources for the selected scope.","Return to organization"],
  offline:["info","Connection lost","Refresh when back online. Existing workspace selection is retained, but current evidence cannot be read.","Retry sample"]
};
const chartOrg = [[20,27],[50,19],[80,28],[19,69],[50,79],[81,69]];
const graphOrg = [[18,22],[50,18],[82,22],[18,72],[50,81],[82,72]];
const companyLayers = [
  {id:"repositories",name:"Repository",detail:"Connection state unknown",icon:"branch",x:18,y:36},
  {id:"projects",name:"Applications",detail:"No apps registered",icon:"grid",x:50,y:25},
  {id:"environments",name:"Environments",detail:"No environments registered",icon:"box",x:82,y:36},
  {id:"deployments",name:"Deployments",detail:"No release evidence",icon:"rocket",x:26,y:75},
  {id:"compute",name:"Compute",detail:"No workload evidence",icon:"cpu",x:74,y:75}
];
const scope = { company:"", page:"overview", view:mediaSmall.matches?"List":"Atlas", selected:"ask-paige", scenario:"ready", side:"inspector", commTarget:"hub", communications:{}, zoom:100, x:0, y:0, focus:false, theme:"dark", reduce:false, filter:"", draft:{}, reply:{}, openNote:null };
let lastDialogTrigger = "";
let lastMobileTrigger = "inspect-mobile";
const esc = value => String(value).replace(/[&<>"']/g, ch => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[ch]));
const icon = (name, extra = "") => '<svg class="ico '+extra+'" aria-hidden="true"><use href="#i-'+name+'"></use></svg>';
const company = () => companies.find(item => item.id === scope.company);
const consumerWalkthroughs=Object.freeze({
  solo:{company:"PAIGE Agent AI",app:"Solo",organization:"PAIGE Walkthrough",invite:"PAIGE Partner Lab",
    repository:"solo-sample",commit:"demo-solo-a81",unreviewed:"feature/solo",
    service:"PAIGE Spine",purpose:"Its runtime and access for this workload require qualification.",
    sourceEvidence:"Sample service contract"},
  "ask-paige":{company:"Ask PAIGE",app:"Ask PAIGE",organization:"Ask PAIGE Walkthrough",invite:"Ask PAIGE Review Lab",
    repository:"ask-paige-sample",commit:"demo-ask-419",unreviewed:"feature/conversation",
    service:"PAIGE Spine",purpose:"The conversational workload needs a scoped Spine contract for workspace context. That grant is pending.",
    sourceEvidence:"Sample service contract"},
  folio:{company:"PAIGE Folio",app:"Folio Files",organization:"PAIGE Folio Walkthrough",invite:"Folio Review Lab",
    repository:"folio-files-sample",commit:"demo-folio-370",unreviewed:"feature/file-intake",
    service:"Document Production",purpose:"Folio Files needs a qualified document-processing contract for this workload. That grant is pending.",
    sourceEvidence:"Sample service contract"}
});
const requestedWalkthrough=new URLSearchParams(location.search).get("walkthrough");
const firstWalkthroughKey=Object.hasOwn(consumerWalkthroughs,requestedWalkthrough)?requestedWalkthrough:"solo";
const firstWalkthrough=consumerWalkthroughs[firstWalkthroughKey];
const accessFixtureStorageKey="paige-public-experience-access-v1-"+(Object.hasOwn(consumerWalkthroughs,requestedWalkthrough)?firstWalkthroughKey:"workspace");
function readAccessFixture(){
  try{return JSON.parse(sessionStorage.getItem(accessFixtureStorageKey))||{};}
  catch{return {};}
}
const initialAccessFixture=readAccessFixture();
const deniedCompanies=new Set(companies.filter(item=>Array.isArray(initialAccessFixture.denied)&&initialAccessFixture.denied.includes(item.id)).map(item=>item.id));
const authorizedCompanies=()=>companies.filter(item=>!deniedCompanies.has(item.id));
let expiredWorkspace=initialAccessFixture.expired===true;
let missingWorkspace=initialAccessFixture.missing===true;
let firstAccessPreview=initialAccessFixture.firstAccess===true;
let firstEnrollment=initialAccessFixture.firstEnrollment===true||firstAccessPreview;
function storeAccessFixture(){
  try{sessionStorage.setItem(accessFixtureStorageKey,JSON.stringify({denied:[...deniedCompanies],expired:expiredWorkspace,missing:missingWorkspace,firstAccess:firstAccessPreview,firstEnrollment,firstWorkspace}));}
  catch{/* The fixture continues in memory if browser storage is unavailable. */}
}
function recordAccessScenario(value){
  if(value==="denied"&&scope.company)deniedCompanies.add(scope.company);
  else if(value==="expired")expiredWorkspace=true;
  else if(value==="no-org")missingWorkspace=true;
  else return;
  storeAccessFixture();
}
const registryChatPreferences=new Map();
function registryChatPreference(){
  const key=scope.company||"organization";
  if(!registryChatPreferences.has(key))registryChatPreferences.set(key,{closed:false,target:"hub"});
  return registryChatPreferences.get(key);
}
function clearRevokedWorkspace(companyId){
  if(!companyId)return;
  for(const state of [scope.draft,scope.reply,scope.communications]){
    for(const key of Object.keys(state)){
      if(key.startsWith(companyId+"/")||key==="organization/"+companyId||
        key.startsWith("/release-reference/orgMembers/")&&key.endsWith("/"+companyId))delete state[key];
    }
  }
  registryChatPreferences.delete(companyId);
  const orgPreference=registryChatPreferences.get("organization");
  if(orgPreference?.target===companyId)orgPreference.target="hub";
}
const isOrgOverview=()=>scope.page==="overview"&&!scope.company;
const scopeName = () => company()?.name || "Organization Mission Control";
const protect = () => ["denied","expired"].includes(scope.scenario);
const statusIcon = {ready:"file","no-org":"org",loading:"clock",stale:"clock",error:"info",denied:"lock",expired:"lock",unavailable:"info",offline:"info"};
function button(caption, glyph, action, settings = {}) {
  const cl = settings.cl ?? "btn";
  return '<button type="button" class="'+cl+'" data-key="'+esc(settings.key||action)+'" data-do="'+action+'"'+(settings.value!==undefined?' data-value="'+esc(settings.value)+'"':'')+(settings.title?' title="'+esc(settings.title)+'" aria-label="'+esc(settings.title)+'"':'')+(settings.current?' aria-current="'+esc(settings.current)+'"':"")+(settings.pressed!==undefined?' aria-pressed="'+settings.pressed+'"':'')+(settings.disabled?' disabled':'')+'>'+(glyph?icon(glyph):'')+(caption?'<span>'+caption+'</span>':'')+'</button>';
}
function tag(text, glyph = "", kind = "") {
  return '<span class="tag '+kind+'">'+(glyph?icon(glyph):"")+text+'</span>';
}
function announce(text){document.querySelector("#announcement").textContent = text;}
function focusKey(key){
  if (!key) return;
  const target = [...document.querySelectorAll("[data-key]")].find(item=>item.dataset.key===key && item.offsetParent);
  if(target) target.focus({preventScroll:true});
}
function selectForScope(){return scope.company?"projects":authorizedCompanies()[0]?.id||"hub";}
function syncOverviewChat(){
  if(scope.page!=="overview"||!["ready","stale"].includes(scope.scenario))return;
  const preference=registryChatPreference();
  const entries=company()?companyLayers:authorizedCompanies();
  scope.commTarget=entries.some(item=>item.id===preference.target)?preference.target:"hub";
  if(mediaDock.matches&&!preference.closed&&(!scope.communications[convoKey()]||comm().layout==="auto"))scope.side="paige";
}
function resetPresentation(){
  scope.releaseView=""; scope.page="overview"; scope.selected=selectForScope(); scope.filter=""; scope.commTarget="hub"; scope.zoom=100; scope.x=scope.y=0; scope.side="inspector"; scope.focus=false;
}
function changeScope(id, push = true) {
  scope.company=!missingWorkspace&&companies.some(item=>item.id===id)?id:"";
  scope.scenario=missingWorkspace?"no-org":expiredWorkspace?"expired":deniedCompanies.has(scope.company)?"denied":"ready";
  resetPresentation();
  scope.view=mediaSmall.matches?"List":"Atlas";
  syncOverviewChat();
  const target=scope.company?"#company/"+scope.company:"#organization";
  if(push){
    const url=new URL(location.href);
    if(["denied","expired","no-org"].includes(url.searchParams.get("state")))url.searchParams.delete("state");
    url.hash=target;
    if(url.href!==location.href)history.pushState(null,"",url);
  }
  render();
  document.querySelector("h1")?.focus({preventScroll:true});
  announce(["ready","stale"].includes(scope.scenario)?scopeName()+" opened":stateLabels[scope.scenario]);
}
function switchPage(id, push = true){
  if(!destination(id)) return;
  if(id==="deployments"&&relPermitted("deployments")&&!journeyReceipt()&&["ready","stale"].includes(scope.scenario)){relOpen("deployments");return;}
  if(id==="compute"&&relPermitted("compute")&&["ready","stale"].includes(scope.scenario)){relOpen("compute");return;}
  if(id==="repositories"&&relPermitted("repoConnections")&&["ready","stale"].includes(scope.scenario)){relOpen("repoConnections");return;}
  if(id==="leases"&&relPermitted("leases")&&["ready","stale"].includes(scope.scenario)){relOpen("leases");return;}
  if(id==="environments"&&relPermitted("environments")&&["ready","stale"].includes(scope.scenario)){relOpen("environments");return;}
  scope.page=id;
  scope.releaseView="";
  scope.side="inspector";
  scope.focus=false;
  syncOverviewChat();
  if(push) history.pushState(null,"",(scope.company?"#company/"+scope.company:"#organization")+(id==="overview"?"":"/"+id));
  render();
  document.querySelector("h1")?.focus({preventScroll:true});
  announce(id==="foundation"?"Design system":destination(id)?.name);
}
function readLocation() {
  const parts=location.hash.slice(1).split("/");
  if(parts[0]==="product-reference"){scope.page="product";return;}
  const firstRoute=parts[0]==="organization"&&firstWorkspaceRoutes.has(parts[1]);
  if(firstAccessPreview&&firstRoute)entry.closed=false;
  if(firstEnrollment&&expiredWorkspace&&!firstAccessPreview&&!entry.closed){
    entry.preferNew=true;
    setEntry("email");
    entry.closed=true;
    scope.page="access";
    return;
  }
  if(parts[0]==="account-reference"||entry.closed){
    resetAccessContext();
    if(parts[0]==="account-reference" && !entry.closed){entry.preferNew=firstAccessPreview;setEntry("email");}
    entry.closed=true;
    scope.page="access";
    return;
  }
  if(firstAccessPreview){
    scope.company="";
    scope.scenario="ready";
    scope.page=firstWorkspacePage(firstRoute?parts[1]:"first-access");
    if(parts[0]==="company"||parts[1]==="first-app"&&firstWorkspace?.role==="viewer"){
      firstRouteNotice="This view is unavailable in your current workspace.";
    }
    if(location.hash!=="#organization/"+scope.page)history.replaceState(null,"","#organization/"+scope.page);
    return;
  }
  if(firstRoute&&parts[1]!=="meet"){
    resetAccessContext();
    entry.closed=true;
    setEntry("email");
    scope.page="access";
    return;
  }
  const id=parts[0]==="company" ? parts[1] : "";
  scope.company=!missingWorkspace&&companies.some(item=>item.id===id)?id:"";
  scope.scenario=missingWorkspace?"no-org":expiredWorkspace?"expired":parts[0]==="company"&&(!scope.company||deniedCompanies.has(scope.company))?"denied":"ready";
  resetPresentation();
  if(scope.scenario==="denied")clearRevokedWorkspace(scope.company);
  if(scope.scenario==="no-org")return;
  const path=parts[0]==="company"?parts[2]:parts[1];
  const requirement=parts[0]==="company"?parts[3]:parts[2];
  if(path==="intelligence"&&!protect()){
    scope.page=path;ib.room=requirement==="objective-room";ib.opsView=opsTab(requirement);
    const nested=parts.slice(scope.company?4:3).join("/");
    ib.studio=ib.room&&["studio","studio/time-travel","studio/guided-investigation"].includes(nested);
    ib.replayView=ib.studio?nested.split("/")[1]||"":"";
    ib.shareView=ib.room&&["collaboration","snapshot"].includes(nested)?nested:"";ibPrep();
    if(ib.room&&scope.company==="ask-paige"&&!objectiveRecord()){
      const query=ipContext();
      if(ipValid(query))objectiveRooms.set(ipKey(),Object.freeze({revision:1,query,table:false,
        steps:"Review the pinned source and freshness.\nCheck a second source for corroboration.\nRecord missing evidence and report the finding."}));
    }
    if(!objectiveActive()&&!ib.opsView)ibSyncPresence();
    return;
  }
  if((path==="meet"||path==="establish")&&!protect()){
    scope.page=path;
    if(journeyHold())scope.scenario=journeyHold();
    return;
  }
  if(destination(path)) {
    scope.page=path;
    if(path==="deployments"&&journeyHold())scope.scenario=journeyHold();
    scope.releaseView=Object.keys(relRoutes).find(key=>relPermitted(key)&&relRoutes[key].page===path&&relRoutes[key].slug===requirement)||"";
    if(path==="deployments"&&(!requirement&&!journeyReceipt()||requirement==="release-trail"&&!scope.releaseView)&&relPermitted("deployments"))scope.releaseView="deployments";
    if(path==="repositories"&&(!requirement||requirement==="source-integrity"&&!scope.releaseView)&&relPermitted("repoConnections"))scope.releaseView="repoConnections";
    if(path==="leases"&&!requirement&&relPermitted("leases"))scope.releaseView="leases";
    if(path==="environments"&&!requirement&&relPermitted("environments"))scope.releaseView="environments";
    if(relView()==="environments")envReadPath(parts[4],parts[5]);
  }
  syncOverviewChat();
}
function navLink(id, name, glyph, unavailable=false, status=false){
  const marker=id==="leases"&&relPermitted("leases")?'<small class="wl-preview-marker">Preview</small>':
    status?'<small>'+(unavailable?'Unavailable':'Source-defined')+'</small>':unavailable?icon("lock","sidebar-lock")+'<span class="sr">Unavailable</span>':"";
  return '<button class="navlink" type="button" data-do="page" data-key="page-'+id+'" data-value="'+id+'"'+(scope.page===id?' aria-current="page"':'')+'>'+icon(glyph)+'<span>'+name+'</span>'+marker+'</button>';
}
function globalShell(){
  const reviewScope=scope.page==="section-a"&&saScopedScenes.has(sa.id);
  const selected = scope.scenario==="no-org"?"No organization":protect()?"Restricted":reviewScope?"Reference":company()?.name||"All companies";
  const resumeVoice=!protect()&&scope.side!=="paige"&&["active","paused"].includes(scope.communications[convoKey()]?.voice);
  return '<header class="global"><button type="button" class="iconbtn onlymobile" aria-label="Open navigation" data-do="nav" data-key="nav">'+icon("menu")+'</button><div class="brand"><span class="brandmark">'+icon("cloud","cloud")+'</span><span class="label">PAIGE <span class="mobile-hide">Cloud</span></span></div><div class="scopec">'+
    '<button class="topselect scope-org" type="button" data-do="org" data-key="org"'+(scope.scenario==="expired"?' disabled':"")+' aria-label="Open organization Mission Control" title="Open organization Mission Control">'+icon("org")+'<span>Organization</span></button>'+
    '<button class="topselect" type="button" data-do="switcher" data-key="switcher"'+(scope.scenario==="expired"?' disabled':"")+' aria-label="'+(reviewScope?"Browse reference workspaces":"Switch company. Current scope "+esc(selected))+'">'+icon("grid")+'<span>'+esc(selected)+'</span>'+icon("chev")+'</button>'+
    '</div><div class="top-actions"><span class="preview-tag">Sample data</span>'+
    button('<span class="command-label">Commands</span> <kbd class="kbd">Ctrl K</kbd>',"search","commands",{cl:"btn command-btn",title:"Search commands and destinations",key:"commands-header",disabled:scope.scenario==="expired"})+
    button(resumeVoice?'<span class="label">Live preview</span>':'<span class="label">Ask PAIGE</span>',"paige","paige",{cl:"btn presence-btn",title:resumeVoice?"Resume PAIGE Live preview. Audio off.":"Ask PAIGE",key:"paige",value:resumeVoice?"resume":"global",pressed:scope.side==="paige",disabled:protect()||scope.scenario==="no-org"})+
    '<a class="iconbtn user" href="/experience/" title="All experiences" aria-label="All experiences">'+icon("grid")+'</a>'+'</div></header>';
}
function rail(){
  if(scope.scenario==="no-org")return '<aside class="rail"><div class="rail-title">'+icon("org")+'<div><b>No organization</b><small>Workspace access</small></div></div><nav aria-label="Account access">'+button("Sign in or use an invitation","user","access-start",{cl:"navlink",key:"no-org-account",value:"email"})+'</nav></aside>';
  return '<aside class="rail"><div class="rail-title">'+icon(company()?"grid":"org")+'<div><b>'+esc(protect()?"Restricted scope":company()?.name||"PAIGE Cloud")+'</b><small>'+(company()?"Company workspace":"Organization workspace")+'</small></div></div><nav aria-label="Workspace navigation">'+navGroups.map(([group,links])=>'<section class="rail-group"><h2>'+group+'</h2>'+links.map(([id,name,glyph, unavailable])=>navLink(id,name,glyph,unavailable)).join("")+'</section>').join("")+'</nav><div class="rail-foot">'+
    button("Search destinations","search","commands",{key:"commands-rail",disabled:scope.scenario==="expired"})+
    '</div></aside>';
}
function breadcrumb(title){
  const name=scope.page==="section-a"?"Design reference":protect()||scope.scenario==="no-org"?"":company()?.name||"Organization";
  const root=scope.scenario!=="expired"&&(company()||protect())?'<button type="button" data-do="org" data-key="return-org" title="Return to organization Mission Control" aria-label="Return to organization Mission Control">PAIGE Cloud</button>':'<span>PAIGE Cloud</span>';
  const item=(content)=>'<div class="path-item">'+icon("chev")+content+'</div>';
  const parent=scope.page==="intelligence"&&company()&&!protect()?'<button type="button" data-do="page" data-value="overview" data-key="intelligence-return">'+esc(name)+'</button>':'<span>'+esc(name)+'</span>';
  return '<div class="path">'+root+(name&&name!==title?item(parent):"")+
    item('<h1 class="context-title" id="workspace-title" tabindex="-1">'+esc(title)+'</h1>')+'</div>';
}
function heading(title, showStatus=false, actions=""){
  const status=showStatus?'<span class="scope-status '+scope.scenario+'">'+tag(stateLabels[scope.scenario],statusIcon[scope.scenario],scope.scenario==="ready"?"available":scope.scenario)+'</span>':"";
  return '<div class="heading"><div class="titleline">'+breadcrumb(title)+status+'</div>'+
    (actions?'<div class="heading-actions">'+actions+'</div>':"")+'</div>';
}
function ledger(){
  const rows = company() ? [
    ["grid","0 registered","Applications"],["box","0 registered","Environments"],["rocket","Unobserved","Serving release"],["clock","Nov 29, 17:01 UTC","Registry evidence receipt"]
  ] : [
    ["org",authorizedCompanies().length+" authorized","Company workspaces"],["grid","0 registered","Apps across these companies"],["pulse","Unobserved","Workload health"],["clock","Nov 29, 17:01 UTC","Registry evidence receipt"]
  ];
  return '<section class="ledger" aria-label="Scoped snapshot summary">'+rows.map(([i,v,l],index)=>'<div'+(index===0?' class="observed"':'')+'>'+icon(i)+'<strong>'+v+'</strong><small>'+l+'</small></div>').join("")+'</section>';
}
function companyTabs(){
  if(!company()|| protect()) return "";
  return '<nav class="scope-tabs" aria-label="Company management">'+[["overview","Overview"],["projects","Applications"],["repositories","Repository connections"],["environments","Environments"]].map(([id,l])=>'<button type="button" data-do="page" data-value="'+id+'" data-key="company-tab-'+id+'"'+(scope.page===id?' aria-current="page"':'')+'>'+l+'</button>').join("")+'</nav>';
}
const poly = points => points.map(p=>p.join(",")).join(" ");
const hex = (x,y,w,h) => [[x-w/2,y],[x-w*.29,y-h/2],[x+w*.29,y-h/2],[x+w/2,y],[x+w*.29,y+h/2],[x-w*.29,y+h/2]];
function territoryMarkup(cx,cy,w,h,{active=false,ready=false,empty=false,index=0}={}){
  const points=poly(hex(cx,cy,w,h));
  return '<polygon class="geo-border '+(active?"territory-active":ready?"territory-registry":empty?"empty":"open")+'" points="'+points+'"/><polygon class="geo-profile" points="'+poly(hex(cx,cy,w*.92,h*.86))+'"/><polygon class="geo-profile" style="opacity:.25" points="'+poly(hex(cx,cy,w*.79,h*.69))+'"/><path class="geo-profile" d="M'+(cx-w*.29)+' '+(cy-h/2)+'h18m'+(w*.58-35)+' '+h+'h17"/>';
}
function graticule(graph){
  const tracks = graph ? "" : Array.from({length:14},(_,i)=>{
    const y=24+i*29;
    return '<path d="M-95 '+(y+44)+' Q70 '+(y-25)+' 233 '+(y+15)+' T539 '+(y-20)+' T824 '+(y+21)+'"/>';
  }).join("");
  return '<pattern id="gridPattern" width="24" height="24" patternUnits="userSpaceOnUse"><circle cx="1" cy="1" r="1" class="map-dot"/></pattern><rect width="760" height="400" fill="url(#gridPattern)" opacity=".54"/>'+(graph?"":'<g class="geo-lines">'+tracks+'</g><path class="chart-decor" fill="none" d="M18 39V18h22m679 0h22v21M18 358v22h22m679 0h22v-22"/>');
}
function plot(entry, point, options={}){
  const {graph=false,hub=false,weak=false}=options;
  const chosen=entry.id===scope.selected;
  return '<button type="button" class="plot '+(graph?"graph ":"")+(hub?"hub ":"")+(weak?"weak ":"")+(!graph&&!hub?"territory-target":"")+'" data-do="select" data-value="'+entry.id+'" data-key="node-'+entry.id+'" aria-pressed="'+chosen+'" aria-label="'+esc(entry.name+(entry.detail?", "+entry.detail:""))+'" style="left:'+point[0]+'%;top:'+point[1]+'%">'+icon(entry.icon,entry.icon==="cloud"?"cloud":"")+'<span>'+entry.name+'</span>'+(entry.detail?'<small>'+entry.detail+'</small>':"")+'</button>';
}
function mapCanvas(graph){
  const isCompany=!!company();
  const items=(isCompany?companyLayers:authorizedCompanies()).filter(matchesWorkspaceFilter);
  const positions=items.map(item=>isCompany?[item.x,item.y]:(graph?graphOrg:chartOrg)[companies.indexOf(item)]);
  const hub={id:"hub",name:isCompany?company().name:"PAIGE Cloud",detail:isCompany?"Company registry":"Organization registry",icon:"cloud"};
  const entries=isCompany?items:items.map(item=>({...item,detail:graph?"Registered workspace":""}));
  const center=isCompany?[50,54]:[50,48];
  const h=[center[0]*7.6,center[1]*4];
  const svg='<svg class="'+(graph?"graph":"atlas")+'-geometry" viewBox="0 0 760 400" preserveAspectRatio="none" aria-hidden="true" xmlns="http://www.w3.org/2000/svg">'+graticule(graph)+
    positions.map(([x,y],i)=>{
      const cx=x*7.6,cy=y*4;
      const focus=entries[i].id===scope.selected;
      return '<path class="atlas-tether '+(focus?'selected':'')+'" d="'+(graph?'M '+h[0]+' '+h[1]+' H '+((h[0]+cx)/2)+' V '+cy+' H '+cx:'M '+h[0]+' '+h[1]+' L '+cx+' '+cy)+'"/>';
    }).join("")+(graph?"":positions.map(([x,y],i)=>territoryMarkup(x*7.6,y*4,isCompany?196:188,isCompany?92:91,{active:entries[i].id===scope.selected,empty:isCompany,index:i})).join("")+'<polygon class="atlas-ring" points="'+poly(hex(h[0],h[1],163,75))+'"/><polygon class="atlas-inner" points="'+poly(hex(h[0],h[1],151,65))+'"/>')+'</svg>';
  return '<div class="chart"><div class="chartzoom" style="transform:translate('+scope.x+'px,'+scope.y+'px) scale('+scope.zoom/100+')">'+svg+'<div class="chart-nodes">'+positions.map((point,i)=>plot(entries[i],point,{graph,weak:isCompany})).join("")+plot(hub,center,{graph,hub:true})+'</div></div>'+(!entries.length?'<p class="atlas-empty">No companies or resources match this filter.</p>':"")+'<div class="charttag">'+(isCompany?'Company registry · management surfaces':'Organization registry · accessible companies')+'</div><div class="charttools">'+button("","minus","zoomout",{cl:"iconbtn",title:"Zoom out"})+'<span class="mono" aria-live="polite">'+scope.zoom+'%</span>'+button("","plus","zoomin",{cl:"iconbtn",title:"Zoom in"})+button("Fit","","fit",{title:"Fit workspace to canvas"})+'</div></div>';
}
function matchesWorkspaceFilter(item){return item.name.toLowerCase().includes(scope.filter.trim().toLowerCase());}
function itemRows(){
  const items=(company()?companyLayers:authorizedCompanies()).filter(matchesWorkspaceFilter);
  return items.length?items.map(item=>'<button class="item-row" data-do="select" data-value="'+item.id+'" data-key="node-'+item.id+'" aria-pressed="'+(item.id===scope.selected)+'"><span class="row-ico">'+icon(item.icon)+'</span><span><b>'+item.name+'</b><small>'+esc(company()?item.detail:"Company workspace")+'</small></span>'+(company()?icon("chev"):'<span class="tag available">Inspect '+icon("arrow")+'</span>')+'</button>').join(""):'<p class="empty">No matching items in this scope.</p>';
}
function viewCanvas(){
  const graph=scope.view==="Graph";
  const views='<div class="seg" role="group" aria-label="Infrastructure views">'+[["Atlas","atlas"],["Graph","graph"],["List","list"]].map(([x,i])=>button(x,i,"view",{cl:"",value:x,key:"view-"+x,pressed:scope.view===x})).join("")+'</div>';
  return '<section class="panel canvaspanel" aria-labelledby="infra-title"><div class="panelhead"><div><h2 id="infra-title">Infrastructure '+(scope.view==="Atlas"?"Atlas":scope.view)+'</h2><span class="subtitle">'+(company()?"Scoped management surfaces":"Organization portfolio")+'</span></div><div class="toolrow">'+views+
    button("","max","focus",{cl:"iconbtn focus-btn",title:scope.focus?"Exit canvas focus":"Focus the infrastructure canvas",pressed:scope.focus})+'</div></div><div class="atlas-filter"><input type="search" class="field" id="filter" data-key="filter" aria-label="Filter this scope" placeholder="'+(company()?"Filter management areas…":"Filter companies…")+'" value="'+esc(scope.filter)+'"><span id="atlas-results-status" role="status"></span></div><div class="canvas">'+
    (scope.view==="List"?'<div class="listpad"><div id="list-results">'+itemRows()+'</div></div>':mapCanvas(graph))+'</div><footer class="canvasfoot"><span><i class="legend"></i>'+(company()?"Management groupings · no workload dependencies observed":"Registered relationships · no traffic shown")+'</span>'+
    ((!scope.focus)?button("Inspector","dock","inspect",{cl:"btn compact-inspect",key:"inspect-mobile"}):"")+
    (scope.view!=="List"?button("Evidence","file","evidence",{cl:"linkbtn hide-mobile"}):"")+'</footer></section>';
}



const commModes=[["text","Text"],["dictation","Dictation"],["live","PAIGE Live"]];
const commLayouts=[["auto","Dock"],["float","Float"],["expand","Expand"],["detach","Detach"]];
const commViews=[["conversation","Conversation"],["evidence","Evidence"],["files","Attachments"],["plan","Plan"],["artifacts","Artifacts"],["briefing","Briefing"]];
const commDefaults=()=>({mode:"text",layout:"auto",view:"conversation",menu:false,voice:"off",muted:false,captions:true,transcript:"",position:"right",blocked:false,privacy:false,transfer:false,owner:"This tab",plan:"Private preview only"});
function comm(){return scope.communications[convoKey()]??=commDefaults();}
function commInputState(state=comm()){
  return scope.page==="intelligence"&&state.layout==="expand"?(state.expandedInput??=commDefaults()):state;
}
function resetExpandedVoice(state){
  const input=state.expandedInput;
  if(input?.mode!=="live")return;
  Object.assign(input,{mode:"text",voice:"off",owner:"This tab",muted:false,transfer:false});
}
function commSide(){return scope.side==="paige"&&!protect();}
function commDocked(){return !objectiveActive()&&mediaDock.matches&&(scope.page==="overview"||scope.page==="intelligence"||relView()||scope.page==="section-a"&&sa.id===7)&&!scope.focus&&["ready","stale"].includes(scope.scenario);}
function clearCommModal(){
  if(!modal.dataset.comm)return;
  if(modal.dataset.comm==="expand"&&scope.page==="intelligence")resetExpandedVoice(comm());
  if(modal.open)modal.close();
  modal.replaceChildren();
  delete modal.dataset.comm;
  delete modal.dataset.commSide;
}
function closeComm(trigger){
  const settings=comm();
  if(scope.page==="overview")registryChatPreference().closed=true;
  if(scope.page==="intelligence")ibChatClosed.add(ipScope());
  settings.menu=false;
  scope.side="inspector";
  clearCommModal();
  render(trigger||lastDialogTrigger||"paige");
}
function commSegments(items,action,current,label){
  return '<div class="comm-segments" role="group" aria-label="'+label+'">'+items.map(([id,name])=>button(name,"",action,{value:id,key:action+"-"+id,pressed:id===current,cl:"comm-option"})).join("")+'</div>';
}
function commLayoutControls(state){
  if(!state.menu)return "";
  const actions=commLayouts.map(([id,name])=>button(name,"","comm-layout",{value:id,key:"comm-layout-"+id,pressed:id===state.layout}));
  if(state.layout==="float"){
    actions.push(button(state.position==="left"?"Move right":"Move left","arrow","comm-move",{key:"comm-move"}));
  }
  return '<div class="comm-layout-picker" role="group" aria-label="PAIGE presentation modes">'+actions.join("")+'</div>';
}
function commText(){
  if(scope.page==="intelligence")return ipText();
  const key=convoKey();
  const show=!!scope.reply[key];
  const selected=convoEntry()?.name||scopeName();
  const suggested=company()?"Explain the registration state":"What does this workspace report?";
  const resource=convoEntry()?.id;
  const selectedClaim={
    repositories:["The repository connection for this company is unobserved in the snapshot.","repositories","Open repository connections"],
    projects:["The recorded company catalog has no registered applications.","projects","Open applications"],
    environments:["The recorded company catalog has no registered environments.","environments","Open environments"],
    deployments:["This snapshot includes no verified deployment or release evidence.","deployments","Open deployments"],
    compute:["This snapshot includes no verified workload health evidence.","compute","Open infrastructure"],
  };
  const [answer,target,navigationLabel]=company()?(selectedClaim[resource]||["This snapshot shows no registered apps or environments. Workloads and releases remain unobserved.","projects","Open applications"]):
    (resource?["The recorded registry for "+convoEntry().name+" has no registered apps or environments. Workload health is unobserved.","projects","Open projects"]:["The snapshot shows "+(authorizedCompanies().length===6?"six":authorizedCompanies().length)+" authorized companies and no registered apps or environments.","projects","Open projects"]);
  return '<div class="convo-log" tabindex="0" role="region" aria-label="Illustrative conversation">'+
    (show?(comm().registryTurns||[scope.reply[key]]).map(prompt=>'<article class="registry-turn"><div class="prompt">'+esc(prompt)+'</div><div class="response"><strong>PAIGE · reference reply</strong><p>'+answer+'</p></div></article>').join("")+'<div class="convo-citations"><span class="receipt-link">Sample registry</span>'+button(navigationLabel,"arrow","page",{value:target,key:"convo-nav",cl:"linkbtn"})+'</div>':'<p class="response">'+(company()&&!resource?"Ask about this company or choose an example.":"Ask about this selection, inspect its evidence, or open a management page.")+'</p>'+button(suggested,"paige","sample",{value:suggested,cl:"btn sample"}))+
    '</div><div class="convo-compose"><label class="tmeta" for="composer">Draft for '+esc(selected)+'</label><textarea id="composer" class="field" data-key="composer" placeholder="Write a review draft…">'+esc(scope.draft[key]||"")+'</textarea><div class="toolrow">'+button("Preview sample","arrow","sample",{key:"sample-send"})+'</div></div>';
}
function commDictation(state){
  return '<div class="comm-task"><div class="comm-status">'+tag("Microphone off","mic")+tag("Dictation preview","file")+'</div><h3>Review a transcript</h3><p>Preview how dictated text becomes an editable draft before you submit it.</p>'+
    button("Use example transcript","mic","comm-transcript",{key:"comm-transcript"})+
    '<label class="tmeta" for="comm-transcript-input">Editable transcript</label><textarea class="field" id="comm-transcript-input" data-key="comm-transcript-input" placeholder="Example transcript">'+esc(state.transcript)+'</textarea>'+
    button("Use in text draft","arrow","comm-use-transcript",{key:"comm-use-transcript",disabled:!state.transcript.trim()})+
    '<small class="muted">Reviewing or correcting a transcript does not submit an instruction.</small></div>';
}
function commLive(state){
  const active=["active","paused"].includes(state.voice);
  const status={off:"Preview available",consent:"Consent preview",active:"Voice UI preview",paused:"Playback interrupted in preview",ended:"Voice preview ended",error:"Voice unavailable"};
  let content="";
  if(state.voice==="off")content='<h3>PAIGE Live</h3><p>Preview the two-way voice controls and the text fallback for this scoped conversation.</p>'+button("Preview voice controls","mic","comm-voice",{value:"consent",key:"comm-consent"});
  if(state.voice==="consent")content='<h3>Microphone consent</h3><p>A live session would ask before using the microphone and display capture status. This preview uses no microphone or speaker.</p><div class="toolrow">'+button("Preview Live controls","mic","comm-voice",{value:"active",key:"comm-allow-sample"})+button("Continue in text","","comm-mode",{value:"text",key:"comm-decline-voice"})+'</div>';
  if(active)content='<h3>Voice session controls</h3><p class="comm-owner">Microphone owner in preview · '+esc(state.owner)+'</p>'+
    (state.captions?'<div class="comm-caption"><b>Example caption</b><p>“'+(scope.page==="intelligence"?"I can show you the evidence for this observation.":"I can show you the registry evidence for this workspace.")+'”</p><small>Transcript review and retention follow the workspace policy.</small></div>':"")+
    '<div class="comm-live-actions">'+button(state.muted?"Unmute preview":"Mute preview","mic","comm-toggle",{value:"muted",key:"comm-mute",pressed:state.muted})+
    button(state.captions?"Hide captions":"Show captions","list","comm-toggle",{value:"captions",key:"comm-captions",pressed:state.captions})+
    button(state.voice==="paused"?"Resume playback preview":"Interrupt playback","pulse","comm-voice",{value:state.voice==="paused"?"active":"paused",key:"comm-interrupt"})+
    button("End voice preview","close","comm-voice",{value:"ended",key:"comm-end-voice"})+
    button("Preview disconnect","info","comm-voice",{value:"error",key:"comm-disconnect"})+button("Preview handoff","dock","comm-transfer",{key:"comm-transfer",pressed:state.transfer})+'</div>'+(state.transfer?'<div class="comm-caption"><b>Microphone handoff preview</b><p>Only one presentation may own capture. Review and confirm an explicit handoff before using another window.</p>'+button("Show detached owner","arrow","comm-confirm-transfer",{key:"comm-confirm-transfer"})+'</div>':"")+'<small class="muted">Interrupting playback or ending voice leaves any governed objective separate.</small>';
  if(state.voice==="ended"||state.voice==="error")content='<h3>'+(state.voice==="error"?"Continue in text":"Voice preview ended")+'</h3><p>Your scoped text draft is available. Resuming the conversation does not repeat work.</p>'+button("Continue in text","arrow","comm-mode",{value:"text",key:"comm-live-fallback"});
  return '<div class="comm-task"><div class="comm-status">'+tag(status[state.voice],"file")+tag("Microphone and audio off","lock")+'</div>'+content+'</div>';
}
function commExpanded(state){
  const intro='<div class="comm-workspace-nav">'+commSegments(commViews,"comm-view",state.view,"Conversation workspace sections")+'</div>';
  const content={
    evidence:()=>scope.page==="intelligence"?'<div class="comm-task"><h3>Attached observation</h3>'+facts(ipSnapshot(ipContext()))+'</div>':'<div class="comm-task"><h3>Evidence in this scope</h3>'+evidenceCard()+'<p>Chart context carries the selected resource, metric, time range, filters and source when qualified evidence is available. This snapshot contains registry evidence.</p></div>',
    files:()=>'<div class="comm-task"><h3>Attachments</h3><p>No attachments in this reference. Qualified files would show their source and access policy here.</p>'+button("Screen capture consent preview","lock","comm-privacy",{key:"comm-privacy",pressed:state.privacy})+(state.privacy?'<div class="evidence"><strong>Screen capture stays off</strong><p>Screen sharing requires separate consent. You can continue with the structured selection and text.</p>'+button("Use structured context","arrow","comm-privacy",{key:"comm-keep-context"})+'</div>':"")+'</div>',
    plan:()=>'<div class="comm-task"><h3>Draft plan</h3><p>Review the exact target and the intended outcome before requesting approval.</p><label class="tmeta" for="comm-plan">Preview scope note</label><textarea class="field" id="comm-plan" data-key="comm-plan">'+esc(state.plan)+'</textarea>'+facts([["Target",esc(convoScope())],["Cost and risk","Unassessed"],["Approval","Unavailable in reference"],["Operation and receipt","No execution"]])+button("Request approval","lock","comm-plan-approval",{disabled:true,key:"comm-plan-approval"})+'</div>',
    artifacts:()=>'<div class="comm-task"><h3>Artifacts</h3><p>No execution or output artifacts in this reference. Verified files and receipts stay linked to their authorized objective.</p></div>',
    briefing:()=>scope.page==="intelligence"?'<div class="comm-task"><h3>Investigation briefing</h3><p>'+esc(ipAnswer("explain",ipContext()))+'</p>'+ibB("Open evidence","file","presence-evidence")+'</div>':'<div class="comm-task"><h3>Registry briefing</h3><p>'+(company()?"The recorded company registry has no registered application or environment.":"The recorded organization registry lists six authorized companies.")+' Workload signals remain unobserved.</p>'+evidenceCard()+'<small class="muted">Proactive updates and delivery preferences require qualified evidence and policy.</small></div>',
  };
  return intro+(content[state.view]?.()||commModeContent(state));
}
function commModeContent(state){
  if(state.mode==="dictation")return commDictation(state);
  if(state.mode==="live")return commLive(state);
  return commText();
}
function convoBody(){
  if(protect())return '<div class="inspect-body"><p class="muted">PAIGE context is closed until workspace access is revalidated.</p></div>';
  if(relView())return relChat();
  const state=comm();
  if(scope.page==="intelligence"&&state.layout==="expand")return ipExpandedWorkspace(state);
  const label=state.layout==="detach"&&!state.blocked?"Detached window preview":state.layout==="float"?(mediaSmall.matches?"Compact sheet · floating on wider screens":"Floating panel preview"):"Sample conversation · no live session";
  const lead='<div class="comm-context"><div class="context-chip">'+tag(esc(convoScope()),"lock","available")+'</div>'+
    button("Layout","dock","comm-layout-menu",{key:"comm-layout-menu",pressed:state.menu,cl:"btn comm-layout-button",title:"PAIGE presentation modes"})+'</div>';
  const detached=state.layout==="detach"?'<div class="comm-detached"><p>'+ (state.blocked?"Window blocked in this preview. Continue in this tab with the same scoped draft.":"A new window would open after a user action and retain this scoped conversation.")+'</p>'+button(state.blocked?"Continue here":"Preview blocked window","","comm-detach-fallback",{key:"comm-detach-fallback"})+'</div>':"";
  return '<div class="inspect-body convo comm-body">'+lead+commLayoutControls(state)+'<div class="inline-note">'+icon("file")+' '+label+'</div>'+detached+
    commSegments(commModes,"comm-mode",state.mode,"PAIGE input modes")+
    (state.layout==="expand"?commExpanded(state):commModeContent(state))+'</div>';
}
function showComm(trigger,focus){
  if(!commSide())return;
  const state=comm();
  if(state.layout!=="expand"||state.view!=="conversation")resetExpandedVoice(state);
  const dock=state.layout==="auto" && commDocked();
  if(trigger)lastDialogTrigger=trigger;
  if(dock){
    clearCommModal();
    if(modal.open){modal.close();modal.replaceChildren();}
    render(focus);
    if(!focus){
      const title=document.querySelector(scope.page==="intelligence"?"#ip-dock-title":".inspector .panelhead h2");
      title?.setAttribute("tabindex","-1");
      title?.focus({preventScroll:true});
    }
    return;
  }
  render();
  const mode=state.layout==="auto"||state.blocked||(state.layout==="float"&&mediaSmall.matches)?"sheet":state.layout;
  const modalType=mode!=="float";
  if(modal.open && modal.dataset.comm!==mode)modal.close();
  modal.dataset.comm=mode;
  modal.dataset.commSide=state.position;
  modal.setAttribute("aria-labelledby","dialog-title");
  const body=convoBody();
  modal.innerHTML=mode==="expand"&&scope.page==="intelligence"?ipExpandedTitle(body):dialogMarkup(mode==="expand"?"PAIGE conversation workspace":(relView()||["overview","intelligence"].includes(scope.page))?"PAIGE Chat":"PAIGE Presence",body,!!relView()||["overview","intelligence"].includes(scope.page));
  if(!modal.open) modalType?modal.showModal():modal.show();
  if(focus) [...modal.querySelectorAll("[data-key]")].find(el=>el.dataset.key===focus)?.focus({preventScroll:true});
  else if((scope.page==="intelligence"||relView())&&trigger&&modalType)modal.querySelector("#dialog-title")?.focus({preventScroll:true});
}
function commAction(action,value,trigger){
  if(!commSide())return false;
  const state=comm(),expanded=ipExpandedOpen(),input=commInputState(state);
  switch(action){
    case "comm-layout-menu": state.menu=!state.menu;break;
    case "comm-layout":
      if(scope.page==="intelligence"&&value==="expand"&&state.layout!=="expand"){
        state.expandedFrom=state.layout;
        state.expandedObservation=ipValid(state.attached)?state.attached:ipContext();
        state.expandedReceipt=null;state.expandedReceiptReturn="";state.expandedReceiptFrom="";state.view="conversation";trigger="ip-expanded-title";
      }
      state.layout=value;state.menu=value==="float";state.blocked=false;break;
    case "comm-move": state.position=state.position==="right"?"left":"right";break;
    case "comm-mode":
      if(expanded){
        if(value!=="live")resetExpandedVoice(state);
        if(value==="live"){input.voice="consent";trigger="comm-allow-sample";}
        if(value==="text"&&["comm-live-fallback","comm-decline-voice"].includes(trigger))trigger="composer";
      }
      input.mode=value;state.view="conversation";break;
    case "comm-view":
      if(ipExpandedOpen()){state.expandedReceipt=null;state.expandedReceiptReturn="";state.expandedReceiptFrom="";}
      state.view=value;break;
    case "comm-transcript": {
      const sample=scope.page==="intelligence"?"What evidence is missing?":"Show me the registry evidence for this workspace.";
      if(expanded){
        const composer=document.getElementById("composer");
        const draft=[composer.value,sample].filter(Boolean).join("\n");
        if(draft.length>composer.maxLength){
          document.getElementById("ip-transcript-limit").textContent="Shorten your draft to make room for the sample.";
          return true;
        }
        resetExpandedVoice(state);ipDraft(draft);trigger="composer";
      }else{input.transcript=sample;trigger="comm-transcript-input";}
      break;
    }
    case "comm-use-transcript":
      if(input.transcript.trim()){
        if(scope.page==="intelligence")ipDraft(input.transcript);
        else scope.draft[convoKey()]=input.transcript;
      }
      input.mode="text";state.view="conversation";trigger="composer";break;
    case "comm-voice":
      input.voice=value;if(value==="active"&&(!expanded||trigger==="comm-allow-sample"))input.muted=false;
      if(expanded&&trigger==="comm-allow-sample")trigger="comm-mute";
      if(expanded&&["ended","error"].includes(value))trigger="comm-live-fallback";
      break;
    case "comm-toggle": if(value==="muted"||value==="captions")input[value]=!input[value];break;
    case "comm-detach-fallback":
      if(state.blocked){state.layout="auto";state.blocked=false;state.owner="This tab";}else{state.blocked=true;state.owner="This tab";}
      break;
    case "comm-privacy": state.privacy=!state.privacy;break;
    case "comm-transfer": input.transfer=!input.transfer;break;
    case "comm-confirm-transfer":
      input.transfer=false;input.owner="Detached preview";
      if(!expanded){state.layout="detach";state.blocked=false;}
      else trigger="comm-transfer";
      break;
    default: return false;
  }
  showComm(null,trigger);
  return true;
}



const sampleEmail="owner@example.test";
const signupSampleEmail="new.owner@example.test";
const sampleCode="654321";
const samplePassword="sample-reference-password";
const entryStages=["email","password","signup","signup-inbox","verify","signup-confirmed","mfa","unfamiliar","invite","invite-verify","recovery","recovery-inbox","reset","reset-confirmed","reset-uncertain","setup-uncertain","restricted","no-membership","expired","rate-limit","checking","service-down","signed-out"];
const entry={stage:"email",notice:"",error:"",seed:false,auth:"standard",outcome:"",emailEligible:false,inviteEmailMatches:false,newIdentity:false,preferNew:false,signupEligible:false,signupExpired:false,recoveryEligible:false,revoked:false,closed:false,sampleDeviceRevoked:false};
const entryRecipes={
  email:{title:"Sign in",detail:"Enter your email to continue to PAIGE Cloud.",fields:["email"],submit:"Continue",next:[["Create an account","signup"],["Use an invitation","invite"]]},
  password:{title:"Enter your password",detail:"Continue with the sample credentials.",fields:["password"],submit:"Sign in",next:[["Forgot password?","recovery"],["Use a different email","email"]]},
  signup:{title:"Create an account",detail:"Start with email verification. Enrollment and workspace access depend on eligibility.",fields:["email"],submit:"Request verification",next:[["Already have an account? Sign in","email"]]},
  "signup-inbox":{title:"Check your email",detail:"If this address is eligible, verification instructions will arrive. You can try again or return to sign in.",submit:"Enter verification code",next:[["Resend instructions","resend-signup"],["Back to sign in","email"]]},
  verify:{title:"Verify email and set password",detail:"Enter the code from your email, then choose a password.",fields:["code","new-password"],submit:"Verify and continue",next:[["Request another code","resend-signup"],["Use a different email","signup"]]},
  "signup-confirmed":{title:"Email verified",detail:"Sign in with the verified address to continue. Workspace access is a separate step.",submit:"Continue to sign in"},
  mfa:{title:"Authenticator code",detail:"Enter the six-digit code from the authenticator app. This design preview uses a sample code.",fields:["code"],submit:"Verify and sign in",next:[["Account recovery","recovery"],["Back to sign in","email"]]},
  unfamiliar:{title:"Verify this sign-in",detail:"Unfamiliar-device example. Use the current authenticator code or start account recovery.",fields:["code"],submit:"Continue to workspace check",next:[["Use account recovery","recovery"],["Back to sign in","email"]]},
  invite:{title:"Accept an invitation",detail:"Use the address that received the invitation. Workspace details appear after the invitation and access are verified.",fields:["email"],submit:"Request verification",next:[["Back to sign in","email"]]},
  "invite-verify":{title:"Verify the invitation",detail:"If this invitation is eligible, verification instructions will arrive. Enter the sample code to continue this review.",fields:["code"],submit:"Verify invitation",next:[["Back to sign in","email"]]},
  recovery:{title:"Recover your account",detail:"Enter the account email to request password reset instructions.",fields:["email"],submit:"Request reset instructions",next:[["Back to sign in","email"]]},
  "recovery-inbox":{title:"Check your email",detail:"If recovery is available for this address, reset instructions will arrive. Delivery status is unavailable in this preview.",submit:"Enter reset code",next:[["Request instructions again","resend-recovery"],["Back to sign in","email"]]},
  reset:{title:"Set a new password",detail:"Enter the reset code, then choose a new password. A fresh sign-in follows.",fields:["code","new-password"],submit:"Reset password",next:[["Request another code","resend-recovery"],["Back to sign in","email"]]},
  "reset-confirmed":{title:"Password changed",detail:"Sign in again to review your workspace access from a fresh session.",submit:"Return to sign in"},
  "reset-uncertain":{title:"Sign in with your new password",detail:"The password changed. Revocation of other sessions could not be confirmed. This workspace session is cleared. After sign-in, review account security or contact support.",submit:"Return to sign in"},
  "setup-uncertain":{title:"Finish account recovery",detail:"Email is verified. Password setup could not be confirmed. Use account recovery before trying to sign in.",submit:"Recover account"},
  restricted:{title:"Access unavailable",detail:"This account or invitation cannot open the requested workspace. Check the invitation instructions or sign in with an authorized account.",submit:"Return to sign in"},
  "no-membership":{title:"No workspace access",detail:"Sign-in completed in this example, but this account has no authorized workspace. Accept an eligible invitation or sign in with a different account.",submit:"Return to sign in",next:[["Use an invitation","invite"]]},
  expired:{title:"Session expired",detail:"Sign in again. PAIGE Cloud checks workspace access before returning you to any protected view.",submit:"Sign in again"},
  "rate-limit":{title:"Try again later",detail:"Too many recent attempts. Wait before retrying or return to sign in. PAIGE Cloud will not silently replay your request.",submit:"Return to sign in"},
  checking:{title:"Checking the request",detail:"The workspace stays closed while verification is pending. You can return to sign in without resending the request.",submit:"Return to sign in"},
  "service-down":{title:"Verification unavailable",detail:"The account service cannot confirm the request. Return to sign in and retry when service is available.",submit:"Return to sign in",next:[["Open recovery reference","recovery"]]},
  "signed-out":{title:"Signed out of this reference",detail:"Local protected scope and conversation drafts were cleared. A new sign-in checks workspace access again.",submit:"Return to sign in"}
};
const reviewCases=[
 ["standard","Sign in"],["mfa","Authenticator"],["unfamiliar","Unfamiliar device"],["signup","Registration"],["signup-expired","Expired registration code"],["invite","Invitation unavailable"],["invite-eligible","Eligible invitation"],["recovery","Password recovery"],["reset-uncertain","Revocation unverified"],["setup-uncertain","Setup unconfirmed"],["restricted","Access denied"],["no-membership","No membership"],["expired","Session expired"],["rate-limit","Rate limited"],["checking","Verification pending"],["service-down","Service unavailable"]
];
function setEntry(stage){
  entry.stage=entryStages.includes(stage)?stage:"email";
  entry.notice="";entry.error="";entry.seed=false;
  if(entry.stage==="email"){entry.auth="standard";entry.outcome="";entry.emailEligible=false;entry.newIdentity=false;}
  if(entry.stage==="signup"){entry.signupEligible=false;entry.signupExpired=false;}
  if(entry.stage==="recovery")entry.recoveryEligible=false;
}
function startAccount(stage,originProduct=false,preferNew=firstAccessPreview){
  if(modal.open)closeDialog();
  resetAccessContext();
  journey.fromProduct=originProduct;
  journey.signupVerified=false;
  entry.signupEligible=false;
  entry.newIdentity=false;
  entry.preferNew=preferNew;
  entry.closed=true;
  entry.outcome="";
  setEntry(stage);
  scope.page="access";
  history.pushState(null,"","#account-reference");
  render();
  document.querySelector("h1")?.focus({preventScroll:true});
}
function resetAccessContext(){
  resetFirstWorkspaceDraft();
  markSharedPreview(false);objectiveRooms.clear();
  registryChatPreferences.clear();
  ibChatClosed.clear();
  scope.side="inspector";scope.company="";scope.selected="";scope.commTarget="hub";
  scope.draft={};scope.reply={};scope.communications={};scope.filter="";scope.focus=false;
  scope.scenario="ready";
  entry.sampleDeviceRevoked=false;
  journey.drafts={};
  ibOwner=null;ib.query=null;
}
function transitionEntry(stage){
  setEntry(stage);
  render();
  document.querySelector("h1")?.focus({preventScroll:true});
  announce(entryRecipes[entry.stage].title);
}
function accessFields(keys){
  const fields={
    email:["Email address","email","email","owner@example.test",entry.seed?((entry.preferNew||journey.fromProduct&&(entry.stage==="signup"||journey.signupVerified))?signupSampleEmail:sampleEmail):""],
    password:["Password","password","text","Fill sample password",entry.seed?samplePassword:""],
    code:["Verification code","text","numeric","Six-digit sample code",entry.seed?sampleCode:""],
    "new-password":["New password","password","text","Use the sample password",entry.seed?samplePassword:""],
  };
  return keys.map(id=>{
    const [label,type,mode,place,value]=fields[id];
    const passwordRule=id==="new-password"?' aria-describedby="account-password-rule"':"";
    return '<div class="access-field"><label for="entry-'+id+'">'+label+'</label><input id="entry-'+id+'" class="field" type="'+type+'" inputmode="'+mode+'" autocomplete="off" placeholder="'+place+'" value="'+esc(value)+'" required'+' readonly'+(id==="code"?' maxlength="6"':"")+passwordRule+'>'+(id==="new-password"?'<p class="tmeta" id="account-password-rule">This preview fills the sample password. The proposed rule is 15–256 characters without spaces.</p>':"")+'</div>';
  }).join("");
}
function accessLink(label,stage){
  return button(label,"","access-view",{key:"access-"+stage,value:stage,cl:"linkbtn"});
}
function accessProgress(){
  const invitation=["invite","invite-verify"].includes(entry.stage);
  const recovery=["recovery","recovery-inbox","reset","reset-confirmed","reset-uncertain"].includes(entry.stage);
  const signup=journey.fromProduct&&["signup","signup-inbox","verify","signup-confirmed","setup-uncertain"].includes(entry.stage);
  const stages=invitation?[
    ["Email","org","Use the address that received the invitation"],
    ["Verification","shield","Verify the invitation before viewing its scope"],
    ["Workspace access","lock","Resolve the permitted organization"]
  ]:recovery?[
    ["Email","org","Start with the account email"],
    ["Verification","shield","Use the reset code and set a sample password"],
    ["Sign in","lock","Return to sign in after recovery"]
  ]:signup?[
    ["Email","org","Start with your email"],
    ["Verification","shield","Verify the email and set a password"],
    ["Sign in","lock","Return to sign in after verification"]
  ]:[
    ["Email","org","Start with your email"],
    ["Verification","shield","Confirm identity as required"],
    ["Workspace access","lock","Resolve the authorized workspace"]
  ];
  const current=signup?(entry.stage==="signup"?0:entry.stage==="signup-confirmed"?2:1):
    ["no-membership","restricted","signed-out","expired","reset-confirmed","reset-uncertain"].includes(entry.stage)?2:["email","signup","invite","recovery"].includes(entry.stage)?0:1;
  const heading=invitation?"Invitation steps":recovery?"Recovery steps":signup?"Signup steps":"Sign-in steps";
  return '<aside class="access-aside" aria-label="'+heading+'"><h2>'+heading+'</h2><ol>'+stages.map(([label,glyph,detail],i)=>'<li class="'+(current===i?"current":"")+'"'+(current===i?' aria-current="step"':"")+'>'+icon(glyph)+'<b>'+label+'</b><span>'+detail+'</span></li>').join("")+'</ol><div class="access-privacy">'+icon("lock")+'<span>Workspace details appear after access is confirmed.</span></div></aside>';
}
const websiteSignupCopy={
  signup:"Start with email verification. Use sample details to try the signup flow.",
  "signup-inbox":"If this address is eligible, verification instructions would be sent. Continue with the sample code.",
  verify:"Choose Use sample details to fill the verification code and sample password."
};
function accountPublic(){
  const data=entryRecipes[entry.stage];
  const detail=journey.fromProduct&&websiteSignupCopy[entry.stage]||data.detail;
  const fields=data.fields||[];
  const error=entry.error?'<p id="entry-problem" class="access-error" role="alert">'+esc(entry.error)+'</p>':"";
  const notice=entry.notice?'<p class="access-notice" role="status">'+esc(entry.notice)+'</p>':"";
  return '<header class="access-header"><div class="brand">'+icon("cloud","cloud")+'<span>PAIGE Cloud</span></div><div class="access-header-actions">'+tag("Sample data","file")+button("Example states","list","access-states",{key:"access-states",title:"Open account example states"})+'</div></header>'+
    '<main id="main" class="access-main" aria-labelledby="access-title"><div class="access-shell"><section class="access-card">'+
    '<h1 id="access-title" tabindex="-1">'+data.title+'</h1><p class="access-intro">'+detail+'</p>'+
    '<p class="access-origin-note">'+icon("file")+' Use sample details only. This flow sends no email.</p>'+
    '<form id="account-reference-form" novalidate>'+accessFields(fields)+error+notice+
    (fields.length?'<div class="access-example">'+button("Use sample details","file","access-seed",{key:"access-seed"})+'</div>':"")+
    '<button type="submit" class="btn primary access-continue" data-key="access-submit">'+data.submit+icon("arrow")+'</button></form>'+
    '<div class="access-secondary">'+(data.next||[]).map(([n,id])=>accessLink(n,id)).join("")+
    button("PAIGE sign-in help","paige","access-help",{key:"access-help",cl:"linkbtn"})+
    (journey.fromProduct?button("Back to PAIGE Cloud","arrow","access-return-product",{key:"access-return-product",cl:"linkbtn"}):firstAccessPreview?button("Back to first access","arrow","access-first-back",{key:"access-first-back",cl:"linkbtn"}):entry.preferNew?button("Switch account","user","access-switch",{key:"access-switch",cl:"linkbtn"}):"")+'</div>'+
    '</section>'+accessProgress()+'</div></main>';
}
function accountPersonal(){
  const approval=entry.revoked?"Revocation unverified":"Availability unverified";
  return heading("Account & sessions",false,button("Open account entry","lock","access-start",{key:"account-entry",value:"email"}))+
  '<div class="personal-grid"><section class="panel personal-panel"><div class="panelhead"><h2>Account details</h2></div><div class="personal-body"><dl class="facts">'+
  '<div><dt>Profile</dt><dd>Sample owner</dd></div><div><dt>Email</dt><dd>'+sampleEmail+'</dd></div><div><dt>Workspace</dt><dd>PAIGE Cloud</dd></div></dl>'+
  '<p class="tmeta">Sample identity shown for visual review.</p></div></section>'+
  '<section class="panel personal-panel"><div class="panelhead"><h2>Sign-in security</h2></div><div class="personal-body"><dl class="facts"><div><dt>Authenticator management</dt><dd>Qualification pending</dd></div><div><dt>Device sessions</dt><dd>'+approval+'</dd></div></dl>'+
  '<p class="tmeta">Device inventory and individual revocation require qualification. Account-wide sign-out clears access across sessions after the service confirms revocation.</p><div class="dialog-actions">'+button("Review session design","list","access-devices",{key:"account-devices"})+button("Authenticator design","shield","access-authenticator",{key:"account-authenticator"})+button("Sign out of all sessions","lock","access-signout",{key:"account-signout"})+'</div></div></section></div>';
}
function entryView(target){
  if(target==="resend-signup"||target==="resend-recovery"){
    const next=target==="resend-signup"?"signup-inbox":"recovery-inbox";
    setEntry(next);
    if(target==="resend-signup")entry.signupExpired=false;
    entry.notice="If this address is eligible, instructions may be sent. This review does not check delivery.";
    render();focusKey("access-submit");announce(entry.notice);return;
  }
  transitionEntry(target);
}
function accessStates(trigger){
  showDialog("Account example states",'<p class="tmeta">Explore sample design states without sending email or accessing a provider.</p><div class="dialog-actions">'+reviewCases.map(([id,label])=>button(label,"","access-case",{key:"case-"+id,value:id})).join("")+'</div>',trigger);
}
function accessHelp(trigger){
  const guidance=["mfa","unfamiliar"].includes(entry.stage)?"Use the current authenticator code. If the authenticator is unavailable, open account recovery.":"Use the sign-in, verification or recovery path for your current step.";
  showDialog("PAIGE sign-in help",'<p class="muted">'+guidance+'</p><p class="tmeta">Public guidance example. Never enter passwords, codes or invite links in a conversation.</p><div class="dialog-actions">'+button("Open account recovery","arrow","access-view",{key:"help-recovery",value:"recovery"})+'</div>',trigger);
}
function accessDevices(trigger){
  showDialog("Device sessions",'<p class="muted">Proposed device inventory. These are sample rows for this design review.</p>'+facts([["This browser","Current review session"],["Example other browser",entry.sampleDeviceRevoked?"Revoked in preview":"Example active session"]])+
    '<div class="dialog-actions">'+button("Review sample revocation","lock","access-device-check",{key:"account-device-check",disabled:entry.sampleDeviceRevoked})+'</div>',trigger,"#dialog-title");
}
function accessAuthenticator(trigger){
  showDialog("Authenticator settings",'<p class="muted">Proposed account-security view. Authenticator setup and recovery-code handling require qualification.</p>'+
    facts([["Setup","Requires verified account access"],["Verification","One current code"],["Recovery methods","Availability unverified"]])+
    '<p class="tmeta">The design shows status and next steps without exposing setup secrets or recovery codes.</p>',trigger);
}
function setAccessCase(id){
  if(modal.open)closeDialog();
  if(id==="signup-expired"){
    transitionEntry("verify");
    entry.signupExpired=true;
    return;
  }
  const branches={"reset-uncertain":"recovery","setup-uncertain":"signup","no-membership":"email","invite-eligible":"invite"};
  if(branches[id]){
    transitionEntry(branches[id]);
    entry.outcome=id;
    return;
  }
  entry.outcome="";
  if(id==="standard"||id==="mfa"||id==="unfamiliar"){
    transitionEntry("email");
    entry.auth=id;
    return;
  }
  transitionEntry(id);
}
function accessError(copy,fieldId){
  entry.error=copy;
  const form=document.getElementById("account-reference-form");
  let alert=form.querySelector("#entry-problem");
  if(!alert){
    alert=document.createElement("p");
    alert.id="entry-problem";
    alert.className="access-error";
    alert.setAttribute("role","alert");
    form.querySelector(".access-example")?.before(alert);
  }
  alert.textContent=copy;
  const field=form.querySelector("#entry-"+fieldId);
  if(field){
    field.setAttribute("aria-describedby",fieldId==="new-password"?"account-password-rule entry-problem":"entry-problem");
    field.setAttribute("aria-invalid","true");
    (field.readOnly?form.querySelector("[data-key=access-seed]"):field)?.focus();
  }
}
function handleAccountSubmit(form){
  const current=entry.stage;
  const value=id=>form.querySelector("#entry-"+id)?.value?.trim()||"";
  const fields=entryRecipes[current].fields||[];
  if(fields.includes("email")){
    const email=value("email");
    if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)){accessError("Enter an email address in the expected format.","email");return;}
    if(current==="signup"||current==="recovery"){
      if(current==="signup")entry.signupEligible=email.toLowerCase()===signupSampleEmail&&!firstEnrollment;
      else entry.recoveryEligible=email.toLowerCase()===signupSampleEmail&&firstEnrollment;
      transitionEntry(current==="signup"?"signup-inbox":"recovery-inbox");return;
    }
    if(current==="invite"){entry.inviteEmailMatches=email.toLowerCase()===signupSampleEmail;transitionEntry("invite-verify");return;}
    const nextAuth=entry.auth;
    transitionEntry("password");
    entry.auth=nextAuth;
    entry.newIdentity=firstEnrollment&&email.toLowerCase()===signupSampleEmail;
    entry.emailEligible=entry.preferNew||journey.signupVerified?entry.newIdentity:entry.newIdentity||email.toLowerCase()===sampleEmail;
    return;
  }
  if(fields.includes("code")&&(value("code")!==sampleCode||current==="verify"&&(entry.signupExpired||journey.fromProduct&&!entry.signupEligible)||current==="reset"&&entry.preferNew&&!entry.recoveryEligible)){
    const retry=["mfa","unfamiliar"].includes(current)?"Choose Use sample details for the sample code.":"The sample code is incorrect or expired. Try the sample again or request another code.";
    accessError(retry,"code");return;
  }
  if((fields.includes("password")&&value("password")!==samplePassword)||(fields.includes("new-password")&&value("new-password")!==samplePassword)){
    accessError("Use the sample details to complete this preview.",fields.includes("password")?"password":"new-password");return;
  }
  if(current==="password"&&!entry.emailEligible){accessError("We could not sign you in with those details. Try again or use account recovery.","password");return;}
  if(current==="password"&&entry.auth!=="standard"){transitionEntry(entry.auth);return;}
  if(current==="invite-verify"&&(entry.outcome!=="invite-eligible"||firstAccessPreview&&(!entry.inviteEmailMatches||firstWorkspace))){transitionEntry("restricted");return;}
  if(["password","mfa","unfamiliar","invite-verify"].includes(current)){
    if(entry.outcome==="no-membership"){transitionEntry("no-membership");return;}
    resetAccessContext();
    expiredWorkspace=false;
    missingWorkspace=false;
    const joinedFirstWorkspace=current==="invite-verify"&&firstAccessPreview;
    if(joinedFirstWorkspace)firstWorkspace={org:firstInviteOrg,role:"viewer",app:""};
    firstAccessPreview=entry.newIdentity||joinedFirstWorkspace;
    storeAccessFixture();
    journey.heldScopes={};
    ibHolds.clear();
    entry.closed=false;
    const firstRun=firstAccessPreview;
    journey.fromProduct=false;
    journey.signupVerified=false;
    if(firstRun){
      journey.firstIntent=firstIntents[0][0];
      openFirstAccess(firstWorkspace?"first-org":"meet",false);
      return;
    }
    changeScope("");
    if(location.hash!=="#organization")history.replaceState(null,"","#organization");
    return;
  }
  if(current==="verify"&&journey.fromProduct&&entry.signupEligible&&entry.outcome!=="setup-uncertain"){
    firstEnrollment=true;
    storeAccessFixture();
  }
  if(current==="reset"&&entry.preferNew){
    firstAccessPreview=false;
    expiredWorkspace=true;
    storeAccessFixture();
  }
  if(current==="signup-confirmed"&&journey.fromProduct)journey.signupVerified=true;
  const routes={"signup-inbox":"verify",verify:entry.outcome==="setup-uncertain"?"setup-uncertain":"signup-confirmed","recovery-inbox":"reset",reset:entry.outcome==="reset-uncertain"?"reset-uncertain":"reset-confirmed","setup-uncertain":"recovery"};
  transitionEntry(routes[current]||"email");
}
function accountAction(action,value,trigger){
  switch(action){
    case "access-start":startAccount(value||"email");return true;
    case "access-switch":startAccount("email",false,false);return true;
    case "access-first-back":
      if(firstAccessPreview&&scope.page==="access"){
        if(modal.open)closeDialog();
        journey.fromProduct=false;
        journey.signupVerified=false;
        entry.closed=false;
        openFirstAccess("first-access",true);
      }
      return true;
    case "access-return-product":
      if(scope.page!=="access"||!journey.fromProduct)return true;
      if(modal.open)closeDialog();
      const origin=journey.productEntry||"journey-entry-signup";
      history.replaceState(null,"","#product-reference");
      scope.page="product";
      journey.fromProduct=false;
      journey.signupVerified=false;
      render();
      window.scrollTo(0,journey.productScroll||0);
      focusKey(origin);
      const target=document.activeElement;
      if(target?.dataset.key===origin){
        const bounds=target.getBoundingClientRect();
        if(bounds.top<0||bounds.bottom>innerHeight)target.scrollIntoView({block:"nearest"});
      }
      return true;
    case "access-view":if(modal.open)closeDialog();entryView(value);return true;
    case "access-help":accessHelp(trigger);return true;
    case "access-devices":accessDevices(modal.open?null:trigger);return true;
    case "access-authenticator":accessAuthenticator(trigger);return true;
    case "access-device-check":
      showDialog("Review device revocation",'<p class="muted">The proposed action revokes the selected device session after the service confirms it. Your current session is separate.</p>'+facts([["Target","Example other browser"],["Effect","Changes sample state only"]])+
        '<div class="dialog-actions">'+button("Revoke sample session","lock","access-device-confirm",{key:"account-device-confirm"})+button("Back to devices","arrow","access-devices",{key:"account-device-back"})+'</div>',null,"#dialog-title");return true;
    case "access-device-confirm":entry.sampleDeviceRevoked=true;accessDevices(null);announce("Sample session revoked");return true;
    case "access-states":accessStates(trigger);return true;
    case "access-case":setAccessCase(value);return true;
    case "access-seed":entry.seed=true;entry.notice="";entry.error="";render("access-submit");announce("Sample details filled");return true;
    case "access-signout":
      showDialog("Sign out of all sessions",'<p class="muted">Review the account-wide sign-out control. This preview clears the local workspace only. The service must confirm revocation before the experience can report that other sessions ended.</p><div class="dialog-actions">'+button("Preview sign-out","lock","access-confirm-signout",{key:"account-confirm-signout"})+button("Cancel","","close",{key:"account-cancel-signout"})+'</div>',trigger);return true;
    case "access-confirm-signout":if(modal.open)closeDialog();entry.revoked=true;startAccount("signed-out");return true;
    default:return false;
  }
}
document.addEventListener("submit",e=>{
  if(e.target.id!=="account-reference-form")return;
  e.preventDefault();
  handleAccountSubmit(e.target);
});


const designRequirements = [
  [
    "UX-001",
    "Visual identity",
    "Versioned brand tokens and shared components; light/dark/accessibility variants without duplicated logic",
    "AF-003 / AF-004 / AF-005",
    "Inspect token consistency and contrast across representative screens."
  ],
  [
    "UX-002",
    "Persistent context header",
    "Always identify authorized organization, company, app and environment; production must be unmistakable",
    "AF-003 / AF-004 / AF-005",
    "Switch scope and verify labels and cleared previous data."
  ],
  [
    "UX-003",
    "Context-sensitive navigation",
    "Stable landmarks, progressive disclosure and searchable destinations; avoid unpredictable menu changes",
    "AF-005 / AF-007",
    "Exercise direct, back and command navigation in different scopes."
  ],
  [
    "UX-004",
    "Adaptive layouts",
    "Reusable layout primitives and form-fitting pages; choose arrangement based on task and available width",
    "AF-005",
    "Verify table, map and form layouts at desktop and mobile widths."
  ],
  [
    "UX-005",
    "Interactive infrastructure canvas",
    "Filter, cluster, pan, zoom and progressively disclose verified topology; accessible list alternative",
    "AF-007",
    "Inspect large inventory and compare actual dependency evidence."
  ],
  [
    "UX-006",
    "Contextual resource inspector",
    "Common identity, ownership, state and provenance fields plus resource-specific tabs and actions",
    "AF-007 / AF-018",
    "Select different nodes; no stale or foreign resource details."
  ],
  [
    "UX-007",
    "Dockable conversational workspace",
    "Preserve history, drafts and operating scope during navigation and layout changes",
    "AF-008",
    "Navigate, dock and restore a draft without context leakage."
  ],
  [
    "UX-008",
    "PAIGE-directed screen navigation",
    "Use registered, permission-aware interface actions, never arbitrary generated code",
    "AF-005 / AF-008",
    "Resolve authorized destinations; deny foreign or unregistered actions."
  ],
  [
    "UX-009",
    "Strategic decision overlays",
    "Exact target, scope, before/after, cost, risk, approval and recovery limits",
    "AF-009 / AF-019",
    "Edit plan and show invalidated approval; reject without effect."
  ],
  [
    "UX-010",
    "Immersive full-screen focus mode",
    "Expand eligible surfaces and restore original view, selection and focus on exit",
    "AF-007",
    "Enter and exit focus with keyboard and pointer."
  ],
  [
    "UX-011",
    "Meaningful progress and activity visualization",
    "Derive progress from durable operation events; no fabricated percentages",
    "AF-009 / AF-014 / AF-020",
    "Show queued, active, blocked, canceled, unknown and verified outcomes."
  ],
  [
    "UX-012",
    "Contextual command palette",
    "Search authorized pages/resources and distinguish navigation from consequential actions",
    "AF-005 / AF-007 / AF-009",
    "Search, navigate and deny mutation without required authority."
  ],
  [
    "UX-013",
    "Consistent operational status language",
    "Semantic labels for operational, read-only, not connected, restricted, degraded, planned, stale, unknown and failed",
    "AF-003 / AF-020",
    "Verify each state uses text and evidence, not color alone."
  ],
  [
    "UX-014",
    "Evidence and provenance visualization",
    "Material claims link to source, scope, observation period and freshness",
    "AF-007 / AF-020",
    "Open evidence from a resource and chart; show missing evidence."
  ],
  [
    "UX-015",
    "Before-and-after change comparisons",
    "Distinguish observed, proposed and simulated states; expose dependency and cost effects",
    "AF-019",
    "Review simulated diff with zero provider effect."
  ],
  [
    "UX-016",
    "Responsive desktop and mobile layouts",
    "Task-specific composition rather than shrinking desktop; preserve core controls",
    "AF-005",
    "Test compact layout, touch, zoom and supported browser matrix."
  ],
  [
    "UX-017",
    "Accessible alternative interaction paths",
    "Keyboard, screen reader, non-dragging and equivalent list alternatives",
    "AF-005 / AF-007",
    "Complete navigation and panel movement without dragging."
  ],
  [
    "UX-018",
    "Reduced-motion and user-controlled animation",
    "Optional purposeful transitions; animation never delays or fabricates action",
    "AF-005 / AF-007",
    "Honor preference and retain identical semantic data."
  ],
  [
    "UX-019",
    "Navigation history and workspace continuity",
    "Restore valid routes and preferences only after revalidating permissions",
    "AF-005",
    "Back, forward, reload, revoke and resume."
  ],
  [
    "UX-020",
    "Explicit human authority and approval interfaces",
    "Separate conversational intent, read-only action and immutable operational approval",
    "AF-009",
    "Changed, expired or foreign approvals cannot execute."
  ],
  [
    "UX-081",
    "Unified Interaction Contract",
    "Portable registered component declarations for identity, scope, permissions, data, actions, modes, state, provenance and accessibility",
    "AF-005 / AF-007 / AF-008 / AF-009",
    "Render same component across modes; verify consistent contract and denial."
  ],
  [
    "UX-082",
    "Semantic infrastructure zoom",
    "Organization→company→app→environment→resource; cluster rather than render everything",
    "AF-003 / AF-004 / AF-007",
    "Inspect 25/100/1,000/10,000-resource test scenarios with meaningful drill-down."
  ],
  [
    "UX-083",
    "Progressive capability disclosure",
    "Executive/engineering lenses and guided discovery; stable access to advanced controls",
    "AF-005 / AF-008 / AF-030",
    "Change lens without changing data truth or permissions."
  ],
  [
    "UX-084",
    "Versioned design system",
    "Version tokens, components and behavior; compatibility and controlled migrations",
    "AF-005 / AF-028",
    "Verify component release and regression evidence."
  ],
  [
    "UX-085",
    "Light, dark and accessible theme support",
    "Semantic theme tokens and accessible contrast; one component logic",
    "AF-005",
    "Test all target themes and focus/status contrast."
  ],
  [
    "UX-086",
    "Operational context integrity",
    "Explicit scope, production distinction, revalidation and no stale selection",
    "AF-002 / AF-005 / AF-009",
    "Test rapid switch, stale in-flight response and revoked resource."
  ],
  [
    "UX-092",
    "Reversible interface orchestration",
    "Undo navigation/layout separate from infrastructure rollback",
    "AF-005 / AF-008 / AF-014",
    "Undo panel action without provider effect."
  ],
  [
    "UX-095",
    "Confidential workspace modes",
    "Mask sensitive fields, protect display/capture, disclose limitations; server authorization persists",
    "AF-021",
    "Test masking, sharing and access revocation."
  ],
  [
    "UX-097",
    "Performance and rendering budgets",
    "Define workload-based UI responsiveness, network/memory/CPU and telemetry budgets",
    "AF-005 / AF-020 / AF-022",
    "Measure supported workload and degradation behavior."
  ],
  [
    "UX-098",
    "Degraded-interface continuity",
    "Manual navigation and safe read-only control remain where AI/telemetry/sync fails",
    "AF-005 / AF-020 / AF-024",
    "Inject dependency failures and verify truthful fallback."
  ],
  [
    "UX-099",
    "Experience observability",
    "Privacy-aware task completion, navigation accuracy, errors, rework and costs",
    "AF-023 / AF-028 / AF-030",
    "Measure real journeys without collecting secrets or unnecessary personal data."
  ],
  [
    "UX-100",
    "End-to-end experience qualification",
    "Realistic desktop/mobile, multi-window, voice and failure journeys; independent review and Owner acceptance",
    "AF-001–030",
    "Run actual scoped journeys, negative tests and evidence-linked acceptance."
  ]
];

const componentStatus={approved:"Approved",prepared:"Prepared for review",open:"Outstanding"};
const designs=[
  ["foundations","Visual foundations","grid","prepared",[1,4,16,17,18,85],"Brand, type scale, spacing, theme and density.","Three themes are interactive. Complete component-by-theme and assistive-technology coverage is pending."],
  ["controls","Controls & form fields","list","prepared",[4,13,16,17,20,81],"Primary, secondary and disabled actions. Single-field validation and error recovery.","The account fixture supplies full forms. Component-wide validation and error combinations are pending."],
  ["status","Status & evidence","file","prepared",[11,13,14,86,98],"Status, freshness, scope and provenance as adjacent evidence.","Sample evidence is dated. Complete provider-state and transition mappings remain open."],
  ["shell","Workspace shell & navigation","org","prepared",[2,3,4,12,16,19,83,86],"Compact context, scoped navigation, workspace switching and Commands.","The specimen shows navigation structure. Product destination designs are tracked individually."],
  ["atlas","Atlas, Graph & List","grid","prepared",[5,6,10,16,17,82,83],"A visual map, technical graph and accessible list, with scoped inspection.","Current fixtures cover organization and company. Resource-scale and linked-window contracts are pending."],
  ["inspectors","Inspectors & sheets","dock","prepared",[4,6,7,16,17,83,86],"Docked inspector, phone sheet and modal with focus return.","Movable, resizable and detachable inspectors belong to the open workstation family."],
  ["presence","PAIGE Presence","paige","prepared",[7,8,12,17,18,19,86,98],"Persistent launcher, contextual and expanded PAIGE communications.","Text, dictation, Live and detached views are design references. Durable, linked orchestration remains open."],
  ["recovery","Empty, denied & recovery states","shield","prepared",[13,16,17,20,86,95,98],"Reusable state hierarchy with clear consequences and safe next actions.","Local patterns cover selected outcomes. Full authorization, privacy and fallback combinations remain open."],
  ["activity","Durable progress & activity","clock","open",[11,14,98,99],"Component to design","Define queued, running, delayed, interrupted, retry and recovered steps with durable timestamps and evidence. The existing activity rail demonstrates recorded evidence only."],
  ["decisions","Change comparison & approvals","shield","open",[9,14,15,20,81,86],"Component to design","Show before and after, observed and proposed states, exact authority, risk, cost, and expired or changed approval with a safe return path."],
  ["registry","Component registry & lifecycle","file","open",[4,17,81,84,85,86],"System contract to design","Define versioned IDs, minimum sizes, variants, inputs, output effects, scope, serializable state, dependencies, and deprecation or migration."],
  ["workstation","Workstation controls","dock","open",[7,8,10,16,17,18,19,81,92],"Component family to design","Show resize, float, detach, link, restore and undo on complete workstation profiles with keyboard alternatives and focus continuity."],
  ["confidential","Confidential display & scope","lock","open",[2,14,20,81,86,95,98],"Component family to design","Demonstrate redaction, scope revocation, screen sharing, consent, stale or out-of-order context, and safe manual fallbacks."],
  ["performance","Performance & scale states","pulse","open",[5,11,82,97,98,99],"Evidence and states to design","Define rendering and interaction budgets, scale fixtures at 25, 100, 1,000 and 10,000 objects, degradations and privacy-aware instrumentation."],
  ["qualification","Journey & accessibility evidence","file","open",[4,16,17,18,81,85,92,98,99,100],"Qualification to complete","Complete component variants and cross-package journey coverage, including keyboard, assistive technology, device, permission and degradation evidence."],
];
const packages=[];
const dsLinks={};
const dsEvidence={
  foundations:"Palette specimen and live theme switching in Standards. Desktop and phone captures.",
  controls:"Error-state capture and local keyboard focus, validation and recovery checks.",
  status:"Local semantic status and sample provenance fixture. Source trace reviewed.",
  shell:"Integrated organization/company shell and the six-workspace navigation already in the fixture. Desktop and compact entry checks.",
  atlas:"Organization and company Atlas fixtures, Graph/List alternatives and review-to-Graph browser check.",
  inspectors:"Desktop inspector, compact sheet and keyboard focus return from a sample modal.",
  presence:"Contextual, expanded and audio-off Live examples from the integrated PAIGE reference. Mode routing tested.",
  recovery:"Compact denial capture and local loading, empty, stale, error and recovery variants."
};
const dsTabs={components:"Components",standards:"Standards",requirements:"Requirements",receipts:"Review receipts"};
const ds={tab:"components",filter:"all",component:"foundations",variant:"Default",page:0,requirementsPage:0,requirement:"",catalog:false};
const dsCompact=matchMedia("(max-width:800px)");
const dsId=n=>"UX-"+String(n).padStart(3,"0");
const dsTag=status=>'<span class="ds-status ds-'+status+'">'+componentStatus[status]+'</span>';
const dsLink=(title,url)=>'<a href="'+url+'"'+(url.startsWith("https")?' target="_blank" rel="noopener"':'')+'>'+title+'</a>';
function dsPages(page,total,kind){
  return '<div class="ds-pages"><span>Page '+(page+1)+' of '+total+'</span>'+
    button("Previous","","ds-pager",{key:"ds-"+kind+"-prev",value:kind+":-1",disabled:page===0})+
    button("Next","","ds-pager",{key:"ds-"+kind+"-next",value:kind+":1",disabled:page+1>=total})+'</div>';
}
function dsPreview(id,variant){
  const state=variant.toLowerCase();
  const message={
    Default:"Changes are ready to review.",Focus:"A visible outline identifies the next keyboard action.",Disabled:"Review is unavailable until scope has been confirmed.",
    Loading:"Waiting for the sample response.",Empty:"No activity in this sample scope.",Denied:"Permission is required to view this resource.",
    Stale:"The evidence is older than the sample observation window.",Error:"The sample response could not be read.",Recovery:"The last known view is available. Refresh to retry."
  }[variant];
  if(id==="foundations")return '<div class="ds-foundation-preview"><div class="ds-identity">'+icon("cloud","cloud")+'<div><small>Intelligent Command</small><strong>PAIGE Cloud</strong><span>Midnight · Command gold · Instrument Sans</span></div></div><div class="ds-colors">'+colors.map(([name,hex])=>'<div><i style="background:'+hex+'"></i><span>'+name+'<small>'+hex+'</small></span></div>').join("")+'</div></div>';
  if(id==="status")return '<div class="ds-status-preview"><div class="specimens">'+[["Available","file","available"],["Not connected","info","unavailable"],["Planned","file","stale"],["Degraded","clock","stale"],["Unknown","info","offline"],["Failed","info","error"]].map(args=>tag(...args)).join("")+'</div>'+facts([["Scope","Sample company / Development"],["Observed at","29 NOV 2026 · 17:01 UTC"],["Provenance","Design fixture · recorded timestamp sample"]])+button("Inspect sample provenance","file","ds-source",{key:"ds-source"})+'</div>';
  if(id==="shell"||id==="atlas"||id==="presence"){
    const features={
      shell:["Workspace","Mission Control","Company switcher","Commands"],atlas:["Infrastructure Atlas","Atlas","Graph","List"],presence:["PAIGE Presence","Contextual chat","Expanded conversation","PAIGE Live"]
    }[id];
    const selected=ds.feature&&features.includes(ds.feature)?ds.feature:features[1];
    return '<div class="ds-inline-demo"><strong>'+features[0]+'</strong><div class="specimens">'+features.slice(1).map(f=>button(f,"","ds-feature",{value:f,key:"ds-feature-"+f,pressed:selected===f})).join("")+'</div><div class="ds-selected-example">'+icon(id==="presence"?"paige":id==="shell"?"org":"grid")+'<span>'+selected+'</span></div>'+
      button("Open "+selected+" reference",id==="presence"?"paige":"arrow","ds-open-example",{value:id+":"+selected,key:id==="presence"?"ds-presence":"ds-open-workspace"})+'</div>';
  }
  if(id==="inspectors")return '<div class="ds-inline-demo">'+facts([["Resource","Sample application"],["Scope","Company / Development"],["Access","Read only · sample"]])+button("Open sample inspector","dock","ds-inspect",{key:"ds-inspect"})+'</div>';
  if(id==="controls"){
    const invalid=variant==="Error";
    return '<form class="ds-inline-demo" id="ds-example-form" novalidate><label for="ds-field">Workspace name</label><input id="ds-field" class="field" type="text" required value="'+(invalid?"":"Sample workspace")+'" aria-describedby="ds-field-hint"'+(invalid?' aria-invalid="true"':"")+(variant==="Disabled"?" disabled":"")+'><p id="ds-field-hint" class="'+(invalid?"ds-error":"tmeta")+'">'+(invalid?"Enter a workspace name to continue.":message)+'</p><div class="specimens"><button type="submit" class="btn primary'+(variant==="Focus"?" ds-demo-focus":"")+'" data-key="ds-example-action"'+(variant==="Disabled"?" disabled":"")+'>Review changes</button>'+button("Reset example","","ds-state",{value:"Default",key:"ds-example-reset"})+'</div><span id="ds-example-feedback" role="status"></span></form>';
  }
  return '<div class="ds-inline-demo">'+tag(variant,state==="denied"?"lock":state==="loading"||state==="stale"?"clock":"info",state)+'<p class="ds-state-message">'+message+'</p>'+([ "Error","Recovery","Stale" ].includes(variant)?button("Refresh sample","clock","ds-state",{value:"Default",key:"ds-example-reset"}):"")+'</div>';
}
function dsSpecimen(entry){
  const [id,name,glyph,status,ux,description,gap]=entry;
  const variants=id==="controls"?["Default","Focus","Disabled","Error"]:id==="recovery"?["Default","Loading","Empty","Denied","Stale","Error","Recovery"]:[];
  return '<section class="ds-specimen" aria-labelledby="ds-specimen-title"><div class="ds-specimen-head"><div><span class="ds-kicker">'+(status==="prepared"?"Specimen":"Open design work")+'</span><h2 id="ds-specimen-title" tabindex="-1">'+name+'</h2></div>'+dsTag(status)+'</div>'+
    (status==="prepared"?
      (variants.length?'<div class="ds-states" role="group" aria-label="Interaction state">'+variants.map(v=>button(v,"","ds-state",{value:v,key:"ds-variant-"+v,pressed:ds.variant===v})).join("")+'</div>':"")+
      '<div class="ds-stage" aria-label="Local component example">'+dsPreview(id,ds.variant)+'</div>':
      '<div class="ds-stage ds-gap"><span class="tile">'+icon(glyph)+'</span><strong>'+description+'</strong><p>'+gap+'</p></div>')+
    '<div class="ds-specimen-notes">'+(status==="prepared"?'<p>'+description+'</p><p class="muted">'+gap+'</p>':"")+
    '<div class="ds-trace" role="group" aria-label="Linked requirements">'+ux.map(n=>button(dsId(n),"","ds-requirement",{cl:"btn subtle",value:dsId(n),key:"ds-trace-"+n})).join("")+'</div><details class="ds-component-evidence"><summary>Component evidence</summary>'+
    '<p class="mono">VD-01 / '+id+' · IC-R01 v0.6</p><p>'+ (dsEvidence[id]||"Independent trace lists the missing design work. A reviewable specimen is outstanding.")+'</p><p>Owner disposition · '+(status==="prepared"?"Pending":"Outstanding")+'</p>'+'</details></div></section>';
}
function dsComponents(){
  const shown=designs.filter(item=>ds.filter==="all"||item[3]===ds.filter);
  const selected=shown.find(item=>item[0]===ds.component)||shown[0];
  const subset=shown.slice(ds.page*6,(ds.page+1)*6);
  return '<div class="ds-workbench"><section class="ds-catalog" aria-label="Component catalogue"><button type="button" class="btn ds-catalog-toggle" data-do="ds-catalog" data-key="ds-catalog" aria-controls="ds-catalog-body" aria-expanded="'+ds.catalog+'">'+icon("list")+'Browse '+designs.length+' components'+icon("chev")+'</button><div id="ds-catalog-body"'+(ds.catalog?' class="ds-catalog-expanded"':'')+'><div class="ds-catalog-head"><label for="ds-filter">Component status</label><select id="ds-filter">'+[["all","All components"],...Object.entries(componentStatus)].map(([k,v])=>'<option value="'+k+'"'+(k===ds.filter?' selected':'')+'>'+v+' ('+designs.filter(item=>k==="all"||item[3]===k).length+')</option>').join("")+'</select></div>'+
    (subset.length?'<div class="ds-list">'+subset.map(([id,name,glyph,status])=>button('<b>'+name+'</b>'+dsTag(status),glyph,"ds-component",{cl:"ds-row",value:id,key:"ds-component-"+id,pressed:selected?.[0]===id})).join("")+'</div>'+dsPages(ds.page,Math.ceil(shown.length/6),"components"):'<p class="ds-none">There are no component-level Owner approvals on record.</p>')+'</div></section>'+
    (selected?dsSpecimen(selected):'<section class="ds-specimen ds-none"><h2>Component approvals</h2><p>IC-R01 v0.4 records the approved initial visual direction.</p>'+button("See the direction receipt","file","ds-tab",{value:"receipts",key:"ds-empty-receipt"})+'</section>')+'</div>';
}
function dsRequirementsView(){
  const subset=designRequirements.slice(ds.requirementsPage*8,(ds.requirementsPage+1)*8);
  return '<section class="ds-requirements" aria-label="DOC-03 requirements"><div class="ds-section-intro"><span>32 DOC-03 requirements apply to VD-01.</span>'+dsLink("Open DOC-03",dsLinks.uxd)+'</div>'+
    subset.map(([id,name,description,flow,acceptance])=>'<details class="ds-requirement"'+(id===ds.requirement?' open':'')+'><summary>'+icon("chev")+'<span class="mono">'+id+'</span><strong>'+esc(name)+'</strong></summary><div class="ds-requirement-body"><p>'+esc(description)+'</p><dl><dt>DOC-04 flow</dt><dd>'+esc(flow)+'</dd><dt>Acceptance</dt><dd>'+esc(acceptance)+'</dd></dl><div class="ds-trace" role="group" aria-label="Related component specimens">'+designs.filter(item=>item[4].map(dsId).includes(id)).map(([i,n,,status])=>button(n+" · "+componentStatus[status],"","ds-jump-component",{value:i,key:"ds-jump-"+i})).join("")+'</div></div></details>').join("")+dsPages(ds.requirementsPage,Math.ceil(designRequirements.length/8),"requirements")+'</section>';
}
function dsReceipts(){
  return '<section class="ds-receipts" aria-label="Package acceptance receipts"><div class="ds-acceptance"><div><h2>Owner decisions</h2><p>IC-R01 v0.4 · initial visual direction approved. VD-01 package decision pending.</p>'+'</div></div>'+
    '<div class="ds-package-list">'+packages.map(([name,status,detail,link],i)=>'<div class="ds-package"><span class="mono">VD-'+String(i+1).padStart(2,"0")+'</span><div><strong>'+name+'</strong><p>'+detail+'</p></div><div><span>'+status+'</span>'+(link?dsLink("Open evidence",dsLinks[link]):"")+(i===2?button("Review v0.5 account entry","lock","access-start",{key:"ds-vd03",value:"email"}):"")+'</div></div>').join("")+'</div>'+
    '<p class="ds-closure">A package acceptance receipt records the version, coverage, desktop and mobile evidence, independent finding dispositions, and an explicit Owner decision.</p></section>';
}
function foundation(){
  const views={components:dsComponents,standards:foundationSpecimens,requirements:dsRequirementsView,receipts:dsReceipts};
  return heading("Design system",false,saButton("Foundational UI/UX","file","open","1",{key:"foundation-section-a"})+button("Return to workspace","arrow","page",{value:"overview",key:"foundation-exit"}))+
    '<section class="ds panel" aria-label="VD-01 Global Design System"><div class="ds-mast"><span class="ds-kicker">VD-01 · IC-R01 v0.6</span><span class="ds-status ds-prepared">Package review pending</span></div>'+
    '<nav class="ds-tabs" aria-label="Design system sections">'+Object.entries(dsTabs).map(([key,title])=>button(title,"","ds-tab",{cl:"ds-tab",value:key,key:"ds-tab-"+key,pressed:ds.tab===key})).join("")+'</nav><div class="ds-content">'+views[ds.tab]()+'</div></section>';
}
function dsFocusComponent(trigger){
  if(dsCompact.matches){
    ds.catalog=false;
    render();
    document.querySelector("#ds-specimen-title")?.focus();
    document.querySelector("#ds-specimen-title")?.scrollIntoView({block:"nearest"});
  }else render(trigger);
}
document.addEventListener("submit",event=>{
  if(event.target.id!=="ds-example-form")return;
  event.preventDefault();
  const field=document.getElementById("ds-field");
  if(!field.value.trim()){
    ds.variant="Error";
    render();
    document.getElementById("ds-field")?.focus();
    return;
  }
  field.removeAttribute("aria-invalid");
  const hint=document.getElementById("ds-field-hint");
  hint.className="tmeta";
  hint.textContent="Changes are ready to review.";
  document.getElementById("ds-example-feedback").textContent="Sample review opened. No changes saved.";
});
function designAction(action,value,trigger){
  switch(action){
    case "ds-tab": ds.tab=value;render("ds-tab-"+value);break;
    case "ds-catalog": ds.catalog=!ds.catalog;render(trigger);break;
    case "ds-component":
      ds.component=value;ds.variant="Default";ds.feature="";dsFocusComponent(trigger);break;
    case "ds-state": ds.variant=value;render(trigger);break;
    case "ds-feature": ds.feature=value;render(trigger);break;
    case "ds-open-example": {
      const [family,example]=value.split(":");
      if(family==="atlas"){scope.view=example;switchPage("overview");}
      else if(family==="presence"){
        scope.side="paige";
        scope.commTarget=example==="Contextual chat"?(activeEntry()?.id||"hub"):"hub";
        Object.assign(comm(),{mode:example==="PAIGE Live"?"live":"text",layout:example==="Expanded conversation"?"expand":"auto",view:"conversation",voice:"off",blocked:false});
        showComm(trigger);
      }
      else if(example==="Commands")showNav(trigger,true);
      else if(example==="Company switcher")switcher(trigger);
      else switchPage("overview");
      break;
    }
    case "ds-requirement":
      ds.tab="requirements";ds.requirement=value;ds.requirementsPage=Math.floor(designRequirements.findIndex(row=>row[0]===value)/8);
      render("ds-tab-requirements");break;
    case "ds-jump-component":
      ds.tab="components";ds.filter="all";ds.component=value;ds.variant="Default";ds.feature="";
      ds.page=Math.floor(designs.findIndex(row=>row[0]===value)/6);dsFocusComponent("ds-component-"+value);break;
    case "ds-pager": {
      const [kind,step]=value.split(":");
      if(kind==="components"){
        ds.page+=Number(step);
        ds.component=designs.filter(item=>ds.filter==="all"||item[3]===ds.filter)[ds.page*6][0];
        ds.variant="Default";ds.feature="";render("ds-component-"+ds.component);
      } else {
        ds.requirementsPage+=Number(step);render();document.querySelector(".ds-requirement summary")?.focus();
      }
      break;
    }
    case "ds-inspect":
      showDialog("Sample resource inspector",'<div class="ds-dialog">'+facts([["Resource","Sample application"],["Scope","Company / Development"],["Provenance","Design fixture"]])+'</div>',trigger);
      break;
    case "ds-source":
      showDialog("Sample evidence provenance",'<div class="ds-dialog">'+facts([["Source","Local component fixture"],["Scope","Sample company / Development"],["Observation","29 NOV 2026 · 17:01 UTC"],["Freshness","Historical example · refresh unavailable"]])+'</div>',trigger);
      break;
    default:return false;
  }
  return true;
}

const sectionRequirements = [
  {
    "id": "UX-001",
    "title": "Visual identity",
    "definition": "Versioned brand tokens and shared components; light/dark/accessibility variants without duplicated logic",
    "af": "AF-003 / AF-004 / AF-005",
    "accept": "Inspect token consistency and contrast across representative screens.",
    "vd": [
      "VD-01",
      "VD-02",
      "VD-05",
      "VD-06",
      "VD-09"
    ]
  },
  {
    "id": "UX-002",
    "title": "Persistent context header",
    "definition": "Always identify authorized organization, company, app and environment; production must be unmistakable",
    "af": "AF-003 / AF-004 / AF-005",
    "accept": "Switch scope and verify labels and cleared previous data.",
    "vd": [
      "VD-01",
      "VD-02",
      "VD-03",
      "VD-05",
      "VD-06",
      "VD-09",
      "VD-12"
    ]
  },
  {
    "id": "UX-003",
    "title": "Context-sensitive navigation",
    "definition": "Stable landmarks, progressive disclosure and searchable destinations; avoid unpredictable menu changes",
    "af": "AF-005 / AF-007",
    "accept": "Exercise direct, back and command navigation in different scopes.",
    "vd": [
      "VD-01",
      "VD-02",
      "VD-03",
      "VD-05",
      "VD-06",
      "VD-09",
      "VD-12"
    ]
  },
  {
    "id": "UX-004",
    "title": "Adaptive layouts",
    "definition": "Reusable layout primitives and form-fitting pages; choose arrangement based on task and available width",
    "af": "AF-005",
    "accept": "Verify table, map and form layouts at desktop and mobile widths.",
    "vd": [
      "VD-01",
      "VD-02",
      "VD-03",
      "VD-05",
      "VD-06",
      "VD-09",
      "VD-12"
    ]
  },
  {
    "id": "UX-005",
    "title": "Interactive infrastructure canvas",
    "definition": "Filter, cluster, pan, zoom and progressively disclose verified topology; accessible list alternative",
    "af": "AF-007",
    "accept": "Inspect large inventory and compare actual dependency evidence.",
    "vd": [
      "VD-01",
      "VD-05",
      "VD-06",
      "VD-09"
    ]
  },
  {
    "id": "UX-006",
    "title": "Contextual resource inspector",
    "definition": "Common identity, ownership, state and provenance fields plus resource-specific tabs and actions",
    "af": "AF-007 / AF-018",
    "accept": "Select different nodes; no stale or foreign resource details.",
    "vd": [
      "VD-01",
      "VD-05",
      "VD-06",
      "VD-09"
    ]
  },
  {
    "id": "UX-007",
    "title": "Dockable conversational workspace",
    "definition": "Preserve history, drafts and operating scope during navigation and layout changes",
    "af": "AF-008",
    "accept": "Navigate, dock and restore a draft without context leakage.",
    "vd": [
      "VD-01",
      "VD-04",
      "VD-05",
      "VD-06",
      "VD-07",
      "VD-09"
    ]
  },
  {
    "id": "UX-008",
    "title": "PAIGE-directed screen navigation",
    "definition": "Use registered, permission-aware interface actions, never arbitrary generated code",
    "af": "AF-005 / AF-008",
    "accept": "Resolve authorized destinations; deny foreign or unregistered actions.",
    "vd": [
      "VD-01",
      "VD-04",
      "VD-05",
      "VD-06",
      "VD-07",
      "VD-08",
      "VD-09"
    ]
  },
  {
    "id": "UX-009",
    "title": "Strategic decision overlays",
    "definition": "Exact target, scope, before/after, cost, risk, approval and recovery limits",
    "af": "AF-009 / AF-019",
    "accept": "Edit plan and show invalidated approval; reject without effect.",
    "vd": [
      "VD-01",
      "VD-04",
      "VD-05",
      "VD-06",
      "VD-07",
      "VD-08",
      "VD-09",
      "VD-11",
      "VD-12"
    ]
  },
  {
    "id": "UX-010",
    "title": "Immersive full-screen focus mode",
    "definition": "Expand eligible surfaces and restore original view, selection and focus on exit",
    "af": "AF-007",
    "accept": "Enter and exit focus with keyboard and pointer.",
    "vd": [
      "VD-01",
      "VD-05",
      "VD-06",
      "VD-07",
      "VD-09"
    ]
  },
  {
    "id": "UX-011",
    "title": "Meaningful progress and activity visualization",
    "definition": "Derive progress from durable operation events; no fabricated percentages",
    "af": "AF-009 / AF-014 / AF-020",
    "accept": "Show queued, active, blocked, canceled, unknown and verified outcomes.",
    "vd": [
      "VD-01",
      "VD-05",
      "VD-06",
      "VD-07",
      "VD-09"
    ]
  },
  {
    "id": "UX-012",
    "title": "Contextual command palette",
    "definition": "Search authorized pages/resources and distinguish navigation from consequential actions",
    "af": "AF-005 / AF-007 / AF-009",
    "accept": "Search, navigate and deny mutation without required authority.",
    "vd": [
      "VD-01",
      "VD-05",
      "VD-06",
      "VD-07",
      "VD-09"
    ]
  },
  {
    "id": "UX-013",
    "title": "Consistent operational status language",
    "definition": "Semantic labels for operational, read-only, not connected, restricted, degraded, planned, stale, unknown and failed",
    "af": "AF-003 / AF-020",
    "accept": "Verify each state uses text and evidence, not color alone.",
    "vd": [
      "VD-01",
      "VD-02",
      "VD-03",
      "VD-05",
      "VD-06",
      "VD-09",
      "VD-12"
    ]
  },
  {
    "id": "UX-014",
    "title": "Evidence and provenance visualization",
    "definition": "Material claims link to source, scope, observation period and freshness",
    "af": "AF-007 / AF-020",
    "accept": "Open evidence from a resource and chart; show missing evidence.",
    "vd": [
      "VD-01",
      "VD-05",
      "VD-06",
      "VD-08",
      "VD-09",
      "VD-11",
      "VD-12"
    ]
  },
  {
    "id": "UX-015",
    "title": "Before-and-after change comparisons",
    "definition": "Distinguish observed, proposed and simulated states; expose dependency and cost effects",
    "af": "AF-019",
    "accept": "Review simulated diff with zero provider effect.",
    "vd": [
      "VD-01",
      "VD-05",
      "VD-06",
      "VD-08",
      "VD-09",
      "VD-11",
      "VD-12"
    ]
  },
  {
    "id": "UX-016",
    "title": "Responsive desktop and mobile layouts",
    "definition": "Task-specific composition rather than shrinking desktop; preserve core controls",
    "af": "AF-005",
    "accept": "Test compact layout, touch, zoom and supported browser matrix.",
    "vd": [
      "VD-01",
      "VD-02",
      "VD-03",
      "VD-05",
      "VD-06",
      "VD-09",
      "VD-12"
    ]
  },
  {
    "id": "UX-017",
    "title": "Accessible alternative interaction paths",
    "definition": "Keyboard, screen reader, non-dragging and equivalent list alternatives",
    "af": "AF-005 / AF-007",
    "accept": "Complete navigation and panel movement without dragging.",
    "vd": [
      "VD-01",
      "VD-02",
      "VD-03",
      "VD-05",
      "VD-06",
      "VD-09",
      "VD-12"
    ]
  },
  {
    "id": "UX-018",
    "title": "Reduced-motion and user-controlled animation",
    "definition": "Optional purposeful transitions; animation never delays or fabricates action",
    "af": "AF-005 / AF-007",
    "accept": "Honor preference and retain identical semantic data.",
    "vd": [
      "VD-01",
      "VD-02",
      "VD-03",
      "VD-05",
      "VD-06",
      "VD-09",
      "VD-12"
    ]
  },
  {
    "id": "UX-019",
    "title": "Navigation history and workspace continuity",
    "definition": "Restore valid routes and preferences only after revalidating permissions",
    "af": "AF-005",
    "accept": "Back, forward, reload, revoke and resume.",
    "vd": [
      "VD-01",
      "VD-03",
      "VD-05",
      "VD-06",
      "VD-07",
      "VD-09",
      "VD-12"
    ]
  },
  {
    "id": "UX-020",
    "title": "Explicit human authority and approval interfaces",
    "definition": "Separate conversational intent, read-only action and immutable operational approval",
    "af": "AF-009",
    "accept": "Changed, expired or foreign approvals cannot execute.",
    "vd": [
      "VD-01",
      "VD-03",
      "VD-05",
      "VD-06",
      "VD-08",
      "VD-09",
      "VD-12"
    ]
  }
];

const saVersion="IC-R01 v0.8";
const saRoute=/^UX-0(0[1-9]|1[0-9]|20)$/;
const saCompact=matchMedia("(max-width:820px)");
const sa={id:1,scope:"production",resource:"",filter:"",cluster:"",map:"Atlas",zoom:100,x:0,y:0,tab:"Summary",layout:"Map",panel:"right",nav:null,plan:1,replicas:2,approval:null,decision:"",operation:0,status:0,motion:"system",continuity:"",point:0,chart:true};
const saGroups=[["Foundation",1,4],["Infrastructure",5,6],["PAIGE & decisions",7,9],["Console controls",10,14],["Interaction & authority",15,20]];
const saContexts={
  production:{company:"Northstar Systems",app:"Release Console",environment:"Production",signal:"Verified health sample",id:"sample-release-console"},
  development:{company:"Relay Studio",app:"Document Index",environment:"Development",signal:"Queued indexing sample",id:"sample-document-index"}
};
const saServices=[
  ["edge","Ingress","Edge","API gateway","Operational"],["work","Compute","Runtime","Worker service","Degraded"],["data","Storage","Data","Object store","Read-only"]
].flatMap(([key,name,team,type,state])=>Array.from({length:40},(_,i)=>({
  id:key+"-"+(i+1),name:name+" "+String(i+1).padStart(2,"0"),group:key,type,team:team+" operations",state:i===0?state:"Operational",
  deps:key==="edge"?["work-"+(i+1)]:key==="work"?["data-"+(i+1)]:[]
})));
const saClusters={edge:"Ingress",work:"Compute",data:"Storage"};
const saPaletteVars=["--ink","--surface","--gold","--text","--line","--teal","--orange","--red"];
const saScopedScenes=new Set([2,4,5,6,8,9,10,11,12,13,14,15,16,17,18,20]);
const saStacked=matchMedia("(max-width:520px)");
const saOutcomes=[
  ["Queued","queue.admitted","09:02:00","Accepted for a worker lease.","queue","clock"],
  ["Active","worker.started","09:02:18","A worker acknowledged the scoped operation.","active","pulse"],
  ["Blocked","gate.blocked","09:02:42","Awaiting review evidence. Retry is withheld while the gate is blocked.","blocked","lock"],
  ["Canceled","operation.canceled","09:03:09","Cancellation acknowledged before publication.","canceled","close"],
  ["Unknown","receipt.missing","09:03:22","Verification receipt is missing. Current outcome is unknown.","unknown","info"],
  ["Verified","readback.verified","09:04:13","Artifact digest and scoped readback match the fixture.","verified","check"]
];
const saHealth=[
  ["Operational","verified","check","Health receipt was verified."],["Read-only","active","lock","Role permits reads in this scope."],
  ["Not connected","unknown","branch","No provider attachment receipt."],["Restricted","blocked","lock","Permission check denied this scope."],
  ["Degraded","blocked","pulse","Latency sample exceeded its threshold."],["Planned","queue","file","Draft plan has no execution receipt."],
  ["Stale","blocked","clock","Source observation window has expired."],["Unknown","unknown","info","No verifiable source is available."],
  ["Failed","critical","close","Verification returned a recorded error."]
];
const saChart=[[76,"09:01","Queue accepted"],[121,"09:02","Worker received"],[94,"09:03","Readback complete"],[null,"09:04","Evidence unavailable"]];
const saTitles={1:"Shared identity",2:"Active scope",3:"Workspace navigation",4:"Adaptive task layouts",5:"Infrastructure Atlas",6:"Resource inspection",7:"Conversation continuity",8:"PAIGE navigation",9:"Decision review",10:"Focus mode",11:"Operation timeline",12:"Contextual commands",13:"Operational statuses",14:"Evidence & provenance",15:"Change comparison",16:"Responsive workspace",17:"Accessible alternatives",18:"Motion controls",19:"Revalidate a workspace",20:"Approval authority"};
const saButton=(caption,glyph,op,value="",settings={})=>button(caption,glyph,"sa-"+op,{value,key:"sa-"+op+(value!==""?"-"+value:""),...settings});
const saBadge=(name,style,glyph)=>'<span class="sa-badge '+style+'">'+icon(glyph)+esc(name)+'</span>';
const saOptions=(items,op,current,label)=>'<div class="sa-options" role="group" aria-label="'+label+'">'+items.map(([v,n])=>saButton(n,"",op,v,{pressed:String(current)===String(v)})).join("")+'</div>';
const saLocal=label=>'<span class="sa-local">'+icon("file")+label+'</span>';
const saURL=id=>(scope.company?"#company/"+scope.company:"#organization")+"/section-a/"+dsId(id);
function saOpen(id,push=true,focus=true){
  if(!sectionRequirements[id-1])return;
  sa.id=id;scope.page="section-a";scope.focus=false;scope.side="inspector";
  if(push)history.pushState(null,"",saURL(id));
  render();
  if(focus)document.querySelector("#workspace-title")?.focus();
}
function saHeader(){
  if(!saScopedScenes.has(sa.id))return "";
  const record=saContexts[sa.scope];
  return '<div class="sa-scope" aria-label="Active sample workspace"><div><span>Organization</span><b>PAIGE Cloud</b></div>'+
    '<div><span>Company</span><b>'+record.company+'</b></div><div><span>Application</span><b>'+record.app+'</b></div><div><span>Environment</span>'+
    (sa.scope==="production"?saBadge("Production","blocked","shield"):"<b>Development</b>")+'</div>'+saLocal("Sample operating scope")+'</div>';
}
function saFrame(title,controls,body,foot=""){
  return '<section class="sa-scene" aria-label="'+title+'"><div class="sa-scene-head"><h2>'+title+'</h2>'+controls+'</div><div class="sa-body">'+body+'</div>'+(foot?'<div class="sa-foot">'+foot+'</div>':"")+'</section>';
}
function saIdentity(){
  const roleSamples=saBadge("Verified evidence","verified","check")+saBadge("Review required","blocked","info")+saBadge("Readback failed","critical","close")+saBadge("Read-only context","active","lock");
  return saFrame("Identity in use",saOptions([["dark","Midnight"],["light","Daylight"],["contrast","High contrast"]],"theme",scope.theme,"Theme"),'<div class="sa-identity"><div class="sa-mark">'+icon("cloud","cloud")+'</div><div><b>PAIGE Cloud</b><p>Intelligent Command · shared visual tokens</p></div></div><div class="sa-swatches" aria-label="All eight approved palette roles">'+colors.map(([name,hex],index)=>'<span><i style="background:var('+saPaletteVars[index]+')"></i><span>'+name+(scope.theme==="dark"?'<small>'+hex+'</small>':"")+'</span></span>').join("")+'</div>'+
    '<div class="sa-palette-status" aria-label="Semantic role examples">'+roleSamples+'</div><div class="sa-split"><section><h3>Workspace</h3><p class="muted">Page title, context and evidence share the same theme.</p>'+saButton("Open standards","file","standards")+'</section><section><h3>Account</h3><p class="muted">Form fields, errors and focus use the same tokens.</p>'+saButton("Open account entry","lock","account")+'</section></div>',saLocal("Approved palette · active theme variants"));
}
function saContext(){
  const c=saContexts[sa.scope];
  return saFrame("Scope switching",saOptions([["production","Production workspace"],["development","Development workspace"]],"scope",sa.scope,"Switch sample workspace"),
    '<div class="sa-callout"><h3>'+c.app+'</h3><p>'+c.signal+'</p><p class="tmeta">Only evidence for the current workspace appears here.</p></div>'+facts([["Evidence scope",c.id],["Authority","Read-only design fixture"]]),saLocal("Sample application and environment"));
}
function saNavigation(){
  const link=(name,path)=>'<a class="btn" href="'+path+'">'+name+'</a>';
  return saFrame("Navigate the console",saButton("Open Commands","search","native-commands"),'<div class="sa-split"><section><h3>Organization</h3><p class="muted">Open a canonical destination directly.</p>'+link("Projects & applications","#organization/projects")+'</section><section><h3>Company</h3><p class="muted">Follow the same navigation in company scope.</p>'+link("Ask PAIGE deployments","#company/ask-paige/deployments")+'</section></div><div class="sa-callout"><h3>Restore this view</h3><p>Open either destination, then use the browser Back or Forward controls. Commands searches all 23 destinations.</p></div>');
}
function saAtlas(focus=false){
  const selected=saServices.find(item=>item.id===sa.resource);
  const group=saServices.filter(r=>(!sa.cluster||r.group===sa.cluster)&&(!sa.filter||r.name.toLowerCase().includes(sa.filter)));
  const clustered=sa.map==="Atlas"&&!sa.cluster&&!sa.filter&&sa.zoom<120;
  const ids=new Set(group.map(item=>item.id));
  const node=item=>saButton(esc(item.name)+' <small>'+item.type+(sa.map==="List"?' · '+item.state:'')+'</small>',item.group==="work"?"cpu":"box","resource",item.id,{cl:"sa-map-item",pressed:sa.resource===item.id});
  const lanes=!clustered&&sa.map==="Atlas"&&!sa.cluster&&!sa.filter;
  const clusterTone={edge:["verified","Operational sample"],work:["blocked","1 degraded"],data:["active","1 read-only"]};
  const display=clustered?Object.entries(saClusters).map(([key,name])=>{
    const [tone,label]=clusterTone[key];
    return saButton(name+' <small>'+group.filter(r=>r.group===key).length+' resources</small><small class="sa-cluster-status '+tone+'">'+label+'</small>',key==="edge"?"branch":key==="work"?"cpu":"box","cluster",key,{cl:"sa-map-item sa-cluster-"+tone});
  }).join(""):
    lanes?group.filter(item=>item.group==="edge").map(edge=>{
      const work=saServices.find(item=>item.id===edge.deps[0]);
      const storage=saServices.find(item=>item.id===work.deps[0]);
      return '<div class="sa-topology-lane" aria-label="'+edge.name+' depends on '+work.name+', which depends on '+storage.name+'">'+[edge,work,storage].map(node).join("")+'</div>';
    }).join(""):group.map(node).join("");
  const controls=saOptions([["Atlas","Atlas"],["List","List"]],"map",sa.map,"Infrastructure view")+
    (focus?saButton("Exit focus","close","exit-focus"):saButton("Focus","max","focus"));
  const displayView=sa.map==="List"?'<div class="sa-atlas-list" aria-label="Infrastructure list">'+display+'</div>':
    '<div class="sa-map-window" aria-label="Infrastructure sample canvas"><div class="sa-map-grid'+(clustered?" sa-clustered":lanes?" sa-lanes":"")+'" style="--sa-x:'+sa.x+'px;--sa-y:'+sa.y+'px;--sa-zoom:'+sa.zoom/100+'">'+display+'</div></div>';
  const options=sa.map==="Atlas"?'<div class="sa-map-controls" role="group" aria-label="Pan and zoom">'+saButton("","minus","zoom","out",{title:"Zoom out"})+'<span aria-label="Zoom level">'+sa.zoom+'%</span>'+saButton("","plus","zoom","in",{title:"Zoom in"})+
    saButton("Pan left","","pan","left")+saButton("Pan right","","pan","right")+saButton("Pan up","","pan","up")+saButton("Pan down","","pan","down")+saButton("Fit","","fit")+'</div>':"";
  return saFrame("Infrastructure Atlas",'<div class="sa-options">'+controls+'</div>','<div class="sa-map-toolbar"><label for="sa-atlas-filter">Filter resources</label><input type="search" class="field" id="sa-atlas-filter" data-key="sa-atlas-filter" placeholder="e.g. Compute 01" value="'+esc(sa.filter)+'">'+
    (sa.cluster?saButton("All clusters","grid","cluster","all"):"")+'<span class="tmeta">'+group.length+' of '+saServices.length+' sample resources</span></div>'+
    (ids.size?displayView:'<p class="sa-callout">No resources match this filter.</p>')+options+
    (selected?'<div class="sa-atlas-selection"><b>'+selected.name+'</b><span>'+ (selected.deps.length?"Depends on "+selected.deps.map(id=>saServices.find(x=>x.id===id).name).join(", "):"No downstream dependency in sample")+'</span>'+(focus?"":saButton("Compare evidence","file","proof",selected.id))+'</div>':""),
    saLocal("Scoped topology fixture · providers disconnected"));
}
function saInspect(){
  const allowed=saServices.filter(r=>r.id==="edge-1"||r.id==="work-1"||r.id==="data-1");
  const resource=sa.resource==="foreign"?null:allowed.find(r=>r.id===sa.resource)||allowed[0];
  const options=allowed.map(item=>[item.id,item.name]).concat([["foreign","Restricted selection"]]);
  const tabs=resource?(resource.group==="edge"?["Summary","Routes","Evidence"]:resource.group==="work"?["Summary","Dependencies","Evidence"]:["Summary","Access","Evidence"]):[];
  const tab=tabs.includes(sa.tab)?sa.tab:"Summary";
  const rows=resource?{
    Summary:[["Resource ID",resource.id],["Owner",resource.team],["Type",resource.type],["State",resource.state],["Provenance","Topology fixture · 09:02 UTC"]],
    Routes:[["Ingress","HTTPS"],["Next hop","Compute 01"]],
    Dependencies:[["Reads from","Storage 01"],["Contract","Scoped read-only"]],
    Access:[["Role","Read-only"],["Write access","Restricted"]],
    Evidence:[["Source","Local sample registry"],["Window","09:00–09:04 UTC"],["Freshness","Recorded design sample"]]
  }[tab]:[];
  return saFrame("Resource inspector",saOptions(options,"inspect",resource?.id||"foreign","Select resource"),resource?
    '<div class="sa-inspect-title"><span class="tile">'+icon("box")+'</span><div><h3>'+resource.name+'</h3><p class="tmeta">'+resource.type+'</p></div></div>'+saOptions(tabs.map(t=>[t,t]),"inspect-tab",tab,"Resource details")+facts(rows)+saButton(tab==="Evidence"?"Open source evidence":"Inspect dependency evidence","file","proof",resource.id):
    '<div class="sa-callout" role="status">'+saBadge("Restricted","blocked","lock")+'<p>Permission is required. Previous resource details have been cleared.</p></div>',saLocal("Sample resource scope"));
}
function saAdaptive(){
  const filtered=saServices.slice(0,3);
  const table='<table class="sa-table"><thead><tr><th>Resource</th><th>Owner</th><th>State</th></tr></thead><tbody>'+filtered.map(r=>'<tr><th scope="row">'+r.name+'</th><td>'+r.team+'</td><td>'+r.state+'</td></tr>').join("")+'</tbody></table>';
  const form='<form id="sa-layout-form"><label for="sa-layout-name">Workspace name</label><input type="text" class="field" id="sa-layout-name" placeholder="Sample workspace" required maxlength="60"><button type="submit" class="btn primary">Preview form</button><span role="status" id="sa-form-result"></span></form>';
  return saFrame("Select a task layout",saOptions([["Map","Map"],["Table","Table"],["Form","Form"]],"layout",sa.layout,"Task layout"),
    sa.layout==="Map"?'<div class="sa-adaptive-map">'+saButton("Ingress 01","branch","inspect-link","edge-1")+saButton("Compute 01","cpu","inspect-link","work-1")+saButton("Storage 01","box","inspect-link","data-1")+'</div><p class="tmeta">The resource strip fits compact widths without changing the destination.</p>':sa.layout==="Table"?table:form,saLocal("Same responsive controls and layout primitives"));
}
function saConversation(){
  const open=commSide();
  return saFrame("Conversation workspace",'<div class="sa-options">'+saButton("Open PAIGE","paige","comm","open")+saButton("Ask PAIGE scope","grid","comm-scope","ask-paige")+saButton("Folio scope","grid","comm-scope","folio")+'</div>',
    '<div class="sa-callout"><b>'+esc(scopeName())+'</b><p>Write a draft and preview a reply. Float, expand, dock or open the console’s Projects destination. Return here or switch away and back to inspect the scoped draft.</p></div>'+
    (open&&commDocked()&&comm().layout==="auto"?'<div class="sa-conversation-dock">'+inspector()+'</div>':""),
    saLocal("Local conversation · microphone and inference off"));
}
const saRegistry=[
  ["projects","Projects & applications","Read destination","allowed"],
  ["compute-01","Compute 01","Read resource","allowed"],
  ["foreign-project","Cross-company target","Read destination","foreign"],
  ["unregistered-action","Unregistered action","Unverified intent","unknown"],
  ["deploy","Deploy production","Consequential action","approval"]
];
function saNavigationResult(){
  if(!sa.nav)return "";
  const [id,name,kind,authority]=sa.nav;
  return '<div class="sa-callout" role="status">'+saBadge(authority==="allowed"?"Authorized sample read":authority==="approval"?"Approval required":"Unavailable",""+(authority==="allowed"?"verified":"blocked"),authority==="allowed"?"check":"lock")+
    '<p>'+(authority==="allowed"?esc(name)+" is registered for this scope.":authority==="approval"?"A conversational request does not authorize deployment.":authority==="foreign"?"The requested target is outside this scope.":"No registered interface action matches the request.")+'</p>'+
    (authority==="allowed"?saButton("Open "+name,"arrow","nav-open",id):saButton("Open manual navigation","search","native-commands"))+'</div>';
}
function saNavigationAssistant(){
  if(sa.id===12)return saFrame("Search scoped commands",saButton("Open console Commands","search","native-commands"),'<label for="sa-command-search">Search pages, resources and actions</label><input type="search" id="sa-command-search" class="field" placeholder="Try compute or deploy" value="'+esc(sa.query||"")+'"><div id="sa-command-results">'+saCommandResults(sa.query||"")+'</div>'+saNavigationResult(),saLocal("Local registry · production actions require separate approval"));
  return saFrame("PAIGE-directed navigation","",'<div class="sa-callout"><b>PAIGE · sample navigation</b><p>Preview an intent. Registered read actions can open their destination after you select it.</p></div><div class="sa-options">'+saRegistry.filter(x=>x[0]!=="compute-01"&&x[0]!=="deploy").map(([id,name])=>saButton(name,"arrow","resolve",id)).join("")+'</div>'+saNavigationResult(),saLocal("Registered interface actions · sample authority"));
}
function saCommandResults(query){
  return '<div class="sa-result-list">'+saRegistry.filter(x=>x.slice(1,3).join(" ").toLowerCase().includes(query)).map(([id,name,kind,type])=>saButton(esc(name)+' <small>'+kind+'</small>',type==="allowed"?"search":"lock","resolve",id,{cl:"sa-result"})).join("")+'</div>'+(saRegistry.some(x=>x.slice(1,3).join(" ").toLowerCase().includes(query))?"":"<p>No commands match.</p>");
}
function saPlanDialog(trigger){
  const approval=sa.approval;
  const status=sa.decision||(approval?"Approved sample · revision "+approval.revision:"Awaiting sample review");
  const accepted=sa.decision?sa.decisionKind==="match":!!approval;
  const costs=(sa.replicas-1)*8;
  const content='<div class="sa-decision">'+saBadge(status,accepted?"verified":"blocked",accepted?"check":"lock")+
    facts([["Exact target","Sample Release Console · worker pool"],["Scope","Northstar Systems / Production · sample"],["Plan revision","r"+sa.plan],["Risk","Moderate · increased capacity and downstream traffic"],["Recovery","Restore one replica. External events cannot be reversed."]])+
    '<div class="sa-diff"><div><span>Observed</span><b>1 replica</b><small>$8 / month · illustrative</small></div><div><span>Proposed</span><b>'+sa.replicas+' replicas</b><small>$'+sa.replicas*8+' / month · illustrative</small></div><div><span>Simulated impact</span><b>+$'+costs+' / month</b><small>Same storage target · more concurrent readers</small></div></div>'+
    (approval?facts([["Approval record",approval.id],["Actor",approval.actor],["Revision / scope",approval.revision+" / "+approval.scope],["Expiry",approval.expires+ " · fixture clock"]]):"")+
    '<div class="sa-options">'+saButton("Edit target capacity","plus","edit-plan")+saButton("Record sample approval","check","approve-plan")+saButton("Reject plan","close","reject-plan")+'</div>'+
    (sa.id===20?'<div class="sa-options">'+saButton("Validate matching approval","shield","validate-approval","match")+saButton("Check changed revision","info","validate-approval","change")+saButton("Check expired approval","clock","validate-approval","expired")+saButton("Check foreign approval","lock","validate-approval","foreign")+'</div>':"")+
    '<p class="tmeta">Review fixture · provider execution disabled · observed value remains one replica.</p></div>';
  showDialog("Review proposed capacity change",content,trigger,trigger&&trigger!=="sa-decision"?undefined:"#dialog-title");
}
function saDecision(){
  return saFrame(sa.id===15?"Compare operating states":sa.id===20?"Human approval boundary":"Review a decision",saButton("Open decision overlay","shield","decision"),
    '<div class="sa-diff"><div><span>Observed</span><b>1 replica</b><small>Sample target baseline</small></div><div><span>Proposed</span><b>'+sa.replicas+' replicas</b><small>Editable proposal · r'+sa.plan+'</small></div><div><span>Simulated</span><b>+$'+((sa.replicas-1)*8)+'/mo</b><small>Shared storage; increased concurrency</small></div></div>'+
    '<div class="sa-callout"><p>'+(sa.decision?esc(sa.decision):sa.id===20?"Validate a matching, changed, expired or foreign approval using the sample record.":"Open the overlay to inspect scope, risk, estimated cost and recovery. Record an approval, edit the proposal, then reject it.")+'</p></div>',saLocal("Decision sample · no provider effect"));
}
function saActivity(){
  const [name,type,time,detail,style,glyph]=saOutcomes[sa.operation];
  return saFrame("Operation timeline",saButton("Next sample","arrow","operation",String((sa.operation+1)%saOutcomes.length)),
    '<div class="sa-timeline"><div class="sa-events" role="group" aria-label="Independent event scenarios">'+saOutcomes.map(([n,t,at,,k,g],i)=>saButton(saBadge(n,k,g)+'<small>'+at+' UTC</small>',"","operation",String(i),{cl:"sa-event",pressed:i===sa.operation})).join("")+'</div><div class="sa-event-detail" role="status"><span class="tmeta">Sample operation '+(sa.operation+1)+' · '+time+' UTC</span><h3>'+name+'</h3><p>'+detail+'</p>'+facts([["Latest event",type],["Receipt","sample-event-"+(sa.operation+1)],["Source","Operation event fixture"]])+'<ol class="sa-event-chain">'+(sa.operation>0?'<li><time>09:02:00 UTC</time> · Queue admitted</li>':'')+(sa.operation>1?'<li><time>09:02:18 UTC</time> · Worker acknowledged</li>':'')+'<li><time>'+time+' UTC</time> · '+name+'</li></ol></div></div>',saLocal("Independent event histories · progress follows receipts"));
}
function saStatus(){
  const [label,k,glyph,evidence]=saHealth[sa.status];
  return saFrame("Semantic states","",'<div class="sa-statuses" role="group" aria-label="Status states">'+saHealth.map(([n,k,g],i)=>saButton(saBadge(n,k,g),"","status",String(i),{cl:"sa-status-option",pressed:sa.status===i})).join("")+'</div><div class="sa-callout" role="status"><h3>'+label+'</h3><p>'+evidence+'</p>'+saButton("Inspect status evidence","file","status-proof",String(sa.status))+'</div>',saLocal("Labels, icons and evidence"));
}
function saProvenance(){
  const [value,time,note]=saChart[sa.point];
  const content=sa.chart?'<div class="sa-chart" aria-label="Sample request throughput by observation time">'+saChart.map(([v,t],i)=>saButton('<span class="sa-bar" style="--sa-height:'+((v||0)*.8)+'px"></span><strong>'+(v===null?"Missing":v+" req/s")+'</strong><small>'+t+' UTC</small>',"","chart-point",String(i),{cl:"sa-chart-point",pressed:i===sa.point})).join("")+'</div>':
    '<table class="sa-table"><thead><tr><th>UTC</th><th>Throughput</th><th>Evidence</th></tr></thead><tbody>'+saChart.map(([v,t,n],i)=>'<tr><th scope="row">'+t+'</th><td>'+(v===null?"Missing":v+" req/s")+'</td><td>'+saButton(n,"file","chart-point",String(i))+'</td></tr>').join("")+'</tbody></table>';
  return saFrame("Evidence and provenance",saOptions([["chart","Chart"],["table","Table"]],"chart-mode",sa.chart?"chart":"table","Throughput view"),content+
    '<div class="sa-callout"><h3>'+note+'</h3><p>'+time+' UTC · '+(value===null?"Source observation is missing.":"Recorded throughput fixture.")+'</p><div class="sa-options">'+saButton("Open chart evidence","file","chart-proof")+saButton("Open resource evidence","file","proof","work-1")+'</div></div>');
}
function saAlternatives(){
  const location=saStacked.matches?(sa.panel==="left"?"above":"below"):sa.panel;
  const list='<section><h3>Infrastructure list</h3><p>Open the same resources by name with keyboard or touch.</p>'+saButton("Open Compute 01","arrow","inspect-link","work-1")+'</section>';
  const inspector='<section class="sa-inspector-alternative"><h3>Resource inspector</h3><p>Panel positioned '+location+'.</p>'+saButton("Open evidence","file","proof","work-1")+'</section>';
  return saFrame("Keyboard and non-drag alternatives",saOptions([["left",saStacked.matches?"Panel above":"Panel left"],["right",saStacked.matches?"Panel below":"Panel right"]],"panel",sa.panel,"Move the inspector"),'<div class="sa-split sa-panel-'+sa.panel+'">'+(sa.panel==="left"?inspector+list:list+inspector)+'</div>',saLocal("Focus, labeled controls and equivalent List view"));
}
function saMotion(){
  const reduce=scope.reduce||matchMedia("(prefers-reduced-motion: reduce)").matches;
  return saFrame("Motion and semantic parity",saOptions([["system","Follow device"],["reduce","Reduce motion"]],"motion",sa.motion,"Animation preference"),
    '<p class="tmeta">Effective motion: '+(reduce?"Reduced":"Standard")+'</p><div class="sa-options">'+saButton("Switch observation","pulse","motion-event")+'</div><div class="sa-motion-reading" data-reading="'+sa.operation%2+'" aria-live="polite">'+saMotionReceipt()+'</div>');
}
function saMotionReceipt(){
  return saBadge(sa.operation%2?"Verified":"Queued",sa.operation%2?"verified":"queue",sa.operation%2?"check":"clock")+
    '<p>Receipt · motion-sample-'+(sa.operation%2+1)+' · '+(sa.operation%2?"09:03":"09:00")+' UTC.</p>';
}
function saContinuity(){
  const revoked=saGrant()!=="allow";
  const opened=sa.continuityView&& !revoked;
  return saFrame("Workspace continuity",saButton("Revalidate sample access","shield","revalidate"),
    '<div class="sa-callout" role="status"><h3>'+(revoked?"Workspace access withheld":opened?"Saved workspace restored":"Saved workspace is available")+'</h3><p>'+(revoked?"Access must be revalidated before the saved resource view can return.":"Saved destination is checked against the sample grant.")+'</p></div>'+
    (opened?'<section class="sa-restored-resource"><h3>Compute 01</h3>'+facts([["Destination","Sample compute workspace"],["Restored preference","List view"],["Scope","Local session sample"]])+'</section>':"")+
    '<div class="sa-options">'+saButton("Revoke sample access","lock","revoke")+saButton("Resume after revalidation","arrow","resume")+
    '<a href="'+saURL(3)+'" class="btn">Open navigation reference</a></div>'+ (sa.continuity?'<p class="tmeta" role="status">'+sa.continuity+'</p>':""),
    saLocal("Browser session fixture · do not enter real account data"));
}
function saGrant(){
  try{return sessionStorage.getItem("sa-review-grant")||"allow";}catch{return sa.memoryGrant||"allow";}
}
function saSetGrant(value){
  sa.memoryGrant=value;
  try{sessionStorage.setItem("sa-review-grant",value);}catch{}
}
function sectionA(){
  const row=sectionRequirements[sa.id-1];
  const sheets={1:saIdentity,2:saContext,3:saNavigation,4:saAdaptive,5:saAtlas,6:saInspect,7:saConversation,8:saNavigationAssistant,9:saDecision,10:saAtlas,11:saActivity,12:saNavigationAssistant,13:saStatus,14:saProvenance,15:saDecision,16:saAdaptive,17:saAlternatives,18:saMotion,19:saContinuity,20:saDecision};
  return heading("Section A · Foundational UI/UX",false,saButton("Design system","file","standards"))+
    '<div class="sa-review panel"><div class="sa-mast"><span>'+saVersion+' · UX-001–020</span><b>Owner review pending</b></div><div class="sa-grid"><nav aria-label="Section A requirements" class="sa-index">'+
    '<label for="sa-picker" class="sr">Choose a Section A requirement</label><select id="sa-picker" data-key="sa-picker">'+sectionRequirements.map((r,i)=>'<option value="'+(i+1)+'"'+(sa.id===i+1?" selected":"")+'>'+r.id+' · '+esc(r.title)+'</option>').join("")+'</select>'+
    saGroups.map(([label,start,end])=>'<section><h2>'+label+'</h2>'+sectionRequirements.slice(start-1,end).map((r,i)=>'<a href="'+saURL(start+i)+'" data-key="sa-req-'+(start+i)+'"'+(sa.id===start+i?' aria-current="page"':"")+'><span>'+r.id.slice(3)+'</span>'+esc(r.title)+'</a>').join("")+'</section>').join("")+
    '</nav><div class="sa-detail"><div class="sa-context"><div><span class="sa-id">'+row.id+'</span><h2 id="sa-active" tabindex="-1">'+esc(row.title)+'</h2></div><span>Design sample</span></div>'+
    '<p class="sa-lead">'+esc(row.accept)+'</p>'+ (sa.scope==="development"&&saScopedScenes.has(sa.id)&&sa.id!==2?saFrame("No sample resource evidence",saButton("Switch sample workspace","grid","open","2"),'<p class="muted">The Development fixture has no observations for this surface. Production evidence stays in its original scope.</p>'):sheets[sa.id]())+
    '<details class="sa-trace"><summary>Requirement & evidence</summary><p>'+esc(row.definition)+'</p><p><b>Application flows</b> '+row.af+'</p><p><b>Visual packages</b> '+row.vd.join(" · ")+'</p><p><b>Owner approval</b> Pending</p></details>'+
    '<div class="sa-chapter-nav">'+(sa.id>1?'<a href="'+saURL(sa.id-1)+'">Previous requirement</a>':"<span></span>")+(sa.id<20?'<a href="'+saURL(sa.id+1)+'">Next requirement</a>':"")+'</div></div></div></div>';
}
function saEvidence(kind,id,key){
  const res=saServices.find(r=>r.id===id);
  const [value,time]=saChart[sa.point];
  const health=saHealth[Number(id)];
  let title,rows;
  if(kind==="resource"){
    if(!res)return;
    title="Resource evidence · "+res.name;
    rows=[["Source","Local topology fixture · record "+res.id],["Scope","Northstar Systems / Release Console · sample"],["Observation window","09:00–09:04 UTC"],["Freshness","Recorded design sample"],["Observed relationship",res.deps.map(dep=>saServices.find(x=>x.id===dep).name).join(", ")||"No downstream relationship in fixture"],["Diagram comparison","Only the scoped fixture relationship is shown; unobserved links remain unknown."]];
  }else if(kind==="status"){
    if(!health)return;
    title=health[0]+" evidence";
    rows=[["Scope","Sample Release Console"],["Evidence",health[3]],["Source",Number(id)===7?"Unavailable":"Semantic state fixture"],["Freshness",Number(id)===6?"Stale":"Fixture only"]];
  }else{
    title="Chart evidence · "+time+" UTC";
    rows=[["Scope","Sample Release Console / request throughput"],["Window",time+"–"+time.slice(0,3)+String(+time.slice(3)+1).padStart(2,"0")+" UTC"],["Value",value===null?"Unknown":value+" requests / second"],["Source",value===null?"No observation receipt":"Local throughput fixture"],["Freshness",value===null?"Unavailable":"Recorded design sample"]];
  }
  showDialog(esc(title),'<div class="sa-dialog-copy">'+facts(rows)+'</div>',key,"#dialog-title");
}
function saDrawFocus(key){
  modal.classList.add("sa-focus-dialog");
  showDialog("Infrastructure focus",saAtlas(true),sa.focusKey,"#dialog-title");
  if(key)modal.querySelector('[data-key="'+CSS.escape(key)+'"]')?.focus({preventScroll:true});
}
function saCloseFocus(){
  if(!sa.focusSnapshot)return false;
  Object.assign(sa,sa.focusSnapshot);
  const key=sa.focusKey;
  delete sa.focusSnapshot;
  delete sa.focusKey;
  modal.classList.remove("sa-focus-dialog");
  if(modal.open)modal.close();
  modal.replaceChildren();
  render(key);
  announce("Original infrastructure view restored");
  return true;
}
const saUpdate=key=>sa.focusSnapshot?saDrawFocus(key):render(key);
function saSelect(id){
  if(!sectionRequirements[id-1])return;
  if(id!==sa.id){sa.resource="";sa.tab="Summary";sa.nav=null;sa.query="";sa.continuityView=false;}
  saOpen(id);
}
function saAction(action,value,key){
  switch(action){
    case "sa-open": closeDialog();saSelect(Number(value)||1);break;
    case "sa-theme": scope.theme=value;render(key);break;
    case "sa-standards": switchPage("foundation");break;
    case "sa-account": accountAction("access-start","email",key);break;
    case "sa-native-commands": showNav(key,true);break;
    case "sa-scope":
      if(sa.scope!==value){Object.assign(sa,{scope:value,resource:"",cluster:"",filter:"",tab:"Summary",nav:null,query:"",point:0,operation:0,approval:null,decision:"",replicas:2,plan:1});}
      render(key);announce(saContexts[value].company+" · "+saContexts[value].environment);break;
    case "sa-layout": sa.layout=value;render(key);break;
    case "sa-map": sa.map=value;saUpdate(key);break;
    case "sa-cluster": sa.cluster=value==="all"?"":value;sa.resource="";sa.x=sa.y=0;saUpdate(sa.cluster?"sa-map-List":"sa-cluster-edge");break;
    case "sa-resource": sa.resource=value;saUpdate(key);break;
    case "sa-zoom": sa.zoom=Math.max(75,Math.min(150,sa.zoom+(value==="in"?20:-20)));saUpdate(key);break;
    case "sa-pan": sa.x+=value==="right"?30:value==="left"?-30:0;sa.y+=value==="down"?30:value==="up"?-30:0;saUpdate(key);break;
    case "sa-fit": sa.zoom=100;sa.x=sa.y=0;saUpdate(key);break;
    case "sa-inspect": sa.resource=value;sa.tab="Summary";render(key);break;
    case "sa-inspect-tab": sa.tab=value;render(key);break;
    case "sa-inspect-link": sa.resource=value;sa.tab="Summary";saOpen(6);break;
    case "sa-proof": saEvidence("resource",value,key);break;
    case "sa-status-proof": saEvidence("status",value,key);break;
    case "sa-chart-proof": saEvidence("chart","",key);break;
    case "sa-comm": scope.side="paige";scope.commTarget="hub";showComm(key);break;
    case "sa-comm-scope": closeDialog();changeScope(value,false);saOpen(7);break;
    case "sa-resolve": sa.nav=saRegistry.find(x=>x[0]===value);render();document.querySelector(".sa-callout[role=status] button")?.focus();break;
    case "sa-nav-open":
      if(sa.nav?.[0]!==value||sa.nav[3]!=="allowed")return true;
      if(value==="projects")switchPage("projects");
      else{sa.resource="work-1";sa.tab="Summary";saOpen(6);}
      break;
    case "sa-decision": saPlanDialog(key);break;
    case "sa-edit-plan": sa.replicas=sa.replicas===5?2:sa.replicas+1;sa.plan+=1;sa.decisionKind="changed";sa.decision=sa.approval?"Approval invalidated · proposal revision changed":"Proposal revised · approval required";render();saPlanDialog(null);modal.querySelector('[data-key="'+key+'"]').focus();break;
    case "sa-approve-plan": sa.approval=Object.freeze({id:"sample-approval-r"+sa.plan,actor:"Sample human reviewer",revision:"r"+sa.plan,scope:"sample-release-console/production",expires:"09:10 UTC"});sa.decision="";sa.decisionKind="";render();saPlanDialog(null);modal.querySelector('[data-key="'+key+'"]').focus();break;
    case "sa-reject-plan": sa.decision="Rejected · no execution or resource changes";sa.decisionKind="rejected";sa.approval=null;closeDialog("sa-decision");render("sa-decision");announce(sa.decision);break;
    case "sa-validate-approval": {
      const approval=sa.approval;
      const candidate={revision:value==="change"?"r"+(sa.plan+1):"r"+sa.plan,scope:value==="foreign"?"foreign/dev":"sample-release-console/production",clock:value==="expired"?"09:11 UTC":"09:05 UTC"};
      sa.decisionKind=!approval?"required":candidate.scope!==approval.scope?"foreign":candidate.revision!==approval.revision?"changed":candidate.clock>=approval.expires?"expired":"match";
      sa.decision={required:"Approval required",foreign:"Denied · approval belongs to another scope",changed:"Denied · revision does not match approval",expired:"Denied · approval expired",match:"Exact approval matches · sample validation only"}[sa.decisionKind];
      render();saPlanDialog(null);modal.querySelector('[data-key="'+key+'"]').focus();break;
    }
    case "sa-focus":
      sa.focusSnapshot=Object.fromEntries(["map","cluster","filter","resource","zoom","x","y"].map(k=>[k,sa[k]]));
      sa.focusKey=key;saDrawFocus();announce("Infrastructure focus opened");break;
    case "sa-exit-focus": saCloseFocus();break;
    case "sa-operation": sa.operation=Number(value);render(key);break;
    case "sa-status": sa.status=Number(value);render(key);break;
    case "sa-chart-mode": sa.chart=value==="chart";render(key);break;
    case "sa-chart-point": sa.point=Number(value);render(key);break;
    case "sa-panel": sa.panel=value;render(key);announce("Inspector moved "+(saStacked.matches?(value==="left"?"above":"below"):value));break;
    case "sa-motion": sa.motion=value;scope.reduce=value==="reduce";render(key);break;
    case "sa-motion-event": {
      sa.operation=sa.operation%2?0:1;
      const reading=document.querySelector(".sa-motion-reading");
      reading.dataset.reading=sa.operation;
      reading.innerHTML=saMotionReceipt();
      break;
    }
    case "sa-revoke": saSetGrant("revoked");sa.continuity="Sample access revoked. Protected destination removed.";render(key);break;
    case "sa-revalidate": saSetGrant("allow");sa.continuity="Sample grant revalidated. The saved preference can now be restored.";render(key);break;
    case "sa-resume":
      if(saGrant()==="allow"){
        sa.continuityView=true;
        if(!location.hash.endsWith("/compute"))history.pushState(null,"",saURL(19)+"/compute");
        sa.continuity="Saved destination and List preference restored.";
      }else sa.continuity="Resume denied. Revalidate the sample grant first.";
      render(key);break;
    default:return false;
  }
  return true;
}
document.addEventListener("input",event=>{
  const field=event.target;
  if(field.id==="sa-command-search"){
    sa.query=field.value.trim().toLowerCase();
    document.getElementById("sa-command-results").innerHTML=saCommandResults(sa.query);
  }
  if(field.id==="sa-atlas-filter"){
    sa.filter=field.value.toLowerCase();sa.resource="";
    saUpdate("sa-atlas-filter");
    const target=(sa.focusSnapshot?modal:app).querySelector("#sa-atlas-filter");
    target?.focus({preventScroll:true});
  }
});
document.addEventListener("change",event=>{
  if(event.target.id==="sa-picker"){saSelect(Number(event.target.value));document.getElementById("sa-picker")?.focus();}
});
saStacked.addEventListener("change",()=>{if(scope.page==="section-a"&&sa.id===17)render();});
document.addEventListener("submit",event=>{
  if(event.target.id!=="sa-layout-form")return;
  event.preventDefault();
  document.getElementById("sa-form-result").textContent="Sample form validated. No workspace created.";
});
let saDrag=null;
document.addEventListener("pointerdown",event=>{
  const window=event.target.closest(".sa-map-window");
  if(!window||event.target.closest("button")||event.pointerType==="touch"||event.button!==0)return;
  saDrag={window,startX:event.clientX-sa.x,startY:event.clientY-sa.y};
  window.setPointerCapture(event.pointerId);
});
document.addEventListener("pointermove",event=>{
  if(!saDrag)return;
  sa.x=event.clientX-saDrag.startX;sa.y=event.clientY-saDrag.startY;
  const grid=saDrag.window.querySelector(".sa-map-grid");
  grid.style.setProperty("--sa-x",sa.x+"px");grid.style.setProperty("--sa-y",sa.y+"px");
});
for(const event of ["pointerup","pointercancel"])document.addEventListener(event,()=>{saDrag=null;});

const journey={overview:"See",objective:"Establish an app",drafts:{},heldScopes:{}};
const journeyPages=new Set(["product","meet","establish"]);
const journeyTargets=["Establish an app","Understand health","Review cost"];
const journeyBlueprints={
  private:{name:"Private preview",parts:"Reviewed source → build → private evaluator",cost:"$0 external in this fixture",constraint:"One evaluator; no public endpoint",fit:"Private, time-bounded qualification"},
  internal:{name:"Internal service",parts:"Reviewed source → build → private service",cost:"Requires scoped estimate",constraint:"Runtime and network eligibility required",fit:"Longer-lived internal workload"}
};
const journeyViews=["Application","Source & environment","Decision","Preview"];
const jSource="main · sample-main-a81";
const jDigest="0f779287f9a907dc7539496c15fda1514521ed4e24d371a53bbf225606b2c7af";
const jExecution=d=>"preview-sample-"+scope.company+"-r"+d.revision;
const jButton=(label,icon,action,value="",settings={})=>button(label,icon,"journey-"+action,{value,key:"journey-"+action+(value!==""?"-"+value:""),...settings});
function journeyDraft(){
  return journey.drafts[scope.company]??={step:0,name:"",blueprint:"private",source:"reviewed",environment:"preview",revision:1,approval:null,rejected:false,event:0,outcome:"",note:"",attempts:[]};
}
const journeyReceipt=()=>journey.drafts[scope.company]?.outcome==="verified";
const journeyHold=()=>journey.heldScopes["*"]||journey.heldScopes[scope.company];
function releaseJourneyHold(){
  if(journey.heldScopes["*"])delete journey.heldScopes["*"];
  else delete journey.heldScopes[scope.company];
}
function holdJourney(scopeState){
  if(scopeState==="expired"){
    journey.heldScopes["*"]="expired";
    journey.drafts={};
  }else{
    journey.heldScopes[scope.company]="denied";
    delete journey.drafts[scope.company];
  }
}
function journeyOpen(page,trigger){
  if(!journeyPages.has(page)||protect())return;
  closeDialog();
  clearCommModal();
  if(page==="establish"&&!company()){
    showDialog("Choose the setup workspace",'<div class="j-select-company">'+authorizedCompanies().map(c=>jButton(c.name,c.icon,"company",c.id)).join("")+'</div>',trigger,"#dialog-title");
    return;
  }
  const path=page==="product"?"#product-reference":(scope.company?"#company/"+scope.company:"#organization")+"/"+page;
  scope.page=page;
  if(page!=="product"&&journeyHold())scope.scenario=journeyHold();
  scope.side="inspector";
  scope.focus=false;
  history.pushState(null,"",path);
  render();
  document.querySelector("h1")?.focus();
}
const jExperiences={
  Create:{icon:"plus",title:"Turn an idea into a reviewable plan",detail:"Compare a blueprint, its dependencies and the target environment before anything is provisioned."},
  See:{icon:"atlas",title:"See what your infrastructure depends on",detail:"Select Edge, Solo API or Data to trace its dependencies with PAIGE."},
  Operate:{icon:"shield",title:"Review decisions before they affect your cloud",detail:"Compare the proposed change with what is serving and see who can approve it."},
  Optimize:{icon:"pulse",title:"Balance capacity, health and cost",detail:"Review measured utilization alongside the capacity and cost assumptions behind a proposal."},
  Recover:{icon:"clock",title:"Find a verified point to recover from",detail:"Inspect the release and configuration that last passed checks, then review a scoped recovery."}
};
const jAtlasResources={
  ingress:{name:"Edge",glyph:"branch",position:[.17,.58],legs:[0],path:"Edge to Solo API",question:"What reaches Solo API?",answer:"Edge routes requests to Solo API."},
  service:{name:"Solo API",glyph:"cpu",position:[.50,.39],legs:[0,1],path:"Edge to Solo API to Data",question:"What depends on Solo API?",answer:"Edge routes traffic to Solo API. The API connects to Data."},
  data:{name:"Data",glyph:"box",position:[.83,.59],legs:[1],path:"Solo API to Data",question:"How does Solo API reach Data?",answer:"Solo API connects to Data over the dependency shown here."}
};
const jAtlasLinks=[["ingress","service",.33],["service","data",.69]];
const jAtlasKeys=Object.keys(jAtlasResources);
let jAtlasAnimation=null;
const jAtlasResource=()=>jAtlasResources[journey.atlasResource||"service"];
const jHostedModels=[
  ["PAIGE-hosted","Initial model","The initial model pairs PAIGE-operated hosting with your ownership of the application, data and approvals."],
  ["Bring your own cloud","Planned","Your infrastructure account would stay under your control, with scoped, revocable access."],
  ["Private enterprise","Future","Dedicated infrastructure and operating policies require separate qualification."]
];
const jPublicLinks=[["j-experiences","Explore"],["j-onboarding","How it works"],["j-hosting","Availability"]];
function publicReference(){
  const detail=jExperiences[journey.overview];
  const links=jPublicLinks.map(([id,label])=>jButton(label,"","jump",id,{cl:"j-nav-link"})).join("");
  return '<div class="j-public"><header class="j-public-header"><a href="#product-reference" aria-label="PAIGE Cloud home" class="j-wordmark">'+icon("cloud","cloud")+'<span>PAIGE Cloud</span></a>'+
    '<nav class="j-desktop-links" aria-label="Website">'+links+'</nav><div class="j-header-actions">'+jButton("Sign in","","entry","email",{cl:"j-nav-link"})+
    '<details class="j-compact-menu"><summary aria-label="Website menu">'+icon("menu")+'<span>Menu</span></summary><nav aria-label="Compact website menu">'+links.replaceAll('data-key="journey-jump-','data-key="journey-mobile-jump-')+'</nav></details></div></header>'+
    '<main id="main" aria-labelledby="j-product-title"><div class="j-public-body"><section class="j-public-lead"><h1 id="j-product-title" tabindex="-1">Run your cloud <span class="j-headline-tail">with PAIGE<span class="j-command-period">.</span></span></h1>'+
    '<p class="j-purpose">Ask PAIGE to investigate or plan a change. You decide what runs.</p>'+
    '<p class="j-proposition">PAIGE Cloud is a conversation-native, AI-managed cloud operating platform that enables organizations, developers and intelligent agents to create, connect, deploy, govern and optimize their technology environments under human authority.</p>'+
    '<div class="j-hero-actions">'+jButton("Get started","arrow","entry","signup",{cl:"btn primary"})+jButton("Explore the platform","atlas","jump","j-experiences",{key:"journey-explore",cl:"j-hero-link"})+'</div>'+
    '<p class="j-disclosure">'+icon("file")+' Sample data · '+(firstWalkthroughKey==="solo"?"Sample signup":firstWalkthrough.company+" sample walkthrough")+'</p></section>'+
    '<section class="j-public-scene" id="j-experiences" aria-labelledby="j-explore"><div class="j-studio-header"><h2 id="j-explore" tabindex="-1">Explore PAIGE Cloud</h2><span><i></i> Sample workspace</span></div>'+
    '<div class="j-experience-controls" role="group" aria-label="Explore capabilities">'+Object.entries(jExperiences).map(([name,item])=>
      jButton('<span class="sr">'+name+' with PAIGE</span><span aria-hidden="true">'+name+'</span>',item.icon,"overview",name,{pressed:journey.overview===name,cl:"j-experience-button"})).join("")+'</div>'+
    '<div class="j-public-preview"><div class="j-stage-copy"><h3>'+detail.title+'</h3><p>'+detail.detail+'</p></div><div class="j-stage">'+jPublicGraphic(journey.overview)+'</div></div></section></div>'+
    '<section class="j-story" id="j-onboarding" aria-labelledby="j-onboarding-title"><h2 id="j-onboarding-title" tabindex="-1">From signup to your first connection</h2>'+
    '<ol class="j-story-steps"><li><h3>Set up your account</h3><p>Verify your email and create or join a workspace.</p></li>'+
    '<li><h3>Choose your first app</h3><p>Pick a goal with PAIGE and set the owning company and environment.</p></li>'+
    '<li><h3>Review the connection</h3><p>Check permissions, approve the exact change and inspect the result.</p></li></ol></section>'+
    '<section class="j-hosting" id="j-hosting" aria-labelledby="j-hosting-title"><div><h2 id="j-hosting-title" tabindex="-1">Hosting and availability</h2>'+
    '<p>Commercial registration and pricing are unavailable.</p></div><dl>'+jHostedModels.map(([name,state,summary])=>
    '<div><dt>'+name+' <span>'+state+'</span></dt><dd>'+summary+'</dd></div>').join("")+'</dl></section>'+
    '</main><footer class="j-site-footer"><span>'+icon("cloud","cloud")+' PAIGE Cloud</span>'+jButton("Sign in","","entry","email",{key:"journey-footer-signin",cl:"j-nav-link"})+'</footer></div>';
}
function jConversationRows(question,answer){
  return '<div><dt>You</dt><dd>'+question+'</dd></div><div><dt>'+icon("paige")+' PAIGE</dt><dd>'+answer+'</dd></div>';
}
function jConversation(question,answer,atlas=false){
  const region=atlas?' id="j-atlas-conversation" aria-live="polite" aria-atomic="true"':"";
  return '<dl class="j-conversation" aria-label="Sample PAIGE exchange"'+region+'>'+jConversationRows(question,answer)+'</dl>';
}
function jPublicGraphic(mode){
  const title='<div class="j-stage-top"><span>PAIGE Agent AI <span class="j-top-slash">/</span> Solo</span><span>Preview</span></div>';
  const above=title+'<div class="j-illustration">';
  if(mode==="See"){
    const resource=jAtlasResource();
    return above+'<div class="j-atlas"><canvas id="j-atlas-art" aria-hidden="true"></canvas><span class="j-atlas-marker" aria-hidden="true"></span>'+
      '<ol aria-label="Sample dependencies">'+Object.entries(jAtlasResources).map(([key,node])=>
        '<li style="--j-node-x:'+node.position[0]*100+'%;--j-node-y:'+node.position[1]*100+'%">'+
        jButton(node.name,node.glyph,"trace",key,{pressed:node===resource,cl:"j-atlas-node"})+'</li>').join("")+'</ol></div>'+
      jConversation(resource.question,resource.answer,true)+
      '<div class="j-stage-foot"><span>'+icon("atlas")+' Infrastructure Atlas</span><span id="j-atlas-path" aria-label="Highlighted dependency path">'+resource.path+'</span></div></div>';
  }
  if(mode==="Create"){
    return above+'<div class="j-workbench"><div class="j-workbench-core"><span class="j-feature-kicker">'+icon("plus")+' Application blueprint</span><strong>Private preview</strong><ol class="j-art-path"><li>Reviewed source</li><li>Private evaluator</li><li>Scoped readback</li></ol></div>'+
      '<dl class="j-demo-facts"><div><dt>Target</dt><dd>Solo / Preview</dd></div><div><dt>Access</dt><dd>Private</dd></div></dl></div><div class="j-stage-foot"><span>'+icon("file")+' Blueprint draft</span><span>Proposed</span></div></div>';
  }
  if(mode==="Operate"){
    return above+'<div class="j-workbench"><div class="j-workbench-core"><span class="j-feature-kicker">'+icon("shield")+' Capacity change</span><div class="j-art-compare">'+
      '<div><small>Recorded</small><strong>2 replicas</strong></div><span>'+icon("arrow")+'</span><div><small>Proposed</small><strong>3 replicas</strong></div></div></div>'+
      '<dl class="j-demo-facts"><div><dt>Target</dt><dd>Solo API</dd></div><div><dt>Decision</dt><dd>Approval required</dd></div></dl></div>'+
      jConversation("Can Solo handle more traffic?","I drafted a three-replica proposal for your review.")+
      '<div class="j-stage-foot"><span>'+icon("shield")+' Scoped change review</span><span>Sample proposal</span></div></div>';
  }
  if(mode==="Optimize"){
    const bars=[["14:00",40],["14:05",53],["14:10",65],["14:15",82],["14:20",57]];
    return above+'<div class="j-workbench"><div class="j-workbench-core"><span class="j-feature-kicker">'+icon("pulse")+' CPU utilization</span><ol class="j-art-bars" aria-label="Sample CPU measurements">'+
      bars.map(([t,v])=>'<li><div style="--j-bar:'+v+'%"><b>'+v+'%</b></div><small>'+t+'</small></li>').join("")+'</ol></div>'+
      '<dl class="j-demo-facts"><div><dt>Window</dt><dd>20 min</dd></div><div><dt>Scale</dt><dd>Proposed</dd></div></dl></div><div class="j-stage-foot"><span>'+icon("pulse")+' Utilization snapshot</span><span>Sample readings · UTC</span></div></div>';
  }
  return above+'<div class="j-workbench"><div class="j-workbench-core"><span class="j-feature-kicker">'+icon("clock")+' Release evidence</span><ol class="j-art-events">'+
    '<li><b>14:10</b><span>v4 · Healthy readback</span></li><li><b>14:35</b><span>v5 · Readiness failed</span></li><li><b>14:40</b><span>Review recovery to v4</span></li></ol></div>'+
    '<dl class="j-demo-facts"><div><dt>Recovery target</dt><dd>v4 / cfg-r11</dd></div><div><dt>Decision</dt><dd>Review pending</dd></div></dl></div><div class="j-stage-foot"><span>'+icon("clock")+' Recovery history</span><span>Recorded sample</span></div></div>';
}
function jTraceFrames(path){
  const distances=[0];
  for(let i=1;i<path.length;i++){
    const [x,y]=path[i],[a,b]=path[i-1];
    distances.push(distances[i-1]+Math.hypot(x-a,y-b));
  }
  const distance=distances.at(-1);
  return path.map(([x,y],i)=>({transform:"translate("+x+"px,"+y+"px)",opacity:i===path.length-1?.35:1,offset:distances[i]/distance}));
}
function jDrawAtlas(trace=false){
  jAtlasAnimation?.cancel();
  jAtlasAnimation=null;
  const el=document.getElementById("j-atlas-art");
  if(!el)return;
  const box=el.getBoundingClientRect();
  if(!box.width||!box.height)return;
  const dpr=Math.min(window.devicePixelRatio||1,2);
  const w=box.width,h=box.height;
  el.width=w*dpr;el.height=h*dpr;
  const ctx=el.getContext("2d");
  if(!ctx)return;
  const color=name=>getComputedStyle(el).getPropertyValue(name).trim();
  const active=jAtlasResource();
  ctx.scale(dpr,dpr);
  ctx.lineWidth=1;
  ctx.strokeStyle=color("--map-grid");
  ctx.globalAlpha=.27;
  for(let x=12;x<w;x+=23)for(let y=12;y<h;y+=23)ctx.strokeRect(x,y,1,1);
  Object.values(jAtlasResources).forEach((node,n)=>{
    const [cx,cy]=node.position;
    ctx.globalAlpha=node===active?.50:.27;
    ctx.strokeStyle=color(node===active?"--gold":"--map-profile");
    for(let ring=0;ring<7;ring++){
      ctx.beginPath();
      for(let i=0;i<=96;i++){
        const a=i/96*Math.PI*2;
        const f=1+.20*Math.sin(a*2+n)+.10*Math.cos(a*4-ring*.25)+.07*Math.sin(a*7+ring*.27+n);
        const x=w*cx+Math.cos(a)*w*(.049+ring*.017)*f;
        const y=h*cy+Math.sin(a)*h*(.085+ring*.039)*f;
        if(i)ctx.lineTo(x,y);else ctx.moveTo(x,y);
      }
      ctx.closePath();ctx.stroke();
    }
  });
  const paths=jAtlasLinks.map(([from,to,elbow])=>{
    const [x,y]=jAtlasResources[from].position,[a,b]=jAtlasResources[to].position;
    return [[w*x,h*y],[w*elbow,h*y],[w*elbow,h*b],[w*a,h*b]];
  });
  paths.forEach(([start,...points],i)=>{
    const selected=active.legs.includes(i);
    ctx.globalAlpha=selected?.94:.62;
    ctx.strokeStyle=ctx.fillStyle=color(selected?"--gold":"--line2");
    ctx.beginPath();ctx.moveTo(...start);
    for(const point of points)ctx.lineTo(...point);
    ctx.stroke();
    for(const [x,y] of points.slice(0,-1)){
      ctx.beginPath();ctx.arc(x,y,selected?2.6:1.7,0,Math.PI*2);ctx.fill();
    }
  });
  if(trace&&!scope.reduce&&!matchMedia("(prefers-reduced-motion: reduce)").matches){
    const nodeWidth=id=>el.parentElement.querySelector('[data-key="journey-trace-'+id+'"]').getBoundingClientRect().width;
    const points=active.legs.flatMap((i,index)=>paths[i].slice(index?1:0).map(point=>[...point]));
    const [first]=jAtlasLinks[active.legs[0]],[,last]=jAtlasLinks[active.legs.at(-1)];
    points[0][0]=Math.min(points[1][0],points[0][0]+nodeWidth(first)/2+5);
    points.at(-1)[0]=Math.max(points.at(-2)[0],points.at(-1)[0]-nodeWidth(last)/2-5);
    const marker=el.parentElement.querySelector(".j-atlas-marker");
    jAtlasAnimation=marker.animate(jTraceFrames(points),{duration:340,easing:"cubic-bezier(0.3, 0, 0.7, 1)"});
  }
}
function jSelectAtlas(key,pointer){
  if(scope.page!=="product"||journey.overview!=="See"||!Object.hasOwn(jAtlasResources,key))return;
  const changed=key!==(journey.atlasResource||"service");
  journey.atlasResource=key;
  const resource=jAtlasResource();
  if(changed){
    document.querySelectorAll(".j-atlas-node").forEach(node=>node.setAttribute("aria-pressed",String(node.dataset.value===key)));
    document.getElementById("j-atlas-conversation").innerHTML=jConversationRows(resource.question,resource.answer);
    document.getElementById("j-atlas-path").textContent=resource.path;
  }
  jDrawAtlas(pointer);
}
window.addEventListener("resize",()=>jDrawAtlas());
matchMedia("(prefers-reduced-motion: reduce)").addEventListener("change",()=>jDrawAtlas());
document.querySelector(".skip")?.addEventListener("click",event=>{
  if(scope.page!=="product")return;
  event.preventDefault();
  document.getElementById("j-product-title")?.focus();
});
document.addEventListener("keydown",event=>{
  if(scope.page!=="product")return;
  if(event.target.matches?.(".j-atlas-node")){
    const step=event.key==="ArrowRight"?1:event.key==="ArrowLeft"?-1:0;
    if(step){
      event.preventDefault();
      const index=jAtlasKeys.indexOf(event.target.dataset.value);
      const key=jAtlasKeys[Math.min(jAtlasKeys.length-1,Math.max(0,index+step))];
      focusKey("journey-trace-"+key);
      return;
    }
  }
  if(event.key!=="Escape")return;
  const menu=document.querySelector(".j-compact-menu[open]");
  if(!menu)return;
  menu.open=false;
  menu.querySelector("summary")?.focus({preventScroll:true});
});
function jPublicJump(id){
  if(scope.page!=="product"||!jPublicLinks.some(([target])=>target===id))return;
  document.querySelector(".j-compact-menu")?.removeAttribute("open");
  const section=document.getElementById(id);
  section?.querySelector("h2")?.focus({preventScroll:true});
  section?.scrollIntoView({block:"start"});
}

const firstIntents=[
  ["connect","Connect an application","branch","Start with the company and app that own the source."],
  ["build","Build something new","plus","Start with what the application needs to do."],
  ["migrate","Migrate infrastructure","atlas","Start with the environment and its dependencies."],
  ["manage","Manage my company","org","Start with the company and who needs access."],
  ["agents","Connect AI agents","paige","Start with the agent and what it is allowed to do."],
  ["improve","Improve operations","pulse","Start with the service or process you want to improve."]
];
function openFirstAccess(page,push=true){
  if(!firstAccessPreview||entry.closed)return;
  scope.company="";
  clearFirstReview();
  scope.page=firstWorkspacePage(page);
  history[push?"pushState":"replaceState"](null,"","#organization/"+scope.page);
  render();
  window.scrollTo(0,0);
  document.querySelector("h1")?.focus({preventScroll:true});
}
function firstAccessSurface(){
  const meet=scope.page==="meet",plan=scope.page==="first-plan",setup=scope.page==="first-setup";
  const org=scope.page==="first-org",appSetup=scope.page==="first-app",registered=scope.page==="first-company",connection=scope.page==="first-connection";
  const [intent,title,,detail]=firstIntents.find(row=>row[0]===journey.firstIntent)||firstIntents[0];
  const header='<header class="access-header first-header"><div class="brand">'+icon("cloud","cloud")+'<span>PAIGE Cloud</span></div><div class="access-header-actions">'+tag("Design reference","file")+jButton("Sign out","lock","first-signout")+'</div></header>';
  const lead=meet?["Meet PAIGE","What would you like to do first?"]
    :plan?[title,detail]
    :setup?["Set up a workspace","Name the organization that will own your apps and environments."]
    :org?["Mission Control",firstWorkspace.org+" · "+(firstWorkspace.role==="owner"?"Owner":"Viewer")+" access"]
    :appSetup?["Set up an application","Review the owning company, application and environment."]
    :connection?["First connection","Review source access for the private Preview environment."]
    :registered?[firstCompanyName,""]
    :["Mission Control","Your account is verified. Choose how you want to get workspace access."];
  const back=jButton("Back to Meet PAIGE","arrow","first-open","meet",{cl:"linkbtn"});
  const join=jButton("Join by invitation","arrow","first-join");
  const display=meet
    ? '<div class="first-intents" role="group" aria-label="First objective">'+firstIntents.map(([id,name,icon])=>jButton(name,icon,"first-intent",id,{pressed:id===intent})).join("")+'</div>'+
      '<p class="first-detail" aria-live="polite">'+detail+'</p><div class="first-actions">'+jButton("Continue with PAIGE","arrow","first-open","first-plan",{cl:"btn primary"})+jButton("Skip to Mission Control","","exit","",{cl:"linkbtn"})+'</div>'
    : plan
      ? '<dl class="first-example">'+(intent==="connect"?'<div><dt>Walkthrough example</dt><dd>'+firstWalkthrough.company+" / "+firstWalkthrough.app+'</dd></div>':'')+
        '<div><dt>Workspace access</dt><dd>'+(firstWorkspace?esc(firstWorkspace.org):"Organization required")+'</dd></div></dl><p class="first-detail">'+(firstWorkspace?"Open Mission Control to continue.":"Create or join an organization before adding a company, app or connection.")+'</p><div class="first-actions">'+(firstWorkspace?jButton("Open Mission Control","arrow","first-open","first-org",{cl:"btn primary"}):jButton("Set up a workspace","org","first-open","first-setup",{cl:"btn primary"})+join)+back+'</div>'
      : setup?firstOrganizationSetup()
      : org?firstOrganizationSurface()
      : appSetup?firstAppSetup()
      : connection?firstConnectionSurface()
      : registered?firstCompanySurface()
      : '<div class="first-empty"><span>'+icon("org")+'</span><h2>No organization yet</h2><p>Apps, environments and activity appear here after you create or join an organization.</p></div>'+
        '<div class="first-actions">'+jButton("Set up a workspace","org","first-open","first-setup",{cl:"btn primary"})+join+'</div>';
  const rows=firstWorkspaceProgress();
  const hasSource=firstWorkspace?.connection==="verified";
  if(connection||hasSource)rows.push(hasSource?["check","Source readback verified","Sample repository metadata"]:["branch","First connection","Review the branch and workload grant"]);
  const current=hasSource?-1:connection?3:firstWorkspace?.app||firstWorkspace?.role==="viewer"?-1:firstWorkspace?2:1;
  const rail='<aside class="first-context" aria-label="Setup progress"><h2>'+(connection||hasSource?"Setup progress":"From account to workspace")+'</h2><ol>'+
    rows.map(([glyph,name,note],i)=>'<li'+(i===current?' aria-current="step"':"")+'><span class="first-context-icon">'+icon(glyph)+'</span><div><b>'+name+'</b><p>'+esc(note)+'</p></div></li>').join("")+
    '</ol><div class="first-sample">'+icon("lock")+'<span>Sample account. Email, microphone and live integrations are off.</span></div></aside>';
  const context=firstWorkspace?esc(firstWorkspace.org)+(registered||connection?' <span aria-hidden="true">/</span> '+firstCompanyName+" <span aria-hidden=\"true\">/</span> "+esc(firstWorkspace.app)+" <span aria-hidden=\"true\">/</span> Preview":""): 'Account <span aria-hidden="true">/</span> First access';
  return header+'<main id="main" class="first-main" aria-labelledby="workspace-title"><div class="first-breadcrumb">'+context+'</div>'+(firstRouteNotice?'<p class="access-notice onboarding-route-notice" role="status">'+firstRouteNotice+'</p>':'')+'<div class="first-shell">'+
    '<section class="first-content"><h1 id="workspace-title" tabindex="-1">'+esc(lead[0])+'</h1>'+(meet?'<h2 class="first-question">'+esc(lead[1])+'</h2>':lead[1]?'<p class="first-lead">'+esc(lead[1])+'</p>':"")+display+'</section>'+rail+'</div></main>';
}
function journeyMeet(){
  const headings={"Establish an app":"Choose the company that owns the app.","Understand health":"Start with authorized company and environment evidence.","Review cost":"Start with billing scope and distinguish actual and estimated cost."};
  return heading("Meet PAIGE",false,jButton("Skip to Mission Control","arrow","exit"))+
    '<section class="j-meet panel"><div class="j-meet-identity"><span class="j-orb">'+icon("paige")+'</span><div><span class="j-kicker">Onboarding reference</span><h2>What would you like to do?</h2></div></div><p>Choose an objective. PAIGE uses the context you select to open the next step.</p>'+
    '<div class="sa-options" role="group" aria-label="Onboarding objective">'+journeyTargets.map(value=>jButton(value,"","objective",value,{pressed:journey.objective===value})).join("")+'</div><div class="sa-callout"><h3>'+journey.objective+'</h3><p>'+headings[journey.objective]+'</p>'+
    jButton(journey.objective==="Establish an app"?"Choose a company":"Open "+(journey.objective==="Understand health"?"observability":"usage and costs"),"arrow","objective-open","",{cl:"btn primary"})+'</div><p class="tmeta">Text-only design example. Mic and visual capture are off.</p></section>';
}
function jSelect(label,id,items,value){
  return '<label class="j-field" for="'+id+'"><span>'+label+'</span><select id="'+id+'">'+items.map(([k,t])=>'<option value="'+k+'"'+(k===value?" selected":"")+'>'+t+'</option>').join("")+'</select></label>';
}
function journeySetup(){
  const d=journeyDraft(),c=company(),blueprint=journeyBlueprints[d.blueprint];
  if(!c)return heading("Set up an app")+saFrame("Choose the owning company","",jButton("Browse companies","grid","open","establish"));
  const context='<dl class="j-target"><div><dt>Company</dt><dd>'+esc(c.name)+'</dd></div><div><dt>Application</dt><dd>'+esc(d.name||"Unnamed draft")+'</dd></div><div><dt>Environment</dt><dd>'+ (d.environment==="preview"?"Private preview":"Production · restricted")+'</dd></div></dl>';
  const content=[
    ()=>'<section><h3>Application details</h3><form id="j-app-form"><label class="j-field" for="j-app-name"><span>Application name</span><input id="j-app-name" class="field" name="name" value="'+esc(d.pendingName??d.name)+'" placeholder="Release Console" maxlength="60" required aria-describedby="j-name-hint"></label><p id="j-name-hint" class="tmeta">This name stays in the selected company’s draft.</p><button class="btn primary" type="submit" data-key="j-app-next">Choose source</button></form></section><aside><h3>Compare blueprints</h3>'+Object.entries(journeyBlueprints).map(([k,b])=>jButton('<b>'+b.name+'</b><small>'+b.fit+'</small>',"atlas","blueprint",k,{cl:"j-blueprint",pressed:d.blueprint===k})).join("")+'</aside>',
    ()=>'<section><h3>Source and environment</h3>'+jSelect("Reviewed source","j-source",[["reviewed","Protected main · reviewed source sample"],["unreviewed","Feature branch · missing independent review"],["revoked","Repository access revoked"]],d.source)+
      jSelect("Target environment","j-environment",[["preview","Private preview"],["production","Production (restricted)"]],d.environment)+'<p class="tmeta">The preview uses a sample source receipt. No repository or provider is connected.</p>'+
      jAdmission(d)+jButton("Review change","shield","advance","2",{cl:"btn primary",disabled:!jEligible(d)})+'</section><aside><h3>Admission checks</h3><p class="muted">The reviewed ref and source receipt must match. The private preview scope must also be eligible.</p></aside>',
    ()=>'<section><h3>Review proposed preview</h3><div class="sa-diff"><div><span>Observed</span><b>No registered application in this sample journey</b></div><div><span>Proposed</span><b>'+esc(d.name)+'</b><small>'+blueprint.parts+'</small></div><div><span>Simulated</span><b>'+blueprint.cost+'</b><small>'+blueprint.constraint+'</small></div></div>'+
      facts([["Revision","r"+d.revision],["Scope",esc(c.name)+" / "+esc(d.name)+" / Private preview"],["Reviewed source",jSource],["Risk","Private fixture only. Source admission and approval must match."],["Recovery","Discard before dispatch. Cancel an active sample run."]])+
      '<div class="sa-options j-decision-actions">'+jButton("Approve exact draft","shield","approve","",{cl:"btn primary",disabled:!jEligible(d)})+jButton("Reject draft","close","reject")+jButton("Return to source","arrow","advance","1")+'</div>'+
      '<p class="tmeta" role="status">'+esc(d.note||"Review the exact target and dependencies before recording a sample decision.")+'</p></section><aside><h3>Approval boundary</h3><p class="muted">Approval applies only to this revision and company. Editing the draft requires a new decision.</p></aside>',
    ()=>'<section><h3>Preview activity</h3>'+jTimeline(d)+'<div class="sa-options">'+jButton(d.event?"Next sample event":"Start sample preview","rocket","run","",{cl:"btn primary",disabled:!jApproved(d)||!!d.outcome})+
      jButton("Cancel sample run","close","cancel","",{disabled:!d.event||!!d.outcome})+(d.outcome?jButton("Start a new draft revision","plus","revise"):"")+'</div></section><aside><h3>Preview evidence</h3>'+
      (d.outcome==="verified"?facts([["Result","Verified sample readback"],["Source",jSource],["Execution",jExecution(d)],["Environment","Private preview · local"]])+jButton("Inspect release receipt","file","receipt")+jButton("View in Deployments","arrow","deployments"):d.outcome==="canceled"?'<p class="muted">Cancellation acknowledged. No verified release was recorded.</p>':'<p class="muted">A verified result will appear after the readback event.</p>')+'</aside>'
  ][d.step]();
  return heading("Set up an app",false,jButton("Return to company","grid","exit"))+'<section class="j-setup panel">'+context+
    '<nav class="j-steps" aria-label="App setup steps">'+journeyViews.map((name,i)=>jButton(name,"","advance",String(i),{pressed:d.step===i,disabled:i>d.step||d.event>0&&i<3})).join("")+'</nav>'+
    '<div class="j-setup-content">'+content+'</div><div class="j-sample-note">'+icon("lock")+' Sample setup · changes stay in this tab.'+(d.attempts.length?jButton("Previous sample attempts","file","history"):"")+'</div></section>';
}
function journeyCompanyPreview(){
  if(!scope.company||scope.page!=="deployments"||protect()||journeyHold()||!journeyReceipt())return "";
  const d=journeyDraft();
  return '<section class="panel j-preview-summary" aria-label="Local sample preview"><div class="panelhead"><h2>Local sample preview</h2>'+saBadge("Readback verified","verified","check")+'</div><div class="sa-dialog-copy">'+
    facts([["Application",esc(d.name)],["Release evidence",jExecution(d)],["Environment","Private preview · sample"],["Scope","This browser design reference"]])+
    '<div class="sa-options">'+jButton("Return to preview","arrow","open","establish")+'</div></div></section>';
}
function jAdmission(d){
  const observed=d.source==="reviewed"?saBadge("Review verified · sample","verified","check"):d.source==="revoked"?saBadge("Access revoked","blocked","lock"):saBadge("Independent review missing","blocked","info");
  return '<div class="sa-callout">'+observed+'<p>'+(d.environment==="production"?"Production is not eligible for this reference. Select Private preview.":d.blueprint==="internal"?"The internal-service blueprint requires a reviewed runtime and network estimate. Return to Application to choose Private preview.":"Only a reviewed ref with a verified source receipt can enter preview.")+'</p>'+
    (d.source==="reviewed"?'<p class="tmeta">Recorded source · '+jSource+'</p>':"")+'</div>';
}
function jEligible(d){return !!d.name.trim()&&d.blueprint==="private"&&d.source==="reviewed"&&d.environment==="preview";}
function jApproved(d){return jEligible(d)&&d.approval?.company===scope.company&&d.approval.revision===d.revision&&!d.rejected;}
const jEvents=[
  ["Queued","queue.admitted","Draft is locked to the exact approved sample revision.","queue"],
  ["Source verified","source.verified","The protected ref and recorded source identifier matched.","verified"],
  ["Preview built","artifact.verified","The expected fixture digest is recorded in the receipt.","active"],
  ["Readback verified","preview.verified","The sample private readback event is recorded.","verified"]
];
function jTimeline(d){
  if(!d.event)return '<p class="muted">Approve the exact draft and start the sample to see progress.</p>';
  return '<ol class="j-event-list">'+jEvents.slice(0,d.event).map(([state,type,detail,tone],i)=>'<li><span class="j-event-index '+tone+'">'+(i+1)+'</span><div><b>'+state+'</b><p>'+detail+'</p></div><small>'+type+'</small></li>').join("")+(d.outcome==="canceled"?'<li><span class="j-event-index canceled">×</span><div><b>Canceled</b><p>No further sample events will be processed.</p></div><small>operation.canceled</small></li>':"")+'</ol>';
}
function jEdit(d){
  d.revision++;
  d.event=0;
  d.outcome="";
  d.rejected=false;
  d.note=d.approval?"Previous sample approval no longer matches this revision.":"";
}
function journeyAction(action,value,key,pointer){
  if(firstConnectionAction(action,key)||firstWorkspaceAction(action,value))return true;
  switch(action){
    case "journey-open": journeyOpen(value,key);return true;
    case "journey-entry":
      if(scope.page==="product"&&["email","signup"].includes(value)){
        journey.productEntry=key;
        journey.productScroll=window.scrollY;
        startAccount(value,true);
        window.scrollTo(0,0);
      }
      return true;
    case "journey-overview":{
      if(scope.page!=="product"||!Object.hasOwn(jExperiences,value))return true;
      const y=window.scrollY;
      journey.overview=value;render();
      window.scrollTo(0,y);
      focusKey("journey-overview-"+value);
      announce(jExperiences[value].title);
      return true;
    }
    case "journey-jump":jPublicJump(value);return true;
    case "journey-trace":jSelectAtlas(value,pointer);return true;
    case "journey-exit":
      if(firstAccessPreview)openFirstAccess("first-access");
      else switchPage("overview");
      return true;
    case "journey-first-open":
      if(firstWorkspaceRoutes.has(value))openFirstAccess(value);
      return true;
    case "journey-first-intent":
      if(firstAccessPreview&&scope.page==="meet"&&firstIntents.some(([id])=>id===value)){
        journey.firstIntent=value;
        render(key);
      }
      return true;
    case "journey-first-join":
      if(firstAccessPreview&&!entry.closed&&!firstWorkspace)startAccount("invite");
      return true;
    case "journey-first-signout":
      if(firstAccessPreview&&!entry.closed){
        firstAccessPreview=false;
        expiredWorkspace=true;
        storeAccessFixture();
        startAccount("signed-out",false,true);
      }
      return true;
    case "journey-objective": journey.objective=value;render(key);return true;
    case "journey-objective-open":
      if(journey.objective==="Establish an app")journeyOpen("establish",key);
      else switchPage(journey.objective==="Understand health"?"observability":"usage");
      return true;
    case "journey-company":
      closeDialog();changeScope(value,false);journeyOpen("establish",key);return true;
  }
  if(scope.page!=="establish"||!company())return false;
  const d=journeyDraft();
  switch(action){
    case "journey-blueprint":
      if(d.blueprint!==value){d.blueprint=value;jEdit(d);}render(key);break;
    case "journey-advance":{
      if(d.event)return true;
      const step=Number(value);
      if(step<=d.step||step===2&&d.step===1&&jEligible(d))d.step=step;
      journeyRenderStep();break;
    }
    case "journey-approve":
      if(d.step!==2||d.event||!jEligible(d))return true;
      d.approval=Object.freeze({company:scope.company,revision:d.revision});
      d.rejected=false;d.step=3;journeyRenderStep();break;
    case "journey-reject":
      if(d.step!==2||d.event)return true;
      d.rejected=true;d.approval=null;d.note="Draft rejected. No preview or provider effect occurred.";render(key);break;
    case "journey-run":
      if(jApproved(d)&&!d.outcome){d.event++;if(d.event===jEvents.length)d.outcome="verified";}render(key);
      if(d.outcome==="verified")focusKey("journey-receipt");break;
    case "journey-cancel":
      if(d.event&&!d.outcome)d.outcome="canceled";journeyRenderStep();break;
    case "journey-revise":
      if(!d.outcome)return true;
      d.attempts.push(Object.freeze({revision:d.revision,app:d.name,events:d.event,outcome:d.outcome,id:jExecution(d)}));
      jEdit(d);d.step=0;journeyRenderStep();break;
    case "journey-history":
      showDialog("Previous sample attempts",'<div class="sa-dialog-copy"><p class="tmeta">Read-only attempt history for '+esc(company().name)+'.</p>'+
        d.attempts.map(x=>facts([["Execution",x.id],["Revision","r"+x.revision],["Application",esc(x.app)],["Outcome",x.outcome==="verified"?"Verified sample readback":"Canceled"],["Recorded steps",x.events+" sample events"]])).join("")+'</div>',key,"#dialog-title");break;
    case "journey-receipt":
      if(!journeyReceipt())return true;
      showDialog("Verified sample preview",'<div class="sa-dialog-copy">'+facts([["Company",esc(company().name)],["App",esc(d.name)],["Revision","r"+d.revision],["Scope","Private fixture · no runtime effect"],["Reviewed source",jSource],["Fixture SHA-256",jDigest],["Execution",jExecution(d)],["Latest event","preview.verified"],["Provider endpoint","Unavailable in design reference"]])+'</div>',key,"#dialog-title");break;
    case "journey-deployments":
      if(journeyReceipt())switchPage("deployments");
      break;
    default:return false;
  }
  return true;
}
function journeyRenderStep(){
  render();
  const next=document.querySelector(".j-setup-content h3");
  next?.setAttribute("tabindex","-1");
  next?.focus();
}
document.addEventListener("submit",event=>{
  if(event.target.id!=="j-app-form")return;
  event.preventDefault();
  const name=document.getElementById("j-app-name"), value=name.value.trim();
  if(!value){name.setCustomValidity("Enter an application name.");name.reportValidity();return;}
  const d=journeyDraft();
  if(d.name!==value){d.name=value;jEdit(d);}
  d.step=1;journeyRenderStep();
});
document.addEventListener("input",event=>{
  if(event.target.id!=="j-app-name")return;
  event.target.setCustomValidity("");
  journeyDraft().pendingName=event.target.value;
});
document.addEventListener("change",event=>{
  const key=event.target.id==="j-source"?"source":event.target.id==="j-environment"?"environment":null;
  if(!key||scope.page!=="establish")return;
  const d=journeyDraft();
  d[key]=event.target.value;
  jEdit(d);render();document.getElementById(event.target.id)?.focus();
});

const firstWorkspaceRoutes=new Set(["meet","first-access","first-plan","first-setup","first-org","first-app","first-company","first-connection"]);
const firstCompanyName=firstWalkthrough.company;
const firstDefaultOrg=firstWalkthrough.organization;
const firstInviteOrg=firstWalkthrough.invite;
const firstBlueprints={
  preview:{name:"Hosted private preview",detail:"Isolated Preview environment for reviewing "+firstWalkthrough.app,version:"Hosted preview v1"},
  internal:{name:"Internal service",detail:"Requires a reviewed network and cost estimate",version:"Internal service v1"}
};
let firstWorkspace=restoreFirstWorkspace(initialAccessFixture.firstWorkspace);
let firstRouteNotice="";
const firstSetupDraft={org:"",app:firstWalkthrough.app,environment:"preview",blueprint:"preview",review:null,error:""};

function firstName(value){
  return typeof value==="string"&&value.trim().length<=48?value.trim():"";
}
function restoreFirstWorkspace(record){
  const org=firstName(record?.org);
  if(!org||!["owner","viewer"].includes(record.role))return null;
  const app=record.role==="owner"?firstName(record.app):"";
  return {org,role:record.role,app,connection:app&&record.connection==="verified"?"verified":"",sourceGrantRevoked:!!app&&record.sourceGrantRevoked===true};
}
function firstWorkspacePage(page){
  if(!firstWorkspace)return ["first-org","first-app","first-company","first-connection"].includes(page)?"first-access":page;
  if(page==="first-setup"||page==="first-access")return "first-org";
  if(page==="first-app"&&(firstWorkspace.role!=="owner"||firstWorkspace.app))return firstWorkspace.app?"first-company":"first-org";
  if((page==="first-company"||page==="first-connection")&&!firstWorkspace.app)return "first-org";
  return page;
}
function clearFirstReview(){
  firstSetupDraft.review=null;
  firstSetupDraft.error="";
  firstRouteNotice="";
  clearFirstConnection();
}
function resetFirstWorkspaceDraft(){
  Object.assign(firstSetupDraft,{org:"",app:firstWalkthrough.app,environment:"preview",blueprint:"preview"});
  clearFirstReview();
}
function firstSetupStatus(msg){
  firstSetupDraft.error=msg;
  render();
  document.getElementById("first-setup-error")?.focus({preventScroll:true});
}
function firstSetupForm(id,label,value,placeholder,description,action){
  return '<form class="onboarding-form" id="'+id+'" novalidate><div class="access-field">'+
    '<label for="'+id+'-name">'+label+'</label><input class="field" id="'+id+'-name" name="name" value="'+esc(value)+'" maxlength="48" placeholder="'+placeholder+'" required aria-describedby="'+id+'-hint">'+
    '<p id="'+id+'-hint" class="tmeta">'+description+'</p></div>'+
    firstSetupProblem()+'<button type="submit" class="btn primary" data-key="'+id+'-review">'+icon("arrow")+action+'</button></form>';
}
function firstSetupProblem(){
  return firstSetupDraft.error?'<p class="access-error" id="first-setup-error" role="alert" tabindex="-1">'+esc(firstSetupDraft.error)+'</p>':"";
}
function firstScopeChain(entries){
  return '<ol class="onboarding-scope" aria-label="Workspace scope">'+entries.map(([label,value,glyph])=>
    '<li><span class="scope-symbol">'+icon(glyph)+'</span><div><span>'+label+'</span><b>'+esc(value)+'</b></div></li>').join("")+'</ol>';
}
function firstWorkspaceProgress(){
  if(!firstWorkspace)return [
    ["check","Account verified","Sample email and sign-in confirmed"],
    ["org","Workspace access","Create an organization or accept an invitation"],
    ["branch","First application","Choose the owning company, app and environment"]
  ];
  return [
    ["check","Account verified","Sample email and sign-in confirmed"],
    ["check","Workspace ready",firstWorkspace.org],
    ...(firstWorkspace.role==="owner"?[[firstWorkspace.app?"check":"branch",firstWorkspace.app?"Application registered":"First application",
      firstWorkspace.app?"Sample app and environment recorded":"Choose the owning company, app and environment"]]:[])
  ];
}
function firstOrganizationSetup(){
  const review=firstSetupDraft.review;
  const back=jButton("Back to Mission Control","arrow","first-open","first-access",{cl:"linkbtn"});
  if(review?.kind==="organization"){
    return '<div class="onboarding-review"><h2>Review organization</h2>'+firstScopeChain([["Organization",review.org,"org"],["Your role","Owner","shield"]])+
      '<p class="first-detail">Creates a sample organization and owner membership in this browser tab.</p><div class="first-actions">'+
      jButton("Create sample organization","check","first-confirm","organization",{cl:"btn primary"})+
      jButton("Edit organization","edit","first-edit","organization")+back+'</div></div>';
  }
  return firstSetupForm("first-org-form","Organization name",firstSetupDraft.org,firstDefaultOrg,
    "This name will appear in Mission Control.","Review organization")+
    '<div class="first-actions">'+jButton("Use walkthrough name","","first-fill","org",{cl:"linkbtn"})+
    jButton("Join by invitation","arrow","first-join",{cl:"linkbtn"})+back+'</div>';
}
function firstOrganizationSurface(){
  const w=firstWorkspace;
  return w.app
    ? '<div class="onboarding-company"><h2>Company workspace</h2>'+firstScopeChain([["Organization",w.org,"org"],["Company",firstCompanyName,"grid"]])+
      '<div class="first-actions">'+jButton("Open "+firstCompanyName,"arrow","first-open","first-company",{cl:"btn primary"})+'</div></div>'
    : '<div class="first-empty"><span>'+icon("org")+'</span><h2>No applications registered</h2><p>'+
      (w.role==="owner"?"Set up "+firstCompanyName+" and register the "+firstWalkthrough.app+" application.":"Your viewer role can inspect this organization. Ask an owner to register an application.")+
      '</p></div><div class="first-actions">'+(w.role==="owner"?jButton("Set up first application","plus","first-open","first-app",{cl:"btn primary"}):"")+'</div>';
}
function firstAppSetup(){
  const d=firstSetupDraft,review=d.review;
  const back=jButton("Back to Mission Control","arrow","first-open","first-org",{cl:"linkbtn"});
  if(review?.kind==="application"){
    return '<div class="onboarding-review"><h2>Review registration</h2>'+firstScopeChain([
      ["Organization",review.org,"org"],["Company",firstCompanyName,"grid"],["Application",review.app,"box"],["Environment","Preview · private","lock"]
    ])+'<dl class="first-example"><div><dt>Blueprint</dt><dd>'+firstBlueprints.preview.version+'</dd></div>'+
      '<div><dt>Change</dt><dd>Sample company, app and environment records</dd></div><div><dt>External spend</dt><dd>$0 in this walkthrough</dd></div></dl>'+
      '<p class="first-detail">The source, runtime and connections stay unconfigured.</p><div class="first-actions">'+
      jButton("Register sample application","check","first-confirm","application",{cl:"btn primary"})+
      jButton("Edit application","edit","first-edit","application")+back+'</div></div>';
  }
  return '<div class="onboarding-company-line">'+icon("grid")+'<span>Owning company</span><b>'+firstCompanyName+'</b></div>'+
    '<form class="onboarding-form" id="first-app-form" novalidate><div class="access-field"><label for="first-app-form-name">Application name</label>'+
    '<input class="field" id="first-app-form-name" name="name" value="'+esc(d.app)+'" maxlength="48" placeholder="'+firstWalkthrough.app+'" required></div>'+
    '<div class="access-field"><label for="first-target">Environment</label><select class="field" id="first-target" name="environment">'+
    '<option value="preview"'+(d.environment==="preview"?" selected":"")+'>Preview · private</option>'+
    '<option value="production"'+(d.environment==="production"?" selected":"")+'>Production · restricted</option></select></div>'+
    '<fieldset class="onboarding-blueprints"><legend>Blueprint</legend>'+Object.entries(firstBlueprints).map(([key,b])=>
      '<label><input type="radio" name="blueprint" value="'+key+'"'+(d.blueprint===key?" checked":"")+'><span><b>'+b.name+'</b><small>'+b.detail+'</small></span></label>').join("")+
    '</fieldset>'+firstSetupProblem()+'<div class="first-actions"><button type="submit" class="btn primary" data-key="first-app-form-review">'+icon("arrow")+
    'Review registration</button>'+back+'</div></form>';
}
function firstCompanySurface(){
  const w=firstWorkspace;
  return '<div class="onboarding-readback"><div class="onboarding-result">'+icon("check")+'<h2>Application registered</h2></div>'+
    firstScopeChain([["Organization",w.org,"org"],["Company",firstCompanyName,"grid"],["Application",w.app,"box"],["Environment","Preview · private","lock"]])+
    '<dl class="first-example"><div><dt>Source</dt><dd>'+(w.connection==="verified"?"Verified · sample":w.sourceGrantRevoked?"Not connected · grant revoked":"Not connected")+'</dd></div><div><dt>Deployment</dt><dd>None</dd></div><div><dt>Runtime</dt><dd>Not provisioned</dd></div></dl>'+
    firstSharedCapability()+
    '<div class="first-actions">'+jButton(w.connection?"Open source result":"Connect a repository","branch","first-open","first-connection",{cl:"btn primary"})+jButton("Back to Mission Control","arrow","first-open","first-org",{cl:"linkbtn"})+'</div></div>';
}
function firstWorkspaceAction(action,value){
  if(!["journey-first-fill","journey-first-confirm","journey-first-edit"].includes(action))return false;
  if(!firstAccessPreview||entry.closed)return true;
  const d=firstSetupDraft,review=d.review;
  if(action==="journey-first-fill"&&scope.page==="first-setup"&&!firstWorkspace){
    d.org=firstDefaultOrg;
    d.error="";
    render();
    document.getElementById("first-org-form-name")?.focus();
  }else if(action==="journey-first-edit"&&review?.kind===value){
    d.review=null;
    render();
    document.getElementById(value==="organization"?"first-org-form-name":"first-app-form-name")?.focus();
  }else if(action==="journey-first-confirm"&&review?.kind===value){
    if(value==="organization"&&scope.page==="first-setup"&&!firstWorkspace){
      firstWorkspace={org:review.org,role:"owner",app:""};
    }else if(value==="application"&&scope.page==="first-app"&&firstWorkspace?.role==="owner"&&!firstWorkspace.app&&review.org===firstWorkspace.org){
      firstWorkspace={...firstWorkspace,app:review.app};
    }else return true;
    storeAccessFixture();
    openFirstAccess(value==="organization"?"first-org":"first-company");
  }
  return true;
}
document.addEventListener("submit",event=>{
  const form=event.target;
  if(form.id!=="first-org-form"&&form.id!=="first-app-form")return;
  event.preventDefault();
  if(!firstAccessPreview||entry.closed)return;
  const d=firstSetupDraft;
  const values=new FormData(form),name=firstName(values.get("name"));
  if(form.id==="first-org-form"&&scope.page==="first-setup"&&!firstWorkspace){
    d.org=values.get("name")||"";
    if(!name){firstSetupStatus("Enter an organization name of up to 48 characters.");return;}
    d.review=Object.freeze({kind:"organization",org:name});
  }else if(form.id==="first-app-form"&&scope.page==="first-app"&&firstWorkspace?.role==="owner"&&!firstWorkspace.app){
    d.app=values.get("name")||"";
    d.environment=values.get("environment");
    d.blueprint=values.get("blueprint");
    if(!name){firstSetupStatus("Enter an application name of up to 48 characters.");return;}
    if(d.environment!=="preview"){firstSetupStatus("Production is restricted. Choose Preview.");return;}
    if(d.blueprint!=="preview"){firstSetupStatus("Internal service needs a reviewed network and cost estimate. Choose Hosted private preview.");return;}
    d.review=Object.freeze({kind:"application",org:firstWorkspace.org,app:name,environment:d.environment,blueprint:d.blueprint});
  }else return;
  d.error="";
  render();
  document.querySelector(".onboarding-review h2")?.setAttribute("tabindex","-1");
  document.querySelector(".onboarding-review h2")?.focus();
});

document.addEventListener("input",event=>{
  if(!firstAccessPreview||entry.closed)return;
  const draftFields={"first-org-form-name":"org","first-app-form-name":"app","first-target":"environment"};
  const field=draftFields[event.target.id]||(event.target.name==="blueprint"&&event.target.form?.id==="first-app-form"?"blueprint":null);
  if(field)firstSetupDraft[field]=event.target.value;
});

const firstConnection={branch:"main",access:"read",phase:"",error:""};
const firstConnectionCommit=firstWalkthrough.commit;
function clearFirstConnection(){
  Object.assign(firstConnection,{branch:"main",access:"read",phase:"",error:""});
}
function firstConnectionAllowed(){
  return firstAccessPreview&&!entry.closed&&firstWorkspace?.role==="owner"&&!!firstWorkspace.app;
}
function firstConnectionSurface(){
  const state=firstConnection.phase,done=firstWorkspace.connection==="verified";
  const revoked=firstWorkspace.sourceGrantRevoked===true;
  const back=jButton("Back to company workspace","arrow","first-open","first-company",{cl:"linkbtn"});
  const target=firstScopeChain([["Organization",firstWorkspace.org,"org"],["Company",firstCompanyName,"grid"],["Application",firstWorkspace.app,"box"],["Environment","Preview · private","lock"]]);
  if(done){
    return '<div class="onboarding-readback"><div class="onboarding-result">'+icon("check")+'<h2>Source readback verified · sample</h2></div>'+target+
      '<dl class="first-example"><div><dt>Sample repository</dt><dd>'+firstWalkthrough.repository+'</dd></div><div><dt>Observed branch</dt><dd>main · protected</dd></div><div><dt>Read commit</dt><dd><code>'+firstConnectionCommit+'</code></dd></div><div><dt>Permission used</dt><dd>Read repository metadata</dd></div><div><dt>Runtime</dt><dd>Not provisioned</dd></div></dl>'+
      '<p class="first-detail">The sample readback confirms the source selection. No deployment or shared-service call was performed.</p>'+
      '<div class="first-actions">'+jButton("Read sample evidence","file","connection-evidence")+back+'</div></div>';
  }
  if(state==="queued"||state==="blocked"){
    const blocked=state==="blocked";
    return '<div class="onboarding-review"><h2>'+ (blocked?"Readback blocked":"Source verification")+'</h2>'+target+
      '<p class="access-notice" role="status">'+(blocked?"The sample grant was revoked. No connection was recorded. Return to the draft and recheck repository permissions before approving again.":"Queued · waiting for the sample branch and permission readback.")+'</p>'+
      '<div class="first-actions">'+(blocked?jButton("Return to draft","arrow","connection-edit","",{cl:"btn primary"}):
        jButton("Read sample branch","check","connection-verify","",{cl:"btn primary"})+jButton("Simulate revoked access","lock","connection-block")+jButton("Cancel verification","close","connection-edit"))+back+'</div></div>';
  }
  if(state==="review"){
    return '<div class="onboarding-review"><h2>Review repository binding</h2>'+target+
      '<dl class="first-example"><div><dt>Sample repository</dt><dd>'+firstWalkthrough.repository+'</dd></div><div><dt>Branch</dt><dd>Protected main</dd></div><div><dt>Workload access</dt><dd>Read repository metadata</dd></div><div><dt>Before</dt><dd>No source connection</dd></div><div><dt>Expected result</dt><dd>Scoped source readback</dd></div></dl>'+
      '<p class="first-detail">Approval applies to this target and grant. The sample has no provider, build or billing effects.</p>'+
      '<div class="first-actions">'+jButton("Approve sample binding","shield","connection-approve","",{cl:"btn primary"})+jButton("Edit binding","edit","connection-edit")+back+'</div></div>';
  }
  const error=firstConnection.error?'<p class="access-error" id="first-source-error" role="alert" tabindex="-1">'+firstConnection.error+'</p>':"";
  const invalid=' aria-invalid="true" aria-describedby="first-source-error"';
  const branchInvalid=!!error&&firstConnection.branch!=="main";
  return '<form id="first-connection-form" class="onboarding-form">'+target+'<p class="tmeta">Sample repository · '+firstWalkthrough.repository+'</p>'+
    (revoked?'<p class="access-notice" role="status">The sample grant is still revoked.</p>'+jButton("Simulate restored read grant","shield","connection-restore"):"")+(branchInvalid?error:"")+
    '<div class="access-field"><label for="first-source-ref">Branch</label><select class="field" name="branch" id="first-source-ref"'+(branchInvalid?invalid:"")+'>'+
    '<option value="main"'+(firstConnection.branch==="main"?" selected":"")+'>main · protected</option><option value="draft"'+(firstConnection.branch==="draft"?" selected":"")+'>' + firstWalkthrough.unreviewed + ' · review missing</option></select></div>'+
    (error&&!branchInvalid?error:"")+'<div class="access-field"><label for="first-source-grant">Workload permissions</label><select class="field" name="access" id="first-source-grant"'+(error&&!branchInvalid?invalid:"")+'>'+
    '<option value="read"'+(firstConnection.access==="read"?" selected":"")+'>Read repository metadata</option><option value="write"'+(firstConnection.access==="write"?" selected":"")+'>Write access · unavailable</option></select></div>'+
    '<div class="first-actions"><button class="btn primary" type="submit" data-key="first-connection-review"'+(revoked?" disabled":"")+'>'+icon("arrow")+'Review binding</button>'+back+'</div></form>';
}
function firstSharedCapability(){
  return '<section class="onboarding-next"><span>'+icon("branch")+'</span><div><b>Shared capabilities</b><p>'+firstWalkthrough.service+' appears in the catalog. '+firstWalkthrough.purpose+'</p>'+
    jButton("Inspect "+firstWalkthrough.service,"arrow","connection-capability","",{cl:"linkbtn"})+'</div></section>';
}
function firstConnectionAction(action,key){
  if(!action.startsWith("journey-connection-"))return false;
  if(!firstConnectionAllowed())return true;
  const bindingScope=esc(firstWorkspace.org+" / "+firstCompanyName+" / "+firstWorkspace.app+" / Preview · private");
  if(action==="journey-connection-capability"&&scope.page==="first-company"){
    showDialog(firstWalkthrough.service,'<p class="muted">Catalog reference for the original shared capability.</p>'+facts([
      ["Source","Original PAIGE implementation referenced"],["Custody","Original system custodian"],["Operational delivery","PAIGE Cloud"],
      ["Evidence",firstWalkthrough.sourceEvidence],
      ["Consumer scope",bindingScope],["Workload grant","Not assigned"],
      ["Runtime health","Unverified"],["Consumer qualification","Pending"],["Recovery","Inspect qualified service evidence and reconnect under a scoped grant when available"]
    ]),key,"#dialog-title");
    return true;
  }
  if(scope.page!=="first-connection")return true;
  if(action==="journey-connection-evidence"&&firstWorkspace.connection==="verified"){
    showDialog("Sample source readback",facts([["Target",bindingScope],["Repository",firstWalkthrough.repository],["Branch","main"],["Commit",firstConnectionCommit],["Grant","Read repository metadata"],["Evidence","Local sample · no provider request"]]),key,"#dialog-title");
    return true;
  }
  if(firstWorkspace.connection)return true;
  const phase=firstConnection.phase;
  if(action==="journey-connection-edit")firstConnection.phase="";
  else if(action==="journey-connection-approve"&&phase==="review")firstConnection.phase="queued";
  else if(action==="journey-connection-block"&&phase==="queued"){
    firstConnection.phase="blocked";
    firstWorkspace={...firstWorkspace,sourceGrantRevoked:true};
    storeAccessFixture();
  }else if(action==="journey-connection-restore"&&!phase&&firstWorkspace.sourceGrantRevoked){
    firstWorkspace={...firstWorkspace,sourceGrantRevoked:false};
    storeAccessFixture();
  }
  else if(action==="journey-connection-verify"&&phase==="queued"){
    firstWorkspace={...firstWorkspace,connection:"verified"};
    firstConnection.phase="";
    storeAccessFixture();
  }else return true;
  render();
  const target=document.querySelector('[data-key="journey-connection-restore"]')||document.querySelector(".onboarding-review h2,.onboarding-result h2,#first-source-ref");
  if(target?.tagName==="H2")target.tabIndex=-1;
  target?.focus();
  return true;
}
document.addEventListener("submit",event=>{
  const form=event.target;
  if(form.id!=="first-connection-form")return;
  event.preventDefault();
  if(!firstConnectionAllowed()||scope.page!=="first-connection"||firstWorkspace.connection||firstWorkspace.sourceGrantRevoked)return;
  const data=new FormData(form);
  firstConnection.branch=data.get("branch");
  firstConnection.access=data.get("access");
  firstConnection.error=firstConnection.branch!=="main"?"This branch is missing review. Choose protected main.":firstConnection.access!=="read"?"Write permission is outside this binding. Choose read access.":"";
  firstConnection.phase=firstConnection.error?"":"review";
  render();
  const target=document.querySelector("#first-source-error,.onboarding-review h2");
  if(target){target.tabIndex=-1;target.focus();}
});

const ibLayers=[["performance","Performance"],["topology","Topology"],["traffic","Data flow"],["cost","Economics"],["security","Security"],["agents","Agents"]];
const ibWindows={"30m":[12,17,"Last 30 min"],"90m":[0,17,"Last 90 min"],"earlier":[0,11,"14:00–14:55 UTC"]};
const ibNodes=[
  {id:"edge",name:"Edge gateway",role:"Ingress",glyph:"branch",col:0,row:0,base:88,cost:180},
  {id:"api",name:"Release API",role:"Compute",glyph:"cpu",col:1,row:1,base:116,cost:470},
  {id:"worker",name:"Preview worker",role:"Compute",glyph:"cpu",col:1,row:2,base:102,cost:165},
  {id:"queue",name:"Job queue",role:"Messaging",glyph:"list",col:2,row:0,base:65,cost:55},
  {id:"store",name:"Artifact store",role:"Storage",glyph:"box",col:2,row:2,base:61,cost:50}
];
const ibLinks=[["edge","api",22],["api","queue",8],["api","store",12],["queue","worker",8],["worker","store",9]];
const ibChecks=[
  {status:"Verified",id:"edge",title:"TLS policy observed",detail:"Synthetic configuration receipt covers the sample edge."},
  {status:"Suspected",id:"api",title:"Request saturation",detail:"A correlated latency rise is present. Root cause is unverified."},
  {status:"Mitigated",id:"store",title:"Retention policy restored",detail:"A later synthetic readback records the approved retention setting."},
  {status:"Unassessed",id:"worker",title:"Workload policy coverage",detail:"The sample contains no policy receipt for this resource."}
];
const ibEvents=[
  {time:"14:02",title:"Preview inspection queued",state:"Queued",id:"api",requires:"Reviewed source receipt"},
  {time:"14:08",title:"Preview inspection in progress",state:"Working",id:"api",requires:"Operation 01 admitted"},
  {time:"14:21",title:"Worker trace collection failed",state:"Failed",id:"worker",requires:"Inspection started; timeout recorded"},
  {time:"14:56",title:"Artifact readback verified",state:"Verified",id:"store",requires:"Expected fixture digest"},
  {time:"15:10",title:"Late sample reconciled",state:"Verified",id:"api",requires:"Earlier delayed observation"}
];
const ib = {layer:"performance",env:"preview",window:"90m",independent:"30m",link:true,resource:"",point:14,shown:true,size:"full",table:false,compact:false,comparison:false,layout:null,query:null};
let ibOwner=null;
const ibHolds=new Set();
const ibChatClosed=new Set();
function ibSyncPresence(){
  if(company()&&(!ib.opsView||opsAllowed())&&!protect()&&commDocked()&&!ibChatClosed.has(ipScope())&&comm().layout==="auto")scope.side="paige";
}
const ibUrl=()=> (scope.company?"#company/"+scope.company:"#organization")+"/intelligence";
const ibB=(text,glyph,action,value="",settings={})=>button(text,glyph,"ib-"+action,{key:"ib-"+action+(value?"-"+value:""),value,...settings});
const ibScopedId=node=>[scope.company||"org",ib.env,node.id].join("/");
const ibCurrent=()=>ibNodes.find(n=>n.id===ib.resource)||ibNodes[1];
const ibTime=i=>i<12?"14:"+String(i*5).padStart(2,"0"):"15:"+String((i-12)*5).padStart(2,"0");
const ibWindow=(key=ib.window)=>ibWindows[key];
const ibWindowText=(key=ib.window)=>ibTime(ibWindow(key)[0])+"–"+ibTime(ibWindow(key)[1])+" UTC";
const ibDeckKey=()=>ib.link?ib.window:ib.independent;
const ibDeckPoint=()=>ib.link?ib.point:Math.max(ibWindow(ibDeckKey())[0],Math.min(ibWindow(ibDeckKey())[1],ib.deckPoint??14));
const ibObservedKey=()=>ib.inspectFromDeck?ibDeckKey():ib.window;
const ibTrafficMeasured=()=>ib.env==="preview"&&ib.layer==="traffic"&&ib.trafficMode!=="lineage";
function ibPrep(){
  const owner=scope.company||"org";
  if(owner!==ibOwner){opsReset();Object.assign(ib,{env:"preview",resource:"",point:14,deckPoint:14,window:"90m",independent:"30m",link:true,comparison:false,query:null,record:null,inspectFromDeck:false,layout:null,layer:"performance",trafficMode:"flow",shown:true,size:"full",table:false,compact:false});ibOwner=owner;}
  if(ibHolds.has("*"))scope.scenario="expired";
  else if(ibHolds.has(owner)||journeyHold())scope.scenario=journeyHold()||"denied";
}
function ibHold(value){
  ibHolds.add(value==="expired"?"*":scope.company||"org");ibOwner=null;ib.query=null;ib.resource="";
}
function ibRecover(){ibHolds.delete(scope.scenario==="expired"?"*":scope.company||"org");ibOwner=null;}
function ibOpen(){
  closeDialog();scope.page="intelligence";scope.side="inspector";scope.focus=false;ib.room=false;ib.studio=false;ib.replayView="";ib.shareView="";ib.opsView="";
  ibPrep();ibSyncPresence();history.pushState(null,"",ibUrl());render();document.querySelector("h1")?.focus();
}
function ibSamples(node,key=ib.window,env=ib.env,full=false){
  const [start,end]=ibWindow(key);
  const compact=!full&&ib.compact&&end-start>8;
  const baseline=node.base*(env==="development"?.62:env==="production"?1.12:1);
  const variations=[-9,3,-5,7,0,12,-2,8,2,-4,10,2,8,38,94,61,24,12];
  const data=Array.from({length:end-start+1},(_,index)=>{
    const i=start+index;
    const missing=i===8||(env==="development"&&i===14);
    const state=missing?"Missing":i===16?"Delayed":i===17?"Stale":"Recorded";
    return {i,value:missing?null:Math.round(baseline+variations[i]*(node.id==="api"?1:.42)),state};
  });
  return compact?data.filter((p,i)=>i%2===0||p.i===ib.point||p.state!=="Recorded"||i===data.length-1):data;
}
const ibSignal=(node=ibCurrent(),key=ibObservedKey(),point=ib.inspectFromDeck?ibDeckPoint():ib.point)=>{const samples=ibSamples(node,key,ib.env,true);return samples.find(p=>p.i===point)||samples[0];};
const ibAnomaly=(node=ibCurrent(),p=ibSignal(node))=>p.value!==null&&p.value>180;
function ibState(node){
  if(ib.layer==="traffic"){
    if(ib.trafficMode==="lineage")return node.role;
    if(!ibTrafficMeasured())return "No traffic receipt";
    const inbound=ibLinks.filter(([,to])=>to===node.id);
    return inbound.length?inbound.reduce((total,[,,rate])=>total+rate,0)+" MiB/min in":"No inbound sample";
  }
  if(ib.layer==="cost")return ib.env!=="preview"?"Unallocated":"$"+(node.cost/100).toFixed(2)+" gross";
  if(ib.layer==="security")return ib.env!=="preview"?"Unassessed":ibChecks.find(f=>f.id===node.id)?.status||"Unassessed";
  if(ib.layer==="agents")return ib.env!=="preview"?"No execution events": node.id==="worker"?"Failed event":node.id==="api"?"Inspection events":"No linked event";
  if(ib.layer==="topology")return node.role;
  const signal=ibSignal(node);
  return signal.value===null?"Missing sample":signal.value+" ms";
}
function ibBadgeFor(node){
  const s=ibState(node);
  return /Failed/.test(s)?"critical":/Missing|No |Unassessed|Unallocated/.test(s)?"unknown":s==="Suspected"||ib.layer==="performance"&&ibAnomaly(node)?"blocked":/Verified|Mitigated/.test(s)?"verified":"active";
}
function ibTabs(items,action,current,aria){
  return '<div class="ib-switch" role="group" aria-label="'+aria+'">'+items.map(([v,label])=>ibB(label,"",action,v,{pressed:current===v})).join("")+'</div>';
}
function ibAtlas(){
  const mapLabel=ibTrafficMeasured()?"Measured directional flow":ib.layer==="traffic"?(ib.trafficMode==="lineage"?"Dependency topology · lineage in deck":"Topology only · no measurement"):"Dependency topology";
  return '<section class="ib-panel ib-atlas" aria-labelledby="ib-atlas-title"><header><div><h2 id="ib-atlas-title">Infrastructure Atlas</h2><p>'+ibNodes.length+' resources · '+mapLabel+' · sample</p></div>'+ibB("Select all","grid","resource","all")+'</header>'+
    '<div class="ib-map"><canvas id="ib-wires" aria-hidden="true"></canvas>'+ibNodes.map(node=>
      '<div class="ib-node ib-col-'+node.col+' ib-row-'+node.row+'">'+ibB('<b>'+node.name+'</b><small class="'+ibBadgeFor(node)+'">'+ibState(node)+'</small>',node.glyph,"resource",node.id,{pressed:ib.resource===node.id,cl:"ib-node-btn"})+'</div>').join("")+'</div>'+
    '<footer><span>'+icon("branch")+' '+(ibTrafficMeasured()?"Arrow shows flow direction; width represents MiB/min":"Connectors show registered dependencies")+'</span><span>'+icon("file")+' Fixture: '+esc(scope.company||"organization")+'/'+ib.env+'</span></footer></section>';
}
function ibPulse(){
  const node=ibCurrent(),signal=ibSignal(node),anomaly=ibAnomaly(node,signal);
  if(ib.record){
    const {row,index,layer}=ib.record;
    return '<section class="ib-panel ib-insight"><header><div><h2>'+(layer==="security"?"Finding":"Execution event")+'</h2><p>'+node.name+'</p></div>'+saBadge(row.status||row.state,row.state==="Failed"?"critical":row.status==="Suspected"?"blocked":"active","file")+'</header><div class="ib-insight-body"><h3 id="ib-insight-event" tabindex="-1">'+esc(row.title)+'</h3><p>'+esc(row.detail||row.requires)+'</p><dl><div><dt>Receipt</dt><dd>'+layer+'-'+(index+1)+'</dd></div><div><dt>Scope</dt><dd>'+esc(ibScopedId(node))+'</dd></div></dl>'+'<div class="ib-switch">'+ibB("Open evidence","file","evidence")+ibB("Ask PAIGE","paige","paige")+'</div></div></section>';
  }
  return '<section class="ib-panel ib-insight" aria-labelledby="ib-insight-title"><header><div><h2 id="ib-insight-title">Investigation</h2><p>'+node.name+' · '+ibTime(signal.i)+' UTC</p></div>'+saBadge(signal.state==="Recorded"?(anomaly?"Threshold crossed":"Recorded"):signal.state,anomaly?"blocked":signal.state==="Recorded"?"verified":"unknown",anomaly?"info":"clock")+'</header>'+
    '<div class="ib-insight-body"><h3>'+(anomaly?"API latency above threshold":signal.value===null?"Observation unavailable":"Inspect selected observation")+'</h3><p>'+
    (anomaly?signal.value+' ms p95 exceeded the 180 ms review threshold. Queue contention and traffic growth are possible explanations. Neither is established by this sample.':signal.value===null?"This sample is missing for the selected window. No value is interpolated.":"The sample latency at this point is "+signal.value+" ms p95. Review source coverage before drawing conclusions.")+'</p>'+
    '<dl><div><dt>Resource</dt><dd>'+esc(ibScopedId(node))+'</dd></div><div><dt>Freshness</dt><dd>'+signal.state+'</dd></div><div><dt>Confidence</dt><dd>'+(anomaly?"Threshold match · cause unassessed":"Cause unassessed")+'</dd></div></dl>'+
    '<div class="ib-switch">'+ibB("Open evidence","file","evidence")+ibB("Ask PAIGE","paige","paige")+'</div></div></section>';
}
const ibEnvLabel=key=>({preview:"Preview",development:"Development",production:"Production fixture"})[key];
const ibComparisonEnv=()=>ib.env==="production"?"development":"production";
function ibChartTable(node,key){
  const other=ib.comparison?new Map(ibSamples(node,key,ibComparisonEnv()).map(p=>[p.i,p])):null;
  return '<div class="ib-table-wrap"><table class="ib-table"><thead><tr><th>UTC</th><th>'+ibEnvLabel(ib.env)+' p95</th><th>Freshness</th>'+(other?'<th>'+ibEnvLabel(ibComparisonEnv())+' p95</th>':"")+'</tr></thead><tbody>'+ibSamples(node,key).map(({i,value,state})=>{
    const v=other?.get(i)?.value;
    return '<tr><th scope="row">'+ibB(ibTime(i),"","point",String(i),{pressed:ibDeckPoint()===i,cl:"ib-table-point"})+'</th><td>'+(value===null?"Unavailable":value+" ms")+'</td><td>'+state+'</td>'+(other?'<td>'+(v==null?"Unavailable":v+" ms")+'</td>':"")+'</tr>';
  }).join("")+'</tbody></table></div>';
}
function ibPerformance(){
  const node=ibCurrent(),key=ibDeckKey(),point=ibDeckPoint(),signals=ibSamples(node,key),count=signals.filter(s=>s.value!==null).length;
  const comparison=ib.comparison?'<div class="ib-comparison">'+saBadge("Different workload","blocked","info")+'<p>'+ibEnvLabel(ib.env)+' and '+ibEnvLabel(ibComparisonEnv())+' use separate sample loads. Units and times align; workload and coverage differ.</p></div>':"";
  const chart=ib.table?ibChartTable(node,key):'<div class="ib-chart"><canvas id="ib-latency" aria-hidden="true"></canvas><output class="ib-chart-preview" aria-hidden="true" hidden></output></div><div class="ib-cursor"><label for="ib-cursor">Observation cursor</label><input type="range" id="ib-cursor" min="'+ibWindow(key)[0]+'" max="'+ibWindow(key)[1]+'" value="'+point+'" aria-valuetext="'+ibTime(point)+' UTC"><span>'+ibTime(point)+' UTC</span></div>';
  return '<div class="ib-deck-content" data-panel="latency"><div class="ib-panel-top"><div><h3>'+node.name+' latency</h3><p>p95 · ms · 5 min aggregation</p></div><div class="ib-switch">'+ibB(ib.table?"Chart":"Table","list","table")+ibB("Compare environments","atlas","compare","",{pressed:ib.comparison})+'</div></div>'+
    '<div class="ib-legend"><span class="active">● '+ibEnvLabel(ib.env)+'</span><span class="blocked">– – Review threshold 180 ms</span><span>◇ Delayed · □ Stale · gap Missing</span>'+(ib.comparison?'<span class="verified">– – '+ibEnvLabel(ibComparisonEnv())+'</span>':"")+'</div>'+chart+comparison+
    '<p class="ib-meta">29 Nov 2026 · '+ibWindowText(key)+' · '+count+' of '+signals.length+' displayed observations'+(ib.compact?" · reduced detail":"")+' · '+ibSignal(node,key,point).state+' cursor</p></div>';
}
function ibTraffic(){
  const rows=ib.env==="preview"?ibLinks.filter(row=>!ib.resource||row[0]===ib.resource||row[1]===ib.resource):[];
  if(!rows.length)return '<div class="ib-empty"><h3>No measured traffic receipt</h3><p>Dependency topology remains available in Atlas.</p></div>';
  const lineage=ib.trafficMode==="lineage";
  const display=(lineage?rows.filter(row=>row[1]==="store"):rows).map(row=>{
    const [from,to,value]=row,label=ibNodes.find(n=>n.id===from).name+' → '+ibNodes.find(n=>n.id===to).name;
    return '<div>'+ibB(label,"branch","flow-receipt",String(ibLinks.indexOf(row)),{cl:"ib-flow-label"})+(lineage?'<span>Writes preview artifact</span>':'<span class="ib-bar"><i style="width:'+value/22*100+'%"></i></span><b>'+value+' MiB/min</b>')+'</div>';
  }).join("");
  return '<div class="ib-deck-content"><div class="ib-panel-top"><div><h3>'+(lineage?"Artifact lineage":"Directional traffic")+'</h3><p>'+(lineage?"Recorded producer and output · fixture":"MiB/min · fixed sample at 15:10 UTC")+'</p></div>'+ibTabs([["flow","Measured flow"],["lineage","Lineage"]],"traffic-mode",lineage?"lineage":"flow","Flow evidence type")+'</div>'+
    '<div class="ib-bars">'+(display||"<p>No lineage is recorded for this selection.</p>")+'</div><p class="ib-meta">'+(lineage?"Lineage records an artifact origin. It carries no throughput value.":"Each link counted once. Link rates include internal hops and do not represent total ingress.")+'</p></div>';
}
const ibMoney=c=>"$"+(c/100).toFixed(2);
function ibAllocation(){
  const rows=ib.env==="preview"?ibNodes.filter(n=>!ib.resource||ib.resource===n.id):[];
  const unallocated=ib.resource?0:80,credits=ib.resource?null:120;
  return {rows,gross:rows.reduce((total,node)=>total+node.cost,0)+unallocated,unallocated,credits};
}
function ibCost(){
  const {rows,gross,unallocated,credits}=ibAllocation();
  if(!rows.length)return '<div class="ib-empty"><h3>No cost allocation receipt</h3><p>Costs for this sample scope are unavailable.</p></div>';
  const money=ibMoney;
  return '<div class="ib-deck-content"><div class="ib-panel-top"><div><h3>Cost allocation</h3><p>USD · fixed fixture settlement 29 Nov</p></div>'+ibB("Allocation evidence","file","cost-receipt")+'</div><div class="ib-bars">'+rows.map(n=>'<div><span>'+n.name+'</span><span class="ib-bar"><i style="width:'+Math.max(4,n.cost/470*100)+'%"></i></span><b>'+money(n.cost)+'</b></div>').join("")+'</div>'+
    '<dl class="ib-summary"><div><dt>Gross</dt><dd>'+money(gross)+'</dd></div><div><dt>Unallocated</dt><dd>'+(ib.resource?"Application only":money(unallocated))+'</dd></div><div><dt>Credits</dt><dd>'+(credits===null?"Unallocated":"−"+money(credits))+'</dd></div><div><dt>Settled</dt><dd>'+(credits===null?"Unavailable":money(gross-credits))+'</dd></div></dl><p class="ib-meta">Scenario estimate $0.90 and reservation $0.40 are outside the settled amount.</p></div>';
}
function ibEventsView(layer){
  const security=layer==="security";
  const rows=security?ibChecks:ibEvents;
  const found=ib.env==="preview"?rows.filter(x=>(!ib.resource||x.id===ib.resource)&&(security||x.time>=ibTime(ibWindow(ibDeckKey())[0])&&x.time<=ibTime(ibWindow(ibDeckKey())[1]))):[];
  return '<div class="ib-deck-content"><div class="ib-panel-top"><div><h3>'+(security?"Security findings":"Objective execution")+'</h3><p>'+(security?"Receipts and coverage by resource":"Durable event fixture · UTC")+'</p></div></div>'+
    (found.length?'<div class="ib-events">'+found.map(x=>'<div><span>'+esc(security?x.status:x.time+" UTC")+'</span>'+ibB(esc(x.title+" · "+(security?x.detail:x.state)),"file","event",String(rows.indexOf(x)),{cl:"ib-event"})+'<small>'+esc(security?"Coverage is specific to this receipt":"Requires: "+x.requires)+'</small></div>').join("")+'</div>':'<p class="ib-meta">No '+(security?"qualified findings in this scope.":"execution receipts in this scope.")+'</p>')+'</div>';
}
function ibDeck(){
  let body="";
  if(ib.shown){
    if(ib.layer==="traffic")body=ibTraffic();
    else if(ib.layer==="cost")body=ibCost();
    else if(ib.layer==="security"||ib.layer==="agents")body=ibEventsView(ib.layer);
    else if(ib.layer==="topology")body='<div class="ib-deck-content"><h3>Registered relationships</h3><div class="ib-bars">'+ibLinks.filter(([a,b])=>!ib.resource||a===ib.resource||b===ib.resource).map(([a,b])=>'<div><span>'+ibNodes.find(n=>n.id===a).name+'</span><span>→ '+ibNodes.find(n=>n.id===b).name+'</span></div>').join("")+'</div><p class="ib-meta">Cloud relationships are a sample registry. Switch to Data flow for measured traffic.</p></div>';
    else body=ibPerformance();
  }
  const timed=["performance","agents"].includes(ib.layer);
  const timeSeparate=ib.shown&&!ib.link&&timed?'<label for="ib-independent">Deck window <select id="ib-independent">'+Object.entries(ibWindows).map(([k,v])=>'<option value="'+k+'"'+(ib.independent===k?" selected":"")+'>'+v[2]+'</option>').join("")+'</select></label>':"";
  return '<section class="ib-panel ib-deck '+(ib.size==="compact"?"ib-deck-compact":"")+'" aria-labelledby="ib-deck-title"><header><div><h2 id="ib-deck-title">Operational Intelligence Deck</h2><p>'+(ib.shown?(timed?(ib.link?"Linked window":"Independent window")+" · "+ibWindowText(ibDeckKey()):"Fixed fixture · time filter applies to performance and agents"):"Collapsed · panel rendering suspended")+'</p></div><div class="ib-switch">'+timeSeparate+ibB(ib.shown?"Collapse":"Expand","dock","panel")+(ib.shown?ibB(ib.size==="compact"?"More room":"Compact","max","resize"):"")+'</div></header>'+body+'</section>';
}
function intelligence(){
  if(opsActive())return opsPage();
  if(collaborationActive())return sharedPage();
  if(replayActive())return replayPage();
  if(studioActive())return studioPage();
  if(objectiveActive())return objectiveRoom();
  const organization=company()?.name||"Organization reference";
  const node=ibCurrent(),p=ibSignal(node);
  const dock=commSide()&&commDocked()&&comm().layout==="auto";
  const station='<div class="ib-station'+(dock?" has-presence":"")+'"><div class="ib-operating"><div class="ib-grid">'+ibAtlas()+ibDeck()+'</div>'+ibPulse()+'</div>'+(dock?ipDock():"")+'</div>';
  return heading("Operational intelligence",false,(objectiveRecord()?ibB("Objective Room","box","room-open"):"")+(opsAllowed()?ibB("Action Trace","branch","ops-open","trace")+ibB("Notifications","pulse","ops-open","notifications"):"")+ibB("Layout","dock","layout"))+
    '<div class="ib-context"><div><span>Workspace</span><b>'+esc(organization)+'</b></div><div><span>Application</span><b>Release Console</b></div><div><span>Environment</span>'+ibTabs([["preview","Preview"],["development","Development"],["production","Production fixture"]],"env",ib.env,"Environment")+'</div><div class="ib-context-end">'+saBadge("Design fixture","active","file")+'</div></div>'+
    '<div class="ib-toolbar"><div><span class="ib-caption">Atlas layer</span>'+ibTabs(ibLayers,"layer",ib.layer,"Atlas intelligence layer")+'</div><div><span class="ib-caption">Observation window · UTC</span>'+ibTabs(Object.entries(ibWindows).map(([k,v])=>[k,v[2]]),"window",ib.window,"Observation window")+'</div>'+ibB(ib.link?"Windows linked":"Windows independent","branch","link","",{pressed:ib.link})+'</div>'+
    '<div class="ib-kpis"><div><span>P95 LATENCY · '+node.name+'</span><b class="'+(ibAnomaly()?"blocked":"")+'">'+(p.value===null?"—":p.value+' <small>ms</small>')+'</b><footer>'+p.state+' · '+ibTime(p.i)+' UTC</footer></div><div><span>SELECTED SCOPE</span><b>'+ (ib.resource?node.name:"5 resources")+'</b><footer>'+ (ib.resource?"Cross-panel filter":"Release Console application")+'</footer></div><div><span>OBSERVATION WINDOW</span><b>'+ibWindowText()+'</b><footer>5 min buckets · range shows bucket starts</footer></div></div>'+
    (ib.resource?'<div class="ib-filter">'+icon("lock")+' Filtered to '+node.name+ibB("Clear filter","","resource","all")+'</div>':"")+
    station;
}
function ibEvidence(){
  const node=ibCurrent(),p=ibSignal(node);
  const rows=ib.record?[
    ["Source",ib.record.layer+"-"+(ib.record.index+1)+" · design fixture"],["Scope",ibScopedId(node)],["Recorded",ib.record.row.time?"29 Nov 2026 · "+ib.record.row.time+" UTC":"29 Nov 2026 · fixed coverage fixture"],["State",ib.record.row.status||ib.record.row.state],["Coverage / dependency",ib.record.row.detail||ib.record.row.requires]
  ]:[
    ["Source","Telemetry fixture · p95 latency"],["Scope",ibScopedId(node)],["Observation","29 Nov 2026 · "+ibTime(p.i)+" UTC · "+(p.value===null?"Unavailable":p.value+" ms")],["Window",ibWindowText(ibObservedKey())],["Sample policy","5-minute buckets · 90-minute fixture retention"],["Freshness",p.state+(p.state==="Delayed"?" · 10 minutes late":p.state==="Stale"?" · follow-up receipt unavailable":"")],["Uncertainty",p.value===null?"No receipt for this bucket":"Threshold identifies a signal. Attribution is unverified."]
  ];
  return '<dl class="ib-evidence">'+rows.map(([k,v])=>'<div><dt>'+esc(k)+'</dt><dd>'+esc(v)+'</dd></div>').join("")+'</dl>';
}
function ibOpenLayout(key){
  showDialog("Workstation layout",'<div class="ib-dialog"><p>Save the current deck controls for this scope. No telemetry or permission state is saved.</p>'+ibB("Save layout","check","save")+ibB("Restore saved layout","dock","restore","",{disabled:!ib.layout})+ibB(ib.compact?"Show full detail":"Limit chart detail","list","detail","",{pressed:ib.compact})+'<p role="status" id="ib-layout-state">'+(ib.layout?"A layout is saved for this workspace.":"No layout saved.")+'</p></div>',key,"#dialog-title");
}
function ibPaige(key){
  if(protect())return;
  if(collaborationActive()){announce("Conversation stays in the Objective Room during this access preview.");return;}
  if(objectiveActive()&&objectiveRecord()){objectiveAction("ib-room-chat",key);return;}
  if(opsActive()&&!opsAllowed()){announce("No sample conversation for this workspace.");return;}
  ib.query=ipContext();
  ibChatClosed.delete(ipScope());
  scope.side="paige";
  showComm(key);
  announce("PAIGE Presence opened for the selected observation.");
}
function ibDraw(){
  const css=getComputedStyle(document.documentElement);
  const colors=Object.fromEntries(["ink","nav","field","line","muted","text","blue","teal","orange","gold"].map(k=>[k,css.getPropertyValue("--"+k).trim()]));
  const fit=canvas=>{
    const dpr=Math.min(devicePixelRatio,2),w=canvas.clientWidth,h=canvas.clientHeight;
    if(w<1||h<1)return null;
    canvas.width=Math.round(w*dpr);canvas.height=Math.round(h*dpr);
    const ctx=canvas.getContext("2d");ctx.scale(dpr,dpr);
    return {ctx,w,h};
  };
  const map=document.getElementById("ib-wires");
  if(map){
    const view=fit(map);
    if(view){
      const {ctx}=view,origin=map.getBoundingClientRect();
      const nodes=Object.fromEntries(ibNodes.map(n=>[n.id,document.querySelector('[data-key="ib-resource-'+n.id+'"]').getBoundingClientRect()]));
      const measured=ibTrafficMeasured();
      ibLinks.forEach(([a,b,weight])=>{
        const ra=nodes[a],rb=nodes[b];
        const right=rb.left+rb.width/2>=ra.left+ra.width/2;
        const ax=(right?ra.right:ra.left)-origin.left,ay=(ra.top+ra.bottom)/2-origin.top;
        const bx=(right?rb.left:rb.right)-origin.left,by=(rb.top+rb.bottom)/2-origin.top;
        const direction=bx-ax;
        ctx.beginPath();ctx.moveTo(ax,ay);
        ctx.bezierCurveTo(ax+direction*.48,ay,bx-direction*.48,by,bx,by);
        const selected=ib.resource&&(a===ib.resource||b===ib.resource);
        ctx.strokeStyle=selected?colors.gold:colors.blue;
        ctx.globalAlpha=selected?.85:ib.resource?.19:.43;
        ctx.lineWidth=measured?Math.max(2,weight/4):1.4;ctx.stroke();
        if(measured){const tail=bx+(right?-6:6);ctx.beginPath();ctx.moveTo(tail,by-4);ctx.lineTo(bx,by);ctx.lineTo(tail,by+4);ctx.stroke();}
      });
    }
  }
  const pinned=objectiveActive()?objectiveRecord()?.query:null;
  const canvas=document.getElementById(pinned?"objective-latency":"ib-latency");
  if(!canvas)return;
  const view=fit(canvas);if(!view)return;
  const {ctx,w,h}=view;
  const node=pinned?ibNodes.find(item=>item.id===pinned.resource):ibCurrent();
  const key=pinned?.window||ibDeckKey();
  const points=pinned?ibSamples(node,key,pinned.env,true):ibSamples(node,key);
  const sp=pinned?points.find(p=>p.i===pinned.point):ibSignal(node,key,ibDeckPoint());
  const [start,end]=ibWindow(key);
  const x=i=>40+(i-start)/(end-start)*(w-57),y=v=>14+(1-v/240)*(h-44);
  ctx.lineWidth=1;ctx.font="11px Instrument, system-ui";
  ctx.fillStyle=colors.muted;
  for(const value of [0,60,120,180,240]){
    ctx.fillText(value+"",7,y(value)+3);ctx.beginPath();ctx.moveTo(40,y(value));ctx.lineTo(w-17,y(value));
    ctx.strokeStyle=value===180?colors.orange:colors.line;ctx.setLineDash(value===180?[4,5]:[]);ctx.stroke();
  }
  ctx.setLineDash([]);
  for(const i of [...new Set([start,Math.round((start+end)/2),end])])ctx.fillText(ibTime(i),x(i)-(i===end?24:10),h-8);
  if(canvas.dataset.chartType==="buckets"){studioDrawBuckets(ctx,points,sp,x,y,colors);return;}
  function trace(series,ink,fill){
    let chunk=[];
    function drawChunk(){
      if(!chunk.length)return;
      ctx.beginPath();chunk.forEach((p,i)=>i?ctx.lineTo(x(p.i),y(p.value)):ctx.moveTo(x(p.i),y(p.value)));
      ctx.strokeStyle=ink;ctx.lineWidth=2.2;ctx.setLineDash(fill?[]:[4,5]);ctx.stroke();ctx.setLineDash([]);
      if(fill){
        ctx.lineTo(x(chunk.at(-1).i),y(0));ctx.lineTo(x(chunk[0].i),y(0));ctx.closePath();
        const grad=ctx.createLinearGradient(0,0,0,h);
        grad.addColorStop(0,colors.blue+"4d");grad.addColorStop(1,colors.blue+"05");
        ctx.fillStyle=grad;ctx.fill();
      }
      chunk=[];
    }
    series.forEach(p=>{if(p.value===null)drawChunk();else chunk.push(p);});drawChunk();
  }
  if(!pinned&&ib.comparison)trace(ibSamples(node,key,ibComparisonEnv()),colors.teal,false);
  trace(points,colors.blue,true);
  points.filter(p=>p.value!==null&&p.state!=="Recorded").forEach(p=>{
    ctx.save();ctx.translate(x(p.i),y(p.value));ctx.strokeStyle=colors.orange;ctx.fillStyle=colors.field;ctx.lineWidth=1.5;
    if(p.state==="Delayed")ctx.rotate(Math.PI/4);
    ctx.fillRect(-3,-3,6,6);ctx.strokeRect(-3,-3,6,6);ctx.restore();
  });
  ctx.beginPath();ctx.moveTo(x(sp.i),14);ctx.lineTo(x(sp.i),y(0));ctx.lineWidth=1;ctx.strokeStyle=colors.gold;ctx.stroke();
  if(sp.value!==null){ctx.beginPath();ctx.arc(x(sp.i),y(sp.value),5,0,Math.PI*2);ctx.fillStyle=ibAnomaly(node,sp)?colors.orange:colors.gold;ctx.fill();ctx.strokeStyle=colors.ink;ctx.stroke();}
}
function ibAction(action,value,key){
  if(action==="ib-open"){ibOpen();return true;}
  if(scope.page!=="intelligence")return false;
  if(action.startsWith("ib-ops-"))return opsAction(action,value,key);
  if(action.startsWith("ib-shared-"))return sharedAction(action,value,key);
  if(action.startsWith("ib-replay-"))return replayAction(action,value,key);
  if(action.startsWith("ib-studio-"))return studioAction(action,value,key);
  if(action.startsWith("ib-room-"))return objectiveAction(action,key);
  if(action.startsWith("ib-expanded-"))return ipExpandedAction(action,key);
  switch(action){
    case "ib-layer": if(ibLayers.some(([k])=>value===k)){ib.layer=value;ib.record=null;}break;
    case "ib-window": if(ibWindows[value]){ib.window=value;ib.point=ibWindow()[1];}break;
    case "ib-env": if(ib.env!==value&&ibEnvLabel(value)){ib.env=value;ib.resource="";ib.query=null;ib.record=null;ib.inspectFromDeck=false;ib.comparison=false;}break;
    case "ib-traffic-mode": ib.trafficMode=value;break;
    case "ib-cost-receipt": {
      const {rows,gross,unallocated,credits}=ibAllocation();
      if(ib.layer!=="cost"||!rows.length)return true;
      const fields=[["Source","Allocation fixture · settlement-01"],["Scope",[ipScope(),ipApp,ib.env,ib.resource||"All resources"].join(" / ")],["Period","29 Nov 2026 · fixed settlement fixture"],["Gross",ibMoney(gross)],["Unallocated",ib.resource?"Application only":ibMoney(unallocated)],["Credits",credits===null?"No resource split":"−"+ibMoney(credits)],["Settled",credits===null?"Unavailable":ibMoney(gross-credits)],["Separate amounts","Scenario estimate $0.90 and reservation $0.40"],["Coverage","Sample allocation. Live invoice evidence unavailable."]];
      showDialog("Allocation evidence",'<div class="ib-dialog">'+facts(fields)+'</div>',key,"#dialog-title");return true;
    }
    case "ib-flow-receipt":{
      const [from,to,rate]=ibLinks[Number(value)]||[];
      if(!from||ib.env!=="preview")return true;
      const lineage=ib.trafficMode==="lineage";
      const fields=[["Receipt",(lineage?"lineage-":"flow-")+from+"-"+to],["Workspace",(scope.company||"organization")+"/release-console/preview"],["Direction",from+" → "+to],["Source",lineage?"Artifact producer fixture":"Directional traffic fixture"],["Observation",lineage?"Preview artifact write":"29 Nov 2026 · 15:10 UTC · "+rate+" MiB/min"]];
      showDialog(lineage?"Artifact lineage evidence":"Measured traffic evidence",'<div class="ib-dialog">'+facts(fields)+'</div>',key,"#dialog-title");return true;
    }
    case "ib-resource": ib.resource=ibNodes.some(n=>n.id===value)?value:"";ib.query=null;ib.record=null;ib.inspectFromDeck=false;break;
    case "ib-event": {
      const index=Number(value),row=(ib.layer==="security"?ibChecks:ibEvents)[index];
      if(row){ib.resource=row.id;ib.record={row,index,layer:ib.layer};ib.query=null;}
      break;
    }
    case "ib-link": ib.link=!ib.link;break;
    case "ib-point": if(ib.link)ib.point=Number(value);else ib.deckPoint=Number(value);ib.inspectFromDeck=true;ib.record=null;ib.resource=ibCurrent().id;ib.query=null;break;
    case "ib-panel": ib.shown=!ib.shown;break;
    case "ib-resize": ib.size=ib.size==="compact"?"full":"compact";break;
    case "ib-table": ib.table=!ib.table;break;
    case "ib-compare": ib.comparison=!ib.comparison;break;
    case "ib-layout": ibOpenLayout(key);return true;
    case "ib-save": ib.layout={size:ib.size,shown:ib.shown,table:ib.table,compact:ib.compact};ibOpenLayout("ib-layout");return true;
    case "ib-restore": if(ib.layout)Object.assign(ib,ib.layout);closeDialog("ib-layout");key="ib-layout";break;
    case "ib-detail": ib.compact=!ib.compact;render();ibOpenLayout("ib-layout");return true;
    case "ib-evidence": showDialog("Observation evidence",'<div class="ib-dialog">'+ibEvidence()+'</div>',key,"#dialog-title");return true;
    case "ib-paige": ibPaige(key);return true;
    case "ib-question": if(commSide()&&ipIdeas.some(([id])=>id===value))ipSend(value);return true;
    case "ib-attach": if(commSide()){comm().attached=ipContext();showComm(null,"composer");announce("Current selection attached.");}return true;
    case "ib-turn-evidence":
    case "ib-turn-open": {
      const turn=commSide()?comm().turns?.[Number(value)]:null;
      if(!turn?.action||!ipValid(turn.query))return true;
      if(action==="ib-turn-evidence")ipReceipt(turn.query,"Conversation evidence",key);
      else ipReplay(turn.query,"ib-paige");
      return true;
    }
    case "ib-presence-evidence": if(commSide())ipReceipt(ipContext(),"Observation evidence",key);return true;
    case "ib-receipt-back": closeDialog();return true;
    default:return false;
  }
  if(commSide()&&modal.dataset.comm==="float")showComm();
  else render(key);
  return true;
}
window.addEventListener("resize",()=>{if(scope.page==="intelligence"&&!protect())ibDraw();});
document.addEventListener("change",e=>{
  if(scope.page!=="intelligence"||protect())return;
  if(e.target.id==="ib-independent"){ib.independent=e.target.value;if(commSide()&&modal.dataset.comm==="float")showComm();else render();document.getElementById("ib-independent")?.focus();}
  if(e.target.id==="ib-cursor"){ibAction("ib-point",e.target.value);document.getElementById("ib-cursor")?.focus();}
});
function ibPointAt(event){
  const rect=event.target.getBoundingClientRect();
  const [start,end]=ibWindow(ibDeckKey());
  const position=Math.max(0,Math.min(1,(event.clientX-rect.left-40)/(rect.width-57)));
  return start+Math.round((end-start)*position);
}
document.addEventListener("pointermove",event=>{
  if(event.target.id!=="ib-latency"||event.pointerType!=="mouse"||protect())return;
  const point=ibPointAt(event),sample=ibSignal(ibCurrent(),ibDeckKey(),point);
  const preview=event.target.nextElementSibling;
  preview.textContent=ibTime(sample.i)+" UTC · "+(sample.value===null?"Unavailable":sample.value+" ms")+" · "+sample.state;
  preview.hidden=false;
});
document.addEventListener("pointerout",event=>{
  if(event.target.id==="ib-latency")event.target.nextElementSibling.hidden=true;
});
document.addEventListener("click",event=>{
  if(event.target.id!=="ib-latency"||protect())return;
  ibAction("ib-point",String(ibPointAt(event)));
  document.getElementById("ib-cursor")?.focus();
});

const ipApp="release-console";
const ipIdeas=[
  ["explain","Explain this observation"],
  ["coverage","What evidence is missing?"],
  ["compare","Compare environments"]
];
function ipScope(){return scope.company||"org";}
const ipOperations=()=>opsActive()&&opsAllowed();
const ipEnvironment=()=>ipOperations()?"preview":ib.env;
function ipKey(){return [scope.company||"organization","intelligence",ipApp,ipEnvironment()].join("/")+(ipOperations()?"/operations":"");}
function ipContext(){
  if(ipOperations())return opsContextQuery();
  const replay=replayActive()?replayRecord():null;
  if(replay)return replayQuery(replay);
  const pinned=objectiveActive()?objectiveRecord()?.query:null;
  if(pinned)return pinned;
  const node=ibCurrent(),point=ibSignal(node);
  const event=ib.record?Object.freeze({...ib.record.row,layer:ib.record.layer,index:ib.record.index}):null;
  return Object.freeze({scope:ipScope(),app:ipApp,env:ib.env,resource:node.id,name:node.name,
    filtered:!!ib.resource,event,point:point.i,window:ibObservedKey(),unit:"ms",metric:"p95 latency",
    date:"29 Nov 2026",aggregation:"5 min",fromDeck:ib.inspectFromDeck,linked:ib.link,
    sample:point.value,freshness:point.state});
}
function ipValid(query){
  return !!query&&scope.page==="intelligence"&&!protect()&&query.scope===ipScope()&&
    query.app===ipApp&&query.env===ipEnvironment()&&ibNodes.some(node=>node.id===query.resource)&&
    !!ibWindows[query.window]&&query.point>=ibWindow(query.window)[0]&&query.point<=ibWindow(query.window)[1];
}
function ipContextLabel(query){
  return query.event?query.event.title+" · "+(query.event.source?query.event.time+" UTC":query.event.layer+"-"+(query.event.index+1)):
    query.name+" · "+ibTime(query.point)+" UTC"+(query.sample===null?" · Missing sample":"");
}
function ipSnapshot(query){
  return query.event?[["Source",(query.event.source||query.event.layer+"-"+(query.event.index+1))+" · design fixture"],["Target",[query.app,query.scope,query.env,query.resource].join(" / ")],["Event",query.event.title],["Recorded",query.event.time?query.date+" · "+query.event.time+" UTC":query.date+" · fixed coverage fixture"],["State",query.event.status||query.event.state],["Evidence",query.event.detail||query.event.requires||"No additional evidence"]]:
    [["Source","Telemetry fixture · p95 latency"],["Target",[query.app,query.scope,query.env,query.resource].join(" / ")],["Sample",query.date+" · "+ibTime(query.point)+" UTC · "+(query.sample===null?"Unavailable":query.sample+" "+query.unit)],["Window",ibWindowText(query.window)+" · "+query.aggregation+" aggregation"],["Filter",query.filtered?query.resource:"All resources"],["Alignment",query.fromDeck&&!query.linked?"Independent deck window":"Workstation window"],["Freshness",query.sample===null?"Missing · no receipt for this bucket":query.freshness]];
}
function ipDraft(value){
  const state=comm();
  if(!value.trim())state.attached=null;
  else if(!ipValid(state.attached))state.attached=ipExpandedOpen()?ipPinnedObservation(state):ipContext();
  scope.draft[convoKey()]=value;
  const drawing=document.querySelector(".ip-attachment");
  if(drawing){
    const current=ipContext(),query=state.attached||current;
    drawing.querySelector("strong").textContent=ipContextLabel(query);
    drawing.querySelector(".ip-reattach").hidden=ipSame(query,current);
  }
}
function ipSame(a,b){
  return a.resource===b.resource&&a.point===b.point&&a.window===b.window&&a.fromDeck===b.fromDeck&&
    a.linked===b.linked&&a.filtered===b.filtered&&a.event?.layer===b.event?.layer&&a.event?.index===b.event?.index&&a.event?.time===b.event?.time;
}
function ipAnswer(kind,query){
  if(kind==="unavailable")return "This design sample can explain the attached observation, check evidence coverage, or compare the same point across environments. Operational actions and other targets require a separately authorized workflow.";
  if(query.event){
    if(kind==="compare")return "This event has no like-for-like record in another environment in this fixture. Compare environments from a latency observation instead.";
    if(kind==="coverage")return "The fixture contains the event record and its stated evidence. An independent source would be needed to confirm the cause and the full impact.";
    return (query.event.status||query.event.state)+". "+(query.event.detail||query.event.requires);
  }
  if(kind==="coverage"){
    if(query.sample===null)return "There is no receipt for this 5-minute bucket. The chart leaves the value unknown and does not fill the gap.";
    return "The fixture has a "+query.freshness.toLowerCase()+" latency sample. It needs independent traffic, queue and server-side evidence before a cause can be established.";
  }
  if(kind==="compare"){
    const node=ibNodes.find(item=>item.id===query.resource);
    const environment=query.env==="production"?"development":"production";
    const other=ibSamples(node,query.window,environment,true).find(sample=>sample.i===query.point);
    return ibEnvLabel(query.env)+" "+(query.sample===null?"has no receipt":query.sample+" ms")+" at "+ibTime(query.point)+" UTC. "+ibEnvLabel(environment)+" "+(other?.value==null?"has no receipt":other.value+" ms")+" in the same bucket. Workload and coverage differ.";
  }
  if(query.sample===null)return "There is no "+query.metric+" receipt for "+ibTime(query.point)+" UTC. Open the evidence for source coverage or return to the selected bucket.";
  return query.sample+" ms p95 at "+ibTime(query.point)+" UTC. "+(query.sample>180?"This is above the 180 ms review threshold. Queue contention and traffic growth are hypotheses. The cause is unverified.":"This sample is within the 180 ms review threshold. It represents this bucket only.");
}
function ipSend(preset){
  const key=convoKey(),state=comm();
  const input=scope.draft[key]?.trim()||"";
  if(!preset&&!input){announce("Write a question or choose an example.");showComm(null,"composer");return;}
  const query=state.layout==="expand"?ipPinnedObservation(state):state.attached||ipContext();
  if(!ipValid(query)){announce("The attached observation is unavailable in this scope.");return;}
  const normalized=input.toLowerCase().trim().replace(/[?!.]+$/,"");
  const allowedPrompts={
    "explain this observation":"explain","explain this spike":"explain","why did latency spike":"explain",
    "what evidence is missing":"coverage","check evidence coverage":"coverage","show me the evidence for this observation":"coverage",
    "compare environments":"compare"
  };
  const kind=preset||(Object.hasOwn(allowedPrompts,normalized)?allowedPrompts[normalized]:"unavailable");
  const question=ipIdeas.find(([id])=>id===kind)?.[1];
  state.turns??=[];
  state.turns.push(Object.freeze({prompt:preset?question:question?input:"Other request",answer:ipAnswer(kind,query),query,action:kind!=="unavailable"}));
  if(!preset){
    scope.draft[key]="";state.attached=null;
    if(objectiveActive())state.expandedObservation=ipContext();
  }
  showComm(null,"ip-send");
  const log=document.querySelector(".ip-history");
  if(log)log.scrollTop=log.scrollHeight;
  announce("Sample PAIGE reply available.");
}
function ipText(){
  const state=comm(),current=ipContext(),query=ipValid(state.attached)?state.attached:current;
  const draft=scope.draft[convoKey()]||"";
  const attachment='<div class="ip-attachment"><div><span>Attached to next message</span><strong>'+esc(ipContextLabel(query))+'</strong></div>'+
    '<span class="ip-reattach"'+(ipSame(query,current)?" hidden":"")+'>'+ibB("Use current selection","branch","attach")+'</span></div>';
  const turns=(state.turns||[]).filter(turn=>ipValid(turn.query));
  const ideas='<div class="ip-ideas" aria-label="Example questions">'+ipIdeas.map(([id,label])=>ibB(label,"","question",id)).join("")+'</div>';
  const log='<div class="ip-history convo-log" tabindex="0" role="region" aria-label="Investigation conversation">'+(turns.length?turns.map((turn,index)=>
    '<article class="ip-turn"><p class="ip-prompt"><span>You</span>'+esc(turn.prompt)+'</p><div class="ip-response"><strong>PAIGE</strong><small>'+esc(ipContextLabel(turn.query))+'</small><p>'+esc(turn.answer)+'</p>'+
    (turn.action?'<div class="ib-switch">'+ibB("Evidence","file","turn-evidence",String(index))+(ipOperations()?"":ibB(turn.query.event?"Open event":"Open observation","arrow","turn-open",String(index)))+'</div>':"")+'</div></article>'
  ).join(""):'<p class="ip-summary">Ask about the selected signal, its evidence, or a comparison. Replies use this design fixture.</p>'+ideas)+'</div>';
  const expanded=state.layout==="expand";
  const input=expanded?commInputState(state):null;
  const panel=input?.mode==="live"?'<div class="ip-expanded-input-panel">'+commLive(input)+'</div>':"";
  const transcriptStatus=expanded?'<small id="ip-transcript-limit" role="status"></small>':"";
  const send='<button type="submit" class="btn ip-send" data-key="ip-send">'+icon("arrow")+' Send</button>';
  const controls=expanded?'<div class="ip-composer-buttons">'+
    button("Dictate","mic","comm-transcript",{cl:"btn ip-composer-mode",title:"Dictate (sample)",key:"ip-expanded-dictation"})+
    button("PAIGE Live","pulse","comm-mode",{cl:"btn ip-composer-mode",key:"ip-expanded-live",value:input.mode==="live"?"text":"live",pressed:input.mode==="live"})+send+'</div>':send;
  return (expanded?"":attachment)+log+panel+'<form class="convo-compose ip-compose" id="ip-compose"><label class="sr" for="composer">Ask PAIGE about this investigation</label><textarea id="composer" class="field" data-key="composer" maxlength="280" placeholder="Ask about this observation…">'+esc(draft)+'</textarea><div class="ip-compose-actions"><small>Sample replies · no model connected</small>'+controls+'</div>'+transcriptStatus+'</form>';
}
function ipDock(){
  return '<aside class="ib-panel ip-dock" aria-labelledby="ip-dock-title"><header><div class="ip-dock-heading">'+icon("paige")+'<h2 id="ip-dock-title" tabindex="-1">PAIGE Chat</h2></div>'+button("Close","close","restore-inspector",{cl:"btn paige-close",title:"Close PAIGE Chat",key:"ip-close"})+'</header>'+convoBody()+'</aside>';
}
function ipReceipt(query,title,key){
  if(!ipValid(query))return;
  if(ipExpandedOpen()){
    const state=comm();state.expandedReceipt=query;state.expandedReceiptReturn=key;state.expandedReceiptFrom="conversation";state.view="evidence";
    showComm(null,"ip-expanded-evidence-title");return;
  }
  const returnToPresence=!!modal.dataset.comm;
  const returnKey=key||"ib-paige";
  showDialog(title,'<div class="ib-dialog">'+facts(ipSnapshot(query))+
    (returnToPresence?ibB("Back to conversation","arrow","receipt-back","",{key:"ip-receipt-back"}):"")+'</div>',key,"#dialog-title");
  if(returnToPresence){modal.dataset.ipReturn=returnKey;lastDialogTrigger="ib-paige";}
}
function ipReplay(query,key){
  if(!ipValid(query)){announce("This observation is unavailable in the current scope.");return;}
  if(ipOperations()){ipReceipt(query,"Sample evidence receipt",key);return;}
  if(objectiveActive())objectiveRoute(false);
  Object.assign(ib,{layer:query.event?.layer||"performance",resource:query.filtered||query.event?query.resource:"",link:query.linked,
    record:query.event?{layer:query.event.layer,index:query.event.index,row:query.event}:null,inspectFromDeck:query.fromDeck,shown:true,query});
  if(!query.linked&&query.fromDeck){ib.independent=query.window;ib.deckPoint=query.point;}
  else{ib.window=query.window;ib.point=query.point;}
  if(ipExpandedOpen()&&commDocked())ipRestoreExpansion();
  else if(!commDocked()||comm().layout!=="auto")closeComm(key);
  else render(key);
  const destination=query.event?document.getElementById("ib-insight-event"):
    document.getElementById("ib-cursor")||document.querySelector('[data-key="ib-point-'+query.point+'"]');
  destination?.focus();
  announce("Observation opened in the workbench.");
}
document.addEventListener("submit",event=>{
  if(event.target.id!=="ip-compose")return;
  event.preventDefault();
  if(commSide()&&scope.page==="intelligence")ipSend();
});

function ipExpandedOpen(){
  return scope.page==="intelligence"&&commSide()&&modal.open&&modal.dataset.comm==="expand";
}
function ipPinnedObservation(state){
  return ipValid(state.expandedObservation)?state.expandedObservation:ipValid(state.attached)?state.attached:ipContext();
}
function ipExpandedTitle(inside){
  return '<div class="dialog-title ip-expanded-title"><h2 id="dialog-title" data-key="ip-expanded-title" tabindex="-1">PAIGE conversation workspace</h2><div class="toolrow">'+
    ibB(guidedActive()?"Back to guide":replayActive()?"Back to Time Travel":studioActive()?"Back to Studio":objectiveActive()?"Back to room":"Back to workbench","dock","expanded-back")+ibB("Close","close","expanded-close","",{title:"Close PAIGE Chat"})+'</div></div>'+inside;
}
function ipObservationRail(state,query){
  const [start,end]=ibWindow(query.window),percentage=(query.point-start)/(end-start)*100;
  const current=ipContext(),different=!ipSame(query,current),operation=ipOperations();
  const evidence=[["Source",esc(ipSnapshot(query)[0][1])],["Freshness",esc(query.event?"Recorded event":query.freshness)]];
  if(operation)evidence.push(["Recorded",esc(query.event.time+" UTC")]);
  else evidence.push(["Range",esc(ibWindowText(query.window))]);
  const reading=query.event?esc(query.event.status||query.event.state):query.sample===null?"Unavailable":query.sample+' <small>ms p95</small>';
  const timeline=query.event?"":'<div class="ip-reading-time"><div class="ip-reading-rail" aria-hidden="true"><i style="left:'+percentage+'%"></i></div><small>'+ibTime(start)+' UTC</small><small>'+ibTime(end)+' UTC</small></div>';
  return '<aside class="ip-expanded-rail" aria-labelledby="ip-pinned-title"><header><h3 id="ip-pinned-title" data-key="ip-pinned-title" tabindex="-1">'+(objectiveActive()&&different?"Draft attachment":"Pinned observation")+'</h3>'+tag("Design fixture","file","available")+'</header>'+
    '<div class="ip-reading"><strong>'+reading+'</strong><span>'+esc(ipContextLabel(query))+'</span>'+timeline+'</div>'+
    facts(evidence)+
    '<div class="ip-rail-actions">'+ibB("View evidence","file","expanded-evidence")+(operation?"":ibB("Open in workbench","arrow","expanded-open"))+'</div>'+
    (different?'<div class="ip-rail-context"><small>'+(replayActive()?"Replay reading":objectiveActive()?"Room observation":operation?"Selected receipt":"Workbench selection")+' · '+esc(ipContextLabel(current))+'</small>'+(objectiveActive()?ibB(replayActive()?"View replay evidence":"View room evidence","file","expanded-room-evidence"):"")+ibB(replayActive()?"Attach replay reading":objectiveActive()?"Attach room observation":operation?"Use selected receipt":"Use workbench selection","branch","expanded-attach")+'</div>':"")+'</aside>';
}
function ipPlanPanel(state,query){
  const plan=state.investigationPlan;
  if(!plan||!ipValid(plan.query))return '<section class="ip-workspace-task"><h3>Investigation plan</h3><p>Draft a read-only plan tied to the pinned observation.</p>'+ibB("Create draft","plus","expanded-plan-create")+'</section>';
  return '<section class="ip-workspace-task"><h3>Investigation plan</h3><div class="ip-task-badges">'+tag("Read-only investigation","lock","available")+tag(plan.saved?"Local draft · revision "+plan.revision:"Unsaved local draft","file")+'</div>'+
    facts([["Exact target",esc([plan.query.app,plan.query.scope,plan.query.env,plan.query.resource].join(" / "))],["Observation",esc(ipContextLabel(plan.query))],["Authority","Review sample evidence and record findings"],["Runtime","No dispatch or provider action"]])+
    '<label class="tmeta" for="ip-plan-steps">Investigation steps</label><textarea id="ip-plan-steps" data-key="ip-plan-steps" maxlength="600" class="field">'+esc(plan.steps)+'</textarea>'+
    '<div class="toolrow">'+ibB("Save draft","check","expanded-plan-save")+ibB("Discard draft","close","expanded-plan-discard")+ibB("View plan evidence","file","expanded-plan-evidence")+(ipOperations()?"":objectivePlanAction(plan))+'</div>'+
    '<p class="tmeta">Operational changes require a separately reviewed plan and explicit authority.</p></section>';
}
function ipWorkspacePanel(state,query){
  const view=state.view;
  if(view==="conversation")return ipText();
  if(view==="evidence"){
    const exact=ipValid(state.expandedReceipt)?state.expandedReceipt:query;
    const fromPlan=state.expandedReceiptFrom==="plan";
    const fromRoom=state.expandedReceiptReturn==="ib-expanded-room-evidence";
    return '<section class="ip-workspace-task"><h3 data-key="ip-expanded-evidence-title" tabindex="-1">'+(fromPlan?"Plan evidence":fromRoom?(replayActive()?"Replay reading evidence":"Room observation evidence"):state.expandedReceipt?"Reply evidence":"Pinned observation evidence")+'</h3>'+facts(ipSnapshot(exact).map(([label,value])=>[label,esc(value)]))+
      '<div class="toolrow">'+ibB(fromPlan?"Back to plan":"Back to conversation","arrow","expanded-thread")+(ipOperations()?"":ibB("Open this observation","pulse","expanded-open-receipt"))+'</div></section>';
  }
  if(view==="files")return '<section class="ip-workspace-task"><h3>Attachments</h3>'+facts([["Attached context",esc(ipContextLabel(query))],["Source",esc(ipSnapshot(query)[0][1])],["File uploads","Unavailable in this preview"],["Screen capture","Off"]])+
    button("Preview screen-sharing consent","lock","comm-privacy",{key:"comm-privacy",pressed:state.privacy})+
    (state.privacy?'<div class="evidence"><strong>Share your screen?</strong><p>This design reference uses structured data and keeps capture off.</p>'+button("Keep structured context","arrow","comm-privacy",{key:"comm-keep-context"})+'</div>':"")+'</section>';
  if(view==="plan")return ipPlanPanel(state,query);
  if(view==="artifacts")return '<section class="ip-workspace-task"><h3>Investigation evidence</h3>'+facts([["Local reference",esc(ipContextLabel(query))],["Execution artifacts","None generated"]])+ibB("View evidence","file","expanded-evidence")+'</section>';
  return '<section class="ip-workspace-task"><h3>Investigation briefing</h3><p>'+esc(ipAnswer("explain",query))+'</p>'+ibB("View evidence","file","expanded-evidence")+'</section>';
}
function ipExpandedWorkspace(state){
  const query=ipPinnedObservation(state);
  return '<div class="ip-expanded"><div class="ip-expanded-scope">'+tag(esc("PAIGE Cloud / "+convoScope()),"lock","available")+'</div>'+
    '<div class="ip-expanded-nav">'+commSegments(commViews,"comm-view",state.view,"Conversation workspace sections")+'</div>'+
    '<div class="ip-expanded-grid"><div class="ip-expanded-content" aria-label="'+esc(commViews.find(([view])=>view===state.view)?.[1]||"Conversation")+'">'+ipWorkspacePanel(state,query)+'</div>'+ipObservationRail(state,query)+'</div></div>';
}
function ipRestoreExpansion(focus="comm-layout-menu"){
  const state=comm();
  state.layout=state.expandedFrom||"auto";
  state.view="conversation";state.menu=false;
  state.expandedObservation=null;state.expandedReceipt=null;state.expandedReceiptReturn="";state.expandedReceiptFrom="";
  if(objectiveActive()){
    scope.side="inspector";clearCommModal();render(replayActive()?"paige":studioActive()?"ib-studio-chat":"ib-room-chat");return;
  }
  showComm(null,focus);
}
function ipExpandedAction(action,key){
  if(!ipExpandedOpen())return false;
  const state=comm(),query=ipPinnedObservation(state);
  switch(action){
    case "ib-expanded-back":ipRestoreExpansion();announce(guidedActive()?"Guide restored.":replayActive()?"Time Travel restored.":studioActive()?"Intelligence Studio restored.":objectiveActive()?"Objective Room restored.":"Workstation restored.");return true;
    case "ib-expanded-close":
      state.layout=state.expandedFrom||"auto";state.view="conversation";
      state.expandedObservation=null;state.expandedReceipt=null;state.expandedReceiptReturn="";state.expandedReceiptFrom="";
      closeComm("paige");return true;
    case "ib-expanded-evidence":
      state.expandedReceipt=null;state.expandedReceiptReturn="";state.expandedReceiptFrom="";
      state.view="evidence";key="ip-expanded-evidence-title";break;
    case "ib-expanded-room-evidence": {
      const room=objectiveActive()?objectiveRecord():null;
      if(!room)return true;
      state.expandedReceipt=ipContext();state.expandedReceiptFrom="conversation";state.expandedReceiptReturn=key;
      state.view="evidence";key="ip-expanded-evidence-title";break;
    }
    case "ib-expanded-thread":
      key=state.expandedReceiptReturn||"comm-view-conversation";
      state.view=state.expandedReceiptFrom||"conversation";
      state.expandedReceipt=null;state.expandedReceiptReturn="";state.expandedReceiptFrom="";break;
    case "ib-expanded-attach":
      state.expandedObservation=ipContext();
      if(scope.draft[convoKey()]?.trim())state.attached=state.expandedObservation;
      key="ip-pinned-title";announce(replayActive()?"Replay reading attached.":"Workbench observation attached.");break;
    case "ib-expanded-open":
    case "ib-expanded-open-receipt":
      ipReplay(action==="ib-expanded-open-receipt"&&ipValid(state.expandedReceipt)?state.expandedReceipt:query,"paige");
      return true;
    case "ib-expanded-plan-create":
      state.investigationPlan={query,table:ib.table,steps:"Review the pinned source and freshness.\nCheck a second source for corroboration.\nRecord missing evidence and report the finding.",saved:false,revision:0};
      key="ip-plan-steps";break;
    case "ib-expanded-plan-save":{
      const plan=state.investigationPlan;
      if(plan?.steps.trim()){
        if(!plan.saved)plan.revision+=1;
        plan.saved=true;announce("Local investigation draft saved.");
      }
      else {key="ip-plan-steps";announce("Enter investigation steps before saving.");}
      break;
    }
    case "ib-expanded-plan-evidence":{
      const plan=state.investigationPlan;
      if(!plan||!ipValid(plan.query))return true;
      state.expandedReceipt=plan.query;state.expandedReceiptFrom="plan";state.expandedReceiptReturn=key;
      state.view="evidence";key="ip-expanded-evidence-title";break;
    }
    case "ib-expanded-plan-discard":
      state.investigationPlan=null;key="ib-expanded-plan-create";announce("Local investigation draft discarded.");break;
    default:return false;
  }
  showComm(null,key);
  return true;
}

const objectiveRooms=new Map();
const objectiveActive=()=>scope.page==="intelligence"&&ib.room;
const objectiveRecord=()=>{
  const record=objectiveRooms.get(ipKey());
  return ipValid(record?.query)?record:null;
};
function revokeObjectiveScope(){
  for(const [key,record] of objectiveRooms){
    if(record.query.scope===ipScope())objectiveRooms.delete(key);
  }
}
const objectiveTitle=query=>query.event?"Investigate "+query.event.title:
  query.sample===null?"Investigate missing telemetry":query.sample>180?"Investigate the latency spike":"Review the latency observation";
function objectiveRoute(open,studio=false,replay="",replace=false){
  ib.opsView="";
  ib.room=open;ib.studio=open&&studio;ib.replayView=ib.studio?replay:"";ib.shareView="";
  history[replace?"replaceState":"pushState"](null,"",ibUrl()+(open?"/objective-room":"")+(ib.studio?"/studio":"")+(ib.replayView?"/"+ib.replayView:""));
}
function objectiveOpen(save){
  const state=comm(),plan=state.investigationPlan,existing=objectiveRecord();
  if(save){
    if(!plan?.saved||!ipValid(plan.query))return;
    const next=Object.freeze({revision:plan.revision,query:plan.query,steps:plan.steps,table:plan.table});
    if(existing)carrySharedSnapshot(existing,next);
    objectiveRooms.set(ipKey(),next);
  }else if(!existing)return;
  if(ipExpandedOpen()){
    state.layout=state.expandedFrom||"auto";state.view="conversation";state.menu=false;
    state.expandedObservation=null;state.expandedReceipt=null;
  }
  clearCommModal();scope.side="inspector";
  objectiveRoute(true);
  render();document.getElementById("workspace-title").focus();
}
function objectivePlanAction(plan){
  if(!plan.saved)return "";
  const record=objectiveRecord();
  const same=record?.query===plan.query&&record.revision===plan.revision&&record.steps===plan.steps;
  return same?ibB("Open Objective Room","box","room-open"):
    ibB(record?"Update Objective Room":"Save to Objective Room","box","room-save","",{cl:"btn primary"});
}
function objectiveReadings(query){
  const node=ibNodes.find(item=>item.id===query.resource);
  const rows=ibSamples(node,query.window,query.env,true);
  return '<div class="ib-table-wrap"><table class="ib-table"><caption class="sr">'+esc(query.name)+' p95 latency readings · 5-minute buckets</caption><thead><tr><th scope="col">UTC</th><th scope="col">p95</th><th scope="col">Freshness</th></tr></thead><tbody>'+
    rows.map(p=>'<tr'+(p.i===query.point?' class="objective-reading-selected"':'')+'><th scope="row">'+ibTime(p.i)+(p.i===query.point?' · pinned':'')+'</th><td>'+(p.value===null?"Unavailable":p.value+" ms")+'</td><td>'+p.state+'</td></tr>').join("")+'</tbody></table></div>';
}
function objectiveChart(record){
  const q=record.query;
  const label=q.event?"Pinned event":"Pinned observation";
  const reading=q.event?esc(q.event.status||q.event.state):q.sample===null?"Unavailable":q.sample+' <small>'+esc(q.unit+' p95')+'</small>';
  const argument=q.event?[]:[q.name,ibTime(q.point)+" UTC",q.date];
  return '<section class="objective-source" aria-labelledby="objective-source-title">'+
    '<header><div><h3 id="objective-source-title">'+label+'</h3><p>'+esc(q.event?ipContextLabel(q):argument.join(" · "))+'</p></div>'+
    ibB("Source receipt","file","room-source")+'</header>'+
    '<div class="objective-reading"><strong>'+reading+'</strong>'+saBadge(q.event?"Recorded event":q.freshness,q.sample===null?"unknown":"available","clock")+'</div>'+
    (q.event?'<p class="objective-event-text">'+esc(q.event.detail||q.event.requires||"No supporting receipt in this fixture.")+'</p>':
      '<div class="objective-chart"><canvas id="objective-latency" aria-hidden="true"></canvas></div><div class="objective-chart-key"><span><i></i> Latency · '+esc(ibWindowText(q.window))+'</span><span class="attention">– – 180 ms threshold</span>'+ibB("Readings","list","room-readings")+'</div>')+
    '</section>';
}
function objectiveRoom(){
  const record=objectiveRecord();
  const back=ibB("Back to Intelligence","arrow","room-back");
  if(!record)return heading("Objective Room",false,back)+
    '<section class="ib-panel objective-empty"><h2>No saved objective</h2><p>Save an investigation plan from PAIGE Chat to open a room in this environment. Rooms in this prototype clear on reload.</p></section>';
  const {query:q}=record;
  const turns=(comm().turns||[]).filter(turn=>ipValid(turn.query)&&ipSame(turn.query,q));
  const latest=turns.at(-1);
  return heading("Objective Room",false,ibB("Collaborate","org","shared-collaboration")+ibB("Open Studio","grid","studio-open")+back)+
    '<section class="objective-board" aria-labelledby="objective-title"><header class="objective-summary"><div><div class="objective-scope">'+icon("lock")+' '+esc([scopeName(),"Release Console",ibEnvLabel(q.env),q.name].join(" / "))+'</div><h2 id="objective-title">'+esc(objectiveTitle(q))+'</h2></div><div class="objective-badges">'+tag("Saved plan · r"+record.revision,"file","available")+tag("Design fixture · until reload","lock")+'</div></header>'+
    '<div class="objective-grid">'+objectiveChart(record)+
    '<section class="objective-plan" aria-labelledby="objective-plan-title"><header><div><h3 id="objective-plan-title">Investigation plan</h3><p>Read-only · Revision '+record.revision+'</p></div></header><ol>'+record.steps.split(/\n+/).filter(line=>line.trim()).map(line=>'<li>'+esc(line.trim())+'</li>').join("")+'</ol>'+
    '<div class="objective-gap">'+icon("info")+'<div><strong>Corroboration missing</strong><p>'+(q.event?"Independent evidence of cause and impact is unavailable in this sample.":"Queue and server traces are unavailable in this sample. Cause remains unverified.")+'</p></div></div>'+
    (latest?'<div class="objective-reply"><h3>'+icon("paige")+' PAIGE’s latest reply</h3><p>'+esc(latest.answer)+'</p></div>':"")+'</section></div>'+
    '<footer class="objective-trail"><div><span>Conversation</span><strong>'+turns.length+' pinned '+(turns.length===1?"reply":"replies")+'</strong></div><div><span>Authority</span><strong>Read-only review</strong></div><div><span>Execution</span><strong>No operation started</strong></div><div class="toolrow">'+
    ibB("Replay observation","pulse","room-replay")+ibB("Resume Chat","paige","room-chat","",{cl:"btn presence-btn"})+'</div></footer></section>';
}
function objectiveAction(action,key){
  if(action==="ib-room-open"||action==="ib-room-save"){
    objectiveOpen(action==="ib-room-save");return true;
  }
  if(!objectiveActive())return false;
  if(action==="ib-room-back"){
    objectiveRoute(false);render();document.getElementById("workspace-title").focus();return true;
  }
  const record=objectiveRecord();
  if(!record)return true;
  const query=record.query;
  switch(action){
    case "ib-room-source":
      showDialog("Pinned source receipt",'<div class="ib-dialog">'+facts(ipSnapshot(query).map(([k,v])=>[k,esc(v)]))+'</div>',key,"#dialog-title");return true;
    case "ib-room-readings":
      if(!query.event)showDialog("Pinned observation readings",objectiveReadings(query),key,"#dialog-title");return true;
    case "ib-room-replay":
      ib.table=record.table;ipReplay(query,key);return true;
    case "ib-room-chat": {
      const state=comm();
      scope.side="paige";state.layout="expand";state.view="conversation";state.expandedFrom="auto";
      const attached=scope.draft[convoKey()]?.trim()&&ipValid(state.attached)?state.attached:null;
      state.expandedObservation=attached||ipContext();state.expandedReceipt=null;state.expandedReceiptFrom="";state.expandedReceiptReturn="";
      showComm(key,"ip-expanded-title");return true;
    }
    default:return false;
  }
}

const studioPreferences=new WeakMap();
const studioActive=()=>objectiveActive()&&ib.studio;
function studioPreference(record){
  if(!studioPreferences.has(record))studioPreferences.set(record,{lens:"engineering",chart:"buckets",order:{engineering:"plot",executive:"evidence"}});
  return studioPreferences.get(record);
}
const studioLenses=[["engineering","Engineering"],["executive","Executive"]];
const studioOrders=[["plot","Chart first"],["evidence","Evidence first"]];
function studioChoices(label,items,action,selected){
  return '<div class="studio-choice"><span>'+label+'</span>'+ibTabs(items,action,selected,label)+'</div>';
}
function studioAnalysis(q){
  if(q.event)return {primary:q.event.status||q.event.state,summary:q.event.detail||q.event.requires,
    coverage:"Event receipt only",gaps:"No independent cause or impact evidence",state:"Recorded event",value:q.event.status||q.event.state};
  const node=ibNodes.find(item=>item.id===q.resource);
  const samples=ibSamples(node,q.window,q.env,true);
  const missing=samples.filter(row=>row.value===null);
  const gap=missing.length?missing.map(row=>ibTime(row.i)+" UTC").join(", "):"None in this window";
  const delta=q.sample===null?null:q.sample-180;
  const delayed=q.freshness==="Delayed",stale=q.freshness==="Stale";
  const threshold=delta>0?delta+" ms above the review threshold.":delta===0?"At the 180 ms review threshold.":Math.abs(delta)+" ms below the review threshold.";
  const history=delayed?" This reading arrived late. The threshold comparison applies to the historical bucket.":
    stale?" No follow-up receipt is available. The threshold comparison reflects the last available reading.":"";
  return {primary:delta===null?"Reading unavailable":stale?"Stale reading":delayed?"Delayed reading":delta>0?"Above review threshold":"Within review threshold",
    summary:delta===null?"The selected bucket is missing. The chart leaves a gap, so it provides no value for this reading.":
      q.sample+" ms p95 at "+ibTime(q.point)+" UTC. "+threshold+history,
    coverage:(samples.length-missing.length)+" of "+samples.length+" buckets with a value",
    gaps:gap,state:q.freshness,value:q.sample===null?"Unavailable":q.sample+" ms p95",
    tone:delta===null||stale||delayed?"unknown":delta>0?"blocked":"available"};
}
function studioPlot(q,analysis,prefs){
  const buckets=prefs.chart==="buckets";
  return '<section class="studio-plot" aria-labelledby="studio-plot-title"><header><div><h2 id="studio-plot-title">'+esc(q.event?"Event evidence":q.name+" latency")+'</h2><p>'+esc(q.event?ipContextLabel(q):"p95 · milliseconds · 5-minute buckets")+'</p></div>'+
    '<div class="toolrow">'+(q.event?"":ibB(buckets?"Line chart":"Bucket chart","pulse","studio-chart","",{title:buckets?"Switch to line chart":"Switch to bucket chart"}))+ibB("Source receipt","file","studio-source")+(q.event?"":ibB("Readings","list","studio-readings"))+'</div></header>'+
    '<div class="studio-measure"><strong>'+esc(analysis.value)+'</strong>'+saBadge(esc(analysis.state),analysis.tone||"available","clock")+
    (q.event?"":'<span>'+esc(q.date+" · "+ibTime(q.point)+" UTC")+'</span>')+'</div>'+
    (q.event?'<p class="studio-note">'+esc(analysis.summary)+'</p>':
      '<div class="studio-canvas"><canvas id="objective-latency" data-chart-type="'+prefs.chart+'" aria-hidden="true"></canvas></div><div class="studio-legend"><span class="studio-legend-series"><i></i>'+esc(ibEnvLabel(q.env))+'</span><span class="attention">– – 180 ms threshold</span><span>'+(buckets?'<b class="studio-gap-mark">×</b> ':"Gap · ")+'Missing: '+esc(analysis.gaps)+'</span><span class="studio-freshness-key">◇ Delayed · □ Stale</span><span>'+esc(ibWindowText(q.window))+'</span></div>')+'</section>';
}
function studioBrief(q,analysis,lens){
  const executive=lens==="executive";
  const coverage=q.event?[
    ["Recorded source",ipSnapshot(q)[0][1],"file"],
    ["Independent evidence",analysis.gaps,"info"]
  ]:[
    ["Telemetry coverage",analysis.coverage,"pulse"],
    ["Missing buckets",analysis.gaps,"clock"],
    ["Cause and impact","Queue and server traces unavailable","info"]
  ];
  return '<section class="studio-brief" aria-labelledby="studio-brief-title"><header><div><h2 id="studio-brief-title">'+(executive?"Executive brief":"Engineering evidence")+'</h2><p>'+esc(q.name+" · "+ibEnvLabel(q.env))+'</p></div></header>'+
    '<strong class="studio-assessment">'+esc(analysis.primary)+'</strong><p>'+esc(analysis.summary)+'</p>'+
    (executive?'<p class="studio-next"><b>Next check</b><span>Collect corroborating evidence before assigning a cause or proposing an operational change.</span></p>':"")+
    '<dl class="studio-coverage">'+coverage.map(([label,value,glyph])=>'<div>'+icon(glyph)+'<dt>'+esc(label)+'</dt><dd>'+esc(value)+'</dd></div>').join("")+'</dl>'+
    ibB("Discuss with PAIGE","paige","studio-chat","",{cl:"btn presence-btn"})+'</section>';
}
function studioPage(){
  const record=objectiveRecord();
  const back=ibB("Back to Objective Room","arrow","studio-back");
  if(!record)return heading("Intelligence Studio",false,back)+'<section class="ib-panel objective-empty"><h2>No saved investigation</h2><p>Open Studio from a saved Objective Room in this environment. Rooms in this prototype clear on reload.</p></section>';
  const q=record.query,prefs=studioPreference(record),analysis=studioAnalysis(q),order=prefs.order[prefs.lens];
  const plot=studioPlot(q,analysis,prefs),brief=studioBrief(q,analysis,prefs.lens);
  return heading("Intelligence Studio",false,(q.event?"":ibB("Time Travel","clock","replay-open"))+back)+
    '<section class="studio-board" aria-label="Scoped investigation studio"><header class="studio-top"><div class="studio-scope"><span>'+icon("lock")+' '+esc([scopeName(),"Release Console",ibEnvLabel(q.env),q.name].join(" / "))+'</span>'+
    '<div class="studio-tags">'+tag("Plan r"+record.revision,"file")+tag("Read-only design fixture","lock","available")+'</div></div>'+
    '<div class="studio-controls">'+studioChoices("Lens",studioLenses,"studio-lens",prefs.lens)+studioChoices("Layout",studioOrders,"studio-order",order)+'</div></header>'+
    '<div class="studio-composition '+(order==="evidence"?"studio-evidence-first":"")+'">'+(order==="evidence"?brief+plot:plot+brief)+'</div></section>';
}
function studioAction(action,value,key){
  if(action==="ib-studio-back"){
    if(!studioActive())return false;
    scope.side="inspector";objectiveRoute(true);
    render("ib-studio-open");
    if(!objectiveRecord())document.getElementById("workspace-title").focus();
    return true;
  }
  const record=objectiveActive()?objectiveRecord():null;
  if(!record)return true;
  if(action==="ib-studio-open"){
    objectiveRoute(true,true);render();document.getElementById("workspace-title").focus();return true;
  }
  if(!studioActive())return true;
  if(action==="ib-studio-source")return objectiveAction("ib-room-source",key);
  if(action==="ib-studio-readings")return objectiveAction("ib-room-readings",key);
  if(action==="ib-studio-chat")return objectiveAction("ib-room-chat",key);
  const prefs=studioPreference(record);
  if(action==="ib-studio-chart"&&!record.query.event)prefs.chart=prefs.chart==="buckets"?"line":"buckets";
  else if(action==="ib-studio-lens"&&studioLenses.some(([id])=>id===value))prefs.lens=value;
  else if(action==="ib-studio-order"&&studioOrders.some(([id])=>id===value))prefs.order[prefs.lens]=value;
  else return false;
  render(key);return true;
}

function studioDrawBuckets(ctx,points,selected,x,y,colors){
  const width=Math.min(20,(x(points[1].i)-x(points[0].i))*.54);
  const bottom=y(0);
  ctx.save();
  ctx.strokeStyle=colors.gold;ctx.globalAlpha=.64;ctx.lineWidth=1;
  ctx.beginPath();ctx.moveTo(x(selected.i),14);ctx.lineTo(x(selected.i),bottom);ctx.stroke();
  ctx.textAlign="center";ctx.font="15px Instrument, system-ui";
  for(const point of points){
    const center=x(point.i),active=point.i===selected.i;
    if(point.value===null){
      ctx.globalAlpha=1;ctx.fillStyle=active?colors.gold:colors.muted;
      ctx.fillText("×",center,bottom-8);
      continue;
    }
    const top=y(point.value),ink=active?colors.gold:colors.blue;
    const gradient=ctx.createLinearGradient(0,top,0,bottom);
    gradient.addColorStop(0,ink+(active?"dd":"a8"));
    gradient.addColorStop(1,ink+(active?"65":"38"));
    ctx.globalAlpha=1;ctx.fillStyle=gradient;
    ctx.fillRect(center-width/2,top,width,bottom-top);
    ctx.fillStyle=ink;ctx.fillRect(center-width/2,top,width,active?3:1.4);
    if(active){
      ctx.strokeStyle=ink;ctx.lineWidth=1;
      ctx.strokeRect(center-width/2,top,width,bottom-top);
    }
    if(point.state==="Delayed"||point.state==="Stale"){
      ctx.save();ctx.translate(center,top-8);
      if(point.state==="Delayed")ctx.rotate(Math.PI/4);
      ctx.fillStyle=colors.field;ctx.strokeStyle=colors.orange;
      ctx.fillRect(-3,-3,6,6);ctx.strokeRect(-3,-3,6,6);ctx.restore();
    }
  }
  ctx.restore();
}

const replayPreferences=new WeakMap();
const replayActive=()=>studioActive()&&!!ib.replayView;
const guidedActive=()=>replayActive()&&ib.replayView==="guided-investigation";
function replayRecord(){
  const record=objectiveRecord();
  return record&&!record.query.event?record:null;
}
function replayState(record){
  if(!replayPreferences.has(record))replayPreferences.set(record,{point:record.query.point,step:0,skipped:new Set()});
  return replayPreferences.get(record);
}
const replaySteps=["Pinned reading","Coverage","Source receipt"];
const replayMinute=time=>Number(time.slice(0,2))*60+Number(time.slice(3,5));
function replaySamples(q){
  return ibSamples(ibNodes.find(node=>node.id===q.resource),q.window,q.env,true);
}
function replayMissing(q){
  return replaySamples(q).find(sample=>sample.value===null);
}
function replayQuery(record){
  const q=record.query,state=replayState(record);
  const point=guidedActive()?(state.step===1?replayMissing(q)?.i??q.point:q.point):state.point;
  const sample=replaySamples(q).find(entry=>entry.i===point);
  return {...q,point,sample:sample.value,freshness:sample.state};
}
function replayScope(record){
  const q=record.query;
  return '<div class="replay-scope"><span>'+icon("lock")+' '+esc([scopeName(),"Release Console",ibEnvLabel(q.env),q.name].join(" / "))+'</span>'+
    '<div>'+tag("Historical fixture","clock","available")+tag("Plan r"+record.revision,"file")+'</div></div>';
}
function replayEvents(q){
  if(q.env!=="preview")return [];
  const [start,end]=ibWindow(q.window);
  return ibEvents.filter(event=>event.id===q.resource&&replayMinute(event.time)>=replayMinute(ibTime(start))&&replayMinute(event.time)<=replayMinute(ibTime(end)));
}
const replayLatest=q=>replayEvents(q).filter(event=>event.time<=ibTime(q.point)).at(-1);
function replayPosition(value,start,end){
  return ((value-start)/(end-start)*100).toFixed(2);
}
const replayLatencyMax=240;
const replayLatencyMarks=[240,180,120,60,0];
function replayLatencyPlot(q,samples,start,end){
  const grid=replayLatencyMarks.map(value=>'<div class="replay-gridline'+(value===180?' threshold':'')+'" style="--y:'+((1-value/replayLatencyMax)*100)+'%"><span>'+value+'</span></div>').join("");
  const marks=samples.map(({i,value,state})=>{
    const at=replayPosition(i,start,end),selected=i===q.point?' selected':'';
    const label=ibTime(i)+" UTC · "+(value===null?"Unavailable":value+" ms p95 · "+state);
    if(value===null)return '<span class="replay-sample gap'+selected+'" style="--at:'+at+'%" title="'+label+'">×</span>';
    const kind=state!=="Recorded"?state.toLowerCase():value>180?"high":"recorded";
    return '<span class="replay-stem '+kind+selected+'" data-value="'+value+'" style="--at:'+at+'%;--y:'+((1-value/replayLatencyMax)*100)+'%" title="'+label+'"><i class="replay-point"></i></span>';
  }).join("");
  return '<div class="replay-track replay-latency-plot" aria-hidden="true"><div class="replay-plot-domain">'+grid+marks+'</div></div>';
}
function replayLanes(q){
  const [start,end]=ibWindow(q.window),samples=replaySamples(q);
  const coverage=samples.map(({i,state})=>'<i class="replay-coverage '+state.toLowerCase()+'" style="--at:'+replayPosition(i,start,end)+'%">'+(state==="Missing"?"×":"")+'</i>').join("");
  const first=replayMinute(ibTime(start)),last=replayMinute(ibTime(end));
  const latest=replayLatest(q);
  const events=replayEvents(q).map(event=>'<span class="replay-operation '+(event.state==="Failed"?"failed":"")+(event===latest?" selected":"")+'" style="--at:'+replayPosition(replayMinute(event.time),first,last)+'%" title="'+esc(event.time+" UTC · "+event.state+" · "+event.title)+'"><i></i><small>'+esc(event.time)+'</small></span>').join("");
  return '<section class="replay-lanes" style="--slots:'+(end-start)+'" aria-label="Synchronized historical timeline"><div class="replay-traces">'+
    '<div class="replay-lane replay-plot-lane"><span>Latency <small>p95 · ms</small></span>'+replayLatencyPlot(q,samples,start,end)+'</div>'+
    '<div class="replay-lane"><span>Evidence <small>Freshness</small></span><div class="replay-track" aria-hidden="true">'+coverage+'</div></div>'+
    '<div class="replay-lane"><span>Operations <small>Exact event times</small></span><div class="replay-track" aria-hidden="true">'+events+'</div></div>'+
    '<div class="replay-cursor-line" aria-hidden="true"><i style="--at:'+replayPosition(q.point,start,end)+'%"></i></div></div>'+
    '<div class="replay-lane replay-axis"><span></span><div aria-hidden="true">'+[start,Math.round((start+end)/2),end].map(n=>'<span>'+ibTime(n)+'</span>').join("")+'</div></div>'+
    '<div class="replay-key"><span>● Recorded</span><span class="attention">▲ Above 180 ms</span><span>× Missing</span><span>◇ Delayed</span><span>□ Stale</span><span class="teal">◆ Operation event</span></div></section>';
}
function replayTravel(record){
  const q=replayQuery(record),[start,end]=ibWindow(q.window),event=replayLatest(q);
  return heading("Operational Time Travel",false,ibB("Guided investigation","paige","replay-guide","",{cl:"btn replay-entry"})+ibB("Back to Studio","arrow","replay-back","",{cl:"btn replay-entry"}))+
    '<section class="replay-board" aria-label="Operational Time Travel">'+replayScope(record)+
    '<div class="replay-controls"><div><h2>Recorded timeline</h2><p>'+esc(q.date+" · "+ibWindowText(q.window))+'</p></div><div class="replay-time-actions">'+
    ibB("Earlier","","replay-step","earlier",{disabled:q.point===start})+
    '<div class="replay-current"><span>Viewing at</span><b>'+ibTime(q.point)+' UTC</b></div>'+
    ibB("Later","","replay-step","later",{disabled:q.point===end})+'</div></div>'+
    '<div class="replay-scrub"><label for="replay-cursor">Historical cursor<span class="sr"> · UTC</span></label><input id="replay-cursor" data-key="replay-cursor" type="range" min="'+start+'" max="'+end+'" value="'+q.point+'" aria-valuetext="'+ibTime(q.point)+' UTC"></div>'+replayLanes(q)+
    '<div class="replay-readout"><section aria-labelledby="replay-sample-title"><div><h3 id="replay-sample-title">Selected bucket · '+ibTime(q.point)+' UTC</h3><p>'+esc(q.freshness==="Missing"?"No telemetry receipt for this bucket.":q.freshness+" · Five-minute telemetry bucket")+'</p></div><strong class="'+(q.sample===null?"muted":"gold")+'">'+(q.sample===null?"Unavailable":q.sample+" ms p95")+'</strong>'+ibB("Source receipt","file","replay-source")+'</section>'+
    '<section aria-labelledby="replay-operation-title"><div><h3 id="replay-operation-title">Latest operation event as of '+ibTime(q.point)+' UTC</h3><p>'+esc(event?event.time+" UTC · "+event.title:q.env==="preview"?"No matching earlier event in this window.":"Operation evidence unavailable in this environment’s fixture.")+'</p></div>'+
    (event?'<strong class="'+(event.state==="Failed"?"attention":"blue")+'">'+esc(event.state)+'</strong>'+ibB("Event receipt","file","replay-event"):"")+'</section></div></section>';
}
function guideNearbyReadings(q,values){
  const index=values.findIndex(item=>item.i===q.point);
  const start=Math.max(0,Math.min(index-1,values.length-3));
  const nearby=values.slice(start,start+3);
  return '<ol class="guide-objects" aria-label="Nearby five-minute readings">'+nearby.map(item=>{
    const selected=item.i===q.point,missing=item.value===null;
    return '<li class="guide-object'+(selected?" selected":"")+(missing?" missing":"")+'"'+(selected?' aria-current="true"':'')+'>'+
      '<span class="guide-object-time">'+ibTime(item.i)+' UTC</span>'+
      '<div class="guide-object-mark">'+(missing?'<span aria-hidden="true">×</span>':'<strong>'+item.value+'</strong><small>ms p95</small>')+'</div>'+
      '<span class="guide-object-state">'+(missing?"Unavailable":esc(item.state))+'</span></li>';
  }).join("")+'</ol>';
}
function replayGuide(record){
  const q=replayQuery(record),state=replayState(record),missing=replayMissing(record.query),final=state.step===replaySteps.length-1;
  const title=state.step===0?"Start with the saved reading":state.step===1?"Check evidence coverage":"Verify the reading’s source";
  const description=state.step===0?"Establish the exact resource, environment and UTC time before interpreting the signal.":
    state.step===1?(missing?"This window contains a missing five-minute bucket. Inspect the gap before drawing a conclusion about the trend.":"Every bucket in this window has a value. Review the source for delayed or stale readings."):"Open the same source receipt used in Time Travel to verify the observation and its freshness.";
  const values=replaySamples(q);
  const strip=values.map(p=>'<i'+(p.i===q.point?' class="guide-selected '+(p.value===null?"guide-missing":"")+'"':p.value===null?' class="guide-missing"':"")+' title="'+ibTime(p.i)+' UTC · '+(p.value===null?"Unavailable":p.value+" ms")+'">'+(p.value===null?"×":"")+'</i>').join("");
  return heading("Guided Investigation",false,ibB("Stop guide","close","replay-stop","",{cl:"btn replay-entry"}))+
    '<section class="replay-board guide-board" aria-label="Guided historical investigation">'+replayScope(record)+
    '<ol class="guide-progress" aria-label="Guide steps">'+replaySteps.map((label,index)=>'<li'+(index===state.step?' aria-current="step"':'')+'><span>'+(index+1)+'</span>'+label+(index!==state.step&&state.skipped.has(index)?'<small>Skipped</small>':"")+'</li>').join("")+'</ol>'+
    '<section class="guide-content" aria-labelledby="guide-step-title"><div class="guide-instruction"><h2 id="guide-step-title" data-key="guide-step-title" tabindex="-1">'+title+'</h2><p>'+description+'</p>'+ibB("Source receipt","file","replay-source")+'</div>'+
    '<div class="guide-reading"><span class="guide-reading-label">'+esc(q.name+" · Nearby readings")+'</span>'+guideNearbyReadings(q,values)+
    '<div class="guide-sample-strip" aria-hidden="true">'+strip+'</div><div class="guide-range"><span>'+ibTime(ibWindow(q.window)[0])+'</span><span>'+ibTime(ibWindow(q.window)[1])+' UTC</span></div></div></section>'+
    '<footer class="guide-footer"><span>Step '+(state.step+1)+' of '+replaySteps.length+'</span><div class="toolrow">'+
    ibB("Previous","chev","replay-guide-step","previous",{disabled:state.step===0})+
    (final?"":ibB("Skip step","","replay-guide-step","skip"))+
    ibB(final?"Finish guide":"Next step","arrow","replay-guide-step","next",{cl:"btn primary"})+'</div></footer></section>';
}
function replayPage(){
  const record=replayRecord();
  if(!record)return heading(guidedActive()?"Guided Investigation":"Operational Time Travel",false,ibB("Back to Studio","arrow","replay-back"))+
    '<section class="ib-panel objective-empty"><h2>No saved latency investigation</h2><p>Open Time Travel from a latency investigation in Intelligence Studio.</p></section>';
  return guidedActive()?replayGuide(record):replayTravel(record);
}
function replayTravelPoint(value,key){
  const record=replayRecord();
  if(!record||guidedActive())return;
  const [start,end]=ibWindow(record.query.window),state=replayState(record);
  state.point=Math.max(start,Math.min(end,value));
  render(key);
  if(!document.activeElement.dataset.key)focusKey("replay-cursor");
}
function replayAction(action,value,key){
  if(action==="ib-replay-back"){
    if(!replayActive())return false;
    scope.side="inspector";objectiveRoute(true,true);render("ib-replay-open");
    if(!replayRecord())document.getElementById("workspace-title").focus();
    return true;
  }
  const record=studioActive()?replayRecord():null;
  if(!record)return true;
  const state=replayState(record);
  if(action==="ib-replay-open"){
    objectiveRoute(true,true,"time-travel");render();document.getElementById("workspace-title").focus();return true;
  }
  if(!replayActive())return true;
  const q=replayQuery(record);
  switch(action){
    case "ib-replay-step":replayTravelPoint(state.point+(value==="later"?1:-1),key);return true;
    case "ib-replay-source":
      showDialog("Historical observation receipt",'<div class="ib-dialog">'+facts(ipSnapshot(q).map(([label,detail])=>[label,esc(detail)]))+'</div>',key,"#dialog-title");
      return true;
    case "ib-replay-event":{
      const event=replayLatest(q);
      if(!event)return true;
      const rows=[["Source","Recorded operation fixture · agents-"+(ibEvents.indexOf(event)+1)],["Target",[q.scope,q.app,q.env,q.resource].join(" / ")],["Event",event.title],["Event time",q.date+" · "+event.time+" UTC"],["Status",event.state],["Evidence",event.requires]];
      showDialog("Historical operation receipt",'<div class="ib-dialog">'+facts(rows.map(([label,detail])=>[label,esc(detail)]))+'</div>',key,"#dialog-title");
      return true;
    }
    case "ib-replay-guide":
      state.step=0;state.skipped.clear();objectiveRoute(true,true,"guided-investigation");render("guide-step-title");return true;
    case "ib-replay-stop":
      state.step=0;state.skipped.clear();
      objectiveRoute(true,true,"time-travel",true);render("ib-replay-guide");return true;
    case "ib-replay-guide-step":
      if(!guidedActive())return true;
      if(value!=="previous"&&state.step===replaySteps.length-1)return replayAction("ib-replay-stop","","");
      if(value==="skip")state.skipped.add(state.step);
      else if(value==="next")state.skipped.delete(state.step);
      state.step=Math.max(0,state.step+(value==="previous"?-1:1));render("guide-step-title");return true;
    default:return false;
  }
}
document.addEventListener("change",e=>{
  if(e.target.id==="replay-cursor"&&replayActive()&&!protect())replayTravelPoint(Number(e.target.value),"replay-cursor");
});
document.addEventListener("keydown",e=>{
  if(e.key==="Escape"&&guidedActive()&&!protect()&&!modal.open){
    e.preventDefault();replayAction("ib-replay-stop","","");
  }
});

const collaborationStates=new WeakMap();
let sharedPreviewHash="";
const sharedPreviewActive=()=>!!sharedPreviewHash;
const sharedPreviewActions=new Set(["ib-shared-role","ib-shared-viewer","ib-shared-exit-preview","ib-shared-room-source","ib-shared-snapshot-source","close"]);
function markSharedPreview(active){sharedPreviewHash=active?location.hash:"";}
function retainSharedPreview(){
  if(sharedPreviewActive()&&!protect()&&objectiveRecord()&&location.hash!==sharedPreviewHash)history.replaceState(null,"",sharedPreviewHash);
}
const collaborationActive=()=>objectiveActive()&&!!ib.shareView;
const snapshotActive=()=>collaborationActive()&&ib.shareView==="snapshot";
const collabRoles=[["owner","Owner"],["analyst","Analyst"],["reader","Reader"]];
const snapshotViewers=[["authorized","Authorized reader"],["outside","Outside workspace"],["expired","After expiry"]];
function sharedReview(record){
  if(!collaborationStates.has(record))collaborationStates.set(record,{
    role:"owner",analystRevoked:false,revision:record.revision,note:record.steps,
    proposal:"Review the telemetry receipt and preserve the missing interval.\nRequest a second source before drawing a conclusion about the cause.",
    resolution:"pending",snapshot:null,viewer:"authorized",recipientPreview:false
  });
  return collaborationStates.get(record);
}
function carrySharedSnapshot(previous,next){
  const prior=collaborationStates.get(previous);
  if(!prior)return;
  const state=sharedReview(next);
  state.snapshot=prior.snapshot;state.analystRevoked=prior.analystRevoked;
}
function collaborationRoute(view){
  scope.side="inspector";ib.room=true;ib.studio=false;ib.replayView="";ib.shareView=view;
  history.pushState(null,"",ibUrl()+"/objective-room/"+view);
}
function reviewScope(query,badge){
  return '<div class="shared-scope"><span>'+icon("lock")+' '+esc([scopeName(),"Release Console",ibEnvLabel(query.env),query.name].join(" / "))+'</span>'+
    '<div>'+tag(esc(badge),"file","available")+tag("Design fixture","lock")+'</div></div>';
}
function sharedAccessControls(label,items,action,current){
  return '<div class="shared-access"><span>'+label+'</span>'+ibTabs(items,action,current,label)+'</div>';
}
function collaborationFork(record,state){
  const pending=state.resolution==="pending";
  const current=state.revision===record.revision?"Owner’s saved draft":"Reconciled draft";
  return '<div class="shared-fork" aria-label="Current and proposed note revisions">'+
    '<section class="shared-base" aria-labelledby="shared-base-title"><div class="shared-revision-mark"><span>r'+record.revision+'</span></div>'+
    '<h3 id="shared-base-title">Base revision</h3><small>'+esc(ipContextLabel(record.query))+'</small></section>'+
    '<div class="shared-branches"><section class="shared-branch current"><div class="shared-branch-meta">'+tag("Current · r"+state.revision,"file","available")+'<h3>'+current+'</h3></div><div class="shared-note">'+esc(state.note)+'</div></section>'+
    '<section class="shared-branch '+(pending&&!state.analystRevoked?"proposed":"")+'"><div class="shared-branch-meta">'+tag(state.analystRevoked?"Access revoked":pending?"Proposed edit":state.resolution==="applied"?"Adopted":"Dismissed",state.analystRevoked?"lock":"branch")+'<h3>Evidence analyst</h3></div>'+
    '<div class="shared-note">'+(state.analystRevoked?"The sample analyst’s draft is unavailable after revocation.":esc(state.proposal))+'</div></section></div></div>';
}
function collaborationPage(record,state){
  const q=record.query,revoked=state.role==="analyst"&&state.analystRevoked;
  const owner=state.role==="owner",reader=state.role==="reader";
  const rights=revoked?"Access revoked":owner?"Can reconcile note edits":reader?"Can read saved evidence":"Can propose note edits";
  const content=revoked?'<section class="shared-denied" aria-label="Denied participant preview">'+icon("lock")+'<h2>Analyst access revoked</h2><p>This participant’s preview withholds the saved evidence and drafts.</p></section>':
    reader?'<section class="shared-reader"><h2>Saved evidence</h2><p>'+esc(ipContextLabel(q))+'</p>'+ibB("Source receipt","file","shared-room-source")+'</section>':
    collaborationFork(record,state);
  const tools=owner?
    (state.analystRevoked?"":ibB("Preview analyst revocation","lock","shared-revoke-analyst"))+
    (state.resolution==="pending"&&!state.analystRevoked?ibB("Keep current","","shared-resolve","keep")+ibB("Adopt analyst draft","check","shared-resolve","apply",{cl:"btn primary"}):""):"";
  return heading("Collaborative Investigation",false,(owner?ibB("Shareable Snapshot","file","shared-snapshot")+ibB("Back to Objective Room","arrow","shared-room"):ibB("Exit participant preview","arrow","shared-exit-preview")))+
    '<section class="shared-board" aria-label="Collaborative investigation preview">'+
    (revoked?'<div class="shared-scope">'+tag("Participant access preview","lock")+tag("Design fixture","file")+'</div>':reviewScope(q,"Saved plan · r"+record.revision))+
    '<div class="shared-toolbar">'+sharedAccessControls("Participant preview",owner?collabRoles:collabRoles.slice(1),"shared-role",state.role)+'<span class="shared-rights">'+icon(revoked?"lock":"check")+' '+rights+'</span></div>'+
    (!revoked&&!reader?'<div class="shared-fork-title"><div><h2>Note revision comparison</h2><p>Both notes started from the same saved plan.</p></div>'+tag(state.resolution==="pending"&&!state.analystRevoked?"Overlapping sample edit":"Current local draft · r"+state.revision,"branch")+'</div>':"")+
    content+
    (tools?'<footer class="shared-footer"><div class="toolrow">'+tools+'</div></footer>':"")+'</section>';
}
function snapshotAccess(state){
  if(!state.snapshot)return "empty";
  if(state.snapshot.revoked||state.role==="analyst"&&state.analystRevoked)return "revoked";
  if(state.viewer==="outside")return "restricted";
  if(state.viewer==="expired")return "expired";
  return "authorized";
}
const snapshotMessages={
  empty:["Create a sample snapshot","The snapshot freezes the current reading and its source for a read-only workspace audience."],
  restricted:["Access restricted","This recipient is outside the authorized workspace audience."],
  expired:["Snapshot expired","The snapshot’s access window has ended."],
  revoked:["Snapshot access revoked","The owner ended recipient access to this snapshot."]
};
function snapshotEvidence(snapshot){
  const q=snapshot.query,rows=ipSnapshot(q);
  const timestamp=q.event?(q.event.time?q.event.time+" UTC · Recorded event":"Fixed-window receipt · Event time unavailable"):ibTime(q.point)+" UTC · "+q.freshness;
  const series=q.event?[]:ibSamples(ibNodes.find(item=>item.id===q.resource),q.window,q.env,true);
  const missing=series.filter(item=>item.value===null).map(item=>ibTime(item.i)+" UTC");
  const coverage=series.length?'<div class="snapshot-coverage"><div><b>Five-minute sample coverage</b><span>'+(series.length-missing.length)+' of '+series.length+' with a reading'+(missing.length?' · Missing '+esc(missing.join(", ")):"")+'</span></div>'+
    '<div class="snapshot-strip" aria-hidden="true">'+series.map(item=>'<i class="'+(item.value===null?"gap ":"")+(item.i===q.point?"selected":"")+'" title="'+ibTime(item.i)+' UTC · '+(item.value===null?"Unavailable":item.value+" ms")+'">'+(item.value===null?"×":"")+'</i>').join("")+'</div>'+
    '<div class="snapshot-times"><span>'+ibTime(series[0].i)+' UTC</span><span>'+ibTime(series.at(-1).i)+' UTC</span></div></div>':"";
  const reading=q.event?q.event.state||q.event.status:q.sample===null?"Unavailable":q.sample;
  return '<section class="snapshot-paper" aria-labelledby="snapshot-paper-title"><div class="snapshot-reading"><div>'+tag("Frozen evidence","lock","available")+
    '<h2 id="snapshot-paper-title">'+esc(q.event?q.event.title:q.name+" latency")+'</h2><p>'+esc(q.date+" · "+timestamp)+'</p></div>'+
    '<div class="snapshot-figure"><strong>'+esc(String(reading))+'</strong>'+(!q.event&&q.sample!==null?'<span>ms p95</span>':'')+'</div></div>'+
    coverage+
    '<div class="snapshot-source"><span>'+icon("file")+' '+esc(rows[0][1])+'</span>'+ibB("Source receipt","file","shared-snapshot-source")+'</div></section>';
}
function snapshotPage(record,state){
  const access=snapshotAccess(state),authorized=access==="authorized",snapshot=state.snapshot;
  const buttons=state.role!=="owner"||state.recipientPreview||snapshot?.revoked?"":(!snapshot?
    ibB("Create sample snapshot","plus","shared-create","",{cl:"btn primary"}):ibB("Preview revocation","lock","shared-snapshot-revoke"));
  const content=authorized?
    '<div class="snapshot-composition">'+snapshotEvidence(snapshot)+
    '<aside class="snapshot-policy" aria-label="Snapshot policy"><span class="snapshot-seal">'+icon("lock")+'</span><h2>Read-only access</h2><dl>'+
    '<div><dt>Audience</dt><dd>Authorized workspace readers</dd></div><div><dt>Expiry</dt><dd>'+esc(snapshot.expiry)+'</dd></div>'+
    '<div><dt>Shared evidence</dt><dd>Pinned reading and source receipt</dd></div>'+
    '<div><dt>Redacted</dt><dd>Investigation notes, conversation, drafts</dd></div></dl></aside></div>':
    '<section class="shared-denied" aria-label="Snapshot access result">'+icon(access==="empty"?"file":"lock")+
    '<h2>'+snapshotMessages[access][0]+'</h2><p>'+snapshotMessages[access][1]+'</p></section>';
  return heading("Shareable Snapshot",false,state.recipientPreview?ibB("Exit recipient preview","arrow","shared-exit-preview"):ibB("Back to Collaboration","arrow","shared-collaboration"))+
    '<section class="shared-board" aria-label="Shareable snapshot preview">'+
    (authorized?reviewScope(snapshot.query,"Saved plan · r"+snapshot.revision):'<div class="shared-scope">'+tag("Snapshot access preview","lock")+tag("Design fixture","file")+'</div>')+
    '<div class="shared-toolbar">'+sharedAccessControls("Recipient preview",snapshotViewers,"shared-viewer",state.recipientPreview?state.viewer:"")+'<div class="toolrow">'+buttons+'</div></div>'+
    content+'</section>';
}
function sharedPage(){
  const record=objectiveRecord();
  if(!record)return heading(snapshotActive()?"Shareable Snapshot":"Collaborative Investigation",false,ibB("Back to Objective Room","arrow","shared-room"))+
    '<section class="ib-panel objective-empty"><h2>No saved investigation</h2><p>Open this preview from an authorized sample Objective Room.</p></section>';
  const state=sharedReview(record);
  return snapshotActive()?snapshotPage(record,state):collaborationPage(record,state);
}
function sharedReceipt(query,key){
  showDialog("Sample source receipt",'<div class="ib-dialog">'+facts(ipSnapshot(query).map(([label,value])=>[label,esc(value)]))+'</div>',key,"#dialog-title");
}
function sharedAction(action,value,key){
  if(sharedPreviewActive()&&["ib-shared-room","ib-shared-collaboration","ib-shared-snapshot"].includes(action))return true;
  if(action==="ib-shared-room"){
    if(!collaborationActive())return false;
    objectiveRoute(true);render("ib-shared-collaboration");
    if(!objectiveRecord())document.getElementById("workspace-title").focus();
    return true;
  }
  const record=objectiveRecord();
  if(!record)return true;
  if(action==="ib-shared-collaboration"||action==="ib-shared-snapshot"){
    const toSnapshot=action==="ib-shared-snapshot";
    if(toSnapshot&&sharedReview(record).role!=="owner")return true;
    const returning=snapshotActive()&&!toSnapshot;
    collaborationRoute(toSnapshot?"snapshot":"collaboration");
    render(returning?"ib-shared-snapshot":undefined);
    if(!returning||document.activeElement.dataset.key!=="ib-shared-snapshot")document.getElementById("workspace-title").focus();
    return true;
  }
  if(!collaborationActive())return false;
  const state=sharedReview(record);
  if(action==="ib-shared-exit-preview"){
    markSharedPreview(false);state.role="owner";state.recipientPreview=false;state.viewer="authorized";
    render(snapshotActive()?"ib-shared-viewer-authorized":"ib-shared-role-owner");return true;
  }
  if(snapshotActive()){
    switch(action){
      case "ib-shared-viewer":
        if(snapshotViewers.some(([name])=>name===value)){closeDialog();state.viewer=value;state.recipientPreview=true;markSharedPreview(true);}
        break;
      case "ib-shared-create": {
        if(state.role!=="owner"||state.snapshot||state.recipientPreview)return true;
        const query=record.query;
        state.snapshot={query,revision:record.revision,expiry:"30 Nov 2026 · 18:00 UTC",revoked:false};
        state.viewer="authorized";key="ib-shared-viewer-authorized";break;
      }
      case "ib-shared-snapshot-source":
        if(snapshotAccess(state)==="authorized")sharedReceipt(state.snapshot.query,key);
        return true;
      case "ib-shared-snapshot-revoke":
        if(state.role!=="owner"||state.recipientPreview)return true;
        closeDialog();
        if(state.snapshot)state.snapshot.revoked=true;
        key="ib-shared-viewer-authorized";break;
      default:return false;
    }
    render(key);return true;
  }
  switch(action){
    case "ib-shared-role":
      if(collabRoles.some(([name])=>name===value)&&!(value==="owner"&&sharedPreviewActive())){
        state.role=value;markSharedPreview(value!=="owner");
      }
      break;
    case "ib-shared-revoke-analyst":
      if(state.role!=="owner")return true;
      closeDialog();state.analystRevoked=true;state.role="analyst";markSharedPreview(true);key="ib-shared-role-analyst";break;
    case "ib-shared-resolve":
      if(state.role!=="owner"||state.analystRevoked||state.resolution!=="pending")return true;
      if(value==="apply"){state.revision+=1;state.note=state.proposal;state.resolution="applied";}
      if(value==="keep")state.resolution="kept";
      key="ib-shared-role-owner";break;
    case "ib-shared-room-source":
      if(state.role==="reader")sharedReceipt(record.query,key);
      return true;
    default:return false;
  }
  render(key);return true;
}

const opsViews={trace:"PAIGE Action Trace",notifications:"Notification Center"};
const opsActive=()=>scope.page==="intelligence"&&company()&&!protect()&&Object.hasOwn(opsViews,ib.opsView);
const opsAllowed=()=>scope.company==="ask-paige"&&!protect();
const opsTrace=[
  {id:"opening",label:"Opening",glyph:"arrow",time:"15:11",actor:"PAIGE",source:"Navigation receipt · act-01",detail:"Opened the registered Observability destination for this resource.",boundary:"Registered navigation · Read only"},
  {id:"inspecting",label:"Inspecting",glyph:"file",time:"15:12",actor:"PAIGE",source:"Telemetry receipt · obs-1510",detail:"Read the recorded 210 ms p95 sample. Root cause is unverified.",boundary:"Evidence inspection · Read only"},
  {id:"proposing",label:"Proposing",glyph:"branch",time:"15:13",actor:"PAIGE",source:"Plan receipt · inspect-r3",detail:"Proposed collecting the missing Preview worker trace for this investigation.",boundary:"Draft revision r3 · No dispatch"},
  {id:"approval",label:"Awaiting approval",glyph:"lock",time:"15:14",actor:"Workspace Owner",source:"Approval request · inspect-r3",detail:"The owner can review plan r3 for one trace collection on the Preview worker.",boundary:"Decision pending · No operation admitted"},
  {id:"executing",label:"Executing",glyph:"pulse",time:"15:17",actor:"Preview worker",source:"Dispatch receipt · op-preview-032",detail:"The recorded worker began collecting the approved diagnostic trace.",boundary:"Admitted op-preview-032 · Receipt-backed"},
  {id:"unknown",label:"Outcome unknown",glyph:"info",time:"15:19",actor:"Evidence service",source:"Readback gap · op-preview-032",detail:"The acknowledgement was recorded. A terminal operation receipt is missing.",boundary:"Reconcile by operation ID before retrying"}
];
const opsFindings=[
  {id:"trace-gap",title:"Trace verification missing",level:"Critical",tone:"critical",glyph:"info",target:"Preview worker",first:"15:19",times:["15:19","15:21","15:23"],repeat:"15:32",source:"Readback gap · op-preview-032",detail:"An admitted operation has no terminal receipt. Reconcile the existing operation."},
  {id:"latency",title:"Latency above review threshold",level:"Needs review",tone:"attention",glyph:"pulse",target:"Release API",first:"15:10",times:["15:10","15:15"],source:"Telemetry receipt · obs-1510",detail:"210 ms p95 was recorded at 15:10 UTC against a 180 ms review threshold."},
  {id:"artifact",title:"Artifact readback verified",level:"Digest",tone:"routine",glyph:"check",target:"Artifact store",first:"14:56",times:["14:56"],source:"Readback receipt · artifact-04",detail:"The observed digest matches the expected fixture digest."}
];
const opsState={history:"awaiting",cursor:3,paused:false,quiet:true,filter:"all",repeated:false,read:new Set(),ack:new Set()};
function opsReset(){
  Object.assign(opsState,{history:"awaiting",cursor:3,paused:false,quiet:true,filter:"all",repeated:false});
  opsState.read.clear();opsState.ack.clear();
}
function opsRoute(view){
  const changed=ib.opsView!==view;
  ib.opsView=view;ib.room=false;ib.studio=false;ib.shareView="";ib.replayView="";
  scope.side="inspector";scope.focus=false;
  if(changed)history.pushState(null,"",ibUrl()+(view?"/"+(view==="trace"?"action-trace":"notifications"):""));
  render();document.getElementById("workspace-title")?.focus({preventScroll:true});
}
function opsTab(path){
  return path==="action-trace"?"trace":path==="notifications"?"notifications":"";
}
function opsContextQuery(){
  const trace=ib.opsView==="trace";
  const index=trace?opsState.cursor:0;
  const item=trace?opsTrace[index]:opsFindings[index];
  const resource=!trace||index>=2?"worker":"api";
  const node=ibNodes.find(entry=>entry.id===resource);
  const event=Object.freeze({layer:"operations-"+ib.opsView,index,title:item.label||item.title,
    state:trace?item.label:item.level,detail:item.detail,source:item.source,time:trace?item.time:opsTimes(item).at(-1)});
  return Object.freeze({scope:ipScope(),app:ipApp,env:"preview",resource,name:node.name,filtered:true,event,
    point:15,window:"90m",date:"29 Nov 2026",fromDeck:false,linked:true});
}
function opsPage(){
  if(opsAllowed())return ib.opsView==="trace"?opsTracePage():opsNotificationsPage();
  return heading(opsViews[ib.opsView],false,ibB("Back to Intelligence","arrow","ops-open","back"))+
    '<section class="ops-board ops-empty"><h2>No sample evidence in this workspace</h2><p>These records are scoped to the Ask PAIGE design fixture.</p></section>';
}
function opsHeader(view){
  return heading(opsViews[view],false,ibB(view==="trace"?"Notification Center":"PAIGE Action Trace",view==="trace"?"pulse":"branch","ops-open",view==="trace"?"notifications":"trace")+ibB("Back to Intelligence","arrow","ops-open","back"));
}
function opsContext(label,tools=""){
  return '<div class="ops-context"><div><span>'+icon("lock")+' '+esc(scopeName())+' / '+label+'</span>'+tag("Sample data","file")+'</div><div class="ops-controls">'+tools+'</div></div>';
}
function opsPanel(body){
  const dock=commSide()&&commDocked()&&comm().layout==="auto";
  return '<div class="ops-layout'+(dock?" ops-with-chat":"")+'">'+body+(dock?ipDock():"")+'</div>';
}
function opsTracePage(){
  const recorded=opsState.history==="admitted";
  const active=opsTrace[opsState.cursor];
  const readTitle=recorded?"Recorded execution":"Awaiting decision";
  const chain=opsTrace.map((step,i)=>{
    const eligible=recorded||i<4;
    const number='<span class="ops-node">'+icon(step.glyph)+'</span>';
    const label=eligible?step.label:step.id==="executing"?"Execution":"Outcome";
    const words='<span class="ops-node-label">'+label+'</span><span class="ops-node-time mono">'+(eligible?step.time+" UTC":"No receipt")+'</span>';
    return '<li class="'+(i===opsState.cursor?"selected ":"")+(eligible?"":"unobserved")+'">'+
      (eligible?'<button type="button" data-key="ib-ops-step-'+i+'" data-do="ib-ops-step" data-value="'+i+'" aria-pressed="'+(i===opsState.cursor)+'"'+(opsState.paused?" disabled":"")+'>'+number+words+'</button>':'<span class="ops-node-placeholder">'+number+words+'</span>')+'</li>';
  }).join("");
  const decision=active.boundary;
  const meta='<dl class="ops-facts"><div><dt>Actor</dt><dd>'+active.actor+'</dd></div><div><dt>Exact target</dt><dd>Release Console / Preview / '+(opsState.cursor>=2?"Preview worker":"Release API")+'</dd></div><div><dt>Plan revision</dt><dd>'+(opsState.cursor>=2?"r3 · Collect one diagnostic trace":"—")+'</dd></div></dl>';
  return opsHeader("trace")+opsPanel('<section class="ops-board ops-trace" aria-labelledby="ops-trace-heading">'+
    opsContext("Release Console / Preview",ibTabs([["awaiting","Awaiting decision"],["admitted","Recorded execution"]],"ops-history",opsState.history,"Action trace sample"))+
    '<div class="ops-trace-inner"><div class="ops-lead"><div><h2 id="ops-trace-heading">Release latency investigation</h2><p>29 Nov 2026 · Action receipts in UTC</p></div>'+tag(recorded?"Recorded operation":"Needs human decision",recorded?"pulse":"lock",recorded?"available":"")+'</div>'+
    '<ol class="ops-spine" aria-label="Action receipts">'+chain+'</ol>'+
    '<div class="ops-readout" aria-live="polite" data-event="'+active.id+'"><div><span class="ops-selected-label">Selected receipt · '+active.time+' UTC</span><h3>'+active.label+'</h3><p>'+active.detail+'</p></div>'+
    '<div class="ops-authority">'+icon(active.id==="executing"?"pulse":"lock")+'<div><b>'+decision+'</b><small>'+active.source+'</small></div></div></div>'+
    meta+'<div class="ops-trace-footer"><span role="status">'+(opsState.paused?"Review paused. Recorded operation status is unchanged.":readTitle+" · Sample trace")+'</span><div class="ops-controls">'+
    (recorded?ibB(opsState.paused?"Resume review":"Pause review","clock","ops-pause"):"")+ibB("Source receipt","file","ops-action-source")+'</div></div></div></section>');
}
function opsDelivery(finding){
  if(finding.tone==="critical")return opsState.quiet?"Quiet mode exception":"Immediate";
  return opsState.quiet||finding.tone==="routine"?"Batched in digest":"In-app review";
}
function opsTimes(finding){
  return finding.repeat&&opsState.repeated?[...finding.times,finding.repeat]:finding.times;
}
function opsNotificationRows(){
  const visible=opsFindings.filter(item=>opsState.filter!=="unread"||!opsState.read.has(item.id));
  if(!visible.length)return '<div class="ops-empty"><h3>All caught up</h3><p>Use All findings to see read and acknowledged items.</p></div>';
  return '<ul class="ops-inbox" aria-label="Grouped sample findings">'+visible.map(item=>{
    const times=opsTimes(item),read=opsState.read.has(item.id),ack=opsState.ack.has(item.id);
    return '<li class="ops-finding '+item.tone+'"><span class="ops-finding-icon">'+icon(item.glyph)+'</span>'+
      '<div class="ops-finding-info"><span class="ops-priority">'+item.level+'</span><h3>'+item.title+'</h3><small>'+item.target+' · '+times[0]+(times.length>1?"–"+times.at(-1):"")+' UTC</small></div>'+
      '<div class="ops-finding-delivery"><b>'+opsDelivery(item)+'</b><small>'+times.length+' '+(times.length===1?"signal":"signals")+' · '+(ack?"Acknowledged":read?"Read":"Unread")+'</small></div>'+
      '<div class="ops-controls">'+ibB("Evidence","file","ops-finding",item.id,{title:"Open evidence for "+item.title})+'</div></li>';
  }).join("")+'</ul>';
}
function opsNotificationsPage(){
  const critical=opsFindings[0],count=opsTimes(critical).length;
  return opsHeader("notifications")+opsPanel('<section class="ops-board ops-notifications" aria-labelledby="ops-inbox-heading">'+
    opsContext("Release Console / Preview",ibB("Quiet mode","clock","ops-quiet","",{pressed:opsState.quiet,title:"Quiet mode "+(opsState.quiet?"on":"off")}))+
    '<div class="ops-inbox-inner"><div class="ops-signal"><div class="ops-signal-primary"><span class="ops-selected-label">'+(opsState.quiet?"Critical policy exception":"Critical finding")+'</span><h2 id="ops-inbox-heading">Trace verification missing</h2><p>Repeats update the same Preview worker finding.</p></div>'+
    '<div class="ops-signal-map" aria-label="'+count+' repeat signals grouped into one alert"><div class="ops-signal-input"><div aria-hidden="true">'+opsTimes(critical).map(()=>'<i></i>').join("")+'</div><b>'+count+' signals</b></div><span class="ops-signal-flow" aria-hidden="true"></span><div class="ops-signal-output"><strong>1</strong><b>critical alert</b></div></div>'+
    '<div class="ops-signal-policy"><b>Quiet mode '+(opsState.quiet?"on":"off")+'</b><p>'+(opsState.quiet?"Critical findings stay visible. Other findings go to the digest.":"Critical and review findings stay visible. Routine updates go to the digest.")+'</p></div></div>'+
    '<div class="ops-inbox-toolbar">'+ibTabs([["all","All findings"],["unread","Unread"]],"ops-filter",opsState.filter,"Findings filter")+ibB("Replay duplicate signal","pulse","ops-repeat","",{disabled:opsState.repeated})+'</div>'+
    opsNotificationRows()+'<div class="ops-inbox-foot" role="status">'+(opsState.repeated?"15:32 UTC repeat grouped into the existing alert.":"Sample delivery · In-app preview")+'</div></div></section>');
}
function opsReceipt(title,rows,key,actions=""){
  showDialog(title,'<div class="ib-dialog">'+facts(rows.map(([label,value])=>[label,esc(value)]))+actions+'</div>',key,"#dialog-title");
}
function opsAction(action,value,key){
  if(action==="ib-ops-open"){
    if(value!=="back"&&!opsAllowed())return true;
    if(value!=="back"&&!Object.hasOwn(opsViews,value))return true;
    closeDialog();
    opsRoute(value==="back"?"":value);
    return true;
  }
  if(!opsActive()||!opsAllowed())return false;
  if(ib.opsView==="trace"){
    const recorded=opsState.history==="admitted";
    if(action==="ib-ops-history"&&["awaiting","admitted"].includes(value)){
      Object.assign(opsState,{history:value,cursor:value==="admitted"?4:3,paused:false});
    }else if(action==="ib-ops-step"&&Number.isInteger(Number(value))&&Number(value)>=0&&Number(value)<(recorded?6:4)&&!opsState.paused){
      opsState.cursor=Number(value);
    }else if(action==="ib-ops-pause"&&recorded){
      opsState.paused=!opsState.paused;
    }else if(action==="ib-ops-action-source"){
      const step=opsTrace[opsState.cursor];
      const rows=[["Receipt",step.source],["Recorded","29 Nov 2026 · "+step.time+" UTC"],["Scope","Ask PAIGE / Release Console / Preview"],["Actor",step.actor],["Target",opsState.cursor>=2?"Preview worker":"Release API"],["Authority",step.boundary]];
      if(opsState.cursor>=2)rows.push(["Plan","inspect-r3 · one diagnostic trace · Preview only"],["Cost and expiry","$0 sample cost · approval expires 16:00 UTC"],["Risk and recovery","Read-only Preview diagnostics. If the outcome is unknown, reconcile the existing operation before retrying."]);
      if(recorded&&opsState.cursor>=4)rows.push(["Approval receipt","approval-r3 · Workspace Owner · 15:16 UTC"]);
      if(recorded&&opsState.cursor>=4)rows.push(["Operation","op-preview-032 · dispatch 15:17 UTC"]);
      opsReceipt(step.label+" · Sample receipt",rows,key);
      return true;
    }else return false;
    render(key);return true;
  }
  if(action==="ib-ops-quiet"){opsState.quiet=!opsState.quiet;}
  else if(action==="ib-ops-filter"&&["all","unread"].includes(value)){opsState.filter=value;}
  else if(action==="ib-ops-repeat"){
    if(opsState.repeated)return true;
    opsState.repeated=true;key="ib-ops-filter-"+opsState.filter;
  }else if(action==="ib-ops-finding"||action==="ib-ops-ack"){
    const finding=opsFindings.find(item=>item.id===value);
    if(!finding)return true;
    if(action==="ib-ops-ack"){
      if(!opsState.read.has(value)||!modal.open)return true;
      opsState.ack.add(value);closeDialog();
      render(opsState.filter==="unread"?"ib-ops-filter-unread":"ib-ops-finding-"+value);
      announce("Finding acknowledged. Resolution is unchanged.");
      return true;
    }
    opsState.read.add(value);
    render();
    const times=opsTimes(finding);
    opsReceipt(finding.title,[["Source",finding.source],["Scope","Ask PAIGE / Release Console / Preview / "+finding.target],["First and latest",times[0]+" / "+times.at(-1)+" UTC · 29 Nov 2026"],["Signal count",String(times.length)],["Delivery",opsDelivery(finding)],["Evidence",finding.detail],["Resolution",finding.id==="artifact"?"Verified by source receipt":"Open · no resolution receipt"]],opsState.filter==="unread"?"ib-ops-filter-unread":key,
      opsState.ack.has(value)?'<p>Acknowledged in this review.</p>':ibB("Acknowledge finding","check","ops-ack",value));
    return true;
  }else return false;
  render(key);return true;
}

const relRoutes={deployments:{page:"deployments",slug:"releases",title:"Deployments"},trail:{page:"deployments",slug:"release-trail",title:"Release Trail"},rehearsal:{page:"recovery",slug:"rehearsal",title:"Recovery Rehearsal"},
  cost:{page:"usage",slug:"cost-reconciliation",title:"Usage & Costs"},
  access:{page:"security",slug:"access-review",title:"Security & Access"},
  repoConnections:{page:"repositories",slug:"connections",title:"Repository Connections"},
  repo:{page:"repositories",slug:"source-integrity",title:"Repository Connections"},
  edge:{page:"domains",slug:"edge-observations",title:"Domains & Edge"},
  developer:{page:"developer",slug:"contract-catalog",title:"Developer Platform"},
  execution:{page:"execution",slug:"operation-evidence",title:"Agent Execution"},
  config:{page:"configuration",slug:"revision-compare",title:"Configuration"},
  secrets:{page:"secrets",slug:"reference-rotation",title:"Secrets & Credentials"},
  leases:{page:"leases",slug:"lifecycle",title:"Workspaces"},
  environments:{page:"environments",slug:"inventory",title:"Environments"},
  registry:{page:"projects",slug:"application-registry",title:"Projects & Applications"},
  orgMembers:{page:"organizations",slug:"member-access",title:"Organizations & Members"},
  compute:{page:"compute",slug:"workload-capacity",title:"Infrastructure / Compute"},
  backups:{page:"backups",slug:"recovery-points",title:"Backups & Restore"},
  incident:{page:"recovery",slug:"incident-evidence",title:"Incidents & Recovery"},
  observability:{page:"observability",slug:"signal-evidence",title:"Observability"},
  api:{page:"functions",slug:"request-trace",title:"APIs & Functions"},
  events:{page:"events",slug:"delivery-evidence",title:"Events, Queues & Jobs"},
  database:{page:"databases",slug:"recovery-points",title:"Databases"},
  storage:{page:"storage",slug:"capacity-lifecycle",title:"Object Storage"},
  databaseRehearsal:{page:"recovery",slug:"database-rehearsal",title:"Database Recovery Rehearsal"}};
const relPermitted=(view=scope.releaseView)=>!protect()&&!journeyHold()&&(["registry","environments","leases","repoConnections","deployments"].includes(view)?!!registryCompany():view==="orgMembers"?!scope.company:view==="repo"?scope.company==="ask-paige"&&rcLegacyAllowed():view==="trail"?scope.company==="ask-paige"&&dpLegacyAllowed()&&dpSourceVisible():scope.company==="ask-paige"||scope.company==="agent-ai"&&view==="observability");
const relView=()=>relPermitted()&&relRoutes[scope.releaseView]?.page===scope.page?scope.releaseView:"";
const relConvoKey=view=>scope.company+"/release-reference/"+view;
const relFixtures={
  stable:{caption:"Verified release",status:"Serving verified",glyph:"check",tag:"available",revision:"v5",note:"A Preview serving readback confirms v5 and configuration r12.",artifact:"release-v5 · sha256:77e87fb184876c2838f2320d4c2d5f9fec3736338c184b3ea657dea696b0df55",source:"main · sample commit b93e",config:"r12 · config readback cfg-12",operation:"deploy-preview-046",time:"15:12 UTC",health:"Healthy · coverage 15:10–15:12 UTC"},
  unknown:{caption:"Unknown deploy",status:"Reconciliation required",glyph:"info",tag:"stale",revision:"v6",note:"The v6 dispatch was admitted. Its terminal deployment and serving readback are unavailable.",artifact:"release-v6 · sha256:9b4e57ebaa396a9b09a1fe2da8fb80fdee5f2e873dc370e8f504c2af55945893",source:"main · sample commit c24f",config:"r13 proposed · consumption unobserved",operation:"deploy-preview-047",time:"15:22 UTC · Dispatch",health:"Current health unknown · last verified v5 at 15:12 UTC"},
  failed:{caption:"Build failed",status:"Stopped at build",glyph:"close",tag:"error",revision:"v6",note:"Build validation failed. The sample contains no v6 deployment admission or serving readback.",artifact:"No immutable v6 artifact recorded",source:"main · sample commit c24f",config:"r13 proposed · no serving change recorded from this build",operation:"build-preview-048",time:"15:24 UTC · Build failed",health:"Current health unobserved · last verified v5 at 15:12 UTC"}
};
const relBackup={id:"snap-preview-1129a",time:"29 Nov 2026 · 14:40 UTC",manifest:"manifest-snap-1129a · signed sample manifest",checksum:"sha256:f581442a9a66a68c9c0249105e4239a301c2704f428b504f295092cf6a365618",artifact:"release-v5 · sha256:77e87fb184876c2838f2320d4c2d5f9fec3736338c184b3ea657dea696b0df55",target:"rehearsal-02 · isolated Preview network"};
const relRuns={
  verified:{caption:"Verified rehearsal",steps:[
    {name:"Integrity checked",time:"15:30:00",source:"integrity-1129a",summary:"The snapshot checksum matches the signed sample manifest.",tone:"good"},
    {name:"Owner approval",time:"15:30:07",source:"approval-rehearsal-02",summary:"The workspace owner authorized one isolated restore to rehearsal-02, expiring at 16:00 UTC.",tone:"good"},
    {name:"Rehearsal admitted",time:"15:30:10",source:"admission-rehearsal-02",summary:"The recorded worker admitted operation restore-rehearsal-02 against the separate scoped approval.",tone:"good"},
    {name:"Readback verified",time:"15:34:22",source:"readback-rehearsal-02",summary:"The isolated workload served the expected artifact and passed its sample health check.",tone:"good"},
    {name:"Cleanup verified",time:"15:36:04",source:"cleanup-rehearsal-02",summary:"A separate receipt confirms the rehearsal instance was removed.",tone:"good"}
  ]},
  missing:{caption:"Missing integrity",steps:[
    {name:"Integrity unavailable",time:"15:30:00",source:"manifest-gap-1129a",summary:"The checksum receipt is missing. Eligibility cannot be verified and no rehearsal was admitted.",tone:"hold"}
  ]},
  noApproval:{caption:"No approval",steps:[
    {name:"Integrity checked",time:"15:30:00",source:"integrity-1129a",summary:"The snapshot checksum matches the signed sample manifest.",tone:"good"},
    {name:"Approval unavailable",time:"15:30:10",source:"approval-gap-02",summary:"No scoped owner approval is recorded. No isolated restore was admitted.",tone:"hold"}
  ]},
  failed:{caption:"Readback failed",steps:[
    {name:"Integrity checked",time:"15:30:00",source:"integrity-1129a",summary:"The snapshot checksum matches the signed sample manifest.",tone:"good"},
    {name:"Owner approval",time:"15:30:07",source:"approval-rehearsal-02",summary:"The workspace owner authorized one isolated restore to rehearsal-02, expiring at 16:00 UTC.",tone:"good"},
    {name:"Rehearsal admitted",time:"15:30:10",source:"admission-rehearsal-02",summary:"The recorded worker admitted operation restore-rehearsal-02 against the separate scoped approval.",tone:"good"},
    {name:"Health check failed",time:"15:34:22",source:"health-failure-02",summary:"The isolated target timed out. The sample has no verified restore result or cleanup confirmation.",tone:"fail"}
  ]}
};
const relState={release:"stable",run:"verified",step:relRuns.verified.steps.length-1};
const relButton=(name,glyph,action,value="",settings={})=>button(name,glyph,"rel-"+action,{key:"rel-"+action+(value?"-"+value:""),value,...settings});
function relChoice(label,options,action,value){
  return '<div class="rel-controls" role="group" aria-label="'+label+'">'+Object.entries(options).map(([id,data])=>relButton(data.caption,"",action,id,{pressed:id===value})).join("")+'</div>';
}
function relLinkLabel(){
  if(scope.page==="deployments"&&relPermitted("deployments"))return relButton("Open release operations","rocket","open","deployments");
  if(scope.page==="repositories"&&relPermitted("repoConnections"))return relButton("Open repository connections","branch","open","repoConnections");
  if(scope.page==="leases"&&relPermitted("leases"))return relButton("Open workspace lifecycle reference","dock","open","leases");
  if(scope.page==="environments"&&relPermitted("environments"))return relButton("Open sample environment inventory","box","open","environments");
  if(scope.page==="projects"&&relPermitted("registry"))return relButton("Open sample application registry","grid","open","registry");
  if(scope.page==="organizations"&&relPermitted("orgMembers"))return relButton("Open sample member access","org","open","orgMembers");
  if(scope.page==="observability"&&relPermitted("observability"))return relButton("Open sample signal evidence","pulse","open","observability");
  if(!relPermitted())return "";
  if(scope.page==="deployments")return relButton("Open sample Release Trail","branch","open","trail");
  if(scope.page==="recovery")return relButton("Open sample incident","pulse","open","incident")+relButton("Open sample Recovery Rehearsal","shield","open","rehearsal");
  if(scope.page==="usage")return relButton("Open sample cost reconciliation","pulse","open","cost");
  if(scope.page==="security")return relButton("Open sample access review","shield","open","access");
  if(scope.page==="repositories")return relButton("Open sample source integrity","branch","open","repo");
  if(scope.page==="domains")return relButton("Open sample edge observations","graph","open","edge");
  if(scope.page==="developer")return relButton("Open contract reference","branch","open","developer");
  if(scope.page==="execution")return relButton("Open sample operation evidence","paige","open","execution");
  if(scope.page==="configuration")return relButton("Open sample revision comparison","grid","open","config");
  if(scope.page==="secrets")return relButton("Open sample reference rotation","lock","open","secrets");
  if(scope.page==="compute")return relButton("Open sample workload capacity","cpu","open","compute");
  if(scope.page==="backups")return relButton("Open sample backup inventory","clock","open","backups");
  if(scope.page==="databases")return relButton("Open sample recovery points","grid","open","database");
  if(scope.page==="functions")return relButton("Open sample request trace","cpu","open","api");
  if(scope.page==="events")return relButton("Open sample delivery evidence","pulse","open","events");
  if(scope.page==="storage")return relButton("Open sample capacity and lifecycle","box","open","storage");
  return "";
}
function relOpen(view,{keepDock=false}={}){
  const route=relRoutes[view||relView()];
  if(!route||!relPermitted(view||relView()))return;
  if(view==="registry"&&relView()==="environments"&&envAllowed()&&envApp())registryState().selected=envApp().id;
  const docked=keepDock&&commSide()&&commDocked();
  closeDialog();clearCommModal();
  scope.side=docked?"paige":"inspector";scope.page=route.page;scope.releaseView=view;
  const base=scope.company?"#company/"+scope.company:"#organization";
  if(view==="environments")envReadPath();
  history.pushState(null,"",view==="environments"?envPath():base+"/"+route.page+(view?"/"+route.slug:""));
  render();document.getElementById("workspace-title")?.focus({preventScroll:true});
}
function relHeader(view){
  const trail=view==="trail";
  return heading(relRoutes[view].title,false,
    relButton(trail?"Recovery Rehearsal":"Release Trail",trail?"shield":"branch","open",trail?"rehearsal":"trail")+
    (trail?relButton("Back to Deployments","arrow","open","deployments"):relButton("Back to Recovery","arrow","back")));
}
function relFrame(content){
  const dock=commSide()&&commDocked()&&comm().layout==="auto";
  return '<div class="rel-layout'+(dock?" rel-docked":"")+'">'+content+(dock?inspector():"")+'</div>';
}
function relContext(scopeName,controls){
  return '<div class="rel-context"><div>'+icon("lock")+' <span>Ask PAIGE / Release Console / '+scopeName+'</span>'+tag("Sample data","file")+'</div>'+controls+'</div>';
}
function relReleaseRows(key){
  const release=relFixtures[key];
  return [["Target","Ask PAIGE / Release Console / Preview"],["Reviewed source",release.source],
    ["Artifact",release.artifact],["Pinned configuration",release.config],["Run",release.operation],
    ["Observation","29 Nov 2026 · "+release.time],["Serving health",release.health]];
}
function relCandidateRows(){
  return [["Rollback target","Ask PAIGE / Release Console / Preview"],["Artifact","release-v4 · sha256:9499b001df99fdc23c420f5eb18bbfb193553093cec20e2bb38608e5a6c7cc0f"],["Configuration pin","r11 · immutable config package"],
    ["Compatibility","Fixture check passed · Preview only"],["Eligibility",relState.release==="unknown"?"Held until deploy-preview-047 is reconciled":"Eligible for separate review in the Preview fixture"],["Effect if authorized","Replace the serving Preview artifact and verify readback"],["Authority","Separate approval required · no approval recorded"]];
}
function relSourceCard(glyph,caption,version,name,detail,action,classes){
  return '<section class="rel-version '+classes+'"><div class="rel-version-top">'+icon(glyph)+'<span>'+caption+'</span></div><strong>'+version+'</strong>'+
    '<h3>'+name+'</h3><p>'+detail+'</p>'+action+'</section>';
}
function relTrail(){
  const key=relState.release,release=relFixtures[key],stable=key==="stable";
  const status=stable?'<div class="rel-observation"><span>'+icon("check")+' Latest serving readback</span><b>v5 · r12 · Healthy</b><small>29 Nov · 15:12 UTC · serving-preview-046</small></div>':
    '<div class="rel-observation rel-unconfirmed"><span>'+icon("clock")+' Last verified serving readback</span><b>v5 · r12 · Healthy at 15:12 UTC</b><small>Current serving health is unobserved.'+(key==="unknown"?relButton("Last verified receipt","file","source","serving"):"")+'</small></div>';
  const ships=relSourceCard(stable?"check":"branch",stable?"Serving · independent readback":"Attempt · "+release.status,release.revision,stable?"Release Console":"Candidate change",
    stable?"Immutable artifact 77e87fb1… · Configuration r12":key==="unknown"?"Admitted deploy-preview-047 · Terminal receipt missing":"Build-preview-048 · Artifact creation failed",
    relButton(key==="failed"?"Build log":"Release receipt","file","source",key),"rel-serving"+(!stable?" rel-unconfirmed":""));
  const rollback=relSourceCard("branch","Rollback candidate","v4","Previous verified artifact","Immutable artifact 9499b001… · Configuration r11",
    relButton("Review rollback candidate","lock","source","rollback"),"rel-candidate");
  return relHeader("trail")+relFrame('<section class="rel-board" aria-labelledby="rel-trail-title">'+
    relContext("Preview",relChoice("Release scenario",relFixtures,"scenario",key))+
    '<div class="rel-inner"><div class="rel-head"><div><h2 id="rel-trail-title">Release Console · Preview</h2><p>'+release.note+'</p></div>'+tag(release.status,release.glyph,release.tag)+'</div>'+
    '<div class="rel-version-grid">'+ships+'<div class="rel-divider"><span>'+icon("branch")+'</span><small>Separate approval</small></div>'+rollback+'</div>'+
    status+
    '<div class="rel-strip">'+(key==="unknown"?'<span>'+icon("info")+' Reconcile the existing operation before retrying.</span>'+relButton("Dispatch receipt","file","source","unknown",{key:"rel-reconcile"}):
      '<span>'+icon("lock")+' Rollback review is read-only.</span>'+relButton("Serving evidence","file","source","serving"))+'</div></div></section>');
}
function relRunRows(run,step){
  const record=relRuns[run].steps[step];
  const integrity=run==="missing"?"Checksum and signed manifest receipt unavailable":relBackup.checksum+" · "+relBackup.manifest;
  return [["Receipt",record.source],["Observation","29 Nov 2026 · "+record.time+" UTC"],["Source snapshot",relBackup.id+" · "+relBackup.time],
    ["Snapshot integrity",integrity],["Snapshot release",relBackup.artifact],["Isolated target",relBackup.target],["Serving scope","Release Console / Preview · outside rehearsal target"],["Result",record.summary]];
}
function relRun(){
  const run=relState.run,records=relRuns[run].steps,index=relState.step,record=records[index];
  const readback=records.findIndex(item=>item.source==="readback-rehearsal-02");
  const admission=records.findIndex(item=>item.source==="admission-rehearsal-02");
  const cleaned=record.source==="cleanup-rehearsal-02";
  const measured=readback>=0&&index>=readback;
  const failed=record.tone==="fail";
  const blocked=run==="missing"||run==="noApproval"&&index>=1;
  const span=(time)=>time.split(":").reduce((total,part)=>total*60+Number(part),0);
  const seconds=measured?span(records[readback].time)-span(records[admission].time):0;
  const result=measured?"Readback verified":failed?"Health check failed":blocked?record.name:"Rehearsal in review";
  const cleanup=cleaned?"Cleanup verified":blocked?"No isolated instance admitted" :(measured||failed)?"Cleanup unverified":"Cleanup pending in replay";
  const lane=records.map((step,i)=>'<li>'+relButton(step.name,i===index?"file":step.tone==="good"?"check":step.tone==="hold"?"lock":"info","step",String(i),{pressed:i===index,disabled:i>index})+
    '<span class="mono">'+(i<=index?step.time+" UTC":"Later receipt")+'</span></li>').join("");
  return relHeader("rehearsal")+relFrame('<section class="rel-board" aria-labelledby="rel-rehearsal-title">'+
    relContext("Isolated rehearsal",relChoice("Rehearsal scenario",relRuns,"run",run))+
    '<div class="rel-inner"><div class="rel-head"><div><h2 id="rel-rehearsal-title">Restore rehearsal · Release Console</h2><p>Compare the snapshot, isolated readback and cleanup evidence.</p></div>'+tag("Sample replay","clock")+'</div>'+
    '<div class="rel-recovery"><section class="rel-evidence-origin"><div><small>Source snapshot</small><h3>'+relBackup.id+'</h3><p>'+relBackup.time+'</p></div><div><small>Isolated target</small><h3>rehearsal-02</h3><p>Preview network · serving workload separate</p></div>'+
    '<div><small>Serving scope</small><h3>Release Console / Preview</h3><p>Outside the rehearsal target</p></div></section>'+
    '<div class="rel-verification '+(failed||blocked?"rel-unconfirmed":"")+'"><div><small>'+result+'</small>'+
    (measured?'<strong>'+Math.floor(seconds/60)+'m <em>'+seconds%60+'s</em></strong><p>Measured from recorded admission to isolated health readback.</p>':
      '<strong class="rel-no-result">—</strong><p>'+(blocked?"No run admitted.":failed?"Recovery time unverified.":"Measurement appears after a verified readback.")+'</p>')+'</div>'+
    '<div class="rel-cleanup">'+icon(cleaned?"check":"file")+' <b>'+cleanup+'</b></div></div></div>'+
    '<ol class="rel-receipt-lane" aria-label="Rehearsal receipts">'+lane+'</ol>'+
    '<div class="rel-strip rel-rehearsal-readout"><div><b>'+record.name+'</b><p>'+record.summary+'</p></div><div class="rel-controls">'+
      (index===records.length-1&&records.length>1?relButton("Replay evidence","clock","replay"):index<records.length-1?relButton("Next recorded receipt","arrow","next"):"")+
      relButton("Source receipt","file","run-source",String(index))+'</div></div></div></section>');
}
function relReceipt(title,rows,key){
  showDialog(title,'<div class="ib-dialog">'+facts(rows.map(([label,value])=>[label,esc(value)]))+'</div>',key,"#dialog-title");
}
function relChatRecord(){
  if(["cost","access"].includes(relView()))return mgChatRecord(relView());
  if(["repo","edge"].includes(relView()))return connectChatRecord(relView());
  if(["developer","execution"].includes(relView()))return deliveryChatRecord(relView());
  if(["config","secrets"].includes(relView()))return cfChatRecord(relView());
  if(["database","storage","databaseRehearsal"].includes(relView()))return dataChatRecord(relView());
  if(relView()==="deployments")return dpChatRecord();
  if(relView()==="repoConnections")return rcChatRecord();
  if(relView()==="leases")return wlChatRecord();
  if(relView()==="environments")return envChatRecord();
  if(relView()==="registry")return registryChatRecord();
  if(relView()==="orgMembers")return memberChatRecord();
  if(relView()==="compute")return computeChatRecord();
  if(relView()==="backups")return backupChatRecord();
  if(relView()==="incident")return incidentChatRecord();
  if(relView()==="observability")return obsChatRecord();
  if(["api","events"].includes(relView()))return linkChatRecord(relView());
  if(relView()==="trail"){
    const key=relState.release,release=relFixtures[key];
    return {label:release.operation,summary:release.note,rows:relReleaseRows(key)};
  }
  const run=relState.run,index=relState.step,record=relRuns[run].steps[index];
  return {label:record.source,summary:record.summary,rows:relRunRows(run,index)};
}
function relClearSubject(){
  const key=convoKey();
  delete scope.communications[key];delete scope.draft[key];delete scope.reply[key];
  scope.side="inspector";clearCommModal();
}
const relReadRestricted=()=>relView()==="deployments"?!dpAllowed():relView()==="repoConnections"?(!rcAllowed()||rcSourceHidden()):relView()==="leases"?!wlAllowed():relView()==="environments"?!envAllowed():relView()==="registry"?!registryAllowed():relView()==="orgMembers"?!memberCanInspect():relView()==="compute"?!computeAllowed():relView()==="backups"?!backupAllowed():relView()==="incident"?!incidentAllowed():relView()==="observability"?!obsAccessible():["api","events"].includes(relView())&&!linkAvailable(relView());
function relChat(){
  if(relView()==="secrets")return cfSecretChat();
  if(relReadRestricted())return '<div class="inspect-body convo"><p class="inline-note">'+icon("lock")+' Scoped evidence is restricted in this scenario.</p></div>';
  const state=comm(),attached=state.relInput||relChatRecord();
  return '<div class="inspect-body convo"><div class="context-chip">'+tag(esc(convoScope()),"lock","available")+'</div>'+
    '<div class="inline-note">'+icon("file")+' '+esc(attached.label)+' · Sample receipt</div>'+
    '<div class="convo-log" tabindex="0" role="region" aria-label="PAIGE sample conversation">'+(state.relReply?'<article class="registry-turn"><div class="prompt">'+esc(state.relReply.prompt)+'</div><div class="response"><strong>PAIGE · sample evidence</strong><p>'+esc(state.relReply.record.summary)+'</p>'+relButton("Reply evidence","file","chat-source")+'</div></article>':'<p class="response">Ask about the selected receipt or write a review note.</p>')+'</div>'+
    '<div class="convo-compose"><label class="tmeta" for="composer">Message</label><textarea id="composer" maxlength="280" class="field" data-key="composer">'+esc(scope.draft[convoKey()]||"")+'</textarea><div class="toolrow">'+relButton("Preview reply","paige","reply")+'</div></div></div>';
}
function relAction(action,value,key){
  if(action!=="rel-open"&&!relPermitted())return true;
  if(action==="rel-open"){if(relView()==="deployments"&&!(value==="trail"&&dpScoped()&&dpLegacyAllowed()&&dpSourceVisible()))return true;
    if(relView()==="repoConnections"&&!(value==="repo"&&rcIntegrityLink()))return true;
    if(relView()==="environments"&&value!=="registry"&&!(value==="config"&&envConfigLink()))return true;
    if(Object.hasOwn(relRoutes,value)&&relPermitted(value)&&(relView()||scope.page===relRoutes[value].page))relOpen(value);return true;}
  if(!relView())return false;
  if(action==="rel-back"){relOpen("");return true;}
  if(action==="rel-reply"&&commSide()){
    if(relView()==="secrets"&&!cfSecretAccess())return true;
    if(relReadRestricted())return true;
    const state=comm(),record=state.relInput||relChatRecord();
    state.relReply={record,prompt:relView()==="secrets"?"Explain rotation status":scope.draft[convoKey()]?.trim()||"Explain this receipt"};
    state.relInput=null;scope.draft[convoKey()]="";showComm(null,key);return true;
  }
  if(action==="rel-chat-source"&&commSide()&&!relReadRestricted()&&comm().relReply){
    const {label,rows}=comm().relReply.record;
    const returnToSheet=!!modal.dataset.comm;
    relReceipt(label+" · Sample receipt",rows,key);
    if(returnToSheet){modal.dataset.ipReturn=key;lastDialogTrigger="paige";}
    return true;
  }
  if(relView()==="deployments")return dpAction(action,value,key);
  if(relView()==="repoConnections")return rcAction(action,value,key);
  if(relView()==="leases")return wlAction(action,value,key);
  if(relView()==="environments")return envAction(action,value,key);
  if(relView()==="registry")return registryAction(action,value,key);
  if(relView()==="orgMembers")return memberAction(action,value,key);
  if(relView()==="compute")return computeAction(action,value,key);
  if(relView()==="backups")return backupAction(action,value,key);
  if(relView()==="incident")return incidentAction(action,value,key);
  if(relView()==="observability")return obsAction(action,value,key);
  if(["api","events"].includes(relView()))return linkAction(relView(),action,value,key);
  if(["cost","access"].includes(relView()))return mgAction(relView(),action,value,key);
  if(["repo","edge"].includes(relView()))return connectAction(relView(),action,value,key);
  if(["developer","execution"].includes(relView()))return deliveryAction(relView(),action,value,key);
  if(["config","secrets"].includes(relView()))return cfAction(relView(),action,value,key);
  if(["database","storage","databaseRehearsal"].includes(relView()))return dataAction(relView(),action,value,key);
  if(relView()==="trail"){
    if(action==="rel-scenario"&&Object.hasOwn(relFixtures,value))relState.release=value;
    else if(action==="rel-source"){
      if(value==="rollback")relReceipt("Rollback candidate · Preview",relCandidateRows(),key);
      else if(value==="serving")relReceipt("Serving readback · 15:12 UTC",[["Receipt","serving-preview-046"],["Scope","Ask PAIGE / Release Console / Preview"],["Serving artifact","release-v5 · sha256:77e87fb184876c2838f2320d4c2d5f9fec3736338c184b3ea657dea696b0df55"],["Consumed configuration","r12"],["Health","Healthy at 15:12 UTC · sample observation"]],key);
      else if(value===relState.release){
        const rows=relReleaseRows(value);
        if(value==="failed")rows.push(["Build log","Manifest validation failed before artifact creation. E104 · sample event"]);
        if(value==="unknown")rows.push(["Recovery","Reconcile deploy-preview-047. A replacement deployment could conflict with the existing operation."]);
        relReceipt(relFixtures[value].caption+" · Sample receipt",rows,key);
      }
      return true;
    }else return false;
    render(key);return true;
  }
  const records=relRuns[relState.run].steps;
  if(action==="rel-run"&&Object.hasOwn(relRuns,value))Object.assign(relState,{run:value,step:relRuns[value].steps.length-1});
  else if(action==="rel-replay"&&records.length>1){relState.step=0;key="rel-next";}
  else if(action==="rel-next"&&relState.step<records.length-1){relState.step++;key=relState.step===records.length-1?"rel-replay":"rel-next";}
  else if(action==="rel-run-source"&&value===String(relState.step)){
    relReceipt(records[relState.step].name+" · Sample receipt",relRunRows(relState.run,relState.step),key);return true;
  }else if(action==="rel-step"&&Number.isInteger(Number(value))&&Number(value)>=0&&Number(value)<=relState.step){
    const index=Number(value);relReceipt(records[index].name+" · Sample receipt",relRunRows(relState.run,index),key);return true;
  }else return false;
  render(key);return true;
}

const mgCostModes={
  settled:{caption:"Settled export"},
  estimate:{caption:"Forecast"},
  partial:{caption:"Partial export"}
};
const mgCostLines=[
  {name:"Compute",amount:142,source:"Compute meter · c-142"},
  {name:"Storage",amount:52,source:"Object storage meter · s-052"},
  {name:"Events",amount:32,source:"Queue and event meter · e-032"},
  {name:"Unallocated",amount:22,source:"Provider charge · resource tag missing"}
];
const mgCredits=36;
const mgGross=mgCostLines.reduce((sum,line)=>sum+line.amount,0);
const mgNet=mgGross-mgCredits;
const mgTagged=mgGross-mgCostLines.at(-1).amount;
const mgProjected=[24,41].map(amount=>mgGross+amount);
const mgFindings={
  verified:{caption:"Verified",tone:"alert",glyph:"shield",title:"Expired assignment. Active grant.",detail:"The assignment ended at 14:00 UTC. A 15:00 UTC policy readback still shows the Preview deployer grant.",
    actor:"Release automation",grant:"Preview deployer",target:"Release Console / Preview",relationship:"Direct grant · still observed",source:"Grant readback · authz-118",support:"Assignment record assign-042 · expiry 29 Nov 2026 · 14:00 UTC",coverage:"Assignment and effective policy observed",clock:"29 Nov 2026 · 15:00 UTC",state:"Remove grant candidate · Separate approval required"},
  suspected:{caption:"Suspected",tone:"warn",glyph:"info",title:"Unconfirmed permission path",detail:"An audit event suggests an inherited permission. The effective policy for the role was not returned.",
    actor:"Release automation",grant:"Inherited role",target:"Release Console / Preview",relationship:"Possible inherited path",source:"Audit event · audit-204",coverage:"Audit event only · Effective policy unverified",clock:"29 Nov 2026 · 15:10 UTC",state:"Compare the effective policy before proposing remediation"},
  mitigated:{caption:"Mitigated",tone:"good",glyph:"check",title:"Support grant removed",detail:"A change receipt and a later readback confirm the sample support grant is absent.",
    actor:"Support reviewer",grant:"Preview support",target:"Release Console / Preview",relationship:"Grant absent on readback",source:"Independent policy readback · authz-092",support:"Change receipt rev-091 · 29 Nov 2026 · 12:43 UTC · Approved support grant removal completed",coverage:"Change and policy readback cover this grant only",clock:"29 Nov 2026 · 12:45 UTC",state:"Resolved in the recorded sample"},
  unassessed:{caption:"Unassessed",tone:"neutral",glyph:"file",title:"Storage grant coverage missing",detail:"There is no effective-policy receipt for this resource in the sample export.",
    actor:"Artifact reader",grant:"Coverage unavailable",target:"Artifact store / Preview",relationship:"Evidence unavailable",source:"Policy export gap · inventory-07",coverage:"An indexed resource only · no effective policy receipt",clock:"29 Nov 2026 · 15:00 UTC inventory",state:"Access remains unknown"}
};
const mgState={cost:"settled",costView:"chart",finding:"verified"};
const mgMoney=n=>"$"+n.toFixed(2);
function mgHeader(view){
  const cost=view==="cost";
  return heading(relRoutes[view].title,false,
    relButton(cost?"Security &amp; Access":"Usage &amp; Costs",cost?"shield":"pulse","open",cost?"access":"cost")+
    relButton(cost?"Back to usage":"Back to security","arrow","back"));
}
function mgCostRows(mode){
  const settled=mode!=="partial";
  const rows=[["Scope","Ask PAIGE / Release Console / Preview billing cohort"],["Settled export window","1–29 Nov 2026 UTC"],["Evidence","Sample provider usage export · ledger-1129"],["Allocation boundary","Ledger metadata identifies the Preview billing cohort. Missing resource tags prevent allocation within that cohort."]];
  if(settled){
    rows.push(["Settled gross",mgMoney(mgGross)],["Settled credits","−"+mgMoney(mgCredits)],
      ["Settled net",mgMoney(mgNet)],["Tagged gross",mgMoney(mgTagged)+" · allocated to known Preview meters"],["Unallocated gross",mgMoney(mgCostLines.at(-1).amount)+" · resource tag missing"],
      ["Reservation-backed compute","$40.00 included in Compute · no extra charge layer"]);
  }else{
    rows.push(["Known charge lines",mgMoney(mgCostLines[0].amount+mgCostLines[1].amount)+" · Compute and Storage only"],
      ["Unavailable","Events, unallocated charges and credit evidence missing. Total and forecast unavailable."]);
  }
  if(mode==="estimate")rows.push(["Forecast horizon","30 Nov 2026 UTC · one additional billing day"],["Estimate basis","Unbilled sample meter projection for 30 Nov · variable usage"],["Estimated remaining gross","$24.00–$41.00 · unbilled sample usage"],["Projected gross range","$272.00–$289.00 · settled gross plus estimate"],["Projection limits","Future credits and unknown charges excluded. No purchase or spend decision is authorized."]);
  return rows;
}
function mgChart(){
  const bars=[
    ["Gross charges",mgGross,0,mgGross,"gross"],
    ["Credits applied",mgCredits,mgNet,mgGross,"credit"],
    ["Net cost",mgNet,0,mgNet,"net"]
  ];
  return '<div class="mg-chart" role="img" aria-label="Cost waterfall. Gross '+mgMoney(mgGross)+', minus '+mgMoney(mgCredits)+' credits, equals '+mgMoney(mgNet)+' net.">'+
    '<div class="mg-axis" aria-hidden="true"><span>$300</span><span>$200</span><span>$100</span><span>$0</span></div>'+
    '<div class="mg-plot" aria-hidden="true">'+bars.map(([label,value,start,end,kind])=>
      '<div class="mg-column '+kind+'" style="--bottom:'+start/3+'%;--amount:'+(end-start)/3+'%">'+
      '<div class="mg-bar"><b>'+(kind==="credit"?"−":"")+mgMoney(value)+'</b></div><span>'+label+'</span></div>').join("")+
    '</div></div><p class="mg-chart-caption">USD · Sample billing ledger-1129 · Credits reduce net cost</p>';
}
function mgCostTable(){
  return '<table class="mg-table"><caption>Settled sample reconciliation</caption><thead><tr><th scope="col">Category</th><th scope="col">Amount</th></tr></thead><tbody>'+
    [["Gross charges",mgMoney(mgGross)],["Credits applied","−"+mgMoney(mgCredits)],["Net cost",mgMoney(mgNet)]].map(([k,v])=>
      '<tr><th scope="row">'+k+'</th><td>'+v+'</td></tr>').join("")+'</tbody></table>';
}
function mgCost(){
  const mode=mgState.cost,partial=mode==="partial",known=mgCostLines.slice(0,partial?2:mgCostLines.length);
  const label=mode==="estimate"?"Estimate · separate from settled ledger":partial?"Export incomplete":"Settled sample export";
  const lines=known.map((line,i)=>'<li><div><b>'+line.name+'</b><small>'+line.source+'</small></div>'+
    relButton(mgMoney(line.amount),"file","cost-line",String(i),{title:"Inspect "+line.name+" charge evidence, "+mgMoney(line.amount)+" gross USD"})+'</li>').join("");
  const estimate=mode==="estimate"?'<div class="mg-estimate"><span>'+icon("clock")+' Projected gross · sample estimate</span><strong>'+
    mgMoney(mgProjected[0])+'–'+mgMoney(mgProjected[1])+'</strong><small>30 Nov UTC · Unbilled meter estimate adds $24–$41. Future credits excluded.</small></div>':"";
  const content=partial?'<div class="mg-cost-empty">'+icon("info")+'<h3>Gross and net unavailable</h3><strong>'+mgMoney(known.reduce((sum,line)=>sum+line.amount,0))+'</strong><p>Known subtotal · Compute and Storage only.</p><p>The export is missing Events, unallocated charges and credits. Use the known charge lines without inferring a total.</p></div>':
    mgState.costView==="chart"?mgChart():mgCostTable();
  return mgHeader("cost")+relFrame('<section class="rel-board mg-board" aria-labelledby="mg-cost-title">'+
    relContext("Preview",relChoice("Cost evidence scenario",mgCostModes,"cost-mode",mode))+
    '<div class="rel-inner"><div class="rel-head"><div><h2 id="mg-cost-title">Cost reconciliation</h2><p>Release Console · 1–29 Nov 2026 UTC · USD</p></div>'+tag(label,partial?"info":"file",partial?"stale":"available")+'</div>'+
    '<div class="mg-cost-grid"><section class="mg-chart-shell" aria-label="Gross to net cost"><div class="mg-sectionbar"><h3>Gross → Net</h3>'+
    (!partial?'<div class="rel-controls" role="group" aria-label="Cost display">'+relButton("Waterfall","pulse","cost-view","chart",{pressed:mgState.costView==="chart"})+
    relButton("Table","list","cost-view","table",{pressed:mgState.costView==="table"})+'</div>':"")+'</div>'+content+estimate+'</section>'+
    '<aside class="mg-allocate" aria-label="Cost allocation"><div class="mg-sectionbar"><h3>'+ (partial?"Known charge lines":"Gross allocation")+'</h3>'+(!partial?tag(mgMoney(mgGross),"","available"):"")+'</div>'+
    '<ul>'+lines+'</ul><p>'+ (partial?"Reservation coverage unavailable.":"Tagged gross "+mgMoney(mgTagged)+". Compute includes $40.00 backed by a reservation.")+'</p></aside></div>'+
    '<div class="rel-strip"><span>'+icon("lock")+' No spend or commitment actions in this reference.</span>'+relButton("Billing receipt","file","cost-source")+'</div></div></section>');
}
function mgFindingRows(key){
  const item=mgFindings[key];
  return [["Finding",item.title],["Classification",item.caption],["Principal",item.actor],["Grant",item.grant],
    ["Scope","Ask PAIGE / "+item.target],["Source",item.source],["Observed",item.clock],["Coverage",item.coverage],["Evidence",item.detail],...(item.support?[["Supporting receipt",item.support]]:[])];
}
function mgFindingGraph(item){
  const map=[["user","Principal",item.actor],["lock","Grant",item.grant],["box","Resource",item.target]];
  return '<div class="mg-map '+item.tone+'" aria-label="Evidence of the scoped permission relationship">'+
    map.map(([glyph,caption,value],i)=>'<div class="mg-node"><div class="mg-node-icon">'+icon(glyph)+'</div><small>'+caption+'</small><strong>'+value+'</strong></div>'+
      (i<map.length-1?'<span class="mg-link" aria-hidden="true"></span>':"")).join("")+
    '</div><p class="mg-map-state">'+icon(item.glyph)+' '+item.relationship+'</p>';
}
function mgSecurity(){
  const key=mgState.finding,item=mgFindings[key];
  return mgHeader("access")+relFrame('<section class="rel-board mg-board" aria-labelledby="mg-security-title">'+
    relContext("Preview",tag("Sample access inventory","file","available"))+
    '<div class="rel-inner"><div class="rel-head"><div><h2 id="mg-security-title">Permission findings</h2><p>Release Console · Review scope, evidence and coverage</p></div></div>'+
    '<div class="mg-security-grid"><div class="mg-finding-list" role="group" aria-label="Select a finding">'+Object.entries(mgFindings).map(([id,row])=>
      relButton('<span class="mg-finding-copy"><small>'+row.caption+'</small><strong>'+row.title+'</strong></span>',row.glyph,"finding",id,{pressed:key===id,cl:"btn mg-finding "+row.tone})).join("")+'</div>'+
    '<section class="mg-security-detail" aria-label="Selected permission finding"><div class="mg-sectionbar"><div><h3>'+item.title+'</h3><p>'+item.detail+'</p></div>'+
    '<span class="mg-status '+item.tone+'">'+icon(item.glyph)+' '+item.caption+'</span></div>'+
    mgFindingGraph(item)+
    '<div class="mg-audit"><div><small>Evidence source</small><b>'+item.source+'</b></div><div><small>Coverage</small><b>'+item.coverage+'</b></div></div>'+
    '<div class="rel-strip"><span>'+icon("file")+' '+item.state+'</span><div class="rel-controls">'+
    relButton("Source receipt","file","security-source")+(key==="verified"?relButton("Review removal proposal","lock","removal"):"")+'</div></div></section></div></div></section>');
}
function mgChatRecord(view){
  if(view==="cost"){
    const mode=mgState.cost;
    const summary=mode==="partial"?"The provider export is incomplete. Known lines are visible and the gross and net are unavailable.":
      mode==="estimate"?"The settled gross is "+mgMoney(mgGross)+". The sample gross forecast is "+mgMoney(mgProjected[0])+"–"+mgMoney(mgProjected[1])+". The forecast is separate from the settled export.":
      "Settled gross is "+mgMoney(mgGross)+". After "+mgMoney(mgCredits)+" in credits, net cost is "+mgMoney(mgNet)+".";
    return {label:"ledger-1129 · "+mgCostModes[mode].caption,summary,rows:mgCostRows(mode)};
  }
  const key=mgState.finding,item=mgFindings[key];
  return {label:item.source,summary:item.detail,rows:mgFindingRows(key)};
}
function mgAction(view,action,value,key){
  if(view==="cost"){
    if(action==="rel-cost-mode"&&Object.hasOwn(mgCostModes,value))mgState.cost=value;
    else if(action==="rel-cost-view"&&["chart","table"].includes(value)&&mgState.cost!=="partial")mgState.costView=value;
    else if(action==="rel-cost-source"){relReceipt("Usage export · Sample evidence",mgCostRows(mgState.cost),key);return true;}
    else if(action==="rel-cost-line"){
      const index=Number(value),line=mgCostLines[index];
      if(!Number.isInteger(index)||!line||mgState.cost==="partial"&&index>1)return true;
      relReceipt(line.name+" · Sample charge",[["Source",line.source],["Period","1–29 Nov 2026 UTC"],["Charge",mgMoney(line.amount)+" gross USD"],
        ["Allocation",index===3?"Resource allocation unknown · Resource tag missing":"Ask PAIGE / Release Console / Preview"],
        ["Reservation",index===0?"$40.00 included in Compute":"No reservation attribution shown"]],key);
      return true;
    }else return false;
  }else{
    if(action==="rel-finding"&&Object.hasOwn(mgFindings,value))mgState.finding=value;
    else if(action==="rel-security-source"){
      const name=mgState.finding;relReceipt(mgFindings[name].caption+" finding · Sample evidence",mgFindingRows(name),key);return true;
    }else if(action==="rel-removal"){
      if(mgState.finding!=="verified")return true;
      const item=mgFindings.verified;
      relReceipt("Removal proposal · Read-only review",[
        ["Proposed change","Remove only the Preview deployer grant referenced by authz-118"],["Principal",item.actor],
        ["Target","Ask PAIGE / Release Console / Preview"],["Observed","Preview deployer grant active at 15:00 UTC"],
        ["Proposed result","Preview deployer grant absent. Other scoped grants are outside this proposal."],
        ["Risk and verification","Preview deployments relying on the grant may fail. Verify effective policy after an authorized change."],
        ["Authority","Separate authorized approval required. This fixture cannot apply or verify a change."]],key);return true;
    }else return false;
  }
  render(key);return true;
}

const connectRepository={
  name:"paige-labs / release-console",
  provider:"GitHub · sample provider",
  id:"repo-sample-017",
  branch:"refs/heads/main",
  commit:"e5e72b2f138f8acaf80bf9f99bc941f33083d29c",
  movedCommit:"753a56ecec14a940f38a4e9ee81421abd40e1396",
  manifest:"sha256:b3b570a6ce0247d2502e9fd50038c40eacd9b9f44da9a9d0c536ee9335b78f3a",
  wrongManifest:"sha256:78153852cb19b0b2bb75118c18f0d1645008464265e06d8cc6dcbdfe124d04bb"
};
const connectRepoModes={
  eligible:{caption:"Verified chain",ref:"Protected main",status:"Eligible for review",icon:"check",tone:"good"},
  unreviewed:{caption:"Unreviewed ref",ref:"feature/preview-layout",status:"Binding blocked",icon:"lock",tone:"hold"},
  moved:{caption:"Head moved",ref:"Protected main",status:"Checks required for new head",icon:"clock",tone:"hold"},
  mismatch:{caption:"Artifact mismatch",ref:"Protected main",status:"Artifact rejected",icon:"info",tone:"fail"},
  revoked:{caption:"Revoked connection",ref:"",status:"Source access revoked",icon:"lock",tone:"hold"}
};
const connectEdgeModes={
  consistent:{caption:"Consistent observations",status:"Probes agree on DNS, TLS and route",readout:"4 / 4",icon:"check",tone:"good",note:"Four sample probes returned the same DNS target, certificate and upstream response."},
  mixed:{caption:"Mixed DNS",status:"Match configured DNS",readout:"2 / 4",icon:"info",tone:"hold",note:"Two resolvers still return a different target. Reconcile the configured record and resolver observations before reviewing another change."},
  tls:{caption:"TLS failure",status:"TLS probes validated",readout:"3 / 4",icon:"info",tone:"fail",note:"DNS agrees across the sample. Frankfurt failed certificate validation, so that route could not be tested."},
  ownership:{caption:"Ownership unavailable",status:"Ownership unverified",icon:"lock",tone:"hold",note:"The ownership receipt is unavailable. Configured records and proposed changes are withheld in this sample."}
};
const connectHost="preview.release.example.";
const connectCurrent="edge-v5.release.example.";
const connectCandidate="edge-v6.release.example.";
const connectProbes=[
  {place:"N. Virginia",id:"iad",clock:"15:20:00"},
  {place:"Ohio",id:"cmh",clock:"15:20:08"},
  {place:"Frankfurt",id:"fra",clock:"15:20:12"},
  {place:"Singapore",id:"sin",clock:"15:20:19"}
];
const connectState={repo:"eligible",edge:"consistent",probe:0};
function connectHeader(on){
  const repo=on==="repo";
  return heading(relRoutes[on].title,false,
    relButton(repo?"Domains &amp; Edge":"Repository Connections",repo?"graph":"branch","open",repo?"edge":"repoConnections")+
    (repo?relButton("Repository connections","arrow","open","repoConnections"):relButton("Back to domains","arrow","back")));
}
function connectSourceStage(mode){
  return mode==="unreviewed"?["Source","feature/preview-layout","Branch protection and independent review are unavailable","hold","branch"]:
    ["Source","Protected main","Stable repository and ownership receipt","good","branch"];
}
function connectStages(mode){
  return [
    connectSourceStage(mode),
    mode==="unreviewed"?["Exact-head checks","Evidence unavailable","Required checks are missing for this ref","hold","lock"]:
      mode==="moved"?["Exact-head checks","Checks pending for new head","Previous checks apply to the older commit only","hold","clock"]:
      ["Exact-head checks","2 required checks passed","Independent review and CI use this commit","good","check"],
    mode==="mismatch"?["Artifact","Digest mismatch","Expected manifest differs from observed bytes","fail","box"]:
      ["unreviewed","moved"].includes(mode)?["Artifact","Admission withheld","Source eligibility is required first","hold","box"]:
        ["Artifact","Manifest matched","Fixture digest matches the observed artifact","good","box"]
  ];
}
function connectRepo(){
  const mode=connectState.repo,repo=connectRepository,record=connectRepoModes[mode],revoked=mode==="revoked";
  const stages=revoked?"":connectStages(mode).map(([label,title,detail,tone,glyph],index)=>
    '<li class="cn-stage '+tone+'"><span class="cn-stage-mark">'+icon(glyph)+'</span><div><small>'+label+'</small><h3>'+title+'</h3><p>'+detail+'</p></div>'+
    relButton("Receipt","file","repo-source",String(index),{title:"Inspect "+label+" receipt"})+'</li>').join("");
  const body=revoked?'<div class="cn-empty">'+icon("lock")+'<h2 id="cn-repo-title">Source access revoked</h2><p>This sample no longer exposes repository identity, refs, checks or artifacts.</p></div>':
    '<div class="cn-layout"><section class="cn-commit '+record.tone+'"><div class="cn-commit-head">'+icon("branch")+' <span>'+repo.name+'</span>'+tag(record.ref,"lock")+'</div>'+
    '<div class="cn-commit-id"><small>'+(mode==="unreviewed"?"Commit evidence":"Commit · full SHA in receipt")+'</small><strong class="mono">'+(mode==="unreviewed"?"Unavailable":(mode==="moved"?repo.movedCommit:repo.commit).slice(0,7))+'</strong></div>'+
    '<p>'+(mode==="mismatch"?"The source checks passed. The observed artifact is a different digest.":mode==="unreviewed"?"No approved source was established for this ref.":mode==="moved"?"Main is protected. The new head has no matching review or CI receipt.":"One protected commit ties the source, checks and artifact to the same Preview review.")+'</p>'+
    '<div class="cn-commit-end"><span>'+icon(record.icon)+' '+record.status+'</span>'+(mode==="eligible"&&rcLegacyCanReview()?relButton("Review binding","lock","repo-binding"):"")+'</div></section>'+
    '<ol class="cn-chain" aria-label="Source, check and artifact evidence">'+stages+'</ol></div>';
  return connectHeader("repo")+relFrame('<section class="rel-board cn-board" aria-labelledby="cn-repo-title">'+
    relContext("Preview",relChoice("Repository evidence scenario",connectRepoModes,"repo-mode",mode))+
    '<div class="rel-inner">'+(revoked?"":'<div class="rel-head"><div><h2 id="cn-repo-title">Source integrity</h2><p>Candidate binding · Release Console / Preview</p></div>'+tag("Sample provider receipts","file","available")+'</div>')+
    body+'<div class="rel-strip"><span>'+icon("lock")+' '+(revoked?"Reconnection requires separate authority.":"Source review · No repository binding changes in this reference.")+'</span></div></div></section>');
}
function connectRepoRows(mode,index){
  if(mode==="revoked")return [["State","Source access revoked"],["Coverage","Repository evidence is withheld"]];
  const repo=connectRepository;
  const rows=[["Target","Ask PAIGE / Release Console / Preview"],["Repository",repo.name+" · "+repo.id],["Provider",repo.provider],["Sample observation","29 Nov 2026 · 15:05 UTC"]];
  if(mode==="unreviewed"){
    rows.push(["Selected ref","refs/heads/feature/preview-layout"],["Risk","Protection and independent review evidence unavailable"],["Admission","Binding and artifact admission withheld"]);
    return rows;
  }
  rows.push(["Exact ref",repo.branch],["Exact commit",mode==="moved"?repo.movedCommit:repo.commit]);
  if(mode==="moved"&&index!==0){
    rows.push(["Earlier checked commit",repo.commit],["Admission","Withheld · current head requires matching review and CI evidence"]);
    return rows;
  }
  if(index===0)rows.push(["Ownership","repo-owner-017 · Fixture ownership matched"],["Protection","branch-policy-019 · main protected"]);
  if(index===1)rows.push(["Independent review","review-042 · Non-author sample review for this commit"],["Build check","ci-118/build · Passed for this exact commit"],["Test check","ci-118/test · Passed for this exact commit"],["Authority","Checks qualify evidence for review. No provider mutation is authorized."]);
  if(index===2)rows.push(["Build receipt","build-118 · Built from this exact commit"],["Expected manifest",repo.manifest],["Observed artifact",mode==="mismatch"?repo.wrongManifest:repo.manifest],
    ["Admission",mode==="mismatch"?"Rejected · observed and expected digests differ":"Digest matched · candidate eligible for review"]);
  return rows;
}
function connectProbe(mode,point){
  const record=connectProbes[point];
  const different=mode==="mixed"&&point>=2;
  const tlsFailed=mode==="tls"&&point===2;
  return {...record,dns:different?connectCandidate:connectCurrent,
    dnsLabel:different?"Different target":"Expected target",
    cached:different?240:300,
    tls:tlsFailed?"Name mismatch":"Valid",
    edge:tlsFailed?"Unobserved":different?"v6 · 200":"v5 · 200",
    style:tlsFailed?"fail":different?"hold":"good"};
}
function connectEdgeRows(mode,index){
  if(mode==="ownership")return [["State","Ownership unverified"],["Coverage","No owner or configured record receipt available"]];
  const p=connectProbe(mode,index);
  return [["Probe",p.place+" · "+p.id],["Source","edge-probe-1129-"+p.id],["Observed","29 Nov 2026 · "+p.clock+" UTC"],
    ["Record",connectHost+" · CNAME"],["Configured target",connectCurrent],["Resolver target",p.dns],["Remaining TTL",p.cached+" seconds · sample resolver"],
    ["TLS",p.tls==="Valid"?"cert-preview-017 · Hostname coverage matched · Valid through 29 Dec 2026":p.tls+" · cert-edge-alt did not cover preview.release.example"],
    ["Routing",p.edge==="Unobserved"?"Unobserved · TLS validation failed":p.edge+" · Sample health endpoint returned 200"]];
}
function connectProbeTable(mode){
  return '<div class="cn-table-region"><table class="cn-probes"><caption>Regional observation sample · 29 Nov 2026 UTC</caption>'+
    '<thead><tr><th scope="col">Probe</th><th scope="col">DNS</th><th scope="col">TLS</th><th scope="col">Route</th></tr></thead>'+
    '<tbody>'+connectProbes.map((_,index)=>{
      const p=connectProbe(mode,index);
      const display=relButton(p.place,"","edge-probe",String(index),{title:"Inspect "+p.place+" probe receipt",cl:"btn cn-probe-name"});
      return '<tr><th scope="row">'+display+'</th><td><span class="cn-tone '+(p.dnsLabel==="Different target"?"hold":"good")+'">'+p.dnsLabel+'</span></td>'+
        '<td><span class="cn-tone '+(p.tls==="Valid"?"good":"fail")+'">'+p.tls+'</span></td><td><span class="cn-tone '+(p.edge==="Unobserved"?"hold":p.style)+'">'+p.edge+'</span></td></tr>';
    }).join("")+'</tbody></table></div>';
}
function connectEdge(){
  const mode=connectState.edge,record=connectEdgeModes[mode],held=mode==="ownership";
  const board=held?'<div class="cn-empty">'+icon("lock")+'<h2 id="cn-edge-title">Ownership receipt unavailable</h2><p>Record details and change review become available only after ownership is verified.</p></div>':
    '<div class="cn-edge"><div class="cn-edge-head"><div><small>Configured DNS record · CNAME</small><h3 class="mono">'+connectHost+'</h3><p>'+connectCurrent+' · TTL 300 s</p></div>'+
      '<div class="cn-edge-score '+record.tone+'"><strong class="mono">'+record.readout+'</strong><span>'+icon(record.icon)+' '+record.status+'</span></div>'+
      '<div class="rel-controls">'+relButton("Record receipt","file","edge-record")+(mode==="consistent"?relButton("Review DNS change","branch","edge-diff"):"")+'</div></div>'+
      connectProbeTable(mode)+'</div>';
  return connectHeader("edge")+relFrame('<section class="rel-board cn-board" aria-labelledby="cn-edge-title">'+
    relContext("Preview",relChoice("Domain evidence scenario",connectEdgeModes,"edge-mode",mode))+
    '<div class="rel-inner">'+(held?"":'<div class="rel-head"><div><h2 id="cn-edge-title">Edge observations</h2><p>'+record.note+'</p></div>'+tag("Read-only sample","lock","available")+'</div>')+
    board+'<div class="rel-strip"><span>'+icon("lock")+' '+(held?"Ownership must be re-established before any change.":"Observed probe results apply to the sample window only.")+'</span></div></div></section>');
}
function connectChatRecord(view){
  if(view==="repo"){
    const mode=connectState.repo;
    return {label:mode==="revoked"?"Source access unavailable":"Repository evidence · "+connectRepoModes[mode].caption,
      summary:mode==="revoked"?"Repository access is revoked in this sample. I cannot inspect its sources or artifacts.":connectStages(mode)[2][2],
      rows:connectRepoRows(mode,2)};
  }
  const mode=connectState.edge;
  return {label:mode==="ownership"?"Ownership receipt unavailable":"Edge probe · "+connectProbes[connectState.probe].place,
    summary:connectEdgeModes[mode].note,rows:connectEdgeRows(mode,connectState.probe)};
}
function connectAction(view,action,value,key){
  if(view==="repo"){
    const mode=connectState.repo;
    if(action==="rel-repo-mode"&&Object.hasOwn(connectRepoModes,value)){
      connectState.repo=value;
      if(value==="revoked"){relClearSubject();rcClearEvidence(true);dpClearEvidence(true);}
    }else if(action==="rel-repo-source"){
      const index=Number(value);
      if(mode==="revoked"||![0,1,2].includes(index))return true;
      relReceipt(connectStages(mode)[index][0]+" · Sample evidence",connectRepoRows(mode,index),key);
      return true;
    }else if(action==="rel-repo-binding"){
      if(mode!=="eligible"||!rcLegacyCanReview())return true;
      const rows=connectRepoRows(mode,2);
      rows.push(["Proposed binding","Read reviewed main for private Preview · no write or production access"],
        ["Authority","Independent review and exact-head CI are evidence. Separate scoped authorization required for binding."]);
      relReceipt("Repository binding · Read-only review",rows,key);
      return true;
    }else return false;
  }else{
    const mode=connectState.edge;
    if(action==="rel-edge-mode"&&Object.hasOwn(connectEdgeModes,value)){
      connectState.edge=value;connectState.probe=0;
      if(value==="ownership")relClearSubject();
    }else if(action==="rel-edge-probe"){
      const index=Number(value);
      if(mode==="ownership"||!Number.isInteger(index)||!connectProbes[index])return true;
      connectState.probe=index;
      relReceipt(connectProbes[index].place+" · Sample probe receipt",connectEdgeRows(mode,index),key);return true;
    }else if(action==="rel-edge-record"){
      if(mode==="ownership")return true;
      relReceipt("Configured record · Sample evidence",[
        ["Ownership","owner-domain-017 · DNS TXT ownership proof for preview.release.example"],["Ownership observed","29 Nov 2026 · 15:18:04 UTC · verification token masked"],
        ["Record",connectHost+" · CNAME"],["Configured value",connectCurrent],["TTL","300 seconds"],
        ["Configuration source","dns-record-1129 · 29 Nov 2026 · 15:19 UTC"],["Authoritative observation","auth-dns-1129 · 15:19:20 UTC · "+connectCurrent],
        ["Observation limit","The registry receipt establishes configuration, not all resolver results. Compare regional probes."],
        ["Target environment","Ask PAIGE / Release Console / Preview"]],key);
      return true;
    }else if(action==="rel-edge-diff"){
      if(mode!=="consistent")return true;
      relReceipt("DNS change · Read-only proposal",[
        ["Exact record",connectHost+" · CNAME · TTL 300 seconds"],
        ["Observed configuration",connectCurrent],["Proposed value",connectCandidate],
        ["Scope","Ask PAIGE / Release Console / Preview · one record"],
        ["Dependencies","Candidate v6 TLS and route health are unverified."],
        ["Expected impact","Recursive caches may retain v5 while the 300-second TTL runs. Resolver convergence can vary."],
        ["Recovery","Restore the previous CNAME value under approved authority and verify DNS, TLS and route separately."],
        ["Cost and authority","No cost evidence. Separate approval required. This sample changes no provider records."]],key);
      return true;
    }else return false;
  }
  render(key);return true;
}

const deliveryBase="/api/cloud/v1/organizations/{organization}/projects";
const deliveryEnv=deliveryBase+"/{project}/applications/{application}/environments/{environment}";
const deliveryOps={
  projects:{caption:"List projects",id:"registry.projects.list",method:"GET",path:deliveryBase,
    authority:"An active Cloud account session with organization membership and project grants.",limit:"Scope follows current grants. Numeric quota is unverified.",kind:"Catalog source reference"},
  binding:{caption:"Read repository binding",id:"repository.binding.read",method:"GET",path:deliveryEnv+"/repository-binding",
    authority:"An active Cloud account session and project grant for the registered environment.",limit:"The repository provider grant is separate from this catalog read.",kind:"Catalog source reference"},
  health:{caption:"Inspect workload",id:"workload.inspection.read",method:"POST",path:deliveryEnv+"/inspection",
    authority:"A bound workload, scoped decision and available inspection quota.",limit:"Catalog entry appears only when observation support is supplied. Request method does not grant authority.",kind:"Conditional source reference"}
};
const deliveryAdapters={
  api:{caption:"HTTP API",glyph:"branch",status:"Source catalog",tone:"source",detail:"Cloud’s versioned session catalog declares this contract. Runtime qualification is per operation and caller."},
  sdk:{caption:"SDK",glyph:"box",status:"Unqualified",tone:"hold",detail:"A future SDK must use the same operation ID and authority. No qualified package is represented here."},
  cli:{caption:"CLI",glyph:"list",status:"Unqualified",tone:"hold",detail:"A CLI requires a separate scoped client identity and a qualified versioned adapter."},
  mcp:{caption:"MCP",glyph:"graph",status:"Unqualified",tone:"hold",detail:"A qualified MCP adapter needs its own audience and the original gateway’s invocation checks."},
  events:{caption:"Events",glyph:"pulse",status:"Unqualified",tone:"hold",detail:"Event transport requires a scoped subscriber and a qualified delivery, replay and revocation contract."}
};
const deliveryCallers={
  human:{caption:"Account session",status:"Browser account session · source reference",note:"The catalog declares cloud-account-session. Use an authorized signed-in session for its declared reads."},
  agent:{caption:"Engineering agent",status:"Separate identity required",note:"The engineering agent needs a short-lived scoped identity. Browser-session credentials are ineligible."},
  workload:{caption:"Hosted workload",status:"Separate identity required",note:"The hosted workload needs its own identity, distinct from the operator and engineering agent."}
};
const deliveryRuns={
  verified:{caption:"Verified",status:"Health verified",tone:"good",note:"The Preview health readback passed. A separate receipt confirms lease cleanup.",
    authority:[["Plan sealed","15:08:00","plan-health-r2"],["Owner approved","15:08:14","approval-health-042"]],
    execution:[["Queued","15:08:15","queue-042"],["Lease acquired","15:08:19","lease-042"],["Dispatched","15:08:20","dispatch-042"],["Working","15:08:24","working-042"]],
    evidence:[["Health verified","15:08:38","readback-042"],["Lease cleanup verified","15:08:45","cleanup-042"]]},
  active:{caption:"Active",status:"Working",tone:"active",note:"A working receipt is present. A terminal observation has not arrived.",
    authority:[["Plan sealed","15:08:00","plan-health-r2"],["Owner approved","15:08:14","approval-health-042"]],
    execution:[["Queued","15:08:15","queue-042"],["Lease acquired","15:08:19","lease-042"],["Dispatched","15:08:20","dispatch-042"],["Working","15:08:24","working-042"]],
    evidence:[["Result pending","",""]]},
  blocked:{caption:"Approval expired",status:"Blocked",tone:"hold",note:"The scheduler rejected admission after the approval expired. No dispatch receipt exists.",
    authority:[["Plan sealed","15:08:00","plan-health-r2"],["Owner approved","15:08:14","approval-health-042"],["Approval expired","15:30:00","expiry-042"]],
    execution:[["Admission denied","15:30:02","deny-042"]],evidence:[["No operation admitted","",""]]},
  canceled:{caption:"Canceled",status:"Canceled",tone:"hold",note:"The queue confirmed cancellation before dispatch.",
    authority:[["Plan sealed","15:08:00","plan-health-r2"],["Owner approved","15:08:14","approval-health-042"]],
    execution:[["Queued","15:08:15","queue-042"],["Stop requested","15:08:17","request-stop-042"],["Canceled before dispatch","15:08:18","cancel-042"]],
    evidence:[["No dispatch recorded","",""]]},
  unknown:{caption:"Outcome unknown",status:"Unknown",tone:"fail",note:"Dispatch was accepted. Terminal work, health and lease cleanup are unverified. Reconcile the existing operation before retry.",
    authority:[["Plan sealed","15:08:00","plan-health-r2"],["Owner approved","15:08:14","approval-health-042"]],
    execution:[["Queued","15:08:15","queue-042"],["Lease acquired","15:08:19","lease-042"],["Dispatched","15:08:20","dispatch-042"]],
    evidence:[["Readback unavailable","15:09:00","observation-gap-042"]]}
};
const deliveryState={op:"health",adapter:"api",caller:"human",run:"verified"};
const deliveryLanes=[
  ["authority","Authority","shield","Trust / Spine"],["execution","Operation","pulse","Work / Harness / Orchestration"],
  ["evidence","Evidence","file","Rail"]
];
function deliveryHeader(view){
  const isApi=view==="developer";
  return heading(relRoutes[view].title,false,
    relButton(isApi?"Agent Execution":"Developer Platform",isApi?"paige":"branch","open",isApi?"execution":"developer")+
    relButton(isApi?"Back to developer overview":"Back to execution overview","arrow","back"));
}
function deliveryOperationRows(){
  const op=deliveryOps[deliveryState.op];
  return [["Source","developer-capabilities.mjs · PAIGE Cloud source at aa4a98197f873de5692ae29898177c6274e6326c"],["Schema","paige.cloud.developer-capabilities.v1"],
    ["Operation ID",op.id],["Method and path",op.method+" "+op.path],["Authority",op.authority],
    ["Limits / conditions",op.limit],["Qualification","Source-defined reference. This view does not test or invoke the operation."]];
}
function deliveryClient(){
  const caller=deliveryCallers[deliveryState.caller];
  if(deliveryState.adapter!=="api"&&deliveryState.caller==="human")return {...caller,status:"No qualified account-session access for this adapter",note:"A browser account session belongs to the private Cloud API. It provides no adapter credential."};
  return caller;
}
function deliveryIdentityRows(){
  const caller=deliveryClient(),adapter=deliveryAdapters[deliveryState.adapter];
  return [["Caller",caller.caption],["Reference state",caller.status],["Authority",caller.note],["Selected interface",adapter.caption],
    ["Adapter status",adapter.status],["Credentials","No keys, bearer tokens, browser cookies or issued identities in the prototype."]];
}
function deliveryDeveloper(){
  const op=deliveryOps[deliveryState.op], adapter=deliveryAdapters[deliveryState.adapter], caller=deliveryClient();
  const tabs=relChoice("Reference operations",deliveryOps,"dev-operation",deliveryState.op);
  const adapters='<div class="de-adapters" role="group" aria-label="Access interfaces">'+Object.entries(deliveryAdapters).map(([id,item])=>
    relButton('<span class="de-adapter-copy"><strong>'+item.caption+'</strong><small>'+item.status+'</small></span>',item.glyph,"dev-adapter",id,
      {pressed:deliveryState.adapter===id,cl:"btn de-adapter "+item.tone})).join("")+'</div>';
  return deliveryHeader("developer")+relFrame('<section class="rel-board de-board" aria-labelledby="de-catalog-title">'+
    relContext("Preview",tabs)+'<div class="rel-inner"><div class="rel-head"><div><h2 id="de-catalog-title">Private operation catalog</h2><p>Three source-selected examples · Versioned Cloud account-session contract</p></div>'+tag("Source reference","file","available")+'</div>'+
    '<div class="de-catalog"><section class="de-contract"><div class="de-contract-top"><strong class="mono">v1</strong><div><small>'+op.kind+'</small><h3>'+op.caption+'</h3></div></div>'+
    '<div class="de-method"><span>'+op.method+'</span><div><code>'+op.path.replaceAll("/","/<wbr>")+'</code><small class="mono">'+op.id+'</small></div></div>'+
    '<div class="de-contract-authority"><b>Required authority</b><p>'+op.authority+'</p><small>'+op.limit+'</small></div>'+
    '<div class="de-foot"><span>'+icon("lock")+' Contract reference only</span>'+relButton("Source receipt","file","dev-source")+'</div></section>'+
    '<section class="de-client" aria-label="Client and adapter readiness"><header><h3>Client access</h3><small>Adapters share one contract</small></header>'+
    adapters+'<div class="de-adapter-detail"><b>'+adapter.caption+' · '+adapter.status+'</b><p>'+adapter.detail+'</p></div>'+
    '<div class="de-callers">'+relChoice("Client identity preview",deliveryCallers,"dev-caller",deliveryState.caller)+
    '<b>'+caller.status+'</b><p>'+caller.note+'</p>'+relButton("Identity receipt","lock","dev-identity")+'</div></section></div></div></section>');
}
function deliveryEvidenceRows(run,lane,index){
  const item=deliveryRuns[run], entry=item[lane][index];
  if(!entry?.[2])return [];
  const source=deliveryLanes.find(([id])=>id===lane)?.[3];
  const admission=lane==="execution"&&["Lease acquired","Dispatched","Working"].includes(entry[0])||lane==="evidence";
  const detail={
    "Plan sealed":"The sealed sample intent is bound to plan-health-r2, scoped read-only to the Preview workload.",
    "Owner approved":"An authenticated sample Owner approved the exact plan revision and expiry.",
    "Approval expired":"Plan-health-r2 passed its approval deadline at 15:30:00 UTC.",
    "Queued":"Work register accepted the bounded inspection objective for eligibility checks.",
    "Lease acquired":"The Preview inspector acquired the bounded two-minute sample lease before dispatch.",
    "Dispatched":"The named Preview inspector workload accepted dispatch under the scoped approval.",
    "Working":"The Preview workload reported that health inspection had started.",
    "Admission denied":"The expired approval could not admit an inspection. No dispatch was recorded.",
    "Stop requested":"A cancellation request was recorded. Request alone did not verify effect.",
    "Canceled before dispatch":"The queue confirmed removal before dispatch. No workload effect was recorded.",
    "Health verified":"An independent sample readback matched the authorized Preview target and returned Healthy.",
    "Lease cleanup verified":"An independent cleanup receipt confirmed the isolated lease was closed.",
    "Readback unavailable":"No terminal result or independent health receipt arrived. Reconcile the existing operation."
  }[entry[0]];
  return [["Receipt",entry[2]],["Recorded","30 Nov 2026 · "+entry[1]+" UTC"],["Event",entry[0]],["Custody reference",source+" · design contract"],
    ["Objective","Preview workload health"],["Target","Ask PAIGE / Release Console / Preview / Release API"],
    ["Plan","plan-health-r2 · Read-only inspection"],["Approval deadline","30 Nov 2026 · 15:30:00 UTC"],["Approver","Workspace Owner · human principal"],
    ["Executor",admission?"preview-inspector · separate workload principal":"Preview inspector identity remains separate from the approval"],
    ["Operation","inspect-preview-042"],["Lease",admission?"lease-preview-042 · "+(entry[0]==="Lease cleanup verified"?"Cleanup verified":"Recorded bounded lease"):"No lease claim in this receipt"],["Evidence",detail]];
}
function deliveryBounds(){
  const run=deliveryState.run;
  const authority=run==="blocked"?"Expired at 15:30 UTC · admission denied":"Workspace Owner · plan-health-r2 · expires 15:30 UTC";
  const lease=run==="blocked"||run==="canceled"?"No lease recorded":run==="verified"?"lease-preview-042 · acquired and cleanup verified":"lease-preview-042 · acquired · cleanup unverified";
  return [["Objective","Preview workload health"],["Scope","Ask PAIGE / Release Console / Preview / Release API"],
    ["Human authority",authority],["Lease evidence",lease],
    ["Execution identity","preview-inspector · isolated read-only workload principal"],
    ["Work limits","One tagged workload read, one two-minute lease. No repository writes, network changes or standing credentials."],
    ["Budget","Sample read-only path. No provider spending authorized by this reference."],
    ["Unknown effect","Reconcile inspect-preview-042 before any retry. A stop request alone does not prove cancellation."]];
}
function deliveryEventLane(lane,name,glyph,owners,run){
  return '<section class="de-lane" data-lane="'+lane+'" aria-label="'+name+' receipts"><div class="de-lane-title"><span>'+icon(glyph)+'</span><div><h3>'+name+'</h3><small>'+owners+'</small></div></div>'+
    '<ol>'+deliveryRuns[run][lane].map(([label,time,receipt],index)=>'<li class="'+(!receipt?"de-pending":"")+'">'+
    (receipt?relButton(label,"file","exec-receipt",lane+"-"+index,{title:"Inspect "+label+" sample receipt"}):'<b>'+label+'</b>')+'<small class="mono">'+(time?time+" UTC":"No receipt")+'</small></li>').join("")+'</ol></section>';
}
function deliveryExecution(){
  const run=deliveryState.run,item=deliveryRuns[run];
  return deliveryHeader("execution")+relFrame('<section class="rel-board de-board" aria-labelledby="de-execution-title">'+
    relContext("Preview",relChoice("Execution evidence scenario",deliveryRuns,"exec-mode",run))+
    '<div class="rel-inner"><div class="rel-head"><div><h2 id="de-execution-title">Preview workload health</h2><p>Operation <span class="mono">inspect-preview-042</span> · 30 Nov 2026 UTC</p></div>'+tag("Sample receipts","file","available")+'</div>'+
    '<div class="de-state '+item.tone+'"><div><strong>'+item.status+'</strong><p>'+item.note+'</p></div>'+
    '<div class="de-identity"><div><small>Approver</small><b>Workspace Owner</b></div><div><small>Workload principal</small><b>preview-inspector</b></div>'+
    relButton("Review scope &amp; limits","lock","exec-bounds")+'</div></div>'+
    '<div class="de-lanes">'+deliveryLanes.map(row=>deliveryEventLane(...row,run)).join("")+'</div>'+
    '<div class="rel-strip"><span>'+icon("file")+' Event times are recorded sample evidence.</span>'+relButton("Stop and recovery policy","shield","exec-stop")+'</div></div></section>');
}
function deliveryChatRecord(view){
  if(view==="developer")return {label:deliveryOps[deliveryState.op].id,summary:deliveryAdapters[deliveryState.adapter].detail,rows:deliveryOperationRows()};
  const run=deliveryState.run,status=deliveryRuns[run],lane=status.evidence[0][2]?"evidence":"execution",index=run==="verified"?0:status[lane].length-1;
  return {label:status[lane][index][2],summary:status.note,rows:deliveryEvidenceRows(run,lane,index)};
}
function deliveryAction(view,action,value,key){
  if(view==="developer"){
    if(action==="rel-dev-operation"&&Object.hasOwn(deliveryOps,value))deliveryState.op=value;
    else if(action==="rel-dev-adapter"&&Object.hasOwn(deliveryAdapters,value))deliveryState.adapter=value;
    else if(action==="rel-dev-caller"&&Object.hasOwn(deliveryCallers,value))deliveryState.caller=value;
    else if(action==="rel-dev-source"){relReceipt("Operation contract · Source reference",deliveryOperationRows(),key);return true;}
    else if(action==="rel-dev-identity"){relReceipt("Client access · Qualification reference",deliveryIdentityRows(),key);return true;}
    else return false;
  }else{
    const run=deliveryState.run;
    if(action==="rel-exec-mode"&&Object.hasOwn(deliveryRuns,value))deliveryState.run=value;
    else if(action==="rel-exec-bounds"){relReceipt("Scope and limits · Design reference",deliveryBounds(),key);return true;}
    else if(action==="rel-exec-stop"){
      relReceipt("Stop and recovery · Read-only policy",[
        ["Operation","inspect-preview-042"],["Observed state",deliveryRuns[run].status],["Intent","A stop request asks the operation owner to reconcile work."],
        ["Verified effect","Cancellation requires a separate receipt. Unknown outcomes keep the existing operation ID until reconciled."],
        ["Authority","Stop policy reference only. There is no runtime control in this fixture."]],key);return true;
    }else if(action==="rel-exec-receipt"){
      const [lane,index]=String(value).split("-");
      if(!deliveryLanes.some(([id])=>id===lane)||!deliveryRuns[run][lane][Number(index)]?.[2])return true;
      relReceipt("Operation evidence · Sample receipt",deliveryEvidenceRows(run,lane,Number(index)),key);return true;
    }else return false;
  }
  render(key);return true;
}

const cfScope="Ask PAIGE / Release Console / Preview";
const cfConsumed={revision:12,level:"warn",timeout:2000};
const cfInitial={revision:13,level:"info",timeout:2500};
const cfConfigModes={observed:{caption:"Serving readback"},unknown:{caption:"Consumption unknown"}};
const cfReference={prior:"vault-ref-028:rev-1",successor:"vault-ref-028:rev-2",attachment:"attach-028 · 29 Nov 2026 · 15:33 UTC"};
const cfSecretModes={
  planned:{caption:"Rotation review",state:"Retirement held",tone:"hold",note:"The successor reference is proposed. Keep the current reference until every required reader verifies it."},
  unknown:{caption:"Usage unverified",state:"Retirement held",tone:"hold",note:"The successor was attached in the sample. A required reader has no verifiable readback."},
  verified:{caption:"Rotation verified",state:"Retirement verified",tone:"good",note:"Two required readers verified the successor before a separate retirement receipt closed the previous reference."},
  restricted:{caption:"Access restricted",state:"Access restricted",tone:"hold",note:"This scope exposes no reference identities, reader metadata or rotation receipts."}
};
const cfState={config:"observed",saved:{...cfInitial},draft:null,review:null,error:"",secret:"planned"};
const cfConfigFields=[["Log level","level"],["Request timeout","timeout"]];
const cfFormat=(id,value)=>id==="timeout"?value+" ms":value;
function cfHeader(view){
  const config=view==="config";
  return heading(relRoutes[view].title,false,
    relButton(config?"Secrets &amp; Credentials":"Configuration",config?"lock":"grid","open",config?"secrets":"config")+
    relButton(config?"Back to configuration overview":"Back to secrets overview","arrow","back"));
}
function cfRevision(label,record,glyph,style){
  const value=record?"r"+record.revision:"Unknown";
  const note=style==="saved"?(cfState.saved.simulated?"Local design simulation":"Saved sample snapshot"):
    record?"Release v5 · serving-preview-046":"Latest consumption readback unavailable";
  return '<section class="cf-revision '+style+(!record?" unknown":"")+'"><div class="cf-revision-label">'+icon(glyph)+' '+label+'</div><strong class="mono">'+value+'</strong><p>'+note+'</p></section>';
}
function cfSavedRows(){
  const s=cfState.saved;
  return [["Scope",cfScope],["Saved revision","r"+s.revision],["Log level",s.level],["Request timeout",s.timeout+" ms"],
    ["Source",s.simulated?(s.source||"Local save simulation")+" · no provider record":s.revision===13?"cfg-13 · sample snapshot at 15:13 UTC":"cfg-concurrent-"+s.revision+" · recurring sample of another save"],
    ["Serving effect","Saving alone does not change the release binding."]];
}
function cfConsumedRows(){
  return cfState.config==="unknown"?[["Scope",cfScope],["Result","Consumption unverified"],["Missing evidence","Latest serving configuration readback unavailable"]]
    :[["Scope",cfScope],["Release","v5"],["Consumed pin","r12"],["Log level","warn"],["Request timeout","2000 ms"],
    ["Source","serving-preview-046 · 29 Nov 2026 · 15:12 UTC"]];
}
function cfSettings(){
  const known=cfState.config==="observed";
  return '<table class="cf-settings"><caption>Non-secret settings</caption><thead><tr><th scope="col">Setting</th><th scope="col">Consumed · '+(known?"r12":"unverified")+
    '</th><th scope="col">Saved · r'+cfState.saved.revision+'</th></tr></thead><tbody>'+
    cfConfigFields.map(([label,id])=>'<tr><th scope="row">'+label+'</th><td>'+(known?cfFormat(id,cfConsumed[id]):"Unverified")+
      '</td><td>'+cfFormat(id,cfState.saved[id])+'</td></tr>').join("")+'</tbody></table>';
}
function cfDraftView(){
  const d=cfState.draft;
  if(!d)return "";
  const conflict=d.base!==cfState.saved.revision;
  return '<section class="cf-edit" aria-labelledby="cf-edit-title"><div class="cf-edit-head"><div><h3 id="cf-edit-title">Local draft</h3><p>Editing against saved r'+d.base+'</p></div>'+
    (conflict?tag("Saved revision changed","clock","stale"):"")+'</div>'+
    '<div class="cf-edit-fields"><label for="cf-level">Log level<select id="cf-level">'+["error","warn","info"].map(v=>'<option value="'+v+'"'+(d.level===v?" selected":"")+'>'+v+'</option>').join("")+'</select></label>'+
    '<label for="cf-timeout">Request timeout <span>milliseconds</span><input class="field" id="cf-timeout" type="number" inputmode="numeric" min="100" max="30000" step="1" value="'+esc(d.timeout)+'"></label></div>'+
    (conflict?'<p class="cf-conflict" role="alert">Saved r'+cfState.saved.revision+' is newer. Inspect its receipt and rebase before reviewing this draft.</p>':"")+
    (cfState.error?'<p class="cf-conflict" role="alert">'+cfState.error+'</p>':"")+
    '<div class="rel-controls">'+relButton("Discard draft","close","cfg-discard")+
    (conflict?relButton("Inspect new saved revision","file","cfg-saved","",{key:"rel-cfg-conflict-saved"})+relButton("Rebase draft","branch","cfg-rebase"):relButton("Simulate concurrent save","clock","cfg-concurrent"))+
    relButton("Review draft","file","cfg-review","",{disabled:conflict})+'</div></section>';
}
function cfConfig(){
  const consumed=cfState.config==="observed"?cfConsumed:null;
  return cfHeader("config")+relFrame('<section class="rel-board cf-board" aria-labelledby="cf-config-title">'+
    relContext("Preview",relChoice("Consumption evidence scenario",cfConfigModes,"cfg-mode",cfState.config))+
    '<div class="rel-inner"><div class="rel-head"><div><h2 id="cf-config-title">Configuration revisions</h2><p>Release Console · Non-secret settings</p></div>'+tag("Read-only evidence and local draft","file","available")+'</div>'+
    '<div class="cf-revisions">'+cfRevision("Consumed",consumed,"rocket","consumed")+'<div class="cf-boundary">'+icon("lock")+' <span>Release pin</span></div>'+
    cfRevision("Saved",cfState.saved,"file","saved")+'</div>'+
    cfSettings()+cfDraftView()+
    '<div class="rel-strip"><span>'+icon("file")+' Saved settings are bound only through a separately reviewed release.</span><div class="rel-controls">'+
    relButton("Consumed receipt","file","cfg-consumed")+relButton("Saved receipt","file","cfg-saved")+
    (!cfState.draft?relButton("Edit local draft","branch","cfg-edit"):"")+
    (cfState.saved.revision!==13?relButton("Reset sample","clock","cfg-reset"):"")+'</div></div></div></section>');
}
function cfSecretAccess(){return cfState.secret!=="restricted";}
function cfSecretRows(key){
  const mode=cfState.secret;
  if(!cfSecretAccess())return [["Availability","Restricted reference metadata"],["Evidence","No reference data in this projection"]];
  if(key==="readers"){
    const rows=[["Scope",cfScope],["Reader set","release-api and preview-worker · bounded fixture"],
      ["Successor attachment",mode==="planned"?"Proposed · no attachment receipt":cfReference.successor+" · "+cfReference.attachment],
      ["release-api",mode==="planned"?"No successor test":"Matched "+cfReference.successor+" · vault-use-api-027 · 29 Nov 2026 · 15:34 UTC"],
      ["preview-worker",mode==="planned"?"No successor test":mode==="unknown"?"Readback missing · no conclusion":"Matched "+cfReference.successor+" · vault-use-worker-028 · 29 Nov 2026 · 15:35 UTC"]];
    if(mode==="verified")rows.push(["Independent retirement","retire-018 · 29 Nov 2026 · 15:36 UTC · retired "+cfReference.prior]);
    return rows;
  }
  if(key==="rotation")return [["Scope",cfScope],["Reference","preview-connector · opaque sample label"],
    ["Current",cfReference.prior],["Proposed",cfReference.successor+" · no credential value"],
    ["Policy","Vault custodian authorizes new reference and verifies all scoped readers. Separate approval required."],
    ["Recovery","Keep rev 1 eligible until reader verification. A missing readback holds retirement."],
    ["Authority","Planning preview only. No Vault mutation or credential handling."]];
  return [["Scope",cfScope],["Reference","preview-connector · opaque sample label"],
    ["Current state",cfSecretModes[mode].state],["Custody","Original Vault owns rotation, access and resolution"],
    ["Source",mode==="verified"?"vault-ref-028 and retire-018 · sample receipts":"vault-ref-028 · sample reference metadata"],
    ["Exposure","Credential values are omitted from every state"]];
}
function cfSecret(){
  const mode=cfState.secret,item=cfSecretModes[mode],available=cfSecretAccess();
  const verified=mode==="verified";
  const board=available?'<div class="cf-rotation">'+
    '<section class="cf-rotation-end"><span>'+icon("lock")+' Previous</span><h3>Reference rev 1</h3><p>'+(verified?"Retired · confirmed by receipt":"Retained pending successor verification")+'</p></section>'+
    '<div class="cf-rotation-gate '+item.tone+'"><div>'+icon(verified?"check":"lock")+'</div><strong>'+item.state+'</strong></div>'+
    '<section class="cf-rotation-end successor"><span>'+icon("branch")+' Successor</span><h3>Reference rev 2</h3><p>'+(verified?"Two scoped readers verified":mode==="unknown"?"One reader verified · One readback missing":"Proposed · Reader verification pending")+'</p></section></div>'+
    '<div class="cf-secret-provenance"><div><small>Opaque reference</small><b class="mono">preview-connector</b></div><div><small>Custody</small><b>Original Vault</b></div><div><small>Reader verification</small><b>'+(verified?"2 of 2 confirmed":mode==="unknown"?"1 of 2 confirmed":"Awaiting checks")+'</b></div></div>':
    '<div class="cf-empty">'+icon("lock")+'<h2 id="cf-secret-title">Access restricted</h2><p>'+item.note+'</p></div>';
  return cfHeader("secrets")+relFrame('<section class="rel-board cf-board" aria-labelledby="cf-secret-title">'+
    relContext("Preview",relChoice("Reference lifecycle scenario",cfSecretModes,"secret-mode",mode))+
    '<div class="rel-inner">'+(available?'<div class="rel-head"><div><h2 id="cf-secret-title">Reference rotation</h2><p>'+item.note+'</p></div>'+tag("Metadata only","lock","available")+'</div>':"")+
    board+(available?'<div class="rel-strip"><span>'+icon("lock")+' Reference values are managed in Vault.</span><div class="rel-controls">'+
      relButton("Reference receipt","file","secret-source","reference")+relButton("Reader evidence","file","secret-source","readers")+
      (mode==="planned"?relButton("Review rotation","branch","secret-source","rotation"):"")+'</div></div>':"")+'</div></section>');
}
function cfChatRecord(view){
  if(view==="config")return {label:"Saved r"+cfState.saved.revision+" · Configuration",summary:"The saved revision and independently observed consumption are separate evidence.",rows:cfSavedRows()};
  return {label:cfSecretAccess()?"Reference lifecycle · Metadata only":"Reference metadata unavailable",summary:cfSecretModes[cfState.secret].note,rows:cfSecretRows("reference")};
}
function cfSecretChat(){
  const reply=comm().relReply,available=cfSecretAccess();
  return '<div class="inspect-body convo"><div class="context-chip">'+tag(esc(convoScope()),"lock","available")+'</div><div class="inline-note">'+icon("lock")+' Structured questions · Metadata only</div>'+
    '<div class="convo-log" aria-label="Credential reference assistance" role="region" tabindex="0">'+
    (available?(reply?'<article class="registry-turn"><div class="response"><strong>PAIGE · sample evidence</strong><p>'+esc(reply.record.summary)+'</p>'+relButton("Reply evidence","file","chat-source")+'</div></article>':
    '<p class="response">Ask about the selected reference lifecycle and reader evidence.</p>'):'<p class="response">Reference access is restricted in this sample.</p>')+'</div>'+
    (available?'<div class="rel-controls">'+relButton("Explain rotation status","paige","reply")+'</div>':"")+'</div>';
}
function cfReviewDraft(key){
  const d=cfState.draft,t=Number(d.timeout);
  if(!["error","warn","info"].includes(d.level)||!Number.isInteger(t)||t<100||t>30000){
    cfState.error="Enter a whole-number timeout from 100 to 30,000 milliseconds.";
    render(key);return;
  }
  if(cfState.error){cfState.error="";render(key);}
  cfState.review=Object.freeze({base:d.base,level:d.level,timeout:t});
  const rows=[["Scope",cfScope],["Draft base","r"+d.base],["Log level",cfState.saved.level+" → "+d.level],
    ["Request timeout",cfState.saved.timeout+" → "+t+" ms"],
    ["Effect","Local saved revision only. Configuration consumption stays unchanged."],["Authority","The operating product requires a separately authorized save."]];
  showDialog("Review non-secret draft",'<div class="ib-dialog">'+facts(rows.map(([label,value])=>[label,esc(value)]))+
    relButton("Simulate save","check","cfg-save")+'</div>',key,"#dialog-title");
}
function cfAction(view,action,value,key){
  if(view==="secrets"){
    if(action==="rel-secret-mode"&&Object.hasOwn(cfSecretModes,value)){
      if(value!==cfState.secret)relClearSubject();
      cfState.secret=value;render(key);return true;
    }
    if(action==="rel-secret-source"){
      if(!cfSecretAccess()||!["reference","readers","rotation"].includes(value)||(value==="rotation"&&cfState.secret!=="planned"))return true;
      relReceipt(value==="rotation"?"Rotation proposal · Read-only review":value==="readers"?"Reader verification · Sample evidence":"Opaque reference · Sample evidence",cfSecretRows(value),key);return true;
    }
    return false;
  }
  switch(action){
    case "rel-cfg-mode":if(Object.hasOwn(cfConfigModes,value))cfState.config=value;break;
    case "rel-cfg-saved":relReceipt("Saved configuration · Sample evidence",cfSavedRows(),key);return true;
    case "rel-cfg-consumed":relReceipt("Consumed configuration · Sample evidence",cfConsumedRows(),key);return true;
    case "rel-cfg-edit":
      cfState.draft={base:cfState.saved.revision,baseValues:{...cfState.saved},level:cfState.saved.level,timeout:String(cfState.saved.timeout)};
      cfState.error="";key="cf-level";break;
    case "rel-cfg-discard":cfState.draft=null;cfState.review=null;cfState.error="";key="rel-cfg-edit";break;
    case "rel-cfg-concurrent":
      if(!cfState.draft||cfState.draft.base!==cfState.saved.revision)return true;
      cfState.saved={...cfState.saved,revision:cfState.saved.revision+1,timeout:3000,simulated:true,source:"Concurrent-save simulation"};cfState.review=null;key="rel-cfg-rebase";break;
    case "rel-cfg-rebase":
      if(!cfState.draft)return true;
      for(const [,field] of cfConfigFields){
        if(String(cfState.draft[field])===String(cfState.draft.baseValues[field]))cfState.draft[field]=String(cfState.saved[field]);
      }
      cfState.draft.base=cfState.saved.revision;cfState.draft.baseValues={...cfState.saved};
      cfState.review=null;cfState.error="";key="rel-cfg-review";break;
    case "rel-cfg-review":
      if(!cfState.draft||cfState.draft.base!==cfState.saved.revision)return true;
      cfReviewDraft(key);return true;
    case "rel-cfg-save": {
      const draft=cfState.review;
      if(!draft||!modal.open||!modal.querySelector("[data-key=rel-cfg-save]")||draft.base!==cfState.saved.revision)return true;
      cfState.saved={revision:draft.base+1,level:draft.level,timeout:draft.timeout,simulated:true};
      cfState.draft=null;cfState.review=null;cfState.error="";closeDialog();key="rel-cfg-saved";
      announce("Saved sample revision changed. Serving pin unchanged.");
      break;
    }
    case "rel-cfg-reset":
      cfState.saved={...cfInitial};cfState.draft=null;cfState.review=null;cfState.error="";key="rel-cfg-edit";break;
    default:return false;
  }
  render(key);
  if(key==="cf-level")document.getElementById(key)?.focus({preventScroll:true});
  return true;
}
function cfCaptureDraft(event){
  if(relView()!=="config"||!cfState.draft)return;
  if(event.target.id==="cf-level")cfState.draft.level=event.target.value;
  if(event.target.id==="cf-timeout")cfState.draft.timeout=event.target.value;
}
document.addEventListener("input",cfCaptureDraft);
document.addEventListener("change",cfCaptureDraft);

const dataScope="Ask PAIGE / Release Console / Preview";
const dataDbName="Console database";
const dataModes={verified:{caption:"Verified backup"},gap:{caption:"Backup coverage gap"},restricted:{caption:"Access restricted"}};
const dataStorageModes={observed:{caption:"Observed inventory"},partial:{caption:"Coverage incomplete"},restricted:{caption:"Access restricted"}};
const dataPoints=[
  {id:"db-backup-1400",time:"14:00",label:"Base backup",state:"verified",proof:"integrity-db-1400",verifiedAt:"14:04",checksum:"sha256:57c3462eccd37459810a3afea56d8d709568a8b789083d3ae5dc25674aa7090e"},
  {id:"db-point-1420",time:"14:20",label:"Recovery gap",state:"gap",proof:"coverage-db-1420"},
  {id:"db-backup-1440",time:"14:40",label:"Backup verified",state:"verified",proof:"integrity-db-1440",verifiedAt:"14:44",checksum:"sha256:52530a5536d37c72fb58ba4105a8246d5cc62b6b2254f6cd4e9341ed969f5d4d"}
];
const dataStorageTiers=[["Standard",152,"standard"],["Infrequent",56,"infrequent"],["Archive",32,"archive"]];
const dataCohorts=[["Eligible",28,"older versions · retention minimum met"],["On hold",8,"retention hold blocks transition"],["Unknown",4,"hold evidence unavailable"]];
const dataObservedSizes=dataStorageTiers.map(([,size])=>size);
const dataTotal=dataObservedSizes.reduce((total,size)=>total+size,0);
const dataMove=dataCohorts[0][1];
const dataSimulation=[dataObservedSizes[0]-dataMove,dataObservedSizes[1]+dataMove,dataObservedSizes[2]];
const dataState={database:"verified",point:2,storage:"observed",simulation:false,rehearsal:null};
const dataDatabaseOpen=()=>dataState.database!=="restricted";
const dataStorageOpen=()=>dataState.storage!=="restricted";
const dataPointStatus=()=>backupStatus(dataPoints[dataState.point]).tone;
const dataDatabaseEligible=()=>backupListed()&&dataPointStatus()==="good";
const dataAge=point=>{const [hours,minutes]=point.time.split(":").map(Number);return 15*60+12-(hours*60+minutes);};
function dataHeader(view){
  const db=view==="database";
  return heading(relRoutes[view].title,false,relButton(db?"Object Storage":"Databases",db?"box":"grid","open",db?"storage":"database")+
    relButton(db?"Back to databases":"Back to storage","arrow","back"));
}
function dataEmpty(title,text){
  return '<div class="da-empty">'+icon("lock")+'<h2 id="'+title+'">Access restricted</h2><p>'+text+'</p></div>';
}
function dataDatabaseRows(kind){
  if(!dataDatabaseOpen())return [["State","Database access restricted"]];
  if(kind==="health")return [["Scope",dataScope+" / "+dataDbName],["Identity","db-preview-07 · PostgreSQL sample"],["Observed","30 Nov 2026 · 15:12 UTC"],
    ["Health","Read probe passed · 12 ms p95 from the 5-minute sample · 120 reads"],["Source","db-health-0712"],["Limit","Health evidence is independent of backup coverage or restore readiness."]];
  if(kind==="access")return [["Scope",dataScope+" / "+dataDbName],["Identity","db-preview-07"],["Principal","release-api workload"],
    ["Observed grant","App reader role · scoped metadata"],["Observed","30 Nov 2026 · 15:10 UTC"],["Source","db-grants-0710"],
    ["Allowed view","Grant and role metadata. No credentials, table rows or new privileges."]];
  if(!backupListed())return [["Status",backupAllowed()?"No backup inventory":"Backup access restricted"]];
  const point=dataPoints[dataState.point],eligible=dataDatabaseEligible(),state=dataPointStatus();
  return [["Scope",dataScope+" / "+dataDbName],["Database identity","db-preview-07"],
    ["Recovery point",point.id+" · 30 Nov 2026 · "+point.time+" UTC"],["Coverage",state==="stale"?"Historical integrity evidence. Refresh inventory and policy.":eligible?"Snapshot checksum verified in the sample":"Required backup evidence unavailable"],
    ["Source",state==="gap"&&point.state==="verified"?"Integrity observation missing":point.proof],
    ...(state!=="gap"?[["Snapshot checksum",point.checksum],["Integrity verified","30 Nov 2026 · "+point.verifiedAt+" UTC · "+point.proof]]:[]),
    ["Freshness",eligible?dataAge(point)+" min old at the 15:12 UTC sample observation":state==="stale"?"Historical only · current inventory unavailable":"No backup age available from qualified evidence"],
    ["Eligibility",eligible?"Eligible to review an isolated rehearsal":"Hold · Obtain the missing backup evidence before considering a rehearsal"],
    ["Serving effect","Review does not restore or modify the active database."]];
}
function dataDatabase(){
  const available=dataDatabaseOpen(),listed=backupListed(),eligible=dataDatabaseEligible(),current=dataPoints[dataState.point];
  const markers=listed?dataPoints.map((point,index)=>{
    const state=backupStatus(point).tone;
    return '<li>'+relButton('<span class="da-point-copy"><span class="mono">'+point.time+' UTC</span><strong>'+(state==="gap"?"Coverage gap":state==="stale"?"Historical only":point.label)+'</strong></span>',
      state==="gap"?"info":"check","db-point",String(index),{pressed:dataState.point===index,cl:"btn da-point "+state})+'</li>';
  }).join(""):"";
  const board=available?'<div class="da-db-grid"><section class="da-recovery" aria-labelledby="da-timeline"><div class="da-panelhead"><h3 id="da-timeline">Recovery points</h3><small>30 Nov 2026 · UTC</small></div>'+
    (listed?'<ol class="da-timeline">'+markers+'</ol><div class="da-selected '+(eligible?"good":"hold")+'"><div><small>Selected point</small><h3 class="mono">'+current.id+'</h3><p>'+ (eligible?"Integrity verified · "+dataAge(current)+" min old at 15:12 UTC":dataPointStatus()==="stale"?"Historical evidence · Rehearsal held":"Backup evidence unavailable · Rehearsal held")+'</p></div>'+
    '<div class="rel-controls">'+relButton("Point receipt","file","db-source","backup")+(eligible?relButton("Review database rehearsal","shield","db-rehearsal"):"")+'</div></div>':'<div class="da-empty"><h3>'+(backupAllowed()?"No backup inventory":"Backup access restricted")+'</h3><p>Rehearsal review is held.</p></div>')+'</section>'+
    '<aside class="da-health" aria-label="Independent database health and access"><div class="da-panelhead"><h3>Database health</h3>'+tag("Read probe passed","check","available")+'</div>'+
    '<div class="da-number"><strong>12 <span>ms</span></strong><small>Read latency · p95 · 5-minute sample</small></div>'+
    '<div class="da-health-source"><span>'+icon("clock")+' 15:12 UTC · db-health-0712</span>'+relButton("Health receipt","file","db-source","health")+'</div>'+
    '<div class="da-access"><div><small>Access scope</small><b>release-api · App reader</b></div>'+relButton("Grant receipt","lock","db-source","access")+'</div></aside></div>':
    dataEmpty("da-db-title","Database identity, health, recovery points and grants are withheld.");
  return dataHeader("database")+relFrame('<section class="rel-board da-board" aria-labelledby="da-db-title">'+
    relContext("Preview",relChoice("Database evidence scenario",dataModes,"db-mode",dataState.database))+
    '<div class="rel-inner">'+(available?'<div class="rel-head"><div><h2 id="da-db-title">'+dataDbName+'</h2><p>db-preview-07 · PostgreSQL · Scoped sample</p></div>'+tag("Independent health and backup receipts","file","available")+'</div>':"")+board+
    '<div class="rel-strip"><span>'+icon("lock")+' '+(available?"Recovery review targets an isolated database.":"Access requires a separately authorized workspace role.")+'</span></div></div></section>');
}
function dataHandoffPoint(){
  const point=dataState.rehearsal;
  return point&&(point.origin==="backup"?backupHandoffValid(point):dataDatabaseEligible()&&point.id===dataPoints[dataState.point].id)?point:null;
}
function dataStartHandoff(point,origin){
  if(dataState.rehearsal?.id!==point.id||dataState.rehearsal?.origin!==origin)dataClearHandoff();
  dataState.rehearsal={...point,origin,inventory:backupInventory.id+" · "+backupInventory.at,retention:backupRetention()+" · "+backupPolicy.at};
  relOpen("databaseRehearsal",{keepDock:origin==="backup"});
}
function dataHandoff(){
  const point=dataHandoffPoint();
  const back=dataState.rehearsal?.origin==="backup"?relButton("Back to Backups & Restore","arrow","backup-origin"):relButton("Back to Databases","arrow","open","database");
  if(!point)return heading("Database Recovery Rehearsal",false,back)+relFrame('<section class="rel-board"><div class="rel-inner">'+
    '<div class="da-empty"><h2>Select a recovery point</h2><p>Open this reference from an eligible database point to carry its exact scope.</p></div></div></section>');
  return heading("Database Recovery Rehearsal",false,back)+relFrame('<section class="rel-board" aria-labelledby="da-handoff-title">'+
    relContext("Isolated database rehearsal",tag("Read-only proposal","lock","available"))+
    '<div class="rel-inner"><div class="rel-head"><div><h2 id="da-handoff-title">Isolated restore review</h2><p>Database backup · No operation admitted</p></div></div>'+
    '<div class="rel-recovery"><section class="rel-evidence-origin"><div><small>Selected point</small><h3>'+point.id+'</h3><p>Captured '+point.time+' UTC · Integrity verified '+point.verifiedAt+' UTC</p></div>'+
    '<div><small>Database</small><h3>Console database</h3><p>'+dataScope+' · db-preview-07</p></div><div><small>Proposed target</small><h3>db-lab-07</h3><p>Isolated Preview database · Serving scope separate</p></div></section>'+
    '<div class="rel-verification rel-unconfirmed"><div><small>Approval required</small><strong class="da-handoff-mark">Held</strong><p>Verify the isolated target and obtain separate authority before recovery.</p></div>'+
    '<div class="rel-cleanup">'+icon("lock")+' <b>No serving effect · No run or cleanup evidence</b></div></div></div>'+
    '<div class="rel-strip"><span>'+icon("file")+' This request preserves the selected backup identity.</span>'+relButton("Handoff receipt","file","db-handoff-receipt")+'</div></div></section>');
}
function dataStorageRows(kind){
  if(!dataStorageOpen())return [["State","Storage access restricted"]];
  const complete=dataState.storage==="observed";
  const rows=[["Scope",dataScope+" / release-assets"],["Container","obj-preview-06 · Versioned sample"],["Observation","30 Nov 2026 · 15:00 UTC"]];
  if(kind==="access")return rows.concat([["Policy receipt","obj-policy-061 · 30 Nov 2026 · 14:50 UTC"],["Reader","release-api · Scoped container reader"],
    ["Versioning","Enabled in the recorded policy"],["Retention","90-day policy remains in force"],["Lifecycle eligibility","Held objects and objects without hold evidence are excluded from transition"],["Inventory scope","Aggregates only. No object payloads or keys."]]);
  if(kind==="policy")return rows.concat([["Evaluation","40 GiB of Standard older versions only · policy-eval-062 · 30 Nov 2026 · 15:02 UTC"],
    ["Proposed change","Transition eligible older versions from Standard to Infrequent access at 90 days or later"],
    ["Eligible","28 GiB · evaluated subset only"],["Excluded","8 GiB held · 4 GiB hold evidence unknown"],["Hold coverage","obj-hold-063 · 30 Nov 2026 · 15:01 UTC · scoped sample"],
    ["Retention","90-day retention remains in place. No deletion is proposed."],
    ["Impact","Tier mix changes in the simulation. Pricing is unavailable. Object count remains unchanged."],
    ["Authority","Local policy preview only · separate authorization required"]]);
  return rows.concat(complete?[["Receipt","obj-inventory-060"],["Observed size","240 GiB · Standard 152, Infrequent 56, Archive 32"],["Limit","Recorded inventory size describes this scoped aggregate only"]]:
    [["Receipt","obj-inventory-gap-060"],["Available","Container policy and access metadata"],["Unavailable","Inventory total and tier breakdown unobserved · lifecycle impact held"]]);
}
function dataTierBar(values,label,hatched=false){
  return '<div class="da-bar" role="img" aria-label="'+label+'">'+dataStorageTiers.map(([name,_,color],index)=>
    '<div aria-hidden="true" class="da-segment '+color+(hatched?" proposed":"")+'" style="--fraction:'+values[index]/dataTotal*100+'%"><b>'+values[index]+'</b></div>').join("")+'</div>';
}
function dataStorage(){
  const available=dataStorageOpen(),complete=dataState.storage==="observed";
  const spectrum=complete?'<section class="da-spectrum" aria-labelledby="da-capacity"><div class="da-panelhead"><div><h3 id="da-capacity">Capacity by access tier</h3><p>30 Nov 2026 · 15:00 UTC · GiB</p></div><strong class="da-total">240 <small>GiB</small></strong></div>'+
    '<div class="da-bars"><small>Observed inventory</small>'+dataTierBar(dataObservedSizes,"Observed. Standard 152 GiB, Infrequent 56 GiB, Archive 32 GiB. Total 240 GiB.")+
    (dataState.simulation?'<small>Simulated tier mix · 28 GiB transition · No pricing evidence</small>'+dataTierBar(dataSimulation,"Simulated. Standard 124 GiB, Infrequent 84 GiB, Archive 32 GiB. Total 240 GiB.",true):"")+'</div>'+
    '<ul class="da-legend" aria-label="Observed tier size">'+dataStorageTiers.map(([name,size,tone])=>'<li class="'+tone+'"><i aria-hidden="true"></i>'+name+' <b>'+size+' GiB</b></li>').join("")+'</ul>'+
    '<div class="da-spectrum-foot">'+relButton("Inventory receipt","file","storage-source","inventory")+relButton(dataState.simulation?"Hide simulation":"Compare proposed tier mix","branch","storage-sim","",{pressed:dataState.simulation})+'</div></section>':
    '<section class="da-spectrum da-empty" aria-label="Inventory unavailable"><h3>Inventory total unavailable</h3><p>The sample can verify container policy. It has no qualifying inventory total or tier mix, so lifecycle impact is held.</p>'+relButton("Coverage receipt","file","storage-source","inventory")+'</section>';
  const policy='<aside class="da-policy" aria-label="Retention and lifecycle policy"><div class="da-panelhead"><h3>Retention &amp; lifecycle</h3>'+tag("90-day retention","lock","available")+'</div>'+
    '<div class="da-policy-body"><b>release-api · Container reader</b><p>Versioning enabled · Holds protected</p>'+relButton("Access &amp; retention receipt","lock","storage-source","access")+
    (complete?'<div class="da-cohorts"><small>40 GiB evaluated · Standard older versions</small><dl>'+dataCohorts.map(([label,size,detail])=>
      '<div><dt>'+label+' · '+size+' GiB</dt><dd>'+detail+'</dd></div>').join("")+'</dl>'+relButton("Review lifecycle change","branch","storage-source","policy")+'</div>':
    '<p>Policy evaluation requires qualified inventory and hold evidence.</p>')+'</div></aside>';
  return dataHeader("storage")+relFrame('<section class="rel-board da-board" aria-labelledby="da-storage-title">'+relContext("Preview",relChoice("Storage evidence scenario",dataStorageModes,"storage-mode",dataState.storage))+
    '<div class="rel-inner">'+(available?'<div class="rel-head"><div><h2 id="da-storage-title">release-assets</h2><p>obj-preview-06 · Capacity, access and retention</p></div>'+tag("No object content","lock","available")+'</div><div class="da-storage-grid">'+spectrum+policy+'</div>':
    dataEmpty("da-storage-title","Container identity, capacity, lifecycle and access metadata are withheld."))+
    '<div class="rel-strip"><span>'+icon("file")+' '+(available?"Policy review is local · No lifecycle changes are applied.":"Access requires a separately authorized workspace role.")+'</span></div></div></section>');
}
function dataChatRecord(view){
  if(view==="database")return {label:backupListed()?dataPoints[dataState.point].id:"Backup evidence unavailable",
    summary:!backupListed()?"No backup evidence is available in this view.":dataDatabaseEligible()?"The selected point has independent backup integrity evidence.":"The selected point lacks backup coverage. Database health does not resolve the gap.",rows:dataDatabaseRows("backup")};
  if(view==="databaseRehearsal")return {label:dataHandoffPoint()?.id||"No recovery point selected",summary:"This is an isolated database rehearsal proposal. No run is admitted.",rows:dataHandoffRows()};
  if(dataState.storage==="observed"&&dataState.simulation)return {label:"Storage lifecycle · Scoped simulation",summary:"The proposed 28 GiB transition covers the evaluated eligible subset. Held and unknown items are excluded.",rows:dataStorageRows("policy")};
  return {label:dataStorageOpen()?"Storage inventory · Scoped sample":"Storage evidence unavailable",
    summary:!dataStorageOpen()?"Storage evidence is withheld.":dataState.storage==="observed"?"The recorded inventory totals 240 GiB across the three storage tiers.":"Container policy is known. Capacity and lifecycle impact are unavailable.",rows:dataStorageRows("inventory")};
}
function dataHandoffRows(){
  const point=dataHandoffPoint();
  return point?[["Point",point.id],["Snapshot captured","30 Nov 2026 · "+point.time+" UTC"],["Integrity verified","30 Nov 2026 · "+point.verifiedAt+" UTC · "+point.proof],["Snapshot checksum",point.checksum],["Database",dataScope+" / Console database · db-preview-07"],
    ["Proposed target","db-lab-07 · isolated Preview database"],["Captured policy",point.retention],["Inventory receipt",point.inventory],["Handoff origin",point.origin==="backup"?"Backups & Restore":"Databases"],["Authority","Separate approval required · No operation admitted"]]:[["Status","No eligible database point was provided"]];
}
function dataClearConversation(key){
  delete scope.communications[key];delete scope.draft[key];delete scope.reply[key];
}
function dataClearHandoff(origin){
  if(origin&&dataState.rehearsal?.origin!==origin)return;
  dataState.rehearsal=null;
  dataClearConversation(relConvoKey("databaseRehearsal"));
}
function dataAction(view,action,value,key){
  if(view==="databaseRehearsal"){
    if(action==="rel-backup-origin"&&dataState.rehearsal?.origin==="backup"){relOpen("backups",{keepDock:true});return true;}
    if(action!=="rel-db-handoff-receipt"||!dataHandoffPoint())return false;
    relReceipt("Database rehearsal handoff · Sample proposal",dataHandoffRows(),key);return true;
  }
  if(view==="database"){
    if(action==="rel-db-mode"&&Object.hasOwn(dataModes,value)){
      if(value!==dataState.database){relClearSubject();backupClearConversations();}
      if(value!==dataState.database)dataClearHandoff();
      dataState.database=value;
    }else if(action==="rel-db-point"&&backupListed()&&Number.isInteger(Number(value))&&dataPoints[Number(value)]){
      if(dataState.point!==Number(value))dataClearHandoff();
      dataState.point=Number(value);
    }
    else if(action==="rel-db-source"){
      if(dataDatabaseOpen()&&["backup","health","access"].includes(value))relReceipt("Database "+value+" · Sample evidence",dataDatabaseRows(value),key);
      return true;
    }else if(action==="rel-db-rehearsal"){
      if(dataDatabaseEligible()){
        dataStartHandoff(dataPoints[dataState.point],"database");
      }
      return true;
    }else return false;
    render(key);return true;
  }
  if(action==="rel-storage-mode"&&Object.hasOwn(dataStorageModes,value)){
    if(value!==dataState.storage)relClearSubject();
    dataState.storage=value;dataState.simulation=false;
  }else if(action==="rel-storage-sim"&&dataState.storage==="observed")dataState.simulation=!dataState.simulation;
  else if(action==="rel-storage-source"){
    if(dataStorageOpen()&&["inventory","access","policy"].includes(value)&&(value!=="policy"||dataState.storage==="observed"))
      relReceipt("Object storage "+value+" · Sample evidence",dataStorageRows(value),key);
    return true;
  }else return false;
  render(key);return true;
}

const linkScope="Ask PAIGE / Release Console / Preview";
const linkRequest="req-preview-0842";
const linkEvent="evt-preview-042";
const linkApiIdentity=()=>linkState.api==="denied"?{id:"req-preview-0843",time:"15:11:00"}:{id:linkRequest,time:"15:10:00"};
const linkDate="30 Nov 2026";
const linkAttempt="attempt-042-01";
const linkAdmissionLedger="ledger-preview-042";
const linkWorker="release-worker v3";
const linkApiModes={recorded:{caption:"Recorded"},denied:{caption:"Denied at Trust"},stale:{caption:"Trace unavailable"},restricted:{caption:"Access restricted"}};
const linkEventModes={unknown:{caption:"Receipt missing"},verified:{caption:"Verified delivery"},queued:{caption:"Queued"},retry:{caption:"Retry review"},restricted:{caption:"Access restricted"}};
const linkState={api:"recorded",events:"unknown",apiStage:2,eventStage:4};
const linkStages=[
  {name:"Edge ingress",owner:"Cloud",icon:"graph",tone:"blue",ms:24,id:"edge-0842",brief:"Matched POST /v1/release-events against Preview route r18."},
  {name:"Authority",owner:"Trust / Spine",icon:"shield",tone:"gold",ms:22,id:"trust-0842",brief:"Allowed the bound PAIGE Agent AI workload identity to submit one Preview release event."},
  {name:"Function execution",owner:"Work / Harness",icon:"cpu",tone:"violet",ms:115,id:"invoke-0842",brief:"Release intake v5 accepted the submission and recorded an event admission."},
  {name:"HTTP response",owner:"Cloud",icon:"file",tone:"teal",ms:23,id:"response-0842",brief:"HTTP 202 confirms API admission. Downstream completion requires a terminal receipt."}
];
const linkDelivery=[
  {name:"Producer",owner:"PAIGE Agent AI",icon:"grid",tone:"blue",id:"event-in-042",time:"15:10:00.161",summary:"The Preview release event was admitted with a correlation ID."},
  {name:"Route",owner:"Action Bus",icon:"branch",tone:"cyan",id:"route-042",time:"15:10:00.211",summary:"The scoped release.events subscription matched release.requested.v1."},
  {name:"Queue",owner:"release-events",icon:"box",tone:"blue",id:"enqueue-042",time:"15:10:00.260",summary:"The event was durably enqueued. This receipt establishes queue admission."},
  {name:"Execution",owner:"Work / Harness",icon:"cpu",tone:"violet",id:linkAttempt,time:"15:10:01.010",summary:"Attempt 1 was dispatched to release-worker v3. This receipt establishes dispatch."},
  {name:"Outcome",owner:"Rail",icon:"file",tone:"teal",id:"outcome-042",time:"15:10:01.390",summary:"Terminal completion and readback are present for this exact event and attempt."}
];
const linkOutcomes={
  unknown:{status:"Outcome unknown",tag:"stale",tone:"orange",detail:"Attempt 1 was dispatched. Rail has no terminal receipt in this observation window.",next:"Reconcile the existing attempt before considering replay."},
  verified:{status:"Delivery verified",tag:"observed",tone:"teal",detail:"Rail ties terminal completion and readback to this event and attempt.",next:"Receipt outcome-042 is available for inspection."},
  queued:{status:"Queued",tag:"available",tone:"blue",detail:"Queue admission is recorded. The sample has no execution dispatch yet.",next:"Watch for the dispatch receipt."},
  retry:{status:"Retry needs approval",tag:"stale",tone:"gold",detail:"Pre-dispatch failure is recorded. The keyed admission ledger confirms no dispatch.",next:"Review a scoped retry after refreshing authority and budget evidence."}
};
const linkAvailable=view=>linkState[view]!=="restricted";
const linkApiTotal=()=>linkStages.slice(0,linkState.api==="denied"?2:4).reduce((sum,item)=>sum+item.ms,0);
const linkEventOutcome=()=>linkOutcomes[linkState.events];
function linkApiRecord(index){
  const stage=linkStages[index];
  if(linkState.api==="denied"&&index===1)return {...stage,id:"trust-deny-0843",brief:"Trust denied admission because the workload identity lacks release.events:submit in Preview."};
  if(linkState.api==="denied")return {...stage,id:"edge-0843"};
  return stage;
}
function linkEventRecord(index){
  const stage=linkDelivery[index],mode=linkState.events;
  if(index===3&&mode==="queued")return {...stage,id:"",time:"",tone:"blue",summary:"Dispatch has yet to be observed."};
  if(index===3&&mode==="retry")return {...stage,id:"preflight-042-01",time:"15:10:01.010",tone:"orange",summary:"Worker admission failed before dispatch. The admission ledger records zero dispatches for this key."};
  if(index===4&&mode!=="verified")return {...stage,id:"",time:"",tone:linkEventOutcome().tone,summary:linkEventOutcome().detail};
  return stage;
}
function linkModeControls(label,options,mode,action="link-mode"){
  const controls=relChoice(label,options,action,mode);
  return mediaSmall.matches?'<details class="ln-scenarios"><summary data-key="ln-scenario">Scenario · '+options[mode].caption+'</summary>'+controls+'</details>':controls;
}
function linkHeader(view){
  const api=view==="api";
  return heading(relRoutes[view].title,false,relButton(api?"Events, Queues & Jobs":"APIs & Functions",api?"pulse":"cpu","open",api?"events":"api")+relButton(api?"Back to APIs":"Back to events","arrow","back"));
}
function linkBlocked(view){
  const api=view==="api",restricted=!linkAvailable(view);
  return '<section class="ln-empty" aria-labelledby="ln-title">'+icon(restricted?"lock":"clock")+
    '<h2 id="ln-title">'+(restricted?"Access restricted":"Trace unavailable")+'</h2><p>'+
    (restricted?(api?"Endpoint identity, workload permissions and request details are withheld.":"Producer, subscriptions, queue and delivery receipts are withheld."):"The current request trace could not be read. Timing, authorization and handler results are unverified.")+
    '</p>'+(!restricted?relButton("Return to recorded sample","arrow","link-mode","recorded"):"")+'</section>';
}
function linkApiRows(index){
  const record=linkApiRecord(index),request=linkApiIdentity();
  return [["Scope",linkScope],["Request",request.id+" · POST /v1/release-events"],["Observed",linkDate+" · "+request.time+" UTC"],["Stage",record.name+" · "+record.owner],
    ["Sample receipt",record.id],["Duration",record.ms+" ms · single request"],["Evidence",record.brief]];
}
function linkEventRows(index){
  const record=linkEventRecord(index);
  const resultProof=index===4&&linkState.events==="verified"?[["Attempt",linkAttempt],["Terminal confirmation","complete-042-01 · "+linkWorker+" · 15:10:01.320 UTC"],["Verified readback","readback-042-01 · Preview receipt match · 15:10:01.390 UTC"]]:[];
  const ledgerProof=index===3&&linkState.events==="retry"?[["Keyed admission ledger",linkAdmissionLedger+" · zero dispatches at 15:15 UTC"]]:[];
  return [["Scope",linkScope],["Correlation",linkEvent+" · "+linkRequest],["Record",record.name+" · "+record.owner],["Observation through",linkDate+" · 15:15:00 UTC"],
    ["Receipt",record.id||"No receipt in the sample window"],...(record.time?[["Recorded at",record.time+" UTC"]]:[]),...resultProof,...ledgerProof,["Evidence",record.summary],["Handling",linkEventOutcome().next]];
}
function linkApi(){
  const mode=linkState.api;
  let content=linkBlocked("api");
  if(mode==="recorded"||mode==="denied"){
    const denied=mode==="denied",items=linkStages.slice(0,denied?2:4),total=linkApiTotal(),stage=linkApiRecord(linkState.apiStage);
    const request=linkApiIdentity();
    let elapsed=0;
    const rows=items.map((item,index)=>{
      const start=elapsed;elapsed+=item.ms;
      const isDenied=denied&&index===1;
      return '<li style="--ln-accent:var(--'+(isDenied?"red":item.tone)+');--ln-start:'+start/total*100+'%;--ln-span:'+item.ms/total*100+'%">'+
        relButton('<span class="ln-stage-name"><b>'+item.name+'</b><small>'+item.owner+'</small></span><span class="ln-track" aria-hidden="true"><span></span></span><span class="mono ln-duration">'+item.ms+' ms</span>',
          item.icon,"link-api-stage",String(index),{cl:"btn ln-span",pressed:index===linkState.apiStage,title:item.name+", "+item.owner+", "+start+" to "+elapsed+" milliseconds"+(isDenied?", denied":"")})+'</li>';
    }).join("");
    const ticks=[0,.25,.5,.75,1].map(fraction=>'<span>'+Math.round(total*fraction)+(fraction===1?" ms":"")+'</span>').join("");
    content='<div class="ln-top"><div><h2 id="ln-title" class="mono">POST /v1/release-events</h2><p><span class="mono">'+request.id+'</span> · '+linkDate+' · '+request.time+' UTC</p></div>'+
      '<div class="ln-hero"><strong>'+total+'<span> ms</span></strong>'+tag(denied?"403 · Denied":"202 · Accepted",denied?"lock":"check",denied?"denied":"observed")+'</div></div>'+
      '<div class="ln-api-grid"><section class="ln-trace" aria-labelledby="ln-waterfall"><div class="ln-panelhead"><h3 id="ln-waterfall">Request waterfall</h3><small>'+(denied?"Elapsed to denial":"One request · elapsed time")+'</small></div>'+
      '<div class="ln-axis" aria-hidden="true"><div>'+ticks+'</div></div><ol class="ln-spans">'+rows+'</ol>'+
      '<div class="ln-foot '+(denied?"ln-warn":"")+'">'+icon(denied?"lock":"branch")+' <span>'+(denied?"Invocation withheld. No event was admitted.":"Admission recorded · job outcome tracked separately")+'</span>'+
      (!denied&&linkAvailable("events")?relButton("Follow delivery","arrow","link-follow","events"):"")+'</div></section>'+
      '<aside class="ln-inspect" aria-label="Selected request stage"><div class="ln-panelhead"><h3>Stage evidence</h3>'+tag(denied&&linkState.apiStage===1?"Denied":"Recorded",denied&&linkState.apiStage===1?"lock":"file",denied&&linkState.apiStage===1?"denied":"available")+'</div>'+
      '<div class="ln-detail" aria-live="polite"><span class="ln-owner">'+icon(stage.icon)+' '+stage.owner+'</span><h3>'+stage.name+'</h3><p>'+stage.brief+'</p></div>'+
      '<div class="ln-facts">'+facts([["Caller","PAIGE Agent AI · workload"],["Contract","v1 · Preview"],["Handler",denied?"Not invoked":"release-intake v5"],["Limit","60 requests/min · Preview client"]])+'</div>'+
      '<div class="ln-acts">'+relButton("Stage receipt","file","link-api-source","stage")+relButton("Contract & limits","grid","link-api-source","contract")+relButton("Review permission","shield","link-api-source","permission")+'</div></aside></div>';
  }
  return linkHeader("api")+relFrame('<section class="rel-board ln-board" aria-labelledby="ln-title">'+relContext("Preview",linkModeControls("Request sample scenario",linkApiModes,mode))+
    '<div class="ln-inner">'+content+'</div></section>');
}
function linkEvents(){
  const mode=linkState.events;
  let content=linkBlocked("events");
  if(linkAvailable("events")){
    const out=linkEventOutcome(),stage=linkEventRecord(linkState.eventStage);
    const chain=linkDelivery.map((_,index)=>{
      const record=linkEventRecord(index),caption=record.id?(index===3&&mode==="retry"?"Preflight failed":index===3?"Dispatched":index===4?"Verified":"Recorded"):(mode==="queued"?"Awaiting dispatch":index===4&&mode==="retry"?"No run admitted":"Receipt missing");
      return '<li style="--ln-accent:var(--'+record.tone+')" class="'+(!record.id?"ln-unobserved":"")+'">'+
        relButton('<span class="ln-node-text"><small>'+record.name+'</small><b>'+record.owner+'</b><span>'+caption+'</span></span>',record.icon,"link-event-stage",String(index),
          {cl:"btn ln-node",pressed:index===linkState.eventStage,title:record.name+", "+record.owner+", "+caption})+'</li>';
    }).join("");
    content='<div class="ln-top"><div><h2 id="ln-title">release.requested.v1</h2><p><span class="mono">'+linkEvent+'</span> · <span class="mono">'+linkRequest+'</span></p></div>'+
      '<div class="ln-controls">'+(linkState.api==="recorded"?relButton("Origin request","branch","link-follow","api"):"")+tag(out.status,out.tag==="observed"?"check":"clock",out.tag)+'</div></div>'+
      '<section class="ln-delivery" aria-labelledby="ln-delivery-title"><div class="ln-panelhead"><h3 id="ln-delivery-title">Delivery path</h3><small>'+linkDate+' · Through 15:15 UTC</small></div><ol class="ln-chain">'+chain+'</ol>'+
      '<div class="ln-result" style="--ln-accent:var(--'+out.tone+')"><div aria-live="polite"><h3>'+out.status+'</h3><p>'+out.detail+'</p></div><div class="ln-next"><p>'+out.next+'</p>'+relButton(mode==="unknown"?"Review reconciliation":mode==="retry"?"Review retry proposal":mode==="verified"?"Open outcome receipt":"View enqueue receipt","file","link-event-source",mode==="verified"||mode==="queued"?"outcome":"reconcile")+'</div></div></section>'+
      '<div class="ln-event-grid"><section class="ln-event-stage" aria-labelledby="ln-checkpoint"><div><small>Selected checkpoint · '+stage.name+'</small><h3 id="ln-checkpoint">'+stage.owner+'</h3><p aria-live="polite">'+(stage.id?stage.summary:linkState.eventStage===4?mode==="retry"?"No worker dispatch. No terminal receipt expected.":mode==="queued"?"Waiting for dispatch.":"Awaiting terminal evidence for this event and attempt.":stage.summary)+'</p></div>'+
      relButton("Checkpoint evidence","file","link-event-source","stage")+'</section>'+
      '<section class="ln-event-stage" aria-label="Delivery controls"><div><small>Subscription & schedule</small><h3>release.events / Preview</h3><p>Event-triggered · no recurring schedule configured in the sample.</p></div>'+
      relButton("Policy evidence","shield","link-event-source","policy")+'</section></div>';
  }
  return linkHeader("events")+relFrame('<section class="rel-board ln-board" aria-labelledby="ln-title">'+relContext("Preview",linkModeControls("Delivery sample scenario",linkEventModes,mode))+
    '<div class="ln-inner">'+content+'</div></section>');
}
function linkChatRecord(view){
  if(!linkAvailable(view))return {label:"Access restricted",summary:"Evidence for this connection is withheld.",rows:[["Access","Restricted"]]};
  if(view==="api"){
    if(linkState.api==="stale")return {label:"Trace unavailable",summary:"This request has no available trace evidence.",rows:[["Scope",linkScope],["Evidence","Unavailable"]]};
    const i=linkState.apiStage,record=linkApiRecord(i);
    return {label:record.id,summary:record.brief,rows:linkApiRows(i)};
  }
  const i=linkState.eventStage,record=linkEventRecord(i);
  return {label:record.id||linkEventOutcome().status,summary:record.summary,rows:linkEventRows(i)};
}
function linkAction(view,action,value,key){
  const api=view==="api",mode=linkState[view];
  if(action==="rel-link-mode"){
    if(!Object.hasOwn(api?linkApiModes:linkEventModes,value))return true;
    if(value===mode)return true;
    relClearSubject();
    linkState[view]=value;
    if(api)linkState.apiStage=value==="denied"?1:2;
    else linkState.eventStage=value==="queued"?2:value==="retry"?3:4;
    render(mediaSmall.matches?"ln-scenario":key);
    announce((api?linkApiModes:linkEventModes)[value].caption+" sample");
    return true;
  }
  if(!linkAvailable(view)||mode==="stale")return true;
  if(action==="rel-link-follow"){
    if(api&&mode==="recorded"&&value==="events"&&linkAvailable("events"))relOpen("events",{keepDock:true});
    else if(!api&&value==="api"&&linkState.api==="recorded")relOpen("api",{keepDock:true});
    return true;
  }
  const selectAction=api?"rel-link-api-stage":"rel-link-event-stage";
  if(action===selectAction){
    const index=Number(value);
    if(String(index)!==value||!Number.isInteger(index)||index<0||index>=(api?(mode==="denied"?2:4):5))return true;
    const stageKey=api?"apiStage":"eventStage";
    if(linkState[stageKey]===index)return true;
    linkState[stageKey]=index;render(key);
    announce("Selected "+(api?linkApiRecord(index):linkEventRecord(index)).name);
    return true;
  }
  if(api&&action==="rel-link-api-source"){
    const request=linkApiIdentity(),base=[["Scope",linkScope],["Endpoint","POST /v1/release-events · v1"],["Observed",linkDate+" · "+request.time+" UTC"]];
    if(value==="stage")relReceipt("Stage receipt",linkApiRows(linkState.apiStage),key);
    if(value==="contract")relReceipt("Contract & limits",base.concat([["Versioned contract","release-events/v1 · contract-018"],["Runtime","release-intake v5 · pinned Preview version"],["Client limit","60 requests/min · PAIGE Agent AI workload"],["Request logs",request.id+" · status and stage timing only"],["Data boundary","No payload, credential or token values"]]),key);
    if(value==="permission")relReceipt("Permission review · Preview",base.concat([["Principal","PAIGE Agent AI · Preview workload identity"],["Current authority",mode==="denied"?"release.events:submit absent · Trust denied":"release.events:submit · Preview only"],["Proposed scope",mode==="denied"?"Add release.events:submit for this workload in Preview":"Remove release.events:submit for this workload in Preview"],["Impact",mode==="denied"?"Allows event admission after a new Trust evaluation":"Blocks future submissions from this workload"],["Recovery","Review the inverse binding as a separately authorized change"],["Decision","Separate approval required · no change submitted"]]),key);
    return true;
  }
  if(!api&&action==="rel-link-event-source"){
    const base=[["Scope",linkScope],["Event",linkEvent],["Observed through",linkDate+" · 15:15 UTC"]];
    if(value==="stage")relReceipt("Checkpoint evidence",linkEventRows(linkState.eventStage),key);
    if(value==="outcome"&&(mode==="verified"||mode==="queued"))relReceipt(mode==="verified"?"Outcome receipt":"Enqueue receipt",linkEventRows(mode==="verified"?4:2),key);
    if(value==="policy")relReceipt("Subscription policy",base.concat([["Subscription","release.events · release.requested.v1"],["Queue","release-events · Preview · scoped worker binding"],["Trigger","Event-triggered · no recurring schedule recorded"],["Retry limits","Up to 2 admission slots · 15 min expiry · same idempotency key"],["Authority","Review stop or revoke through a separately authorized plan"],["Source","sub-policy-042 · recorded sample"]]),key);
    if(value==="reconcile"){
      const out=linkEventOutcome(),retry=mode==="retry";
      relReceipt(retry?"Retry proposal · Preview":"Delivery reconciliation",base.concat([["State",out.status],["Evidence",out.detail],["Next step",out.next],
        ...(mode==="unknown"?[["Dispatch to reconcile",linkAttempt+" · "+linkWorker+" · 15:10:01.010 UTC"],["Expected evidence","A terminal Rail receipt and resulting readback tied to the same event and dispatch"]]:[]),
        ...(retry?[["Target","release-events → "+linkWorker+" · identical payload reference"],["No-dispatch receipt",linkAdmissionLedger+" · 15:15 UTC · slot 1 used at preflight, zero worker dispatches"],["Precondition","Refresh keyed admission evidence, revalidate Trust scope and confirm budget"],["Idempotency","preview/release-events/evt-preview-042 · existing key"],["Proposed limit","Second and final admission slot · first possible worker dispatch · expires 15:25 UTC"],["Decision","Held · budget unverified · separate approval required · no retry submitted"]]:[])]),key);
    }
    return true;
  }
  return false;
}

const obsWindows=["15:00","15:05","15:10","15:15","15:20"];
const obsSamples={
  "ask-paige":{company:"Ask PAIGE",app:"Release Console",worker:"release-intake v5",id:"console-preview",source:"console-observation",received:"15:26",counts:[192,204,219,207,195],data:[[113,129,210,148,121],[.21,.27,.94,.42,.31],[1.8,2.3,8.4,4.2,2.6],[100,100,null,96,100]]},
  "agent-ai":{company:"PAIGE Agent AI",app:"Solo",worker:"solo-agent-worker v2",id:"solo-preview",source:"solo-observation",received:"15:27",counts:[224,236,252,239,229],data:[[140,146,238,177,152],[.26,.32,.81,.46,.28],[2.1,3.6,11.2,6.4,3.1],[100,100,null,98,100]]}
};
const obsMetrics=[
  {name:"Request latency",unit:"ms",aggregate:"p95",warn:180,critical:225,basis:"Eligible request spans",source:"api",icon:"pulse"},
  {name:"Request errors",unit:"%",aggregate:"rate",warn:.5,critical:.8,basis:"Eligible requests",source:"errors",icon:"info"},
  {name:"Oldest queued work",unit:"s",aggregate:"max",warn:5,critical:10,basis:"Oldest pending item observed",source:"queue",icon:"box"},
  {name:"Readback coverage",unit:"%",aggregate:"share",warn:99,critical:95,basis:"Expected terminal results with Rail readback",source:"rail",icon:"file",inverse:true}
];
const obsState=Object.fromEntries(Object.keys(obsSamples).map(id=>[id,{metric:0,window:2,trace:0,mode:"recorded",tab:"metrics"}]));
const obsModes={recorded:{caption:"Recorded sample"},missing:{caption:"Telemetry missing"},restricted:{caption:"Access restricted"}};
const obsCurrent=()=>obsState[scope.company];
const obsSample=()=>obsSamples[scope.company];
const obsScope=()=>[obsSample().company,obsSample().app,"Preview"].join(" / ");
const obsAccessible=()=>obsCurrent().mode!=="restricted";
const obsHasIncident=()=>scope.company==="ask-paige"&&obsAccessible()&&incidentAllowed()&&obsCurrent().tab==="metrics"&&obsCurrent().metric===0&&obsCurrent().window===2;
function obsValue(row,col){
  const value=obsSample().data[row][col];
  return obsCurrent().mode==="missing"&&col>=3?null:value;
}
function obsTone(metric,value){
  if(value===null)return {id:"missing",label:"Missing"};
  if(metric.inverse?value<metric.critical:value>=metric.critical)return {id:"critical",label:"Critical"};
  if(metric.inverse?value<metric.warn:value>=metric.warn)return {id:"watch",label:metric.inverse?"Below review limit":"Above review limit"};
  return {id:"normal",label:"Within review limit"};
}
const obsAmount=(metric,value)=>value===null?"Missing":String(value)+(metric.unit==="%"?"%":" "+metric.unit);
const obsRange=col=>obsWindows[col]+"–"+(obsWindows[col+1]||"15:25")+" UTC";
function obsRows(row,col){
  const sample=obsSample(),metric=obsMetrics[row],value=obsValue(row,col);
  return [["Scope",obsScope()+" · "+sample.id],["Signal",metric.name+" · "+metric.aggregate],["Window","30 Nov 2026 · "+obsRange(col)],
    ["Reading",obsAmount(metric,value)],["Watch threshold",(metric.inverse?"Below ":"At or above ")+obsAmount(metric,metric.warn)],["Critical threshold",(metric.inverse?"Below ":"At or above ")+obsAmount(metric,metric.critical)],["Coverage",value===null?"Missing source observation. No value or health conclusion inferred.":metric.basis+(row<2?" · "+sample.counts[col]+" requests":"")],
    ["Source",value===null?"No receipt available":sample.source+"-"+metric.source+"-"+obsWindows[col].replace(":","")],
    ["Freshness",value===null?"Unavailable":"Received "+sample.received+" UTC · historical sample · 5-minute window"],
    ["Retention","Not established in this sample"]];
}
const obsLogs={
  "ask-paige":[["15:10:00","Request admitted","req-preview-0842 · 202"],["15:10:01","Delivery dispatched","attempt-042-01 · terminal receipt missing"]],
  "agent-ai":[["15:10:02","Work admission recorded","solo-work-071 · sample"],["15:10:04","Worker lease recorded","solo-attempt-071-01 · terminal receipt missing"]]
};
function obsTraceRows(index){
  const item=obsLogs[scope.company][index];
  return [["Scope",obsScope()+" · "+obsSample().id],["Observed","30 Nov 2026 · "+item[0]+" UTC"],["Event",item[1]],["Source",item[2]],["Visibility","Redacted metadata only. Payload and credentials withheld."]];
}
const obsLayers=[
 ["Identity & authority","Trust / Spine · Vault","Bind an expiring workload identity to one tenant, app, environment and operation. Vault resolves authorized secret references.","shield","gold"],
 ["Execution & events","Work / Harness / Orchestration · Action Bus","Admit durable jobs and scoped agent or swarm runs with tool, budget, delegation and expiry controls. Route versioned events.","cpu","violet"],
 ["Context & intelligence","Memory · Knowledge · Model Fabric","Resolve authorized context and model routing under their original policies. Apply tenant-scoped retrieval to agents and subagents.","grid","blue"],
 ["Evidence & evaluation","Rail · Intelligence / Evals","Correlate authority, worker attempts, effects and readback. Evaluate verified outcomes using scoped evidence.","file","teal"]
];
function obsContract(key){
  const sample=obsSample();
  const body='<div class="ob-contract"><p class="tmeta">'+esc(obsScope())+' · Proposed connection · No live binding</p>'+
    '<ol class="ob-contract-edge" aria-label="Proposed source-to-consumer path"><li><small>Candidate source</small><b>Reusable PAIGE Agent AI modules</b></li><li><small>Shared platform</small><b>Reusable Cloud foundations</b></li><li><small>Proposed consumer</small><b>'+sample.company+' · '+sample.app+'</b></li></ol><p class="ob-contract-transport">Cloud hosting, build & deployment, managed data, edge & DNS, and operations<br>Versioned access through API, SDK / CLI, MCP and events</p>'+
    '<ol class="ob-layers">'+obsLayers.map(([label,systems,detail,glyph,tone])=>'<li class="ob-layer '+tone+'">'+icon(glyph)+'<div><h3>'+label+'</h3><strong>'+systems+'</strong><p>'+detail+'</p></div></li>').join("")+'</ol>'+
    '<p class="ob-custody"><b>Cloud owns infrastructure and delivery.</b> Original owners retain each shared service, its contract and its release. Every app or customer tenant needs its own admission and grants.</p>'+
    '<p class="ob-qualification"><b>Qualification sequence</b><br>Identify the original modules and contracts. Prove parity and isolation in Cloud. Bind one consumer identity and verify scope, revocation, serving and rollback before qualifying the next consumer.</p></div>';
  showDialog("Shared-service connection",body,key,"#dialog-title");
}
function obsHeatMap(){
  const current=obsCurrent();
  const cells=obsMetrics.map((metric,row)=>{
    const group=obsWindows.map((time,col)=>{
      const value=obsValue(row,col),tone=obsTone(metric,value);
      const caption=value===null?"—":obsAmount(metric,value);
      return relButton(caption,"","obs-select",row+"-"+col,{cl:"btn ob-cell "+tone.id,pressed:row===current.metric&&col===current.window,
        title:metric.name+", "+obsRange(col)+", "+obsAmount(metric,value)+", "+tone.label});
    }).join("");
    return '<div class="ob-row" role="group" aria-label="'+metric.name+'"><div class="ob-label">'+icon(metric.icon)+'<div><b>'+metric.name+'</b><small>'+metric.aggregate+' · '+metric.unit+'</small></div></div>'+group+'</div>';
  }).join("");
  return '<div class="ob-heat"><div class="ob-axis" aria-hidden="true"><span>UTC</span>'+obsWindows.map(time=>'<b>'+time+'</b>').join("")+'</div>'+
    cells+'<div class="ob-legend" aria-label="Heatmap legend"><span class="normal">Within limit</span><span class="watch">Watch</span><span class="critical">Critical</span><span class="missing">Missing</span></div></div>';
}
function obsDetail(){
  const current=obsCurrent(),metric=obsMetrics[current.metric],value=obsValue(current.metric,current.window),tone=obsTone(metric,value);
  return '<aside class="ob-detail" aria-labelledby="ob-detail"><div class="ob-panelhead"><h3 id="ob-detail">Signal evidence</h3>'+tag(tone.label,value===null?"clock":"file",tone.id==="critical"?"error":value===null||tone.id==="watch"?"stale":"available")+'</div>'+
    '<div class="ob-reading '+tone.id+'" aria-live="polite"><small>'+metric.name+' · '+metric.aggregate+'</small><strong>'+obsAmount(metric,value)+'</strong><small>'+obsRange(current.window)+'</small></div>'+
    '<div class="ob-detail-body">'+facts([["Workload",obsSample().worker],["Watch threshold",(metric.inverse?"Below ":"At or above ")+obsAmount(metric,metric.warn)],["Critical threshold",(metric.inverse?"Below ":"At or above ")+obsAmount(metric,metric.critical)],
      ["Coverage",value===null?"Source receipt missing":metric.basis],["Received",value===null?"Unavailable":obsSample().received+" UTC"]])+
    '<div class="rel-controls">'+relButton("Signal source","file","obs-source")+(obsHasIncident()?relButton("Open related incident","arrow","obs-incident"):"")+'</div></div></aside>';
}
function obsLogView(){
  const rows=obsLogs[scope.company].map(([time,title,detail],i)=>'<li><div><time>'+time+' UTC</time><b>'+title+'</b><p>'+detail+'</p></div>'+relButton("Trace evidence","file","obs-log",String(i))+'</li>').join("");
  return '<section class="ob-trace" aria-labelledby="ob-log-heading"><div class="ob-panelhead"><h3 id="ob-log-heading">Logs & traces</h3><small>15:10 UTC · 30 Nov 2026</small></div><ol>'+rows+'</ol><p>Only the available trace metadata is shown. These entries do not establish workload recovery.</p></section>';
}
function obsView(){
  const sample=obsSample(),current=obsCurrent(),available=obsAccessible();
  const scopeId=scope.company==="ask-paige"?"agent-ai":"ask-paige";
  const controls=linkModeControls("Observability sample scenario",obsModes,current.mode,"obs-mode");
  const context='<div class="rel-context"><div>'+icon("lock")+' <span>'+(available?esc(obsScope()):"Observability access restricted")+'</span>'+tag("Sample data","file")+'</div>'+controls+'</div>';
  let content='<section class="ln-empty" aria-labelledby="ob-title">'+icon("lock")+'<h2 id="ob-title">Access restricted</h2><p>Access was withdrawn in this scenario. Earlier telemetry, receipts and connection details are hidden. The PAIGE draft was cleared.</p></section>';
  if(available)content='<div class="ob-head"><div><h2 id="ob-title">'+sample.app+' telemetry</h2><p>30 Nov 2026 · 5-minute windows from 15:00–15:25 UTC</p></div>'+
    '<div class="rel-controls" role="group" aria-label="Observability views">'+relButton("Signals","pulse","obs-tab","metrics",{pressed:current.tab==="metrics"})+relButton("Logs & traces","file","obs-tab","logs",{pressed:current.tab==="logs"})+'</div></div>'+
    (current.tab==="metrics"?'<div class="ob-content"><section class="ob-map" aria-labelledby="ob-map"><div class="ob-panelhead"><h3 id="ob-map">Telemetry heatmap</h3><small>'+ (current.mode==="missing"?"Latest two windows unavailable":"Historical sample · UTC")+'</small></div>'+obsHeatMap()+'</section>'+obsDetail()+'</div>':obsLogView())+
    '<div class="ob-footer"><div><span class="ob-service-label">'+icon("branch")+' Shared-service connection</span><small>Proposed · No live binding</small></div>'+
    '<div class="rel-controls">'+relButton("Inspect connection","shield","obs-contract")+(!deniedCompanies.has(scopeId)?relButton("View "+obsSamples[scopeId].company+" sample","arrow","obs-switch",scopeId):"")+'</div></div>';
  return heading("Observability",false,relButton("Destination overview","arrow","back"))+
    relFrame('<section class="rel-board ob-board" aria-labelledby="ob-title">'+context+'<div class="ln-inner">'+content+'</div></section>');
}
function obsChatRecord(){
  if(!obsAccessible()) return {label:"Access restricted",summary:"This sample scope does not allow telemetry evidence access.",rows:[["Access","Restricted"]]};
  const {metric,window,tab,trace}=obsCurrent();
  if(tab==="logs"){
    const [,label,source]=obsLogs[scope.company][trace];
    return {label,summary:source,rows:obsTraceRows(trace)};
  }
  const value=obsValue(metric,window),name=obsMetrics[metric];
  return {label:name.name+" · "+obsRange(window),summary:value===null?"No observation is available for this signal and window.":name.name+" was "+obsAmount(name,value)+" in the selected time window.",rows:obsRows(metric,window)};
}
function obsAction(action,value,key){
  const current=obsCurrent();
  if(action==="rel-obs-mode"&&Object.hasOwn(obsModes,value)){
    if(current.mode!==value){
      relClearSubject();current.mode=value;
      if(value==="missing"){current.window=4;current.metric=0;current.tab="metrics";}
      render(mediaSmall.matches?"ln-scenario":key);announce(obsModes[value].caption);
    }
    return true;
  }
  if(!obsAccessible())return true;
  if(action==="rel-obs-select"&&/^[0-3]-[0-4]$/.test(value)){
    [current.metric,current.window]=value.split("-").map(Number);render(key);
    announce(obsMetrics[current.metric].name+" · "+obsRange(current.window));return true;
  }
  if(action==="rel-obs-tab"&&["metrics","logs"].includes(value)){current.tab=value;render(key);return true;}
  if(action==="rel-obs-source"){
    relReceipt("Sample signal source",obsRows(current.metric,current.window),key);return true;
  }
  if(action==="rel-obs-log"&&/^[01]$/.test(value)){
    current.trace=Number(value);
    relReceipt("Sample trace evidence",obsTraceRows(current.trace),key);return true;
  }
  if(action==="rel-obs-contract"){obsContract(key);return true;}
  if(action==="rel-obs-incident"){if(obsHasIncident())relOpen("incident",{keepDock:true});return true;}
  if(action==="rel-obs-switch"&&Object.hasOwn(obsSamples,value)&&value!==scope.company&&!deniedCompanies.has(value)){
    changeScope(value,false);relOpen("observability");return true;
  }
  return false;
}

const incidentScope="Ask PAIGE / Release Console / Preview";
const incidentId="inc-preview-042";
const incidentModes={active:{caption:"Triage active"},missing:{caption:"Telemetry missing"},verified:{caption:"Verified readback"},restricted:{caption:"Access restricted"}};
const incidentState={mode:"active",step:2,option:"reconcile"};
const incidentSteps=[
  {name:"Signal received",time:"15:26",source:"console-observation-api-1510",tone:"blue",icon:"pulse",detail:"Preview request p95 reached 210 ms against the 180 ms Watch threshold. The 15:10–15:15 UTC window covered 219 requests. Its sample receipt arrived at 15:26 UTC."},
  {name:"Impact scoped",time:"15:27",source:"triage-preview-042",tone:"violet",icon:"grid",detail:"The Release Console Preview path was affected. The linked worker dispatch has no terminal receipt. The sample establishes neither cause nor production impact."},
  {name:"Recovery held",time:"15:28",source:"hold-preview-042",tone:"gold",icon:"shield",detail:"Reconcile attempt-042-01 before considering a replay. No approval or eligible recovery operation is recorded for this incident."},
  {name:"Outcome unverified",time:"",source:"",tone:"muted",icon:"file",detail:"A successful health check and terminal result readback are still required."}
];
const incidentRecovery=[
  {name:"Reconciliation recorded",time:"15:30",source:"reconcile-preview-042",tone:"violet",icon:"shield",detail:"The existing worker attempt was reconciled. Rail recovered the terminal receipt originally recorded at 15:10:01.390 UTC. No replay or rollback was recorded."},
  {name:"Readback verified",time:"15:31",source:"recovery-readback-042",tone:"teal",icon:"check",detail:"The 15:25–15:30 UTC comparison uses a completed readback at 15:31 UTC. Preview requests returned below the 180 ms Watch threshold and the linked delivery has its terminal receipt."}
];
const incidentOptions={
  reconcile:{caption:"Reconcile attempt",disposition:"Read-only review",tone:"available",about:"Find the terminal Rail receipt for attempt-042-01 before considering another dispatch.",label:"Review reconciliation"},
  rollback:{caption:"Compare rollback",disposition:"Separate approval required",tone:"stale",about:"Compare the last verified v5 / config r12 with v4 / config r11. Fresh serving evidence, compatibility and cost are required.",label:"Review proposed rollback"}
};
const incidentAllowed=()=>incidentState.mode!=="restricted";
const incidentUsable=()=>incidentState.mode==="active";
const incidentCount=()=>incidentState.mode==="verified"?5:4;
function incidentRecord(index){
  if(incidentState.mode==="verified"&&index>=3)return incidentRecovery[index-3];
  if(incidentState.mode==="missing"&&index===3)return {...incidentSteps[index],name:"Coverage missing",detail:"The latest Preview observation and terminal readback are unavailable. Current impact and recovery remain unknown."};
  return incidentSteps[index];
}
function incidentEvidence(index){
  const record=incidentRecord(index);
  return [["Scope",incidentScope],["Incident",incidentId],["Checkpoint",record.name],["Recorded",record.time?"30 Nov 2026 · "+record.time+" UTC":"Observation unavailable"],["Sample source",record.source||"No qualifying source in this sample"],["Evidence",record.detail],
    ...(incidentState.mode==="verified"&&index===4?[["Observed window","15:25–15:30 UTC · received 15:31 UTC"],["Preview request p95","126 ms · aggregate of 198 eligible request spans"],["Delivery proof","evt-preview-042 · attempt-042-01 · outcome-042"],["Terminal event","15:10:01.390 UTC · reconciled in Rail at 15:30 UTC"],["Serving readback","release-intake v5 · Preview · source serving-preview-042"],["Scope limit","Preview only. No rollback was recorded. Root cause and production impact remain unassessed."]]:[])];
}
function incidentCandidate(){
  const rollback=incidentState.option==="rollback";
  const basis=[["Scope",incidentScope],["Incident",incidentId]];
  return rollback?basis.concat([["Last verified baseline","release-v5 · config r12 · serving-preview-046 · 29 Nov 2026 · 15:12 UTC"],["Candidate","release-v4 · config r11 · sample release trail"],["Expected effect","Replace the serving Preview release and check independent readback"],["Preconditions","Reconcile attempt-042-01 and obtain fresh serving readback. Verify compatibility, impact, cost and recovery authority."],["Consequence","In-flight Preview work may be interrupted. Cost is unassessed."],["Recovery boundary","A separately approved operation needs expiry, stop controls and independently verified serving readback"],["Disposition","Held · No authority or operation admitted"]]):
    basis.concat([["Related event","evt-preview-042"],["Existing attempt","attempt-042-01 · release-worker v3 · dispatch recorded 15:10:01.010 UTC"],["Evidence needed","Terminal Rail receipt for the existing attempt and independent serving readback"],["Runbook","preview-release-recovery r3 · scoped sample"],["Disposition","Read-only review. Replay remains held until the outcome is reconciled."]]);
}
function incidentRunbook(){
  return [["Scope",incidentScope],["Runbook","preview-release-recovery r3 · sample"],["Trigger","Request p95 watch breach with missing delivery evidence"],["First","Scope impact using the latest qualified signal and verify the current serving artifact"],["Then","Reconcile the existing attempt in Rail. Keep replay held while its outcome is unknown."],["Before any change","Confirm target, compatibility, known cost envelope, separate approval, expiry and stop conditions."],["Close with","Independent serving readback and terminal evidence for the same attempt."]];
}
function incidentTimeline(){
  return '<ol class="in-timeline" style="--in-count:'+incidentCount()+'">'+Array.from({length:incidentCount()},(_,i)=>{
    const s=incidentRecord(i);
    return '<li class="'+s.tone+' '+(!s.source?"unobserved":"")+'">'+
      relButton('<span class="in-node-copy"><small>'+ (s.time?s.time+" UTC":"No receipt")+'</small><strong>'+s.name+'</strong></span>',s.icon,"incident-step",String(i),
      {cl:"btn in-node",pressed:i===incidentState.step,title:s.name+(s.time?", "+s.time+" UTC":" · No receipt")})+'</li>';
  }).join("")+'</ol>';
}
function incidentView(){
  const mode=incidentState.mode,available=incidentAllowed();
  const state=mode==="verified"?["Preview readback verified","check","observed"]:mode==="missing"?["Current state unknown","clock","stale"]:["Investigating","pulse","stale"];
  const context='<div class="rel-context"><div>'+icon("lock")+' <span>'+(available?incidentScope:"Incident access restricted")+'</span>'+tag("Sample data","file")+'</div>'+
    linkModeControls("Incident sample scenario",incidentModes,mode,"incident-mode")+'</div>';
  let content='<section class="ln-empty" aria-labelledby="in-title">'+icon("lock")+'<h2 id="in-title">Access restricted</h2><p>Incident details, receipts and recovery options are hidden. The scoped PAIGE draft was cleared.</p></section>';
  if(available){
    const chosen=incidentRecord(incidentState.step),option=incidentOptions[incidentState.option];
    const impact=mode==="verified"?"126 ms p95 · 15:25–15:30 UTC":mode==="missing"?"Current value unknown · historical 210 ms p95":"210 ms p95 · 15:10–15:15 UTC";
    content='<div class="in-head"><div><h2 id="in-title">Release Console latency</h2><p><span class="mono">'+incidentId+'</span> · 30 Nov 2026 · Preview only</p><p class="in-quick-impact"><b>Observed impact</b> '+impact+'</p></div>'+
      '<div class="rel-controls">'+tag(...state)+(obsAccessible()?relButton("Origin signal","pulse","incident-origin"):"")+'</div></div>'+
      '<div class="in-grid"><section class="in-main" aria-labelledby="in-timeline"><div class="in-panelhead"><h3 id="in-timeline">Incident timeline</h3><small>UTC · Recorded checkpoints</small></div>'+
      incidentTimeline()+
      '<div class="in-spot '+chosen.tone+'"><div aria-live="polite"><small>Selected evidence</small><h3>'+chosen.name+'</h3><p>'+chosen.detail+'</p></div>'+relButton(chosen.source?"Checkpoint receipt":"Coverage details","file","incident-evidence")+'</div></section>'+
      '<aside class="in-response" aria-labelledby="in-response"><div class="in-panelhead"><h3 id="in-response">Response options</h3>'+relButton("Runbook","file","incident-runbook")+'</div>'+
      (incidentUsable()?'<div class="in-actions">'+relChoice("Response candidate",incidentOptions,"incident-option",incidentState.option)+
        '<div class="in-choice">'+tag(option.disposition,"shield",option.tone)+'<p>'+option.about+'</p>'+relButton(option.label,"arrow","incident-candidate")+'</div></div>':
        '<div class="in-choice"><h3>'+(mode==="verified"?"Readback evidence available":"Wait for qualified readback")+'</h3><p>'+
        (mode==="verified"?"The sample verifies a Preview readback and a terminal attempt receipt. No restore or rollback was recorded.":"Preserve the last scoped observations. Recovery authority remains held while current impact and the delivery outcome are unknown.")+'</p>'+
        relButton(mode==="verified"?"Readback receipt":"Coverage details","file","incident-summary")+'</div>')+'</aside></div>'+
      '<div class="in-impact"><span>'+icon("branch")+' <b>Related delivery</b> evt-preview-042 · attempt-042-01</span>'+
      '<span>'+icon("lock")+' Preview scope · Production impact unassessed</span></div>';
  }
  return heading("Incidents & Recovery",false,relButton("Destination overview","arrow","back"))+
      relFrame('<section class="rel-board in-board" aria-labelledby="in-title">'+context+'<div class="ln-inner">'+content+'</div></section>');
}
function incidentChatRecord(){
  const s=incidentRecord(incidentState.step);
  return {label:s.name+" · "+incidentId,summary:s.detail,rows:incidentEvidence(incidentState.step)};
}
function incidentAction(action,value,key){
  if(action==="rel-incident-mode"&&Object.hasOwn(incidentModes,value)){
    if(incidentState.mode!==value){
      relClearSubject();incidentState.mode=value;
      incidentState.step=value==="active"?2:incidentCount()-1;incidentState.option="reconcile";
      render(mediaSmall.matches?"ln-scenario":key);announce(incidentModes[value].caption);
    }
    return true;
  }
  if(!incidentAllowed())return true;
  if(action==="rel-incident-step"&&/^[0-4]$/.test(value)&&Number(value)<incidentCount()){
    incidentState.step=Number(value);render(key);announce(incidentRecord(incidentState.step).name);return true;
  }
  if(action==="rel-incident-option"&&incidentUsable()&&Object.hasOwn(incidentOptions,value)){
    incidentState.option=value;render(key);return true;
  }
  if(action==="rel-incident-candidate"){if(incidentUsable())relReceipt("Sample response review",incidentCandidate(),key);return true;}
  if(action==="rel-incident-evidence"){relReceipt("Sample checkpoint evidence",incidentEvidence(incidentState.step),key);return true;}
  if(action==="rel-incident-runbook"){relReceipt("Sample recovery runbook",incidentRunbook(),key);return true;}
  if(action==="rel-incident-summary"){if(!incidentUsable())relReceipt("Sample readback evidence",incidentEvidence(incidentCount()-1),key);return true;}
  if(action==="rel-incident-origin"){
    if(obsAccessible()){
      Object.assign(obsCurrent(),{metric:0,window:2,tab:"metrics"});
      relOpen("observability",{keepDock:true});
    }
    return true;
  }
  return false;
}

const backupModes={current:{caption:"Recorded inventory"},stale:{caption:"Stale evidence"},empty:{caption:"No inventory"},restricted:{caption:"Access restricted"}};
const backupState={mode:"current",point:2};
const backupPolicy={id:"db-retention-preview-r3",days:7,at:"30 Nov 2026 · 15:12 UTC"};
const backupInventory={id:"backup-inventory-preview-1512",at:"30 Nov 2026 · 15:12 UTC"};
const backupAllowed=()=>backupState.mode!=="restricted"&&dataDatabaseOpen();
const backupListed=()=>backupAllowed()&&backupState.mode!=="empty";
const backupPoint=()=>dataPoints[backupState.point];
const backupConversationKey=(view,point)=>relConvoKey(view)+"/"+point.id;
function backupClearConversations(){
  for(const view of ["backups","database"])for(const point of dataPoints)dataClearConversation(backupConversationKey(view,point));
}
function backupStatus(point){
  if(point.state==="gap")return {tone:"gap",label:"Coverage gap",icon:"info"};
  if(dataState.database==="gap"&&point===dataPoints[2])return {tone:"gap",label:"Integrity missing",icon:"info"};
  if(backupState.mode==="stale")return {tone:"stale",label:"Historical only",icon:"clock"};
  return {tone:"good",label:"Integrity verified",icon:"check"};
}
const backupEligible=()=>backupListed()&&backupStatus(backupPoint()).tone==="good";
const backupRetention=()=>backupPolicy.id+" · "+backupPolicy.days+" days";
function backupCoverageRows(){
  return [["Scope",dataScope+" / "+dataDbName],["Database","db-preview-07"],["Inventory window","30 Nov 2026 · 14:00–15:12 UTC"],
    ["Inventory receipt",backupInventory.id+" · "+backupInventory.at],["Freshness",backupState.mode==="stale"?"Historical only. Current inventory and policy need a fresh readback.":"Recorded inventory and policy from this sample window"],["Retention policy",backupRetention()],["Policy observed",backupPolicy.at],
    ["Coverage limit","Only the listed discrete observations are evidenced. Continuous point-in-time coverage is unverified."]];
}
function backupRows(){
  if(!backupListed())return [["Status",backupAllowed()?"No inventory":"Access restricted"]];
  const p=backupPoint(),state=backupStatus(p);
  const rows=[["Scope",dataScope+" / "+dataDbName],["Database","db-preview-07"],["Selected point",p.id+" · 30 Nov 2026 · "+p.time+" UTC"],["State",state.label],["Inventory receipt",backupInventory.id+" · "+backupInventory.at]];
  if(state.tone==="gap")return rows.concat([["Source",p.state==="gap"?p.proof:"Integrity observation missing"],["Eligibility","Held · No eligible inventory or integrity receipt for this point"]]);
  return rows.concat([["Snapshot checksum",p.checksum],["Integrity verified","30 Nov 2026 · "+p.verifiedAt+" UTC · "+p.proof],
    ["Retention",backupRetention()],["Target",backupEligible()?"db-lab-07 · isolated Preview database":"No target is eligible while the sample is stale"],
    ["Eligibility",backupEligible()?"Eligible for isolated rehearsal review. Separate approval required.":"Held. Obtain a current inventory and policy readback."]]);
}
function backupTimeline(){
  const items=dataPoints.map((p,i)=>{
    const state=backupStatus(p);
    return '<li class="'+state.tone+'">'+relButton('<span class="bk-point-copy"><time>'+p.time+' UTC</time><strong>'+state.label+'</strong></span>',state.icon,
      "backup-point",String(i),{cl:"btn bk-point",pressed:i===backupState.point,title:p.time+" UTC, "+state.label})+'</li>';
  }).join("");
  return '<section class="bk-map" aria-labelledby="bk-map-title"><div class="bk-panelhead"><h3 id="bk-map-title">Recovery point timeline</h3><small>30 Nov 2026 · UTC</small></div>'+
    '<ol class="bk-track">'+items+'</ol><div class="bk-cadence"><span>'+icon("file")+' Discrete backup observations</span><span>'+icon("clock")+' Inventory read at 15:12 UTC</span></div></section>';
}
function backupInspector(){
  const p=backupPoint(),status=backupStatus(p),eligible=backupEligible();
  const detail=status.tone==="gap"?"No qualifying backup evidence is available for this point.":
    status.tone==="stale"?"Refresh the inventory and policy before using this point.":dataAge(p)+" min old at the 15:12 UTC inventory readback.";
  const rows=status.tone==="gap"?[["Backup evidence","Unavailable for this point"],["Proposed target","Held"]]:
    [["Captured",p.time+" UTC"],["Integrity verified",p.verifiedAt+" UTC"+(status.tone==="stale"?" · historical":"")],["Proposed target",eligible?"db-lab-07 · Isolated Preview":"Held · stale evidence"]];
  return '<aside class="bk-inspector" aria-labelledby="bk-point-title"><div class="bk-panelhead"><h3 id="bk-point-title">Selected point</h3>'+tag(status.label,status.icon,status.tone==="good"?"observed":"stale")+'</div>'+
    '<div class="bk-reading '+status.tone+'" aria-live="polite"><strong class="mono">'+p.id+'</strong><p>'+detail+'</p></div>'+
    '<div class="bk-facts">'+facts(rows)+'</div><div class="bk-actions">'+relButton("Point evidence","file","backup-evidence")+
    (eligible?relButton("Review rehearsal","arrow","backup-rehearse","",{cl:"btn primary"}):"")+'</div></aside>';
}
function backupView(){
  const available=backupAllowed(),listed=backupListed();
  const context='<div class="rel-context"><div>'+icon("lock")+' <span>'+(available?dataScope:"Backup access restricted")+'</span>'+tag("Sample data","file")+'</div>'+
    linkModeControls("Backup evidence scenario",backupModes,backupState.mode,"backup-mode")+'</div>';
  const main=!available?'<section class="ln-empty" aria-labelledby="bk-title">'+icon("lock")+'<h2 id="bk-title">Access restricted</h2><p>Backup identities, integrity receipts and rehearsal targets are hidden.</p></section>':
    !listed?'<section class="ln-empty" aria-labelledby="bk-title">'+icon("box")+'<h2 id="bk-title">No backup inventory</h2><p>This sample contains no backup records for the selected environment. Restore eligibility is unknown.</p></section>':
    '<div class="bk-head"><div><h2 id="bk-title">'+dataDbName+'</h2><p>db-preview-07 · PostgreSQL</p></div>'+(backupState.mode==="stale"?tag("Inventory stale","clock","stale"):"")+'</div>'+
    '<div class="bk-layout">'+backupTimeline()+backupInspector()+'</div>'+
    '<div class="bk-policy"><div>'+icon("shield")+' <b>Retention policy</b> <span>'+backupPolicy.days+' days · '+(backupState.mode==="stale"?"Historical policy":"Recorded policy")+'</span></div>'+
    relButton("Coverage & retention","file","backup-policy")+'</div>';
  return heading("Backups & Restore",false,relButton("Destination overview","arrow","back"))+
    relFrame('<section class="rel-board bk-board" aria-labelledby="bk-title">'+context+'<div class="ln-inner">'+main+'</div></section>');
}
function backupHandoffValid(point){
  return backupEligible()&&point.id===backupPoint().id&&point.checksum===backupPoint().checksum;
}
function backupChatRecord(){
  return {label:backupListed()?backupPoint().id:"No backup inventory",summary:!backupListed()?"No backup records are available in this sample.":backupEligible()?"This backup has integrity evidence and can be reviewed for an isolated rehearsal.":"This recovery point is held pending qualifying evidence.",rows:backupRows()};
}
function backupAction(action,value,key){
  if(action==="rel-backup-mode"&&Object.hasOwn(backupModes,value)&&dataDatabaseOpen()){
    if(value!==backupState.mode){
      relClearSubject();backupClearConversations();
      dataClearHandoff();backupState.mode=value;
      render(mediaSmall.matches?"ln-scenario":key);announce(backupModes[value].caption);
    }
    return true;
  }
  if(!backupListed())return true;
  if(action==="rel-backup-point"&&/^[0-2]$/.test(value)){
    const i=Number(value);
    if(i!==backupState.point){dataClearHandoff("backup");backupState.point=i;render(key);announce(backupStatus(backupPoint()).label);}
    return true;
  }
  if(action==="rel-backup-evidence"){relReceipt("Sample recovery point evidence",backupRows(),key);return true;}
  if(action==="rel-backup-policy"){relReceipt("Sample coverage & retention",backupCoverageRows(),key);return true;}
  if(action==="rel-backup-rehearse"){if(backupEligible())dataStartHandoff(backupPoint(),"backup");return true;}
  return false;
}

const computeScopeName="Ask PAIGE / Release Console / Preview";
const computeModes={recorded:{caption:"Healthy dependencies"},drift:{caption:"Degraded worker"},replicas:{caption:"Replica drift"},dependency:{caption:"Stale dependency"},telemetry:{caption:"Telemetry missing"},quota:{caption:"Quota unverified"},price:{caption:"Price unavailable"},restricted:{caption:"Access restricted"}};
const computeSamples={
  intake:{label:"Release intake",version:"v5",runtime:"release-intake",role:"Request handler",observed:2,ready:2,desired:2,memory:[39,44,52,60,48],series:[44,63,87,76,54],rate:24,limit:3,budget:90,source:"compute-intake-1530"},
  worker:{label:"Release worker",version:"v3",runtime:"release-worker",role:"Queue consumer",observed:2,ready:2,desired:2,memory:[56,68,77,75,69],series:[58,79,92,88,67],rate:16,limit:3,budget:64,source:"compute-worker-1530"}
};
const computeNodes={
  ingress:{label:"Private ingress",role:"HTTPS listener",icon:"graph",source:"ingress-preview-r18"},
  intake:{...computeSamples.intake,icon:"cpu"},
  queue:{label:"release-events",role:"Durable queue",icon:"box",source:"queue-preview-r18"},
  worker:{...computeSamples.worker,icon:"cpu"}
};
const computeEdges=[["ingress","intake","Routes HTTPS requests"],["intake","queue","Publishes release events"],["queue","worker","Delivers queued events"]];
const computeMetrics={cpu:{caption:"CPU",series:"series",description:"Five-minute p95 across runnable replicas",threshold:80},memory:{caption:"Memory",series:"memory",description:"Five-minute peak of reserved memory",threshold:85}};
const computeWindows=["15:00","15:05","15:10","15:15","15:20"];
const computeSnapshot="30 Nov 2026 · 15:30 UTC";
const computeState={app:"release-console",env:"preview",workload:"intake",resource:"intake",mode:"recorded",extra:1,change:"scale",metric:"cpu",diagram:"graph",pane:"workload"};
function computeResource(key){
  const node=computeNodes[key];
  if(key==="worker"&&["drift","replicas"].includes(computeState.mode)){
    return {...node,observed:computeState.mode==="replicas"?1:2,ready:1,source:computeState.mode==="drift"?"compute-worker-readiness-1530":"compute-worker-drift-1530"};
  }
  return node;
}
const computeWorkload=()=>computeResource(computeState.workload);
const computeApp=()=>registryApps().find(a=>a.id===computeState.app)||registryApps()[0];
const computeEnv=()=>computeApp()?.envs.find(e=>e.id===computeState.env)||computeApp()?.envs[0];
const computeTargetScope=()=>[registryCompany()?.name,computeApp()?.name,computeEnv()?.name].filter(Boolean).join(" / ");
const computeScoped=()=>scope.company==="ask-paige"&&computeApp()?.id==="release-console"&&computeEnv()?.id==="preview";
const computeHistorical=()=>registryHistorical()||envMode()==="stale";
const computeHasAccess=()=>relPermitted("compute")&&registryAllowed()&&registryEnvAllowed();
const computeAllowed=()=>computeHasAccess()&&computeState.mode!=="restricted";
const computeLoaded=()=>computeAllowed()&&computeScoped();
const computeCanPlan=()=>computeLoaded()&&!computeHistorical()&&registryCanReview()&&envMode()==="current";
const computeMoney=thousandths=>"$"+(thousandths/1000).toFixed(3)+"/h";
const computeTarget=()=>computeWorkload().desired+(computeState.change==="scale"?computeState.extra:0);
const computeHealth=key=>computeHistorical()?"Stale observation":key==="queue"&&computeState.mode==="dependency"?"Stale evidence":key==="worker"&&computeResource(key).ready!==computeResource(key).desired?"Degraded":"Healthy";
const computeTone=key=>computeHealth(key)==="Healthy"?"observed":"stale";
const computeConvoKey=workload=>relConvoKey("compute")+"/"+(computeApp()?.id||"none")+"/"+(computeEnv()?.id||"none")+"/"+(computeScoped()?workload:"empty");
const computeAttached=key=>computeEdges.filter(([a,b])=>a===key||b===key);
const computeEdgeText=([a,b,verb])=>computeNodes[a].label+" → "+computeNodes[b].label+" · "+verb;
function computeBlocks(){
  const w=computeWorkload();
  const target=computeTarget();
  return [
    ...(!computeCanPlan()?[computeHistorical()?"Workload or scope evidence is historical.":"The current scope is read-only."]:[]),
    ...(computeState.mode==="dependency"?["Queue dependency evidence is stale."]:[]),
    ...(computeHealth("worker")==="Degraded"&&computeState.workload==="intake"?["The downstream Release worker is degraded. Reconcile the dependency before changing intake."]:[]),
    ...(computeState.mode==="telemetry"?["CPU and memory utilization are unavailable."]:[]),
    ...(computeState.mode==="quota"?["Current workload quota is unverified."]:target>w.limit?["Target exceeds the recorded "+w.limit+"-replica quota."]:[]),
    ...(computeState.mode==="price"?["The compute rate is unavailable."]:target*w.rate>w.budget?["Modeled compute cost exceeds the sample guard."]:[]),
    ...(w.observed!==w.desired?["Reconcile desired and observed replicas before making a change."]:[]),
    ...(w.ready!==w.desired?["Readiness is below the desired replica count."]:[]),
    ...(computeState.change==="restart"&&w.ready<2?["A rolling restart requires at least two ready replicas."]:[])
  ];
}
function computeMetricRows(){
  const w=computeWorkload(),metric=computeState.metric,m=computeMetrics[metric],missing=computeState.mode==="telemetry";
  return [["Scope",computeScopeName],["Workload",w.runtime+" "+w.version],["Aggregation",m.description],
    ["Window","30 Nov 2026 · 15:00–15:25 UTC · five-minute buckets"],["Freshness",computeHistorical()?"Historical sample":"Recorded sample · received 15:27 UTC"],
    ["Source",missing?"No qualifying source":metric+"-"+w.runtime+"-1525"],["Readings",missing?"Unavailable":w[m.series].map((v,i)=>computeWindows[i]+" "+v+"%").join(" · ")],
    ["Review line",m.threshold+"% · sample threshold"],["Coverage",missing?"No readings. Replica and readiness receipts are independent.":"5 of 5 buckets · 2-minute delivery lag · retention unverified"]];
}
function computeRows(kind){
  const w=computeWorkload(),target=computeTarget(),resource=computeState.resource,node=computeResource(resource);
  if(kind==="metric")return computeMetricRows();
  if(kind==="topology")return [["Scope",computeScopeName],["Topology receipt","topology-preview-r18"],["Observation",computeSnapshot],
    ["Freshness",computeHistorical()||computeState.mode==="dependency"?"Historical or stale evidence present":"Recorded sample"],...computeEdges.map(edge=>["Relationship",computeEdgeText(edge)]),
    ["Coverage","Recorded relationships only. No traffic volume or unrecorded edges inferred."]];
  if(kind==="workload"){
    return [["Scope",computeScopeName],["Resource",node.label+(node.version?" "+node.version:"")],["Ownership","Release Engineering"],
      ["Health",computeHealth(resource)],
      ["Observation",node.version?(node.ready+" of "+node.desired+" ready · "+(node.ready!==node.desired?"controller did not record a cause":"sampled readiness checks passed")):resource==="queue"&&computeState.mode==="dependency"?"Last queue check is stale. Current health unknown.":"Sample endpoint check passed"],
      ["Source",resource==="queue"&&computeState.mode==="dependency"?"queue-preview-last-r17 · 30 Nov 2026 · 15:12 UTC":node.source+" · "+computeSnapshot],...(node.version?[["Capacity",node.desired+" desired · "+node.observed+" observed · 1 vCPU and 512 MiB per replica"]]:[]),
      ["Topology","topology-preview-r18"],...computeAttached(resource).map(edge=>["Relationship",computeEdgeText(edge)])];
  }
  const restart=computeState.change==="restart";
  const blocks=computeBlocks();
  const missing=computeState.mode==="telemetry";
  const dependency=w.role==="Request handler"?"Queue publish and downstream worker":"Queue delivery and downstream acknowledgements";
  const worker=computeResource("worker");
  const queueReadback=computeState.mode==="dependency"?"Queue unknown · queue-preview-last-r17 at 15:12 UTC":"Queue check · queue-preview-r18 at 15:30 UTC";
  const dependencyReadback=(computeHistorical()?"Current dependency health unknown · last recorded: ":"")+
    queueReadback+" · Worker "+worker.ready+" of "+worker.desired+" ready · "+worker.source+" at 15:30 UTC";
  const cpuPeaks=w.series.filter(value=>value>=computeMetrics.cpu.threshold).length;
  return [["Exact target",w.runtime+" "+w.version+" · Preview"],["Replica readback",w.source+" · "+computeSnapshot],
    ["Proposed target",restart?"Replace one replica at a time · maintain "+w.desired+" desired":target+" replicas · "+target+" vCPU · Preview only"],
    ["Quota",computeState.mode==="quota"?"Unverified":"Up to "+w.limit+" replicas · quota-preview-r3"],
    ["Estimate",computeState.mode==="price"?"Unavailable":computeMoney(w.desired*w.rate)+" → "+computeMoney(target*w.rate)+" · steady-state compute only"],
    ["Cost basis",computeState.mode==="price"?"No qualifying rate":computeMoney(w.rate)+" per replica · rate-preview-r3 · guard "+computeMoney(w.budget)+(restart?" · transient restart charges unmodeled":"")],
    ["Utilization evidence",missing?"CPU and memory readings unavailable":"CPU peak "+Math.max(...w.series)+"% · "+cpuPeaks+" of 5 buckets at or above 80%. Memory peak "+Math.max(...w.memory)+"%. Window 15:00–15:25 UTC · cpu-"+w.runtime+"-1525 · memory-"+w.runtime+"-1525."],
    ["Dependencies",dependency+" · topology-preview-r18 · "+computeSnapshot],
    ["Dependency health evidence",dependencyReadback],
    ["Availability",restart?"No surge. After taking one replica out, keep at least "+Math.max(w.desired-1,1)+" ready. Wait for readiness before the next replacement. A failed check or loss of the remaining replica holds the operation.":"Additional replicas may add headroom. Verify readiness and dependency headroom independently."],
    ["Approval scope","One exact Preview change · authorized workspace operator · separate approval required"],
    ["Verify after approval","Confirm "+target+" of "+target+" ready, repeat the dependency checks and compare new CPU and memory readings with the baseline. Reconcile unknown effects before changing again."],
    ["Recovery",restart?"Pause further replacements. Any corrective action requires its own authority.":"A separately reviewed return to "+w.desired+" desired replicas is the recovery candidate."],
    ["Review state",blocks.length?"Held. "+blocks.join(" "):"Eligible for review. Separate approval required."],["Operation","No change admitted"]];
}
function computeTopology(){
  const graph=computeState.diagram==="graph";
  const endpoint=(key,side)=>relButton('<b>'+computeNodes[key].label+'</b><small data-tone="'+computeTone(key)+'">'+computeHealth(key)+'</small>',"","compute-resource",key,{key:"rel-compute-edge-"+key+"-"+side,cl:"btn cp-endpoint",pressed:key===computeState.resource});
  const body=graph?'<ol class="cp-path">'+Object.entries(computeNodes).map(([key,node],i)=>
    '<li>'+(i?'<span class="cp-edge-label" aria-hidden="true">'+["","Routes","Publishes","Delivers"][i]+'</span>':'')+
    relButton('<span class="cp-node-icon">'+icon(node.icon)+'</span><span class="cp-node-copy"><b>'+node.label+'</b><small>'+node.role+'</small><small class="cp-node-state" data-tone="'+computeTone(key)+'">'+computeHealth(key)+'</small></span>',"","compute-resource",key,{cl:"btn cp-node",pressed:key===computeState.resource})+'</li>').join("")+'</ol>':
    '<ol class="cp-relationships">'+computeEdges.map(([from,to,verb])=>'<li>'+endpoint(from,"from")+'<span>'+verb+' →</span>'+endpoint(to,"to")+'</li>').join("")+'</ol>';
  return '<section class="cp-topology" aria-labelledby="cp-topology"><div class="cp-panelhead"><h2 id="cp-topology">Dependencies</h2>'+
    relChoice("Dependency view",{graph:{caption:"Graph"},list:{caption:"List"}},"compute-diagram",computeState.diagram)+
    '</div>'+body+'<div class="cp-foot"><span>Recorded topology · 15:30 UTC</span>'+relButton("Topology receipt","file","compute-topology")+'</div></section>';
}
function computeChart(){
  const w=computeWorkload(),m=computeMetrics[computeState.metric];
  const content=computeState.mode==="telemetry"?'<div class="cp-telemetry"><b>CPU and memory utilization unavailable</b><p>Replica and readiness receipts remain available.</p></div>':
    '<figure class="cp-figure" aria-labelledby="cp-chart-title"><div class="cp-axis" aria-hidden="true"><span>100%</span><span>50%</span><span>0%</span></div><ol class="cp-bars" style="--cp-limit:'+(100-m.threshold)/100+'" aria-label="'+m.description+'">'+w[m.series].map((value,i)=>
      '<li class="'+(value>=m.threshold?"above":"")+'"><div class="cp-column" style="--cp-value:'+value+'%"><span><b>'+value+'%</b></span></div><time>'+computeWindows[i]+'</time></li>').join("")+
      '</ol></figure><div class="cp-foot"><span><i></i>'+m.threshold+'% review line</span><span>'+(computeHistorical()?"Historical · ":"")+'UTC · 15:00–15:25 · 5 min</span></div>';
  return '<section class="cp-chart" aria-labelledby="cp-chart-title"><div class="cp-panelhead"><div><h2 id="cp-chart-title">Utilization</h2><small>'+w.label+' · '+m.description+'</small></div>'+
    '<div class="rel-controls">'+relChoice("Utilization metric",computeMetrics,"compute-metric",computeState.metric)+relButton("Metric receipt","file","compute-cpu")+'</div></div>'+content+'</section>';
}
function computeInspector(){
  const w=computeWorkload(),key=computeState.resource,node=computeResource(key);
  const related=computeAttached(key).map(edge=>'<li>'+esc(computeEdgeText(edge))+'</li>').join("");
  if(!node.version){
    return '<aside class="cp-inspector" aria-label="Resource inspector"><div class="cp-panelhead"><h2>'+node.label+'</h2>'+tag(computeHealth(key),"info",computeTone(key))+'</div>'+
      '<div class="cp-inspector-body"><p>'+node.role+' · Release Engineering</p><h3>Connected to this resource</h3><ul class="cp-related">'+related+'</ul>'+
      relButton("Resource receipt","file","compute-source")+'</div></aside>';
  }
  const blocks=computeBlocks();
  const scale=computeState.change==="scale";
  const options=Object.fromEntries([1,2].map(i=>[String(i),{caption:(w.desired+i)+" replicas"}]));
  const detail=computeState.mode==="price"?"Estimate unavailable":computeMoney(computeTarget()*w.rate)+" modeled compute";
  return '<aside class="cp-inspector" aria-label="Resource inspector"><div class="cp-panelhead"><div><h2>'+w.label+'</h2><small>'+w.role+' · '+w.version+'</small></div>'+tag(computeHealth(key),w.ready===w.desired?"check":"info",computeTone(key))+'</div>'+
    '<div class="cp-inspector-body"><div class="cp-counts"><div><strong>'+w.observed+'</strong><small>Observed</small></div><div><strong>'+w.desired+'</strong><small>Desired</small></div><div><strong>'+w.ready+'/'+w.desired+'</strong><small>'+(computeHistorical()?"Last observed ready":"Ready")+'</small></div></div>'+
    '<div class="cp-inspector-line"><small>'+w.runtime+' · Release Engineering</small>'+relButton("Workload receipt","file","compute-source")+'</div>'+
    '<div class="cp-inspector-line"><small>'+(computeState.mode==="quota"?"Quota unverified":"Quota "+w.limit+" replicas · 512 MiB each")+'</small></div>'+
    '<div class="cp-plan"><h3>Propose a change</h3>'+relChoice("Change type",{scale:{caption:"Scale"},restart:{caption:"Rolling restart"}},"compute-change",computeState.change)+
    (scale?relChoice("Proposed replica count",options,"compute-target",String(computeState.extra)):'<p>Replace one at a time · keep '+w.desired+' desired</p>')+
    '<p>'+detail+' · Preview</p><p class="cp-disposition '+(blocks.length?"held":"")+'" aria-live="polite">'+icon(blocks.length?"lock":"shield")+
    ' '+esc(blocks[0]||"Separate approval required")+(blocks.length>1?' · '+(blocks.length-1)+' more hold'+(blocks.length>2?'s':''):'')+'</p>'+
    relButton(blocks.length?"Inspect held proposal":"Review proposal","arrow","compute-plan","",{cl:blocks.length?"btn":"btn primary"})+'</div></div></aside>';
}
function computeSelect(label,items,action,selected){
  return '<label><span>'+label+'</span><select class="field" id="cp-'+action+'" data-key="cp-'+action+'">'+items.map(i=>
    '<option value="'+esc(i.id)+'"'+(i.id===selected?" selected":"")+'>'+esc(i.name)+'</option>').join("")+'</select></label>';
}
function computeView(){
  const context='<div class="rel-context"><div>'+icon("lock")+' <span>'+(computeAllowed()?esc(computeTargetScope()):"Compute evidence restricted")+'</span>'+tag(computeHistorical()?"Historical sample":"Recorded sample","file")+'</div>'+
    (computeScoped()&&computeHasAccess()?'<div class="cp-scenario">'+computeSelect("Sample scenario",Object.entries(computeModes).map(([id,value])=>({id,name:value.caption})),"mode",computeState.mode)+'</div>':'')+'</div>';
  const selectors=computeAllowed()?'<div class="cp-selectors">'+computeSelect("Application",registryApps(),"app",computeApp()?.id)+
    computeSelect("Environment",computeApp()?.envs||[],"env",computeEnv()?.id)+'</div>':'';
  let content='<section class="ln-empty"><h2>Access restricted</h2><p>Workload evidence and proposals are hidden.</p></section>';
  if(computeAllowed())content=computeScoped()?'<div class="cp-mobile-nav">'+relChoice("Compute panel",{workload:{caption:"Workload"},dependencies:{caption:"Dependencies"},utilization:{caption:"Utilization"}},"compute-pane",computeState.pane)+'</div>'+
    '<div class="cp-grid" data-pane="'+computeState.pane+'">'+computeTopology()+computeInspector()+(Object.hasOwn(computeSamples,computeState.resource)?computeChart():"")+'</div>':
    '<section class="ln-empty"><h2>No workload evidence in this environment</h2><p>Choose an environment with recorded workload evidence.</p></section>';
  return heading("Infrastructure / Compute",false,mediaSmall.matches?"":button("Company overview","arrow","page",{value:"overview",key:"cp-company-overview"}))+
    relFrame('<section class="rel-board cp-board" aria-label="Compute evidence">'+context+'<div class="ln-inner">'+selectors+content+'</div></section>');
}
function computeChatRecord(){
  if(!computeLoaded())return {label:computeTargetScope(),summary:"No scoped workload evidence is available.",rows:[["Scope",computeTargetScope()]]};
  const node=computeResource(computeState.resource);
  return {label:(node.runtime||node.label)+(node.version?" "+node.version:""),
    summary:computeHealth(computeState.resource)+" · recorded sample. Open the resource receipt for coverage.",rows:computeRows("workload")};
}
function computeProposal(key){
  const w=computeWorkload(),blocks=computeBlocks(),priced=computeState.mode!=="price";
  const restart=computeState.change==="restart";
  const numbers=[["Desired baseline",w.desired],["Proposed",computeTarget()]].map(([name,count])=>'<div><small>'+name+'</small><strong>'+
    (name==="Proposed"&&restart?"Rolling restart":count+" replicas")+'</strong><small>'+(priced?computeMoney(count*w.rate)+" modeled compute":"Estimate unavailable")+'</small></div>').join("");
  const rows=computeRows("proposal").filter(([name])=>!["Review state","Operation"].includes(name));
  const content='<div class="cp-proposal"><p>'+computeScopeName+' · '+w.runtime+' '+w.version+'</p><div class="cp-comparison">'+numbers+'</div>'+
    '<div class="cp-proposal-gate '+(blocks.length?"held":"")+'">'+icon(blocks.length?"lock":"shield")+'<div><b>'+(blocks.length?"Proposal held":"Separate approval required")+'</b>'+
    (blocks.length?'<ul>'+blocks.map(reason=>'<li>'+esc(reason)+'</li>').join("")+'</ul>':'')+'<p>No change admitted</p></div></div>'+
    facts(rows.map(([name,value])=>[name,esc(value)]))+
    '<div class="cp-dialog-foot">'+button("Back to workload","arrow","close",{key:"cp-close-review"})+'</div></div>';
  showDialog(restart?"Rolling restart review":"Scaling review",content,key,"#dialog-title");
}
function computeClearEvidence(purge=false){
  const prefix=relConvoKey("compute")+"/";
  const subjects=new Set([...Object.keys(scope.communications),...Object.keys(scope.draft),...Object.keys(scope.reply)]);
  for(const id of subjects){
    if(!id.startsWith(prefix))continue;
    if(purge)dataClearConversation(id);
    else if(scope.communications[id]){
      scope.communications[id].relInput=null;
      scope.communications[id].relReply=null;
    }
  }
  if(purge&&relView()==="compute")relClearSubject();
}
function computeAction(action,value,key){
  if(action==="rel-compute-mode"&&Object.hasOwn(computeModes,value)&&computeScoped()&&computeHasAccess()){
    if(value!==computeState.mode){
      if(value==="restricted")computeClearEvidence(true);
      else if(["telemetry","dependency","drift","replicas"].some(mode=>mode===value||mode===computeState.mode))computeClearEvidence();
      computeState.mode=value;computeState.extra=1;
      render(key);announce(computeModes[value].caption);
    }
    return true;
  }
  if(!computeAllowed())return true;
  if(action==="rel-compute-app"||action==="rel-compute-env"){
    const isApp=action==="rel-compute-app";
    const items=isApp?registryApps():computeApp()?.envs||[];
    if(items.some(item=>item.id===value)){
      if(isApp){computeState.app=value;computeState.env="";}else computeState.env=value;
      computeState.resource=computeState.workload="intake";computeState.extra=1;computeState.metric="cpu";
      render(key);announce(computeTargetScope());
    }
    return true;
  }
  if(!computeLoaded())return true;
  if(action==="rel-compute-resource"&&Object.hasOwn(computeNodes,value)){
    computeState.resource=value;
    if(Object.hasOwn(computeSamples,value)){computeState.workload=value;computeState.extra=1;}
    render(key);announce(computeNodes[value].label);return true;
  }
  if(action==="rel-compute-pane"&&["workload","dependencies","utilization"].includes(value)){
    computeState.pane=value;
    if(value==="dependencies")computeState.diagram="list";
    else computeState.resource=computeState.workload;
    render(key);return true;
  }
  if(action==="rel-compute-diagram"&&["graph","list"].includes(value)){
    computeState.diagram=value;render(key);return true;
  }
  if(action==="rel-compute-metric"&&Object.hasOwn(computeMetrics,value)){
    computeState.metric=value;render(key);return true;
  }
  if(action==="rel-compute-change"&&["scale","restart"].includes(value)){
    computeState.change=value;render(key);return true;
  }
  if(action==="rel-compute-target"&&["1","2"].includes(value)){
    computeState.extra=Number(value);render(key);return true;
  }
  if(action==="rel-compute-cpu"&&Object.hasOwn(computeSamples,computeState.resource)){relReceipt("Recorded "+computeMetrics[computeState.metric].caption+" evidence",computeRows("metric"),key);return true;}
  if(action==="rel-compute-source"){relReceipt("Recorded resource evidence",computeRows("workload"),key);return true;}
  if(action==="rel-compute-topology"){relReceipt("Recorded topology evidence",computeRows("topology"),key);return true;}
  if(action==="rel-compute-plan"&&Object.hasOwn(computeSamples,computeState.resource)){computeProposal(key);return true;}
  return false;
}

const memberCompanyCatalog=[
 ["ask-paige","Ask PAIGE","Ask PAIGE"],["agent-ai","PAIGE Agent AI","Agent AI"],["folio","PAIGE Folio","Folio"],
 ["intelligence","PAIGE Intelligence","Intelligence"],["maps","PAIGE Maps","Maps"],["secure","PAIGE Secure","Secure"]
];
const memberFixtures={
 maya:{name:"Maya Chen",initials:"MC",email:"maya.chen@example.org",role:"Organization owner",grants:{}},
 alex:{name:"Alex Rivera",initials:"AR",email:"alex.rivera@example.org",role:"Member",grants:{
   "ask-paige":[["Operator","Direct grant","grant-ap-042"],["Viewer","Platform Support group","group-ps-011"]],
   "agent-ai":[["Viewer","Platform Support group","group-ps-012"]],folio:[["Viewer","Direct grant","grant-fo-021"]]}},
 jordan:{name:"Jordan Lee",initials:"JL",email:"jordan.lee@example.org",role:"Member",grants:{
   intelligence:[["Operator","Direct grant","grant-in-037"]],maps:[["Viewer","Release Review group","group-rr-008"]],
   secure:[["Viewer","Release Review group","group-rr-009"]]}},
 sam:{name:"Sam Patel",initials:"SP",email:"sam.patel@example.org",role:"Invitation pending",grants:{},invite:{company:"secure",role:"Viewer",receipt:"invite-sec-017",expires:"7 Dec 2026 · 16:00 UTC"}}
};
const memberCompanies=()=>memberCompanyCatalog.filter(([key])=>authorizedCompanies().some(company=>company.id===key));
const memberModes={owner:{caption:"Owner view"},viewer:{caption:"Read-only"},expired:{caption:"Expired invite"},restricted:{caption:"Access restricted"}};
const memberRoles={Viewer:1,Operator:2,Owner:3};
const memberState={member:"alex",company:"ask-paige",mode:"owner",filter:"all",draft:null};
const memberCurrent=()=>memberFixtures[memberState.member];
const memberAllowed=()=>memberState.mode!=="restricted";
const memberCanManage=()=>!!memberCompanyName()&&(memberState.mode==="owner"||memberState.mode==="expired");
const memberCompanyName=(key=memberState.company)=>memberCompanies().find(([id])=>id===key)?.[1]||"";
const memberGrant=(member,key)=>member.role==="Organization owner"?[["Owner","Organization ownership","org-owner-001"]]:member.grants[key]||[];
const memberEffective=grants=>grants.reduce((best,[role])=>(memberRoles[role]||0)>(memberRoles[best]||0)?role:best,"No access");
const memberDirect=(member=memberCurrent(),key=memberState.company)=>memberGrant(member,key).find(([,origin])=>origin==="Direct grant");
const memberKey=(id=memberState.member,key=memberState.company)=>relConvoKey("orgMembers")+"/"+id+"/"+key;
const memberIsPending=member=>member.role==="Invitation pending";
const memberVisible=id=>Object.hasOwn(memberFixtures,id)&&(!memberIsPending(memberFixtures[id])||!!memberCompanyName(memberFixtures[id].invite.company));
const memberCanInspect=()=>memberAllowed()&&!!memberCompanyName()&&memberVisible(memberState.member)&&(memberState.filter!=="invited"||memberIsPending(memberCurrent()));
const memberLabel=member=>memberIsPending(member)&&memberState.mode==="expired"?"Invitation expired":member.role;
function memberReceipt(){
  const record=memberCurrent(),grants=memberGrant(record,memberState.company);
  return [["Organization","PAIGE Cloud · organization access sample"],["Member",record.name+" · "+memberLabel(record)],["Company",memberCompanyName()],
    ["Effective role",memberEffective(grants)],...grants.map(([role,from,receipt])=>[from,role+" · "+receipt]),
    ...(memberIsPending(record)?[["Invitation target",memberCompanyName(record.invite.company)],["Proposed invitation role",record.invite.role],["Invitation receipt",record.invite.receipt],["Invitation",memberState.mode==="expired"?"Expired · no company access":"Pending acceptance · expires "+record.invite.expires]]:[]),
    ["Directory receipt","org-access-1600 · 30 Nov 2026 · 16:00 UTC"],["Authority boundary","Sample evidence only. No invitation or grant was changed."]];
}
function memberTone(grants){
  if(!grants.length)return "none";
  if(grants.length>1)return "mixed";
  return grants[0][1]==="Direct grant"?"direct":"inherited";
}
function memberMatrix(){
  const rows=Object.entries(memberFixtures).filter(([id,record])=>memberVisible(id)&&(memberState.filter==="all"||memberIsPending(record)===(memberState.filter==="invited")));
  return '<section class="om-directory" aria-labelledby="om-directory-title"><div class="om-panelhead"><div><h3 id="om-directory-title">Member access matrix</h3><small>'+rows.length+' '+(rows.length===1?"identity":"identities")+' shown</small></div>'+
    relChoice("Directory filter",{all:{caption:"All"},active:{caption:"Members"},invited:{caption:"Invitations"}},"member-filter",memberState.filter)+'</div>'+
    '<table class="om-table"><thead><tr><th scope="col">Member</th>'+memberCompanies().map(([,label,short])=>'<th class="om-company" scope="col" title="'+label+'">'+short+'</th>').join("")+'</tr></thead><tbody>'+
    rows.map(([id,record])=>{
      const count=memberCompanies().filter(([key])=>memberGrant(record,key).length).length;
      const selected=id===memberState.member;
      return '<tr class="'+(selected?"current":"")+'"><th scope="row">'+
        relButton('<span class="om-avatar '+id+'" aria-hidden="true">'+record.initials+'</span><span class="om-member-name"><b>'+record.name+'</b><small>'+memberLabel(record)+'</small></span>',"","member-select",id,{cl:"btn om-person",pressed:selected,title:"Inspect "+record.name})+
        '<small class="om-compact-access">'+count+' of '+memberCompanies().length+' workspaces</small></th>'+memberCompanies().map(([key,label])=>{
          const grants=memberGrant(record,key),role=memberEffective(grants),tone=memberTone(grants);
          const labelText=role==="No access"?"—":role;
          return '<td class="om-company">'+relButton(labelText,"","member-cell",id+":"+key,
          {cl:"btn om-cell "+tone,pressed:selected&&key===memberState.company,title:record.name+" · "+label+" · "+role+(tone==="mixed"?" · Direct and inherited":tone==="none"?"":" · "+tone)})+'</td>';
        }).join("")+'</tr>';
    }).join("")+'</tbody></table><div class="om-legend"><span class="direct">Direct grant</span><span class="inherited">Inherited grant</span><span class="mixed">Both sources</span><span class="none">No access</span></div></section>';
}
function memberInspector(){
  const record=memberCurrent(),grants=memberGrant(record,memberState.company),effective=memberEffective(grants),canEdit=memberCanManage()&&memberDirect();
  const count=memberCompanies().filter(([key])=>memberGrant(record,key).length).length;
  const lineage=grants.length?'<ol class="om-lineage">'+grants.map(([role,origin])=>
      '<li class="'+(origin==="Direct grant"?"direct":"inherited")+'">'+icon(origin==="Direct grant"?"shield":"branch")+'<span><strong>'+role+'</strong><small>'+origin+'</small></span></li>').join("")+'</ol>':
    '<p class="om-note">'+(memberIsPending(record)?record.invite.company!==memberState.company?"No invitation targets this workspace.":memberState.mode==="expired"?"Expired invitation. Access was never granted.":"Access begins after a valid invitation is accepted.":"No grant is recorded for this workspace.")+'</p>';
  const actionState=record.role==="Organization owner"?"Owner access comes from the organization. Owner removal is held in this sample.":!memberCanManage()?"Read-only role. Membership changes are unavailable.":grants.length&&!memberDirect()?"Inherited access is managed at its source.":"";
  return '<aside class="om-inspector" aria-labelledby="om-inspector-title"><div class="om-panelhead"><h3 id="om-inspector-title" tabindex="-1">Access inspector</h3>'+tag(memberLabel(record),"shield",memberIsPending(record)?"stale":"available")+'</div>'+
    '<div class="om-identity"><span class="om-avatar '+memberState.member+'" aria-hidden="true">'+record.initials+'</span><div><b>'+record.name+'</b><small>'+count+' of '+memberCompanies().length+' company workspaces</small></div></div>'+
    '<div class="om-scope"><label for="om-company">Company workspace</label><select id="om-company" data-key="om-company-select">'+memberCompanies().map(([id,name])=>
      '<option value="'+id+'" '+(id===memberState.company?'selected':'')+'>'+name+'</option>').join("")+'</select></div>'+
    '<div class="om-effective"><small>Effective access</small><strong>'+effective+'</strong></div>'+lineage+
    (actionState?'<p class="om-note">'+actionState+'</p>':"")+
    '<div class="om-actions">'+relButton("Access receipt","file","member-source")+
    (canEdit?relButton("Change role","shield","member-draft","role")+relButton("Remove direct grant","lock","member-draft","revoke"):"")+'</div></aside>';
}
function memberView(){
  const visible=memberCompanies();
  for(const [company] of memberCompanyCatalog)if(!memberCompanyName(company))for(const id of Object.keys(memberFixtures))dataClearConversation(memberKey(id,company));
  if(!memberCompanyName())memberState.company=visible[0]?.[0]||"";
  if(!memberVisible(memberState.member))memberState.member="alex";
  const canInspect=memberCanInspect();
  const context='<div class="rel-context"><div>'+icon("org")+' <span>'+(memberAllowed()?"PAIGE Cloud / Organization":"Organization access restricted")+'</span>'+tag("Sample data","file")+'</div>'+
    linkModeControls("Organization access sample scenario",memberModes,memberState.mode,"member-mode")+'</div>';
  const main=memberAllowed()?'<div class="om-top"><div><h2 id="om-title">Workspace access</h2><p>Direct and inherited company grants · 30 Nov 2026, 16:00 UTC</p></div>'+
    (memberCanManage()?relButton("Invite member","plus","member-draft","invite",{cl:"btn primary"}):tag("Read-only","lock","stale"))+'</div>'+
    '<div class="om-grid">'+memberMatrix()+(canInspect?'<div class="om-jump">'+relButton("Inspect "+memberCurrent().name,"arrow","member-inspect")+'</div>'+memberInspector():'<div class="ln-empty"><h3>No access to inspect</h3><p>There is no authorized company or invitation in this view.</p></div>')+'</div>':
    '<section class="ln-empty" aria-labelledby="om-title">'+icon("lock")+'<h2 id="om-title">Access restricted</h2><p>Member identities, company grants and invitation drafts are hidden.</p></section>';
  return heading(relRoutes.orgMembers.title,false,relButton("Destination overview","arrow","back"))+
    relFrame('<section class="rel-board om-board" aria-labelledby="om-title">'+context+'<div class="ln-inner">'+main+'</div></section>');
}
function memberResetDraft(){
  memberState.draft=null;
}
function memberDraftEditable(d){
  return memberCanManage()&&d&&!!memberCompanyName(d.company)&&(d.kind==="invite"||d.member===memberState.member&&d.company===memberState.company&&!!memberDirect());
}
function memberDraftOpen(kind,key){
  if(!memberCanManage()||!["invite","role","revoke"].includes(kind)||kind!=="invite"&&!memberDirect())return;
  memberState.draft={kind,member:memberState.member,company:memberState.company,role:kind==="role"?(memberDirect()[0]==="Operator"?"Viewer":"Operator"):"Viewer",email:"",stage:"edit",key};
  memberDraftForm();
}
function memberDraftForm(error=""){
  const d=memberState.draft,invite=d.kind==="invite",revoke=d.kind==="revoke";
  const caption=invite?"Invite member":revoke?"Remove direct grant":"Change company role";
  const fields=invite?'<label for="om-invite-email">Example email address<input id="om-invite-email" class="field" type="email" maxlength="150" value="'+esc(d.email)+'" placeholder="name@example.org"></label>'+
    '<label for="om-draft-company">Company workspace<select id="om-draft-company">'+memberCompanies().map(([id,name])=>'<option value="'+id+'" '+(id===d.company?"selected":"")+'>'+name+'</option>').join("")+'</select></label>':
    '<p class="om-draft-context">'+esc(memberCurrent().name)+' · '+esc(memberCompanyName(d.company))+'</p>';
  const roles=revoke?"":'<label for="om-draft-role">Company role<select id="om-draft-role">'+["Viewer","Operator"].map(role=>'<option '+(d.role===role?"selected":"")+'>'+role+'</option>').join("")+'</select></label>';
  showDialog(caption,'<div class="om-draft"><p class="tmeta">Sample draft · '+(invite?"One company only":"Direct grant only")+'</p>'+fields+roles+
    (revoke?'<p>Inherited grants are evaluated separately and may continue to apply.</p>':"")+
    (error?'<p class="om-error" role="alert">'+esc(error)+'</p>':"")+
    '<div class="dialog-actions">'+relButton("Review effects","arrow","member-preview","",{cl:"btn primary"})+'</div></div>',d.key,error&&invite?"#om-invite-email":"#dialog-title");
}
function memberDraftRead(){
  const d=memberState.draft;
  if(d.kind==="invite"){
    d.email=modal.querySelector("#om-invite-email")?.value.trim().toLowerCase()||"";
    d.company=modal.querySelector("#om-draft-company")?.value||"";
    if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.email))return "Enter a valid example email address.";
    const existing=Object.keys(memberFixtures).find(id=>memberFixtures[id].email===d.email);
    if(existing)return memberVisible(existing)?"This address already has a sample membership or invitation.":"An invitation cannot be reviewed for this address.";
    if(!memberCompanyName(d.company))return "Select a company workspace.";
  }
  if(d.kind!=="revoke"){
    d.role=modal.querySelector("#om-draft-role")?.value||"";
    if(!["Viewer","Operator"].includes(d.role))return "Select a company role.";
    if(d.kind==="role"&&memberDirect()[0]===d.role)return "Choose a different role to review.";
  }
  return "";
}
function memberDraftReview(){
  const d=memberState.draft,invite=d.kind==="invite",revoke=d.kind==="revoke",record=memberCurrent();
  const grants=invite?[]:memberGrant(record,d.company);
  const remaining=grants.filter(([,source])=>source!=="Direct grant");
  const after=invite?"No access until acceptance":memberEffective(revoke?remaining:remaining.concat([[d.role,"Direct grant"]]));
  const title=invite?"Invitation review":revoke?"Revocation review":"Role change review";
  const effect=invite?"A pending company invitation would be created. Acceptance and identity verification are required.":
    revoke?"The direct grant would be removed. Inherited grants remain in force.":"The company direct grant would change. Inherited grants and other workspaces remain in force.";
  const rows=[["Organization","PAIGE Cloud"],["Target",invite?d.email:record.name+" · member-"+d.member],["Company",memberCompanyName(d.company)],
    ...(invite?[["Invitation expiry","7 Dec 2026 · 16:00 UTC · sample policy"]]:[["Exact direct grant",memberDirect()[2]]]),
    ["Direct grant",invite?d.role+" on acceptance":memberDirect()[0]+" → "+(revoke?"Removed":d.role)],
    ["Inherited access",remaining.length?remaining.map(([role,source])=>role+" · "+source).join(" / "):"None in this sample"],
    ["Effect",effect],["Authority","Separate approval required · Sample review only"],
    ["Result",invite?"No invitation sent":"No access changed"]];
  const tiles=[["Current access",memberEffective(grants)],["If approved",after]].map(([label,value])=>'<div><small>'+label+'</small><strong>'+value+'</strong></div>').join("");
  showDialog(title,'<div class="om-draft"><p class="tmeta">Proposed effect · PAIGE Cloud</p><div class="om-diff">'+tiles+'</div>'+
    facts(rows.map(([name,value])=>[name,esc(value)]))+
    '<div class="dialog-actions">'+relButton("Edit draft","arrow","member-edit")+relButton("Discard draft","close","member-discard")+'</div></div>',d.key,"#dialog-title");
}
function memberSelect(id,company,key){
  if(!memberVisible(id)||!memberCompanyName(company))return;
  if(modal.open&&modal.querySelector(".om-draft"))closeDialog();
  memberResetDraft();memberState.member=id;memberState.company=company;render(key);
  announce(memberFixtures[id].name+" · "+memberCompanyName(company));
}
function memberAction(action,value,key){
  if(action==="rel-member-mode"&&Object.hasOwn(memberModes,value)){
    if(value!==memberState.mode){
      closeDialog();memberResetDraft();
      if(value==="restricted"){
        relClearSubject();
        for(const id of Object.keys(memberFixtures))for(const [company] of memberCompanyCatalog)dataClearConversation(memberKey(id,company));
      }
      if(value==="expired"||memberState.mode==="expired")for(const [company] of memberCompanyCatalog)dataClearConversation(memberKey("sam",company));
      if(value==="expired"){memberState.filter="invited";if(memberVisible("sam")){memberState.member="sam";memberState.company=memberFixtures.sam.invite.company;}}
      else if(memberState.mode==="expired"){memberState.filter="all";memberState.member="alex";memberState.company=memberCompanies()[0]?.[0]||"";}
      memberState.mode=value;render(mediaSmall.matches?"ln-scenario":key);announce(memberModes[value].caption);
    }
    return true;
  }
  if(!memberAllowed())return true;
  if(action==="rel-member-filter"&&["all","active","invited"].includes(value)){
    const currentPending=memberIsPending(memberCurrent());
    memberState.filter=value;memberResetDraft();
    if(value==="invited"&&!currentPending&&memberVisible("sam")){memberState.member="sam";memberState.company=memberFixtures.sam.invite.company;}
    if(value==="active"&&currentPending)memberState.member="alex";
    render(key);return true;
  }
  if(action==="rel-member-select"){memberSelect(value,memberState.company,key);return true;}
  if(action==="rel-member-cell"){const [id,company]=(value||"").split(":");memberSelect(id,company,key);return true;}
  if(action==="rel-member-company"){memberSelect(memberState.member,value,key);return true;}
  if(action==="rel-member-inspect"){if(memberCanInspect())document.getElementById("om-inspector-title")?.focus();return true;}
  if(action==="rel-member-source"){if(!memberCanInspect())return true;relReceipt("Sample access receipt",memberReceipt(),key);return true;}
  if(action==="rel-member-draft"){memberDraftOpen(value,key);return true;}
  const d=memberState.draft;
  if(action==="rel-member-preview"){
    if(!modal.open||!modal.querySelector(".om-draft")||!memberDraftEditable(d)||d.stage!=="edit")return true;
    const error=memberDraftRead();
    if(error)memberDraftForm(error);
    else{d.stage="review";memberDraftReview();}
    return true;
  }
  if(action==="rel-member-edit"&&modal.open&&modal.querySelector(".om-draft")&&memberDraftEditable(d)&&d.stage==="review"){d.stage="edit";memberDraftForm();return true;}
  if(action==="rel-member-discard"){const opener=d?.key;memberResetDraft();closeDialog(opener);return true;}
  return false;
}
function memberChatRecord(){
  const record=memberCurrent(),effective=memberEffective(memberGrant(record,memberState.company));
  return {label:record.name+" · "+memberCompanyName(),summary:record.name+" has "+effective.toLowerCase()+" in this company sample. See the receipt for the exact grant sources.",rows:memberReceipt()};
}

const registryFixtures={
  "ask-paige":[
    {id:"release-console",name:"Release Console",owner:"Release Engineering",repo:"release-console · protected main",record:"registry-release-console-r4",
      envs:[
        {id:"preview",name:"Preview",runtime:"Serving",health:"Healthy · sample probe passed",pin:"release-v5 · cfg-r12",dependency:"Release intake · release-events",binding:"Active",receipt:"preview-readback-r12",observed:"30 Nov 2026 · 16:58 UTC"},
        {id:"development",name:"Development",runtime:"Stopped",pin:"release-v4 · cfg-r11",dependency:"Development repository binding",binding:"Active",receipt:"dev-readback-r11",observed:"30 Nov 2026 · 16:51 UTC"}
      ]},
    {id:"evidence-relay",name:"Evidence Relay",owner:"Platform Operations",repo:"No repository binding recorded",record:"registry-evidence-relay-r2",
      envs:[{id:"development",name:"Development",runtime:"Stopped",pin:"Retained release receipt r1",dependency:"Dependency check found no active bindings",binding:"Inactive",receipt:"relay-dev-readback-r1",observed:"30 Nov 2026 · 16:45 UTC"}]}
  ],
  "agent-ai":[
    {id:"solo",name:"Solo",owner:"PAIGE Agent AI Engineering",repo:"solo · protected main",record:"registry-solo-r3",
      envs:[
        {id:"preview",name:"Preview",runtime:"Serving",health:"Unknown · no health probe recorded",pin:"solo-preview-v2 · cfg-r7",dependency:"Solo agent worker",binding:"Active",receipt:"solo-preview-readback-r7",observed:"30 Nov 2026 · 16:56 UTC"},
        {id:"development",name:"Development",runtime:"Stopped",pin:"solo-dev-v1 · cfg-r5",dependency:"Dependency readback unavailable",binding:"Unknown",receipt:"solo-dev-readback-r5",observed:"30 Nov 2026 · 16:42 UTC"}
      ]}
  ],
  folio:[
    {id:"folio-files",name:"Folio Files",owner:"Folio Engineering",repo:"folio-files · protected main",record:"registry-folio-files-r1",
      envs:[{id:"preview",name:"Preview",runtime:"Serving",health:"Degraded · sample probe delayed",pin:"files-v2 · cfg-r2",dependency:"Versioned object catalog",binding:"Active",receipt:"files-preview-readback-r2",observed:"30 Nov 2026 · 16:53 UTC"}]},
    {id:"folio-present",name:"Folio Present",owner:"Folio Engineering",repo:"No repository binding recorded",record:"registry-folio-present-r1",envs:[]}
  ]
};
const registryModes={current:{caption:"Recorded registry"},readonly:{caption:"Read-only"},stale:{caption:"Stale registry"},restricted:{caption:"Access restricted"}};
const registryStates=new Map();
function registryState(){
  if(!registryStates.has(scope.company))registryStates.set(scope.company,{selected:registryApps()[0]?.id||"",mode:"current",draft:null});
  return registryStates.get(scope.company);
}
const registryApps=()=>registryFixtures[scope.company]||[];
const registryCompany=()=>authorizedCompanies().find(item=>item.id===scope.company);
const registryApp=()=>registryApps().find(app=>app.id===registryState().selected);
const registryMode=()=>scope.scenario==="stale"&&registryState().mode==="current"?"stale":registryState().mode;
const registryHistorical=()=>scope.scenario==="stale"||registryMode()==="stale";
const registryAllowed=()=>relPermitted("registry")&&registryMode()!=="restricted";
const registryEnvAllowed=()=>envMode()!=="restricted";
const registryCanRetire=()=>registryCanReview()&&registryEnvAllowed()&&envMode()!=="stale";
const registryCanReview=()=>registryAllowed()&&!registryHistorical()&&registryMode()==="current";
const registryRevision=()=>registryCompany().id+"-registry-r1";
const registryConvoKey=app=>relConvoKey("registry")+"/"+(app?.id||"empty");
const registryTime="30 Nov 2026 · 17:00 UTC";
function registryRetireBlocks(app){
  return app.envs.flatMap(env=>{
    const reasons=[];
    if(env.runtime==="Serving")reasons.push(env.name+" is serving "+env.pin.split(" · ")[0]+".");
    if(env.binding==="Active")reasons.push(env.name+" has an active binding.");
    if(env.binding==="Unknown")reasons.push(env.name+" is missing dependency evidence.");
    return reasons;
  });
}
function registryHealth(env){
  return env.health||"Unobserved · environment stopped";
}
function registryRows(env){
  const app=registryApp(),company=registryCompany();
  const base=[["Scope","PAIGE Cloud / "+company.name],["Registry observation",registryTime],["Inventory revision",registryRevision()]];
  if(!app)return base.concat([["Inventory","No application is registered in this company sample"]]);
  const rows=base.concat([["Application",app.name+" · "+app.id],["Owner",app.owner],["Application receipt",app.record],
    ["Registry source","Company application registry"],["Freshness",registryHistorical()?"Historical registry. Revalidate before lifecycle review.":"Recorded sample inventory"]]);
  if(!registryEnvAllowed())return rows.concat([["Repository",app.repo],["Environment evidence","Access restricted"]]);
  return env?rows.concat([["Environment",env.name+" · "+env.id],["Environment receipt",env.receipt],
    ["Readback source","Sample environment inventory"],["Environment observed",env.observed],["Environment freshness",envStale()?"Historical environment readback":"Recorded environment sample"],["Recorded runtime",env.runtime],
    ["Release / configuration",env.pin],["Health",registryHealth(env)],["Dependency evidence",env.binding+" · "+env.dependency]]):
    rows.concat([["Repository",app.repo],["Registered environments",String(app.envs.length)],...app.envs.map(env=>[env.name,(envStale()?"Last seen "+env.runtime.toLowerCase():env.runtime)+" · "+env.pin])]);
}
function registryList(){
  return '<section class="rg-list" aria-labelledby="rg-list-title"><div class="rg-panelhead"><div><h3 id="rg-list-title">Applications</h3><small>'+registryApps().length+' registered in sample</small></div></div>'+
    (registryApps().length?'<p class="rg-project">'+icon("org")+' <span>'+registryCompany().name+' project</span></p><ul>'+registryApps().map(app=>'<li>'+relButton(
      '<span class="rg-app-label"><strong>'+app.name+'</strong><small>'+app.owner+'</small></span><span class="rg-count">'+(registryEnvAllowed()?app.envs.length+' '+(app.envs.length===1?"env":"envs"):"")+'</span>',
      "grid","registry-app",app.id,{cl:"btn rg-app",pressed:registryState().selected===app.id})+'</li>').join("")+'</ul>':
    '<p class="rg-empty">No applications registered in this company sample.</p>')+'</section>';
}
function registryEnvironment(app){
  const envs=app.envs;
  const grid=!registryEnvAllowed()?'<div class="rg-empty"><strong>Environment evidence restricted</strong></div>':envs.length?'<ol class="rg-envs">'+envs.map(env=>{
    const {id,name,runtime,pin,dependency,binding}=env;
    return '<li><span class="rg-env-icon">'+icon("box")+'</span><div class="rg-env-head"><strong>'+name+'</strong>'+
      tag(envStale()?"Last seen "+runtime.toLowerCase():runtime,runtime==="Serving"?"pulse":"clock",envStale()?"stale":runtime==="Serving"?"observed":"available")+'</div>'+
      '<dl><div><dt>Release evidence</dt><dd>'+pin+'</dd></div><div><dt>'+(registryHistorical()?'Last recorded health':'Health')+'</dt><dd>'+registryHealth(env)+'</dd></div><div><dt>Dependency</dt><dd>'+dependency+'</dd></div></dl><div class="rg-env-actions">'+
      tag(binding==="Unknown"?"Evidence missing":binding+" dependencies",binding==="Inactive"?"check":"link",binding==="Inactive"?"available":"stale")+relButton("Environment receipt","file","registry-env",id)+'</div></li>';
  }).join("")+'</ol>':
    '<div class="rg-empty"><strong>No environments registered</strong><p>This application sample has no environment, release or runtime binding.</p></div>';
  return '<section class="rg-environments" aria-labelledby="rg-env-title"><div class="rg-panelhead"><h3 id="rg-env-title">Environments &amp; dependencies</h3><small>'+app.name+'</small></div>'+grid+'</section>';
}
function registryInspector(app){
  const blocked=registryRetireBlocks(app).length>0;
  const mode=registryMode();
  const status=!registryEnvAllowed()?"Retirement review needs access to environment evidence.":registryHistorical()||envMode()==="stale"?"Refresh the registry before preparing lifecycle changes.":mode==="readonly"?"This role can inspect registrations and receipts.":
    blocked?"Retirement requires stopped environments and cleared dependencies.":"Review the archive proposal and the evidence it would retain.";
  return '<aside class="rg-inspector" aria-labelledby="rg-inspector-title"><div class="rg-panelhead"><h3 id="rg-inspector-title">Application inspector</h3>'+tag(registryHistorical()?"Historical":"Registered",registryHistorical()?"clock":"file",registryHistorical()?"stale":"available")+'</div>'+
    '<div class="rg-identity"><span class="rg-env-icon">'+icon("grid")+'</span><div><strong>'+app.name+'</strong><small>'+app.id+'</small></div></div>'+
    '<div class="rg-facts">'+facts([["Owner",app.owner],["Registry receipt",app.record],["Repository",app.repo]])+'</div>'+
    '<div class="rg-actions"><p>'+status+'</p><div class="rel-controls">'+relButton("App receipt","file","registry-source")+relButton("View environments","arrow","open","environments")+
    (registryCanRetire()?relButton("Review retirement","shield","registry-start","retire"):"")+'</div></div></aside>';
}
function registryView(){
  const company=registryCompany(),app=registryApp(),mode=registryMode();
  const context='<div class="rel-context"><div>'+icon("org")+' <span>'+(registryAllowed()?"PAIGE Cloud / "+company.name:"Application registry restricted")+'</span>'+tag("Sample data","file")+'</div>'+
    linkModeControls("Registry sample scenario",registryModes,registryState().mode,"registry-mode")+'</div>';
  const content=registryAllowed()?'<div class="rg-top"><div><h2 id="rg-title">'+company.name+' registry</h2><p>'+
    (registryHistorical()?"Last recorded · ":mode==="readonly"?"Read-only sample · ":"Recorded inventory · ")+registryTime+'</p></div>'+
    (registryCanReview()?relButton("Register application","plus","registry-start","register",{cl:"btn primary"}):tag(registryHistorical()?"Stale registry":"Read-only","lock","stale"))+'</div>'+
    '<div class="rg-grid">'+registryList()+(app?registryEnvironment(app)+registryInspector(app):'<section class="rg-environments rg-empty"><h3>No application to inspect</h3><p>Registration can be reviewed without creating environments or attaching runtime resources.</p></section>')+'</div>':
    '<section class="ln-empty" aria-labelledby="rg-title">'+icon("lock")+'<h2 id="rg-title">Access restricted</h2><p>Application identities, owners, environments and lifecycle reviews are hidden.</p></section>';
  return heading(relRoutes.registry.title,false,relButton("Destination overview","arrow","back"))+
    relFrame('<section class="rel-board rg-board" aria-labelledby="rg-title">'+context+'<div class="ln-inner">'+content+'</div></section>');
}
function registryResetDraft(){
  if(relView()==="registry")registryState().draft=null;
}
function registryStart(kind,key){
  if(!registryCanReview()||!["register","retire"].includes(kind)||kind==="retire"&&(!registryApp()||!registryCanRetire()))return;
  const state=registryState();
  state.draft={kind,key,company:scope.company,app:registryApp()?.id||"",name:"",slug:"",owner:"",step:"edit"};
  if(kind==="retire"){state.draft.step="review";registryReview();}
  else registryForm();
}
function registryForm(error=null){
  const d=registryState().draft;
  const fields=[["name","Application name","e.g. Release Monitor"],["slug","Application ID","e.g. release-monitor"],["owner","Owning team","e.g. Platform Operations"]]
    .map(([id,label,placeholder])=>'<label for="rg-'+id+'">'+label+'<input class="field" id="rg-'+id+'" maxlength="64" value="'+esc(d[id])+'" placeholder="'+placeholder+'"'+(error?.field===id?' aria-invalid="true" aria-describedby="rg-error"':'')+'></label>').join("");
  showDialog("Register application",'<div class="rg-draft"><p class="tmeta">'+registryCompany().name+' · Local draft</p>'+fields+
    (error?'<p class="rg-error" id="rg-error" role="alert">'+esc(error.message)+'</p>':"")+
    '<div class="dialog-actions">'+relButton("Review registration","arrow","registry-preview","",{cl:"btn primary"})+'</div></div>',d.key,error?"#rg-"+error.field:"#dialog-title");
}
function registryDraftValid(d){
  return registryCanReview()&&d&&d.company===scope.company&&(d.kind==="register"||d.app===registryApp()?.id);
}
function registryRead(){
  const d=registryState().draft;
  for(const key of ["name","slug","owner"])d[key]=modal.querySelector("#rg-"+key)?.value.trim()||"";
  if(!d.name)return {field:"name",message:"Enter an application name."};
  if(!d.owner)return {field:"owner",message:"Enter the owning team."};
  if(!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(d.slug))return {field:"slug",message:"Use a lowercase application ID with letters, digits and hyphens."};
  if(registryApps().some(app=>app.id===d.slug))return {field:"slug",message:"This application ID is already registered in the selected company."};
  return "";
}
function registryReview(){
  const d=registryState().draft,app=registryApp(),create=d.kind==="register";
  const blocks=create?[]:registryRetireBlocks(app);
  const title=create?"Registration review":"Retirement review";
  const badge=blocks.length?"Retirement held":"Separate approval required";
  const rows=create?[["Application",d.name],["Proposed ID",d.slug],["Owning team",d.owner],
    ["Registry effect","Create one application registration in the "+registryCompany().name+" project"],
    ["ID availability","Available in "+registryRevision()+" · "+registryTime],
    ["Environments","0 proposed · choose explicitly in a separate review"],
    ["Connections","No repository, credential, runtime or deployment binding is proposed."]]:
    [["Application",app.name+" · "+app.id],["Owning team",app.owner],["Registry effect",blocks.length?"Archive request held pending verified environment shutdown and dependency review":"Archive the application registration and preserve historical evidence"],
    ["Repository evidence",app.repo],["Registered environments",String(app.envs.length)],...app.envs.map(env=>[env.name,env.runtime+" · "+env.pin+" · "+env.binding+" · "+env.dependency]),
    ["Retention","Keep application identity and release and configuration receipts. Resource deletion needs separate authority."]];
  const sides=create?[["Current","No registration"],["Proposed",d.slug]]:[["Current","Registered"],["Proposed",blocks.length?"Held":"Archived"]];
  showDialog(title,'<div class="rg-draft"><p class="tmeta">'+registryCompany().name+' · Sample proposal</p><div class="rg-diff">'+
    sides.map(([label,value])=>'<div><small>'+label+'</small><strong>'+esc(value)+'</strong></div>').join("")+'</div>'+
    '<div class="rg-gate '+(blocks.length?"held":"")+'">'+icon("shield")+' <div><b>'+badge+'</b><p>'+
    (blocks.length?blocks.join(" "):"A separate authorized decision is required.")+' No change admitted.</p></div></div>'+
    facts(rows.map(([name,value])=>[name,esc(value)]))+
    '<div class="dialog-actions">'+(create?relButton("Edit draft","arrow","registry-edit"):"")+relButton("Discard review","close","registry-discard")+'</div></div>',d.key,"#dialog-title");
}
function registryClearEvidence(purge){
  registryResetDraft();
  for(const app of [...registryApps(),null]){
    const key=registryConvoKey(app);
    if(purge){dataClearConversation(key);continue;}
    const commState=scope.communications[key];
    if(commState){commState.relInput=null;commState.relReply=null;}
  }
}
function registryAction(action,value,key){
  const state=registryState();
  if(action==="rel-registry-mode"&&Object.hasOwn(registryModes,value)){
    if(value!==state.mode){
      closeDialog();registryResetDraft();
      if(value==="restricted"){
        relClearSubject();registryClearEvidence(true);envClearEvidence(true);wlClearReplies(true);rcClearEvidence(true);dpClearEvidence(true);computeClearEvidence(true);
      }else if(value==="stale"||state.mode==="stale"){registryClearEvidence(false);envClearEvidence(false);wlClearReplies();rcClearEvidence();dpClearEvidence();computeClearEvidence();}
      state.mode=value;render(mediaSmall.matches?"ln-scenario":key);announce(registryModes[value].caption);
    }
    return true;
  }
  if(!registryAllowed())return true;
  if(action==="rel-registry-app"&&registryApps().some(app=>app.id===value)){
    closeDialog();registryResetDraft();state.selected=value;render(key);announce(registryApp().name);return true;
  }
  if(action==="rel-registry-source"){if(registryApp())relReceipt("Sample application receipt",registryRows(),key);return true;}
  if(action==="rel-registry-env"){
    if(!registryEnvAllowed())return true;
    const env=registryApp()?.envs.find(item=>item.id===value);
    if(env)relReceipt("Sample environment receipt",registryRows(env),key);
    return true;
  }
  if(action==="rel-registry-start"){registryStart(value,key);return true;}
  if(action==="rel-registry-discard"){closeDialog(state.draft?.key);registryResetDraft();return true;}
  const d=state.draft;
  if(!modal.open||!modal.querySelector(".rg-draft")||!registryDraftValid(d))return false;
  if(action==="rel-registry-preview"&&d.kind==="register"&&d.step==="edit"){
    const error=registryRead();
    if(error)registryForm(error);else{d.step="review";registryReview();}
    return true;
  }
  if(action==="rel-registry-edit"&&d.kind==="register"&&d.step==="review"){d.step="edit";registryForm();return true;}
  return false;
}
function registryChatRecord(){
  const app=registryApp();
  const summary=app
    ? "The "+(registryHistorical()?"last recorded":"sample")+" registry lists "+app.owner+" as owner of "+app.name+(registryEnvAllowed()?" and shows "+app.envs.length+" registered environments.":". Environment evidence is restricted.")
    : "This company sample has no recorded applications.";
  return {label:app?app.name+" · "+registryCompany().name:"Empty company sample",
    summary:summary+(registryHistorical()?" Revalidate the registry before relying on this evidence.":""),
    rows:registryRows()};
}

const envModes={current:{caption:"Recorded sample"},stale:{caption:"Stale evidence"},readonly:{caption:"Read-only"},restricted:{caption:"Access restricted"}};
const envSamples=new Map();
const envSelection={app:"",env:""};
const envMode=()=>envSamples.get(scope.company)||"current";
const envAllowed=()=>relPermitted("environments")&&registryAllowed()&&envMode()!=="restricted";
const envStale=()=>registryHistorical()||envMode()==="stale";
const envCanDraft=()=>envAllowed()&&!envStale()&&registryCanReview()&&envMode()==="current";
const envApp=()=>registryApps().find(app=>app.id===(envSelection.app||registryApp()?.id));
const envSelected=()=>envApp()?.envs.find(env=>env.id===(envSelection.env||envApp()?.envs[0]?.id));
const envKey=(app,env)=>relConvoKey("environments")+"/"+(app?.id||"none")+"/"+(env?.id||"none");
const envScope=()=>envAllowed()?["PAIGE Cloud",registryCompany().name,envApp()?.name,envCompare?"Environment comparison":envSelected()?.name].filter(Boolean).join(" / "):"Environment evidence restricted";
const envConvoKey=()=>envCompare?relConvoKey("environments")+"/"+envApp().id+"/compare":envKey(envApp(),envSelected());
const envReady=()=>envApp()&&(!envSelection.env||envSelected());
const envConfigLink=()=>envCanDraft()&&scope.company==="ask-paige"&&envApp()?.id==="release-console"&&envSelected()?.id==="preview";
let envCompare=false;
let envDraft=null;

function envReadPath(app,env){
  envSelection.app=app||"";envSelection.env=env||"";envCompare=false;
}
function envPath(app=envApp(),env=envSelected()){
  return "#company/"+scope.company+"/environments/inventory"+(app?"/"+app.id:"")+(env?"/"+env.id:"");
}
function envPins(app,env){
  const [artifact,bound]=env.pin.split(" · ");
  const isConfigSample=scope.company==="ask-paige"&&app.id==="release-console"&&env.id==="preview";
  const circulating=env.runtime==="Serving";
  const saved=isConfigSample?cfState.saved:null;
  return [
    {label:circulating?"Serving release":"Retained release",value:artifact,glyph:"rocket",note:circulating?"Serving in the sample":"Environment stopped"},
    {label:"Release configuration pin",value:bound||"Unverified",glyph:"lock",note:circulating&&bound?"Consumed in the sample":"Current consumption unverified"},
    {label:"Saved configuration",value:saved?"cfg-r"+saved.revision:"Unobserved",glyph:"branch",note:saved?(saved.simulated?"Local save simulation · unbound":"Saved separately · unbound"):"Saved revision receipt unavailable"}
  ];
}
function envReceipt(app,env){
  const pins=envPins(app,env);
  const savedSource=pins[2].value==="Unobserved"?"No saved revision receipt in this sample":
    cfState.saved.revision===cfInitial.revision&&!cfState.saved.simulated?"cfg-13 · Sample snapshot, 29 Nov 2026 · 15:13 UTC":cfSavedRows().find(row=>row[0]==="Source")[1];
  return [["Scope",["PAIGE Cloud",registryCompany().name,app.name,env.name].join(" / ")],["Identity",scope.company+" / "+app.id+" / "+env.id],["Owning team",app.owner],
    ["Environment readback",env.receipt],["Observed",env.observed],["Freshness",envStale()?"Historical sample. Revalidate before any change review.":"Recorded sample"],
    ["Runtime",env.runtime],["Health",registryHealth(env)],...pins.map(item=>[item.label,item.value+" · "+item.note]),
    ["Saved configuration source",savedSource],
    ["Dependency finding",env.binding+" · "+env.dependency]];
}
function envChatRecord(){
  const app=envApp(),env=envSelected();
  if(envCompare)return {label:app.name+" comparison",summary:"This "+(envStale()?"historical ":"")+"sample compares "+app.envs.map(item=>item.name).join(", ")+". Each environment has its own release, configuration and dependency evidence.",rows:envComparisonReceipt(app)};
  return env?{label:env.receipt,summary:(envStale()?"Historical readback":"The sample readback")+" for "+app.name+" / "+env.name+" shows "+env.pin+" and dependency status "+env.binding.toLowerCase()+".",rows:envReceipt(app,env)}:
    {label:"Environment inventory",summary:!envReady()&&envSelection.app?"The requested application or environment is unavailable in this company sample.":"No environment is selected in this company sample.",rows:[["Scope",envScope()],["Evidence","No selected environment receipt"]]};
}
function envStatus(env){
  return tag(envStale()?"Last seen "+env.runtime.toLowerCase():env.runtime,env.runtime==="Serving"?"pulse":"clock",envStale()?"stale":env.runtime==="Serving"?"observed":"available");
}
function envAppControls(){
  const app=envApp();
  return '<div class="en-appbar"><div class="en-app-select"><label for="en-app">Application</label><select id="en-app" class="field" data-key="en-app">'+
    (!app?'<option value="">Choose application</option>':"")+registryApps().map(item=>'<option value="'+item.id+'"'+(item.id===app?.id?" selected":"")+'>'+item.name+'</option>').join("")+'</select></div>'+
    (app?'<span class="en-owner">'+icon("user")+' '+app.owner+'</span>':"")+
    '<div class="rel-controls">'+(envReady()&&app.envs.length>1?relButton(envCompare?"Back to environment":"Compare environments","grid","env-compare","",{pressed:envCompare}):"")+
    (envCanDraft()&&envReady()?relButton("Propose environment","plus","env-propose","",{cl:"btn primary"}):"")+'</div></div>';
}
function envInventory(app){
  return '<section class="en-inventory" aria-labelledby="en-inventory-title"><header><h2 id="en-inventory-title">Inventory</h2><span>'+app.envs.length+' registered</span></header>'+
    '<ul>'+app.envs.map(env=>'<li>'+relButton('<span class="en-env-label"><b>'+env.name+'</b><small>'+env.id+'</small></span>'+envStatus(env),"box","env-select",env.id,{cl:"btn en-env-select",pressed:envSelected()?.id===env.id})+'</li>').join("")+'</ul></section>';
}
function envDetail(app,env){
  const pins=envPins(app,env);
  return '<section class="en-detail" aria-labelledby="en-detail-title"><header><div><h2 id="en-detail-title" tabindex="-1">'+env.name+'</h2><small>'+app.id+' / '+env.id+' · '+env.observed+'</small></div>'+envStatus(env)+relButton("Open receipt","file","env-receipt")+'</header>'+
    '<ol class="en-pins" aria-label="Release and configuration relationship">'+pins.map((pin,index)=>'<li class="en-pin en-pin-'+index+'"><span class="en-pin-label">'+icon(pin.glyph)+' '+pin.label+'</span><strong>'+pin.value+'</strong><small>'+pin.note+'</small></li>').join("")+'</ol>'+
    '<div class="en-readbacks"><div><span>'+icon("pulse")+' Health</span><b>'+registryHealth(env)+'</b></div><div><span>'+icon("branch")+' Dependencies · '+env.binding+'</span><b>'+env.dependency+'</b></div></div>'+
    (envConfigLink()?'<footer>'+relButton("Configuration revisions","arrow","open","config")+'</footer>':"")+'</section>';
}
function envComparisonReceipt(app){
  return [["Scope",envScope()],["Freshness",envStale()?"Historical sample":"Recorded sample"],
    ...app.envs.flatMap(env=>[[env.name+" readback",env.receipt+" · "+env.observed],
      [env.name+" pins",envPins(app,env).map(item=>item.label+" "+item.value).join(" · ")],
      [env.name+" dependency",env.binding+" · "+env.dependency]])];
}
function envComparison(app){
  const rows=[["Runtime",env=>env.runtime],["Health",env=>registryHealth(env)],["Release",env=>envPins(app,env)[0].value],["Release config pin",env=>envPins(app,env)[1].value],["Saved config",env=>envPins(app,env)[2].value],["Dependencies",env=>env.binding+" · "+env.dependency]];
  return '<section class="en-detail en-comparison" aria-labelledby="en-detail-title"><header><h2 id="en-detail-title" tabindex="-1">Environment comparison</h2>'+
    relButton("Comparison evidence","file","env-compare-receipt")+'</header>'+
    '<div class="en-table-wrap" tabindex="0" role="region" aria-label="Environment comparison matrix"><table><caption>'+app.name+(envStale()?" · Historical sample":" · Recorded sample")+'</caption>'+
    '<thead><tr><th scope="col">Metric</th>'+app.envs.map(env=>'<th scope="col">'+env.name+'</th>').join("")+'</tr></thead><tbody>'+
    rows.map(([label,value])=>'<tr><th scope="row">'+label+'</th>'+app.envs.map(env=>'<td>'+value(env)+'</td>').join("")+'</tr>').join("")+'</tbody></table></div></section>';
}
function envEmpty(title,detail){
  return '<section class="ln-empty en-empty"><h2 id="en-empty-title">'+title+'</h2><p>'+detail+'</p></section>';
}
function envView(){
  const app=envApp(),env=envSelected(),allowed=envAllowed();
  const context='<div class="rel-context"><div>'+icon("org")+' <span>'+(allowed?esc(envScope()):"Environment evidence restricted")+'</span>'+tag("Sample data","file")+'</div>'+
    linkModeControls("Environment sample scenario",envModes,envMode(),"env-mode")+'</div>';
  let content=envEmpty("Access restricted",registryAllowed()?"Environment inventory, pins and receipts are hidden.":"Environment records are unavailable while the application registry is restricted.");
  if(allowed){
    const note=envStale()?'<p class="en-hold">'+icon("clock")+' Historical evidence · proposals held until revalidated.</p>':
      !envCanDraft()?'<p class="en-hold">'+icon("lock")+' Read-only access · proposals unavailable.</p>':"";
    let body;
    if(env&&app)body='<div class="en-grid">'+envInventory(app)+(envCompare?envComparison(app):envDetail(app,env))+'</div>';
    else if(envSelection.app&&!app||envSelection.env&&!env)body=envEmpty("Environment scope unavailable","Choose an application or open its registered inventory.")+
      (app?relButton("Open registered inventory","arrow","env-reset"):"");
    else if(app)body=envEmpty("No environments registered","Propose an environment for "+app.name+" when its scope and isolation are known.");
    else body=envEmpty("No applications registered","Register an application before proposing an environment.");
    content=(registryApps().length?envAppControls():"")+note+body;
  }
  return heading(relRoutes.environments.title,false,relButton("Application registry","grid","open","registry")+button("Company overview","arrow","page",{value:"overview",key:"en-company-overview"}))+
    relFrame('<section class="rel-board en-board" aria-label="Application environments">'+context+'<div class="ln-inner">'+content+'</div></section>');
}
function envClearEvidence(purge){
  const keys=registryApps().flatMap(app=>[...app.envs.map(env=>envKey(app,env)),envKey(app),relConvoKey("environments")+"/"+app.id+"/compare"]);
  for(const key of [...keys,envKey()]){
    if(purge){dataClearConversation(key);continue;}
    const state=scope.communications[key];
    if(state){state.relInput=null;state.relReply=null;}
  }
}
function envResetDraft(){
  if(relView()==="environments")envDraft=null;
}
function envDraftKindOptions(){
  return [["","Choose environment class"],["development","Development"],["preview","Preview"],["production","Production"]];
}
function envForm(error=null){
  const draft=envDraft;
  const attrs=id=>error?.field===id?' aria-invalid="true" aria-describedby="en-draft-error"':"";
  const inputs=[["name","Environment name","e.g. Integration Lab"],["slug","Environment ID","e.g. integration-lab"]].map(([id,label,placeholder])=>
    '<label for="en-'+id+'">'+label+'<input class="field" id="en-'+id+'" maxlength="64" value="'+esc(draft[id])+'" placeholder="'+placeholder+'"'+attrs(id)+'></label>').join("");
  showDialog("Propose environment",'<div class="en-draft"><p class="tmeta">'+registryCompany().name+' / '+envApp().name+' · Local draft</p>'+inputs+
    '<label for="en-class">Environment class<select id="en-class"'+attrs("class")+'>'+envDraftKindOptions().map(([id,name])=>'<option value="'+id+'"'+(id===draft.class?" selected":"")+'>'+name+'</option>').join("")+'</select></label>'+
    (error?'<p class="rg-error" id="en-draft-error" role="alert">'+esc(error.message)+'</p>':"")+
    '<div class="dialog-actions">'+relButton("Review proposal","arrow","env-review","",{cl:"btn primary"})+'</div></div>',draft.key,error?"#en-"+error.field:"#dialog-title");
}
function envReadDraft(){
  for(const field of ["name","slug","class"])envDraft[field]=modal.querySelector("#en-"+field).value.trim();
  if(!envDraft.name)return {field:"name",message:"Enter an environment name."};
  if(!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(envDraft.slug))return {field:"slug",message:"Use a lowercase ID with letters, digits and hyphens."};
  if(envApp().envs.some(env=>env.id===envDraft.slug))return {field:"slug",message:"This ID is already registered for the selected application."};
  if(!envDraftKindOptions().some(([id])=>id&&id===envDraft.class))return {field:"class",message:"Choose an environment class explicitly."};
  if([envDraft.name.toLowerCase(),envDraft.slug].some(value=>value==="production"||value==="prod")&&envDraft.class!=="production")return {field:"class",message:"Production names require the Production class."};
  return null;
}
function envReview(){
  const d=envDraft,production=d.class==="production";
  const blocked=production||envApp().envs.some(env=>env.binding==="Unknown");
  const reason=production?"Production needs a separate plan for access, costs, dependencies and recovery.":
    blocked?"An existing environment has missing dependency evidence. Reconcile it before submitting an approval request.":"Separate approval is required before an environment record can be added.";
  showDialog("Environment proposal",'<div class="en-draft"><p class="tmeta">'+registryCompany().name+' / '+envApp().name+' · Sample proposal</p>'+
    '<div class="rg-diff"><div><small>Current</small><strong>'+envApp().envs.length+' registered</strong></div><div><small>Proposed</small><strong>'+esc(d.name)+'</strong></div></div>'+
    '<div class="rg-gate '+(blocked?"held":"")+'">'+icon("shield")+'<div><b>'+(production?"Production · review held":blocked?"Change held":"Separate approval required")+'</b><p>'+reason+'</p></div></div>'+
    facts([["Environment ID",esc(d.slug)],["Class",envDraftKindOptions().find(([id])=>id===d.class)[1]],["Owning team",envApp().owner],["Inventory checked",envApp().record+" · "+registryTime],
      ["Proposed effect","One environment record only"],["Release / config","Unbound · no inherited pins"],["Dependency impact","No connections, credentials, or shared bindings proposed"],["Cloud effect","No provisioning, deployment, or spend proposed"],["Admission","No change admitted"]])+
    '<div class="dialog-actions">'+relButton("Edit draft","arrow","env-edit")+relButton("Discard review","close","env-discard")+'</div></div>',d.key,"#dialog-title");
}
function envNavigate(app,env,key){
  closeDialog();envResetDraft();
  envSelection.app=app.id;envSelection.env=env?.id||"";
  history.pushState(null,"",envPath(app,env));render(key);
  announce(app.name+(env?" / "+env.name:"")+" selected");
}
function envAction(action,value,key){
  if(action==="rel-env-mode"&&Object.hasOwn(envModes,value)){
    const previous=envMode();
    if(value!==previous){
      closeDialog();envResetDraft();
      if(value==="restricted"){relClearSubject();envClearEvidence(true);registryClearEvidence(true);rcClearEvidence(true);dpClearEvidence(true);computeClearEvidence(true);}
      else if(value==="stale"||previous==="stale"){envClearEvidence(false);registryClearEvidence(false);rcClearEvidence();dpClearEvidence();computeClearEvidence();}
      envSamples.set(scope.company,value);render(mediaSmall.matches?"ln-scenario":key);announce(envModes[value].caption);
    }
    return true;
  }
  if(!envAllowed())return true;
  const app=envApp(),selected=envSelected();
  if(action==="rel-env-app"){
    const next=registryApps().find(item=>item.id===value);
    if(next){envCompare=false;envNavigate(next,next.envs[0],key);}return true;
  }
  if(action==="rel-env-reset"&&app){envCompare=false;envNavigate(app,app.envs[0],"en-app");return true;}
  if(action==="rel-env-select"&&app){
    const next=app.envs.find(env=>env.id===value);
    if(next){envCompare=false;envNavigate(app,next,key);}return true;
  }
  if(action==="rel-env-compare"&&envReady()&&app.envs.length>1){envCompare=!envCompare;render(key);announce(envCompare?"Environment comparison":"Environment detail");return true;}
  if(action==="rel-env-compare-receipt"&&envCompare&&app){relReceipt("Environment comparison",envComparisonReceipt(app),key);return true;}
  if(action==="rel-env-receipt"&&!envCompare&&app&&selected){relReceipt("Environment readback · "+selected.name,envReceipt(app,selected),key);return true;}
  if(action==="rel-env-propose"&&envCanDraft()&&envReady()){
    envDraft={company:scope.company,app:app.id,key,name:"",slug:"",class:"",step:"edit"};envForm();return true;
  }
  if(action==="rel-env-discard"){closeDialog(envDraft?.key);envResetDraft();return true;}
  if(!envCanDraft()||!envReady()||!envDraft||envDraft.company!==scope.company||envDraft.app!==app?.id||!modal.querySelector(".en-draft"))return false;
  if(action==="rel-env-review"&&envDraft.step==="edit"){
    const error=envReadDraft();
    if(error)envForm(error);
    else{envDraft.step="review";envReview();}
    return true;
  }
  if(action==="rel-env-edit"&&envDraft.step==="review"){envDraft.step="edit";envForm();return true;}
  return false;
}

function workspaceChoice(item){
  const active=!protect()&&item.id===scope.company;
  const title='<span class="ws-icon">'+icon(item.icon)+'</span><span class="ws-name"><b>'+esc(item.name)+'</b>'+
    (!item.id?'<small>PAIGE Cloud · Organization dashboard</small>':"")+'</span>'+
    (active?'<span class="ws-current">Current</span>':icon("arrow","ws-next"));
  return button(title,"","opencompany",{cl:"btn ws-choice"+(item.id?"":" ws-org-choice"),value:item.id,key:"switch-"+(item.id||"org"),current:active?"location":""});
}
function workspaceOptions(items){
  return items.map(item=>'<li>'+workspaceChoice(item)+'</li>').join("");
}
function workspaceResults(value,announceChange=true){
  const query=value.trim().toLowerCase();
  const items=authorizedCompanies().filter(item=>item.name.toLowerCase().includes(query));
  const container=modal.querySelector(".ws-picker");
  if(!container)return;
  container.querySelector(".ws-company-list").innerHTML=workspaceOptions(items);
  container.querySelector(".ws-empty").hidden=items.length>0;
  container.querySelector(".ws-warning").hidden=true;
  const count=items.length+(items.length===1?" company":" companies");
  container.querySelector(".ws-results").textContent=count;
  if(announceChange)announce(count+(query?" matching search":" available"));
}
function switcher(trigger){
  if(scope.scenario==="no-org"){
    showDialog("No organization available",'<p class="muted">Verify an organization invitation or review the setup requirements.</p>',trigger,"#dialog-title");
    return;
  }
  const heading='<div class="ws-company-head"><h3 id="ws-companies">Company dashboards</h3><span class="ws-results"></span></div>';
  showDialog("Switch dashboard",'<div class="ws-picker">'+workspaceChoice({id:"",name:"Organization Mission Control",icon:"org"})+
    '<p class="ws-warning" role="alert" hidden>This dashboard is no longer available. Choose one of your authorized dashboards.</p>'+
    heading+'<label class="ws-search" for="ws-search"><span class="sr">Find a company dashboard</span>'+icon("search")+
    '<input id="ws-search" data-key="ws-search" type="search" class="field" placeholder="Find a company…"></label>'+
    '<ul class="ws-company-list" aria-labelledby="ws-companies"></ul>'+
    '<p class="ws-empty" hidden>No company dashboards match this search.</p></div>',trigger,"#dialog-title");
  workspaceResults("",false);
}
function openWorkspace(value,trigger){
  if(missingWorkspace||expiredWorkspace||(value!==""&&!authorizedCompanies().some(item=>item.id===value))){
    if(deniedCompanies.has(value))clearRevokedWorkspace(value);
    const picker=modal.querySelector(".ws-picker");
    if(picker){
      workspaceResults(picker.querySelector("#ws-search").value,false);
      picker.querySelector(".ws-warning").hidden=false;
      picker.querySelector("#ws-search").focus();
    }else announce("Dashboard access is unavailable.");
    return;
  }
  const fromPicker=trigger?.startsWith("switch-");
  closeDialog();
  if(fromPicker&&scope.page==="overview"&&scope.company===value&&!protect())return;
  changeScope(value);
}


const wlModes={current:{caption:"Recorded sample"},quota:{caption:"Quota reached"},missing:{caption:"Missing cleanup receipt"},readonly:{caption:"Read-only"},restricted:{caption:"Access restricted"}};
const wlStates=new Map();
const wlStatus={
  running:{label:"Running",glyph:"pulse",tone:"observed"},
  stopped:{label:"Stopped",glyph:"clock",tone:"available"},
  cleanup:{label:"Cleanup unverified",glyph:"info",tone:"stale"}
};
const wlCatalog={
  "ask-paige":[
    {id:"ws-041",name:"Release validation",app:"release-console",branch:"validation/release",status:"running",session:"lease-041-r2",checkpoint:"checkpoint-041-r1",revision:2,operation:"Start",sample:false},
    {id:"ws-042",name:"Branch QA",app:"release-console",branch:"qa/preflight",status:"stopped",session:"lease-042-r1",checkpoint:"checkpoint-042-r2",revision:2,operation:"Stop",sample:false,stop:{id:"stop-042-r2",lease:"lease-042-r1",checkpoint:"checkpoint-042-r2"}}
  ],
  "agent-ai":[
    {id:"ws-118",name:"Solo review",app:"solo",branch:"qa/solo-review",status:"stopped",session:"lease-118-r1",checkpoint:"checkpoint-118-r2",revision:2,operation:"Stop",sample:false,stop:{id:"stop-118-r2",lease:"lease-118-r1",checkpoint:"checkpoint-118-r2"}}
  ]
};
let wlPlan=null;
function wlState(){
  if(!wlStates.has(scope.company)){
    const records=(wlCatalog[scope.company]||[]).map(item=>({...item}));
    wlStates.set(scope.company,{records,selected:records[0]?.id||"",mode:"current",sequence:0});
  }
  return wlStates.get(scope.company);
}
const wlAllowed=()=>relPermitted("leases")&&registryAllowed()&&wlState().mode!=="restricted";
const wlCanReview=()=>wlAllowed()&&registryCanReview()&&wlState().mode!=="readonly";
const wlSources=()=>registryApps().filter(app=>app.repo.endsWith(" · protected main"));
const wlSelected=()=>wlState().records.find(record=>record.id===wlState().selected);
const wlApp=record=>registryApps().find(app=>app.id===record?.app);
const wlConvoKey=()=>relConvoKey("leases")+"/"+(wlSelected()?.id||"empty");
function wlScope(){
  return wlAllowed()?["PAIGE Cloud",registryCompany().name,wlApp(wlSelected())?.name,wlSelected()?.name].filter(Boolean).join(" / "):"Workspace access restricted";
}
const wlPreviewEffect="Local preview · no resources or spend";
const wlCap="$0.60 per lease · sample cap";
const wlTimeout="45 minutes per lease";
function wlTag(record){
  const view=wlStatus[record.status];
  return tag(registryHistorical()?"Last seen: "+view.label.toLowerCase():view.label,view.glyph,registryHistorical()?"stale":view.tone);
}
function wlCheckpoint(record){
  if(record.status==="cleanup")return "Unverified";
  return record.checkpoint||"None recorded";
}
function wlEvents(record){
  const session=record.session;
  if(record.status==="running"){
    const admitted=["Lease admitted",session,"check","done"];
    const running=["Workspace running","Editor ready in sample","pulse","current"];
    if(record.operation==="Resume")return [admitted,["Checkpoint restored",record.restore.checkpoint+" · prior "+record.restore.lease,"check","done"],running];
    return [["Limits reviewed","Repository and tools allowed","check","done"],admitted,running];
  }
  return [
    ["Stop acknowledged",record.stop.id+" · "+record.stop.lease,"check","done"],
    record.status==="cleanup"?["Checkpoint unverified","Wait for terminal readback","clock","hold"]:["Checkpoint retained",record.checkpoint,"check","done"],
    record.status==="cleanup"?["Cleanup unverified","Compute and access release unconfirmed","info","hold"]:["Cleanup verified","Compute released · credentials revoked","check","done"]
  ];
}
function wlEvidence(record){
  return [["Scope",["PAIGE Cloud",registryCompany().name,wlApp(record)?.name,record.name].filter(Boolean).join(" / ")],
    ["Workspace",record.id],["Repository",wlApp(record)?.repo||"Repository evidence unavailable"],["Branch",record.branch],["Lease",record.session],
    ["Latest operation",record.status==="running"?record.operation:"Stop"],["Result",wlStatus[record.status].label],["Checkpoint",wlCheckpoint(record)],
    ...(record.status==="running"&&record.restore?[["Restored checkpoint",record.restore.checkpoint],["Previous lease",record.restore.lease],["New lease",record.session]]:[]),
    ...(record.status!=="running"?[["Stop operation",record.stop.id],["Stopped lease",record.stop.lease],["Terminal receipt",record.status==="cleanup"?"Pending · "+record.stop.id:"Verified · "+record.stop.id]]:[]),
    ["Source",record.sample?"Local lifecycle simulation":record.id+" · sample lifecycle readback"],
    ["Observation",record.sample?"Local prototype session":"30 Nov 2026 · 17:30 UTC"],
    ["Freshness",registryHistorical()?"Historical sample readback":"Sample evidence"],
    ...wlEvents(record).map(([title,detail])=>[title,detail])];
}
function wlChatRecord(){
  const record=wlSelected();
  return record?{label:record.name+" · "+record.session,summary:(registryHistorical()?"Last observed: ":"In this sample: ")+wlStatus[record.status].label+". "+
    (record.status==="cleanup"?"A terminal cleanup receipt is still required.":"Checkpoint "+wlCheckpoint(record)+"."),rows:wlEvidence(record)}:
    {label:"Workspace inventory",summary:"This company sample contains no engineering workspaces.",rows:[["Scope",wlScope()],["Inventory","No workspaces in the sample"]]};
}
function wlRail(record){
  const phases=record.status!=="running"?["Stop request","Checkpoint","Cleanup"]:
    record.operation==="Resume"?["Admission","Restore","Resume readback"]:["Preparation","Admission","Start readback"];
  return '<ol class="wl-rail" aria-label="Workspace lifecycle evidence">'+wlEvents(record).map(([label,detail,glyph,tone],i)=>
    '<li class="wl-step '+tone+'"><span class="wl-step-mark">'+icon(glyph)+'</span><div><small>'+
    phases[i]+'</small><strong>'+label+'</strong><span>'+detail+'</span></div></li>').join("")+'</ol>';
}
function wlInventory(){
  const state=wlState();
  return '<section class="wl-inventory" aria-labelledby="wl-inventory-title"><header><h2 id="wl-inventory-title">Workspace inventory</h2><span>'+
    state.records.length+' in sample</span></header><ul>'+state.records.map(record=>'<li>'+relButton('<span class="wl-item-name"><b>'+
    esc(record.name)+'</b><small>'+esc(wlApp(record)?.name||"Application unavailable")+'</small></span>'+wlTag(record),
    "dock","wl-select",record.id,{cl:"btn wl-select",pressed:state.selected===record.id})+'</li>').join("")+'</ul></section>';
}
function wlDetail(record){
  const action=record.status==="running"?"stop":record.status==="stopped"?"resume":"reconcile";
  const labels={stop:"Review stop",resume:"Review resume",reconcile:"Review cleanup evidence"};
  return '<section class="wl-detail" aria-labelledby="wl-detail-title"><header><div><h2 id="wl-detail-title" tabindex="-1">'+esc(record.name)+'</h2><small>'+
    esc(wlApp(record)?.name||"Application unavailable")+' / '+record.id+'</small></div>'+wlTag(record)+'</header>'+
    '<div class="wl-facts">'+facts([["Source branch",esc(record.branch)],["Lease",record.session],["Checkpoint",wlCheckpoint(record)],["Lease limit",wlTimeout],["Budget cap",wlCap]])+'</div>'+
    '<div class="wl-detail-actions"><div class="rel-controls" role="group" aria-label="Selected workspace actions">'+relButton("Lease receipt","file","wl-receipt")+
    (wlCanReview()?relButton(labels[action],action==="resume"?"arrow":"shield","wl-review",action,{cl:"btn "+(action==="resume"?"primary":"")}):"")+'</div></div>'+
    '<section class="wl-lifecycle" aria-labelledby="wl-lifecycle-title"><div class="wl-lifecycle-head"><h3 id="wl-lifecycle-title">Lease activity</h3>'+
    '<small>'+(registryHistorical()?"Historical sample":record.sample?"Simulated "+record.operation.toLowerCase():"Recorded sample")+'</small></div>'+wlRail(record)+'</section></section>';
}
function wlView(){
  const record=wlSelected(),state=wlState(),allowed=wlAllowed();
  const context='<div class="rel-context"><div>'+icon("org")+' <span>'+(allowed?"PAIGE Cloud / "+esc(registryCompany().name)+" project":"Workspace access restricted")+'</span>'+
    tag("Design simulation","file")+'</div>'+linkModeControls("Workspace sample scenario",wlModes,state.mode,"wl-mode")+'</div>';
  const hold=registryHistorical()?"Historical evidence · validate scope before changing a lease.":state.mode==="readonly"||registryMode()==="readonly"?"Read-only access · lease reviews are unavailable.":
    state.mode==="quota"?"Quota reached · starting or resuming is held. Existing leases can still be stopped.":"";
  const content=allowed?'<div class="wl-top"><p>'+icon("shield")+' <span>'+wlPreviewEffect+'</span></p>'+
    (wlCanReview()&&wlSources().length?relButton("Start workspace","plus","wl-start","",{cl:"btn primary"}):"")+'</div>'+
    (hold?'<p class="wl-hold">'+icon("info")+' '+hold+'</p>':"")+
    (record?'<div class="wl-grid">'+wlInventory()+wlDetail(record)+'</div>':
      '<section class="ln-empty"><h2>No engineering workspaces</h2><p>'+(wlSources().length?"Start a workspace from a registered application source.":"A registered application source is required to propose a lease.")+'</p></section>'):
    '<section class="ln-empty"><h2>Access restricted</h2><p>Workspace identities, checkpoints, leases and output are hidden.</p></section>';
  return heading("Workspaces",false,button("Company overview","arrow","page",{value:"overview",key:"wl-company-overview"}))+
    relFrame('<section class="rel-board wl-board" aria-label="Engineering workspaces">'+context+'<div class="ln-inner">'+content+'</div></section>');
}
function wlResetPlan(){
  if(relView()==="leases")wlPlan=null;
}
function wlClearReplies(purge=false){
  const prefix=relConvoKey("leases")+"/";
  const keys=new Set([...Object.keys(scope.communications),...Object.keys(scope.draft),...Object.keys(scope.reply)]);
  for(const key of keys){
    if(!key.startsWith(prefix))continue;
    if(purge)dataClearConversation(key);
    else if(scope.communications[key]){scope.communications[key].relReply=null;scope.communications[key].relInput=null;}
  }
}
function wlForm(error=null){
  const plan=wlPlan;
  const invalid=id=>error?.field===id?' aria-invalid="true" aria-describedby="wl-form-error"':"";
  showDialog("Start workspace",'<div class="wl-dialog"><p class="tmeta">'+esc(registryCompany().name)+' project · Local draft</p>'+
    '<label for="wl-purpose">Workspace name<input id="wl-purpose" class="field" maxlength="56" value="'+esc(plan.name)+'" placeholder="e.g. Verify release documentation"'+invalid("purpose")+'></label>'+
    '<label for="wl-source">Application source<select id="wl-source"'+invalid("source")+'><option value="">Choose application</option>'+
    wlSources().map(app=>'<option value="'+app.id+'"'+(plan.app===app.id?" selected":"")+'>'+esc(app.name)+'</option>').join("")+'</select></label>'+
    (error?'<p class="rg-error" id="wl-form-error" role="alert">'+error.message+'</p>':"")+
    '<div class="dialog-actions">'+relButton("Review limits","arrow","wl-plan","",{cl:"btn primary"})+'</div></div>',plan.key,error?"#wl-"+error.field:"#dialog-title");
}
function wlHold(plan){
  if(!wlCanReview()||plan.company!==scope.company||plan.mode!==wlState().mode)return "Scope or authority changed. Reopen the review.";
  const record=wlSelected();
  if(plan.kind==="start"){
    if(plan.sequence!==wlState().sequence)return "Project inventory changed. Reopen the review.";
    if(!wlSources().some(app=>app.id===plan.app))return "An authorized application source is required.";
    if(wlState().records.some(item=>item.name.toLowerCase()===plan.name.toLowerCase()))return "A workspace already uses that name in this project.";
  }else{
    if(!record||record.id!==plan.id||record.revision!==plan.revision||record.status!==plan.status)return "The workspace record changed. Reopen the review.";
    if(plan.kind==="reconcile"&&(!record.stop||record.stop!==plan.stop))return "The original stop receipt is unavailable.";
    if(plan.kind==="resume"&&!record.checkpoint)return "A verified checkpoint is required to resume.";
  }
  if(plan.kind==="start"||plan.kind==="resume"){
    const consuming=wlState().records.filter(item=>item.status!=="stopped").length;
    if(wlState().mode==="quota"||consuming>=2)return "The sample project has reached its two-lease limit. Stop or reconcile an existing workspace first.";
  }
  return "";
}
function wlReview(){
  const plan=wlPlan,kind=plan.kind,app=wlSources().find(item=>item.id===plan.app)||wlApp(wlSelected());
  const held=wlHold(plan);
  const titles={start:"Start workspace",resume:"Resume workspace",stop:"Stop workspace",reconcile:"Reconcile cleanup"};
  const summary={start:"Start one isolated lease with an empty working session.",resume:"Restore the retained checkpoint under a new isolated lease.",
    stop:"Check that work is saved, revoke the lease identity and release compute.",reconcile:"Read the delayed terminal receipt for this lease."};
  const outcomes={start:"Running",resume:"Running",stop:wlState().mode==="missing"?"Cleanup unverified":"Stopped",reconcile:"Stopped"};
  const limits=[["Repository",app?.repo||"Source evidence unavailable"],["Branch policy",esc(plan.branch)+" · isolated branch"],["Tools","Editor and Git read"],
    ["Network egress","Registered package mirror only"],["Credentials","Lease-scoped identity · expires at stop"],["Budget",wlCap],["Timeout",wlTimeout]];
  const stopEffects=kind==="reconcile"?[["Work saved","Terminal receipt confirms the retained checkpoint"],["Compute","Terminal receipt confirms release"],["Credentials","Terminal receipt confirms revocation"]]:
    [["Work saved","Retain verified checkpoint"],["Compute","Release lease compute and network"],["Credentials","Revoke this lease identity"]];
  const rows=[["Application",app?.name||"Source unavailable"],["Workspace",esc(plan.name)+(plan.id?" · "+plan.id:"")],
    ...(plan.session?[[kind==="stop"?"Lease to stop":kind==="reconcile"?"Lease being reconciled":"Prior lease",plan.session]]:[]),
    ...(kind==="reconcile"?[["Original stop",plan.stop.id]]:[]),...(kind==="resume"?[["Restore",plan.checkpoint]]:[]),
    ...(kind==="start"||kind==="resume"?limits:stopEffects)];
  showDialog(titles[kind],'<div class="wl-dialog"><p class="tmeta">'+esc(registryCompany().name)+' project · Local review</p>'+
    '<div class="rg-diff"><div><small>Current</small><strong>'+(plan.status?wlStatus[plan.status].label:"No workspace")+'</strong></div><div><small>Proposed readback</small><strong>'+outcomes[kind]+'</strong></div></div>'+
    '<div class="rg-gate '+(held?"held":"")+'">'+icon("shield")+'<div><b>'+(held?"Review held":"Sample review")+'</b><p>'+(held||summary[kind])+'</p></div></div>'+
    facts(rows)+'<p class="tmeta">'+wlPreviewEffect+'</p>'+
    '<div class="dialog-actions">'+(kind==="start"?relButton("Edit draft","arrow","wl-edit"):"")+
    relButton("Cancel","close","wl-cancel")+(held?"":relButton(kind==="reconcile"?"Show sample readback":"Simulate "+kind,"check","wl-confirm","",{cl:"btn primary"}))+'</div></div>',plan.key,"#dialog-title");
}
function wlApply(){
  const plan=wlPlan,state=wlState(),kind=plan.kind;
  if(wlHold(plan)){wlReview();return;}
  let record=wlSelected();
  if(kind==="start"){
    state.sequence++;
    const id="ws-s"+String(state.sequence).padStart(3,"0");
    record={id,name:plan.name,app:plan.app,branch:plan.branch,revision:0,checkpoint:"",session:""};
    state.records.push(record);state.selected=id;
  }
  if(kind!=="reconcile")record.revision++;
  record.sample=true;record.operation=kind==="reconcile"?"Stop":kind[0].toUpperCase()+kind.slice(1);
  const suffix=record.id.slice(3)+"-r"+record.revision;
  if(kind==="start"||kind==="resume"){
    record.restore=kind==="resume"?{lease:plan.session,checkpoint:plan.checkpoint}:null;
    record.status="running";record.session="lease-"+suffix;
  }else{
    if(kind==="stop"){
      record.stop=Object.freeze({id:"stop-"+suffix,lease:record.session,checkpoint:"checkpoint-"+suffix});
    }
    record.status=kind==="stop"&&state.mode==="missing"?"cleanup":"stopped";
    if(record.status==="stopped")record.checkpoint=record.stop.checkpoint;
  }
  closeDialog();wlResetPlan();wlClearReplies();
  render();document.querySelector("#wl-detail-title")?.focus({preventScroll:true});
  announce(record.name+" · "+wlStatus[record.status].label+" in the local simulation.");
}
function wlAction(action,value,key){
  const state=wlState();
  if(action==="rel-wl-mode"&&Object.hasOwn(wlModes,value)){
    if(state.mode!==value){
      closeDialog();wlResetPlan();
      if(value==="restricted"){relClearSubject();wlClearReplies(true);}
      else wlClearReplies();
      state.mode=value;render(mediaSmall.matches?"ln-scenario":key);announce(wlModes[value].caption);
    }
    return true;
  }
  if(!wlAllowed())return true;
  const record=wlSelected();
  if(action==="rel-wl-select"&&state.records.some(item=>item.id===value)){
    closeDialog();wlResetPlan();state.selected=value;render(key);announce(wlSelected().name);return true;
  }
  if(action==="rel-wl-receipt"&&record){relReceipt("Workspace lease receipt",wlEvidence(record),key);return true;}
  if(action==="rel-wl-cancel"){closeDialog(wlPlan?.key);wlResetPlan();return true;}
  if(!wlCanReview())return true;
  if(action==="rel-wl-start"&&wlSources().length){
    wlPlan={kind:"start",key,company:scope.company,mode:state.mode,name:"",app:"",branch:"workspace/sample-"+String(state.sequence+1).padStart(3,"0"),sequence:state.sequence,step:"edit"};wlForm();return true;
  }
  const expected={stop:"running",resume:"stopped",reconcile:"cleanup"};
  if(action==="rel-wl-review"&&record&&Object.hasOwn(expected,value)&&record.status===expected[value]){
    wlPlan={kind:value,key,company:scope.company,mode:state.mode,step:"review",...record};wlReview();return true;
  }
  if(!wlPlan||!modal.open||!modal.querySelector(".wl-dialog"))return false;
  if(action==="rel-wl-plan"&&wlPlan.kind==="start"&&wlPlan.step==="edit"){
    wlPlan.name=modal.querySelector("#wl-purpose").value.trim();wlPlan.app=modal.querySelector("#wl-source").value;
    if(!wlPlan.name)wlForm({field:"purpose",message:"Enter a workspace name."});
    else if(!wlSources().some(app=>app.id===wlPlan.app))wlForm({field:"source",message:"Choose a registered application source."});
    else{wlPlan.step="review";wlReview();}
    return true;
  }
  if(action==="rel-wl-edit"&&wlPlan.kind==="start"&&wlPlan.step==="review"){wlPlan.step="edit";wlForm();return true;}
  if(action==="rel-wl-confirm"&&wlPlan.step==="review"){wlApply();return true;}
  return false;
}

const rcModes={current:{caption:"Recorded sample"},ownership:{caption:"Ownership unverified"},permissions:{caption:"Grant too broad"},readonly:{caption:"Read-only"},revoked:{caption:"Access revoked"}};
const rcCatalog={
  "ask-paige":{
    "release-console":{name:connectRepository.name,id:connectRepository.id,sha:connectRepository.commit,owner:"repo-owner-017",policy:"branch-policy-019",review:"review-042",ci:"ci-118/build · ci-118/test"},
    "evidence-relay":{name:"paige-labs / evidence-relay",id:"repo-sample-024",sha:"8263dbbda8895defe027c3f3cf58575b9ecefc0d",owner:"repo-owner-024",policy:"branch-policy-024",review:"review-024",ci:"ci-204/build · ci-204/test"}
  },
  "agent-ai":{
    solo:{name:"paige-labs / solo",id:"repo-sample-031",sha:"d9b1d90a9a552c0c8d01de9c9e215e33b44ad902",owner:"repo-owner-031",policy:"branch-policy-031",review:"review-031",ci:"ci-231/build · ci-231/test"}
  },
  folio:{
    "folio-files":{name:"paige-labs / folio-files",id:"repo-sample-042",sha:"7d168778e0ea9bc274ac5129ada409f23623c3e9",owner:"repo-owner-042",policy:"branch-policy-042",review:"review-062",ci:"ci-242/build · ci-242/test"}
  }
};
const rcStates=new Map();
const rcRef="refs/heads/main";
const rcReadOnly="Repository metadata and contents · read";
let rcDraft=null;
function rcState(){
  if(!rcStates.has(scope.company))rcStates.set(scope.company,{app:registryApp()?.id||"",env:"",mode:"current",local:new Map(),sequence:0});
  return rcStates.get(scope.company);
}
const rcApp=()=>registryApps().find(app=>app.id===rcState().app)||registryApps()[0];
const rcEnv=()=>rcApp()?.envs.find(env=>env.id===rcState().env)||rcApp()?.envs[0];
const rcCandidate=()=>rcCatalog[scope.company]?.[rcApp()?.id];
const rcTarget=()=>[registryCompany()?.name,rcApp()?.name,rcEnv()?.name].filter(Boolean).join(" / ");
const rcKey=()=>[rcApp()?.id,rcEnv()?.id].filter(Boolean).join("/");
const rcConvoKey=()=>relConvoKey("repoConnections")+"/"+(rcKey()||"empty");
const rcLegacyAllowed=()=>registryAllowed()&&registryEnvAllowed()&&!registryHistorical()&&envMode()!=="stale"&&["current","readonly"].includes(rcState().mode);
const rcLegacyCanReview=()=>rcLegacyAllowed()&&registryCanReview()&&envMode()==="current"&&rcState().mode==="current";
const rcSourceHidden=()=>rcState().mode==="revoked"||(rcCandidate()?.id===connectRepository.id&&connectState.repo==="revoked");
const rcAllowed=()=>relPermitted("repoConnections")&&registryAllowed()&&rcEnvAllowed();
function rcEnvAllowed(){return !rcEnv()||registryEnvAllowed();}
const rcCanReview=()=>rcAllowed()&&!rcSourceHidden()&&registryCanReview()&&envMode()==="current"&&rcState().mode!=="readonly";
function rcRecorded(app,env){
  const source=rcCatalog[scope.company]?.[app?.id];
  if(!app||!env||!source||env.binding==="Inactive")return null;
  if(app.id==="release-console"||app.id==="solo"||app.id==="folio-files")
    return {op:"Recorded",source,ref:rcRef,id:"binding-"+source.id.slice(-3)+"-"+env.id,time:env.observed};
  return null;
}
function rcRecords(app=rcApp(),env=rcEnv()){
  const key=[app?.id,env?.id].filter(Boolean).join("/");
  return [rcRecorded(app,env),...(rcState().local.get(key)||[])].filter(Boolean);
}
function rcBinding(app,env){
  const latest=rcRecords(app,env).at(-1);
  return latest?.op==="Disconnect"?null:latest;
}
function rcIntegrityLink(){
  return rcAllowed()&&!rcSourceHidden()&&rcLegacyAllowed()&&rcKey()==="release-console/preview"&&scope.company==="ask-paige"&&!!rcBinding();
}
function rcSelector(){
  const app=rcApp(),env=rcEnv();
  const pick=(id,label,items,selected,empty)=>'<label for="'+id+'">'+label+'<select class="field" id="'+id+'" data-key="'+id+'"'+(!items.length?" disabled":"")+'>'+
    (items.length?items.map(item=>'<option value="'+item.id+'"'+(item.id===selected?" selected":"")+'>'+esc(item.name)+'</option>').join(""):'<option>'+empty+'</option>')+'</select></label>';
  return '<div class="rc-scope-select">'+pick("rc-app","Application",registryApps(),app?.id,"No registered applications")+
    pick("rc-env","Environment",app?.envs||[],env?.id,"No registered environments")+'</div>';
}
function rcOwnerText(){
  return rcState().mode==="ownership"?"Ownership unverified":"Owner matched in sample";
}
function rcGrantText(){
  return rcState().mode==="permissions"?"Provider grant exceeds the requested read scope":rcReadOnly;
}
function rcDepend(){
  const env=rcEnv();
  if(!env||env.binding==="Unknown")return ["Unknown","Dependency readback unavailable"];
  if(env.binding==="Active")return ["Active",env.dependency];
  return ["Inactive","No active dependencies in sample"];
}
function rcLastReceipt(){
  return rcRecords().at(-1);
}
function rcRows(record){
  const op=record.op;
  return [["Scope",rcTarget()],["Application / environment ID",rcKey()],["Provider","GitHub · sample"],
    ["Repository",record.source.name+" · "+record.source.id],["Protected ref",record.ref],["Exact source SHA",record.source.sha],
    ["Ownership",record.source.owner+" · Sample verified"],["Branch protection",record.source.policy+" · Sample verified"],
    [op==="Disconnect"?"Prior permissions":"Recorded binding grant",rcReadOnly],["Exact-head review / CI",record.source.review+" · "+record.source.ci],["Binding receipt",record.id],["Observation",record.time],
    ["Disposition",op==="Disconnect"?"Disconnected · prior binding receipt retained":op==="Connect"?"Connected in local simulation":"Recorded sample connection"]];
}
function rcReceipt(record,key){
  const rows=rcRows(record);
  if(record.previous)rows.push(["Previous binding",record.previous]);
  if(record.id!==rcLastReceipt()?.id)rows.push(["Record status","Historical receipt · view the latest record for current binding"]);
  if(registryHistorical()||envMode()==="stale")rows.push(["Freshness","Historical readback"]);
  if(rcState().mode==="ownership")rows.push(["Current eligibility","Ownership unverified · changes held"]);
  if(rcState().mode==="permissions")rows.push(["Current eligibility","New connections held · provider grant exceeds read scope"]);
  relReceipt("Repository binding receipt",rows,key);
}
function rcHistory(){
  const list=rcRecords().slice().reverse().map(item=>'<li>'+relButton(
    '<strong>'+item.op+'</strong> <small>'+item.id+'</small>',"file","rc-history-item",item.id)+"</li>").join("");
  showDialog("Binding receipt history",'<div class="rc-dialog"><p class="tmeta">'+esc(rcTarget())+
    ' · Sample evidence</p><ul class="rc-history">'+list+'</ul></div>',"rel-rc-history","#dialog-title");
}
function rcChatRecord(){
  if(rcSourceHidden())return {label:"Repository access revoked",summary:"Source receipts are unavailable in this sample.",rows:[["Access","Revoked"]]};
  const record=rcLastReceipt();
  const available=!!record&&rcState().mode==="current"&&!registryHistorical()&&envMode()!=="stale";
  return available?{label:record.id,summary:record.op==="Disconnect"?"The sample kept the prior binding receipt and removed source access for this environment.":
    "The sample binds "+record.source.name+" at protected main, with read access for "+rcTarget()+".",rows:rcRows(record)}:
    {label:"Repository connection",summary:record?"Current source eligibility requires a separate check.":"No repository binding is recorded for this environment.",
      rows:[["Scope",rcTarget()],["State",record?"Current eligibility unverified":"Not connected"]]};
}
function rcBindingStrip(binding){
  const tiles=[
    ["Repository",binding.source.name,binding.source.id,"branch"],
    ["Protected ref",binding.ref,binding.source.sha.slice(0,12)+" · exact SHA in receipt","lock"],
    ["Binding scope",rcEnv().name,rcApp().name,"box"]
  ];
  return '<ol class="rc-strip" aria-label="Repository to environment binding">'+tiles.map(([label,title,detail,glyph])=>
    '<li><span>'+icon(glyph)+' '+label+'</span><strong>'+esc(title)+'</strong><small>'+esc(detail)+'</small></li>').join("")+'</ol>';
}
function rcDetail(){
  const record=rcBinding(),last=rcLastReceipt();
  const [dependency,detail]=rcDepend();
  const mode=rcState().mode,historical=registryHistorical()||envMode()==="stale";
  const stateLabel=historical?(record?"Last seen connected":"Last seen disconnected"):record?(record.op==="Connect"?"Connected · simulation":"Connected"):last?"Disconnected · simulation":"Not connected";
  const warning=historical?"Historical record · refresh evidence before review.":
    mode==="readonly"||registryMode()==="readonly"||envMode()==="readonly"?"Read-only access · binding changes unavailable.":
    mode==="ownership"?"Ownership verification is required before changes.":mode==="permissions"?"New connections are held until the provider grant is narrowed.":"";
  const content=record?rcBindingStrip(record):
    '<div class="rc-empty"><strong>'+(last?"Binding removed in sample":"No repository connected")+'</strong><p>'+
    (last?"Use the retained receipt to inspect this environment’s prior binding.":"Connect an eligible repository to "+esc(rcApp().name)+" / "+esc(rcEnv().name)+".")+'</p></div>';
  return '<section class="rc-detail" aria-labelledby="rc-detail-title"><header><div><h2 id="rc-detail-title" tabindex="-1">'+esc(rcApp().name)+'</h2><small>'+esc(rcTarget())+'</small></div>'+
    tag(stateLabel,record?"branch":"clock",historical?"stale":record?"observed":"available")+
    '<div class="rel-controls">'+(rcRecords().length>1?relButton("Receipt history","clock","rc-history"):"")+(last?relButton(last.op==="Disconnect"?"Retained receipt":"Binding receipt","file","rc-receipt"):"")+
      (rcCanReview()&&(record||rcCandidate())?relButton(record?"Review disconnect":"Connect repository",record?"shield":"plus",record?"rc-disconnect":"rc-connect","",{cl:"btn "+(record?"":"primary")}):"")+
    '</div></header>'+content+
    (warning?'<p class="rc-warning">'+icon("info")+' '+warning+'</p>':"")+
    '<div class="rc-facts"><section aria-labelledby="rc-permission"><h3 id="rc-permission">Permission boundary</h3>'+
    '<dl><div><dt>Provider</dt><dd>GitHub · sample</dd></div><div><dt>Ownership</dt><dd>'+rcOwnerText()+'</dd></div>'+
    '<div><dt>Grant</dt><dd>'+(record?rcGrantText():"No active source grant")+'</dd></div><div><dt>Write and admin</dt><dd>'+(mode==="permissions"&&record?"Grant unqualified":"Outside binding scope")+'</dd></div></dl></section>'+
    '<section aria-labelledby="rc-dependencies"><h3 id="rc-dependencies">Dependencies</h3><dl><div><dt>Binding use</dt><dd>'+dependency+'</dd></div>'+
    '<div><dt>Observed dependency</dt><dd>'+esc(detail)+'</dd></div><div><dt>Runtime</dt><dd>'+rcEnv().runtime+'</dd></div></dl></section></div>'+
    (rcIntegrityLink()?'<footer>'+relButton("Source integrity","arrow","open","repo")+'</footer>':"")+'</section>';
}
function rcView(){
  const state=rcState(),allowed=rcAllowed(),hidden=rcSourceHidden();
  const context='<div class="rel-context"><div>'+icon("org")+' <span>'+(allowed?esc(registryCompany().name)+" project":"Repository access restricted")+'</span>'+
    tag("Design simulation","file")+'</div>'+linkModeControls("Repository connection sample scenario",rcModes,state.mode,"rc-mode")+'</div>';
  const empty=(title,text)=>'<section class="ln-empty rc-empty-scope"><h2>'+title+'</h2><p>'+text+'</p></section>';
  const body=!allowed?empty("Access restricted","Repository identity, branches, permissions and receipts are hidden."):
    rcSelector()+(hidden?empty("Repository access revoked","Source evidence and review are withheld for this selection."):
      !rcEnv()?empty("No application environment","Select a registered application and environment to review a repository binding."):
      !rcCandidate()?empty("No eligible repository source","This scope has no eligible repository source in the sample."):
      rcDetail());
  return heading("Repository Connections",false,button("Company overview","arrow","page",{value:"overview",key:"rc-overview"}))+
    relFrame('<section class="rel-board rc-board" aria-label="Repository connections">'+context+'<div class="ln-inner">'+body+'</div></section>');
}
function rcResetDraft(){if(relView()==="repoConnections")rcDraft=null;}
function rcClearEvidence(purge=false){
  const prefix=relConvoKey("repoConnections")+"/",legacy=relConvoKey("repo");
  const keys=new Set([...Object.keys(scope.communications),...Object.keys(scope.draft),...Object.keys(scope.reply)]);
  for(const key of keys){
    if(!key.startsWith(prefix)&&key!==legacy)continue;
    if(purge)dataClearConversation(key);
    else if(scope.communications[key]){scope.communications[key].relInput=null;scope.communications[key].relReply=null;}
  }
}
function rcForm(error=null){
  const source=rcCandidate(),d=rcDraft;
  const invalid=id=>error?.field===id?' aria-invalid="true" aria-describedby="rc-form-error"':"";
  showDialog("Connect repository",'<div class="rc-dialog"><p class="tmeta">'+esc(d.target)+' · Local draft</p>'+
    '<label for="rc-source">Repository<select id="rc-source" class="field"'+invalid("source")+'><option value="">Choose repository</option>'+
    '<option value="'+source.id+'"'+(d.repo===source.id?" selected":"")+'>'+esc(source.name)+'</option></select></label>'+
    '<label for="rc-ref">Branch<select id="rc-ref" class="field"'+invalid("ref")+'><option value="">Choose branch</option>'+
    [rcRef,"refs/heads/feature/preview-layout"].map(ref=>'<option value="'+ref+'"'+(d.ref===ref?" selected":"")+'>'+ref+'</option>').join("")+'</select></label>'+
    (error?'<p class="rg-error" id="rc-form-error" role="alert">'+error.message+'</p>':"")+
    '<div class="dialog-actions">'+relButton("Cancel","close","rc-cancel")+relButton("Review connection","arrow","rc-review","",{cl:"btn primary"})+'</div></div>',d.key,error?"#rc-"+error.field:"#dialog-title");
}
function rcHold(d){
  const state=rcState(),candidate=rcCandidate();
  if(!rcCanReview()||d.company!==scope.company||d.scope!==rcKey()||d.mode!==state.mode)return "Scope or authority changed. Reopen the review.";
  if(state.mode==="ownership")return "Repository ownership has no verified readback.";
  if(d.kind==="connect"){
    if(rcBinding()||d.repo!==candidate?.id||d.source!==candidate)return "The repository or current binding changed.";
    if(state.mode==="permissions")return "The sample provider grant includes write access. Reduce it to metadata and contents read before connecting.";
    if(d.ref!==rcRef||!candidate.review||!candidate.ci)return "This ref lacks protection or exact-head review. Choose a qualified branch.";
  }else{
    if(rcBinding()?.id!==d.binding.id||rcDepend().join("|")!==d.dependency.join("|")||rcEnv()?.pin!==d.release||rcEnv()?.receipt!==d.dependencyReceipt||rcEnv()?.observed!==d.dependencyObserved)
      return "Binding or dependency evidence changed. Reopen the review.";
    const [dependency,detail]=rcDepend();
    if(dependency==="Active")return "Active dependency: "+detail+". Move or retire the dependent path under separate approval first.";
    if(dependency==="Unknown")return "Dependency readback is missing. Verify that source reads can stop before disconnecting.";
  }
  return "";
}
function rcReview(){
  const d=rcDraft,disconnect=d.kind==="disconnect",source=disconnect?d.binding.source:d.source;
  const hold=rcHold(d);
  const common=[["Repository","GitHub · "+source.name+" · "+source.id],["Ref",d.ref]];
  const rows=disconnect?common.concat([["Current binding",d.binding.id],["Dependency",d.dependency.join(" · ")],["Dependency readback",d.dependencyReceipt+" · "+d.dependencyObserved],
    ["Existing release",d.release],["Source access","Remove scoped repository reads"],
    ["Retain","Prior binding receipt and existing release pins"],["Outside scope",rcState().mode==="permissions"?"Broad provider grant and other bindings remain outside this disconnect.":"Provider installation and other bindings"]]):
    common.concat([["Ownership",rcState().mode==="ownership"?"Unverified":source.owner+" · Matched in sample"],
    ["Protection",d.ref===rcRef?source.policy+" · Protected main":"Unverified"],
    ["Exact SHA",d.ref===rcRef?source.sha:"Unverified"],["Exact-head review / CI",d.ref===rcRef?source.review+" · "+source.ci:"Unverified"],
    ["Source access",rcGrantText()],["Excluded permissions","Write, repository admin and installation-wide access"],
    ["Runtime effect","No deployment is proposed"]]);
  showDialog(disconnect?"Disconnect repository":"Review repository connection",'<div class="rc-dialog"><p class="tmeta">'+esc(d.target)+' · Local review</p>'+
    '<div class="rg-diff"><div><small>Current</small><strong>'+(disconnect?"Connected":"Not connected")+'</strong></div><div><small>Proposed</small><strong>'+(disconnect?"Disconnected":"Connected")+'</strong></div></div>'+
    '<div class="rg-gate '+(hold?"held":"")+'">'+icon("shield")+'<div><b>'+(hold?"Review held":"Scoped approval preview")+'</b><p>'+
    esc(hold||"This decision changes one environment binding in the local simulation.")+'</p></div></div>'+
    facts(rows.map(([name,value])=>[name,esc(value)]))+'<p class="tmeta">Local preview · no provider change or deployment</p>'+
    '<div class="dialog-actions">'+(disconnect?"":relButton("Edit selection","arrow","rc-edit"))+
    relButton("Cancel","close","rc-cancel")+(hold?"":relButton(disconnect?"Simulate disconnect":"Simulate connection","check","rc-confirm","",{cl:"btn primary"}))+'</div></div>',d.key,"#dialog-title");
}
function rcApply(){
  const d=rcDraft,state=rcState(),disconnect=d.kind==="disconnect";
  if(rcHold(d)){rcReview();return;}
  const id="binding-sim-"+String(++state.sequence).padStart(2,"0");
  const receipt=Object.freeze(disconnect?{...d.binding,op:"Disconnect",id,previous:d.binding.id,time:"Local prototype session"}:
    {op:"Connect",source:d.source,ref:d.ref,id,time:"Local prototype session"});
  state.local.set(d.scope,Object.freeze([...(state.local.get(d.scope)||[]),receipt]));
  closeDialog();rcResetDraft();
  const conversation=scope.communications[rcConvoKey()];
  if(conversation){conversation.relInput=null;conversation.relReply=null;}
  render();document.querySelector("#rc-detail-title")?.focus({preventScroll:true});
  announce(disconnect?"Repository disconnected in the local simulation.":"Repository connected in the local simulation.");
}
function rcAction(action,value,key){
  const state=rcState();
  if(action==="rel-rc-mode"&&Object.hasOwn(rcModes,value)){
    if(state.mode!==value){closeDialog();rcResetDraft();if(value==="revoked")relClearSubject();
      rcClearEvidence(value==="revoked");dpClearEvidence(value==="revoked");state.mode=value;render(mediaSmall.matches?"ln-scenario":key);announce(rcModes[value].caption);}
    return true;
  }
  if(!rcAllowed())return true;
  if(action==="rel-rc-app"&&registryApps().some(app=>app.id===value)){
    closeDialog();rcResetDraft();state.app=value;state.env="";render(key);announce(rcTarget());return true;
  }
  if(action==="rel-rc-env"&&rcApp()?.envs.some(env=>env.id===value)){
    closeDialog();rcResetDraft();state.env=value;render(key);announce(rcTarget());return true;
  }
  if(rcSourceHidden())return true;
  if(action==="rel-rc-receipt"&&rcLastReceipt()){rcReceipt(rcLastReceipt(),key);return true;}
  if(action==="rel-rc-history"&&rcRecords().length>1){rcHistory();return true;}
  if(action==="rel-rc-history-item"&&modal.open&&modal.querySelector(".rc-history")){
    const item=rcRecords().find(record=>record.id===value);
    if(item)rcReceipt(item,"rel-rc-history");return true;
  }
  if(action==="rel-rc-cancel"){closeDialog(rcDraft?.key);rcResetDraft();return true;}
  if(!rcCanReview()||!rcEnv()||!rcCandidate())return true;
  const target={company:scope.company,scope:rcKey(),target:rcTarget(),mode:state.mode,key};
  if(action==="rel-rc-connect"&&!rcBinding()){
    rcDraft={...target,kind:"connect",repo:"",source:rcCandidate(),ref:"",step:"edit"};rcForm();return true;
  }
  if(action==="rel-rc-disconnect"&&rcBinding()){
    const binding=rcBinding();
    rcDraft={...target,kind:"disconnect",binding,ref:binding.ref,dependency:rcDepend(),dependencyReceipt:rcEnv().receipt,dependencyObserved:rcEnv().observed,release:rcEnv().pin,step:"review"};rcReview();return true;
  }
  if(!rcDraft||!modal.open||!modal.querySelector(".rc-dialog"))return false;
  if(action==="rel-rc-review"&&rcDraft.kind==="connect"&&rcDraft.step==="edit"){
    rcDraft.repo=modal.querySelector("#rc-source").value;rcDraft.ref=modal.querySelector("#rc-ref").value;
    if(!rcDraft.repo){rcForm({field:"source",message:"Choose an eligible repository."});return true;}
    if(!rcDraft.ref){rcForm({field:"ref",message:"Choose a branch."});return true;}
    rcDraft.step="review";rcReview();return true;
  }
  if(action==="rel-rc-edit"&&rcDraft.kind==="connect"&&rcDraft.step==="review"){rcDraft.step="edit";rcForm();return true;}
  if(action==="rel-rc-confirm"&&rcDraft.step==="review"){rcApply();return true;}
  return false;
}

const dpModes={
  current:{caption:"Healthy deploy"},unhealthy:{caption:"Unhealthy deploy"},delayed:{caption:"Delayed readback"},mismatch:{caption:"Mismatched readback"},failed:{caption:"Build failed"}
};
const dpArtifacts={
  v4:{version:"v4",digest:"9499b001df99fdc23c420f5eb18bbfb193553093cec20e2bb38608e5a6c7cc0f",config:"cfg-r11",receipt:"serving-preview-045"},
  v5:{version:"v5",digest:relFixtures.stable.artifact.split("sha256:")[1],config:"cfg-r12",receipt:"preview-readback-r12"},
  v6:{version:"v6",digest:relFixtures.unknown.artifact.split("sha256:")[1],config:"cfg-r13",receipt:"build-preview-049"},
  v7:{version:"v7",digest:"5aa8888e7541410ae47864087f028c2b236e25c2ab63167505605e929da1a0af",config:"cfg-r14",receipt:"build-preview-050"}
};
const dpSource={commit:"83726650fddc865530565b50a36089dab49772f8",ref:"refs/heads/main",repo:connectRepository.id,binding:"binding-017-preview",review:"review-preview-049",ci:"ci-preview-049/build · ci-preview-049/test"};
const dpIntakeSource={...dpSource,commit:"adec72c3b683cdc7148be996eb45fbdcbe9d9123",review:"source-review-preview-050",ci:"ci-preview-050/build · ci-preview-050/test"};
const dpSourceFor=artifact=>artifact===dpArtifacts.v7?dpIntakeSource:dpSource;
const dpObservations={
  v4:{release:"release-v4",digest:"9499b001df99fdc23c420f5eb18bbfb193553093cec20e2bb38608e5a6c7cc0f",config:"cfg-r11"},
  v5:{release:"release-v5",digest:"77e87fb184876c2838f2320d4c2d5f9fec3736338c184b3ea657dea696b0df55",config:"cfg-r12"},
  v6:{release:"release-v6",digest:"9b4e57ebaa396a9b09a1fe2da8fb80fdee5f2e873dc370e8f504c2af55945893",config:"cfg-r13"},
  v7:{release:"release-v7",digest:"5aa8888e7541410ae47864087f028c2b236e25c2ab63167505605e929da1a0af",config:"cfg-r14"}
};
const dpStates=new Map();
let dpPlan=null;
function dpState(){
  if(!dpStates.has(scope.company)){
    const initial={artifact:dpArtifacts.v5,health:"Healthy",id:dpArtifacts.v5.receipt,time:"30 Nov 2026 · 16:58 UTC",op:"Release readback"};
    dpStates.set(scope.company,{app:registryApp()?.id||"",env:"",mode:"current",serving:initial,previous:{artifact:dpArtifacts.v4,health:"Healthy",id:dpArtifacts.v4.receipt,time:"29 Nov 2026 · 14:58 UTC"},pending:null,history:[initial],sequence:100,intake:null});
  }
  return dpStates.get(scope.company);
}
const dpApp=()=>registryApps().find(app=>app.id===dpState().app)||registryApps()[0];
const dpEnv=()=>dpApp()?.envs.find(env=>env.id===dpState().env)||dpApp()?.envs[0];
const dpKey=()=>[dpApp()?.id,dpEnv()?.id].filter(Boolean).join("/");
const dpScoped=()=>scope.company==="ask-paige"&&dpKey()==="release-console/preview";
const dpAllowed=()=>relPermitted("deployments")&&registryAllowed()&&registryEnvAllowed();
const dpHistorical=()=>registryHistorical()||envMode()==="stale";
const dpFresh=()=>dpAllowed()&&dpScoped()&&!dpHistorical();
const dpCanReview=()=>dpFresh()&&registryCanReview()&&envMode()==="current";
const dpConvoKey=()=>relConvoKey("deployments")+"/"+(dpKey()||"empty");
const dpTarget=()=>[registryCompany()?.name,dpApp()?.name,dpEnv()?.name].filter(Boolean).join(" / ");
const dpLegacyAllowed=()=>registryAllowed()&&registryEnvAllowed()&&!dpHistorical();
const dpSourceVisible=()=>rcState().mode!=="revoked"&&connectState.repo!=="revoked";
function dpSourceQualified(){
  const binding=rcBinding(dpApp(),dpEnv());
  return rcState().mode==="current"&&connectState.repo==="eligible"&&binding?.id===dpSource.binding&&binding.source.id===dpSource.repo&&binding.ref===dpSource.ref;
}
const dpApprovalActor="Workspace operator · sample";
const dpApprovalWindow=5*60*1000;
const dpCost="$0.00 sample resource delta · no live estimate";
const dpReleaseName=artifact=>"release-"+artifact.version;
const dpArtifactID=artifact=>"sha256:"+artifact.digest;
const dpCandidate=()=>dpState().intake?.artifact||dpArtifacts.v6;
function dpSourceHold(artifact=dpCandidate()){
  if(!dpSourceVisible())return "Source access is revoked. Review a qualified source before deploying.";
  if(!dpSourceQualified())return "Current repository ownership, grant or exact-head evidence needs revalidation.";
  if(dpState().mode==="failed")return "Build validation failed. Review the build log before preparing another release.";
  if(dpState().history.some(item=>item.artifact===artifact&&item.health==="Unhealthy"))
    return "This release has an unhealthy readback. Review a corrected release before deploying.";
  return "";
}
const dpIntakeStates={pending:"Review requested",approved:"Artifact approved",rejected:"Review rejected",expired:"Review expired"};
function dpIntakeDialog(key){
  const intake=dpState().intake;
  const state=intake?.state;
  const requested=state==="pending";
  const approved=state==="approved";
  const hold=dpSourceHold(dpArtifacts.v7);
  const title=!state?"Submit a Preview build":"Artifact review";
  const text=hold||(!state?"Request a review of this build for the selected Preview.":
    requested?"Approve these exact bytes for this Preview. A release still requires a separate confirmation.":
    approved?"This exact artifact is eligible for release review.":"Submit the build again to request a new review.");
  const controls=hold?"":requested?relButton("Reject","close","dp-intake-decide","rejected")+
    relButton("Expire sample request","clock","dp-intake-decide","expired")+
    relButton("Approve artifact","check","dp-intake-decide","approved",{cl:"btn primary"}):approved?"":
    relButton("Request review","arrow","dp-intake-submit","",{cl:"btn primary"});
  const artifact=dpArtifacts.v7;
  const rows=[["Target",dpTarget()],["Build",artifact.receipt],["SHA-256",artifact.digest],["Reviewed source",dpIntakeSource.commit],
    ["Checks",dpIntakeSource.ci],...(intake?[["Review receipt",intake.id],["Decision",dpIntakeStates[state]]]:[])];
  showDialog(title,'<div class="dp-dialog dp-intake-dialog"><p class="tmeta">Sample data · no upload · reload resets the walkthrough</p><p>'+esc(text)+'</p>'+
    facts(rows.map(([name,value])=>[name,esc(value)]))+'<div class="dialog-actions dp-dialog-actions">'+
    relButton("Close","close","dp-intake-close")+controls+'</div></div>',key,"#dialog-title");
}
function dpClock(sequence,seconds=0){
  const time=new Date(Date.UTC(2026,10,30,17,4*(sequence-101),seconds));
  const date=new Intl.DateTimeFormat("en-GB",{day:"numeric",month:"short",year:"numeric",timeZone:"UTC"}).format(time);
  return date+" · "+time.toISOString().slice(11,19)+" UTC";
}
function dpReadRows(record){
  return [["Target",dpTarget()],["Release",dpReleaseName(record.artifact)],["Artifact",dpArtifactID(record.artifact)],["Configuration pin",record.artifact.config],
    ["Serving health",record.health],["Readback receipt",record.id],
    ...(record.artifactApproval?[["Artifact approval",record.artifactApproval]]:[]),
    ...(record.operation?[["Operation",record.operation],["Approval receipt",record.operation+"-approval · "+dpApprovalActor],["Admission receipt",record.operation+"-admission"],["Elapsed",record.elapsed+" · sample window"]]:[]),["Observed",record.time],["Source","Independent sample serving observation"+(record.probe?" · "+record.probe:"")],
    ...(record.reconciled?[["Reconciled",record.reconciled]]:[]),
    ...(record.discrepancy?[["Earlier conflicting receipt",record.discrepancy.id+" · "+record.discrepancy.time],
      ["Earlier observed pair","sha256:"+record.discrepancy.digest+" · "+record.discrepancy.config]]:[]),
    ["Freshness",record!==dpState().serving?"Historical readback":dpState().pending||dpHistorical()?"Last verified · current state unconfirmed":"Recorded sample result"]];
}
function dpOperationRows(op){
  return [["Target",dpTarget()],["Operation",op.id+" · "+op.kind],["Expected artifact",dpArtifactID(op.target)],["Expected configuration",op.target.config],
    ...(op.artifactApproval?[["Artifact approval",op.artifactApproval]]:[]),
    ["Approval receipt",op.id+"-approval · "+dpApprovalActor+" · single use"],["Admission receipt",op.id+"-admission · "+dpClock(op.sequence)],["Status",op.status==="unknown"?"Terminal readback missing":op.status==="mismatch"?"Observed artifact or configuration differs":"Awaiting serving readback"],
    ...(op.observed?[["Conflicting receipt",op.observed.id+" · "+op.observed.time],["Observed artifact","sha256:"+op.observed.digest],["Observed configuration",op.observed.config]]:[]),
    ["Authority","Local design simulation"]];
}
function dpChatRecord(){
  if(!dpScoped())return {label:"No scoped deployment evidence",summary:"This selection has no release or serving evidence in the sample.",rows:[["Target",dpTarget()]]};
  const s=dpState();
  return s.pending?{label:s.pending.id,summary:"This sample operation is awaiting independent serving evidence.",rows:dpOperationRows(s.pending)}:
    {label:s.serving.id,summary:(dpHistorical()?"Last recorded: ":"Sample serving readback: ")+dpReleaseName(s.serving.artifact)+" uses "+s.serving.artifact.config+" and is "+s.serving.health.toLowerCase()+".",rows:dpReadRows(s.serving)};
}
function dpSelectors(){
  const app=dpApp(),env=dpEnv();
  const pick=(id,label,items,selected,empty)=>'<label for="'+id+'">'+label+'<select class="field" id="'+id+'" data-key="'+id+'"'+(!items.length?" disabled":"")+'>'+
    (items.length?items.map(item=>'<option value="'+item.id+'"'+(item.id===selected?" selected":"")+'>'+esc(item.name)+'</option>').join(""):'<option>'+empty+'</option>')+'</select></label>';
  return '<div class="rc-scope-select dp-selectors">'+pick("dp-app","Application",registryApps(),app?.id,"No registered applications")+
    pick("dp-env","Environment",app?.envs||[],env?.id,"No registered environments")+'</div>';
}
function dpReleaseCard(){
  const s=dpState(),record=s.serving,artifact=record.artifact,last=dpHistorical()||!!s.pending;
  return '<section class="dp-release dp-serving'+(last?" dp-stale":record.health!=="Healthy"?" dp-unhealthy":"")+'" aria-labelledby="dp-serving-title"><header><h2 id="dp-serving-title">'+(last?"Last verified serving":"Serving readback")+'</h2>'+
    tag(record.health,record.health==="Healthy"?"check":"info",last?"stale":record.health==="Healthy"?"observed":"error")+'</header>'+
    '<div class="dp-release-content"><strong class="dp-version">'+artifact.version+'</strong><div><b>'+dpReleaseName(artifact)+'</b><small>'+artifact.config+' · '+artifact.digest.slice(0,12)+'…</small></div></div>'+
    '<p class="dp-meta">'+record.id+' · '+record.time+'</p><div class="dp-card-actions">'+relButton("Serving receipt","file","dp-serving")+'</div></section>';
}
function dpCandidateCard(){
  const s=dpState(),artifact=dpCandidate(),visible=dpSourceVisible();
  const source=dpSourceFor(artifact);
  const intake=s.intake,admitted=!intake||intake.state==="approved";
  const status=s.pending?(s.pending.status==="pending"?"Readback pending":"Reviews held"):s.mode==="failed"?"Build failed":!visible?"Source unavailable":dpSourceHold()?"Review held":s.serving.artifact===artifact?"Observed serving":intake?dpIntakeStates[intake.state]:"Previously reviewed";
  return '<section class="dp-release dp-candidate" aria-labelledby="dp-candidate-title"><header><h2 id="dp-candidate-title">Candidate release</h2>'+
    tag(status,"branch",["Previously reviewed","Artifact approved","Observed serving"].includes(status)?"available":"stale")+'</header>'+
    '<div class="dp-release-content"><strong class="dp-version">'+artifact.version+'</strong><div><b>'+(visible?dpReleaseName(artifact):"Source evidence withheld")+'</b><small>'+
    (visible?artifact.config+' · '+(s.mode==="failed"?"No admitted artifact":artifact.digest.slice(0,12)+"…"):"Review is held")+'</small></div></div>'+
    '<p class="dp-meta">'+(visible?(s.mode==="failed"?"Build validation failed before dispatch":source.ref+" · "+source.commit.slice(0,12)):"Revalidate provider access before deploying.")+'</p>'+
    '<div class="dp-card-actions">'+(s.mode==="failed"&&visible?relButton("Build log","file","dp-build"):"")+
    (visible&&dpCanReview()&&!s.pending?
      relButton(intake?"Artifact review":"Submit a build","file","dp-intake")+
      (admitted&&s.serving.artifact!==artifact?relButton("Review release","arrow","dp-review","deploy",{cl:"btn primary"}):""):"")+'</div></section>';
}
function dpOperation(){
  const s=dpState(),op=s.pending;
  if(!op)return "";
  const unknown=op.status==="unknown",mismatch=op.status==="mismatch";
  const milestones=[["Admitted",op.id+"-admission","check","done"],["Target",dpReleaseName(op.target)+" · "+op.target.config,"box","queued"],
    [mismatch?"Readback mismatch":unknown?"Outcome unknown":"Readback pending",mismatch?"Observed result differs from plan":unknown?"Terminal receipt missing":"Serving state unconfirmed","clock","hold"]];
  return '<section class="dp-operation" aria-labelledby="dp-operation-title"><header><div><h2 id="dp-operation-title" tabindex="-1">'+
    (op.kind==="rollback"?"Rollback":"Deployment")+' · '+op.id+'</h2><p>'+(mismatch?"The observed pair differs from the approved target. Resolve the operation before another change.":unknown?"Reconcile this operation before attempting another change.":"Admission is recorded. Check the independent sample readback for version and health.")+'</p></div>'+
    '<div class="rel-controls">'+relButton("Operation receipt","file","dp-operation")+
    (dpFresh()?relButton(mismatch?"Read reconciled result":unknown?"Read delayed result":"Verify serving","check",unknown||mismatch?"dp-reconcile":"dp-verify","",{cl:"btn primary"}):"")+'</div></header>'+
    '<ol>'+milestones.map(([name,value,glyph,tone])=>'<li class="'+tone+'">'+icon(glyph)+'<div><b>'+name+'</b><small>'+value+'</small></div></li>').join("")+'</ol></section>';
}
function dpHistory(){
  const s=dpState(),records=s.history.slice().reverse();
  const rollback=dpCanReview()&&!s.pending&&s.previous?relButton("Review rollback","shield","dp-review","rollback"):"";
  return '<section class="dp-history" aria-labelledby="dp-history-title"><header><div><h2 id="dp-history-title">Release activity</h2>'+
    '<p>'+(s.previous?"Rollback candidate "+dpReleaseName(s.previous.artifact)+" · "+s.previous.artifact.config:"A compatible prior release is required for rollback.")+'</p></div>'+rollback+'</header>'+
    '<ul>'+records.map(record=>'<li><span>'+icon(record.health==="Healthy"?"check":"info")+' <b>'+record.op+'</b></span><span>'+
    dpReleaseName(record.artifact)+' · '+record.artifact.config+'</span><span>'+record.health+(record.elapsed?' · '+record.elapsed:'')+'</span>'+
    relButton("Receipt","file","dp-history",record.id,{title:"Inspect sample receipt "+record.id})+'</li>').join("")+'</ul></section>';
}
function dpView(){
  const allowed=dpAllowed(),s=dpState();
  const context='<div class="rel-context"><div>'+icon("org")+' <span>'+(allowed?esc(dpTarget()):"Deployment access restricted")+'</span>'+tag("Design simulation","file")+
    '</div>'+(allowed&&dpScoped()&&!s.pending?linkModeControls("Deployment sample scenario",dpModes,s.mode,"dp-mode"):"")+'</div>';
  const empty=(title,detail)=>'<section class="ln-empty dp-empty"><h2>'+title+'</h2><p>'+detail+'</p></section>';
  const controls=allowed?dpSelectors():"";
  const caution=dpHistorical()?"Historical receipts · revalidate this environment before review.":!dpCanReview()?"Read-only access · release and rollback reviews are unavailable.":"";
  const content=!allowed?empty("Access restricted","Source artifacts, deployment operations and serving receipts are hidden."):
    !dpScoped()?empty("No deployment evidence","This app and environment selection has no deployment or serving receipt in the sample."):
    (caution?'<p class="dp-note">'+icon("info")+' '+caution+'</p>':"")+
    '<div class="dp-release-grid">'+dpReleaseCard()+dpCandidateCard()+'</div>'+dpOperation()+dpHistory();
  const extras=(allowed&&dpScoped()&&dpLegacyAllowed()&&dpSourceVisible()?relButton("Recorded Release Trail","file","open","trail"):"")+
    button("Company overview","arrow","page",{value:"overview",key:"dp-overview"});
  return heading("Deployments",false,extras)+relFrame('<section class="rel-board dp-board" aria-label="Release operations">'+context+
    '<div class="ln-inner">'+controls+content+'</div></section>');
}
function dpResetPlan(){if(relView()==="deployments")dpPlan=null;}
function dpClearEvidence(purge=false){
  const prefix=relConvoKey("deployments")+"/",legacy=relConvoKey("trail");
  for(const key of new Set([...Object.keys(scope.draft),...Object.keys(scope.reply),...Object.keys(scope.communications)])){
    if(!key.startsWith(prefix)&&key!==legacy)continue;
    if(purge)dataClearConversation(key);
    else if(scope.communications[key]){scope.communications[key].relInput=null;scope.communications[key].relReply=null;}
  }
}
function dpClearCurrent(){
  const c=scope.communications[dpConvoKey()];
  if(c){c.relInput=null;c.relReply=null;}
}
function dpHold(plan){
  const s=dpState();
  if(!dpCanReview()||scope.company!==plan.company||dpKey()!==plan.scope)return "The target or its authority changed. Reopen the review.";
  if(Date.now()>plan.expiresAt)return "The local review expired. Close it and reopen the exact release plan.";
  if(s.pending)return "An admitted operation must be reconciled first.";
  if(s.serving.id!==plan.prior.id||s.mode!==plan.mode)return "Serving evidence changed. Reopen the review.";
  if(plan.kind==="deploy"){
    if(s.intake!==plan.intake||s.intake&&s.intake.state!=="approved")return "Artifact approval changed. Reopen the review.";
    return s.serving.artifact===plan.target?"This release is already observed in the environment.":dpSourceHold();
  }
  return s.previous!==plan.previous||s.previous?.artifact!==plan.target||s.previous.health!=="Healthy"?"The earlier artifact/configuration pair is no longer qualified. Reopen the review.":"";
}
function dpReview(){
  const plan=dpPlan,rollback=plan.kind==="rollback",hold=dpHold(plan),sourceVisible=dpSourceVisible();
  const source=dpSourceFor(plan.target);
  const rows=[["Artifact",!rollback&&(!sourceVisible||dpState().mode==="failed")?"Unavailable for this release review":dpArtifactID(plan.target)],["Configuration pin",plan.target.config]];
  if(!rollback&&sourceVisible&&dpState().mode!=="failed"){
    rows.push(["Repository binding",source.repo+" · "+source.binding],["Reviewed ref",source.ref+" · new candidate"],["Exact source SHA",source.commit],
      ["Exact-head review / CI",dpSourceQualified()?source.review+" · "+source.ci:"Current qualification unavailable"],
      ["Artifact build",plan.target.receipt+" · this candidate SHA"]);
    if(plan.intake)rows.push(["Artifact approval",plan.intake.id+" · Workspace reviewer · sample"]);
  }
  if(rollback)rows.push(["Prior serving proof",plan.previous.id+" · "+plan.previous.health+" · "+plan.previous.time]);
  rows.push([rollback?"Compatibility":"Planning risk",rollback?"compat-preview-"+plan.target.version+" · Prior artifact/config pair compatible":"Candidate health remains unverified until serving readback"],
    ["Cost",dpCost],["Approval scope",dpApprovalActor+" · one Preview operation · 5 min"],
    ["Verification","Read actual sample version, configuration and health after admission"]);
  showDialog(rollback?"Review rollback":"Review release",'<div class="dp-dialog"><p class="tmeta">'+esc(plan.targetLabel)+' · Local review</p>'+
    '<div class="rg-diff"><div><small>Observed serving</small><strong>'+plan.prior.artifact.version+' · '+plan.prior.artifact.config+'</strong></div>'+
    '<div><small>Proposed</small><strong>'+plan.target.version+' · '+plan.target.config+'</strong></div></div>'+
    '<div class="rg-gate '+(hold?"held":"")+'">'+icon("shield")+'<div><b>'+(hold?"Review held":"Scoped approval preview")+'</b><p>'+
    esc(hold||(rollback?"Restore the exact prior artifact and its paired configuration.":"Admit this immutable artifact only to the selected Preview environment."))+'</p></div></div>'+
    facts(rows.map(([name,value])=>[name,esc(value)]))+'<p class="tmeta">Sample preview · no provider release</p>'+
    '<div class="dialog-actions dp-dialog-actions">'+relButton("Cancel","close","dp-cancel")+(hold?"":relButton(rollback?"Simulate rollback":"Simulate deploy","check","dp-confirm","",{cl:"btn primary"}))+
    '</div></div>',plan.key,"#dialog-title");
}
function dpApply(){
  const plan=dpPlan,s=dpState();
  if(dpHold(plan)){dpReview();return;}
  const id="preview-"+plan.kind+"-"+(++s.sequence);
  s.pending={id,sequence:s.sequence,kind:plan.kind,target:plan.target,prior:plan.prior,mode:plan.mode,status:"pending",
    artifactApproval:plan.kind==="deploy"?plan.intake?.id:plan.previous?.artifactApproval};
  closeDialog();dpResetPlan();dpClearCurrent();render();
  document.getElementById("dp-operation-title")?.focus({preventScroll:true});
  announce(id+" admitted in the local sample. Verify serving next.");
}
function dpReadback(delayed){
  const s=dpState(),op=s.pending;
  if(!op||!dpFresh()||(delayed?!["unknown","mismatch"].includes(op.status):op.status!=="pending"))return;
  if(!delayed&&op.mode==="delayed"){
    op.status="unknown";dpClearCurrent();render("rel-dp-reconcile");announce("Terminal readback missing. Deployment and rollback are held.");return;
  }
  const observed=dpObservations[op.kind==="deploy"&&op.mode==="mismatch"&&!delayed?op.prior.artifact.version:op.target.version];
  if(!observed||observed.release!==dpReleaseName(op.target)||observed.digest!==op.target.digest||observed.config!==op.target.config){
    op.status="mismatch";op.observed=observed?Object.freeze({...observed,id:op.id+"-mismatch",time:dpClock(op.sequence,48)}):null;dpClearCurrent();render("rel-dp-operation");
    announce("Serving readback differs from plan. Further changes are held.");return;
  }
  const elapsed=delayed?168:op.kind==="rollback"?31:48;
  const result={artifact:dpArtifacts[observed.release.slice(-2)],health:op.kind==="deploy"&&op.mode==="unhealthy"?"Unhealthy":"Healthy",
    id:op.id+"-readback",time:dpClock(op.sequence,elapsed),probe:"preview-probe-"+op.sequence,
    operation:op.id,artifactApproval:op.artifactApproval,elapsed:delayed?"2m 48s":elapsed+" s",discrepancy:op.observed||null,
    reconciled:delayed?(op.status==="mismatch"?"Follow-up receipt matched the approved pair after an earlier mismatch.":"Delayed terminal receipt matched the original admission."):"",op:op.kind==="rollback"?"Rollback readback":"Deploy readback"};
  s.serving=result;s.history.push(result);
  s.previous=op.kind==="deploy"&&op.prior.health==="Healthy"?op.prior:null;
  s.pending=null;dpClearCurrent();render("rel-dp-serving");
  announce(dpReleaseName(result.artifact)+" observed serving with "+result.health.toLowerCase()+" health in the local sample.");
}
function dpAction(action,value,key){
  if(!dpAllowed())return true;
  const s=dpState();
  if(action==="rel-dp-app"&&registryApps().some(app=>app.id===value)){
    closeDialog();dpResetPlan();s.app=value;s.env="";render(key);announce(dpTarget());return true;
  }
  if(action==="rel-dp-env"&&dpApp()?.envs.some(env=>env.id===value)){
    closeDialog();dpResetPlan();s.env=value;render(key);announce(dpTarget());return true;
  }
  if(!dpScoped())return true;
  if(action==="rel-dp-mode"&&Object.hasOwn(dpModes,value)&&!s.pending){
    closeDialog();dpResetPlan();s.mode=value;dpClearCurrent();render(mediaSmall.matches?"ln-scenario":key);announce(dpModes[value].caption);return true;
  }
  if(action==="rel-dp-serving"){relReceipt("Serving readback",dpReadRows(s.serving),key);return true;}
  if(action==="rel-dp-history"){
    const item=s.history.find(record=>record.id===value);
    if(item)relReceipt("Release activity receipt",dpReadRows(item).concat(item!==s.serving?[["Record status","Historical · see current serving receipt"]]:[]),key);
    return true;
  }
  if(action==="rel-dp-operation"&&s.pending){relReceipt("Admission receipt",dpOperationRows(s.pending),key);return true;}
  if(action==="rel-dp-build"&&s.mode==="failed"&&dpSourceVisible()){
    relReceipt("Sample build log",[["Target",dpTarget()],["Build",dpCandidate().receipt+" · Failed"],
      ["Validation","Release manifest check failed"],["Artifact admission","Withheld · no deployment admitted"]],key);return true;
  }
  if(action==="rel-dp-verify"||action==="rel-dp-reconcile"){dpReadback(action==="rel-dp-reconcile");return true;}
  if(action==="rel-dp-cancel"){closeDialog(dpPlan?.key);dpResetPlan();return true;}
  if(!dpCanReview())return true;
  if(action==="rel-dp-intake-close"){closeDialog("rel-dp-intake");return true;}
  if(action==="rel-dp-intake"&&!s.pending&&dpSourceVisible()){dpIntakeDialog(key);return true;}
  if(modal.open&&modal.querySelector(".dp-intake-dialog")&&!s.pending&&!dpSourceHold(dpArtifacts.v7)){
    if(action==="rel-dp-intake-submit"&&!["pending","approved"].includes(s.intake?.state)){
      s.intake=Object.freeze({state:"pending",id:"review-preview-"+(++s.sequence),artifact:dpArtifacts.v7});
      render();dpIntakeDialog("rel-dp-intake");announce("Sample artifact review requested.");return true;
    }
    if(action==="rel-dp-intake-decide"&&s.intake?.state==="pending"&&["approved","rejected","expired"].includes(value)){
      s.intake=Object.freeze({...s.intake,state:value});
      closeDialog();render("rel-dp-intake");announce(dpIntakeStates[value]);return true;
    }
  }
  if(action==="rel-dp-review"&&!s.pending&&["deploy","rollback"].includes(value)){
    if(value==="deploy"&&(!dpSourceVisible()||s.intake&&s.intake.state!=="approved"))return true;
    const target=value==="deploy"?dpCandidate():s.previous?.artifact;
    if(target){dpPlan={kind:value,key,company:scope.company,scope:dpKey(),targetLabel:dpTarget(),prior:s.serving,previous:s.previous,target,intake:s.intake,mode:s.mode,expiresAt:Date.now()+dpApprovalWindow};dpReview();}
    return true;
  }
  if(action==="rel-dp-confirm"&&dpPlan&&modal.open&&modal.querySelector(".dp-dialog")){dpApply();return true;}
  return false;
}


function activeEntry(){
  if(scope.selected==="hub") return {name:company()?.name||"PAIGE Cloud",icon:"org", hub:true};
  return company()?companyLayers.find(item=>item.id===scope.selected):authorizedCompanies().find(item=>item.id===scope.selected);
}
function facts(rows){
  return '<dl class="facts">'+rows.map(([name,value])=>'<div><dt>'+name+'</dt><dd>'+value+'</dd></div>').join("")+'</dl>';
}
function evidenceCard(){
  return '<div class="evidence"><strong>'+icon("file")+'Sample registry</strong>Example company relationships and activity for this experience.</div>';
}
function inspectorBody(surface=scope.side){
  if(surface==="paige") return convoBody();
  if(protect()) return '<div class="inspect-body"><p class="muted">Workspace details are hidden until access is revalidated.</p></div>';
  const entry=activeEntry();
  const isCompany=!!company();
  const bySurface={
    repositories:[["Connection","Unknown"],["Provider status","Unobserved"],["Configuration","Unavailable in reference"]],
    projects:[["Registered apps","0 observed"],["Latest application","None registered"],["Provider traffic","Unobserved"]],
    environments:[["Registered environments","0 observed"],["Active environment","None registered"],["Production status","Unobserved"]],
    deployments:[["Release registry","No evidence shown"],["Serving artifact","Unobserved"],["Rollback target","Unobserved"]],
    compute:[["Workload","Unobserved"],["Runtime status","Unobserved"],["Health observations","Unavailable"]]
  };
  const rows = isCompany?(entry?.hub?[["Workspace role","Owner · sample view"],["Registered apps","0 observed"],["Environments","0 observed"]]:bySurface[entry?.id]||[]):(entry?.hub?[["Authorized companies",String(authorizedCompanies().length)],["Registered apps","0 observed"],["Workload health","Unobserved"]]:[["Management scope","Company"],["Registered apps","0 observed"],["Environments","0 observed"],["Workload health","Unobserved"]]);
  return '<div class="inspect-body"><div class="identity"><span class="tile">'+icon(entry?.icon||"org")+'</span><div><h3>'+esc(entry?.name||scopeName())+'</h3><small>'+(isCompany?"Scoped company evidence":entry?.hub?"Organization management":"Company management")+'</small></div></div>'+
    '<div>'+tag(isCompany?(entry?.id==="projects"||entry?.id==="environments"?"Not registered":"Registry reference"):"Authorized workspace",isCompany?"file":"shield","available")+'</div>'+facts(rows)+evidenceCard()+
    '<div class="inspect-actions">'+(!isCompany && !entry?.hub ? button("Open workspace","arrow","opencompany",{cl:"btn",value:entry?.id,key:"opencompany-"+entry?.id}): isCompany && !entry?.hub?button("Open "+entry.name.toLowerCase(),"arrow","page",{value:entry.id,key:"open-surface-"+entry.id}):"")+
    button("Ask PAIGE","paige","paige",{key:"ask-selection",title:"Ask PAIGE about "+(entry?.name||scopeName())})+'</div></div>';
}
function convoEntry(){
  if(scope.commTarget==="hub")return null;
  return (company()?companyLayers:authorizedCompanies()).find(item=>item.id===scope.commTarget)||null;
}
function convoScope(){
  if(relView()==="deployments")return dpAllowed()?"PAIGE Cloud / "+dpTarget():"Deployment access restricted";
  if(relView()==="repoConnections")return rcAllowed()&&!rcSourceHidden()?"PAIGE Cloud / "+rcTarget():"Repository access restricted";
  if(relView()==="leases")return wlScope();
  if(relView()==="environments")return envScope();
  if(relView()==="registry")return registryAllowed()?"PAIGE Cloud / "+registryCompany().name+(registryApp()?" / "+registryApp().name:""):"Application registry restricted";
  if(relView()==="orgMembers")return memberCanInspect()?"PAIGE Cloud / Organization / "+memberCompanyName():"Organization access restricted";
  if(relView()==="compute")return computeAllowed()?computeTargetScope():"Compute evidence restricted";
  if(relView()==="incident")return incidentAllowed()?incidentScope:"Incident access restricted";
  if(relView()==="observability")return obsAccessible()?obsScope():"Observability access restricted";
  if(relView())return "Ask PAIGE / Release Console / "+(relView()==="rehearsal"?"Isolated rehearsal":"Preview");
  if(scope.page==="intelligence")return [company()?.name||"Organization","Release Console",ibEnvLabel(ipEnvironment())].join(" / ");
  return ["PAIGE Cloud",company()?.name,convoEntry()?.name||(!company()?"Organization":null)].filter(Boolean).join(" / ");
}
function convoKey(){return relView()==="deployments"?dpConvoKey():relView()==="repoConnections"?rcConvoKey():relView()==="leases"?wlConvoKey():relView()==="environments"?envConvoKey():relView()==="registry"?registryConvoKey(registryApp()):relView()==="orgMembers"?memberKey():relView()==="compute"?computeConvoKey(computeState.resource):relView()==="backups"?backupConversationKey("backups",backupPoint()):relView()==="database"?backupConversationKey("database",dataPoints[dataState.point]):relView()?relConvoKey(relView()):scope.page==="intelligence"?ipKey():(scope.company||"organization")+"/"+scope.commTarget;}
function inspector(){
  const paige=commSide() && comm().layout==="auto";
  const title=paige?"PAIGE Chat":"Resource inspector";
  const selected=paige&&scope.page==="overview"?activeEntry():null;
  const selection=selected?'<section class="org-inspector-preview" aria-label="Resource inspector"><div><small>Resource inspector</small><strong>'+esc(selected.name)+'</strong>'+(company()&&selected.detail?'<small class="company-selection-state">'+esc(selected.detail)+'</small>':"")+'</div>'+button("Inspect","dock","inspect",{key:"inspect-docked",title:"Inspect "+selected.name})+'</section>':"";
  return '<aside class="panel inspector'+(paige?" paige-dock":"")+'" aria-label="'+(selection?"Inspector and PAIGE Chat":title)+'">'+selection+'<div class="panelhead"><h2>'+title+'</h2>'+button(paige?"Close":"",paige?"close":"dock",paige?"restore-inspector":"inspector-info",{cl:paige?"btn paige-close":"iconbtn",title:paige?"Close PAIGE Chat":"About the resource inspector"})+'</div>'+(paige?convoBody():inspectorBody("inspector"))+
    (paige?'<p class="dockstrip draft-status">'+icon("lock")+'Draft retained in this scope</p>':"")+'</aside>';
}
function activityBar(){
  return '<footer class="workspace-activity">'+
    button("Activity &amp; evidence","pulse","open-activity",{cl:"btn activity-open",key:"open-activity"})+
    '<span class="activity-summary">'+(company()?"Release trail unobserved":"Operational coverage unavailable")+'</span>'+
    tag("Recorded only","clock")+'</footer>';
}
function lowerPanels(){
  const isCompany=!!company();
  const feedRows=isCompany?[
    ["Nov 29","file","Registry snapshot recorded","Applications and environments were empty in this scope."],
    ["—","pulse","Workload activity unobserved","No check or release event is shown for this company."]
  ]:[
    ["Nov 29","org","Company registry read","Six authorized workspace identities were visible."],
    ["Nov 29","lock","Scope navigation exercised","Company switch and return were observed in one session."],
    ["—","pulse","Workload activity unobserved","No account-wide workload health is represented."]
  ];
  const contextRows=isCompany?[
    ["grid","Applications and environments","Nothing registered"],["rocket","Release trail","Unobserved"],["pulse","Workload observations","Unavailable"]
  ]:[["grid","Application registrations","0 across "+authorizedCompanies().length+" companies"],["pulse","Operational attention","Coverage unavailable"],["shield","Security and economics","No scoped evidence shown"]];
  return '<div class="lower"><section class="panel activity"><div class="panelhead"><h2>Recent activity</h2>'+tag("Recorded only","clock")+'</div><div class="log">'+feedRows.map(([time,i,t,b],j)=>'<div><span class="mono">'+time+'</span>'+icon(i)+'<span><b>'+t+'</b><p>'+b+'</p></span>'+'</div>').join("")+'</div></section><section class="panel intelligence"><div class="panelhead"><h2>'+(isCompany?"Release trail":"Operational coverage")+'</h2>'+icon(isCompany?"rocket":"pulse")+'</div><div class="quiet-list">'+contextRows.map(([i,t,v])=>'<div>'+icon(i)+'<b>'+t+'</b><span>'+v+'</span></div>').join("")+'</div></section></div>';
}
function scenarioSurface(){
  const [glyph,title,detail,cta]=fixtures[scope.scenario];
  const entryOptions=scope.scenario==="no-org"?button("Use an invitation","arrow","access-start",{value:"invite",key:"no-org-invite",cl:"btn primary"})+button("Review organization setup","org","org-setup-info",{key:"no-org-setup"}):"";
  return '<section class="panel state-body" aria-label="Workspace state"><div class="state-core">'+icon(glyph)+'<h2>'+title+'</h2><p>'+detail+'</p><div class="toolrow">'+entryOptions+button(cta,scope.scenario==="loading"?"close":"arrow","recover-state",{cl:entryOptions?"btn":"btn primary"})+'</div></div></section>';
}
const pages = {
  organizations:["Organization members","The current scope is PAIGE Cloud. The organization overview and registered company workspace discovery are in this design review.","Open organization", "org"],
  projects:["No applications registered","The company registry was empty in the recorded snapshot. Set up a company app when the required registration and review controls are available.","Return to overview","page","overview"],
  repositories:["Repository status unobserved","This reference cannot confirm a repository connection for this company. No provider or GitHub settings were queried.","Return to overview","page","overview"],
  environments:["No environments registered","There is no environment to select in the recorded company registry. Environment and production labels appear only after an authorized record exists.","Return to overview","page","overview"],
  deployments:["No observed provider releases","The recorded registry has no observed deployment, serving artifact or rollback evidence in this company.","Return to overview","page","overview"],
  compute:["Workload details unobserved","No workload details or health checks are represented for the selected company.","Return to overview","page","overview"],
  configuration:["Configuration evidence unobserved","Saved and consumed configuration are separate facts. This scope has no observed running workload configuration.","Return to overview","page","overview"]
};
function detailPage(){
  const dest=destination(scope.page);
  const isCompany=!!company();
  const definition=(isCompany||scope.page==="organizations")?pages[scope.page]:null;
  const data=dest.unavailable?["Capability unavailable","This destination remains in the PAIGE Cloud design catalog. The current product evidence does not establish its availability here.","Return to overview","page","overview"]:definition||["Destination reference","This destination is in the source catalog. Its operating controls require separate screen and runtime qualification.","Return to overview","page","overview"];
  const direct=scope.page==="projects"&&!isCompany;
  return heading(isCompany&&scope.page==="projects"?"Applications":dest.name,false,isCompany&&scope.page==="projects"&&scope.scenario==="ready"?relLinkLabel()+button("Set up an app","plus","setup",{cl:"btn primary"}):relLinkLabel())+companyTabs()+
    '<section class="panel detail-page"><h2>'+(direct?"Company workspaces":data[0])+'</h2><p>'+(direct?"Select a company registered to this signed-in scope.":data[1])+'</p>'+
    (direct?authorizedCompanies().map(item=>'<button type="button" class="item-row" data-do="opencompany" data-key="catalog-company-'+item.id+'" data-value="'+item.id+'"><span class="row-ico">'+icon(item.icon)+'</span><b>'+item.name+'</b>'+icon("arrow")+'</button>').join(""):button(data[2],"arrow",data[3],{value:data[4],key:"detail-back"}))+'</section>'+journeyCompanyPreview();
}
const colors=[["Midnight","#0B1524"],["Surface","#122235"],["Command","#F1C77C"],["Clarity","#F1F5F9"],["Boundary","#263D55"],["Healthy","#79D5BD"],["Attention","#EDAA64"],["Critical","#E87979"]];
function foundationSpecimens(){
  return (
  '<div class="foundation"><section class="panel"><div class="panelhead"><h2>Intelligent Command</h2><div class="toolrow">'+tag("VD-01 · IC-R01","file")+'</div></div><div class="foundation-body"><div class="specimens"><span class="identity"><span class="tile">'+icon("cloud","cloud")+'</span><div><h3>PAIGE Cloud</h3><small>Workspace identity</small></div></span><span class="identity"><span class="tile">'+icon("paige")+'</span><div><h3>PAIGE Presence</h3><small>Contextual intelligence</small></div></span></div><div class="swatches">'+colors.map(([n,c])=>'<div class="swatch"><div class="color" style="background:'+c+'"></div><p><b>'+n+'</b><br><span class="mono">'+c+'</span></p></div>').join("")+'</div></div></section>'+
  '<div class="foundationcols"><section class="panel"><div class="panelhead"><h2>Typography and controls</h2></div><div class="foundation-body"><div class="titleline"><p class="context-title">Mission Control</p><span class="tmeta">14 / 19 · contextual page heading</span></div><div class="specimen-block"><h2>Infrastructure Atlas</h2><p class="muted">Instrument Sans · 14 / 20 body · 12 / 16 evidence</p><p class="mono">29 NOV 2026 · 17:01 UTC</p></div><div class="specimen-block"><div class="specimens">'+button("Set up an app","plus","setup",{cl:"btn primary",key:"foundation-setup"})+button("Open workspace","arrow","page",{value:"projects",key:"foundation-project"})+button("","dock","inspector-info",{cl:"iconbtn",title:"Inspect focus and outline",key:"foundation-focus"})+'</div><p class="tmeta">4 / 8 / 12 / 16 / 24 spacing · 44 CSS px compact touch targets</p></div></div></section>'+
  '<section class="panel"><div class="panelhead"><h2>Evidence states and interaction</h2></div><div class="foundation-body"><div class="specimens">'+tag("Operational","check","observed")+tag("Read-only","lock","available")+tag("Not registered","box")+tag("Stale","clock","stale")+tag("Restricted","lock","denied")+tag("Failed","info","error")+'</div>'+facts([["Scope","PAIGE Cloud / Ask PAIGE"],["Selection","Applications"],["Freshness","Historical receipt"]])+'<p class="tmeta">Keyboard focus uses a solid Command outline. Status uses a label and icon. Reduced motion keeps immediate state changes.</p></div></section></div>'+
  '<section class="panel"><div class="panelhead"><h2>Theme and access variants</h2></div><div class="foundation-body"><div class="samplegrid">'+[["dark","Midnight","Default workspace"],["light","Daylight","Light workspace surfaces"],["contrast","High contrast","Stronger text and control edges"]].map(([id,n,detail])=>'<div class="theme-tile '+(id==="contrast"?"theme-dark ":"")+'theme-'+id+'"><b>'+n+'</b><span class="muted">'+detail+'</span>'+tag("Stale","clock","stale")+'<br>'+button(id===scope.theme?"In use":"Apply "+n,"","theme",{key:"theme-"+id,value:id,pressed:id===scope.theme,title:(id===scope.theme?"Current theme, ":"Apply ")+n})+'</div>').join("")+'</div></div></section></div>'
  );
}
function mainSurface(){
  if(scope.scenario==="no-org")return heading("Mission Control",true)+scenarioSurface();
  if(scope.scenario!=="ready"&&scope.scenario!=="stale") return heading(protect()?"Workspace access":"Mission Control",true)+scenarioSurface();
  if(relView())return {trail:relTrail,rehearsal:relRun,cost:mgCost,access:mgSecurity,repo:connectRepo,edge:connectEdge,developer:deliveryDeveloper,execution:deliveryExecution,config:cfConfig,secrets:cfSecret,database:dataDatabase,storage:dataStorage,observability:obsView,incident:incidentView,backups:backupView,compute:computeView,orgMembers:memberView,registry:registryView,environments:envView,leases:wlView,repoConnections:rcView,deployments:dpView,api:linkApi,events:linkEvents,databaseRehearsal:dataHandoff}[relView()]();
  if(scope.page==="section-a")return sectionA();
  if(scope.page==="intelligence")return intelligence();
  if(scope.page==="meet")return journeyMeet();
  if(scope.page==="establish")return journeySetup();
  if(scope.page==="foundation") return foundation();
  if(scope.page==="account") return accountPersonal();
  if(scope.page!=="overview") return detailPage();
  const title = company()?company().name:"Mission Control";
  const actions=(company()&&scope.scenario==="ready"?button("Set up an app","plus","setup",{cl:"btn primary",key:"setup"}):"")+
    ibB(company()?"Intelligence preview":"Intelligence","pulse","open","",{disabled:protect(),title:company()?"Open the sample Intelligence workbench":undefined})+
    button("","file","review",{cl:"iconbtn desktop-only",title:"Open design review controls",key:"heading-review"});
  return heading(title,true,actions)+(scope.scenario==="stale"?'<div class="filters">'+tag("This snapshot may be out of date","clock","stale")+button("Refresh sample","clock","recover-state",{key:"refresh-stale"})+'</div>':"")+ledger()+companyTabs()+'<div class="workspace">'+viewCanvas()+(mediaDock.matches?inspector():"")+'</div>'+activityBar();
}
function render(focus){
  const skip=document.querySelector(".skip");
  if(skip)skip.textContent=scope.page==="product"?"Skip to content":"Skip to workspace";
  if(scope.page==="product"){
    document.documentElement.className="theme-"+scope.theme+(scope.reduce?" reduce":"");
    app.innerHTML=publicReference();
    jDrawAtlas();
    document.title="PAIGE Cloud · Product reference";
    if(focus)focusKey(focus);
    return;
  }
  if(scope.page==="access"){
    document.documentElement.className="theme-"+scope.theme+(scope.reduce?" reduce":"");
    app.innerHTML=accountPublic();
    document.title="Account access · PAIGE Cloud visual reference";
    if(focus)focusKey(focus);
    return;
  }
  if(firstAccessPreview){
    document.documentElement.className="theme-"+scope.theme+(scope.reduce?" reduce":"");
    app.innerHTML=firstAccessSurface();
    document.title=(scope.page==="meet"?"Meet PAIGE":"First access")+" · PAIGE Cloud visual reference";
    if(focus)focusKey(focus);
    return;
  }
  const overview = scope.page==="overview" && ["ready","stale"].includes(scope.scenario);
  document.documentElement.className=["theme-"+scope.theme,scope.reduce?"reduce":"",scope.focus?"map-focus":"",overview?"overview-fit":"",mediaDock.matches?"dock-layout":"sheet-layout",scope.view==="List"?"list-mode":""].filter(Boolean).join(" ");
  app.innerHTML=globalShell()+(scope.page==="section-a"&&!protect()?saHeader():"")+'<div class="layout">'+rail()+'<main id="main" aria-labelledby="workspace-title">'+mainSurface()+'</main></div>';
  document.title=(protect()?"Workspace access":relView()?relRoutes[relView()].title:scope.page==="intelligence"?(opsActive()?opsViews[ib.opsView]:snapshotActive()?"Shareable Snapshot":collaborationActive()?"Collaborative Investigation":guidedActive()?"Guided Investigation":replayActive()?"Operational Time Travel":studioActive()?"Intelligence Studio":objectiveActive()?"Objective Room":"Operational intelligence"):scope.page==="section-a"?"Foundational UI/UX":scope.page==="foundation"?"Design system":company()?.name||"Mission Control")+" · PAIGE Cloud visual reference";
  if(scope.page==="intelligence"&&!protect())ibDraw();
  if(focus) focusKey(focus);
}
function closeDialog(fallback){
  if(saCloseFocus())return;
  if(modal.open&&modal.querySelector(".om-draft"))memberResetDraft();
  if(modal.open&&modal.querySelector(".rg-draft"))registryResetDraft();
  if(modal.open&&modal.querySelector(".en-draft"))envResetDraft();
  if(modal.open&&modal.querySelector(".wl-dialog"))wlResetPlan();
  if(modal.open&&modal.querySelector(".rc-dialog"))rcResetDraft();
  if(modal.open&&modal.querySelector(".dp-dialog"))dpResetPlan();
  const ipReturn=modal.dataset.ipReturn;
  delete modal.dataset.ipReturn;
  if(ipReturn&&commSide()&&(scope.page==="intelligence"||relView())){
    if(modal.open){modal.close();modal.replaceChildren();}
    showComm(null,ipReturn);
    return;
  }
  if(modal.open&&modal.dataset.comm){closeComm(fallback);return;}
  if(modal.open){modal.close();modal.replaceChildren();}
  focusKey(fallback||lastDialogTrigger);
}
function dialogMarkup(title,inside,chat=false){
  return '<div class="dialog-title"><h2 id="dialog-title" tabindex="-1">'+title+'</h2>'+button(chat?"Close":"","close","close",{cl:chat?"btn paige-close":"iconbtn",title:chat?"Close PAIGE Chat":"Close dialog",key:"dialog-close"})+'</div>'+inside;
}
function showDialog(title,inside,trigger,focusTarget){
  if(trigger)lastDialogTrigger=trigger;
  delete modal.dataset.ipReturn;
  if(modal.open&&modal.dataset.comm)modal.close();
  delete modal.dataset.comm;
  modal.setAttribute("aria-labelledby","dialog-title");
  modal.innerHTML=dialogMarkup(title,inside);
  if(!modal.open)modal.showModal();
  if(focusTarget)modal.querySelector(focusTarget)?.focus();
}
function showMobileInspector(trigger){
  lastMobileTrigger=trigger||lastMobileTrigger;
  if(commSide()){showComm(lastMobileTrigger);return;}
  showDialog("Resource inspector",inspectorBody("inspector"),lastMobileTrigger);
}
function showNav(trigger,commandMode){
  if(sharedPreviewActive()){announce("Exit the access preview to return to the workspace.");return;}
  if(scope.scenario==="no-org"){
    showDialog("Account access",'<div class="dialog-actions">'+button("Sign in","user","access-start",{key:"no-org-nav-sign-in",value:"email"})+button("Use an invitation","arrow","access-start",{key:"no-org-nav-invite",value:"invite"})+'</div>',trigger,"#dialog-title");
    return;
  }
  function navBody(){
    return '<div class="dialog-list" id="dest-list">'+destinations.map(d=>navLink(d.id,d.name,d.glyph,d.unavailable,true)).join("")+'</div>';
  }
  const toolbar=commandMode?'<label class="sr" for="command-query">Search destinations</label><input id="command-query" class="field" type="search" placeholder="Find a destination…">':"";
  showDialog(commandMode?"Commands":"Workspace navigation",toolbar+'<div class="dialog-actions nav-reference-links">'+'<a class="btn" href="?walkthrough=solo#product-reference">Solo walkthrough</a>'+(!protect()?'<a class="btn" href="?walkthrough=ask-paige#product-reference">Ask PAIGE walkthrough</a><a class="btn" href="?walkthrough=folio#product-reference">PAIGE Folio walkthrough</a>':"")+button("Switch workspace","grid","switcher",{key:"nav-switch"})+'<a class="btn" href="?walkthrough=solo#account-reference">Sample account access</a>'+'</div>'+navBody(),trigger,commandMode?"#command-query":null);
}
function review(trigger){
  showDialog("Sample data", evidenceCard(), trigger);
}
function evidence(trigger){
  showDialog("Evidence for this view",evidenceCard()+'<p class="evidence">The graph presents registered organization relationships or company management groupings. This review contains no measured traffic, current availability or deployment evidence beyond the sample fixtures.</p>',trigger);
}
function recover(){
  if(scope.scenario==="expired")expiredWorkspace=false;
  if(scope.scenario==="no-org")missingWorkspace=false;
  storeAccessFixture();
  if(scope.page==="intelligence"&&protect())ibRecover();
  if((journeyPages.has(scope.page)||scope.page==="deployments")&&journeyHold()){
    releaseJourneyHold();
    changeScope("");
    return;
  }
  if(["denied","expired","unavailable","no-org"].includes(scope.scenario)){
    changeScope("");return;
  }
  scope.scenario="ready";
  render();
  document.querySelector("h1")?.focus();
  announce("Ready reference restored");
}
function setScenario(value){
  if(expiredWorkspace||missingWorkspace||(scope.scenario==="denied"||deniedCompanies.has(scope.company))&&!["denied","expired","no-org"].includes(value)){
    announce(expiredWorkspace?"Reset the session sample before opening a dashboard.":missingWorkspace?"Verify an organization invitation or reset the sample.":"Return to an authorized dashboard.");
    return;
  }
  if(relView()==="compute"&&(value==="stale"||scope.scenario==="stale"||["denied","expired","no-org"].includes(value)))computeClearEvidence(["denied","expired","no-org"].includes(value));
  if(relView()==="deployments"&&(value==="stale"||scope.scenario==="stale")){dpResetPlan();dpClearEvidence();}
  if(relView()==="repoConnections"&&(value==="stale"||scope.scenario==="stale")){rcResetDraft();rcClearEvidence();}
  if(relView()==="leases"&&(value==="stale"||scope.scenario==="stale")){wlResetPlan();wlClearReplies();}
  if(["registry","environments"].includes(relView())&&(value==="stale"||scope.scenario==="stale")){envResetDraft();envClearEvidence(false);}
  if(relView()==="registry"&&(value==="stale"||scope.scenario==="stale"))registryClearEvidence(false);
  scope.scenario=value;
  scope.side="inspector";
  clearCommModal();
  delete modal.dataset.ipReturn;
  recordAccessScenario(value);
  if(protect()||value==="no-org")markSharedPreview(false);
  if(value==="expired"||value==="no-org")objectiveRooms.clear();
  else if(value==="denied")revokeObjectiveScope();
  if(value==="no-org")scope.company="";
  if(protect()||value==="no-org"){
    if(value==="no-org"){ibOwner=null;ib.query=null;ib.resource="";}
    else if(scope.page==="intelligence")ibHold(value);
    if(value==="denied")clearRevokedWorkspace(scope.company);
    else{scope.draft={};scope.reply={};scope.communications={};registryChatPreferences.clear();}
    scope.commTarget="hub";scope.selected="";
    if(protect()&&(journeyPages.has(scope.page)||scope.company&&journey.drafts[scope.company]))holdJourney(value);
  }
  render();
  document.querySelector("h1")?.focus();
  announce(stateLabels[value]);
}
function drawZoom(){
  const el=document.querySelector(".chartzoom");
  if(el) el.style.transform="translate("+scope.x+"px,"+scope.y+"px) scale("+scope.zoom/100+")";
  const value=document.querySelector(".charttools .mono");
  if(value)value.textContent=scope.zoom+"%";
}
function selected(id,trigger){
  scope.selected=id;
  if(!(scope.page==="overview"&&commSide()&&mediaDock.matches))scope.side="inspector";
  render(trigger);
  if(!mediaDock.matches)showMobileInspector(trigger);
  else announce("Selected "+(activeEntry()?.name||scopeName()));
}
function invoke(action,value,trigger,pointer=false){
  if(firstAccessPreview&&scope.page!=="product"&&scope.page!=="access"&&!["close","access-start","access-help"].includes(action)&&!action.startsWith("journey-first-")&&!action.startsWith("journey-connection-")&&action!=="journey-exit")return;
  if(sharedPreviewActive()&&!sharedPreviewActions.has(action)){announce("Exit the access preview to return to the workspace.");return;}
  if(scope.scenario==="expired" && ["org","switcher","opencompany","page","commands","paige"].includes(action)){announce("Reset the session sample to restore navigation.");return;}
  if(action.startsWith("rel-")&&relAction(action,value,trigger))return;
  if(action.startsWith("sa-")&&!protect()&&saAction(action,value,trigger)){return;}
  if(action.startsWith("ib-")&&!protect()&&ibAction(action,value,trigger)){return;}
  if(action.startsWith("journey-")&&!protect()&&journeyAction(action,value,trigger,pointer)){return;}
  if(action.startsWith("ds-")&&designAction(action,value,trigger))return;
  if(action.startsWith("access-")&&accountAction(action,value,trigger))return;
  if(action.startsWith("comm-")&&commAction(action,value,trigger))return;
  switch(action){
    case "org": closeDialog();changeScope("");break;
    case "switcher": switcher(modal.open?null:trigger);break;
    case "opencompany": openWorkspace(value,trigger);break;
    case "page": {
      const following=commSide()&&trigger==="convo-nav";
      closeDialog();
      if(protect()&&value!=="account"){announce("Workspace data is hidden until access is revalidated.");return;}
      switchPage(value);
      if(following){scope.side="paige";showComm("paige");}
      break;
    }
    case "nav": showNav(trigger,false);break;
    case "commands": showNav(trigger,true);break;
    case "account":
      if(scope.scenario==="no-org"){startAccount("email");break;}
      closeDialog();clearCommModal();switchPage("account");break;
    case "review": review(modal.open?null:trigger);break;
    case "close": closeDialog();break;
    case "evidence": evidence(trigger);break;
    case "open-activity": showDialog("Activity &amp; evidence",lowerPanels(),trigger);break;
    case "view": scope.view=value;scope.zoom=100;scope.x=scope.y=0;render(trigger);announce(value+" view");break;
    case "focus": scope.focus=!scope.focus;render(trigger);announce(scope.focus?"Canvas focus":"Workspace restored");break;
    case "zoomin": scope.zoom=Math.min(150,scope.zoom+10);drawZoom();break;
    case "zoomout": scope.zoom=Math.max(70,scope.zoom-10);drawZoom();break;
    case "fit": scope.zoom=100;scope.x=scope.y=0;drawZoom();break;
    case "select": selected(value,trigger);break;
    case "inspect":
      if(trigger==="inspect-docked")showDialog("Resource inspector",inspectorBody("inspector"),trigger,"#dialog-title");
      else{scope.side="inspector";showMobileInspector(trigger);}
      break;
    case "inspector-info": showDialog("Resource inspector",'<p class="muted">Select a company or management surface to inspect its recorded scope, availability and evidence.</p>',trigger);break;
    case "paige":
      if(scope.page==="intelligence"&&!protect()){ibPaige(trigger);return;}
      if(protect()||scope.scenario==="no-org")return;
      if(trigger==="ask-selection")scope.commTarget=scope.selected;
      if(scope.page==="overview")Object.assign(registryChatPreference(),{closed:false,target:scope.commTarget});
      scope.side="paige";
      showComm(trigger);
      announce("PAIGE Presence opened");
      break;
    case "restore-inspector": closeComm(["overview","intelligence"].includes(scope.page)?"paige":lastDialogTrigger||"paige");break;
    case "sample":{
      const key=convoKey();
      const prompt=value||scope.draft[key]?.trim()||(company()?"Explain the registration state":"What does this workspace report?");
      scope.reply[key]=prompt;
      if(scope.page==="overview")(comm().registryTurns??=[]).push(prompt);
      showComm(null,"sample-send");
      if(scope.page==="overview"){
        const log=document.querySelector(".convo-log");
        if(log)log.scrollTop=log.scrollHeight;
      }
      announce("Illustrative registry explanation displayed");
      break;
    }
    case "setup": if(scope.scenario==="ready")journeyOpen("establish",trigger);break;
    case "theme": scope.theme=value;render(trigger);break;
    case "scenario": closeDialog();setScenario(value);break;
    case "recover-state": recover();break;
    case "org-setup-info": showDialog("Set up an organization",'<p class="muted">Confirm eligibility and choose the organization owner before reviewing its setup. Organization creation is unavailable in this design reference.</p>',trigger,"#dialog-title");break;
    case "note":{
      scope.openNote={value,note:modal.querySelector("#feedback")?.value||""};
      modal.querySelector("#feedback-status").textContent=value+" recorded locally for this review.";
      announce(value+" recorded locally");
      break;
    }
  }
}
document.addEventListener("click",e=>{
  const b=e.target.closest("[data-do]");
  if(!b||b.disabled)return;
  invoke(b.dataset.do,b.dataset.value,b.dataset.key,e.detail>0);
});
document.addEventListener("input",e=>{
  const f=e.target;
  if(f.id==="filter"){
    scope.filter=f.value;
    const list=document.getElementById("list-results");
    if(list)list.innerHTML=itemRows();
    else document.querySelector(".canvaspanel .canvas").innerHTML=mapCanvas(scope.view==="Graph");
    const results=(company()?companyLayers:authorizedCompanies()).filter(matchesWorkspaceFilter).length;
    document.getElementById("atlas-results-status").textContent=scope.filter.trim()?results+(results===1?" match":" matches"):"";
  }
  if(f.id==="composer"){
    const notice=document.querySelector("#ip-transcript-limit");
    if(notice)notice.textContent="";
    if(scope.page==="intelligence"&&commSide())ipDraft(f.value);
    else{
      if(relView()&&commSide()){const state=comm();state.relInput=f.value.trim()?state.relInput||relChatRecord():null;}
      scope.draft[convoKey()]=f.value;
    }
  }
  if(f.id==="comm-transcript-input"){
    comm().transcript=f.value;
    const control=document.querySelector('[data-key="comm-use-transcript"]');
    if(control)control.disabled=!f.value.trim();
  }
  if(f.id==="comm-plan")comm().plan=f.value;
  if(f.id==="ip-plan-steps"&&ipExpandedOpen()){
    const plan=comm().investigationPlan;
    if(plan){plan.steps=f.value;plan.saved=false;}
  }
  if(f.id==="ws-search")workspaceResults(f.value);
  if(f.id==="command-query"){const q=f.value.toLowerCase();modal.querySelectorAll("#dest-list .navlink").forEach(button=>button.hidden=!button.innerText.toLowerCase().includes(q));}
});
document.addEventListener("change",e=>{
  const f=e.target;
  if(f.id==="om-company"&&relView()==="orgMembers")memberAction("rel-member-company",f.value,"om-company-select");
  if(f.id==="ds-filter"){ds.filter=f.value;ds.page=0;ds.component="";ds.variant="Default";ds.feature="";render();document.getElementById("ds-filter")?.focus();}
  if(["cp-app","cp-env","cp-mode"].includes(f.id))invoke("rel-compute-"+f.id.slice(3),f.value,f.id);
  if(f.id==="dp-app"||f.id==="dp-env")invoke("rel-"+f.id,f.value,f.id);
  if(f.id==="rc-app"||f.id==="rc-env")invoke("rel-"+f.id,f.value,f.id);
  if(f.id==="en-app")invoke("rel-env-app",f.value,"en-app");
  if(f.id==="scenario"){closeDialog();setScenario(f.value);}
  if(f.id==="theme"){scope.theme=f.value;render();}
  if(f.id==="reduce"){scope.reduce=f.checked;render();}
});
document.addEventListener("keydown",e=>{
  if(e.key==="Escape"&&modal.open&&modal.dataset.comm==="float"){e.preventDefault();closeComm();return;}
  if(e.key==="Escape"&&modal.open&&modal.querySelector("#command-query,#ws-search")){e.preventDefault();const key=lastDialogTrigger;closeDialog(key);requestAnimationFrame(()=>focusKey(key));return;}
  if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==="k"&&scope.page!=="access"&&scope.page!=="product"&&!firstAccessPreview&&scope.scenario!=="expired"){e.preventDefault();if(ipExpandedOpen())return;showNav(document.activeElement?.dataset?.key||"commands-header",true);}
  if(e.key==="Escape"&&scope.focus&&!modal.open){scope.focus=false;render("focus");announce("Workspace restored");}
});
modal.addEventListener("cancel",e=>{e.preventDefault();if(ipExpandedOpen()){ipRestoreExpansion();return;}const key=lastDialogTrigger;const returning=modal.dataset.ipReturn;closeDialog(key);if(!returning)requestAnimationFrame(()=>focusKey(key));});
modal.addEventListener("click",e=>{if(e.target===modal){const bounds=modal.getBoundingClientRect();if(e.clientX<bounds.left||e.clientX>bounds.right||e.clientY<bounds.top||e.clientY>bounds.bottom)closeDialog();}});
let drag=null;
app.addEventListener("pointerdown",e=>{
  const canvas=e.target.closest(".chart");
  if(!canvas||e.target.closest("button")||e.pointerType==="touch")return;
  drag={x:e.clientX,y:e.clientY,left:scope.x,top:scope.y,id:e.pointerId};
  canvas.setPointerCapture(e.pointerId);
});
app.addEventListener("pointermove",e=>{
  if(drag?.id!==e.pointerId)return;
  scope.x=Math.max(-198,Math.min(198,drag.left+e.clientX-drag.x));
  scope.y=Math.max(-145,Math.min(145,drag.top+e.clientY-drag.y));
  drawZoom();
});
app.addEventListener("pointerup",()=>{drag=null;});
app.addEventListener("pointercancel",()=>{drag=null;});
window.addEventListener("hashchange",()=>{
  const previousCompany=scope.company,previousPage=scope.page,previousView=scope.releaseView;
  clearFirstReview();
  dpResetPlan();rcResetDraft();wlResetPlan();envResetDraft();registryResetDraft();memberResetDraft();retainSharedPreview();clearCommModal();delete modal.dataset.ipReturn;saCloseFocus();
  if(modal.open){modal.close();modal.replaceChildren();}
  readLocation();render();
  if(scope.company!==previousCompany||scope.page!==previousPage||scope.releaseView!==previousView)document.querySelector("h1")?.focus({preventScroll:true});
});
mediaSmall.addEventListener("change",e=>{scope.view=e.matches?"List":"Atlas";scope.focus=false;if(scope.page==="intelligence"&&commSide())showComm();else render();});
mediaDock.addEventListener("change",()=>{
  if(scope.page==="overview"){
    if(!mediaDock.matches&&commSide()&&comm().layout==="auto")scope.side="inspector";
    syncOverviewChat();
  }else if(scope.page==="intelligence"&&company()){
    if(!mediaDock.matches&&commSide()&&comm().layout==="auto")scope.side="inspector";
    ibSyncPresence();
  }
  render();
  if(commSide()&&comm().layout==="auto")showComm("paige");
});
readLocation();
const params=new URLSearchParams(location.search);
if(["Atlas","Graph","List"].includes(params.get("view")))scope.view=params.get("view");
if(stateLabels[params.get("state")]&&!protect()&&scope.scenario!=="no-org"){
  scope.scenario=params.get("state");
  recordAccessScenario(scope.scenario);
  if(scope.scenario==="no-org"){scope.company="";resetPresentation();}
  if(!["ready","stale"].includes(scope.scenario))scope.side="inspector";
}
if(["dark","light","contrast"].includes(params.get("theme")))scope.theme=params.get("theme");
if(params.get("side")==="paige"&&!protect()&&!firstAccessPreview&&scope.page!=="access"){
  scope.side="paige";
  if(params.get("selection")==="projects"&&company())scope.commTarget="projects";
  scope.reply[convoKey()]=company()?"Explain the registration state":"What does this workspace report?";
  const state=comm();
  if(commModes.some(([id])=>id===params.get("input")))state.mode=params.get("input");
  if(commLayouts.some(([id])=>id===params.get("layout")))state.layout=params.get("layout");
}
render();
if(commSide()&&(!commDocked()||comm().layout!=="auto"))showComm("paige");
