// Icon paths are the design's 16x16 stroke icons. Incident and Routing have no
// entry in the design's navigation, so those two are drawn here in the same style.
export interface NavItem {
  name: string;
  path: string;
  label: string;
  icon: string;
}

export const NAV_ITEMS: readonly NavItem[] = [
  { name: "overview", path: "/", label: "Overview", icon: "M2 8l6-5 6 5v6H2z" },
  { name: "services", path: "/services", label: "Services", icon: "M2 3h12v4H2zM2 9h12v4H2z" },
  { name: "practices", path: "/practices", label: "Practices", icon: "M3 8l3 3 7-7" },
  { name: "evals", path: "/evals", label: "Evals", icon: "M3 13V6m5 7V3m5 10V9" },
  {
    name: "incident",
    path: "/incident",
    label: "Incident",
    icon: "M8 2.5l6 10.5H2zM8 7v3M8 11.8h.01",
  },
  {
    name: "routing",
    path: "/routing",
    label: "Routing",
    icon: "M3 3v3a3 3 0 003 3h4a3 3 0 013 3v1M3 3h.01M13 13h.01",
  },
];
