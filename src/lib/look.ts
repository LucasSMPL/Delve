import {
  ChartBarIcon, ChatCircleIcon, CircleIcon, CloudIcon, CreditCardIcon, PackageIcon, DatabaseIcon, DeviceMobileIcon, DiamondIcon,
  PaperPlaneTiltIcon, FlameIcon, GlobeSimpleIcon, GavelIcon, HeartIcon, HexagonIcon, LightbulbIcon, LightningIcon, LockIcon,
  MonitorIcon, RobotIcon, RocketLaunchIcon, ShoppingCartSimpleIcon, SketchLogoIcon, SquareIcon, StarIcon, TriangleIcon, WrenchIcon, type Icon,
} from "@phosphor-icons/react";
import type { TreeNode } from "./types";

/** How a project looks in the sidebar. Saved by name, so the palette can change later. */
export interface Look {
  /** A name from ICONS, or "site" for `favicon`, which shows as a box until there is one. */
  icon: string;
  color: string;
  favicon?: string;
}

export const COLORS: Record<string, string> = {
  gray: "#9a9a9a", green: "#7fcf8f", pink: "#e79be8", blue: "#6f92ee", red: "#ec7770",
  orange: "#eda461", purple: "#ac7ff0", sky: "#8dbbd6", yellow: "#dcd468",
};

export const ICONS: Record<string, Icon> = {
  box: PackageIcon, circle: CircleIcon, triangle: TriangleIcon, square: SquareIcon, diamond: DiamondIcon, hexagon: HexagonIcon,
  heart: HeartIcon, star: StarIcon, gem: SketchLogoIcon,
  rocket: RocketLaunchIcon, cloud: CloudIcon, idea: LightbulbIcon, lock: LockIcon, wrench: WrenchIcon, hammer: GavelIcon,
  flame: FlameIcon, bolt: LightningIcon, globe: GlobeSimpleIcon,
  monitor: MonitorIcon, phone: DeviceMobileIcon, database: DatabaseIcon, card: CreditCardIcon, cart: ShoppingCartSimpleIcon,
  chart: ChartBarIcon, send: PaperPlaneTiltIcon, chat: ChatCircleIcon, bot: RobotIcon,
};

export const lookOf = (n: { icon?: string | null; color?: string | null; favicon?: string | null }): Look => ({
  icon: n.icon && n.icon in ICONS ? n.icon : "site",
  color: n.color && n.color in COLORS ? n.color : "gray",
  favicon: n.favicon ?? undefined,
});

/** The color fewest projects use, so new ones stand apart without anyone choosing. */
export function nextLook(tree: TreeNode[], taken: Look[] = []): Look {
  const used = [...tree.map((n) => (n.kind === "folder" ? lookOf(n).color : "")), ...taken.map((l) => l.color)];
  const uses = (c: string) => used.filter((u) => u === c).length;
  const color = Object.keys(COLORS).filter((c) => c !== "gray").reduce((best, c) => (uses(c) < uses(best) ? c : best));
  return { icon: "site", color };
}
