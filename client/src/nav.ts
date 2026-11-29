// The menu is the design's, in its order, with its 16x16 stroke icons.
export interface Page {
  name: string;
  path: string;
  label: string;
  /** The ticket a page that is not built yet names. */
  ticket?: string;
  /** Unbuilt pages with no menu entry that this one leads to. */
  related?: readonly string[];
}

export interface NavItem extends Page {
  icon: string;
}

export const NAV_ITEMS: readonly NavItem[] = [
  { name: "overview", path: "/", label: "Overview", icon: "M2 8l6-5 6 5v6H2z" },
  {
    name: "services",
    path: "/services",
    label: "Services",
    ticket: "SATL-145",
    icon: "M2 3h12v4H2zM2 9h12v4H2z",
  },
  {
    name: "box",
    path: "/box",
    label: "The box",
    ticket: "SATL-142",
    icon: "M2 5h12v6H2zM5 8h.01M8 8h.01",
  },
  { name: "practices", path: "/practices", label: "Practices", icon: "M3 8l3 3 7-7" },
  {
    name: "evals",
    path: "/evals",
    label: "Evals",
    ticket: "SATL-37",
    icon: "M3 13V6m5 7V3m5 10V9",
  },
  {
    name: "delivery",
    path: "/delivery",
    label: "Delivery",
    ticket: "SATL-143",
    icon: "M2 8h9m-3-3l3 3-3 3M14 3v10",
  },
  {
    name: "alerts",
    path: "/alerts",
    label: "Alerts",
    ticket: "SATL-9",
    related: ["routing"],
    icon: "M8 2a4 4 0 014 4v3l1 2H3l1-2V6a4 4 0 014-4zM6.5 13a1.5 1.5 0 003 0",
  },
  {
    name: "ask",
    path: "/ask",
    label: "Ask",
    ticket: "SATL-8",
    related: ["incident"],
    icon: "M3 4h10v7H8l-3 3v-3H3z",
  },
];

// The design draws these boards but gives them no menu entry: Routing is reached from Alerts, and
// Incident is part of the same work as Ask.
export const LINKED_PAGES: readonly Page[] = [
  { name: "incident", path: "/incident", label: "Incident", ticket: "SATL-8" },
  { name: "routing", path: "/routing", label: "Routing", ticket: "SATL-9" },
];
