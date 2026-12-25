export const dashboardSections = ["identity","totals","hardware","storage","cores","network","notifications","power","docker","vms","users"] as const;
export type FixtureSection = {state:"loading"|"ready"|"stale"|"unavailable";updatedAt:number|null};

export function dashboardSnapshot(overview:unknown, overrides:Partial<Record<string,FixtureSection>>={}, refreshing=false) {
  return {overview,refreshing,sections:{
    ...Object.fromEntries(dashboardSections.map(key=>[key,{state:"ready",updatedAt:Date.now()}])),
    ...overrides,
  }};
}
