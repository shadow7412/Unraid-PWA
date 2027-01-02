import {useEffect,useId,useState} from "react";
import {Folder} from "lucide-react";

export function HostPathAutocomplete({label,value,onChange,disabled=false,placeholder,suggest}:{label:string;value:string;onChange:(v:string)=>void;disabled?:boolean;placeholder?:string;suggest:(value:string,signal:AbortSignal)=>Promise<string[]>}){
  const listId=useId();
  const[focus,setFocus]=useState(false);
  const[dismissed,setDismissed]=useState(false);
  const[options,setOptions]=useState<string[]>([]);
  const[active,setActive]=useState(-1);
  useEffect(()=>{
    setOptions([]);setActive(-1);
    if(!focus||disabled||dismissed)return;
    const controller=new AbortController();
    const timer=window.setTimeout(async()=>{
      let values:string[]=[];try{values=await suggest(value,controller.signal)}catch{/* free text remains available */}
      if(!controller.signal.aborted)setOptions(values);
    },160);
    return()=>{window.clearTimeout(timer);controller.abort()};
  },[focus,disabled,dismissed,value,suggest]);
  function choose(v:string){onChange(v);setDismissed(true);setOptions([]);setActive(-1)}
  return <div className="editor-host-path">
    <input aria-label={label} role="combobox" aria-autocomplete="list" aria-expanded={focus&&options.length>0} aria-controls={listId} aria-activedescendant={active>=0?listId+"-"+active:undefined}
      value={value} disabled={disabled} placeholder={placeholder} onFocus={()=>{setFocus(true);setDismissed(false)}} onBlur={()=>{setFocus(false);setOptions([])}} onChange={e=>{setDismissed(false);onChange(e.target.value)}}
      onKeyDown={e=>{if(e.key==="Escape"){setDismissed(true);setOptions([]);return} if(!options.length)return;
        if(e.key==="ArrowDown"){e.preventDefault();setActive(i=>(i+1)%options.length)} else if(e.key==="ArrowUp"){e.preventDefault();setActive(i=>i<0?options.length-1:(i-1+options.length)%options.length)} else if(e.key==="Enter"&&active>=0){e.preventDefault();choose(options[active])}}}/>
    {focus&&options.length>0&&<div id={listId} role="listbox" aria-label="Host directory suggestions" className="editor-directory-list">{options.map((option,i)=><button key={option} id={listId+"-"+i} type="button" role="option" aria-selected={i===active} className={i===active?"active":""} onPointerDown={e=>e.preventDefault()} onClick={()=>choose(option)}><Folder size={14}/><span>{option}</span></button>)}</div>}
  </div>
}
