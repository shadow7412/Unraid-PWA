import {useCallback,useEffect,useState} from "react";
import type {Tab} from "../types";
import {PAGE_PATHS,tabForPath} from "../lib/pageRoutes";

function readRoute():Tab{
  return tabForPath(window.location.pathname);
}

export function usePageRoute(){
  const [tab,setTab]=useState<Tab>(readRoute);
  useEffect(()=>{
    const sync=()=>{
      const next=readRoute();
      const pathname=PAGE_PATHS[next];
      // Canonicalize unknown paths and trailing slashes without adding a
      // history entry. Keep query/fragment when normalizing the current URL.
      if(window.location.pathname!==pathname)
        window.history.replaceState(window.history.state,"",pathname+window.location.search+window.location.hash);
      setTab(next);
    };
    sync();
    window.addEventListener("popstate",sync);
    return()=>window.removeEventListener("popstate",sync);
  },[]);
  const navigate=useCallback((next:Tab)=>{
    const path=PAGE_PATHS[next];
    if(window.location.pathname!==path)window.history.pushState(null,"",path);
    setTab(next);
  },[]);
  return [tab,navigate] as const;
}
