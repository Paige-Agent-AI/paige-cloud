let selectedResource = "service";
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const jAtlasResources={
  ingress:{name:"Edge",glyph:"branch",position:[.17,.58],legs:[0],path:"Edge to Solo API",question:"What reaches Solo API?",answer:"Edge routes requests to Solo API."},
  service:{name:"Solo API",glyph:"cpu",position:[.50,.39],legs:[0,1],path:"Edge to Solo API to Data",question:"What depends on Solo API?",answer:"Edge routes traffic to Solo API. The API connects to Data."},
  data:{name:"Data",glyph:"box",position:[.83,.59],legs:[1],path:"Solo API to Data",question:"How does Solo API reach Data?",answer:"Solo API connects to Data over the dependency shown here."}
};
const jAtlasLinks=[["ingress","service",.33],["service","data",.69]];
const jAtlasKeys=Object.keys(jAtlasResources);
let jAtlasAnimation=null;
const jAtlasResource = () => jAtlasResources[selectedResource];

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
  if (trace && !reducedMotion.matches) {
    const nodeWidth=id=>el.parentElement.querySelector('[data-trace="'+id+'"]').getBoundingClientRect().width;
    const points=active.legs.flatMap((i,index)=>paths[i].slice(index?1:0).map(point=>[...point]));
    const [first]=jAtlasLinks[active.legs[0]],[,last]=jAtlasLinks[active.legs.at(-1)];
    points[0][0]=Math.min(points[1][0],points[0][0]+nodeWidth(first)/2+5);
    points.at(-1)[0]=Math.max(points.at(-2)[0],points.at(-1)[0]-nodeWidth(last)/2-5);
    const marker=el.parentElement.querySelector(".j-atlas-marker");
    if (points[0][0] !== points.at(-1)[0] || points[0][1] !== points.at(-1)[1]) {
      jAtlasAnimation = marker.animate(jTraceFrames(points), { duration: 340, easing: "cubic-bezier(0.3, 0, 0.7, 1)" });
    }
  }
}

const preview = document.querySelector("#public-capability-preview");
const capabilities = [...document.querySelectorAll("[data-overview]")];
const atlasView = [...preview.children];
const menu = document.querySelector(".j-compact-menu");
let activeCapability = "See";

for (const control of capabilities) {
  control.setAttribute("aria-controls", preview.id);
  control.addEventListener("click", () => {
    const capability = control.dataset.overview;
    if (capability === activeCapability) return;
    activeCapability = capability;
    for (const option of capabilities) {
      option.setAttribute("aria-pressed", String(option === control));
    }
    if (capability === "See") preview.replaceChildren(...atlasView);
    else preview.replaceChildren(document.getElementById("experience-" + capability).content.cloneNode(true));
    jDrawAtlas();
  });
}

preview.addEventListener("click", event => {
  const control = event.target.closest("[data-trace]");
  if (!control) return;
  selectedResource = control.dataset.trace;
  const resource = jAtlasResource();
  for (const node of preview.querySelectorAll("[data-trace]")) {
    node.setAttribute("aria-pressed", String(node === control));
  }
  const [question, answer] = preview.querySelectorAll("#j-atlas-conversation dd");
  question.textContent = resource.question;
  answer.textContent = resource.answer;
  document.getElementById("j-atlas-path").textContent = resource.path;
  jDrawAtlas(event.detail > 0);
});

preview.addEventListener("keydown", event => {
  if (!event.target.matches("[data-trace]")) return;
  const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
  if (!step) return;
  event.preventDefault();
  const index = jAtlasKeys.indexOf(event.target.dataset.trace);
  const next = Math.max(0, Math.min(index + step, jAtlasKeys.length - 1));
  preview.querySelector('[data-trace="' + jAtlasKeys[next] + '"]').focus();
});

document.querySelector(".j-public").addEventListener("click", event => {
  const link = event.target.closest('a[href^="#j-"], a[href="#integrations"]');
  if (!link) return;
  const target = document.getElementById(link.hash.slice(1));
  const heading = target?.matches("h2") ? target : target?.querySelector("h2");
  if (!heading) return;
  menu.open = false;
  heading.focus({ preventScroll: true });
});

menu.addEventListener("keydown", event => {
  if (event.key !== "Escape" || !menu.open) return;
  menu.open = false;
  menu.querySelector("summary").focus();
});

window.addEventListener("resize", () => jDrawAtlas());
reducedMotion.addEventListener("change", () => jDrawAtlas());
jDrawAtlas();
const returnControl = document.getElementById(location.hash.slice(1));
if (returnControl?.matches("#get-started, #header-sign-in, #footer-sign-in")) {
  returnControl.focus({ preventScroll: true });
}
