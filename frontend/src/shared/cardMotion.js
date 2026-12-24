// One delegated listener per workspace, no per-card timers or React rerenders.
export function angles(x,y,width,height) {
  const clamp = n=>Math.max(-1, Math.min(1,n));
  const u=clamp(x/Math.max(1,width)*2-1), v=clamp(y/Math.max(1,height)*2-1);
  return {rx:-v*Math.min(5,680/Math.max(1,height)),ry:u*Math.min(6,980/Math.max(1,width)),x:50+50*u,y:50+50*v};
}
export function attachMotion(root) {
  if(!root)return;
  const reduce=window.matchMedia("(prefers-reduced-motion: reduce)");
  const selector=".lift-card, .twk-course, .overview-stat, .overview-hero, .aw-card";
  let active, frame=0, pos;
  function clear() {
    if(frame)cancelAnimationFrame(frame);
    if(active){
      active.removeAttribute("data-raised");
      for(const key of ["--rx","--ry","--shine-x","--shine-y"])active.style.removeProperty(key);
    }
    frame=0;active=null;
  }
  function render() {
    frame=0;
    if(!active?.isConnected) return clear();
    const r=active.getBoundingClientRect();
    const a=angles(pos.x-r.left,pos.y-r.top,r.width,r.height);
    active.style.setProperty("--rx",a.rx.toFixed(2)+"deg");
    active.style.setProperty("--ry",a.ry.toFixed(2)+"deg");
    active.style.setProperty("--shine-x",a.x.toFixed(1)+"%");
    active.style.setProperty("--shine-y",a.y.toFixed(1)+"%");
    active.setAttribute("data-raised","true");
  }
  function move(event) {
    if(reduce.matches || event.pointerType!=="mouse" || event.buttons) return clear();
    const el=event.target.closest?.(selector);
    if(el!==active)clear();
    if(!el || !root.contains(el) || el.matches(":has(input:focus,select:focus,textarea:focus)") ||
      event.target.closest("input,select,textarea,[contenteditable=true]")) return clear();
    active=el;
    pos={x:event.clientX,y:event.clientY};
    if(!frame)frame=requestAnimationFrame(render);
  }
  const events={pointerover:move,pointermove:move,pointerleave:clear,pointercancel:clear};
  for(const [k,fn] of Object.entries(events))root.addEventListener(k,fn,{passive:true});
  root.addEventListener("scroll",clear,true);
  window.addEventListener("blur",clear);
  reduce.addEventListener?.("change",clear);
  return ()=>{
    clear();
    for(const [k,fn] of Object.entries(events))root.removeEventListener(k,fn);
    root.removeEventListener("scroll",clear,true);
    window.removeEventListener("blur",clear);
    reduce.removeEventListener?.("change",clear);
  };
}
