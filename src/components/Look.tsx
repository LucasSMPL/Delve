import { Check } from "lucide-react";
import { COLORS, ICONS, type Look } from "../lib/look";

export function ProjectIcon({ look, size = 15 }: { look: Look; size?: number }) {
  const Icon = ICONS[look.icon];
  return <Icon size={size} color={COLORS[look.color]} fill="currentColor" fillOpacity={0.28} className="project-icon" aria-hidden />;
}

export function LookPicker({ look, onChange }: { look: Look; onChange: (l: Look) => void }) {
  return (
    <div className="look">
      <div className="swatches" role="radiogroup" aria-label="Color">
        {Object.entries(COLORS).map(([name, value]) => (
          <button key={name} type="button" role="radio" aria-checked={look.color === name} aria-label={name} title={name} onClick={() => onChange({ ...look, color: name })}>
            <i style={{ background: value }}>{look.color === name && <Check size={12} strokeWidth={3.5} />}</i>
          </button>
        ))}
      </div>
      <div className="glyphs" role="radiogroup" aria-label="Icon">
        {Object.keys(ICONS).map((icon) => (
          <button key={icon} type="button" role="radio" aria-checked={look.icon === icon} aria-label={icon} title={icon} onClick={() => onChange({ ...look, icon })}>
            <ProjectIcon size={18} look={{ icon, color: look.icon === icon ? look.color : "gray" }} />
          </button>
        ))}
      </div>
    </div>
  );
}
