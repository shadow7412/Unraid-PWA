import { useLayoutEffect, useRef } from "react";

type Entry = { element:HTMLElement; left:number; top:number; width:number; height:number };
type Snapshot = { structure:string; view:string; stale:boolean; entries:Map<string,Entry> };

/** Animate only a real change in the projected incoming inventory layout.
 * No timers, telemetry calls, animation layer on unchanged samples, or
 * phantom interactive controls for a removed tile. */
export function useDockerLayoutMotion(structure:string,view:string,stale:boolean){
  const ref=useRef<HTMLDivElement>(null);
  const previous=useRef<Snapshot|null>(null);
  const animations=useRef(new Map<HTMLElement,Animation>());
  const ghosts=useRef(new Set<HTMLElement>());

  function clearMotion(){
    for(const motion of animations.current.values())motion.cancel();
    animations.current.clear();
    for(const ghost of ghosts.current)ghost.remove();
    ghosts.current.clear();
  }
  useLayoutEffect(()=>{
    const media=window.matchMedia("(prefers-reduced-motion: reduce)");
    const change=()=>{if(media.matches)clearMotion();};
    const resize=()=>{clearMotion();previous.current=null;};
    media.addEventListener("change",change);
    window.addEventListener("resize",resize);
    return ()=>{media.removeEventListener("change",change);window.removeEventListener("resize",resize);clearMotion();previous.current=null;};
  },[]);
  useLayoutEffect(()=>{
    const list=ref.current;
    if(!list)return;
    const before=previous.current;
    // Identical structure + local view needs neither animation nor an
    // inventory-wide geometry read on each telemetry tick.
    if(before?.structure===structure&&before.view===view&&before.stale===stale)return;
    const reduced=window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const changed=!!before&&before.structure!==structure&&before.view===view&&!stale&&!reduced;
    if(changed||reduced||before?.view!==view)clearMotion();
    const entries=new Map<string,Entry>();
    for(const element of list.querySelectorAll<HTMLElement>("[data-docker-layout-key]")){
      const key=element.dataset.dockerLayoutKey;
      if(!key||entries.has(key))continue;
      // Metric-only updates during an animation must not turn its transient
      // transform into the next target position.
      const prior=before?.entries.get(key);
      if(animations.current.has(element)&&prior?.element===element){entries.set(key,prior);continue;}
      const rect=element.getBoundingClientRect();
      entries.set(key,{element,left:rect.left+window.scrollX,top:rect.top+window.scrollY,width:rect.width,height:rect.height});
    }
    previous.current={structure,view,stale,entries};
    if(!changed||!before)return;

    const animate=(element:HTMLElement,frames:Keyframe[],kind:string,duration=200,done?:()=>void)=>{
      if(typeof element.animate!=="function"){done?.();return;}
      const motion=element.animate(frames,{duration,easing:"cubic-bezier(.2,.65,.3,1)",fill:"none",id:"docker-layout-"+kind});
      animations.current.set(element,motion);
      const finish=()=>{if(animations.current.get(element)===motion)animations.current.delete(element);done?.();};
      void motion.finished.then(finish,finish);
    };
    for(const [key,entry] of entries){
      const old=before.entries.get(key);
      if(!old){
        animate(entry.element,[{opacity:0},{opacity:1}],"enter");
      }else{
        const dx=old.left-entry.left,dy=old.top-entry.top;
        if(Math.abs(dx)>.5||Math.abs(dy)>.5)
          animate(entry.element,[{transform:`translate(${dx}px,${dy}px)`},{transform:"translate(0, 0)"}],"move");
      }
    }
    for(const [key,old] of before.entries){
      if(entries.has(key))continue;
      // A detached DOM reference is sufficient; don't clone the full inventory
      // on every telemetry sample. Ghosts aren't focusable or clickable.
      const left=old.left-window.scrollX,top=old.top-window.scrollY;
      if(top+old.height<0||top>window.innerHeight||left+old.width<0||left>window.innerWidth)continue;
      const ghost=old.element.cloneNode(true) as HTMLElement;
      ghost.removeAttribute("data-docker-layout-key");
      ghost.removeAttribute("id");
      for(const element of ghost.querySelectorAll("[id]"))element.removeAttribute("id");
      ghost.setAttribute("aria-hidden","true");ghost.inert=true;
      ghost.classList.add("docker-layout-ghost");
      Object.assign(ghost.style,{position:"fixed",left:left+"px",top:top+"px",width:old.width+"px",height:old.height+"px",margin:"0",pointerEvents:"none"});
      list.appendChild(ghost);ghosts.current.add(ghost);
      animate(ghost,[{opacity:1},{opacity:0}],"exit",160,()=>{ghost.remove();ghosts.current.delete(ghost);});
    }
  });
  return ref;
}
