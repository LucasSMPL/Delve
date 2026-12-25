import {
  Bot, Box, Circle, Cloud, CreditCard, Database, Diamond, Flame, Gem, Globe, Hammer, Heart, Hexagon, Lightbulb, Lock,
  MessageCircle, Monitor, Rocket, Smartphone, Square, Star, Triangle, Wrench, Zap, type LucideIcon,
} from "lucide-react";
import type { TreeNode } from "./types";

/** How a project looks in the sidebar. Saved by name, so the palette can change later. */
export interface Look {
  icon: string;
  color: string;
}

export const COLORS: Record<string, string> = {
  gray: "#9a9a9a", green: "#7fcf8f", pink: "#e79be8", blue: "#6f92ee", red: "#ec7770",
  orange: "#eda461", purple: "#ac7ff0", sky: "#8dbbd6", yellow: "#dcd468",
};

export const ICONS: Record<string, LucideIcon> = {
  box: Box, circle: Circle, triangle: Triangle, square: Square, diamond: Diamond, hexagon: Hexagon, heart: Heart, star: Star,
  rocket: Rocket, cloud: Cloud, idea: Lightbulb, gem: Gem, lock: Lock, wrench: Wrench, hammer: Hammer, flame: Flame,
  monitor: Monitor, phone: Smartphone, globe: Globe, database: Database, card: CreditCard, bolt: Zap, bot: Bot, chat: MessageCircle,
};

export const lookOf = (n: { icon?: string | null; color?: string | null }): Look => ({
  icon: n.icon && n.icon in ICONS ? n.icon : "box",
  color: n.color && n.color in COLORS ? n.color : "gray",
});

/** The color fewest projects use, so new ones stand apart without anyone choosing. */
export function nextLook(tree: TreeNode[], taken: Look[] = []): Look {
  const used = [...tree.map((n) => (n.kind === "folder" ? lookOf(n).color : "")), ...taken.map((l) => l.color)];
  const uses = (c: string) => used.filter((u) => u === c).length;
  const color = Object.keys(COLORS).filter((c) => c !== "gray").reduce((best, c) => (uses(c) < uses(best) ? c : best));
  return { icon: "box", color };
}
