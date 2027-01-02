import type {Tab} from "../types";

export const PAGE_PATHS:Record<Tab,string>={
  overview:"/", array:"/storage", shares:"/shares", docker:"/docker", vms:"/vms", terminal:"/terminal",
};

export function tabForPath(pathname:string):Tab{
  const path=pathname.replace(/\/+$/,"")||"/";
  return (Object.keys(PAGE_PATHS) as Tab[]).find(tab=>PAGE_PATHS[tab]===path)??"overview";
}
