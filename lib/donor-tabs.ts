export interface DonorTabDef {
  name: string;
  title: string;
}

export const DONOR_TABS: DonorTabDef[] = [
  { name: "index", title: "Home" },
  { name: "community", title: "Campaigns" },
  { name: "categories", title: "Categories" },
  { name: "favourite", title: "Favorites" },
  { name: "account", title: "Account" },
];
