import { Boxes, Folder, Gauge, HardDrive, Monitor, Terminal, type LucideIcon } from "lucide-react";
import type { Tab } from "../../types";

const TAB_LABELS: Record<Tab, string> = {
  overview: "Dash",
  array: "Storage",
  shares: "Shares",
  docker: "Docker",
  vms: "VM",
  terminal: "Terminal",
};

const TABS: Array<{ id: Tab; icon: LucideIcon }> = [
  { id: "overview", icon: Gauge },
  { id: "array", icon: HardDrive },
  { id: "shares", icon: Folder },
  { id: "docker", icon: Boxes },
  { id: "vms", icon: Monitor },
  { id: "terminal", icon: Terminal },
];

type AppTabBarProps = {
  tab: Tab;
  terminalVisible: boolean;
  terminalVerified:boolean;
  onChange: (tab: Tab) => void;
};

export function AppTabBar({ tab, onChange,terminalVisible,terminalVerified }: AppTabBarProps) {
  return (
    <nav className="tabbar">
      {TABS.filter(item=>item.id!=="terminal"||terminalVisible).map((item) => (
        <button key={item.id} className={tab === item.id ? "active" : ""} disabled={item.id==="terminal"&&!terminalVerified} title={item.id==="terminal"&&!terminalVerified?"Terminal access temporarily unavailable":undefined} onClick={() => onChange(item.id)}>
          <span className="tab-icon">
            <item.icon size={16} />
          </span>
          <span className="tab-label">{TAB_LABELS[item.id]}</span>
        </button>
      ))}
    </nav>
  );
}
